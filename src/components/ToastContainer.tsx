import React from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { motion, AnimatePresence } from 'framer-motion';
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { LIQUID_GLASS_SPRING } from '../utils/motion';

export const ToastContainer: React.FC = () => {
  const toasts = usePlayerStore((state) => state.toasts);
  const removeToast = usePlayerStore((state) => state.removeToast);

  return (
    <div className="fixed top-[calc(env(safe-area-inset-top,0px)+12px)] inset-x-4 max-w-sm mx-auto md:top-auto md:bottom-28 md:right-8 md:left-auto md:mx-0 md:w-full z-[100] flex flex-col items-center md:items-end gap-2 pointer-events-none select-none">
      <AnimatePresence mode="popLayout">
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: -24, scale: 0.88 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.9 }}
            transition={LIQUID_GLASS_SPRING}
            drag="y"
            dragConstraints={{ top: -60, bottom: 0 }}
            dragElastic={0.25}
            onDragEnd={(_, info) => {
              if (info.offset.y < -22 || info.velocity.y < -150) {
                removeToast(t.id);
              }
            }}
            className="ios-liquid-dock pointer-events-auto w-full flex items-center justify-between gap-3 px-4 py-3 rounded-full text-white text-xs font-semibold cursor-grab active:cursor-grabbing"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {t.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-[#1DB954] flex-shrink-0" />
              ) : t.type === 'warning' ? (
                <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-sky-400 flex-shrink-0" />
              )}
              <span className="truncate">{t.message}</span>
            </div>

            <motion.button
              type="button"
              whileTap={{ scale: 0.85 }}
              onClick={() => removeToast(t.id)}
              className="w-6 h-6 rounded-full text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors flex-shrink-0 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </motion.button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
};
