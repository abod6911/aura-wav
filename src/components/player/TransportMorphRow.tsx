import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { appleSpring } from '../../utils/appleSpring';

/**
 * The mobile transport row, choreographed as part of the mini-bar -> full-screen
 * morph: the play button flies out of the bar first and lands, then the four
 * remaining controls grow out of the play button it just settled into.
 */
interface TransportMorphRowProps {
  children: React.ReactNode;
  /** Mini-player play button rect, captured on tap. */
  origin: DOMRect | null;
  /** Index of the child that flies in from the mini bar. */
  originIndex?: number;
  /** Seconds to wait for the play button to land before the rest expands. */
  startDelay?: number;
  /** Reverse the choreography: everything folds back into the bar. */
  collapsed?: boolean;
  rowClassName?: string;
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
}

interface Slot {
  fromX: number;
  fromY: number;
  fromScale: number;
  delay: number;
  isOrigin: boolean;
}

// Long spring for the play button: it travels the whole screen and lands with
// Apple's bouncy preset, then the family follows it out of the same clock.
const PLAY_LAND = appleSpring({ T: 0.7, dampingRatio: 0.7 });
// Siblings still overshoot, but on a shorter clock so they are home inside the
// same ~700ms as the cover and the title.
const SIBLING_EXPAND = appleSpring({ T: 0.5, dampingRatio: 0.7 });
// The close is not the open reversed: the four controls retract first, then the
// play button dives home and overshoots into the bar's own button.
const COLLAPSE_SIBLING = appleSpring({ T: 0.22, dampingRatio: 0.8 });
const COLLAPSE_PLAY = appleSpring({ T: 0.28, dampingRatio: 0.6 });

export const TransportMorphRow: React.FC<TransportMorphRowProps> = ({
  children,
  origin,
  originIndex = 2,
  startDelay = 0.19,
  collapsed = false,
  rowClassName = '',
  rowProps,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [slots, setSlots] = useState<Slot[] | null>(null);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || !origin) return;
    const kids = Array.from(row.children) as HTMLElement[];
    if (kids.length === 0) return;
    const index = Math.min(originIndex, kids.length - 1);

    // Where the rest of the family emerges from: the play button's own centre.
    const playRect = kids[index].getBoundingClientRect();
    const playCx = playRect.left + playRect.width / 2;
    const playCy = playRect.top + playRect.height / 2;

    setSlots(
      kids.map((kid, i) => {
        const r = kid.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const isOrigin = i === index;
        if (isOrigin) {
          return {
            isOrigin,
            fromX: origin.left + origin.width / 2 - cx,
            fromY: origin.top + origin.height / 2 - cy,
            fromScale: origin.width / Math.max(1, r.width),
            delay: 0,
          };
        }
        return {
          isOrigin,
          fromX: playCx - cx,
          fromY: playCy - cy,
          fromScale: 0.28,
          delay: startDelay + Math.abs(i - index) * 0.07,
        };
      }),
    );
  }, [origin, originIndex, startDelay]);

  const kids = React.Children.toArray(children);

  return (
    <div ref={rowRef} className={`relative ${rowClassName}`} {...rowProps}>
      {slots
        ? kids.map((child, i) => {
            const slot = slots[i];
            const spring = slot.isOrigin ? PLAY_LAND : SIBLING_EXPAND;
            return (
              <motion.div
                key={i}
                className="flex items-center justify-center"
                initial={{
                  x: slot.fromX,
                  y: slot.fromY,
                  scale: slot.fromScale,
                  opacity: slot.isOrigin ? 1 : 0,
                }}
                animate={
                  collapsed
                    ? {
                        x: slot.fromX,
                        y: slot.fromY,
                        scale: slot.fromScale,
                        opacity: slot.isOrigin ? 1 : 0,
                      }
                    : { x: 0, y: 0, scale: 1, opacity: 1 }
                }
                transition={
                  collapsed
                    ? slot.isOrigin
                      ? {
                          x: { ...COLLAPSE_PLAY, delay: 0.03 },
                          y: { ...COLLAPSE_PLAY, delay: 0.03 },
                          scale: { ...COLLAPSE_PLAY, delay: 0.03 },
                          opacity: { duration: 0.08, ease: 'easeOut' },
                        }
                      : {
                          x: { ...COLLAPSE_SIBLING },
                          y: { ...COLLAPSE_SIBLING },
                          scale: { ...COLLAPSE_SIBLING },
                          opacity: { duration: 0.1, delay: 0.02, ease: 'easeOut' },
                        }
                    : {
                        x: { ...spring, delay: slot.delay },
                        y: { ...spring, delay: slot.delay },
                        scale: { ...spring, delay: slot.delay },
                        opacity: { duration: 0.08, delay: slot.delay, ease: 'easeOut' },
                      }
                }
              >
                {child}
              </motion.div>
            );
          })
        : kids}
    </div>
  );
};
