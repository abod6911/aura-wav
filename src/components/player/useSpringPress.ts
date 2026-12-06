import { useCallback, useEffect, useRef } from 'react';

export interface SpringPressOptions {
  /** Scale held while the pointer is down. */
  pressScale?: number;
  /** Horizontal nudge (px) applied while held — used by the transport pair. */
  pressOffset?: number;
  /** Stiffness / damping of the horizontal spring. */
  k?: number;
  c?: number;
}

interface SpringState {
  x: number;
  vx: number;
  tx: number;
  s: number;
  vs: number;
  ts: number;
}

// ζ = 15 / (2 * √560) ≈ 0.32 → one clear overshoot past the rest scale.
const SCALE_K = 560;
const SCALE_C = 15;
const DT = 1 / 60;

/**
 * Live spring for pointer-driven buttons: press squash, free drag with a
 * carried throw, and a neighbour push offset. Runs only while something moves.
 */
export function useSpringPress(opts: SpringPressOptions = {}) {
  const { pressScale = 0.87, pressOffset = 0, k = 420, c = 18 } = opts;

  const ref = useRef<HTMLButtonElement | null>(null);
  const state = useRef<SpringState>({ x: 0, vx: 0, tx: 0, s: 1, vs: 0, ts: 1 });
  const raf = useRef<number | null>(null);
  const held = useRef(false);
  const offset = useRef(0);
  const startX = useRef<number | null>(null);
  const lastX = useRef(0);
  const lastT = useRef(0);
  const velocity = useRef(0);

  const paint = () => {
    const el = ref.current;
    if (!el) return;
    const { x, s } = state.current;
    el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${s.toFixed(3)})`;
  };

  const step = useCallback(() => {
    raf.current = null;
    const st = state.current;

    st.vx += (-k * (st.x - st.tx) - c * st.vx) * DT;
    st.x += st.vx * DT;
    st.vs += (-SCALE_K * (st.s - st.ts) - SCALE_C * st.vs) * DT;
    st.s += st.vs * DT;

    const settled =
      Math.abs(st.x - st.tx) < 0.0015 &&
      Math.abs(st.vx) < 0.012 &&
      Math.abs(st.s - st.ts) < 0.0005 &&
      Math.abs(st.vs) < 0.006;

    if (settled) {
      st.x = st.tx;
      st.vx = 0;
      st.s = st.ts;
      st.vs = 0;
      paint();
      return;
    }

    paint();
    raf.current = requestAnimationFrame(step);
  }, [k, c]);

  const kick = useCallback(() => {
    if (raf.current === null) raf.current = requestAnimationFrame(step);
  }, [step]);

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    },
    [],
  );

  /** Neighbour push: springs to `px` without touching the held state. */
  const setOffset = useCallback(
    (px: number) => {
      if (offset.current === px) return;
      offset.current = px;
      if (!held.current) {
        state.current.tx = px;
        kick();
      }
    },
    [kick],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      held.current = true;
      startX.current = e.clientX;
      lastX.current = e.clientX;
      lastT.current = performance.now();
      velocity.current = 0;
      state.current.ts = pressScale;
      state.current.tx = offset.current + pressOffset;
      kick();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        /* pointer capture is best-effort */
      }
    },
    [kick, pressOffset, pressScale],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!held.current || startX.current === null) return;
      const now = performance.now();
      const dt = Math.max(8, now - lastT.current);
      velocity.current = ((e.clientX - lastX.current) / dt) * 1000;
      lastX.current = e.clientX;
      lastT.current = now;
      state.current.tx = offset.current + (e.clientX - startX.current) * 0.9;
      kick();
    },
    [kick],
  );

  const release = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    startX.current = null;
    state.current.ts = 1;
    state.current.tx = offset.current;
    state.current.vx = velocity.current * 0.16; // carry the throw
    kick();
  }, [kick]);

  return {
    ref,
    onPointerDown,
    onPointerMove,
    onPointerUp: release,
    onPointerCancel: release,
    setOffset,
  };
}
