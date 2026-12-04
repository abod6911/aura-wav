import { Track } from '../types';
import { getOfflineArtworkUrl, getSynchronousOfflineArtworkUrl } from '../utils/offlineStorage';
import {
  getNativePlaybackTiming,
  initAndroidMediaBridge,
  isNativeMobileMedia,
  stopNativeMediaService,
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
let activeTrackId: string | null = null;
let isHandlersBound = false;
let isIOSWebViewMediaCleared = false;
let lastPositionUpdate = 0;
let lastReportedTime = 0;

function resolveAbsoluteArtworkUrl(raw: string, fallbackIcon: string): string {
  try {
    if (
      raw.startsWith('http://') ||
      raw.startsWith('https://') ||
      raw.startsWith('blob:') ||
      raw.startsWith('data:image/')
    ) {
      return raw;
    }
    const resolvedRelative =
      raw.startsWith('/') && import.meta.env.BASE_URL !== '/'
        ? resolveBaseAssetUrl(raw)
        : raw;
    return new URL(resolvedRelative, window.location.href).href;
  } catch {
    return new URL(fallbackIcon, window.location.href).href;
  }
}

async function blobUrlToDataUrl(blobUrl: string): Promise<string | null> {
  try {
    const res = await fetch(blobUrl);
    const blob = await res.blob();
    if (!blob || blob.size === 0 || blob.size > 1_500_000) return null;
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * Prevent WKWebView's browser navigator.mediaSession from clobbering native Swift
 * MPNowPlayingInfoCenter / MPRemoteCommandCenter (Dynamic Island & Lock Screen).
 */
function clearWebViewMediaSessionOnNativeIOS(): void {
  if (isIOSWebViewMediaCleared || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }
  isIOSWebViewMediaCleared = true;
  const actionsToClear: MediaSessionAction[] = [
    'play',
    'pause',
    'nexttrack',
    'previoustrack',
    'seekto',
    'stop',
    'seekbackward',
    'seekforward',
  ];
  actionsToClear.forEach((action) => {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch {}
  });
  try {
    navigator.mediaSession.metadata = null;
  } catch {}
}

/**
 * Register global MediaSession action handlers early so iOS WebKit and Android Chrome bind the playback notification.
 */
export function initMediaSessionHandlers(callbacks: MediaSessionCallbacks): void {
  activeCallbacks = callbacks;
  initAndroidMediaBridge(callbacks);

  // On native iOS & Android Capacitor builds, AuraNativeMedia owns the OS media session exclusively
  // (MPNowPlayingInfoCenter on iOS, AuraMediaService MediaSessionCompat on Android); never bind
  // competing WebView navigator.mediaSession handlers.
  if (isNativeMobileMedia()) {
    clearWebViewMediaSessionOnNativeIOS();
    return;
  }

  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return;
  }

  // Declare audio intent on iOS 16.4+ Safari/PWA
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
 * Native OS, Dynamic Island, Lock screen, Samsung Now Bar, and Bluetooth AVRCP MediaSession integration
 */
export function updateMediaSession(
  track: Track | null,
  isPlaying: boolean,
  callbacks: MediaSessionCallbacks
): void {
  activeCallbacks = callbacks;
  const nativeMobile = isNativeMobileMedia();
  const hasWebMediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator;

  if (!track) {
    activeTrackId = null;
    stopNativeMediaService();
    if (!nativeMobile && hasWebMediaSession) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch {}
    }
    return;
  }

  const trackChanged = activeTrackId !== track.id;
  activeTrackId = track.id;

  // 1. Sync Document Title
  if (typeof document !== 'undefined') {
    document.title = `${track.title} — ${track.artist} | AURA.WAV`;
  }

  const fallbackIcon = resolveBaseAssetUrl('icons/icon-512.png');
  let baseArtwork = track.artworkUrl || track.coverUrl || fallbackIcon;
  if (baseArtwork.includes('.svg') || baseArtwork.startsWith('data:image/svg')) {
    baseArtwork = fallbackIcon;
  }
  const resolvedBaseArtworkUrl = resolveAbsoluteArtworkUrl(baseArtwork, fallbackIcon);

  const syncOfflineArt = getSynchronousOfflineArtworkUrl(track.id);
  const fullArtworkUrl = syncOfflineArt
    ? resolveAbsoluteArtworkUrl(syncOfflineArt, fallbackIcon)
    : resolvedBaseArtworkUrl;

  // Native Java/Swift cannot fetch WKWebView/WebView blob: ObjectURLs directly;
  // prefer the absolute https/bundle/data URL immediately, and convert blob: to base64 data URI only when needed.
  const nativeArtworkUrl = fullArtworkUrl.startsWith('blob:')
    ? (resolvedBaseArtworkUrl.startsWith('blob:') ? resolveAbsoluteArtworkUrl(fallbackIcon, fallbackIcon) : resolvedBaseArtworkUrl)
    : fullArtworkUrl;

  const timing = getNativePlaybackTiming();
  const effectiveDuration = track.duration && track.duration > 0 ? track.duration : timing.duration;
  const effectiveTime = trackChanged ? 0 : timing.currentTime;

  // 2. Sync Native Android (Foreground Service + Samsung Now Bar) / Native iOS (MPNowPlayingInfoCenter + Dynamic Island)
  syncAndroidMediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || 'AURA.WAV',
    artworkUrl: nativeArtworkUrl,
    duration: effectiveDuration,
    currentTime: effectiveTime,
    isPlaying,
  });

  // If a local imported track only has a blob: artwork URL on native mobile, convert to data:image/... off the critical path
  if (isNativeMobileMedia() && resolvedBaseArtworkUrl.startsWith('blob:') && track.id) {
    const capturedTrackId = track.id;
    blobUrlToDataUrl(resolvedBaseArtworkUrl).then((dataUrl) => {
      if (dataUrl && activeTrackId === capturedTrackId) {
        const latestTiming = getNativePlaybackTiming();
        syncAndroidMediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album || 'AURA.WAV',
          artworkUrl: dataUrl,
          duration: effectiveDuration || latestTiming.duration,
          currentTime: latestTiming.currentTime,
          isPlaying,
        });
      }
    }).catch(() => {});
  }

  // 3. On native iOS & Android Capacitor builds, do NOT write to WebView's navigator.mediaSession
  // so the native plugin exclusively owns Dynamic Island / Lock Screen / Samsung Now Bar.
  if (nativeMobile) {
    initMediaSessionHandlers(callbacks);
    return;
  }

  if (!hasWebMediaSession) {
    initMediaSessionHandlers(callbacks);
    return;
  }

  // Declare audio intent on iOS 16.4+ Safari/PWA
  if ('audioSession' in navigator) {
    try {
      (navigator as unknown as { audioSession: { type: string } }).audioSession.type = 'playback';
    } catch {}
  }

  // 4. Set Web MediaSession Metadata with Absolute URLs
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || 'AURA.WAV',
      artwork: buildArtworkObjects(fullArtworkUrl),
    });
  } catch (err) {
    console.warn('[MediaSession] Initial MediaMetadata error:', err);
  }

  // Check for stored offline artwork in Dexie to guarantee lock screen display in airplane mode
  if (!syncOfflineArt && track.id) {
    const capturedTrackId = track.id;
    getOfflineArtworkUrl(capturedTrackId).then((localUrl) => {
      if (localUrl && activeTrackId === capturedTrackId && navigator.mediaSession.metadata?.title === track.title) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artist,
            album: track.album || 'AURA.WAV',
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

  // 5. Ensure action handlers are bound to active window
  initMediaSessionHandlers(callbacks);
}

/**
 * Synchronize Lock-Screen, Samsung Now Bar & Dynamic Island Position State
 */
export function updateMediaSessionPosition(
  duration: number,
  currentTime: number,
  playbackRate = 1,
  force = false
): void {
  const now = Date.now();
  const timeJump = Math.abs(currentTime - lastReportedTime) > 2;

  // Throttle to avoid flooding IPC unless forced (seek / track switch / play / pause)
  if (!force && !timeJump && now - lastPositionUpdate < 1000) {
    return;
  }
  lastPositionUpdate = now;
  lastReportedTime = currentTime;

  syncAndroidMediaPosition(duration, currentTime, playbackRate > 0, force);

  // Native iOS & Android Capacitor use native MediaSession plugins exclusively
  if (isNativeMobileMedia()) {
    return;
  }

  if (
    typeof navigator === 'undefined' ||
    !('mediaSession' in navigator) ||
    !('setPositionState' in navigator.mediaSession)
  ) {
    return;
  }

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
