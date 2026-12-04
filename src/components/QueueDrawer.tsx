import React from 'react';
import { usePlayerStore, MAX_USER_QUEUE } from '../store/usePlayerStore';
import { useTranslation } from '../i18n/useTranslation';
import { X, ListMusic, Trash2, ArrowUp, ArrowDown, Play, Disc3, ListPlus } from 'lucide-react';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { classifyTrackVibe, getVibeLabel } from '../utils/mixEngine';
import { APPLE_SPRING_SHEET, BACKDROP_VARIANTS } from '../utils/motion';

export const QueueDrawer: React.FC = () => {
  const dragControls = useDragControls();
  const { t, dir } = useTranslation();
  const isQueueOpen = usePlayerStore((state) => state.isQueueOpen);
  const setQueueOpen = usePlayerStore((state) => state.setQueueOpen);

  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const playNext = usePlayerStore((state) => state.playNext);
  const savedFolderName = usePlayerStore((state) => state.savedFolderName);

  // Spotify-style Dynamic Queue
  const userQueue = usePlayerStore((state) => state.userQueue);
  const playFromUserQueue = usePlayerStore((state) => state.playFromUserQueue);
  const removeFromUserQueue = usePlayerStore((state) => state.removeFromUserQueue);
  const reorderUserQueue = usePlayerStore((state) => state.reorderUserQueue);
  const clearUserQueue = usePlayerStore((state) => state.clearUserQueue);
  const addToQueue = usePlayerStore((state) => state.addToQueue);
  const automixEnabled = usePlayerStore((state) => state.automixEnabled);

  // Background playlist queue
  const queue = usePlayerStore((state) => state.queue);
  const removeFromQueue = usePlayerStore((state) => state.removeFromQueue);

  const currentIdx = currentTrack ? queue.findIndex((t) => t.id === currentTrack.id) : -1;
  const upNextPlaylist = currentIdx >= 0 ? queue.slice(currentIdx + 1) : queue;

  const triggerHaptic = (pattern: number | number[] = 10) => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(pattern);
      } catch {}
    }
  };

  return (
    <AnimatePresence>
      {isQueueOpen && (
      <motion.div
        key="queue-drawer-root"
        initial={{ opacity: 1 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 1 }}
        className="fixed inset-0 z-60 flex items-end sm:items-stretch sm:justify-end select-none"
      >
        {/* Backdrop (zero stacked backdrop-blur for 120fps Android sheet transitions) */}
        <motion.div
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={() => setQueueOpen(false)}
          className="fixed inset-0 bg-black/72"
        />

        {/* Apple Liquid Glass Bottom Sheet / Drawer */}
        <motion.div
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          exit={{ y: '100%' }}
          transition={APPLE_SPRING_SHEET}
          drag="y"
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0 }}
          dragElastic={0.35}
          onDragEnd={(_, info) => {
            if (info.offset.y > 55 || info.velocity.y > 200) {
              triggerHaptic(8);
              setQueueOpen(false);
            }
          }}
          data-testid="queue-drawer"
          className="ios-liquid-sheet relative z-10 w-full sm:max-w-md h-[85dvh] sm:h-full rounded-t-[28px] sm:rounded-none sm:rounded-s-3xl border-t sm:border-t-0 sm:border-l border-white/[0.14] flex flex-col justify-between overflow-hidden p-4 sm:p-6 pb-[max(1rem,env(safe-area-inset-bottom,1rem))]"
          dir={dir}
        >
          {/* Mobile Drag Pill */}
          <div
            onPointerDown={(e) => dragControls.start(e)}
            onClick={() => setQueueOpen(false)}
            className="w-12 h-1.5 rounded-full bg-white/25 hover:bg-white/40 mx-auto mb-2 cursor-grab active:cursor-grabbing sm:hidden flex-shrink-0 transition-colors"
          />

          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/10 pb-3 sm:pb-4 flex-shrink-0">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-2xl bg-[#1DB954]/15 border border-[#1DB954]/30 text-[#1DB954]">
                <ListMusic className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                  <span>{t.queue}</span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-white/[0.08] text-zinc-300">
                    {userQueue.length + upNextPlaylist.length}
                  </span>
                </h2>
                <p className="text-[11px] text-zinc-400">
                  {userQueue.length > 0
                    ? `${userQueue.length} ${t.playNext} • ${upNextPlaylist.length} ${t.autoplayQueue}`
                    : `${upNextPlaylist.length} ${t.songs}`}
                </p>
              </div>
            </div>
            <button
              onClick={() => {
                triggerHaptic(8);
                setQueueOpen(false);
              }}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-white/5 hover:bg-white/15 text-white flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              title="إغلاق"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable Content (Momentum Smooth Scroll) */}
          <div className="flex-1 overflow-y-auto py-3 space-y-5 no-scrollbar -webkit-overflow-scrolling-touch">
            {/* Section 1: Currently Playing */}
            {currentTrack && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-[#1DB954] uppercase tracking-wider block">
                  {t.nowPlaying}
                </span>
                <div className="p-3 rounded-2xl apple-glass-card border border-[#1DB954]/30 bg-[#1DB954]/[0.06] flex items-center gap-3 shadow-md">
                  <div className="relative w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 bg-black/60 shadow">
                    <img
                      src={currentTrack.artworkUrl || currentTrack.coverUrl || './logo.svg'}
                      alt={currentTrack.title}
                      className="w-full h-full object-cover"
                    />
                    {isPlaying && (
                      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px] flex items-center justify-center gap-[2px]">
                        <span className="w-0.5 bg-white rounded-full aura-soundbar-1 h-3" />
                        <span className="w-0.5 bg-white rounded-full aura-soundbar-2 h-2" />
                        <span className="w-0.5 bg-white rounded-full aura-soundbar-3 h-3.5" />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-bold text-white truncate">{currentTrack.title}</h4>
                    <p className="text-xs text-zinc-400 truncate mt-0.5">{currentTrack.artist}</p>
                  </div>
                  <Disc3 className={`w-5 h-5 text-[#1DB954] flex-shrink-0 ${isPlaying ? 'animate-spin' : ''}`} style={{ animationDuration: '4s' }} />
                </div>
              </div>
            )}

            {/* Section 2: Next in Queue (userQueue) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-white uppercase tracking-wider">
                    {t.nextInQueue || 'التالي في قائمة الانتظار'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#1DB954]/20 text-[#1DB954] border border-[#1DB954]/30 font-mono">
                    {userQueue.length}
                  </span>
                </div>

                {userQueue.length > 0 && (
                  <button
                    onClick={() => {
                      triggerHaptic(10);
                      clearUserQueue();
                    }}
                    className="text-xs text-zinc-400 hover:text-red-400 font-semibold flex items-center gap-1.5 transition-colors cursor-pointer px-2 py-1 rounded-lg hover:bg-white/5 active:scale-95"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t.clearQueue}</span>
                  </button>
                )}
              </div>

              {userQueue.length === 0 ? (
                <div className="p-4 rounded-2xl bg-white/[0.02] border border-dashed border-white/10 text-center space-y-1">
                  <p className="text-xs text-zinc-300 font-medium">قائمة الانتظار فارغة</p>
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    اختر <span className="text-[#1DB954] font-bold">تشغيل التالي</span> من خيارات أي أغنية لتشغيلها تالياً.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {userQueue.map((track, idx) => (
                    <div
                      key={`${track.id}_queue_${idx}`}
                      onClick={() => {
                        triggerHaptic(8);
                        playFromUserQueue(idx);
                      }}
                      className="p-2 sm:p-2.5 rounded-2xl bg-white/[0.05] hover:bg-white/[0.08] border border-white/10 flex items-center gap-2.5 sm:gap-3 transition-colors active:scale-[0.99] cursor-pointer"
                    >
                      <span className="text-xs font-mono font-bold text-[#1DB954] w-4 text-center flex-shrink-0">
                        {idx + 1}
                      </span>

                      <img
                        src={track.artworkUrl || track.coverUrl || './logo.svg'}
                        alt={track.title}
                        className="w-10 h-10 rounded-xl object-cover flex-shrink-0 bg-black/60 shadow"
                      />

                      <div className="flex-1 min-w-0">
                        <h4 className="text-xs sm:text-sm font-bold text-white truncate">{track.title}</h4>
                        <p className="text-[11px] text-zinc-400 truncate mt-0.5">{track.artist}</p>
                      </div>

                      <div className="flex items-center gap-0.5 sm:gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                        {idx > 0 && (
                          <button
                            onClick={() => {
                              triggerHaptic(8);
                              reorderUserQueue(idx, 0); // Jump to top to play immediately next
                            }}
                            title="تشغيل أولاً"
                            className="w-8 h-8 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {idx < userQueue.length - 1 && (
                          <button
                            onClick={() => {
                              triggerHaptic(8);
                              reorderUserQueue(idx, idx + 1);
                            }}
                            title="تأخير للأسفل"
                            className="w-8 h-8 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => {
                            triggerHaptic(10);
                            removeFromUserQueue(idx);
                          }}
                          title="إزالة من القائمة"
                          className="w-8 h-8 rounded-lg hover:bg-red-500/20 text-zinc-400 hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Section 3: Autoplay / AutoMix Queue */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider block truncate">
                  {automixEnabled && currentTrack
                    ? `AutoMix • ${getVibeLabel(classifyTrackVibe(currentTrack).vibe, dir === 'rtl')} (${upNextPlaylist.length})`
                    : `${t.nextFromLibrary || 'التالي من القائمة'}: ${savedFolderName || 'Spotify Mix'} (${upNextPlaylist.length})`}
                </span>
              </div>

              {upNextPlaylist.length === 0 ? (
                <div className="text-center py-6 text-zinc-500 text-xs border border-dashed border-white/10 rounded-2xl">
                  لا توجد مسارات متبقية في القائمة.
                </div>
              ) : (
                <div className="space-y-1">
                  {upNextPlaylist.slice(0, 40).map((track, idx) => (
                    <div
                      key={`${track.id}_playlist_${idx}`}
                      className="p-2 sm:p-2.5 rounded-xl hover:bg-white/[0.04] border border-transparent hover:border-white/5 flex items-center gap-3 transition-colors group cursor-pointer active:scale-[0.99]"
                      onClick={() => {
                        triggerHaptic(8);
                        playTrack(track);
                      }}
                    >
                      <img
                        src={track.artworkUrl || track.coverUrl || './logo.svg'}
                        alt={track.title}
                        className="w-9 h-9 rounded-lg object-cover flex-shrink-0 bg-black/60 shadow"
                      />

                      <div className="flex-1 min-w-0">
                        <h4 className="text-xs sm:text-sm font-medium text-white group-hover:text-[#1DB954] truncate transition-colors">
                          {track.title}
                        </h4>
                        <p className="text-[11px] text-zinc-400 truncate mt-0.5">{track.artist}</p>
                      </div>

                      <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                        {/* 1. Add to User Queue */}
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic(10);
                            addToQueue(track);
                          }}
                          title={t.addToQueue}
                          className="w-8 h-8 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <ListPlus className="w-4 h-4" />
                        </button>

                        {/* 2. Play Next */}
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic(12);
                            playNext(track);
                          }}
                          title={t.playNext}
                          className="w-8 h-8 rounded-lg hover:bg-[#1DB954]/20 text-zinc-400 hover:text-[#1DB954] flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>

                        {/* 3. Remove from autoplay list */}
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic(10);
                            removeFromQueue(currentIdx + 1 + idx);
                          }}
                          title="حذف من القائمة"
                          className="w-8 h-8 rounded-lg hover:bg-red-500/20 text-zinc-500 hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </motion.div>
      )}
    </AnimatePresence>
  );
};
