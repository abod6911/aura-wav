import { useCallback, useEffect, useRef } from 'react';

export interface SpringPressOptions {
  /** Uniform squash held while the pointer is down (1 = none). */
  pressScale?: number;
  /** Extra horizontal nudge (px) applied while held — transport pair indicator. */
  pressOffset?: number;
}

interface SpringValues {
  press: number;
  vPress: number;
  dragX: number;
  vDragX: number;
  dragY: number;
  vDragY: number;
  pushX: number;
  vPushX: number;
}

const DT = 1 / 60;

// Slower, Apple-like constants (damping ratio ζ = C / 2√K).
const PRESS_DOWN_K = 380;
const PRESS_DOWN_C = 34; // ζ ≈ 0.87 — squash in, no bounce
const PRESS_UP_K = 260;
const PRESS_UP_C = 13; // ζ ≈ 0.40 — soft overshoot past rest
const DRAG_K = 200;
const DRAG_C = 5.6; // ζ ≈ 0.20 — long, visible wobble on release
const PUSH_K = 260;
const PUSH_C = 14; // ζ ≈ 0.43 — neighbour push and back
const PULL = 72; // px of drag before resistance halves the follow
const STRETCH = 0.52; // fraction of the button's size it can stretch by
const MAX_STRETCH = 1.4;
const THROW = 0.1; // how much pointer velocity is carried into the release

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);

/**
 * Pointer-driven button physics modelled on the MatrixWave `liquidPress`
 * modifier: 360° resisted drag, the surface stays anchored and stretches
 * toward the pointer, and everything settles on a slow spring.
 */
export function useSpringPress(opts: SpringPressOptions = {}) {
  const { pressScale = 0.87, pressOffset = 0 } = opts;

  const ref = useRef<HTMLButtonElement | null>(null);
  const values = useRef<SpringValues>({
    press: 0,
    vPress: 0,
    dragX: 0,
    vDragX: 0,
    dragY: 0,
    vDragY: 0,
    pushX: 0,
    vPushX: 0,
  });
  const raf = useRef<number | null>(null);
  const held = useRef(false);
  const pressTarget = useRef(0);
  const size = useRef({ w: 44, h: 44 });
  const lastPointer = useRef({ x: 0, y: 0, t: 0 });
  const pointerVelocity = useRef({ x: 0, y: 0 });
  const pushOffset = useRef(0);
  const pressOrigin = useRef({ x: 0, y: 0 });

  const paint = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { press, dragX, dragY, pushX } = values.current;
    const { w, h } = size.current;

    const stretchX = clamp(Math.abs(dragX) / w, 0, MAX_STRETCH) * STRETCH;
    const stretchY = clamp(Math.abs(dragY) / h, 0, MAX_STRETCH) * STRETCH;
    // The press squash fades out once the pointer starts pulling, so a drag is
    // pure stretch instead of squash-vs-stretch cancellation.
    const squashFade = 1 - Math.min(1, Math.hypot(dragX, dragY) / 24);
    const squash = 1 - press * (1 - pressScale) * squashFade;

    const sx = (1 + stretchX) * squash;
    const sy = (1 + stretchY) * squash;

    // Anchored stretch: the edge opposite the pointer stays put.
    const anchorX = (dragX >= 0 ? 0.5 : -0.5) * w * stretchX;
    const anchorY = (dragY >= 0 ? 0.5 : -0.5) * h * stretchY;

    const tx = pushX + pressOffset * press + anchorX;
    const ty = anchorY;

    el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
  }, [pressOffset, pressScale]);

  const step = useCallback(() => {
    raf.current = null;
    const v = values.current;
    let moving = false;

    // press — quick squash in, slower spring out
    const pk = pressTarget.current > v.press ? PRESS_DOWN_K : PRESS_UP_K;
    const pc = pressTarget.current > v.press ? PRESS_DOWN_C : PRESS_UP_C;
    v.vPress += (-pk * (v.press - pressTarget.current) - pc * v.vPress) * DT;
    v.press += v.vPress * DT;

    // drag — springs home only after the pointer lets go
    if (!held.current) {
      v.vDragX += (-DRAG_K * v.dragX - DRAG_C * v.vDragX) * DT;
      v.vDragY += (-DRAG_K * v.dragY - DRAG_C * v.vDragY) * DT;
      v.dragX += v.vDragX * DT;
      v.dragY += v.vDragY * DT;
    }

    // neighbour push
    v.vPushX += (-PUSH_K * (v.pushX - pushOffset.current) - PUSH_C * v.vPushX) * DT;
    v.pushX += v.vPushX * DT;

    moving =
      Math.abs(v.press - pressTarget.current) > 0.0015 ||
      Math.abs(v.vPress) > 0.012 ||
      Math.abs(v.dragX) > 0.0015 ||
      Math.abs(v.dragY) > 0.0015 ||
      Math.abs(v.vDragX) > 0.012 ||
      Math.abs(v.vDragY) > 0.012 ||
      Math.abs(v.pushX - pushOffset.current) > 0.0015 ||
      Math.abs(v.vPushX) > 0.012;

    if (!moving) {
      v.press = pressTarget.current;
      v.vPress = 0;
      v.dragX = 0;
      v.dragY = 0;
      v.vDragX = 0;
      v.vDragY = 0;
      v.pushX = pushOffset.current;
      v.vPushX = 0;
    }

    paint();
    if (moving) raf.current = requestAnimationFrame(step);
  }, [paint]);

  const kick = useCallback(() => {
    if (raf.current === null) raf.current = requestAnimationFrame(step);
  }, [step]);

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    },
    [],
  );

  /** Neighbour push in px (springs independently of the held state). */
  const setOffset = useCallback(
    (px: number) => {
      if (pushOffset.current === px) return;
      pushOffset.current = px;
      kick();
    },
    [kick],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const el = e.currentTarget as HTMLElement;
      const rect = el.getBoundingClientRect();
      size.current = { w: Math.max(rect.width, 1), h: Math.max(rect.height, 1) };
      held.current = true;
      pressTarget.current = 1;
      pressOrigin.current = { x: e.clientX, y: e.clientY };
      lastPointer.current = { x: e.clientX, y: e.clientY, t: performance.now() };
      pointerVelocity.current = { x: 0, y: 0 };
      values.current.dragX = 0;
      values.current.dragY = 0;
      values.current.vDragX = 0;
      values.current.vDragY = 0;
      kick();
      try {
        el.setPointerCapture?.(e.pointerId);
      } catch {
        /* best-effort */
      }
    },
    [kick],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!held.current) return;
      const now = performance.now();
      const dt = Math.max(8, now - lastPointer.current.t);
      pointerVelocity.current = {
        x: ((e.clientX - lastPointer.current.x) / dt) * 1000,
        y: ((e.clientY - lastPointer.current.y) / dt) * 1000,
      };
      lastPointer.current = { x: e.clientX, y: e.clientY, t: now };

      const rawX = e.clientX - pressOrigin.current.x;
      const rawY = e.clientY - pressOrigin.current.y;
      const dist = Math.hypot(rawX, rawY);
      const resisted = 1 + dist / PULL;
      values.current.dragX = rawX / resisted;
      values.current.dragY = rawY / resisted;
      kick();
    },
    [kick],
  );

  const release = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    pressTarget.current = 0;
    // carry the throw so a flick returns harder than a slow pull
    values.current.vDragX = pointerVelocity.current.x * THROW;
    values.current.vDragY = pointerVelocity.current.y * THROW;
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
