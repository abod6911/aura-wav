import React, { useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Heart } from 'lucide-react';
import { Track } from '../../types';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import { triggerHaptic } from '../../utils/haptics';
import { PLAY_ICON_SPRING } from '../../utils/motion';

interface SmartSaveButtonProps {
  track: Track | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  showToastOnChange?: boolean;
}

/**
 * Clean, Apple/Spotify-grade Favorite Heart toggle shown on the currently playing song.
 * Truthfully reflects ONLY whether the track is in Liked Songs (favorites):
 * filled heart = in Favorites, outline heart = not in Favorites.
 */
export const SmartSaveButton: React.FC<SmartSaveButtonProps> = ({
  track,
  size = 'md',
  className = '',
  showToastOnChange = true,
}) => {
  const { isRTL } = useTranslation();
  const favorites = usePlayerStore((state) => state.favorites);
  const toggleFavorite = usePlayerStore((state) => state.toggleFavorite);
  const addToast = usePlayerStore((state) => state.addToast);

  const isFav = useMemo(() => {
    if (!track) return false;
    return favorites.includes(track.id);
  }, [track, favorites]);

  if (!track) return null;

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    triggerHaptic('light');
    const willBeFav = !isFav;
    toggleFavorite(track.id);
    if (showToastOnChange) {
      addToast(
        willBeFav
          ? (isRTL ? 'تمت الإضافة إلى المفضلة' : 'Added to Liked Songs')
          : (isRTL ? 'تمت الإزالة من المفضلة' : 'Removed from Liked Songs'),
        undefined,
        willBeFav ? 'success' : 'info'
      );
    }
  };

  const iconSizes = {
    sm: 'w-[18px] h-[18px]',
    md: 'w-[21px] h-[21px]',
    lg: 'w-[24px] h-[24px]',
  };

  const buttonSizes = {
    sm: 'w-8 h-8 min-w-[32px] min-h-[32px]',
    md: 'w-9 h-9 min-w-[36px] min-h-[36px]',
    lg: 'w-10 h-10 min-w-[40px] min-h-[40px]',
  };

  return (
    <motion.button
      type="button"
      data-testid="smart-save-btn"
      whileTap={{ scale: 0.82 }}
      transition={PLAY_ICON_SPRING}
      onClick={handleClick}
      className={`flex items-center justify-center rounded-full cursor-pointer transition-colors touch-manipulation ${
        buttonSizes[size]
      } ${className}`}
      title={
        isFav
          ? (isRTL ? 'إزالة من المفضلة' : 'Remove from Liked Songs')
          : (isRTL ? 'إضافة إلى المفضلة' : 'Add to Liked Songs')
      }
      aria-label={isFav ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
      aria-pressed={isFav}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={isFav ? 'fav-on' : 'fav-off'}
          initial={{ scale: isFav ? 0.65 : 0.85, opacity: 0.4 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.75, opacity: 0 }}
          transition={PLAY_ICON_SPRING}
          className="flex items-center justify-center"
        >
          <Heart
            className={`${iconSizes[size]} transition-colors ${
              isFav
                ? 'text-[#1DB954] fill-[#1DB954]'
                : 'text-white/60 hover:text-white stroke-[1.9]'
            }`}
          />
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
};
