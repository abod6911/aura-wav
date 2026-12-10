import { useCallback, useEffect, useRef } from 'react';
import type { MotionValue } from 'framer-motion';

export interface SpringPressOptions {
  /** Extra horizontal nudge (px) applied while held — transport pair indicator. */
  pressOffset?: number;
  /** Resting-scale swell while the pointer is down. */
  pressScale?: number;
  /**
   * Multiplier applied on top of everything else, driven from outside so the
   * button can ride the same play/pause swell as the cover.
   */
  baseScale?: MotionValue<number>;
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
  /** Click bounce, a multiplier around 1 (only the play button kicks it). */
  pop: number;
  vPop: number;
}

const DT = 1 / 60;
const PHYSICS_DT = 1 / 120; // fixed sub-step, independent of display refresh

/* ── Apple liquid-glass button physics ──────────────────────────────────── */
const SPRING_K = 360; // stiffness
const SPRING_C = 13; // damping → ζ ≈ 0.34, clear overshoot, ~0.4s settle
const PRESS_SWELL = 1.09; // resting scale while held (spec: 1.08 – 1.12)
const PULL_C = 0.55; // asymptotic rubber-band constant
const PARALLEL_STRETCH = 0.004; // stretch per px of pull
const MAX_STRETCH = 0.15; // cap at 1.15×
const MOVE = 0.55; // fraction of the pull the button travels with
const THROW = 0.12; // pointer velocity carried into the release
const PUSH_K = 320;
const PUSH_C = 18; // neighbour push, ζ ≈ 0.50
const POP_K = 900; // click bounce: ζ ≈ 0.30, one clear swing past 1 and back
const POP_C = 18;
const POP_IMPULSE = 6.2; // ≈ +13% swell, then a ~7% dip on the way back

/**
 * Pointer-driven button physics from the Apple liquid-glass spec:
 * damped harmonic snap-back, asymptotic drag resistance, and
 * volume-preserving jelly deformation along the drag vector.
 */
