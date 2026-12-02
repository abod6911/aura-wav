/**
 * Mobile & Bluetooth Audio Policy Controller for AURA.WAV
 *
 * Manages device-level detection and user policy for Web Audio routing on Mobile/Bluetooth devices.
 *
 * - Direct Native Hardware Audio Mode (Default on iOS & Android / Mobile):
 *   Streams HTMLAudioElement directly to OS native audio output (Android AudioTrack / iOS CoreAudio)
 *   bypassing AudioContext, AudioWorklets, and createMediaElementSource entirely.
 *   This eliminates Bluetooth A2DP lag, crackling, buffer underruns, sample-rate mismatches,
 *   and OS background throttling in cars and on wireless headphones.
 *
 * - Advanced Studio DSP Mode (Default on Desktop, optional toggle on Mobile):
 *   Routes audio through the Web Audio graph (Equalizer, Bass Boost, Spatial Reverb, Karaoke)
 *   using latencyHint: 'playback' for clean hardware-buffered Bluetooth playback.
 */

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent);
}

export function isMobileDevice(): boolean {
  return isIOSDevice() || isAndroidDevice();
}

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') {
    return Boolean(cap.isNativePlatform());
  }
  return Boolean(cap.platform && cap.platform !== 'web');
}

/**
 * True ONLY when running on a local Vite dev/preview server (NOT inside Capacitor APK).
 * Inside Capacitor Android/iOS, hostname is localhost but /api/stream and /songs/ do not exist locally.
 */
export function isDevLocalServer(): boolean {
  if (typeof window === 'undefined' || isCapacitorNative()) return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.');
}

export const STORAGE_KEY_IOS_DSP = 'aura_ios_dsp_enabled';
export const STORAGE_KEY_MOBILE_DSP = 'aura_mobile_dsp_enabled';

/**
 * Whether advanced Web Audio DSP is enabled on the current mobile device.
 * Defaults to FALSE on iOS & Android so Bluetooth car audio and background playback
 * stream bit-perfectly with zero buffer lag or distortion.
 */
export function isMobileDspEnabled(): boolean {
  if (!isMobileDevice() && !isCapacitorNative()) return true;
  if (typeof localStorage === 'undefined') return false;
  const mobileVal = localStorage.getItem(STORAGE_KEY_MOBILE_DSP);
  if (mobileVal !== null) return mobileVal === 'true';
  // Preserve legacy iOS user preference if present
  const iosVal = localStorage.getItem(STORAGE_KEY_IOS_DSP);
  if (iosVal !== null) return iosVal === 'true';
  return false;
}

export function setMobileDspEnabled(enabled: boolean): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY_MOBILE_DSP, String(enabled));
    localStorage.setItem(STORAGE_KEY_IOS_DSP, String(enabled));
  }
}

export function isIOSDspEnabled(): boolean {
  return isMobileDspEnabled();
}

export function setIOSDspEnabled(enabled: boolean): void {
  setMobileDspEnabled(enabled);
}

/**
 * Direct Native Audio Mode is active on mobile/Capacitor unless Studio DSP is explicitly enabled.
 * Streams directly through OS native hardware audio stack (eliminating car Bluetooth jitter/delay).
 */
export function isDirectNativeAudioMode(): boolean {
  return (isMobileDevice() || isCapacitorNative()) && !isMobileDspEnabled();
}

/**
 * iOS Safari locks HTMLAudioElement.volume to read-only 1.0, whereas Android Chrome/WebView
 * supports smooth JS-driven HTMLAudioElement.volume crossfades even in Direct Native Mode.
 */
export function canAdjustElementVolume(): boolean {
  return !isIOSDevice();
}
