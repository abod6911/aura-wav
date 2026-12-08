import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, memo } from 'react';
import { animate, motion, AnimatePresence, useMotionValue, useTransform, useDragControls } from 'framer-motion';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import { triggerHaptic } from '../../utils/haptics';
import { TimelineSlider } from './TimelineSlider';
import { useSpringPress } from './useSpringPress';
import { TransportMorphRow } from './TransportMorphRow';
import { takeMorphOrigin, peekMorphOrigin, readMorphOrigin, MorphOrigin } from './morphOrigin';
import { TrackActionSheet } from '../library/TrackActionSheet';
import { getActiveLyricIndex } from '../../services/lyricsParser';
import { getTrackLyrics } from '../../services/lyricsService';
import { Track } from '../../types';
import { getOfflineArtworkUrl } from '../../utils/offlineStorage';
import { useTrackTheme } from '../../utils/colorExtractor';
import { appleSpring } from '../../utils/appleSpring';
import { isArabicText } from '../../utils/formatters';
import { SmartSaveButton } from '../common/SmartSaveButton';
import { djAudioEngine } from '../../lib/audioEngine';
import {
  ChevronDown,
  MoreHorizontal,
  Airplay,
  Shuffle,
  SkipBack,
  Play,
  Pause,
  SkipForward,
  Repeat,
  Repeat1,
  Mic2,
  Sliders,
  ListMusic,
  ArrowUp,
  ArrowDown,
  Trash2,
  Music2,
  CheckCircle2,
  ArrowDownToLine,
  Disc3,
  Loader2,
  Search,
  RefreshCw,
  Radio,
} from 'lucide-react';

// Mini player -> full screen in 700ms. One spring clock for the whole move: the
// bar's surface grows into the screen (near-critically damped, a surface must
// never overshoot its own frame) while the cover, title and play button ride the
// bouncy preset and overshoot into place.
const SURFACE_SPRING = appleSpring({ T: 0.7, dampingRatio: 0.92 });
const ELEMENT_SPRING = appleSpring({ T: 0.7, dampingRatio: 0.7 });
// Dismissal is its own choreography, not the open played backwards: the stage,
// the glass and the chrome dissolve out from under the content, the controls
// retract into the play button, and the cover, title and play fly down into the
// bar with a real bounce. Nothing is clipped on the way, and the bar catches the
// player with a pop once the sheet is gone.
const EXIT_COVER = appleSpring({ T: 0.3, dampingRatio: 0.6 });
const EXIT_TEXT = appleSpring({ T: 0.26, dampingRatio: 0.66 });
const EXIT_SCENE = { duration: 0.26, delay: 0.04, ease: [0.4, 0, 1, 1] } as const;
// The chrome (header, timeline, small buttons) is full-size UI: it has to be gone
// almost immediately, or it ghosts over the app it is dissolving onto.
const EXIT_CHROME = { duration: 0.12, ease: 'easeOut' } as const;
// Content and bar are different elements: they hand over with a dissolve, not a
// hard swap. The title goes early (it sits closest to the bar's own title), the
// cover and the play button stay for the bounce.
const EXIT_TEXT_FADE = { duration: 0.12, delay: 0.18, ease: 'linear' } as const;
const EXIT_CONTENT = { duration: 0.14, delay: 0.28, ease: 'linear' } as const;
const CLOSE_MS = 470;

const buildMorphClip = (origin: MorphOrigin | null, progress: number) => {
  if (!origin) return 'inset(0px round 0px)';
  const v = Math.min(1, Math.max(0, progress));
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const top = origin.bar.top * (1 - v);
  const left = origin.bar.left * (1 - v);
  const right = Math.max(0, vw - origin.bar.right) * (1 - v);
  const bottom = Math.max(0, vh - origin.bar.bottom) * (1 - v);
  const radius = 14 * (1 - v);
  return `inset(${top.toFixed(2)}px ${right.toFixed(2)}px ${bottom.toFixed(2)}px ${left.toFixed(2)}px round ${radius.toFixed(2)}px)`;
};

interface ExpandedPlayerProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ExpandedPlayer: React.FC<ExpandedPlayerProps> = ({ isOpen, onClose }) => {
  const isMobilePlayerOpen = usePlayerStore((state) => state.isMobilePlayerOpen);
  const effectiveOpen = isOpen || isMobilePlayerOpen;
  const hasTrack = usePlayerStore((state) => !!state.currentTrack);

  return (
    <AnimatePresence>
      {effectiveOpen && hasTrack && <ExpandedPlayerSheet onClose={onClose} />}
    </AnimatePresence>
  );
};

// =========================================================================
// EMBEDDED SYNCED LYRICS VIEW (DESKTOP STAGE & MOBILE SHEET)
// =========================================================================
interface EmbeddedLyricsViewProps {
  track: Track;
  onSeek: (time: number) => void;
  desktopMode?: boolean;
  onSwitchToQueue?: () => void;
  onOpenAlbum?: () => void;
  onOpenEqualizer?: () => void;
}

const LyricsSyncControls: React.FC<{ track: Track; compact?: boolean }> = memo(({ track, compact = false }) => {
  const { isRTL } = useTranslation();
  const [isFetchingLyrics, setIsFetchingLyrics] = useState(false);
  const lyricsOffsetSec = usePlayerStore((state) => state.lyricsOffsetSec);
  const setLyricsOffsetSec = usePlayerStore((state) => state.setLyricsOffsetSec);

  const hasLyrics = Boolean((track.syncedLyrics && track.syncedLyrics.length > 0) || track.lyrics);
  if (!hasLyrics) return null;

  const handleFetchLyrics = async () => {
    if (isFetchingLyrics) return;
    setIsFetchingLyrics(true);
    try {
      const res = await getTrackLyrics(track);
      const store = usePlayerStore.getState();
      if (res && (res.syncedLyrics?.length || res.plainLyrics)) {
        await store.updateTrackMetadata(track.id, {
          syncedLyrics: res.syncedLyrics,
          lyrics: res.plainLyrics || track.lyrics,
        });
        store.addToast(isRTL ? 'تم جلب الكلمات المتزامنة بنجاح!' : 'Synced lyrics loaded!', undefined, 'success');
      } else {
        store.addToast(isRTL ? 'لم يتم العثور على كلمات لهذا المسار' : 'No lyrics found for this track', undefined, 'info');
      }
    } catch {
      usePlayerStore.getState().addToast(isRTL ? 'تعذر جلب الكلمات حالياً' : 'Could not fetch lyrics', undefined, 'warning');
    } finally {
      setIsFetchingLyrics(false);
    }
  };

  return (
    <div
      className={`flex items-center gap-1.5 ${
        compact
          ? 'justify-between w-full px-2.5 py-1 rounded-full bg-white/[0.045] border border-white/[0.08] backdrop-blur-md'
          : ''
      }`}
    >
      <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-black/40 border border-white/[0.08]" dir="ltr">
        <motion.button
          type="button"
          whileTap={{ scale: 0.9 }}
          onClick={() => {
            triggerHaptic('light');
            setLyricsOffsetSec(lyricsOffsetSec - 0.25);
          }}
          className="px-2 py-0.5 rounded-full hover:bg-white/[0.1] text-[10px] font-mono text-zinc-300 hover:text-white cursor-pointer transition-colors"
          title={isRTL ? 'تأخير الكلمات 0.25 ثانية' : 'Delay lyrics -0.25s'}
        >
          -0.25s
        </motion.button>
        <motion.button
          type="button"
          whileTap={{ scale: 0.9 }}
          onClick={() => {
            triggerHaptic('light');
            setLyricsOffsetSec(0);
          }}
          className="px-2 py-0.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[10px] font-mono text-[#1DB954] font-bold cursor-pointer tabular-nums transition-colors"
          title={isRTL ? 'إعادة ضبط التزامن' : 'Reset sync offset'}
        >
          {lyricsOffsetSec >= 0 ? `+${lyricsOffsetSec.toFixed(2)}s` : `${lyricsOffsetSec.toFixed(2)}s`}
        </motion.button>
        <motion.button
          type="button"
          whileTap={{ scale: 0.9 }}
          onClick={() => {
            triggerHaptic('light');
            setLyricsOffsetSec(lyricsOffsetSec + 0.25);
          }}
          className="px-2 py-0.5 rounded-full hover:bg-white/[0.1] text-[10px] font-mono text-zinc-300 hover:text-white cursor-pointer transition-colors"
          title={isRTL ? 'تقديم الكلمات 0.25 ثانية' : 'Advance lyrics +0.25s'}
        >
          +0.25s
        </motion.button>
      </div>

      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        disabled={isFetchingLyrics}
        onClick={() => {
          triggerHaptic('light');
          handleFetchLyrics();
        }}
        className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[10.5px] font-semibold text-zinc-200 hover:text-white cursor-pointer disabled:opacity-50 shrink-0 transition-colors"
        title={isRTL ? 'تحديث الكلمات' : 'Resync lyrics'}
      >
        <RefreshCw className={`w-3 h-3 text-[#1DB954] ${isFetchingLyrics ? 'animate-spin' : ''}`} />
        <span>{isRTL ? 'تحديث' : 'Resync'}</span>
      </motion.button>
    </div>
  );
});
LyricsSyncControls.displayName = 'LyricsSyncControls';

