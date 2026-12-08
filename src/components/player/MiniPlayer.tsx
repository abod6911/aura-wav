import React, { useRef, useEffect, useState, useCallback } from 'react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import { Play, Pause, SkipForward } from 'lucide-react';
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from 'framer-motion';
import { APPLE_SPRING_FAST, LUXURY_SPRING } from '../../utils/motion';
import { getOptimizedCoverUrl } from '../../utils/imageOptimizer';
import { triggerHaptic } from '../../utils/haptics';
import { getOfflineArtworkUrl } from '../../utils/offlineStorage';
import { isArabicText } from '../../utils/formatters';
import { useTrackTheme } from '../../utils/colorExtractor';
import { formatDuration } from './TimelineSlider';
import { captureMorphOrigin } from './morphOrigin';
import { SmartSaveButton } from '../common/SmartSaveButton';

interface MiniPlayerProps {
  onExpand: () => void;
}

/**
 * Interactive bottom progress scrubber with always-visible progress dot
 * allowing instant seek forward/backward directly from the MiniPlayer.
 * Zero re-renders of the parent MiniPlayer on every 100ms tick.
 */
const MiniPlayerProgressBar: React.FC = () => {
  const trackRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const bubbleTextRef = useRef<HTMLSpanElement>(null);
  const isDraggingRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);

  const playbackState = usePlayerStore((state) => state.playbackState);
  const duration = usePlayerStore((state) => state.duration);
  const seek = usePlayerStore((state) => state.seek);

  isDraggingRef.current = isDragging;

  useEffect(() => {
    return usePlayerStore.subscribe((state) => {
      if (isDraggingRef.current) return;
      const cur = state.currentTime;
      const dur = state.duration > 0 ? state.duration : 1;
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      if (barRef.current) barRef.current.style.width = `${pct}%`;
      if (thumbRef.current) thumbRef.current.style.left = `${pct}%`;
    });
  }, []);

  const initialPct = () => {
    const s = usePlayerStore.getState();
    const dur = s.duration > 0 ? s.duration : 1;
    return Math.min(100, Math.max(0, (s.currentTime / dur) * 100));
  };

  const calcFromPointer = useCallback((clientX: number) => {
    const dur = usePlayerStore.getState().duration || duration || 0;
    if (!trackRef.current || dur <= 0) return { seconds: 0, pct: 0, dur };
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return { seconds: ratio * dur, pct: ratio * 100, dur };
  }, [duration]);

  const updateVisual = (seconds: number, pct: number, dur: number) => {
    if (barRef.current) barRef.current.style.width = `${pct}%`;
    if (thumbRef.current) thumbRef.current.style.left = `${pct}%`;
    if (bubbleRef.current && bubbleTextRef.current) {
      bubbleRef.current.style.left = `${Math.min(92, Math.max(8, pct))}%`;
      bubbleTextRef.current.textContent = `${formatDuration(seconds)} / ${formatDuration(dur)}`;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const dur = usePlayerStore.getState().duration || duration;
    if (dur <= 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setIsDragging(true);
    const { seconds, pct } = calcFromPointer(e.clientX);
    updateVisual(seconds, pct, dur);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    e.stopPropagation();
    const { seconds, pct, dur } = calcFromPointer(e.clientX);
    updateVisual(seconds, pct, dur);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const { seconds } = calcFromPointer(e.clientX);
    setIsDragging(false);
    triggerHaptic('light');
    seek(seconds);
  };

  const startPct = initialPct();

  return (
    <div
      ref={trackRef}
      dir="ltr"
      role="slider"
      aria-label="شريط تقدم الأغنية"
      aria-valuemin={0}
      aria-valuemax={duration || 100}
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setIsDragging(false)}
      className="absolute bottom-0 inset-x-3 h-4 flex items-end cursor-pointer touch-none z-30 select-none"
    >
      {/* Live Scrubbing Time Bubble */}
      {isDragging && (
        <div
          ref={bubbleRef}
          className="absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[#18181D]/95 border border-white/15 text-[10px] font-mono font-bold text-white shadow-xl pointer-events-none whitespace-nowrap"
          style={{ left: `${Math.min(92, Math.max(8, startPct))}%` }}
        >
          <span ref={bubbleTextRef}>{formatDuration(usePlayerStore.getState().currentTime)}</span>
        </div>
      )}

      {/* Track Groove */}
      <div className="w-full h-[2.5px] bg-white/[0.12] rounded-full relative mb-[2px]">
        <div
          ref={barRef}
          className="h-full relative bg-[#1DB954] rounded-full"
          style={{ width: `${startPct}%` }}
        >
          {playbackState === 'buffering' && (
            <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/80 to-transparent animate-shimmer" />
          )}
        </div>

        {/* Always-Visible Progress Dot */}
        <div
          ref={thumbRef}
          className={`absolute top-1/2 -translate-y-1/2 -ml-1 rounded-full bg-white shadow-sm ring-1 ring-white/30 pointer-events-none transition-transform duration-100 ${
            isDragging ? 'w-3 h-3 -ml-1.5 scale-110' : 'w-2 h-2'
          }`}
          style={{ left: `${startPct}%` }}
        />
      </div>
    </div>
  );
};

