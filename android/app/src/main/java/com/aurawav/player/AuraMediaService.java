package com.aurawav.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Base64;
import android.util.LruCache;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.media.app.NotificationCompat.MediaStyle;
import androidx.media.session.MediaButtonReceiver;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground MediaPlaybackService providing:
 * - Rock-solid background audio survival when screen is locked or switching apps
 * - Lockscreen & Notification shade rich MediaStyle controls
 * - Car Bluetooth AVRCP metadata & steering wheel media button routing
 * - AudioFocus & BecomingNoisy (headphone/Bluetooth disconnect) auto-pause
 */
public class AuraMediaService extends Service {

    public static final String ACTION_UPDATE_STATE = "com.aurawav.player.ACTION_UPDATE_STATE";
    public static final String ACTION_UPDATE_POSITION = "com.aurawav.player.ACTION_UPDATE_POSITION";
    public static final String ACTION_CONTROL_PLAY = "com.aurawav.player.CONTROL_PLAY";
    public static final String ACTION_CONTROL_PAUSE = "com.aurawav.player.CONTROL_PAUSE";
    public static final String ACTION_CONTROL_NEXT = "com.aurawav.player.CONTROL_NEXT";
    public static final String ACTION_CONTROL_PREV = "com.aurawav.player.CONTROL_PREV";

    private static final String CHANNEL_ID = "aurawav_media_playback";
    private static final int NOTIFICATION_ID = 4107;
    private static final String WAKE_LOCK_TAG = "aurawav:MediaPlaybackWakeLock";
    private static final long WAKE_LOCK_TIMEOUT_MS = 20L * 60L * 1000L;

    private static volatile AuraMediaService activeInstance;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private MediaSessionCompat mediaSession;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private PowerManager.WakeLock wakeLock;
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();
    private final LruCache<String, Bitmap> artworkCache = new LruCache<>(24);

    private String currentTitle = "AURA.WAV";
    private String currentArtist = "AURA.WAV";
    private String currentAlbum = "AURA.WAV";
    private String currentArtworkUrl = "";
    private Bitmap currentBitmap = null;
    private long currentDurationMs = 0L;
    private long currentPositionMs = 0L;
    private boolean currentIsPlaying = false;
    private boolean pausedByTransientFocusLoss = false;
    private boolean noisyReceiverRegistered = false;

