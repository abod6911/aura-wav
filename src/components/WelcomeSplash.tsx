import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { BrandLogo } from './common/BrandLogo';
import { APPLE_EASE_SHEET } from '../utils/motion';

interface WelcomeSplashProps {
  onComplete?: () => void;
  /** Explicitly replay the brand splash (e.g. from settings). Cold launch is handled by the static boot splash. */
  forceShow?: boolean;
  suppress?: boolean;
}

/**
 * On-demand brand splash. The cold-launch splash is now the static #app-splash in index.html
 * (see utils/bootSplash.ts), so this never double-plays or stacks on top of the auth screen.
 */
export const WelcomeSplash: React.FC<WelcomeSplashProps> = ({
  onComplete,
  forceShow = false,
  suppress = false,
}) => {
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const visible = forceShow && !suppress;

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => onCompleteRef.current?.(), 1300);
    return () => window.clearTimeout(timer);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="brand-splash"
          data-testid="welcome-splash"
          onClick={() => onCompleteRef.current?.()}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.42, ease: APPLE_EASE_SHEET }}
          className="fixed inset-0 z-[160] flex items-center justify-center bg-[#09090B] select-none cursor-pointer"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.12 }}
            transition={{ duration: 0.5, ease: APPLE_EASE_SHEET }}
            className="relative"
          >
            <BrandLogo size={80} className="shadow-[0_18px_48px_rgba(0,0,0,0.7)]" />
            <motion.span
              dir="ltr"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.5, delay: 0.12, ease: APPLE_EASE_SHEET }}
              className="absolute top-full mt-[22px] left-1/2 w-[220px] -ml-[110px] text-center whitespace-nowrap text-[15px] font-bold tracking-[0.24em] text-white/90"
            >
              AURA<span className="text-[#1DB954]">.</span>WAV
            </motion.span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
