import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { triggerHaptic } from '../utils/haptics';

interface WelcomeSplashProps {
  onComplete?: () => void;
  forceShow?: boolean;
}

export const WelcomeSplash: React.FC<WelcomeSplashProps> = ({ onComplete, forceShow = false }) => {
  const [visible, setVisible] = useState(false);
  const tracks = usePlayerStore((state) => state.tracks);

  useEffect(() => {
    const hasSeen = sessionStorage.getItem('aura_launch_played');

    if (forceShow) {
      setVisible(true);
      return;
    }

    if (hasSeen) {
      setVisible(false);
      onComplete?.();
      return;
    }

    setVisible(true);
  }, [forceShow, onComplete]);

  const handleDismiss = useCallback(() => {
    triggerHaptic('light');
    try {
      localStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_launch_played', 'true');
    } catch {}
    setVisible(false);
    onComplete?.();
  }, [onComplete]);

  // Crisp Apple-style Launch Screen: brief precision reveal, never blocks the user
  useEffect(() => {
    if (!visible || forceShow) return;
    const delay = tracks.length > 0 ? 780 : 1150;
    const timer = setTimeout(() => {
      handleDismiss();
    }, delay);
    return () => clearTimeout(timer);
  }, [visible, forceShow, tracks.length, handleDismiss]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          data-testid="welcome-splash"
          onClick={handleDismiss}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.03 }}
          transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[100] w-full h-full min-h-[100dvh] flex flex-col items-center justify-center bg-[#000000] select-none overflow-hidden cursor-pointer"
        >
          {/* Minimal Apple Launch Mark — pure dark surface, continuous squircle glass icon, quiet wordmark */}
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-col items-center gap-5"
          >
            <div className="w-[82px] h-[82px] rounded-[22px] bg-[#111114] border border-white/[0.14] shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.28),0_20px_50px_rgba(0,0,0,0.9)] flex items-center justify-center overflow-hidden">
              <svg
                width="44"
                height="44"
                viewBox="0 0 44 44"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <rect x="6" y="17" width="4" height="10" rx="2" fill="rgba(255,255,255,0.45)" />
                <rect x="13" y="11" width="4" height="22" rx="2" fill="rgba(255,255,255,0.78)" />
                <rect x="20" y="6" width="4" height="32" rx="2" fill="#FFFFFF" />
                <rect x="27" y="12" width="4" height="20" rx="2" fill="#1DB954" />
                <rect x="34" y="18" width="4" height="8" rx="2" fill="rgba(29,185,84,0.65)" />
              </svg>
            </div>

            <motion.span
              dir="ltr"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.12, duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
              className="text-[17px] font-semibold tracking-[0.22em] text-white/90"
            >
              AURA<span className="text-[#1DB954]">.</span>WAV
            </motion.span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
