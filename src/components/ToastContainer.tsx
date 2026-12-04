import React from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, AlertCircle, Info } from 'lucide-react';
import { APPLE_SPRING_FAST } from '../utils/motion';

export const ToastContainer: React.FC = () => {
  const toasts = usePlayerStore((state) => state.toasts);
  const removeToast = usePlayerStore((state) => state.removeToast);
  const activeToast = toasts[toasts.length - 1] || null;

  return (
    <div className="fixed top-[calc(env(safe-area-inset-top,0px)+12px)] inset-x-4 md:top-auto md:bottom-28 md:right-8 md:left-auto z-[130] flex justify-center md:justify-end pointer-events-none select-none">
      <AnimatePresence mode="wait">
        {activeToast && (
          <motion.div
            key={activeToast.id}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -14, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.94 }}
            transition={APPLE_SPRING_FAST}
            drag="y"
            dragConstraints={{ top: -48, bottom: 0 }}
            dragElastic={0.2}
            onClick={() => removeToast(activeToast.id)}
            onDragEnd={(_, info) => {
              if (info.offset.y < -18 || info.velocity.y < -120) {
                removeToast(activeToast.id);
              }
            }}
            className="pointer-events-auto max-w-[min(90vw,360px)] flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-[#18181E]/95 border border-white/[0.1] shadow-[0_14px_34px_rgba(0,0,0,0.65)] text-white text-[12.5px] font-semibold cursor-pointer active:scale-[0.97] will-change-transform"
          >
            {activeToast.type === 'success' ? (
              <span className="w-5 h-5 rounded-full bg-[#1DB954]/20 flex items-center justify-center shrink-0">
                <Check className="w-3.5 h-3.5 text-[#1DB954] stroke-[2.8]" />
              </span>
            ) : activeToast.type === 'warning' ? (
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <Info className="w-4 h-4 text-zinc-300 shrink-0" />
            )}
            <span className="truncate leading-snug">{activeToast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