export const MiniPlayer: React.FC<MiniPlayerProps> = ({ onExpand }) => {
  const { t, isRTL, dir } = useTranslation();
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playbackState = usePlayerStore((state) => state.playbackState);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const nextTrack = usePlayerStore((state) => state.nextTrack);
  const previousTrack = usePlayerStore((state) => state.previousTrack);
  const setMobilePlayerOpen = usePlayerStore((state) => state.setMobilePlayerOpen);

  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const gestureAxis = useRef<'none' | 'x' | 'y'>('none');
  const didSwipeRef = useRef(false);
  // Geometry handed to the expanded sheet so it can grow out of this bar.
  const barRef = useRef<HTMLDivElement | null>(null);
  const artRef = useRef<HTMLDivElement | null>(null);
  // GPU-only compositor motion values (zero per-frame React re-renders while dragging)
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const dragScale = useTransform(dragY, [-44, 0], [1.03, 1]);
  // The bar takes the closing player on the chin: a quick squash as the sheet
  // disappears, then it bounces back to rest.
  const catchPop = useMotionValue(1);
  const barScale = useTransform([dragScale, catchPop], ([drag, pop]) => (drag as number) * (pop as number));
  const isPlayerOpen = usePlayerStore((state) => state.isMobilePlayerOpen);
  const wasPlayerOpen = useRef(false);
  const theme = useTrackTheme(currentTrack);

  useEffect(() => {
    if (wasPlayerOpen.current && !isPlayerOpen) {
      catchPop.set(0.93);
      animate(catchPop, 1, { type: 'spring', stiffness: 460, damping: 15, mass: 0.7 });
    }
    wasPlayerOpen.current = isPlayerOpen;
  }, [isPlayerOpen, catchPop]);

  if (!currentTrack) return null;

  const handleExpand = () => {
    triggerHaptic('light');
    captureMorphOrigin(barRef.current, artRef.current);
    setMobilePlayerOpen(true);
    onExpand?.();
  };

  const snapDragBack = () => {
    animate(dragX, 0, APPLE_SPRING_FAST);
    animate(dragY, 0, APPLE_SPRING_FAST);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    dragX.stop();
    dragY.stop();
    touchStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
    gestureAxis.current = 'none';
    didSwipeRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.touches[0];
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;

    if (gestureAxis.current === 'none') {
      if (Math.abs(dx) > Math.abs(dy) * 1.15 && Math.abs(dx) > 8) {
        gestureAxis.current = 'x';
      } else if (dy < -8 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        gestureAxis.current = 'y';
      }
    }

    if (gestureAxis.current === 'x') {
      didSwipeRef.current = true;
      dragX.set(dx * 0.45);
    } else if (gestureAxis.current === 'y') {
      didSwipeRef.current = true;
      // Smooth 1:1 upward pull preview before expanding into Full-Screen Player
      dragY.set(Math.max(-44, Math.min(0, dy * 0.55)));
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    const dt = Date.now() - touchStartRef.current.time;
    const velocityX = Math.abs(dx) / Math.max(dt, 1);
    const velocityY = Math.abs(dy) / Math.max(dt, 1);

    if (gestureAxis.current === 'x') {
      if (dx < -60 || (dx < -25 && velocityX > 0.4)) {
        triggerHaptic('light');
        nextTrack({ forceImmediate: true });
      } else if (dx > 60 || (dx > 25 && velocityX > 0.4)) {
        triggerHaptic('light');
        previousTrack();
      }
    } else if (dy < -24 || (dy < -12 && velocityY > 0.35)) {
      didSwipeRef.current = true;
      handleExpand();
    }

    touchStartRef.current = null;
    gestureAxis.current = 'none';
    snapDragBack();
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
    gestureAxis.current = 'none';
    didSwipeRef.current = false;
    snapDragBack();
  };

  return (
    <motion.div
      data-shell="mini"
      initial={{ y: 24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: 24, opacity: 0 }}
      transition={APPLE_SPRING_FAST}
      style={{
        bottom: 'calc(var(--nav-height, 58px) + env(safe-area-inset-bottom, 0px) + 8px)',
      }}
      className="fixed inset-x-2.5 z-40 flex justify-center pointer-events-none select-none will-change-transform"
    >
    <motion.div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      ref={barRef}
      data-testid="mini-player"
      style={{
        x: dragX,
        y: dragY,
        scale: barScale,
        backgroundImage: `linear-gradient(135deg, ${theme.miniPlayerBg} 0%, rgba(20, 20, 25, 0.96) 100%)`,
        touchAction: 'pan-y',
      }}
      className="ios-liquid-glass w-full max-w-[480px] h-[60px] rounded-[14px] px-2.5 flex items-center gap-2.5 overflow-visible select-none cursor-pointer pointer-events-auto transition-colors duration-300 will-change-transform"
      dir={dir}
      onClick={() => {
        if (didSwipeRef.current) {
          didSwipeRef.current = false;
          return;
        }
        handleExpand();
      }}
    >
      {/* 1. Artwork (44x44 crisp rounded square) */}
      <div ref={artRef} data-morph="art" className="relative w-[44px] h-[44px] min-w-[44px] min-h-[44px] rounded-[9px] overflow-hidden shrink-0 bg-black/60 shadow-md aspect-square">
        <motion.img
          key={currentTrack.id}
          src={getOptimizedCoverUrl(currentTrack.coverUrl || currentTrack.artworkUrl, 'thumb')}
          alt={currentTrack.title}
          initial={{ opacity: 0.72, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="w-full h-full object-cover shrink-0 select-none pointer-events-none"
          onError={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            getOfflineArtworkUrl(currentTrack.id).then((blobUrl) => {
              if (blobUrl && img.src !== blobUrl) {
                img.src = blobUrl;
              } else {
                img.src = './logo.svg';
              }
            }).catch(() => {
              img.src = './logo.svg';
            });
          }}
        />
      </div>

      {/* 2. Track Title & Artist (Calm vertical settle — consistent in RTL & LTR) */}
      <div data-morph="text" className="flex-1 min-w-0 overflow-hidden">
        <motion.div
          key={currentTrack.id}
          initial={{ opacity: 0.75, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        >
          <h4
            dir="auto"
            className="text-[14px] font-bold text-white truncate block leading-tight text-start"
          >
            {currentTrack.title}
          </h4>
          <p
            dir="auto"
            className="text-[11.5px] text-white/65 truncate block mt-0.5 font-medium leading-tight text-start"
          >
            {currentTrack.artist}
          </p>
        </motion.div>
      </div>

      {/* 3. Tactile Controls: Favorite (Now Playing Only) + Play/Pause + Next */}
      <div
        className="flex items-center gap-1 shrink-0 pointer-events-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <SmartSaveButton track={currentTrack} size="sm" />

        <motion.button
          type="button"
          data-testid="mini-play-pause-btn"
          data-morph="play"
          whileTap={{ scale: 0.88 }}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic('medium');
            togglePlayPause();
          }}
          className={`w-9 h-9 min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-white active:bg-white/10 transition-colors cursor-pointer touch-manipulation ${
            playbackState === 'buffering' ? 'ring-1 ring-white/30' : ''
          }`}
          aria-label={isPlaying ? t.pause : t.play}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={isPlaying ? 'pause' : playbackState === 'buffering' ? 'buf' : 'play'}
              initial={{ scale: 0.65, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.65, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 400, damping: 28 }}
              className="flex items-center justify-center"
            >
              {isPlaying ? (
                <Pause className="w-[19px] h-[19px] fill-white text-white" />
              ) : playbackState === 'buffering' ? (
                <div className="w-4 h-4 rounded-full border-2 border-white/25 border-t-white animate-spin" />
              ) : (
                <Play className="w-[19px] h-[19px] fill-white text-white translate-x-0.5" />
              )}
            </motion.span>
          </AnimatePresence>
        </motion.button>

        <motion.button
          type="button"
          data-testid="mini-next-btn"
          whileTap={{ scale: 0.86 }}
          transition={LUXURY_SPRING}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic('light');
            nextTrack({ forceImmediate: true });
          }}
          className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-white/85 active:bg-white/10 transition-colors cursor-pointer touch-manipulation"
          aria-label={t.next}
        >
          <SkipForward className="w-[17px] h-[17px] fill-current" />
        </motion.button>
      </div>

      {/* 4. Bottom recessed hairline progress bar */}
      <MiniPlayerProgressBar />
    </motion.div>
    </motion.div>
  );
};
