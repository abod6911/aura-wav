import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOOT_SPLASH_FADE_MS,
  __resetBootSplashForTests,
  dismissBootSplash,
  isBootSplashVisible,
} from '../utils/bootSplash';

type FakeEl = {
  classList: { set: Set<string>; add: (c: string) => void; contains: (c: string) => boolean };
  parentNode: { removeChild: (el: FakeEl) => void } | null;
};

function installFakeSplash() {
  const removed: FakeEl[] = [];
  const set = new Set<string>();
  const el: FakeEl = {
    classList: { set, add: (c) => set.add(c), contains: (c) => set.has(c) },
    parentNode: null,
  };
  el.parentNode = {
    removeChild: (child) => {
      removed.push(child);
      child.parentNode = null;
      present = false;
    },
  };
  let present = true;
  vi.stubGlobal('document', {
    getElementById: (id: string) => (id === 'app-splash' && present ? el : null),
  });
  return { el, removed };
}

describe('Boot splash entrance controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetBootSplashForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    __resetBootSplashForTests();
  });

  it('cross-fades (is-leaving) first, removes the node only after the fade, and is idempotent', async () => {
    const { el, removed } = installFakeSplash();
    expect(isBootSplashVisible()).toBe(true);

    const p1 = dismissBootSplash();
    const p2 = dismissBootSplash(); // StrictMode / double effect must not restart the fade
    expect(p1).toBe(p2);
    expect(el.classList.contains('is-leaving')).toBe(true);
    expect(isBootSplashVisible()).toBe(false);
    expect(removed).toHaveLength(0); // never ripped out mid-frame

    vi.advanceTimersByTime(BOOT_SPLASH_FADE_MS + 100);
    await p1;
    expect(removed).toEqual([el]);
  });

  it('resolves immediately when there is no splash in the DOM', async () => {
    vi.stubGlobal('document', { getElementById: () => null });
    await expect(dismissBootSplash()).resolves.toBeUndefined();
    expect(isBootSplashVisible()).toBe(false);
  });
});
