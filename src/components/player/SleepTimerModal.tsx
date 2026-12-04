import React from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { Moon, X, Clock, Check, Volume2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { APPLE_SPRING_SHEET, BACKDROP_VARIANTS } from '../../utils/motion';

export const SleepTimerModal: React.FC = () => {
  const isSleepTimerOpen = usePlayerStore((state) => state.isSleepTimerOpen);
  const setSleepTimerOpen = usePlayerStore((state) => state.setSleepTimerOpen);
  const sleepTimerRemaining = usePlayerStore((state) => state.sleepTimerRemaining);
  const sleepTimerSetting = usePlayerStore((state) => state.sleepTimerSetting);
  const setSleepTimer = usePlayerStore((state) => state.setSleepTimer);

  if (!isSleepTimerOpen) return null;

  const presets = [
    { label: '5 دقائق (5m)', value: 5 },
    { label: '10 دقائق (10m)', value: 10 },
    { label: '15 دقيقة (15m)', value: 15 },
    { label: '30 دقيقة (30m)', value: 30 },
    { label: '45 دقيقة (45m)', value: 45 },
    { label: '60 دقيقة (ساعة)', value: 60 },
  ];

  const formatRemaining = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-70 select-none">
        {/* Backdrop */}
        <motion.div
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => setSleepTimerOpen(false)}
          className="fixed inset-0 bg-black/72 cursor-pointer"
        />

        <motion.div
          initial={{ opacity: 0, y: '100%' }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: '100%' }}
          transition={APPLE_SPRING_SHEET}
          drag="y"
          dragConstraints={{ top: 0 }}
          dragElastic={0.35}
          onDragEnd={(_, info) => {
            if (info.offset.y > 55 || info.velocity.y > 200) {
              setSleepTimerOpen(false);
            }
          }}
          className="ios-liquid-sheet fixed bottom-0 inset-x-0 z-70 max-h-[85dvh] sm:max-w-md sm:mx-auto border-t sm:border border-white/[0.14] rounded-t-[32px] sm:rounded-3xl p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-4 overflow-y-auto"
        >
          {/* iOS Top Drag Pill */}
          <div onClick={() => setSleepTimerOpen(false)} className="w-10 h-1.5 bg-white/25 hover:bg-white/40 rounded-full mx-auto mt-0 mb-3 sm:hidden flex-shrink-0 cursor-pointer transition-colors" />

          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#1DB954]/15 border border-[#1DB954]/30 flex items-center justify-center text-[#1DB954]">
                <Moon className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-black text-white">مؤقت النوم الذكي</h3>
                <p className="text-xs text-zinc-400">إيقاف التشغيل مع تلاشٍ ناعم في آخر 3 ثوانٍ وحفظ مستوى الصوت</p>
              </div>
            </div>

            <button
              onClick={() => setSleepTimerOpen(false)}
              className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Active Countdown Indicator */}
          {sleepTimerRemaining !== null && (
            <div className="p-4 rounded-2xl bg-[#1DB954]/10 border border-[#1DB954]/25 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Clock className="w-5 h-5 text-[#1DB954] animate-pulse" />
                <div>
                  <span className="text-xs text-zinc-400 font-medium">الوقت المتبقي حتى الإيقاف:</span>
                  <p className="text-lg font-mono font-bold text-[#1DB954]">
                    {formatRemaining(sleepTimerRemaining)}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setSleepTimer(null)}
                className="px-3 py-1.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 text-xs font-bold transition-colors cursor-pointer"
              >
                إلغاء المؤقت
              </button>
            </div>
          )}

          {/* Preset Buttons */}
          <div className="space-y-2">
            <span className="text-xs font-bold text-zinc-400 uppercase tracking-wider">
              حدد مدة المؤقت:
            </span>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              {presets.map((p) => {
                const isActive = sleepTimerSetting === p.value;
                return (
                  <button
                    key={p.value}
                    onClick={() => {
                      setSleepTimer(p.value);
                      setSleepTimerOpen(false);
                    }}
                    className={`px-4 py-3.5 rounded-2xl text-xs font-bold flex items-center justify-between transition-colors border cursor-pointer apple-spring ${
                      isActive
                        ? 'bg-[#1DB954] border-[#1DB954] text-black font-extrabold shadow-md shadow-black/40'
                        : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.06] text-zinc-300'
                    }`}
                  >
                    <span>{p.label}</span>
                    {isActive && <Check className="w-4 h-4 stroke-[3]" />}
                  </button>
                );
              })}
            </div>

            {/* End of Current Track Option */}
            <button
              onClick={() => {
                setSleepTimer('end_of_track');
                setSleepTimerOpen(false);
              }}
              className={`w-full px-4 py-3.5 mt-2 rounded-2xl text-xs font-bold flex items-center justify-between transition-colors border cursor-pointer apple-spring ${
                sleepTimerSetting === 'end_of_track'
                  ? 'bg-[#1DB954] border-[#1DB954] text-black font-extrabold shadow-md shadow-black/40'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.06] text-zinc-300'
              }`}
            >
              <span>عند نهاية الأغنية الحالية (End of Current Track)</span>
              {sleepTimerSetting === 'end_of_track' && <Check className="w-4 h-4 stroke-[3]" />}
            </button>

            {/* Turn Off Option */}
            {sleepTimerSetting !== null && (
              <button
                onClick={() => {
                  setSleepTimer(null);
                  setSleepTimerOpen(false);
                }}
                className="w-full px-4 py-3 mt-2 rounded-2xl text-xs font-bold flex items-center justify-center transition-colors border border-red-500/20 bg-red-500/10 hover:bg-red-500/20 text-red-300 cursor-pointer apple-spring"
              >
                <span>إيقاف المؤقت (Turn Off)</span>
              </button>
            )}
          </div>

          {/* Fade Out Explanation Note */}
          <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.05] flex items-center gap-2.5 text-[11px] text-zinc-400">
            <Volume2 className="w-4 h-4 text-[#1DB954] flex-shrink-0" />
            <span>يتم خفض الصوت تدريجياً وبشكل ناعم في آخر 3 ثوانٍ حتى الإيقاف التام، مع استعادة مستوى الصوت الأصلي تلقائياً.</span>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
