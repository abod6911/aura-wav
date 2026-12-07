import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';

interface TransportMaterializeProps {
  children: React.ReactNode;
  /** Which child the blobs pour out of â€” the play button. */
  originIndex?: number;
  rowClassName?: string;
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Seconds to wait before pouring â€” the sheet lands around 0.3s. */
  startDelay?: number;
  enabled?: boolean;
}

interface BlobLayout {
  left: number;
  top: number;
  size: number;
  fromX: number;
  fromY: number;
  delay: number;
}

// Slow, slightly under-damped so the necks stay visible while it splits.
const POUR_SPRING = { type: 'spring' as const, stiffness: 110, damping: 11, mass: 1 };

/**
 * Transport buttons pour out of the play button as one liquid mass and split
 * into their own controls. The real buttons ride on top of the blob shapes and
 * fade in once they are moving, so there is no static hand-off.
 */
export const TransportMaterialize: React.FC<TransportMaterializeProps> = ({
  children,
  originIndex = 2,
  rowClassName = '',
  rowProps,
  startDelay = 0.3,
  enabled = true,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<BlobLayout[] | null>(null);
  const [gooVisible, setGooVisible] = useState(enabled);

  useLayoutEffect(() => {
    if (!enabled) return;
    const row = rowRef.current;
    if (!row) return;
    const kids = Array.from(row.children) as HTMLElement[];
    if (kids.length === 0) return;

    const rowRect = row.getBoundingClientRect();
    const origin = kids[Math.min(originIndex, kids.length - 1)].getBoundingClientRect();
    const originX = origin.left + origin.width / 2 - rowRect.left;
    const originY = origin.top + origin.height / 2 - rowRect.top;

    setLayout(
      kids.map((kid, i) => {
        const r = kid.getBoundingClientRect();
        const left = r.left - rowRect.left;
        const top = r.top - rowRect.top;
        return {
          left,
          top,
          size: Math.min(r.width, r.height),
          fromX: originX - (left + r.width / 2),
          fromY: originY - (top + r.height / 2),
          delay: i * 0.045,
        };
      }),
    );

    const timer = window.setTimeout(() => setGooVisible(false), startDelay * 1000 + 1000);
    return () => window.clearTimeout(timer);
  }, [enabled, originIndex, startDelay]);

  const kids = React.Children.toArray(children);

  return (
    <div className="relative w-full">
      {/* Alpha-thresholding goo filter: blur the field, then snap the alpha so
          the blobs share one hard-edged silhouette where they overlap. */}
      <svg className="pointer-events-none absolute h-0 w-0" aria-hidden>
        <defs>
          <filter id="aura-transport-goo">
            <feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8"
            />
          </filter>
        </defs>
      </svg>

      {gooVisible && layout && (
        <motion.div
          className="pointer-events-none absolute inset-0 z-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.55, 0.55, 0] }}
          transition={{ duration: 1, times: [0, 0.14, 0.62, 1], delay: startDelay, ease: 'easeInOut' }}
          style={{
            filter: 'url(#aura-transport-goo)',
            willChange: 'opacity',
          }}
          aria-hidden
        >
          {layout.map((b, i) => (
            <motion.div
              key={i}
              initial={{ x: b.fromX, y: b.fromY, scale: 0.5 }}
              animate={{ x: 0, y: 0, scale: 1 }}
              transition={{ ...POUR_SPRING, delay: startDelay + b.delay }}
              style={{
                position: 'absolute',
                left: b.left,
                top: b.top,
                width: b.size,
                height: b.size,
                borderRadius: '999px',
                background: '#e6e6ee',
              }}
            />
          ))}
        </motion.div>
      )}

      <div ref={rowRef} className={`relative z-10 ${rowClassName}`} {...rowProps}>
        {layout
          ? kids.map((child, i) => (
              <motion.div
                key={i}
                className="flex items-center justify-center"
                initial={{ x: layout[i].fromX, y: layout[i].fromY, scale: 0.62, opacity: 0 }}
                animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                transition={{
                  x: { ...POUR_SPRING, delay: startDelay + layout[i].delay },
                  y: { ...POUR_SPRING, delay: startDelay + layout[i].delay },
                  scale: { ...POUR_SPRING, delay: startDelay + layout[i].delay },
                  opacity: { delay: startDelay + 0.16 + layout[i].delay, duration: 0.28, ease: 'easeOut' },
                }}
              >
                {child}
              </motion.div>
            ))
          : kids}
      </div>
    </div>
  );
};
