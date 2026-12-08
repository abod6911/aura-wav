import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';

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

// Long, almost settled spring for the play button: it travels the whole screen.
const PLAY_LAND = { type: 'spring' as const, visualDuration: 0.9, bounce: 0.12 };
// Looser siblings — they only travel an inch and get their bounce back.
const SIBLING_EXPAND = { type: 'spring' as const, visualDuration: 0.55, bounce: 0.34 };

export const TransportMorphRow: React.FC<TransportMorphRowProps> = ({
  children,
  origin,
  originIndex = 2,
  startDelay = 0.46,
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
          delay: startDelay + Math.abs(i - index) * 0.06,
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
                animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                transition={{
                  x: { ...spring, delay: slot.delay },
                  y: { ...spring, delay: slot.delay },
                  scale: { ...spring, delay: slot.delay },
                  opacity: { duration: 0.16, delay: slot.delay, ease: 'easeOut' },
                }}
              >
                {child}
              </motion.div>
            );
          })
        : kids}
    </div>
  );
};
