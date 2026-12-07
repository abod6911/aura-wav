import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';

interface TransportMaterializeProps {
  children: React.ReactNode;
  /** Which child the blobs pour out of ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â the play button. */
  originIndex?: number;
  rowClassName?: string;
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
  /** Seconds to wait before pouring ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â the sheet lands around 0.4s. */
  startDelay?: number;
  enabled?: boolean;
}

interface Blob {
  left: number;
  top: number;
  size: number;
  fromX: number;
  fromY: number;
  delay: number;
}



/**
 * Transport buttons pour out of the play button as one liquid mass and split
 * into their own controls. The metaball pass is a single CSS goo filter
 * (blur + contrast) over five circles, so it costs one GPU layer for ~1s.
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
  const [blobs, setBlobs] = useState<Blob[] | null>(null);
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

    setBlobs(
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

    const timer = window.setTimeout(() => setGooVisible(false), startDelay * 1000 + 850);
    return () => window.clearTimeout(timer);
  }, [enabled, originIndex, startDelay]);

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

      {gooVisible && blobs && (
        <motion.div
          className="pointer-events-none absolute inset-0 z-0"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.72, 0.72, 0] }}
          transition={{ duration: 0.85, times: [0, 0.16, 0.58, 1], delay: startDelay, ease: 'easeInOut' }}
          style={{
            filter: 'url(#aura-transport-goo)',
            willChange: 'opacity',
          }}
          aria-hidden
        >
          {blobs.map((b, i) => (
            <motion.div
              key={i}
              initial={{ x: b.fromX, y: b.fromY, scale: 0.5 }}
              animate={{ x: 0, y: 0, scale: 1 }}
              transition={{
                type: 'spring',
                stiffness: 150,
                damping: 15,
                mass: 1,
                delay: startDelay + b.delay,
              }}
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

      <motion.div
        className="relative z-10"
        initial={enabled ? { opacity: 0 } : false}
        animate={{ opacity: 1 }}
        transition={{ delay: enabled ? startDelay + 0.42 : 0, duration: 0.24, ease: 'easeOut' }}
      >
        <div ref={rowRef} className={rowClassName} {...rowProps}>
          {children}
        </div>
      </motion.div>
    </div>
  );
};