    public static boolean isPlayingNow() {
        AuraMediaService svc = activeInstance;
        return svc != null && svc.currentIsPlaying;
    }

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                if (currentIsPlaying) {
                    pausedByTransientFocusLoss = false;
                    currentIsPlaying = false;
                    handleFocusAndWakeLock(false);
                    updateMetadataAndNotification();
                    AuraNativeMediaPlugin.emitMediaAction("pause", null);
                }
            }
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {
        switch (focusChange) {
            case AudioManager.AUDIOFOCUS_LOSS:
                pausedByTransientFocusLoss = false;
                if (currentIsPlaying) {
                    currentIsPlaying = false;
                    handleFocusAndWakeLock(false);
                    updateMetadataAndNotification();
                    AuraNativeMediaPlugin.emitMediaAction("pause", null);
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT:
                if (currentIsPlaying) {
                    pausedByTransientFocusLoss = true;
                    currentIsPlaying = false;
                    handleFocusAndWakeLock(false);
                    updateMetadataAndNotification();
                    AuraNativeMediaPlugin.emitMediaAction("pause", null);
                }
                break;
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK:
                // Smoothly duck WebView audio gain during GPS navigation / notifications
                AuraNativeMediaPlugin.emitMediaAction("duck", null);
                break;
            case AudioManager.AUDIOFOCUS_GAIN:
                AuraNativeMediaPlugin.emitMediaAction("unduck", null);
                if (pausedByTransientFocusLoss) {
                    pausedByTransientFocusLoss = false;
                    AuraNativeMediaPlugin.emitMediaAction("play", null);
                }
                break;
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        createNotificationChannel();

        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG);
            wakeLock.setReferenceCounted(false);
        }

        mediaSession = new MediaSessionCompat(this, "AuraWaveMediaSession");
        mediaSession.setFlags(
            MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS |
            MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                AuraNativeMediaPlugin.emitMediaAction("play", null);
            }

            @Override
            public void onPause() {
                pausedByTransientFocusLoss = false;
                currentIsPlaying = false;
                handleFocusAndWakeLock(false);
                updateMetadataAndNotification();
                AuraNativeMediaPlugin.emitMediaAction("pause", null);
            }

            @Override
            public void onSkipToNext() {
                AuraNativeMediaPlugin.emitMediaAction("next", null);
            }

            @Override
            public void onSkipToPrevious() {
                AuraNativeMediaPlugin.emitMediaAction("previous", null);
            }

            @Override
            public void onStop() {
                pausedByTransientFocusLoss = false;
                currentIsPlaying = false;
                handleFocusAndWakeLock(false);
                updateMetadataAndNotification();
                AuraNativeMediaPlugin.emitMediaAction("pause", null);
            }

            @Override
            public void onSeekTo(long posMs) {
                currentPositionMs = Math.max(0L, posMs);
                updatePlaybackStateOnly();
                AuraNativeMediaPlugin.emitMediaAction("seekto", posMs / 1000.0);
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && mediaSession != null && Intent.ACTION_MEDIA_BUTTON.equals(intent.getAction())) {
            MediaButtonReceiver.handleIntent(mediaSession, intent);
            return START_STICKY;
        }
        if (intent != null && intent.getAction() != null) {
            String action = intent.getAction();
            switch (action) {
                case ACTION_CONTROL_PLAY:
                    AuraNativeMediaPlugin.emitMediaAction("play", null);
                    break;
                case ACTION_CONTROL_PAUSE:
                    pausedByTransientFocusLoss = false;
                    currentIsPlaying = false;
                    handleFocusAndWakeLock(false);
                    updateMetadataAndNotification();
                    AuraNativeMediaPlugin.emitMediaAction("pause", null);
                    break;
                case ACTION_CONTROL_NEXT:
                    AuraNativeMediaPlugin.emitMediaAction("next", null);
                    break;
                case ACTION_CONTROL_PREV:
                    AuraNativeMediaPlugin.emitMediaAction("previous", null);
                    break;
                case ACTION_UPDATE_STATE:
                    currentTitle = nonEmpty(intent.getStringExtra("title"), currentTitle);
                    currentArtist = nonEmpty(intent.getStringExtra("artist"), currentArtist);
                    currentAlbum = nonEmpty(intent.getStringExtra("album"), "AURA.WAV");
                    currentDurationMs = Math.max(0L, (long) (intent.getDoubleExtra("duration", 0.0) * 1000.0));
                    currentPositionMs = Math.max(0L, (long) (intent.getDoubleExtra("currentTime", 0.0) * 1000.0));
                    currentIsPlaying = intent.getBooleanExtra("isPlaying", false);
                    String artUrl = intent.getStringExtra("artworkUrl");
                    if (artUrl == null) artUrl = "";
                    boolean artChanged = !artUrl.equals(currentArtworkUrl);
                    if (artChanged) {
                        currentArtworkUrl = artUrl;
                        currentBitmap = artUrl.isEmpty() ? null : artworkCache.get(artUrl);
                    }
                    handleFocusAndWakeLock(currentIsPlaying, true);
                    updateMetadataAndNotification();
                    if (artChanged && !artUrl.isEmpty() && currentBitmap == null) {
                        loadArtworkAsync(artUrl);
                    }
                    break;
                case ACTION_UPDATE_POSITION: {
                    boolean wasPlaying = currentIsPlaying;
                    long prevDurationMs = currentDurationMs;
                    long nextDurationMs = Math.max(0L, (long) (intent.getDoubleExtra("duration", 0.0) * 1000.0));
                    if (nextDurationMs > 0L) {
                        currentDurationMs = nextDurationMs;
                    }
                    currentPositionMs = Math.max(0L, (long) (intent.getDoubleExtra("currentTime", 0.0) * 1000.0));
                    currentIsPlaying = intent.getBooleanExtra("isPlaying", currentIsPlaying);
                    handleFocusAndWakeLock(currentIsPlaying, !wasPlaying && currentIsPlaying);
                    if (wasPlaying != currentIsPlaying || Math.abs(currentDurationMs - prevDurationMs) > 1000L) {
                        updateMetadataAndNotification();
                    } else {
                        updatePlaybackStateOnly();
                    }
                    break;
                }
            }
        }
        return START_STICKY;
    }

    public static boolean updatePositionInProcess(double durationSec, double currentTimeSec, boolean isPlaying) {
        AuraMediaService svc = activeInstance;
        if (svc == null) return false;
        svc.mainHandler.post(() -> {
            boolean wasPlaying = svc.currentIsPlaying;
            long prevDurationMs = svc.currentDurationMs;
            long nextDurationMs = Math.max(0L, (long) (durationSec * 1000.0));
            if (nextDurationMs > 0L) {
                svc.currentDurationMs = nextDurationMs;
            }
            svc.currentPositionMs = Math.max(0L, (long) (currentTimeSec * 1000.0));
            svc.currentIsPlaying = isPlaying;
            svc.handleFocusAndWakeLock(isPlaying, !wasPlaying && isPlaying);
            if (wasPlaying != isPlaying || Math.abs(svc.currentDurationMs - prevDurationMs) > 1000L) {
                svc.updateMetadataAndNotification();
            } else {
                svc.updatePlaybackStateOnly();
            }
        });
        return true;
    }

    private void registerNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            IntentFilter noisyFilter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(noisyReceiver, noisyFilter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(noisyReceiver, noisyFilter);
            }
            noisyReceiverRegistered = true;
        } catch (Exception ignored) {}
    }

    private void unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return;
        try {
            unregisterReceiver(noisyReceiver);
        } catch (IllegalArgumentException ignored) {
        } catch (Exception ignored) {
        } finally {
            noisyReceiverRegistered = false;
        }
    }

    private void acquireOrRefreshWakeLock(boolean forceRefresh) {
        if (wakeLock == null) return;
        if (!forceRefresh && wakeLock.isHeld()) return;
        try {
            // setReferenceCounted(false) safely refreshes the bounded timeout on every track change without stacking
            wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {}
        }
    }

    private void handleFocusAndWakeLock(boolean playing) {
        handleFocusAndWakeLock(playing, false);
    }

    private void handleFocusAndWakeLock(boolean playing, boolean refreshOnStartOrTrackChange) {
        if (playing) {
            if (refreshOnStartOrTrackChange) {
                requestAudioFocus();
            }
            registerNoisyReceiver();
            acquireOrRefreshWakeLock(refreshOnStartOrTrackChange);
        } else {
            unregisterNoisyReceiver();
            releaseWakeLock();
        }
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(true)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
            }
            audioManager.requestAudioFocus(audioFocusRequest);
        } else {
            audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        }
    }

    private void updatePlaybackStateOnly() {
        if (mediaSession == null) return;
        int state = currentIsPlaying ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED;
        long actions =
            PlaybackStateCompat.ACTION_PLAY |
            PlaybackStateCompat.ACTION_PAUSE |
            PlaybackStateCompat.ACTION_PLAY_PAUSE |
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT |
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS |
            PlaybackStateCompat.ACTION_SEEK_TO |
            PlaybackStateCompat.ACTION_STOP;

        PlaybackStateCompat playbackState = new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(
                state,
                currentPositionMs,
                currentIsPlaying ? 1.0f : 0.0f,
                SystemClock.elapsedRealtime()
            )
            .build();
        mediaSession.setPlaybackState(playbackState);
    }

    private void updateMetadataAndNotification() {
        if (mediaSession == null) return;

        MediaMetadataCompat.Builder meta = new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, currentAlbum)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs);

        if (currentBitmap != null) {
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, currentBitmap);
            meta.putBitmap(MediaMetadataCompat.METADATA_KEY_DISPLAY_ICON, currentBitmap);
        }

        mediaSession.setMetadata(meta.build());
        updatePlaybackStateOnly();

        Notification notification = buildNotification();
        int fgType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgType);
        } catch (Exception fgErr) {
            // Android 14+ safe fallback if service update triggers during background transition
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.notify(NOTIFICATION_ID, notification);
                }
            } catch (Exception ignored) {}
        }
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent prevPending = servicePendingIntent(ACTION_CONTROL_PREV, 1);
        PendingIntent playPausePending = servicePendingIntent(
            currentIsPlaying ? ACTION_CONTROL_PAUSE : ACTION_CONTROL_PLAY,
            2
        );
        PendingIntent nextPending = servicePendingIntent(ACTION_CONTROL_NEXT, 3);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSubText(currentAlbum)
            .setSmallIcon(R.drawable.ic_stat_aurawav)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setColorized(true)
            .setColor(Color.parseColor("#09090B"))
            .setContentIntent(contentPending)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setOngoing(currentIsPlaying)
            .setShowWhen(false)
            .addAction(android.R.drawable.ic_media_previous, "Previous", prevPending)
            .addAction(
                currentIsPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                currentIsPlaying ? "Pause" : "Play",
                playPausePending
            )
            .addAction(android.R.drawable.ic_media_next, "Next", nextPending)
            .setStyle(new MediaStyle()
                .setMediaSession(mediaSession.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2));

        if (currentBitmap != null) {
            builder.setLargeIcon(currentBitmap);
        }

        return builder.build();
    }

    private PendingIntent servicePendingIntent(String action, int reqCode) {
        Intent i = new Intent(this, AuraMediaService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return PendingIntent.getForegroundService(this, reqCode, i, flags);
        }
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private void loadArtworkAsync(String url) {
        if (url == null || url.isEmpty()) {
            return;
        }
        Bitmap cached = artworkCache.get(url);
        if (cached != null) {
            currentBitmap = cached;
            mainHandler.post(this::updateMetadataAndNotification);
            return;
        }
        artworkExecutor.execute(() -> {
            Bitmap loaded = null;
            // Load bundled Capacitor web assets (e.g. https://localhost/covers/261.jpg) directly from APK assets
            if (url.startsWith("data:image/")) {
                int commaIdx = url.indexOf(',');
                if (commaIdx > 0) {
                    try {
                        byte[] decoded = Base64.decode(url.substring(commaIdx + 1), Base64.DEFAULT);
                        loaded = BitmapFactory.decodeByteArray(decoded, 0, decoded.length);
                    } catch (Exception ignored) {}
                }
            } else if (url.startsWith("https://localhost/") || url.startsWith("./") || url.startsWith("/")) {
                String rel = url.replace("https://localhost/", "").replaceFirst("^\\./", "").replaceFirst("^/", "");
                rel = Uri.decode(rel);
                if (!rel.contains("..")) {
                    try (InputStream is = getAssets().open("public/" + rel)) {
                        loaded = BitmapFactory.decodeStream(is);
                    } catch (Exception ignored) {}
                }
            } else if (url.startsWith("https://")) {
                HttpURLConnection conn = null;
                try {
                    URL u = new URL(url);
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(5000);
                    conn.setInstanceFollowRedirects(true);
                    if (conn.getResponseCode() == HttpURLConnection.HTTP_OK) {
                        try (InputStream is = conn.getInputStream()) {
                            loaded = BitmapFactory.decodeStream(is);
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
            if (loaded == null) {
                try {
                    loaded = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
                } catch (Exception ignored) {}
            }
            if (loaded != null) {
                int w = loaded.getWidth();
                int h = loaded.getHeight();
                int maxDim = 512;
                if (w > maxDim || h > maxDim) {
                    float scale = Math.min((float) maxDim / w, (float) maxDim / h);
                    int nw = Math.max(1, Math.round(w * scale));
                    int nh = Math.max(1, Math.round(h * scale));
                    Bitmap scaled = Bitmap.createScaledBitmap(loaded, nw, nh, true);
                    loaded.recycle();
                    loaded = scaled;
                }
                artworkCache.put(url, loaded);
                final Bitmap finalBmp = loaded;
                mainHandler.post(() -> {
                    if (url.equals(currentArtworkUrl)) {
                        currentBitmap = finalBmp;
                        updateMetadataAndNotification();
                    }
                });
            }
        });
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "تشغيل الموسيقى (AURA.WAV)",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("التحكم بالتشغيل في الخلفية وشاشة القفل والبلوتوث");
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private static String nonEmpty(String val, String fallback) {
        return (val != null && !val.trim().isEmpty()) ? val : fallback;
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        currentIsPlaying = false;
        unregisterNoisyReceiver();
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
        }
        if (audioManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
            audioManager.abandonAudioFocusRequest(audioFocusRequest);
        }
        artworkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