export function useSpringPress(opts: SpringPressOptions = {}) {
  const { pressOffset = 0, pressScale = PRESS_SWELL, baseScale } = opts;
  const baseScaleRef = useRef(baseScale);
  baseScaleRef.current = baseScale;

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
    pop: 1,
    vPop: 0,
  });
  const raf = useRef<number | null>(null);
  const held = useRef(false);
  const lastFrameAt = useRef(0);
  const accumulator = useRef(0);
  const size = useRef({ w: 44, h: 44 });
  const pressOrigin = useRef({ x: 0, y: 0 });
  const lastPointer = useRef({ x: 0, y: 0, t: 0 });
  const pointerVelocity = useRef({ x: 0, y: 0 });
  const pushOffset = useRef(0);

  const paint = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { press, dragX, dragY, pushX } = values.current;

    // Jelly: stretch along the drag vector, compress perpendicular (volume ~1)
    const dist = Math.hypot(dragX, dragY);
    const sParallel = 1 + Math.min(dist * PARALLEL_STRETCH, MAX_STRETCH);
    const sPerp = Math.pow(sParallel, -0.5);

    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    if (dist > 0.01) {
      const theta = Math.atan2(dragY, dragX);
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      a = ct * ct * sParallel + st * st * sPerp;
      d = st * st * sParallel + ct * ct * sPerp;
      b = ct * st * (sParallel - sPerp);
      c = b;
    }

    // Press swell multiplies the whole deformation
    const ps = 1 + press * (pressScale - 1);
    const pop = values.current.pop * (baseScaleRef.current?.get() ?? 1);
    a *= ps * pop;
    b *= ps * pop;
    c *= ps * pop;
    d *= ps * pop;

    // The button also travels a fraction of the pull, so the stretch reads as
    // movement rather than a static bulge; springs back with the same curve.
    const tx = pushX + pressOffset * press + dragX * MOVE;
    const ty = dragY * MOVE;

    el.style.transform =
      `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) ` +
      `matrix(${a.toFixed(4)}, ${b.toFixed(4)}, ${c.toFixed(4)}, ${d.toFixed(4)}, 0, 0)`;
  }, [pressOffset, pressScale]);

  const step = useCallback(() => {
    raf.current = null;
    const v = values.current;

    // Real elapsed time, decoupled from the refresh rate: ProMotion iPhones
    // fire rAF at 120Hz, most Androids at 60Hz, so a per-frame fixed step
    // would make the same spring run twice as fast on one of them.
    const now = performance.now();
    const elapsed = lastFrameAt.current === 0 ? DT : (now - lastFrameAt.current) / 1000;
    lastFrameAt.current = now;
    // Clamp so a backgrounded tab does not replay seconds of physics at once.
    accumulator.current += Math.min(elapsed, 0.1);

    const integrate = (dt: number) => {
      const pressTarget = held.current ? 1 : 0;
      v.vPress += (-SPRING_K * (v.press - pressTarget) - SPRING_C * v.vPress) * dt;
      v.press += v.vPress * dt;

      if (!held.current) {
        v.vDragX += (-SPRING_K * v.dragX - SPRING_C * v.vDragX) * dt;
        v.vDragY += (-SPRING_K * v.dragY - SPRING_C * v.vDragY) * dt;
        v.dragX += v.vDragX * dt;
        v.dragY += v.vDragY * dt;
      }

      v.vPushX += (-PUSH_K * (v.pushX - pushOffset.current) - PUSH_C * v.vPushX) * dt;
      v.pushX += v.vPushX * dt;

      v.vPop += (-POP_K * (v.pop - 1) - POP_C * v.vPop) * dt;
      v.pop += v.vPop * dt;
    };

    // Fixed 120Hz sub-steps keep the integration stable and identical on
    // every display.
    while (accumulator.current >= PHYSICS_DT) {
      integrate(PHYSICS_DT);
      accumulator.current -= PHYSICS_DT;
    }

    const pressTarget = held.current ? 1 : 0;
    const moving =
      Math.abs(v.press - pressTarget) > 0.002 ||
      Math.abs(v.vPress) > 0.015 ||
      Math.abs(v.dragX) > 0.002 ||
      Math.abs(v.dragY) > 0.002 ||
      Math.abs(v.vDragX) > 0.015 ||
      Math.abs(v.vDragY) > 0.015 ||
      Math.abs(v.pushX - pushOffset.current) > 0.002 ||
      Math.abs(v.vPushX) > 0.015 ||
      Math.abs(v.pop - 1) > 0.002 ||
      Math.abs(v.vPop) > 0.015;

    if (!moving) {
      v.press = pressTarget;
      v.vPress = 0;
      v.dragX = 0;
      v.dragY = 0;
      v.vDragX = 0;
      v.vDragY = 0;
      v.pushX = pushOffset.current;
      v.vPushX = 0;
      v.pop = 1;
      v.vPop = 0;
      accumulator.current = 0;
      lastFrameAt.current = 0;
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

  // The outside scale animates on its own clock: repaint while it moves.
  useEffect(
    () => {
      if (!baseScale) return;
      return baseScale.on('change', kick);
    },
    [baseScale, kick],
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

      // Apple asymptotic pull: d_out = (1 - 1/((|d|·c/D)+1)) · D
      const rawX = e.clientX - pressOrigin.current.x;
      const rawY = e.clientY - pressOrigin.current.y;
      const rawDist = Math.hypot(rawX, rawY);
      const D = size.current.w;
      const outDist = (1 - 1 / ((rawDist * PULL_C) / D + 1)) * D;
      const follow = rawDist > 0.001 ? outDist / rawDist : 0;

      values.current.dragX = rawX * follow;
      values.current.dragY = rawY * follow;
      kick();
    },
    [kick],
  );

  const release = useCallback(() => {
    if (!held.current) return;
    held.current = false;
    values.current.vDragX = pointerVelocity.current.x * THROW;
    values.current.vDragY = pointerVelocity.current.y * THROW;
    kick();
  }, [kick]);

  /** Fire a click bounce: the button swells past 1 and dips back under it. */
  const pop = useCallback(() => {
    values.current.vPop += POP_IMPULSE;
    kick();
  }, [kick]);

  return {
    ref,
    onPointerDown,
    onPointerMove,
    onPointerUp: release,
    onPointerCancel: release,
    setOffset,
    pop,
  };
}
