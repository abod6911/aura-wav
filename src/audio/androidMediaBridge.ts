import { registerPlugin } from '@capacitor/core';
import { isAndroidDevice, isIOSDevice, isCapacitorNative } from '../core/audio/deviceAudioPolicy';
import { djAudioEngine } from '../lib/audioEngine';

export interface NativeMediaStatePayload {
  title: string;
  artist: string;
  album: string;
  artworkUrl: string;
  duration: number;
  currentTime: number;
  isPlaying: boolean;
}

export interface NativeMediaCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (time: number) => void;
  onBackPressed?: () => boolean;
}

interface AuraNativeMediaPlugin {
  updatePlaybackState(payload: NativeMediaStatePayload): Promise<void>;
  setPlaybackPosition(payload: { duration: number; currentTime: number; isPlaying: boolean }): Promise<void>;
  stopService(): Promise<void>;
  minimizeApp(): Promise<void>;
  addListener(
    eventName: 'mediaAction',
    listenerFunc: (data: { action: string; seekTime?: number }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'hardwareBack',
    listenerFunc: () => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const AuraNativeMedia = registerPlugin<AuraNativeMediaPlugin>('AuraNativeMedia');

let isBridgeInitialized = false;
let latestCallbacks: NativeMediaCallbacks | null = null;
let lastPositionSyncMs = 0;

/**
 * Active on Native iOS Capacitor builds where Swift AuraNativeMediaPlugin exclusively owns
 * MPNowPlayingInfoCenter & MPRemoteCommandCenter (preventing WKWebView navigator.mediaSession conflicts).
 */
export function isNativeIOSMedia(): boolean {
  return isCapacitorNative() && isIOSDevice();
}

/**
 * Active on both Native Android (Foreground Service + MediaSession / Samsung Now Bar)
 * and Native iOS (MPNowPlayingInfoCenter + MPRemoteCommandCenter / Dynamic Island).
 */
export function isNativeMobileMedia(): boolean {
  return isCapacitorNative() && (isAndroidDevice() || isIOSDevice());
}

export function getNativePlaybackTiming(): { currentTime: number; duration: number } {
  try {
    const cur = djAudioEngine.getCurrentTime();
    const dur = djAudioEngine.getDuration();
    return {
      currentTime: Number.isFinite(cur) && cur >= 0 ? cur : 0,
      duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
    };
  } catch {
    return { currentTime: 0, duration: 0 };
  }
}

export function initAndroidMediaBridge(callbacks: NativeMediaCallbacks): void {
  latestCallbacks = callbacks;
  if (!isNativeMobileMedia() || isBridgeInitialized) return;
  isBridgeInitialized = true;

  AuraNativeMedia.addListener('mediaAction', (data) => {
    const cb = latestCallbacks;
    if (!cb || !data?.action) return;
    switch (data.action) {
      case 'play':
        cb.onPlay();
        break;
      case 'pause':
      case 'stop':
        cb.onPause();
        break;
      case 'next':
        cb.onNext();
        break;
      case 'previous':
        cb.onPrevious();
        break;
      case 'seekto':
        if (typeof data.seekTime === 'number' && isFinite(data.seekTime)) {
          cb.onSeek(data.seekTime);
        }
        break;
      case 'duck':
        djAudioEngine.setDucking(true);
        break;
      case 'unduck':
        djAudioEngine.setDucking(false);
        break;
    }
  }).catch(() => {});

  if (isAndroidDevice()) {
    AuraNativeMedia.addListener('hardwareBack', () => {
      const handled = latestCallbacks?.onBackPressed?.();
      if (!handled) {
        AuraNativeMedia.minimizeApp().catch(() => {});
      }
    }).catch(() => {});
  }
}

export function syncAndroidMediaMetadata(payload: NativeMediaStatePayload): void {
  if (!isNativeMobileMedia()) return;
  AuraNativeMedia.updatePlaybackState(payload).catch(() => {});
}

export function syncAndroidMediaPosition(duration: number, currentTime: number, isPlaying: boolean, force = false): void {
  if (!isNativeMobileMedia()) return;
  const now = Date.now();
  if (!force && now - lastPositionSyncMs < 1500) return;
  lastPositionSyncMs = now;
  AuraNativeMedia.setPlaybackPosition({
    duration: isFinite(duration) ? duration : 0,
    currentTime: isFinite(currentTime) ? currentTime : 0,
    isPlaying,
  }).catch(() => {});
}

export function stopNativeMediaService(): void {
  if (!isNativeMobileMedia()) return;
  AuraNativeMedia.stopService().catch(() => {});
}