const EmbeddedLyricsView: React.FC<EmbeddedLyricsViewProps> = memo(({
  track,
  onSeek,
  desktopMode = false,
  onSwitchToQueue,
  onOpenAlbum,
  onOpenEqualizer,
}) => {
  const { isRTL } = useTranslation();
  const [activeIdx, setActiveIdx] = useState(-1);
  const [isFetchingLyrics, setIsFetchingLyrics] = useState(false);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lyricsOffsetSec = usePlayerStore((state) => state.lyricsOffsetSec);

  const synced = track.syncedLyrics && track.syncedLyrics.length > 0 ? track.syncedLyrics : null;
  const plain = track.lyrics || null;

  useEffect(() => {
    if (!synced) {
      setActiveIdx(-1);
      return;
    }
    const initIdx = getActiveLyricIndex(synced, usePlayerStore.getState().currentTime + lyricsOffsetSec + 0.12);
    setActiveIdx(initIdx);
    return usePlayerStore.subscribe((state) => {
      const idx = getActiveLyricIndex(synced, state.currentTime + state.lyricsOffsetSec + 0.12);
      setActiveIdx((prev) => (prev !== idx ? idx : prev));
    });
  }, [synced, lyricsOffsetSec]);

  useEffect(() => {
    if (activeLineRef.current && containerRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [activeIdx]);

  const handleFetchLyrics = async () => {
    if (isFetchingLyrics) return;
    setIsFetchingLyrics(true);
    try {
      const res = await getTrackLyrics(track);
      const store = usePlayerStore.getState();
      if (res && (res.syncedLyrics?.length || res.plainLyrics)) {
        await store.updateTrackMetadata(track.id, {
          syncedLyrics: res.syncedLyrics,
          lyrics: res.plainLyrics || track.lyrics,
        });
        store.addToast(isRTL ? 'تم جلب الكلمات المتزامنة بنجاح!' : 'Synced lyrics loaded!', undefined, 'success');
      } else {
        store.addToast(isRTL ? 'لم يتم العثور على كلمات لهذا المسار' : 'No lyrics found for this track', undefined, 'info');
      }
    } catch {
      usePlayerStore.getState().addToast(isRTL ? 'تعذر جلب الكلمات حالياً' : 'Could not fetch lyrics', undefined, 'warning');
    } finally {
      setIsFetchingLyrics(false);
    }
  };

  return (
    <div
      ref={containerRef}
      data-expanded-inner-scroll="true"
      className={`w-full h-full max-h-full overflow-y-auto no-scrollbar select-none ${
        desktopMode ? 'px-5 py-4 space-y-3' : 'px-4 py-3 space-y-3.5'
      }`}
      style={{ touchAction: 'pan-y', overscrollBehavior: 'contain' }}
    >

      {synced ? (
        synced.map((line, idx) => {
          const isActive = idx === activeIdx;
          const isArabic = /[\u0600-\u06FF]/.test(line.text);
          return (
            <div
              key={`${idx}-${line.time}`}
              ref={isActive ? activeLineRef : null}
              onClick={() => {
                triggerHaptic('light');
                onSeek(line.time);
              }}
              className={`rounded-2xl transition-[background-color,border-color,transform] duration-200 cursor-pointer border ${
                desktopMode ? 'py-3 px-4' : 'py-2.5 px-3'
              } ${
                isActive
                  ? 'bg-white/[0.09] border-white/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                  : 'border-transparent hover:bg-white/[0.04]'
              }`}
              dir={isArabic ? 'rtl' : 'ltr'}
            >
              <p
                className={`font-sans transition-[color,opacity,transform] duration-200 leading-relaxed ${
                  isActive
                    ? desktopMode
                      ? 'text-[23px] lg:text-[26px] font-black text-white'
                      : 'text-[21px] sm:text-[23px] font-black text-white'
                    : desktopMode
                    ? 'text-[17px] lg:text-[19px] font-semibold text-white/55 hover:text-white/85'
                    : 'text-[17px] sm:text-[18px] font-semibold text-white/45 hover:text-white/80'
                }`}
              >
                <bdi dir="auto">{line.text}</bdi>
              </p>
            </div>
          );
        })
      ) : plain ? (
        <div
          className={`py-4 px-4 leading-loose text-white/80 font-medium whitespace-pre-line ${
            desktopMode ? 'text-lg text-start' : 'text-base text-center sm:text-start'
          }`}
        >
          <bdi dir="auto">{plain}</bdi>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center h-full min-h-[260px] text-center px-6 space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-white/[0.05] border border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] flex items-center justify-center text-zinc-300">
            <Music2 className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <p className="text-base font-bold text-white/90">
              {isRTL ? 'كلمات الأغنية غير متوفرة لهذا المسار' : "Lyrics aren't available for this track"}
            </p>
            <p className="text-xs text-zinc-400 max-w-sm leading-relaxed">
              {isRTL
                ? 'اضغط على جلب الكلمات للبحث التلقائي المتزامن أو استمر بالاستماع.'
                : 'Tap Fetch Lyrics to search synced lyrics automatically or keep listening.'}
            </p>
          </div>
          <button
            type="button"
            disabled={isFetchingLyrics}
            onClick={handleFetchLyrics}
            className="px-4 py-2 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-bold text-xs flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {isFetchingLyrics ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            <span>{isFetchingLyrics ? (isRTL ? 'جاري البحث...' : 'Searching...') : (isRTL ? 'جلب الكلمات المتزامنة' : 'Fetch Synced Lyrics')}</span>
          </button>
          {desktopMode && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              {onSwitchToQueue && (
                <button
                  type="button"
                  onClick={onSwitchToQueue}
                  className="satin-metal-button px-4 py-2 rounded-full text-xs font-semibold text-white flex items-center gap-2 cursor-pointer"
                >
                  <ListMusic className="w-3.5 h-3.5 text-[#1DB954]" />
                  <span>{isRTL ? 'عرض قائمة الانتظار' : 'View Up Next'}</span>
                </button>
              )}
              {onOpenEqualizer && (
                <button
                  type="button"
                  onClick={onOpenEqualizer}
                  className="satin-metal-button px-4 py-2 rounded-full text-xs font-semibold text-zinc-200 flex items-center gap-2 cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>{isRTL ? 'المعادل الصوتي' : 'Equalizer'}</span>
                </button>
              )}
              {track.album && onOpenAlbum && (
                <button
                  type="button"
                  onClick={onOpenAlbum}
                  className="satin-metal-button px-4 py-2 rounded-full text-xs font-semibold text-zinc-200 flex items-center gap-2 cursor-pointer"
                >
                  <Disc3 className="w-3.5 h-3.5" />
                  <span>{isRTL ? 'عرض الألبوم' : 'View Album'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
EmbeddedLyricsView.displayName = 'EmbeddedLyricsView';

// =========================================================================
// EMBEDDED UP NEXT QUEUE VIEW
// =========================================================================
interface EmbeddedQueueViewProps {
  currentTrack: Track;
  isPlaying: boolean;
  userQueue: Track[];
  queue: Track[];
  playTrack: (track: Track) => void;
  playFromUserQueue: (index: number) => void;
  reorderUserQueue: (start: number, end: number) => void;
  removeFromUserQueue: (index: number) => void;
  clearUserQueue: () => void;
}

const EmbeddedQueueView: React.FC<EmbeddedQueueViewProps> = memo(({
  currentTrack,
  isPlaying,
  userQueue,
  queue,
  playTrack,
  playFromUserQueue,
  reorderUserQueue,
  removeFromUserQueue,
  clearUserQueue,
}) => {
  const { isRTL } = useTranslation();
  const currentIdx = queue.findIndex((t) => t.id === currentTrack.id);
  const upcomingLibraryTracks = currentIdx >= 0 ? queue.slice(currentIdx + 1, currentIdx + 30) : queue.slice(0, 30);

  return (
    <div
      data-expanded-inner-scroll="true"
      className="w-full h-full max-h-full overflow-y-auto px-3 py-3 space-y-4 no-scrollbar select-none"
      style={{ touchAction: 'pan-y', overscrollBehavior: 'contain' }}
    >
      {/* Header bar */}
      <div className="flex items-center justify-between px-1 pt-1">
        <span className="text-xs font-bold uppercase tracking-wider text-white/75">
          {isRTL ? 'قائمة التشغيل التالية (Up Next)' : 'Up Next Queue'}
        </span>
        {userQueue.length > 0 && (
          <button
            type="button"
            onClick={() => {
              triggerHaptic('medium');
              clearUserQueue();
            }}
            className="flex items-center gap-1.5 text-[11px] font-bold text-red-400 hover:text-red-300 cursor-pointer px-2.5 py-1 rounded-full bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isRTL ? 'تفريغ القائمة' : 'Clear'}</span>
          </button>
        )}
      </div>

      {/* 1. NOW PLAYING */}
      <div className="space-y-1.5">
        <span className="text-[10px] font-mono font-semibold uppercase text-zinc-400 px-1">
          {isRTL ? 'يتم التشغيل الآن' : 'Now Playing'}
        </span>
        <div className="flex items-center gap-3 p-2.5 rounded-2xl bg-white/[0.07] border border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
          <div className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl overflow-hidden bg-black/60 shrink-0 border border-white/15 relative">
            <img
              src={currentTrack.artworkUrl || currentTrack.coverUrl || './logo.svg'}
              alt={currentTrack.title}
              className="w-full h-full object-cover"
            />
            {isPlaying && (
              <div className="absolute inset-0 bg-black/45 flex items-center justify-center gap-0.5">
                <span className="w-0.5 h-3 bg-[#1DB954] aura-soundbar-1 rounded-full" />
                <span className="w-0.5 h-4 bg-[#1DB954] aura-soundbar-2 rounded-full" />
                <span className="w-0.5 h-2.5 bg-[#1DB954] aura-soundbar-3 rounded-full" />
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h5 dir="auto" className="text-xs sm:text-sm font-bold text-[#1DB954] truncate leading-snug">
              {currentTrack.title}
            </h5>
            <p dir="auto" className="text-[11px] text-zinc-300 truncate mt-0.5">
              {currentTrack.artist}
            </p>
          </div>
          <span className="text-[10px] font-mono text-zinc-400 shrink-0 px-2 tabular-nums">
            {currentTrack.duration ? `${Math.floor(currentTrack.duration / 60)}:${String(Math.floor(currentTrack.duration % 60)).padStart(2, '0')}` : '3:00'}
          </span>
        </div>
      </div>

      {/* 2. PLAYING NEXT (PRIORITY QUEUE) */}
      {userQueue.length > 0 && (
        <div className="space-y-1.5">
          <span className="text-[10px] font-mono font-semibold uppercase text-[#1DB954] px-1 flex items-center gap-1.5">
            <span>{isRTL ? 'التشغيل التالي مباشرة (Priority)' : 'Playing Next'}</span>
            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#1DB954]/20 border border-[#1DB954]/30 text-[#1DB954]">
              {userQueue.length}
            </span>
          </span>
          <div className="space-y-1.5">
            {userQueue.map((track, idx) => (
              <div
                key={`${track.id}-uq-${idx}`}
                className="flex items-center gap-2.5 p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] transition-colors group"
              >
                <div
                  onClick={() => {
                    triggerHaptic('light');
                    playFromUserQueue(idx);
                  }}
                  className="w-10 h-10 min-w-[40px] min-h-[40px] rounded-lg overflow-hidden bg-black/60 shrink-0 border border-white/10 cursor-pointer"
                >
                  <img
                    src={track.artworkUrl || track.coverUrl || './logo.svg'}
                    alt={track.title}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div
                  onClick={() => {
                    triggerHaptic('light');
                    playFromUserQueue(idx);
                  }}
                  className="flex-1 min-w-0 cursor-pointer"
                >
                  <h6 dir="auto" className="text-xs font-bold text-white truncate leading-tight">
                    {track.title}
                  </h6>
                  <p dir="auto" className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                    {track.artist}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        reorderUserQueue(idx, idx - 1);
                      }}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                      title={isRTL ? 'تحريك للأعلى' : 'Move up'}
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {idx < userQueue.length - 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        reorderUserQueue(idx, idx + 1);
                      }}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                      title={isRTL ? 'تحريك للأسفل' : 'Move down'}
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      removeFromUserQueue(idx);
                    }}
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-white/10 transition-colors cursor-pointer"
                    title={isRTL ? 'حذف من القائمة' : 'Remove'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 3. UPCOMING FROM LIBRARY / PLAYLIST */}
      {upcomingLibraryTracks.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <span className="text-[10px] font-mono font-semibold uppercase text-zinc-400 px-1">
            {isRTL ? 'قادم من المكتبة / القائمة' : 'Upcoming from Library'}
          </span>
          <div className="space-y-1">
            {upcomingLibraryTracks.map((track) => (
              <div
                key={`${track.id}-upc`}
                onClick={() => {
                  triggerHaptic('light');
                  playTrack(track);
                }}
                className="flex items-center gap-3 p-2 rounded-xl hover:bg-white/[0.06] border border-transparent hover:border-white/[0.06] transition-colors cursor-pointer group"
              >
                <div className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-lg overflow-hidden bg-black/60 shrink-0 border border-white/10">
                  <img
                    src={track.artworkUrl || track.coverUrl || './logo.svg'}
                    alt={track.title}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <h6 dir="auto" className="text-xs font-semibold text-white/90 truncate leading-tight group-hover:text-white">
                    {track.title}
                  </h6>
                  <p dir="auto" className="text-[10px] text-zinc-400 truncate mt-0.5">
                    {track.artist}
                  </p>
                </div>
                <span className="text-[10px] font-mono text-zinc-500 shrink-0 tabular-nums">
                  {track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, '0')}` : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
EmbeddedQueueView.displayName = 'EmbeddedQueueView';

// =========================================================================
// SPRING CONTROL BUTTON — live physics for the mobile transport row
// =========================================================================
interface SpringControlProps {
  controlId: string;
  testId: string;
  ariaLabel: string;
  className: string;
  pressScale?: number;
  pressOffset?: number;
  /** Neighbour push offset in px (springs without touching the held state). */
  offset: number;
  onPressChange: (id: string | null) => void;
  onActivate: () => void;
  children: React.ReactNode;
}

const SpringControl: React.FC<SpringControlProps> = memo(
  ({ controlId, testId, ariaLabel, className, pressScale, pressOffset, offset, onPressChange, onActivate, children }) => {
    const { ref, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, setOffset } = useSpringPress({
      pressScale,
      pressOffset,
    });
    // A wiggled button should spring back, not fire — Spotify-style drag tolerance.
    const pressOrigin = useRef({ x: 0, y: 0 });
    const dragged = useRef(false);

    useEffect(() => {
      setOffset(offset);
    }, [offset, setOffset]);

    return (
      <button
        ref={ref}
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        className={`spring-control ${className}`}
        style={{ touchAction: 'none' }}
        onPointerDown={(e) => {
          pressOrigin.current = { x: e.clientX, y: e.clientY };
          dragged.current = false;
          onPressChange(controlId);
          onPointerDown(e);
        }}
        onPointerMove={(e) => {
          if (Math.hypot(e.clientX - pressOrigin.current.x, e.clientY - pressOrigin.current.y) > 6) {
            dragged.current = true;
          }
          onPointerMove(e);
        }}
        onPointerUp={() => {
          onPressChange(null);
          onPointerUp();
        }}
        onPointerCancel={() => {
          onPressChange(null);
          onPointerCancel();
        }}
        onPointerLeave={() => {
          onPressChange(null);
          onPointerUp();
        }}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          onActivate();
        }}
      >
        {children}
      </button>
    );
  },
);
SpringControl.displayName = 'SpringControl';

// =========================================================================
// MAIN EXPANDED PLAYER SHEET COMPONENT
// =========================================================================
const ExpandedPlayerSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { isRTL, dir } = useTranslation();
  const currentTrack = usePlayerStore((state) => state.currentTrack!);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playbackState = usePlayerStore((state) => state.playbackState);
  const duration = usePlayerStore((state) => state.duration);
  const shuffle = usePlayerStore((state) => state.shuffle);
  const repeatMode = usePlayerStore((state) => state.repeatMode);
  const userQueue = usePlayerStore((state) => state.userQueue);
  const queue = usePlayerStore((state) => state.queue);

  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const nextTrack = usePlayerStore((state) => state.nextTrack);
  const previousTrack = usePlayerStore((state) => state.previousTrack);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const seek = usePlayerStore((state) => state.seek);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const cycleRepeat = usePlayerStore((state) => state.cycleRepeat);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const downloadingTrackIds = usePlayerStore((state) => state.downloadingTrackIds);
  const downloadTrackForOffline = usePlayerStore((state) => state.downloadTrackForOffline);
  const reorderUserQueue = usePlayerStore((state) => state.reorderUserQueue);
  const removeFromUserQueue = usePlayerStore((state) => state.removeFromUserQueue);
  const clearUserQueue = usePlayerStore((state) => state.clearUserQueue);
  const playFromUserQueue = usePlayerStore((state) => state.playFromUserQueue);

  const setMobilePlayerOpen = usePlayerStore((state) => state.setMobilePlayerOpen);
  const setEqualizerOpen = usePlayerStore((state) => state.setEqualizerOpen);
  const setSyncPartyOpen = usePlayerStore((state) => state.setSyncPartyOpen);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Mobile switches center slot between artwork/lyrics/queue; Desktop shows Artwork + Context Pane side-by-side
  const [activeCenterView, setActiveCenterView] = useState<'artwork' | 'lyrics' | 'queue'>('artwork');
  const [desktopContextTab, setDesktopContextTab] = useState<'lyrics' | 'queue'>('lyrics');
  const [isActionSheetOpen, setActionSheetOpen] = useState(false);
  // Spring transport row: which control is held, and the neighbour it pushes.
  const [pressedControl, setPressedControl] = useState<string | null>(null);
  const controlOffset = (id: string) => {
    if (pressedControl === 'next') return id === 'repeat' ? 10 : 0;
    if (pressedControl === 'prev') return id === 'shuffle' ? -10 : 0;
    return 0;
  };
  const theme = useTrackTheme(currentTrack);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetDragControls = useDragControls();
  const [isDismissing, setIsDismissing] = useState(false);

  // Container morph: the sheet's clip window grows out of the mini bar rect.
  const morphOriginRef = useRef<MorphOrigin | null>(peekMorphOrigin());
  const morphRan = useRef(false);
  // True only for the sheet instance that was opened from the mini bar; used to
  // skip the "fade the content in" entrances that would fight the morph.
  const [isMorphMount, setIsMorphMount] = useState(() => Boolean(peekMorphOrigin()));
  // Set while the sheet shrinks back into the bar; keeps the morph geometry live
  // until the store finally unmounts the sheet.
  const [isClosing, setIsClosing] = useState(false);
  // Guard so a second tap during the reverse cannot restart or double-unmount.
  const closingRef = useRef(false);
  // Anything that is travelling can leave its boxes, on the way out as well.
  const isMorphing = isMorphMount || isClosing;
  // Untransformed seats, captured before the open morph moved anything, so the
  // close can aim back at them no matter where the cover currently is.
  const morphLayoutRef = useRef<{ artW: DOMRect; artI: DOMRect; text: DOMRect | null } | null>(null);
  const morphReveal = useMotionValue(0);
  const sheetClipPath = useTransform(morphReveal, (v) => buildMorphClip(morphOriginRef.current, v));
  // Used by the close: the whole scene (glass, stage, chrome) dissolves away
  // under the content, which keeps flying on its own springs.
  const sceneFade = useMotionValue(1);
  // ...and the content itself dissolves into the bar's own elements at the end.
  const contentFade = useMotionValue(1);
  const textFade = useMotionValue(1);
  const chromeOut = useMotionValue(1);
  // The bar's glass surface dissolves into the stage as the window opens.
  const glassFade = useTransform([morphReveal, sceneFade], ([v, s]: number[]) => (1 - v) * s);
  const stageFade = useTransform([morphReveal, sceneFade], ([v, s]: number[]) => v * s);
  // Everything that does not morph (header, timeline, secondary buttons) fades
  // in only once the travelling cover, title and play button are nearly home, so
  // nothing they pass over is already parked in their way.
  const chromeFade = useTransform(
    [morphReveal, sceneFade, chromeOut],
    ([v, s, c]: number[]) => Math.min(1, Math.max(0, (v - 0.6) / 0.4)) * s * c,
  );

  const artworkRef = useRef<HTMLDivElement | null>(null);
  // The cover itself, which carries its own scale — measured so the flight
  // starts at exactly the thumbnail's rendered size.
  const artworkInnerRef = useRef<HTMLDivElement | null>(null);
  const artMorphX = useMotionValue(0);
  const artMorphY = useMotionValue(0);
  const artMorphScale = useMotionValue(1);
  // Hold the thumbnail's 9px corners while the cover is thumbnail-sized, then
  // hand it back to its real 26px.
  const artMorphRadius = useTransform(artMorphScale, (s) => Math.max(26, 9 / Math.max(s, 0.01)));

  const textRef = useRef<HTMLDivElement | null>(null);
  const textMorphX = useMotionValue(0);
  const textMorphY = useMotionValue(0);
  const textMorphScale = useMotionValue(1);

  useEffect(() => {
    if (!isMorphMount) return;
    // The morph is 700ms; give the springs their tail before the boxes clip again.
    const timer = window.setTimeout(() => setIsMorphMount(false), 1300);
    return () => window.clearTimeout(timer);
  }, [isMorphMount]);

  useLayoutEffect(() => {
    if (isDesktop || morphRan.current) return;
    morphRan.current = true;
    const origin = takeMorphOrigin();
    if (!origin) {
      morphReveal.set(1);
      return;
    }
    morphOriginRef.current = origin;

    // The sheet is never transformed, so each target's layout rect already is
    // its final seat: the elements simply fly there from the bar's landmarks.
    const art = artworkRef.current;
    const artInner = artworkInnerRef.current;
    if (art && artInner) {
      const w = art.getBoundingClientRect();
      const i = artInner.getBoundingClientRect();
      morphLayoutRef.current = { artW: w, artI: i, text: textRef.current?.getBoundingClientRect() ?? null };
      const s = origin.art.width / Math.max(1, i.width);
      artMorphScale.set(s);
      artMorphX.set(origin.art.left - (w.left + s * (i.left - w.left)));
      artMorphY.set(origin.art.top - (w.top + s * (i.top - w.top)));
      animate(artMorphX, 0, ELEMENT_SPRING);
      animate(artMorphY, 0, ELEMENT_SPRING);
      animate(artMorphScale, 1, ELEMENT_SPRING);
    }

    const text = textRef.current;
    if (text && origin.text) {
      const r = text.getBoundingClientRect();
      // Anchor on the text-start edge so RTL and LTR both land square.
      textMorphX.set(isRTL ? origin.text.right - r.right : origin.text.left - r.left);
      textMorphY.set(origin.text.top - r.top);
      textMorphScale.set(origin.text.height / Math.max(1, r.height));
      animate(textMorphX, 0, ELEMENT_SPRING);
      animate(textMorphY, 0, ELEMENT_SPRING);
      animate(textMorphScale, 1, ELEMENT_SPRING);
    }

    animate(morphReveal, 1, SURFACE_SPRING);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live Spotify-style 1:1 cinematic swipe-down-to-minimize physics (morphs smoothly toward MiniPlayer)
  const dragY = useMotionValue(0);
  const dragScale = useTransform(dragY, [0, 340], [1, 0.86]);
  const dragRadius = useTransform(dragY, [0, 96], [0, 38]);
  // Tactile 3D swipe-to-skip artwork tilt & opacity physics on mobile
  const artworkDragX = useMotionValue(0);
  const artworkRotate = useTransform(artworkDragX, [-160, 0, 160], [-6, 0, 6]);
  const artworkOpacity = useTransform(artworkDragX, [-180, 0, 180], [0.74, 1, 0.74]);
  const bodyDragIntentRef = useRef<{
    startX: number;
    startY: number;
    decided: boolean;
    innerScrollEl: HTMLElement | null;
  } | null>(null);

  const handleMobileStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDesktop) return;
    const target = e.target as HTMLElement | null;
    // Never hijack sliders, buttons, or inputs
    if (target?.closest('[role="slider"], input, button, a')) {
      bodyDragIntentRef.current = null;
      return;
    }
    const scrollTop = scrollRef.current?.scrollTop ?? 0;
    const innerScrollEl = target?.closest<HTMLElement>('[data-expanded-inner-scroll="true"]') ?? null;
    if (scrollTop > 2 || (innerScrollEl && innerScrollEl.scrollTop > 2)) {
      bodyDragIntentRef.current = null;
      return;
    }
    bodyDragIntentRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      decided: false,
      innerScrollEl,
    };
  };

  const handleMobileStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const intent = bodyDragIntentRef.current;
    if (!intent || intent.decided || isDesktop) return;
    // Never fight an active horizontal track-skip drag on the artwork
    if (Math.abs(artworkDragX.get()) > 4) {
      intent.decided = true;
      return;
    }
    const dx = e.clientX - intent.startX;
    const dy = e.clientY - intent.startY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (absX < 7 && absY < 7) return;

    const scrollTop = scrollRef.current?.scrollTop ?? 0;
    const innerScrollTop = intent.innerScrollEl?.scrollTop ?? 0;
    if (dy > 8 && absY > absX * 1.25 && scrollTop <= 2 && innerScrollTop <= 2) {
      // Confirmed downward swipe at top of sheet (and top of inner lyrics/queue scroll) -> 1:1 finger tracking into MiniPlayer
      intent.decided = true;
      sheetDragControls.start(e);
    } else {
      // Horizontal track-skip swipe or upward scroll into lyrics/queue -> yield cleanly
      intent.decided = true;
    }
  };

  const handleMobileStagePointerEnd = () => {
    bodyDragIntentRef.current = null;
  };

  const handleScroll = () => {};

  const isDownloaded = downloadedTrackIds.includes(currentTrack.id);
  const isDownloading = downloadingTrackIds.includes(currentTrack.id);
  const artworkSrc = currentTrack.artworkUrl || currentTrack.coverUrl || './logo.svg';

  /**
   * Undo the open morph: the window shrinks back into the bar while the cover,
   * title and play button fly home. Returns false when there is no bar to return
   * to (deep link, desktop), in which case the caller closes immediately.
   */
  const startCloseMorph = (): boolean => {
    const barEl = typeof document !== 'undefined' ? document.querySelector('[data-testid="mini-player"]') : null;
    const artEl = barEl?.querySelector('[data-morph="art"]') ?? null;
    const origin = readMorphOrigin(barEl, artEl);
    const layout = morphLayoutRef.current;
    if (!origin || !layout) return false;

    // The bar is live geometry — re-read it so the surface lands on it exactly.
    morphOriginRef.current = origin;
    const { artW, artI, text } = layout;

    const s = origin.art.width / Math.max(1, artI.width);
    animate(artMorphScale, s, EXIT_COVER);
    animate(artMorphX, origin.art.left - (artW.left + s * (artI.left - artW.left)), EXIT_COVER);
    animate(artMorphY, origin.art.top - (artW.top + s * (artI.top - artW.top)), EXIT_COVER);

    if (origin.text && text) {
      animate(textMorphScale, origin.text.height / Math.max(1, text.height), EXIT_TEXT);
      animate(textMorphX, isRTL ? origin.text.right - text.right : origin.text.left - text.left, EXIT_TEXT);
      animate(textMorphY, origin.text.top - text.top, EXIT_TEXT);
    }

    // The scene leaves first: stage, glass and chrome dissolve while the content
    // keeps its own springs, so nothing is ever sliced by a shrinking window.
    animate(sceneFade, 0, EXIT_SCENE);
    animate(chromeOut, 0, EXIT_CHROME);
    // Then the content dissolves onto the bar's own cover / title / play, which
    // have been sitting underneath the whole time.
    animate(contentFade, 0, EXIT_CONTENT);
    animate(textFade, 0, EXIT_TEXT_FADE);
    return true;
  };

  const handleClose = (options?: { immediate?: boolean }) => {
    if (closingRef.current) return;
    triggerHaptic('light');
    if (isDesktop || options?.immediate || !startCloseMorph()) {
      setMobilePlayerOpen(false);
      onClose?.();
      return;
    }
    // Keep the sheet mounted while it shrinks back into the bar; the store close
    // lands the two together so the bar takes over on the exact final frame.
    closingRef.current = true;
    setIsClosing(true);
    window.setTimeout(() => {
      setMobilePlayerOpen(false);
      onClose?.();
    }, CLOSE_MS);
  };

  const accentColor = theme.accentHex;

  const renderPlayPauseIcon = (sizeClass: string, spinnerSizeClass: string) => {
    const stateKey = isPlaying ? 'pause' : playbackState === 'buffering' ? 'buf' : 'play';
    return (
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={stateKey}
          initial={{ scale: 0.65, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.65, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 360, damping: 28 }}
          className="flex items-center justify-center"
        >
          {isPlaying ? (
            <Pause className={`${sizeClass} fill-black text-black`} />
          ) : playbackState === 'buffering' ? (
            <div className={`${spinnerSizeClass} rounded-full border-2 border-black/25 border-t-black animate-spin`} />
          ) : (
            <Play className={`${sizeClass} fill-black text-black translate-x-0.5`} />
          )}
        </motion.span>
      </AnimatePresence>
    );
  };

  return (
    <motion.div
      key="expanded-player-sheet"
      data-testid="expanded-player-sheet"
      initial={isDesktop ? { opacity: 0, y: 28, scale: 0.975 } : false}
      animate={isDesktop ? { opacity: 1, y: 0, scale: 1 } : undefined}
      exit={
        isDesktop
          ? { opacity: 0, y: 36, scale: 0.97 }
          : isClosing
          ? { opacity: 0, transition: { duration: 0 } }
          : { y: '100%', scale: 0.94, opacity: 0.85 }
      }
      transition={
        isDesktop
          ? { duration: 0.22, ease: [0.32, 0.72, 0, 1] }
          : { type: 'spring', stiffness: 340, damping: 34, mass: 0.92 }
      }
      onWheel={(e) => e.stopPropagation()}
      style={
        isDesktop
          ? { overscrollBehavior: 'contain', touchAction: 'none' }
          : {
              overscrollBehavior: 'contain',
              touchAction: 'none',
              clipPath: sheetClipPath,
              willChange: 'clip-path',
              pointerEvents: isClosing ? 'none' : undefined,
            }
      }
      className="fixed inset-0 z-50 w-full h-full min-h-full overflow-hidden select-none overscroll-contain touch-none"
      dir={dir}
    >
      <motion.div
        drag={!isDesktop ? 'y' : false}
        dragControls={sheetDragControls}
        dragListener={false}
        dragConstraints={{ top: 0 }}
        dragSnapToOrigin={!isDismissing}
        dragElastic={{ top: 0.03, bottom: 0.8 }}
        dragTransition={{ bounceStiffness: 420, bounceDamping: 34 }}
        onDragEnd={(_, info) => {
          if (!isDesktop && (info.offset.y > 95 || info.velocity.y > 300)) {
            setIsDismissing(true);
            // Already halfway to the bar under the finger — finish that, don't morph.
            handleClose({ immediate: true });
          }
        }}
        style={{
          ...(isDesktop
            ? { backgroundColor: '#09090C' }
            : { y: dragY, scale: dragScale, borderRadius: dragRadius, transformOrigin: 'center bottom' }),
        }}
        className="relative w-full h-full flex flex-col justify-between overflow-hidden will-change-transform"
      >
      {/* Solid base: the whole scene dissolves with it on the way out */}
      {!isDesktop && (
        <motion.div
          aria-hidden="true"
          className="absolute inset-0 -z-20 pointer-events-none bg-[#09090C]"
          style={{ opacity: sceneFade }}
        />
      )}

      {/* The surface begins as the mini bar itself, then dissolves into the stage */}
      {!isDesktop && (
        <motion.div
          aria-hidden="true"
          className="absolute inset-0 -z-10 pointer-events-none"
          style={{
            opacity: glassFade,
            backgroundImage: `linear-gradient(135deg, ${theme.miniPlayerBg} 0%, rgba(20, 20, 25, 0.96) 100%)`,
          }}
        />
      )}

      {/* 100% Opaque Obsidian Cinema Stage Backdrop + Album Tint (Zero bleed-through) */}
      <motion.div
        className="absolute inset-0 -z-10 pointer-events-none overflow-hidden select-none bg-[#09090C]"
        style={isDesktop ? undefined : { opacity: stageFade }}
      >
        <img
          src={artworkSrc}
          alt=""
          aria-hidden="true"
          className="hidden md:block absolute inset-0 w-full h-full object-cover opacity-[0.22] blur-[90px] saturate-125 scale-125 transform-gpu transition-opacity duration-500"
        />
        <div
          className="absolute inset-0 transition-colors duration-500"
          style={{
            backgroundImage: `radial-gradient(circle at 30% 25%, rgba(${theme.primaryRgb[0]}, ${theme.primaryRgb[1]}, ${theme.primaryRgb[2]}, 0.24) 0%, transparent 60%), radial-gradient(circle at 80% 75%, rgba(${theme.primaryRgb[0]}, ${theme.primaryRgb[1]}, ${theme.primaryRgb[2]}, 0.14) 0%, transparent 55%)`,
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/25 to-[#08080B]/95" />
      </motion.div>

      {/* ===================================================================== */}
      {/* DESKTOP / LAPTOP STUDIO STAGE (md and above)                          */}
      {/* ===================================================================== */}
      {isDesktop ? (
        <div className="w-full h-full flex flex-col min-h-0">
          {/* Desktop Top Cinema Header */}
          <header className="w-full max-w-6xl xl:max-w-7xl mx-auto px-6 lg:px-10 pt-5 pb-3 flex items-center justify-between gap-4 shrink-0">
            {/* Start: Minimize + Album Context */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                data-testid="minimize-player-btn"
                onClick={() => handleClose()}
                className="satin-metal-button h-9 px-3.5 rounded-full text-zinc-100 flex items-center gap-2 text-xs font-semibold cursor-pointer shrink-0"
                aria-label="Minimize player"
              >
                <ChevronDown className="w-4 h-4" strokeWidth={2.2} />
                <span>{isRTL ? 'تصغير' : 'Minimize'}</span>
              </button>

              <div className="hidden lg:flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.045] border border-white/[0.08] backdrop-blur-md min-w-0 max-w-sm">
                <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 shrink-0">
                  {userQueue.length > 0
                    ? isRTL ? 'من الانتظار' : 'From Queue'
                    : isRTL ? 'من المكتبة' : 'Playing from'}
                </span>
                <span className="text-white/25">•</span>
                <button
                  type="button"
                  onClick={() => {
                    if (currentTrack.album) {
                      handleClose();
                      openAlbum(currentTrack.album, currentTrack.artist);
                    }
                  }}
                  dir={isArabicText(currentTrack.album || currentTrack.title) ? 'rtl' : 'ltr'}
                  className={`text-xs font-semibold text-white/90 truncate ${
                    currentTrack.album ? 'hover:text-white hover:underline cursor-pointer' : ''
                  }`}
                >
                  {currentTrack.album || currentTrack.title}
                </button>
              </div>
            </div>

            {/* End: Machined Studio Tool Pill Cluster */}
            <div className="flex items-center gap-1 p-1 rounded-full bg-black/45 border border-white/[0.09] backdrop-blur-xl shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setEqualizerOpen(true);
                }}
                className="h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold text-zinc-300 hover:text-white hover:bg-white/[0.09] transition-colors cursor-pointer"
                title={isRTL ? 'المعادل والمؤثرات الصوتية' : 'EQ & Studio Effects'}
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>{isRTL ? 'المعادل' : 'EQ'}</span>
              </button>

              <motion.button
                type="button"
                data-testid="expanded-download-btn"
                whileTap={{ scale: 0.92 }}
                onClick={() => {
                  triggerHaptic('light');
                  downloadTrackForOffline(currentTrack);
                }}
                disabled={isDownloaded || isDownloading}
                className={`h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold transition-colors ${
                  isDownloaded
                    ? 'text-[#1DB954] bg-[#1DB954]/12 cursor-default'
                    : isDownloading
                    ? 'text-[#1DB954] bg-white/[0.06] cursor-wait'
                    : 'text-zinc-300 hover:text-white hover:bg-white/[0.09] cursor-pointer'
                }`}
                aria-label={isDownloaded ? 'محفوظة بدون إنترنت' : 'تنزيل بدون إنترنت'}
              >
                {isDownloading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1DB954]" />
                ) : isDownloaded ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#1DB954]" />
                ) : (
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                )}
                <span>
                  {isDownloading
                    ? (isRTL ? 'جاري الحفظ...' : 'Saving...')
                    : isDownloaded
                    ? (isRTL ? 'محفوظة' : 'Saved')
                    : (isRTL ? 'حفظ' : 'Offline')}
                </span>
              </motion.button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setSyncPartyOpen(true);
                }}
                className="h-8 px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold text-zinc-300 hover:text-white hover:bg-white/[0.09] transition-colors cursor-pointer"
                title={isRTL ? 'بث مباشر مع الأصدقاء (Aura Jam)' : 'Aura Jam Live'}
                aria-label="Aura Jam"
              >
                <Radio className="w-3.5 h-3.5 text-[#1DB954]" />
                <span>{isRTL ? 'جلسة حية' : 'Jam'}</span>
              </button>

              <button
                type="button"
                data-testid="more-options-btn"
                onClick={() => {
                  triggerHaptic('light');
                  setActionSheetOpen(true);
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.1] transition-colors cursor-pointer"
                aria-label="More options"
                title={isRTL ? 'المزيد من الخيارات' : 'More options'}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Desktop 2-Column Main Stage */}
          <div className="flex-1 w-full max-w-6xl xl:max-w-7xl mx-auto px-6 lg:px-10 pb-7 pt-2 min-h-0 grid grid-cols-12 gap-7 lg:gap-12 items-center">
            {/* Column 1: Artwork + Track Meta + Scrubber + Transport Deck */}
            <div className="col-span-5 flex flex-col items-center justify-center min-h-0">
              {/* Elevated Artwork Frame */}
              <motion.div
                data-testid="expanded-artwork-container"
                animate={{ scale: isPlaying ? 1 : 0.94 }}
                transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                className="relative w-[min(31vw,37vh,360px)] h-[min(31vw,37vh,360px)] xl:w-[min(29vw,42vh,410px)] xl:h-[min(29vw,42vh,410px)] rounded-[22px] overflow-hidden border border-white/[0.16] shadow-[0_32px_80px_rgba(0,0,0,0.8)] bg-black/50 select-none shrink-0"
              >
                <motion.img
                  key={currentTrack.id}
                  src={artworkSrc}
                  alt={currentTrack.title}
                  initial={{ opacity: 0.35, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.24, ease: 'easeOut' }}
                  className="w-full h-full object-cover select-none pointer-events-none"
                  draggable={false}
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
                <div className="absolute inset-0 vinyl-sheen pointer-events-none" />
              </motion.div>

              {/* Track Title, Artist & Save Action */}
              <div className="w-full max-w-[410px] mt-5 flex items-center justify-between gap-3">
                <div className="flex-1 min-w-0 text-start">
                  <h2
                    dir="auto"
                    className="text-xl lg:text-[23px] font-black text-white truncate tracking-tight leading-snug"
                  >
                    {currentTrack.title}
                  </h2>
                  <p
                    dir="auto"
                    onClick={() => {
                      if (currentTrack.artist) {
                        handleClose();
                        openArtist(currentTrack.artist);
                      }
                    }}
                    className="text-sm text-zinc-300 hover:text-white hover:underline truncate mt-0.5 font-medium leading-snug cursor-pointer transition-colors"
                  >
                    {currentTrack.artist}
                  </p>
                  {(currentTrack.bpm || currentTrack.camelotKey || currentTrack.key) && (
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.1] text-[10px] font-mono font-semibold text-zinc-300 tabular-nums">
                        <bdi dir="auto">
                          {[
                            currentTrack.bpm ? `${currentTrack.bpm} BPM` : null,
                            currentTrack.camelotKey || currentTrack.key || null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </bdi>
                      </span>
                    </div>
                  )}
                </div>

                <SmartSaveButton
                  track={currentTrack}
                  size="md"
                  className="hover:bg-white/[0.08] shrink-0"
                />
              </div>

              {/* Scrubber */}
              <div className="w-full max-w-[410px] mt-2">
                <TimelineSlider
                  duration={duration}
                  onSeek={seek}
                  showTimestamps={true}
                  accentColor={accentColor}
                />
              </div>

              {/* Hardware Transport Controls */}
              <div
                className="flex items-center justify-between w-full max-w-[410px] mt-1 px-1 select-none"
                dir="ltr"
              >
                {/* Shuffle */}
                <motion.button
                  type="button"
                  data-testid="expanded-shuffle-btn"
                  whileTap={{ scale: 0.85 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  onClick={() => {
                    triggerHaptic('light');
                    toggleShuffle();
                  }}
                  className={`relative w-10 h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors border ${
                    shuffle
                      ? 'bg-[#1DB954]/14 border-[#1DB954]/35 text-[#1DB954] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                      : 'bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.09] hover:border-white/[0.16]'
                  }`}
                  title={isRTL ? 'تشغيل عشوائي' : 'Shuffle'}
                  aria-label="Shuffle"
                >
                  <Shuffle className="w-4 h-4" />
                  {shuffle && <span className="absolute -bottom-1.5 w-1 h-1 rounded-full bg-[#1DB954]" />}
                </motion.button>

                {/* Previous Track */}
                <motion.button
                  type="button"
                  data-testid="expanded-prev-btn"
                  whileTap={{ scale: 0.86 }}
                  whileHover={{ scale: 1.05 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  onClick={() => {
                    triggerHaptic('light');
                    previousTrack();
                  }}
                  className="w-12 h-12 rounded-full satin-metal-button flex items-center justify-center text-white cursor-pointer"
                  title={isRTL ? 'السابق' : 'Previous'}
                  aria-label="Previous track"
                >
                  <SkipBack className="w-5 h-5 fill-white text-white" />
                </motion.button>

                {/* Master Play / Pause Porcelain Disc (0ms Instant Swap — Never Disappears!) */}
                <motion.button
                  type="button"
                  data-testid="expanded-play-pause-btn"
                  whileTap={{ scale: 0.91 }}
                  whileHover={{ scale: 1.04 }}
                  transition={{ type: 'spring', stiffness: 350, damping: 28 }}
                  onClick={() => {
                    triggerHaptic('medium');
                    togglePlayPause();
                  }}
                  className={`w-[64px] h-[64px] rounded-full hi-fi-play-button text-black flex items-center justify-center cursor-pointer select-none shrink-0 ${
                    playbackState === 'buffering' && !isPlaying ? 'ring-4 ring-white/25' : ''
                  }`}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {renderPlayPauseIcon('w-6 h-6', 'w-6 h-6')}
                </motion.button>

                {/* Next Track */}
                <motion.button
                  type="button"
                  data-testid="expanded-next-btn"
                  whileTap={{ scale: 0.86 }}
                  whileHover={{ scale: 1.05 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  onClick={() => {
                    triggerHaptic('light');
                    nextTrack({ forceImmediate: true });
                  }}
                  className="w-12 h-12 rounded-full satin-metal-button flex items-center justify-center text-white cursor-pointer"
                  title={isRTL ? 'التالي' : 'Next'}
                  aria-label="Next track"
                >
                  <SkipForward className="w-5 h-5 fill-white text-white" />
                </motion.button>

                {/* Repeat */}
                <motion.button
                  type="button"
                  data-testid="expanded-repeat-btn"
                  whileTap={{ scale: 0.85 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                  onClick={() => {
                    triggerHaptic('light');
                    cycleRepeat();
                  }}
                  className={`relative w-10 h-10 rounded-full flex items-center justify-center cursor-pointer transition-colors border ${
                    repeatMode !== 'off'
                      ? 'bg-[#1DB954]/14 border-[#1DB954]/35 text-[#1DB954] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                      : 'bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.09] hover:border-white/[0.16]'
                  }`}
                  title={isRTL ? 'تكرار' : 'Repeat'}
                  aria-label="Repeat"
                >
                  {repeatMode === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
                  {repeatMode !== 'off' && <span className="absolute -bottom-1.5 w-1 h-1 rounded-full bg-[#1DB954]" />}
                </motion.button>
              </div>
            </div>

            {/* Column 2: Interactive Studio Glass Context Panel (Lyrics & Up Next Queue) */}
            <div className="col-span-7 h-full max-h-[min(76vh,640px)] min-h-0 flex flex-col studio-glass-surface rounded-[28px] overflow-hidden">
              {/* Pane Header with Machined Segmented Switcher */}
              <div className="px-5 py-3.5 border-b border-white/[0.08] bg-black/25 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-1 p-1 rounded-full bg-black/45 border border-white/[0.09]">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => {
                      triggerHaptic('light');
                      setDesktopContextTab('lyrics');
                    }}
                    className={`relative px-4 py-1.5 rounded-full text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                      desktopContextTab === 'lyrics'
                        ? 'text-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {desktopContextTab === 'lyrics' && (
                      <motion.span
                        layoutId="expanded-desktop-tab"
                        transition={{ type: 'spring', stiffness: 340, damping: 28 }}
                        className="absolute inset-0 rounded-full bg-white/[0.13] border border-white/[0.16] shadow-sm"
                      />
                    )}
                    <Mic2 className={`relative z-10 w-3.5 h-3.5 ${desktopContextTab === 'lyrics' ? 'text-[#1DB954]' : ''}`} />
                    <span className="relative z-10">{isRTL ? 'كلمات الأغنية' : 'Lyrics'}</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    data-testid="expanded-queue-btn"
                    whileTap={{ scale: 0.94 }}
                    onClick={() => {
                      triggerHaptic('light');
                      setDesktopContextTab('queue');
                    }}
                    className={`relative px-4 py-1.5 rounded-full text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                      desktopContextTab === 'queue'
                        ? 'text-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {desktopContextTab === 'queue' && (
                      <motion.span
                        layoutId="expanded-desktop-tab"
                        transition={{ type: 'spring', stiffness: 340, damping: 28 }}
                        className="absolute inset-0 rounded-full bg-white/[0.13] border border-white/[0.16] shadow-sm"
                      />
                    )}
                    <ListMusic className={`relative z-10 w-3.5 h-3.5 ${desktopContextTab === 'queue' ? 'text-[#1DB954]' : ''}`} />
                    <span className="relative z-10">{isRTL ? 'قائمة الانتظار' : 'Up Next'}</span>
                    {userQueue.length > 0 && (
                      <span className="relative z-10 px-1.5 py-0.2 rounded-full bg-[#1DB954] text-black text-[10px] font-mono font-extrabold">
                        {userQueue.length}
                      </span>
                    )}
                  </motion.button>
                </div>

                {/* Lyrics Sync Controls (when Lyrics tab active) or Audio Quality Badge */}
                {desktopContextTab === 'lyrics' && ((currentTrack.syncedLyrics && currentTrack.syncedLyrics.length > 0) || currentTrack.lyrics) ? (
                  <LyricsSyncControls track={currentTrack} />
                ) : (
                  <div className="hidden lg:flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.045] border border-white/[0.08] text-[11px] font-medium text-zinc-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#1DB954]" />
                    <span>
                      {isDownloaded
                        ? (isRTL ? 'محفوظة للاستماع أوفلاين' : 'Saved Offline')
                        : (isRTL ? 'بث صوتي عالي الدقة' : 'Hi-Fi Audio Stream')}
                    </span>
                  </div>
                )}
              </div>

              {/* Pane Content */}
              <div className="flex-1 min-h-0 overflow-hidden p-2 lg:p-3">
                <AnimatePresence mode="wait" initial={false}>
                {desktopContextTab === 'lyrics' ? (
                  <motion.div
                    key="desktop-lyrics"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    className="w-full h-full"
                  >
                  <EmbeddedLyricsView
                    track={currentTrack}
                    onSeek={seek}
                    desktopMode
                    onSwitchToQueue={() => setDesktopContextTab('queue')}
                    onOpenEqualizer={() => setEqualizerOpen(true)}
                    onOpenAlbum={
                      currentTrack.album
                        ? () => {
                            handleClose();
                            openAlbum(currentTrack.album!, currentTrack.artist);
                          }
                        : undefined
                    }
                  />
                  </motion.div>
                ) : (
                  <motion.div
                    key="desktop-queue"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    className="w-full h-full"
                  >
                  <EmbeddedQueueView
                    currentTrack={currentTrack}
                    isPlaying={isPlaying}
                    userQueue={userQueue}
                    queue={queue}
                    playTrack={playTrack}
                    playFromUserQueue={playFromUserQueue}
                    reorderUserQueue={reorderUserQueue}
                    removeFromUserQueue={removeFromUserQueue}
                    clearUserQueue={clearUserQueue}
                  />
                  </motion.div>
                )}
                </AnimatePresence>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ===================================================================== */
        /* MOBILE NATIVE SHEET LAYOUT (< 768px)                                  */
        /* ===================================================================== */
        <div className="w-full h-[100dvh] max-h-[100dvh] flex flex-col justify-between px-4 pt-[calc(env(safe-area-inset-top,0px)+8px)] pb-[calc(env(safe-area-inset-bottom,0px)+10px)] overflow-hidden">
          {/* Top Drag Handle & Header (Drag here to swipe down & minimize like Spotify) */}
          <motion.div
            onPointerDown={(e) => sheetDragControls.start(e)}
            style={{ touchAction: 'none', opacity: chromeFade }}
            className="w-full flex flex-col items-center shrink-0 cursor-grab active:cursor-grabbing"
          >
            <div
              onClick={() => handleClose()}
              className="w-10 h-1 rounded-full bg-white/30 hover:bg-white/45 mx-auto mb-1.5 cursor-pointer transition-colors"
            />

            <div className="w-full flex items-center justify-between">
              <motion.button
                type="button"
                data-testid="minimize-player-btn"
                onPointerDown={(e) => e.stopPropagation()}
                whileTap={{ scale: 0.88 }}
                transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                onClick={() => handleClose()}
                className="ios-liquid-btn w-10 h-10 min-w-[40px] min-h-[40px] rounded-full text-white/95 flex items-center justify-center cursor-pointer"
                aria-label="Collapse player"
              >
                <ChevronDown className="w-5 h-5" strokeWidth={2} />
              </motion.button>

              <div className="text-center min-w-0 px-2 flex-1 flex flex-col items-center">
                <span className="text-[9.5px] tracking-wider text-zinc-400 uppercase font-semibold block font-mono">
                  {activeCenterView === 'lyrics'
                    ? isRTL ? 'الكلمات المتزامنة' : 'Synced Lyrics'
                    : activeCenterView === 'queue'
                    ? isRTL ? 'قائمة الانتظار' : 'Up Next'
                    : userQueue.length > 0
                    ? isRTL ? 'يتم التشغيل من قائمة الانتظار' : 'Playing from Queue'
                    : isRTL ? 'يتم التشغيل من المكتبة' : 'Playing from Library'}
                </span>
                <h5
                  dir="auto"
                  onClick={() => {
                    if (currentTrack.album) {
                      handleClose();
                      openAlbum(currentTrack.album, currentTrack.artist);
                    }
                  }}
                  className={`text-[12px] text-white/85 font-semibold truncate max-w-[210px] mx-auto text-center block ${
                    currentTrack.album ? 'hover:text-white hover:underline cursor-pointer' : ''
                  }`}
                >
                  {currentTrack.album || currentTrack.title}
                </h5>
              </div>

              <motion.button
                type="button"
                data-testid="more-options-btn"
                onPointerDown={(e) => e.stopPropagation()}
                whileTap={{ scale: 0.88 }}
                transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                onClick={() => {
                  triggerHaptic('light');
                  setActionSheetOpen(true);
                }}
                className="ios-liquid-btn w-10 h-10 min-w-[40px] min-h-[40px] rounded-full text-white/95 flex items-center justify-center cursor-pointer"
                aria-label="More options"
              >
                <MoreHorizontal className="w-4.5 h-4.5" strokeWidth={2} />
              </motion.button>
            </div>
          </motion.div>

          {/* Mobile Scrollable Body (Supports 1:1 Spotify downward swipe when scrolled to top) */}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            onPointerDown={handleMobileStagePointerDown}
            onPointerMove={handleMobileStagePointerMove}
            onPointerUp={handleMobileStagePointerEnd}
            onPointerCancel={handleMobileStagePointerEnd}
            style={{ touchAction: 'pan-y', overscrollBehavior: 'contain' }}
            // The cover starts down at the bar and flies up past this box, so the
            // clip is dropped for the one second of the morph.
            className={`flex-1 w-full min-h-0 overscroll-contain ${isMorphing ? '' : 'overflow-hidden'}`}
          >
            {/* Single-screen stage: artwork + controls always fit, never scroll */}
            <div className="h-full flex flex-col justify-between gap-2">
              {/* Mobile Center Stage */}
              <div
                className={`flex-1 min-h-[136px] flex items-center justify-center py-1 ${
                  isMorphing ? '' : 'overflow-hidden'
                }`}
              >
                <AnimatePresence mode="wait" initial={false}>
                {activeCenterView === 'artwork' ? (
                  <motion.div
                    key="center-artwork"
                    initial={isMorphMount ? false : { opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={{ type: 'spring', stiffness: 380, damping: 30, mass: 0.85 }}
                    className="w-full flex items-center justify-center"
                  >
                  {/* Morph host: the cover flies out of the mini thumbnail. */}
                  <motion.div
                    ref={artworkRef}
                    className="w-fit shrink-0"
                    style={{
                      x: artMorphX,
                      y: artMorphY,
                      scale: artMorphScale,
                      opacity: contentFade,
                      transformOrigin: '0 0',
                    }}
                  >
                  <motion.div
                    ref={artworkInnerRef}
                    data-testid="expanded-artwork-container"
                    drag="x"
                    dragDirectionLock
                    dragConstraints={{ left: 0, right: 0 }}
                    dragElastic={0.45}
                    onDragEnd={(_, info) => {
                      if (info.offset.x < -65 || info.velocity.x < -250) {
                        triggerHaptic('light');
                        nextTrack({ forceImmediate: true });
                      } else if (info.offset.x > 65 || info.velocity.x > 250) {
                        triggerHaptic('light');
                        previousTrack();
                      }
                    }}
                    animate={{ scale: isPlaying ? 1 : 0.88 }}
                    transition={{ type: 'spring', stiffness: 340, damping: 28, mass: 0.9 }}
                    style={{
                      x: artworkDragX,
                      rotate: artworkRotate,
                      opacity: artworkOpacity,
                      borderRadius: artMorphRadius,
                      boxShadow: isPlaying
                        ? '0 24px 56px rgba(0, 0, 0, 0.75), inset 0 1px 0 rgba(255, 255, 255, 0.22)'
                        : '0 10px 26px rgba(0, 0, 0, 0.45)',
                      touchAction: 'pan-y',
                    }}
                    className="relative w-[min(74vw,34dvh,310px)] h-[min(74vw,34dvh,310px)] max-h-full aspect-square rounded-[26px] overflow-hidden border border-white/[0.15] select-none shrink-0 cursor-grab active:cursor-grabbing"
                  >
                  <motion.img
                    key={currentTrack.id}
                    src={artworkSrc}
                    alt={currentTrack.title}
                    initial={isMorphMount ? false : { opacity: 0.55, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ type: 'spring', stiffness: 380, damping: 32, mass: 0.85 }}
                    className="w-full h-full object-cover select-none pointer-events-none"
                    draggable={false}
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
                  <div className="absolute inset-0 vinyl-sheen pointer-events-none z-10" />
                </motion.div>
                </motion.div>
                </motion.div>
              ) : activeCenterView === 'lyrics' ? (
                <motion.div
                  key="center-lyrics"
                  initial={{ opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -10, scale: 0.98 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 30, mass: 0.85 }}
                  className="w-full h-full flex flex-col items-center justify-between gap-1.5"
                >
                  <div className="w-full max-w-md flex items-center justify-end px-1 shrink-0">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.92 }}
                      onClick={() => {
                        triggerHaptic('light');
                        setActiveCenterView('artwork');
                      }}
                      className="px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-[11px] font-semibold text-zinc-200 cursor-pointer transition-colors"
                    >
                      {isRTL ? 'العودة للغلاف' : 'Back to Artwork'}
                    </motion.button>
                  </div>
                  <div className="flex-1 min-h-0 w-full">
                    <EmbeddedLyricsView track={currentTrack} onSeek={seek} />
                  </div>
                  <div className="w-full max-w-md px-1 shrink-0">
                    <LyricsSyncControls track={currentTrack} compact />
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="center-queue"
                  initial={{ opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -10, scale: 0.98 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 30, mass: 0.85 }}
                  className="w-full h-full flex flex-col items-center justify-center gap-1.5"
                >
                  <div className="w-full max-w-md flex items-center justify-end px-1 shrink-0">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.92 }}
                      onClick={() => {
                        triggerHaptic('light');
                        setActiveCenterView('artwork');
                      }}
                      className="px-3 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-[11px] font-semibold text-zinc-200 cursor-pointer transition-colors"
                    >
                      {isRTL ? 'العودة للغلاف' : 'Back to Artwork'}
                    </motion.button>
                  </div>
                  <div className="flex-1 min-h-0 w-full flex items-center justify-center">
                    <EmbeddedQueueView
                      currentTrack={currentTrack}
                      isPlaying={isPlaying}
                      userQueue={userQueue}
                      queue={queue}
                      playTrack={playTrack}
                      playFromUserQueue={playFromUserQueue}
                      reorderUserQueue={reorderUserQueue}
                      removeFromUserQueue={removeFromUserQueue}
                      clearUserQueue={clearUserQueue}
                    />
                  </div>
                </motion.div>
              )}
              </AnimatePresence>
            </div>

            {/* Mobile Lower Controls Cluster */}
            <div className="w-full max-w-md mx-auto shrink-0 space-y-2">
              <div className="w-full flex items-center justify-between gap-3">
                {/* Morph host: the title block flies out of the bar's title row. */}
                <motion.div
                  ref={textRef}
                  className="relative z-10 flex-1 min-w-0 text-start overflow-hidden"
                  style={{
                    x: textMorphX,
                    y: textMorphY,
                    scale: textMorphScale,
                    opacity: textFade,
                    transformOrigin: isRTL ? '100% 0' : '0 0',
                    willChange: 'transform',
                  }}
                >
                  <h2
                    dir="auto"
                    className="text-[17px] font-bold text-white truncate tracking-tight leading-snug block"
                  >
                    {currentTrack.title}
                  </h2>
                  <p
                    dir="auto"
                    onClick={() => {
                      if (currentTrack.artist) {
                        handleClose();
                        openArtist(currentTrack.artist);
                      }
                    }}
                    className="text-[13.5px] text-white/65 hover:text-white hover:underline truncate mt-0.5 font-medium leading-snug block cursor-pointer transition-colors"
                  >
                    {currentTrack.artist}
                  </p>
                </motion.div>

                <motion.div className="flex items-center gap-1.5 shrink-0" style={{ opacity: chromeFade }}>
                  {djAudioEngine.canShowAirPlayPicker() && (
                    <motion.button
                      type="button"
                      data-testid="mobile-airplay-btn"
                      whileTap={{ scale: 0.88 }}
                      onClick={() => {
                        triggerHaptic('light');
                        djAudioEngine.showAirPlayPicker();
                      }}
                      className="ios-liquid-btn w-9 h-9 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full text-zinc-200 cursor-pointer shrink-0"
                      aria-label="AirPlay"
                      title="AirPlay"
                    >
                      <Airplay className="w-4 h-4" />
                    </motion.button>
                  )}

                  <motion.button
                    type="button"
                    data-testid="mobile-aura-jam-btn"
                    whileTap={{ scale: 0.88 }}
                    onClick={() => {
                      triggerHaptic('light');
                      setSyncPartyOpen(true);
                    }}
                    className="ios-liquid-btn w-9 h-9 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full text-[#1DB954] cursor-pointer shrink-0"
                    aria-label="Aura Jam"
                    title={isRTL ? 'بث مباشر مع الأصدقاء' : 'Aura Jam'}
                  >
                    <Radio className="w-4 h-4" />
                  </motion.button>

                  <motion.button
                    type="button"
                    data-testid="expanded-download-btn"
                    whileTap={{ scale: 0.88 }}
                    onClick={() => {
                      triggerHaptic('light');
                      downloadTrackForOffline(currentTrack);
                    }}
                    disabled={isDownloaded || isDownloading}
                    className={`ios-liquid-btn w-9 h-9 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full shrink-0 ${
                      isDownloaded
                        ? 'text-[#1DB954] cursor-default'
                        : isDownloading
                        ? 'text-[#1DB954] cursor-wait'
                        : 'text-zinc-200 cursor-pointer'
                    }`}
                    aria-label={isDownloaded ? 'محفوظة بدون إنترنت' : 'تنزيل بدون إنترنت'}
                  >
                    {isDownloading ? (
                      <Loader2 className="w-4.5 h-4.5 animate-spin text-[#1DB954]" />
                    ) : isDownloaded ? (
                      <CheckCircle2 className="w-4.5 h-4.5 text-[#1DB954]" />
                    ) : (
                      <ArrowDownToLine className="w-4.5 h-4.5" />
                    )}
                  </motion.button>

                  <SmartSaveButton track={currentTrack} size="md" className="hover:bg-white/[0.08]" />
                </motion.div>
              </div>

              <motion.div style={{ opacity: chromeFade }}>
                <TimelineSlider
                  duration={duration}
                  onSeek={seek}
                  showTimestamps={true}
                  accentColor={accentColor}
                />
              </motion.div>

              {/* Mobile 5 Core Playback Controls (iOS 26 Liquid Glass Tactile Cluster) */}
              <motion.div style={{ opacity: contentFade }}>
              <TransportMorphRow
                originIndex={2}
                origin={morphOriginRef.current?.play ?? null}
                collapsed={isClosing}
                rowClassName="flex items-center justify-between w-full px-0.5 pt-1 select-none shrink-0"
                rowProps={{
                  onPointerDown: (e) => e.stopPropagation(),
                  dir: 'ltr',
                  style: { touchAction: 'manipulation' },
                }}
              >
                <SpringControl
                  controlId="shuffle"
                  testId="expanded-shuffle-btn"
                  ariaLabel="Shuffle"
                  pressScale={1.09}
                  offset={controlOffset('shuffle')}
                  onPressChange={setPressedControl}
                  onActivate={() => {
                    triggerHaptic('light');
                    toggleShuffle();
                  }}
                  className={`ios-liquid-btn relative w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center cursor-pointer ${
                    shuffle
                      ? '!border-[#1DB954]/45 text-[#1DB954]'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Shuffle className="w-4.5 h-4.5" />
                  {shuffle && <span className="absolute bottom-1.5 w-1 h-1 rounded-full bg-[#1DB954]" />}
                </SpringControl>

                <SpringControl
                  controlId="prev"
                  testId="expanded-prev-btn"
                  ariaLabel="Previous track"
                  pressScale={1.09}
                  pressOffset={-6}
                  offset={0}
                  onPressChange={setPressedControl}
                  onActivate={() => {
                    triggerHaptic('light');
                    previousTrack();
                  }}
                  className="ios-liquid-btn w-12 h-12 min-w-[48px] min-h-[48px] rounded-full flex items-center justify-center text-white cursor-pointer"
                >
                  <SkipBack className="w-5 h-5 fill-white text-white" />
                </SpringControl>

                {/* Mobile Master Play / Pause Liquid Porcelain Disc */}
                <SpringControl
                  controlId="play"
                  testId="expanded-play-pause-btn"
                  ariaLabel={isPlaying ? 'Pause' : 'Play'}
                  pressScale={1.05}
                  offset={0}
                  onPressChange={setPressedControl}
                  onActivate={() => {
                    triggerHaptic('medium');
                    togglePlayPause();
                  }}
                  className={`w-[68px] h-[68px] min-w-[68px] min-h-[68px] rounded-full hi-fi-play-button text-black flex items-center justify-center cursor-pointer select-none shrink-0 shadow-[0_14px_34px_rgba(0,0,0,0.62),inset_0_1.5px_1px_rgba(255,255,255,0.9)] ${
                    playbackState === 'buffering' && !isPlaying ? 'ring-4 ring-white/25' : ''
                  }`}
                >
                  {renderPlayPauseIcon('w-6.5 h-6.5', 'w-6.5 h-6.5')}
                </SpringControl>

                <SpringControl
                  controlId="next"
                  testId="expanded-next-btn"
                  ariaLabel="Next track"
                  pressScale={1.09}
                  pressOffset={6}
                  offset={0}
                  onPressChange={setPressedControl}
                  onActivate={() => {
                    triggerHaptic('light');
                    nextTrack({ forceImmediate: true });
                  }}
                  className="ios-liquid-btn w-12 h-12 min-w-[48px] min-h-[48px] rounded-full flex items-center justify-center text-white cursor-pointer"
                >
                  <SkipForward className="w-5 h-5 fill-white text-white" />
                </SpringControl>

                <SpringControl
                  controlId="repeat"
                  testId="expanded-repeat-btn"
                  ariaLabel="Repeat"
                  pressScale={1.09}
                  offset={controlOffset('repeat')}
                  onPressChange={setPressedControl}
                  onActivate={() => {
                    triggerHaptic('light');
                    cycleRepeat();
                  }}
                  className={`ios-liquid-btn relative w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center cursor-pointer ${
                    repeatMode !== 'off'
                      ? '!border-[#1DB954]/45 text-[#1DB954]'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  {repeatMode === 'one' ? <Repeat1 className="w-4.5 h-4.5" /> : <Repeat className="w-4.5 h-4.5" />}
                  {repeatMode !== 'off' && <span className="absolute bottom-1.5 w-1 h-1 rounded-full bg-[#1DB954]" />}
                </SpringControl>
              </TransportMorphRow>
              </motion.div>

              {/* Lyrics shortcut — centered directly beneath the play button */}
              <motion.div className="w-full flex items-center justify-center" dir="ltr" style={{ opacity: chromeFade }}>
                <motion.button
                  type="button"
                  data-testid="expanded-lyrics-btn"
                  whileTap={{ scale: 0.94 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                  onClick={() => {
                    triggerHaptic('light');
                    setActiveCenterView('lyrics');
                  }}
                  className={`ios-liquid-btn flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-semibold cursor-pointer ${
                    activeCenterView === 'lyrics' ? 'text-[#1DB954]' : 'text-zinc-300 hover:text-white'
                  }`}
                  aria-label={isRTL ? 'كلمات الأغنية' : 'Lyrics'}
                >
                  <Mic2 className="w-3.5 h-3.5" />
                  <span>{isRTL ? 'الكلمات' : 'Lyrics'}</span>
                </motion.button>
              </motion.div>
            </div>
            </div>
          </div>
        </div>
      )}

      {/* Track Action Sheet */}
      <TrackActionSheet
        track={currentTrack}
        isOpen={isActionSheetOpen}
        onClose={() => setActionSheetOpen(false)}
      />
      </motion.div>
    </motion.div>
  );
};
