import React, { useRef, useEffect } from 'react';
import { motion, useMotionValue, useTransform, animate } from 'framer-motion';
import { Track } from '../../types';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import { triggerHaptic } from '../../utils/haptics';
import { Play, ListPlus, MoreHorizontal, Heart, CheckCircle2, Loader2 } from 'lucide-react';
import { formatTime, isArabicText } from '../../utils/formatters';

interface MobileTrackRowProps {
  track: Track;
  index?: number;
  contextList?: Track[];
  trackList?: Track[];
  onPlayTrack?: (track: Track) => void;
  onOpenActionSheet?: (track: Track) => void;
  showIndex?: boolean;
}

const SWIPE_THRESHOLD = 54;
const SNAP_SPRING = { type: 'spring' as const, stiffness: 460, damping: 34, mass: 0.72 };

const MobileTrackRowInner: React.FC<MobileTrackRowProps> = ({
  track,
  index,
  contextList,
  trackList,
  onPlayTrack,
  onOpenActionSheet,
  showIndex = false,
}) => {
  const { isRTL } = useTranslation();
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const addToQueue = usePlayerStore((state) => state.addToQueue);
  const addToast = usePlayerStore((state) => state.addToast);
  const isOnline = usePlayerStore((state) => state.isOnline);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const downloadingTrackIds = usePlayerStore((state) => state.downloadingTrackIds);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const favorites = usePlayerStore((state) => state.favorites);
  const toggleFavorite = usePlayerStore((state) => state.toggleFavorite);

  const isCur = currentTrack?.id === track.id;
  const isFav = favorites.includes(track.id);
  const isDownloaded = downloadedTrackIds.includes(track.id);
  const isDownloading = downloadingTrackIds.includes(track.id);
  const isAvailableOffline = isDownloaded || !!track.file || !!track.blob;
  const isDimmed = !isOnline && !isAvailableOffline;
  const playList = trackList || contextList;

  const x = useMotionValue(0);
  const didDragRef = useRef(false);
  const crossedThresholdRef = useRef<'none' | 'queue' | 'fav'>('none');

  // Physical direction (unified & reversed for Arabic per user request):
  // Swipe RIGHT (x > 0, exposes physical LEFT edge)  -> Add to Queue (التشغيل التالي)
  // Swipe LEFT  (x < 0, exposes physical RIGHT edge) -> Favorite / Remove (المفضلة / إزالة)
  // Strictly 0 opacity at rest (x === 0) so action layers NEVER bleed through.
  const queueOpacity = useTransform(x, [0, 10, 44, 84], [0, 0, 0.94, 1]);
  const queueScale = useTransform(x, [0, 18, SWIPE_THRESHOLD, 92], [0.68, 0.84, 1.12, 1.04]);
  const favOpacity = useTransform(x, [-84, -44, -10, 0], [1, 0.94, 0, 0]);
  const favScale = useTransform(x, [-92, -SWIPE_THRESHOLD, -18, 0], [1.04, 1.12, 0.84, 0.68]);

  // Spotify-authentic haptic click the exact moment the user crosses the swipe threshold
  useEffect(() => {
    return x.on('change', (latest) => {
      const queueTriggered = latest >= SWIPE_THRESHOLD;
      const favTriggered = latest <= -SWIPE_THRESHOLD;

      if (queueTriggered && crossedThresholdRef.current !== 'queue') {
        crossedThresholdRef.current = 'queue';
        triggerHaptic('medium');
      } else if (favTriggered && crossedThresholdRef.current !== 'fav') {
        crossedThresholdRef.current = 'fav';
        triggerHaptic('medium');
      } else if (!queueTriggered && !favTriggered && crossedThresholdRef.current !== 'none') {
        crossedThresholdRef.current = 'none';
      }
    });
  }, [x]);

  const handleRowClick = () => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    triggerHaptic('light');
    if (isDimmed) {
      addToast(
        isRTL ? 'هذه الأغنية غير محمّلة للاستماع بدون إنترنت' : 'Not downloaded for offline playback',
        undefined,
        'warning'
      );
      return;
    }
    if (isCur) {
      togglePlayPause();
    } else if (onPlayTrack) {
      onPlayTrack(track);
    } else {
      playTrack(track, playList);
    }
  };

  const handleDragStart = () => {
    didDragRef.current = true;
    crossedThresholdRef.current = 'none';
  };

  const handleDragEnd = (_: unknown, info: { offset: { x: number; y: number } }) => {
    const dx = info.offset.x;
    const dy = info.offset.y;

    // Always spring smoothly back to origin so rows can NEVER get stuck mid-swipe
    animate(x, 0, SNAP_SPRING);
    crossedThresholdRef.current = 'none';

    // Suppress accidental click right after a horizontal drag
    window.setTimeout(() => {
      didDragRef.current = false;
    }, 120);

    // Scroll Lock Guard: only trigger on intentional horizontal swipe past threshold
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) <= Math.abs(dy) * 1.4) {
      return;
    }

    if (dx >= SWIPE_THRESHOLD) {
      // Swipe Right -> Add to Queue (addToQueue handles haptic + single clean toast)
      addToQueue(track);
    } else if (dx <= -SWIPE_THRESHOLD) {
      // Swipe Left -> Toggle Favorite
      triggerHaptic('success');
      const willBeFav = !favorites.includes(track.id);
      toggleFavorite(track.id);
      addToast(
        willBeFav
          ? (isRTL ? 'تمت الإضافة إلى المفضلة' : 'Added to Liked Songs')
          : (isRTL ? 'تمت الإزالة من المفضلة' : 'Removed from Liked Songs'),
        undefined,
        willBeFav ? 'success' : 'info'
      );
    }
  };

  return (
    <div className="relative w-full overflow-hidden select-none touch-pan-y bg-[#09090B]">
      {/* 1. Swipe RIGHT (x > 0) exposes physical LEFT edge -> Add to Queue */}
      <motion.div
        aria-hidden="true"
        dir="ltr"
        style={{ opacity: queueOpacity }}
        className="pointer-events-none absolute inset-0 bg-[#1DB954] flex items-center justify-start pl-4 z-0"
      >
        <motion.div
          style={{ scale: queueScale }}
          className={`flex items-center gap-2 text-black font-bold ${isRTL ? 'flex-row-reverse' : 'flex-row'}`}
        >
          <ListPlus className="w-5 h-5 text-black stroke-[2.4] shrink-0" />
          <span className="text-black text-[12.5px] font-extrabold tracking-tight whitespace-nowrap">
            {isRTL ? 'التشغيل التالي' : 'Add to Queue'}
          </span>
        </motion.div>
      </motion.div>

      {/* 2. Swipe LEFT (x < 0) exposes physical RIGHT edge -> Favorite / Remove */}
      <motion.div
        aria-hidden="true"
        dir="ltr"
        style={{ opacity: favOpacity }}
        className="pointer-events-none absolute inset-0 bg-[#450AF5] flex items-center justify-end pr-4 z-0"
      >
        <motion.div
          style={{ scale: favScale }}
          className={`flex items-center gap-2 text-white font-bold ${isRTL ? 'flex-row-reverse' : 'flex-row'}`}
        >
          <span className="text-white text-[12.5px] font-extrabold tracking-tight whitespace-nowrap">
            {isFav ? (isRTL ? 'إزالة من المفضلة' : 'Remove') : (isRTL ? 'إضافة للمفضلة' : 'Like')}
          </span>
          <Heart className={`w-5 h-5 text-white shrink-0 ${isFav ? 'fill-transparent' : 'fill-white'}`} />
        </motion.div>
      </motion.div>

      {/* Opaque Foreground Track Row (Zero bleed-through from swipe layers) */}
      <motion.div
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragSnapToOrigin
        dragConstraints={{ left: -136, right: 136 }}
        dragElastic={0.2}
        dragTransition={{ bounceStiffness: 460, bounceDamping: 34 }}
        whileTap={{ scale: 0.99 }}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onClick={handleRowClick}
        className={`relative z-10 w-full h-[58px] min-h-[58px] px-3 flex items-center justify-between gap-2.5 select-none cursor-pointer transition-colors duration-150 will-change-transform ${
          isCur ? 'bg-[#17171B]' : 'bg-[#09090B] active:bg-[#16161A]'
        } ${isDimmed ? 'opacity-40' : 'opacity-100'}`}
      >
        {/* Start: Index + Artwork + Title/Artist */}
        <div className="flex items-center gap-3 min-w-0 flex-1 pe-1">
          {showIndex && index !== undefined && (
            <span
              className={`text-[11px] font-mono font-semibold w-5 text-center shrink-0 tabular-nums ${
                isCur ? 'text-[#1DB954]' : 'text-zinc-500'
              }`}
            >
              {index + 1}
            </span>
          )}

          {/* 44x44 Crisp Cover */}
          <div className="relative w-11 h-11 min-w-[44px] min-h-[44px] rounded-[6px] overflow-hidden bg-[#18181B] shrink-0 aspect-square">
            <img
              src={track.artworkUrl || track.coverUrl || './logo.svg'}
              alt={track.title}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover shrink-0 aspect-square"
            />
            {isCur && (
              <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                {isPlaying ? (
                  <div className="flex items-center gap-[2px]">
                    <span className="w-[2px] bg-[#1DB954] rounded-full aura-soundbar-1 h-3" />
                    <span className="w-[2px] bg-[#1DB954] rounded-full aura-soundbar-2 h-2" />
                    <span className="w-[2px] bg-[#1DB954] rounded-full aura-soundbar-3 h-3.5" />
                  </div>
                ) : (
                  <Play className="w-3.5 h-3.5 text-white fill-white" />
                )}
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <h4
              dir={isArabicText(track.title) ? 'rtl' : 'ltr'}
              className={`text-[14px] font-semibold truncate block leading-snug ${
                isRTL ? 'text-right' : 'text-left'
              } ${isCur ? 'text-[#1DB954]' : 'text-white'}`}
            >
              {track.title}
            </h4>
            <div className="flex items-center gap-1.5 mt-0.5 leading-tight">
              {isDownloading ? (
                <Loader2 className="w-3 h-3 animate-spin text-[#1DB954] shrink-0" />
              ) : isAvailableOffline ? (
                <CheckCircle2 className="w-3 h-3 text-[#1DB954] shrink-0" />
              ) : null}
              <p
                dir={isArabicText(track.artist) ? 'rtl' : 'ltr'}
                onClick={(e) => {
                  e.stopPropagation();
                  if (track.artist) openArtist(track.artist);
                }}
                className={`text-[12px] text-[#A7A7A7] hover:text-white truncate block font-normal cursor-pointer transition-colors ${
                  isRTL ? 'text-right' : 'text-left'
                }`}
              >
                {track.artist}
              </p>
            </div>
          </div>
        </div>

        {/* End: Duration + Options (Clean row — favorite mark appears ONLY on the currently playing song) */}
        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          {track.duration > 0 && (
            <span className="text-[11px] font-mono text-zinc-500 tabular-nums select-none pe-0.5">
              {formatTime(track.duration)}
            </span>
          )}

          {onOpenActionSheet && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triggerHaptic('light');
                onOpenActionSheet(track);
              }}
              className="w-9 h-9 min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-zinc-400 hover:text-white active:scale-90 transition-transform cursor-pointer touch-manipulation"
              title={isRTL ? 'المزيد من الخيارات' : 'More options'}
              aria-label={isRTL ? 'المزيد من الخيارات' : 'More options'}
            >
              <MoreHorizontal className="w-4.5 h-4.5" />
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
};

export const MobileTrackRow = React.memo(MobileTrackRowInner);
