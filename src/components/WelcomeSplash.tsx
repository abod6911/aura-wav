import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

interface WelcomeSplashProps {
  onComplete?: () => void;
  forceShow?: boolean;
  suppress?: boolean;
}

// Module-level guard guarantees the launch splash plays at most ONCE per cold app boot
// and NEVER overlaps or replays when App.tsx re-renders or user switches back into the app.
let hasColdLaunchSplashPlayed = false;

export const WelcomeSplash: React.FC<WelcomeSplashProps> = ({
  onComplete,
  forceShow = false,
  suppress = false,
}) => {
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [visible, setVisible] = useState<boolean>(() => {
    if (forceShow) return true;
    if (suppress || hasColdLaunchSplashPlayed) return false;
    try {
      if (sessionStorage.getItem('aura_launch_played') === 'true') {
        hasColdLaunchSplashPlayed = true;
        return false;
      }
    } catch {}
    return true;
  });

  const handleDismiss = useCallback(() => {
    hasColdLaunchSplashPlayed = true;
    try {
      localStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_welcome_seen', 'true');
      sessionStorage.setItem('aura_launch_played', 'true');
    } catch {}
    setVisible(false);
    onCompleteRef.current?.();
  }, []);

  useEffect(() => {
    if (forceShow) {
      setVisible(true);
      return;
    }
    if (suppress) {
      hasColdLaunchSplashPlayed = true;
      setVisible(false);
    }
  }, [forceShow, suppress]);

  // Brief, crisp native reveal (520ms) — never collides with AuthScreen or main UI
  useEffect(() => {
    if (!visible || forceShow) return;
    const timer = window.setTimeout(() => {
      handleDismiss();
    }, 520);
    return () => window.clearTimeout(timer);
  }, [visible, forceShow, handleDismiss]);

  return (
    <AnimatePresence>
      {visible && !suppress && (
        <motion.div
          key="cold-launch-splash"
          data-testid="welcome-splash"
          onClick={handleDismiss}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.28, ease: [0.32, 0.72, 0, 1] }}
          className="fixed inset-0 z-[100] w-full h-full min-h-[100dvh] flex flex-col items-center justify-center bg-[#09090B] select-none overflow-hidden cursor-pointer pointer-events-auto"
        >
          <motion.div
            initial={{ opacity: 0.85, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.03 }}
            transition={{ duration: 0.3, ease: [0.32, 0.72, 0, 1] }}
            className="flex flex-col items-center gap-4"
          >
            <div className="w-[74px] h-[74px] rounded-[20px] bg-[#141418] border border-white/[0.1] flex items-center justify-center">
              <svg
                width="38"
                height="38"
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
            <span
              dir="ltr"
              className="text-[16px] font-bold tracking-[0.2em] text-white/90"
            >
              AURA<span className="text-[#1DB954]">.</span>WAV
            </span>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
