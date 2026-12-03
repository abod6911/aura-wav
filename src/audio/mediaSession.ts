import { Track } from '../types';
import { getOfflineArtworkUrl, getSynchronousOfflineArtworkUrl } from '../utils/offlineStorage';
import {
  initAndroidMediaBridge,
  syncAndroidMediaMetadata,
  syncAndroidMediaPosition,
} from './androidMediaBridge';
import { resolveBaseAssetUrl } from '../utils/urlUtils';

export interface MediaSessionCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (time: number) => void;
  onBackPressed?: () => boolean;
}

const ARTWORK_SIZES = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'] as const;

function buildArtworkObjects(url: string): MediaImage[] {
  const isPng = url.toLowerCase().endsWith('.png');
  return ARTWORK_SIZES.map((size) => ({
    src: url,
    sizes: size,
    type: isPng ? 'image/png' : 'image/jpeg',
  }));
}

let activeCallbacks: MediaSessionCallbacks | null = null;
let isHandlersBound = false;
let lastPositionUpdate = 0;
let lastReportedTime = 0;

/**
 * Register global MediaSession action handlers early so iOS WebKit and Android Chrome bind the playback notification.
 */
export function initMediaSessionHandlers(callbacks: MediaSessionCallbacks): void {
  activeCallbacks = callbacks;
  initAndroidMediaBridge(callbacks);

  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }

  // Declare audio intent on iOS 16.4+
  if ('audioSession' in navigator) {
    try {
      (navigator as unknown as { audioSession: { type: string } }).audioSession.type = 'playback';
    } catch {}
  }

  // Only bind OS action handlers once to prevent memory churn and redundant IPC calls
  if (isHandlersBound) {
    return;
  }
  isHandlersBound = true;

  // NOTE: On iOS Safari / WebKit, registering 'seekbackward' or 'seekforward' causes the
  // lock screen, Control Center, and headphone transport slots to show +/-10s skip buttons
  // instead of Previous/Next track controls. Keeping only track transport + seekto guarantees
  // headphones (AirPods/Bluetooth AVRCP) and lockscreen always control Next/Previous track.
  const actions: [MediaSessionAction, (details: MediaSessionActionDetails) => void][] = [
    ['play', () => activeCallbacks?.onPlay()],
    ['pause', () => activeCallbacks?.onPause()],
    ['nexttrack', () => activeCallbacks?.onNext()],
    ['previoustrack', () => activeCallbacks?.onPrevious()],
    [
      'seekto',
      (details: MediaSessionActionDetails) => {
        if (details.seekTime !== undefined) {
          activeCallbacks?.onSeek(details.seekTime);
        }
      },
    ],
    ['stop', () => activeCallbacks?.onPause()],
  ];

  actions.forEach(([action, handler]) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // Ignore unsupported platform actions
    }
  });

  // Explicitly clear seekbackward/seekforward so previous/next track always take priority on iOS
  (['seekbackward', 'seekforward'] as MediaSessionAction[]).forEach((action) => {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch {}
  });
}

/**
 * Native OS, Dynamic Island, Lock screen, and CarPlay/Android Auto MediaSession integration
 */
export function updateMediaSession(
  track: Track | null,
  isPlaying: boolean,
  callbacks: MediaSessionCallbacks
): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }

  activeCallbacks = callbacks;

  if (!track) {
    try {
      navigator.mediaSession.playbackState = 'none';
    } catch {}
    return;
  }

  // Declare audio intent on iOS 16.4+
  if ('audioSession' in navigator) {
    try {
      (navigator as unknown as { audioSession: { type: string } }).audioSession.type = 'playback';
    } catch {}
  }

  // 1. Sync Document Title
  if (typeof document !== 'undefined') {
    document.title = `${track.title} — ${track.artist} | AuraWave`;
  }

  const fallbackIcon = resolveBaseAssetUrl('icons/icon-512.png');
  let rawArtwork = track.artworkUrl || track.coverUrl || fallbackIcon;
  const syncOfflineArt = getSynchronousOfflineArtworkUrl(track.id);
  if (syncOfflineArt) {
    rawArtwork = syncOfflineArt;
  } else if (rawArtwork.includes('.svg') || rawArtwork.startsWith('data:image/svg')) {
    rawArtwork = fallbackIcon;
  }

  let fullArtworkUrl: string;
  try {
    if (rawArtwork.startsWith('http://') || rawArtwork.startsWith('https://') || rawArtwork.startsWith('blob:')) {
      fullArtworkUrl = rawArtwork;
    } else {
      const resolvedRelative = rawArtwork.startsWith('/') && import.meta.env.BASE_URL !== '/'
        ? resolveBaseAssetUrl(rawArtwork)
        : rawArtwork;
      fullArtworkUrl = new URL(resolvedRelative, window.location.href).href;
    }
  } catch {
    fullArtworkUrl = new URL(fallbackIcon, window.location.href).href;
  }

  // 2. Set Immediate Metadata with Absolute URLs
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || 'AuraWave',
      artwork: buildArtworkObjects(fullArtworkUrl),
    });
  } catch (err) {
    console.warn('[MediaSession] Initial MediaMetadata error:', err);
  }

  // Check for stored offline artwork in Dexie to guarantee lock screen display in airplane mode
  // Assign a fresh MediaMetadata instance so WebKit/Chrome actually refreshes the lock screen artwork
  if (!syncOfflineArt && track.id) {
    const capturedTrackId = track.id;
    getOfflineArtworkUrl(capturedTrackId).then((localUrl) => {
      if (localUrl && navigator.mediaSession.metadata?.title === track.title) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artist,
            album: track.album || 'AuraWave',
            artwork: buildArtworkObjects(localUrl),
          });
        } catch {}
      }
    }).catch(() => {});
  }

  try {
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch (err) {
    console.warn('[MediaSession] PlaybackState error:', err);
  }

  // 3. Sync with Native Android MediaSession / Foreground Service (Bluetooth AVRCP + Lock Screen)
  syncAndroidMediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || 'AuraWave',
    artworkUrl: fullArtworkUrl,
    duration: track.duration || 0,
    currentTime: 0,
    isPlaying,
  });

  // 4. Ensure action handlers are bound to active window
  initMediaSessionHandlers(callbacks);
}

/**
 * Synchronize Lock-Screen & Dynamic Island Position State
 */
export function updateMediaSessionPosition(
  duration: number,
  currentTime: number,
  playbackRate = 1,
  force = false
): void {
  if (
    typeof navigator === 'undefined' ||
    !('mediaSession' in navigator) ||
    !('setPositionState' in navigator.mediaSession)
  ) {
    return;
  }

  const now = Date.now();
  const timeJump = Math.abs(currentTime - lastReportedTime) > 2;

  // Throttle to avoid flooding WebKit/mediaremoted IPC on iOS unless forced (seek / track switch / pause)
  if (!force && !timeJump && now - lastPositionUpdate < 1000) {
    return;
  }
  lastPositionUpdate = now;
  lastReportedTime = currentTime;

  syncAndroidMediaPosition(duration, currentTime, playbackRate > 0, force);

  if (isFinite(duration) && duration > 0 && isFinite(currentTime) && currentTime >= 0) {
    try {
      navigator.mediaSession.setPositionState({
        duration: Math.max(duration, 0.1),
        playbackRate: playbackRate >= 0 ? playbackRate : 1,
        position: Math.max(0, Math.min(currentTime, duration)),
      });
    } catch {}
  }
}
