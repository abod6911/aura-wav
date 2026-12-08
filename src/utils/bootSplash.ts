/**
 * Controls the static boot splash painted by index.html (#app-splash).
 *
 * The splash lives OUTSIDE #root, so React never removes it abruptly. The app renders invisibly
 * underneath, and once it is actually ready we cross-fade the splash away in a single GPU pass
 * (opacity + transform only), then drop it from the DOM.
 */

export const BOOT_SPLASH_ID = 'app-splash';
/** Never flash the splash for less than this (measured from first HTML paint). */
export const BOOT_SPLASH_MIN_MS = 650;
/** Matches the CSS transition on #app-splash in index.html. */
export const BOOT_SPLASH_FADE_MS = 520;

let dismissPromise: Promise<void> | null = null;

const getDocument = (): Document | null =>
  typeof document !== 'undefined' ? document : null;

const prefersReducedMotion = (): boolean => {
  try {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

export function isBootSplashVisible(): boolean {
  const el = getDocument()?.getElementById(BOOT_SPLASH_ID);
  return Boolean(el && !el.classList.contains('is-leaving'));
}

/** Milliseconds the splash has been on screen (relative to the inline boot clock in index.html). */
export function getBootElapsedMs(): number {
  if (typeof performance === 'undefined' || typeof performance.now !== 'function') return Infinity;
  const t0 = typeof window !== 'undefined'
    ? Number((window as unknown as { __auraBootT0?: number }).__auraBootT0 ?? 0)
    : 0;
  return Math.max(0, performance.now() - t0);
}

/** Cross-fades the boot splash out. Idempotent: safe to call many times / under StrictMode. */
export function dismissBootSplash(): Promise<void> {
  if (dismissPromise) return dismissPromise;
  const el = getDocument()?.getElementById(BOOT_SPLASH_ID);
  if (!el) {
    dismissPromise = Promise.resolve();
    return dismissPromise;
  }

  dismissPromise = new Promise<void>((resolve) => {
    el.classList.add('is-leaving');
    const fadeMs = prefersReducedMotion() ? 180 : BOOT_SPLASH_FADE_MS;
    globalThis.setTimeout(() => {
      el.parentNode?.removeChild(el);
      resolve();
    }, fadeMs + 60);
  });
  return dismissPromise;
}

/** Test-only reset hook. */
export function __resetBootSplashForTests(): void {
  dismissPromise = null;
}
