import { useCallback, useEffect, useRef } from 'react';
import { animate, type MotionValue } from 'framer-motion';
import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Swipe-down-to-minimise for the full-screen player.
 *
 * Framer's own drag controls were doing this through `dragControls.start(e)`,
 * which on iOS Safari drops the gesture often enough to read as "the drag just
 * doesn't work sometimes": the browser cancels the touch (page bounce, edge
 * gesture, callout), PanSession ends with `startEvent === null` and never fires
 * `onDragEnd`, and the click that follows lands on the minimise pill or the
 * album name - so the sheet played the plain slide instead of the gesture.
 *
 * Tracking the pointer by hand gives us the three things that make it reliable
 * on a phone: pointer capture (the finger can wander, we keep the events), an
 * explicit `pointercancel` path that never turns into a click, and a one-click
 * guard so the release of a drag is never read as a tap.
 */

/** Past this much travel it is a drag, not a tap. */
const ENGAGE_PX = 3;
/** Released this far down - or faster than DISMISS_VELOCITY - minimises. */
const DISMISS_PX = 95;
const DISMISS_VELOCITY = 300;
/** A gesture the browser took away only dismisses if it was already well gone. */
const CANCEL_DISMISS_PX = 140;
/** Upward drags resist: the sheet follows 6% of the finger. */
const UPWARD_RESISTANCE = 0.06;
/** Velocity is measured over the last throw, not the whole drag. */
const SAMPLE_WINDOW_MS = 100;
/** Same bounce framer used for `dragSnapToOrigin`: 420 / 34. */
const SNAP_BACK = { type: 'spring', stiffness: 420, damping: 34, mass: 1 } as const;
/** A release can synthesise its click a moment later. */
const CLICK_GUARD_MS = 450;

type Sample = { y: number; t: number };

type Session = {
  pointerId: number;
  startY: number;
  samples: Sample[];
  moved: boolean;
};

function velocityOf(samples: Sample[]): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  let first = samples[0];
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    if (last.t - samples[i].t > SAMPLE_WINDOW_MS) break;
    first = samples[i];
  }
  const seconds = (last.t - first.t) / 1000;
  if (seconds <= 0) return 0;
  return (last.y - first.y) / seconds;
}

/** Swallow the single click a release can still fire, wherever it lands. */
let clickGuard: (() => void) | null = null;

function clearClickGuard() {
  clickGuard?.();
  clickGuard = null;
}

function swallowNextClick() {
  if (typeof window === 'undefined') return;
  clearClickGuard();
  let timer = 0;
  const kill = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    clearClickGuard();
  };
  const cleanup = () => {
    window.removeEventListener('click', kill, true);
    window.clearTimeout(timer);
    if (clickGuard === cleanup) clickGuard = null;
  };
  window.addEventListener('click', kill, true);
  timer = window.setTimeout(cleanup, CLICK_GUARD_MS);
  clickGuard = cleanup;
}

export function useSheetDismissDrag({
  value,
  enabled,
  onDismiss,
}: {
  /** The sheet's live vertical offset. */
  value: MotionValue<number>;
  enabled: boolean;
  /** Fired once the release is far or fast enough to minimise the player. */
  onDismiss: (velocity: number) => void;
}) {
  const enabledRef = useRef(enabled);
  const dismissRef = useRef(onDismiss);
  enabledRef.current = enabled;
  dismissRef.current = onDismiss;

  const sessionRef = useRef<Session | null>(null);
  const detachRef = useRef<(() => void) | null>(null);

  useEffect(() => () => detachRef.current?.(), []);

  /**
   * Start tracking from a pointerdown, or from a pointermove once a swipe has
   * been confirmed (in which case `originY` is where the finger went down).
   */
  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>, originY?: number) => {
      if (!enabledRef.current || sessionRef.current) return;
      const native = event.nativeEvent;
      if (!native) return;
      if (native.isPrimary === false) return;
      if (native.pointerType === 'mouse' && native.button !== 0) return;

      // A new touch is a new intent: never let the previous release's guard
      // swallow this gesture's tap.
      clearClickGuard();

      const element = event.currentTarget;
      try {
        element.setPointerCapture(native.pointerId);
      } catch {
        // The pointer may already be gone; the window listeners still cover us.
      }

      const from = originY ?? native.clientY;
      const session: Session = {
        pointerId: native.pointerId,
        startY: from,
        samples: [{ y: from, t: performance.now() }],
        moved: false,
      };
      sessionRef.current = session;
      value.stop();

      const finish = (cancelled: boolean, endY: number) => {
        if (sessionRef.current !== session) return;
        detachRef.current?.();
        detachRef.current = null;
        sessionRef.current = null;
        try {
          element.releasePointerCapture(session.pointerId);
        } catch {
          // Already released.
        }

        const travelled = endY - session.startY;
        const velocity = cancelled ? 0 : velocityOf(session.samples);
        const shouldDismiss =
          session.moved &&
          (travelled > DISMISS_PX ||
            (!cancelled && velocity > DISMISS_VELOCITY) ||
            (cancelled && travelled > CANCEL_DISMISS_PX));

        // A drag that ends in a click would otherwise close the player with the
        // plain slide (or open the album from the title underneath the finger).
        if (session.moved) swallowNextClick();

        if (shouldDismiss) {
          dismissRef.current(velocity);
          return;
        }
        value.stop();
        animate(value, 0, { ...SNAP_BACK, velocity });
      };

      const onMove = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== session.pointerId) return;
        const travelled = nativeEvent.clientY - session.startY;
        if (!session.moved && Math.abs(travelled) >= ENGAGE_PX) session.moved = true;
        value.set(travelled >= 0 ? travelled : travelled * UPWARD_RESISTANCE);
        session.samples.push({ y: nativeEvent.clientY, t: performance.now() });
        if (session.samples.length > 60) session.samples.shift();
      };

      const onEnd = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== session.pointerId) return;
        const cancelled = nativeEvent.type === 'pointercancel';
        // A cancel can zero out its coordinates; the last move is the truth.
        const endY = cancelled
          ? session.samples[session.samples.length - 1].y
          : nativeEvent.clientY;
        finish(cancelled, endY);
      };

      // Another way for a phone to take the touch away without a pointerup.
      const onLostCapture = (nativeEvent: PointerEvent) => {
        if (nativeEvent.pointerId !== session.pointerId) return;
        finish(true, session.samples[session.samples.length - 1].y);
      };

      // Capture phase: nothing inside the player can eat the end of the gesture.
      window.addEventListener('pointermove', onMove, { passive: true, capture: true });
      window.addEventListener('pointerup', onEnd, { passive: true, capture: true });
      window.addEventListener('pointercancel', onEnd, { passive: true, capture: true });
      window.addEventListener('lostpointercapture', onLostCapture, true);
      detachRef.current = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onEnd, true);
        window.removeEventListener('pointercancel', onEnd, true);
        window.removeEventListener('lostpointercapture', onLostCapture, true);
      };
    },
    [value]
  );

  return { start };
}
