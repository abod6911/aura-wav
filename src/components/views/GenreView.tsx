import React, { useMemo, useState, useRef, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  Play,
  Pause,
  Shuffle,
  ChevronRight,
  ChevronLeft,
  Layers,
  Heart,
  MoreHorizontal,
  ArrowLeft,
  ArrowRight,
  Clock,
  Search,
  X,
} from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { fisherYatesShuffle } from '../../utils/shuffle';
import { useTranslation } from '../../i18n/useTranslation';
import { getGenreDetails, mergeLibraryAndCatalogTracks } from '../../utils/catalogSelectors';
import { findGenreMeta } from '../../utils/genreMeta';
import { formatTime } from '../../utils/formatters';
import { triggerHaptic } from '../../utils/haptics';
import { MobileTrackRow } from '../common/MobileTrackRow';
import { PlayingEqualizer } from '../common/PlayingEqualizer';
import { TrackActionSheet } from '../library/TrackActionSheet';
import { Track } from '../../types';
import { LUXURY_SPRING, VIEW_HERO_VARIANTS } from '../../utils/motion';

function formatHumanTotalDuration(totalSeconds: number, isRTL: boolean): string {
  const totalMins = Math.max(1, Math.round((totalSeconds || 0) / 60));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours > 0) {
    return isRTL
      ? mins > 0
        ? `${hours} ساعة و ${mins} دقيقة`
        : `${hours} ساعة`
      : mins > 0
      ? `${hours} hr ${mins} min`
      : `${hours} hr`;
  }
  return isRTL ? `${totalMins} دقيقة` : `${totalMins} min`;
}

export const GenreView: React.FC = () => {
  const { isRTL, dir } = useTranslation();
  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(
    () => mergeLibraryAndCatalogTracks(rawTracks, catalogTracks),
    [rawTracks, catalogTracks]
  );
  const selectedGenreName = usePlayerStore((state) => state.selectedGenreName);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const toggleFavorite = usePlayerStore((state) => state.toggleFavorite);
  const favorites = usePlayerStore((state) => state.favorites);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);
  const goBack = usePlayerStore((state) => state.goBack);
  const canGoBack = usePlayerStore((state) => state.canGoBack());

  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [filterQuery, setFilterQuery] = useState('');

  // Progressive rendering for 60-120fps performance
  const [displayCount, setDisplayCount] = useState(40);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const details = useMemo(() => {
    if (!selectedGenreName) return null;
    return getGenreDetails(tracks, selectedGenreName);
  }, [tracks, selectedGenreName]);

  const genreMeta = useMemo(() => {
    return findGenreMeta(selectedGenreName || '');
  }, [selectedGenreName]);

  const displayTitle = genreMeta
    ? isRTL
      ? genreMeta.arName
      : genreMeta.enName
    : details?.name || selectedGenreName || '';

  const displaySubtitle = genreMeta
    ? isRTL
      ? genreMeta.arSubtitle
      : genreMeta.enSubtitle
    : '';

  // Reset pagination & filter on genre change
  useEffect(() => {
    setDisplayCount(40);
    setFilterQuery('');
  }, [selectedGenreName]);

  const filteredTracks = useMemo(() => {
    if (!details) return [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return details.tracks;
    return details.tracks.filter(
      (t) =>
        (t.title || '').toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
    );
  }, [details, filterQuery]);

  // Progressive loading with IntersectionObserver
  useEffect(() => {
    if (!loadMoreRef.current || filteredTracks.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setDisplayCount((prev) => Math.min(prev + 40, filteredTracks.length));
        }
      },
      { rootMargin: '400px' }
    );

    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [filteredTracks.length]);

  const isCurrentGenrePlaying = useMemo(() => {
    if (!currentTrack || !details) return false;
    return details.tracks.some((t) => t.id === currentTrack.id) && isPlaying;
  }, [currentTrack, details, isPlaying]);

  if (!details || details.tracks.length === 0) {
    return (
      <div className="w-full min-h-[60vh] flex flex-col items-center justify-center p-6 text-center" dir={dir}>
        <Layers className="w-16 h-16 text-zinc-600 mb-4 stroke-1" />
        <h2 className="text-xl font-bold text-white mb-2">
          {selectedGenreName
            ? isRTL
              ? `لم يتم العثور على أغاني في تصنيف "${displayTitle}"`
              : `No songs found in "${displayTitle}"`
            : isRTL
            ? 'لم يتم اختيار تصنيف'
            : 'No genre selected'}
        </h2>
        <p className="text-sm text-zinc-400 mb-6">
          {isRTL
            ? 'تأكد من وجود مسارات موسيقية تتبع هذا التصنيف في مكتبتك.'
            : 'Make sure tracks in this genre exist in your library.'}
        </p>
        {canGoBack && (
          <button
            type="button"
            onClick={goBack}
            className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-white text-black hover:bg-zinc-200 text-sm font-bold transition-colors cursor-pointer"
          >
            {isRTL ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
            <span>{isRTL ? 'العودة للخلف' : 'Go back'}</span>
          </button>
        )}
      </div>
    );
  }

  const visibleTracks = filteredTracks.slice(0, displayCount);

  const handlePlayGenre = () => {
    triggerHaptic('medium');
    if (isCurrentGenrePlaying) {
      togglePlayPause();
    } else if (filteredTracks.length > 0) {
      playTrack(filteredTracks[0], filteredTracks);
    }
  };

  const handleShuffleGenre = () => {
    triggerHaptic('light');
    if (filteredTracks.length === 0) return;
    const shuffled = fisherYatesShuffle(filteredTracks);
    playTrack(shuffled[0], shuffled);
  };

  const heroFrom = genreMeta?.heroFrom || '#2E2E38';
  const heroMid = genreMeta?.heroMid || '#17171C';

  return (
    <div className="w-full flex-1 flex flex-col min-h-0 pb-24 select-none" dir={dir}>
      {/* ── Spotify Seamless Category Hero Banner ── */}
      <div
        className="relative w-full rounded-2xl overflow-hidden"
        style={{
          background: `linear-gradient(180deg, ${heroFrom} 0%, ${heroMid} 56%, #09090B 100%)`,
        }}
      >
        {/* Subtle luminous top-start ambient glow */}
        <div
          className="absolute -top-24 start-0 w-[420px] h-[260px] rounded-full opacity-35 blur-3xl pointer-events-none"
          style={{ backgroundColor: genreMeta?.color || '#1DB954' }}
        />

        <div className="relative z-10 px-5 sm:px-7 md:px-8 pt-6 sm:pt-10 pb-6">
          {/* Tablet-only Back Button (Header.tsx already renders mobile back button below sm) */}
          <div className="hidden sm:flex md:hidden items-center justify-between mb-5">
            <button
              type="button"
              onClick={goBack}
              disabled={!canGoBack}
              className="p-2 -ms-2 rounded-full text-white/90 hover:text-white bg-black/30 hover:bg-black/50 transition-colors disabled:opacity-30 cursor-pointer"
              aria-label={isRTL ? 'العودة' : 'Back'}
            >
              {isRTL ? <ChevronRight className="w-6 h-6" /> : <ChevronLeft className="w-6 h-6" />}
            </button>
            <span className="text-xs font-semibold text-white/80 truncate max-w-[200px]">
              {displayTitle}
            </span>
            <div className="w-8" />
          </div>

          <motion.div
            variants={VIEW_HERO_VARIANTS}
            initial="initial"
            animate="animate"
            className="text-start space-y-2.5"
          >
            <span className="inline-block text-xs font-bold tracking-wide text-white/85">
              {isRTL ? 'تصنيف موسيقي' : 'Genre'}
            </span>

            <h1 className="text-4xl sm:text-6xl md:text-7xl font-black text-white tracking-tight leading-[1.12] text-start break-words">
              <bdi dir="auto">{displayTitle}</bdi>
            </h1>

            {displaySubtitle && (
              <p className="text-sm sm:text-base text-white/80 font-medium max-w-2xl leading-relaxed">
                {displaySubtitle}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-white/75 font-semibold pt-1">
              <span>
                {details.tracks.length} {isRTL ? 'أغنية' : 'songs'}
              </span>
              <span className="text-white/40">•</span>
              <span>
                {details.artists.length} {isRTL ? 'فنان' : 'artists'}
              </span>
              <span className="text-white/40">•</span>
              <span>{formatHumanTotalDuration(details.totalDuration, isRTL)}</span>
            </div>
          </motion.div>
        </div>

        {/* Action Row blended smoothly inside the lower hero fade */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 px-5 sm:px-7 md:px-8 pt-2 pb-7">
          <div className="flex items-center gap-4">
            <motion.button
              type="button"
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.94 }}
              transition={LUXURY_SPRING}
              onClick={handlePlayGenre}
              className="w-14 h-14 rounded-full bg-[#1DB954] hover:bg-[#1ED760] transition-colors flex items-center justify-center text-black shadow-[0_8px_24px_rgba(0,0,0,0.45)] cursor-pointer"
              title={isCurrentGenrePlaying ? (isRTL ? 'إيقاف مؤقت' : 'Pause') : isRTL ? 'تشغيل' : 'Play'}
              aria-label={isCurrentGenrePlaying ? (isRTL ? 'إيقاف مؤقت' : 'Pause') : isRTL ? 'تشغيل' : 'Play'}
            >
              {isCurrentGenrePlaying ? (
                <Pause className="w-6 h-6 fill-black text-black" />
              ) : (
                <Play className="w-6 h-6 fill-black text-black translate-x-0.5" />
              )}
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.92 }}
              transition={LUXURY_SPRING}
              onClick={handleShuffleGenre}
              className="flex items-center gap-2 px-4 h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-bold transition-colors cursor-pointer"
              title={isRTL ? 'تشغيل عشوائي' : 'Shuffle'}
              aria-label={isRTL ? 'تشغيل عشوائي' : 'Shuffle'}
            >
              <Shuffle className="w-4 h-4" />
              <span>{isRTL ? 'عشوائي' : 'Shuffle'}</span>
            </motion.button>
          </div>

          {/* Inline Filter inside Genre */}
          <div className="w-full sm:w-64">
            <div className="flex items-center h-9 rounded-full bg-black/35 hover:bg-black/45 focus-within:bg-black/55 ring-1 ring-white/10 focus-within:ring-white/30 px-3 gap-2 transition-all">
              <Search className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={isRTL ? 'ابحث داخل هذا التصنيف...' : 'Filter in genre...'}
                className="w-full bg-transparent text-xs text-white placeholder-zinc-400 focus:outline-none"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="text-zinc-400 hover:text-white cursor-pointer"
                  aria-label="Clear filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Content Sections ── */}
      <div className="pt-8 space-y-10 w-full">
        {/* Section 1: Artists in Genre (Clean Borderless Spotify Shelf) */}
        {!filterQuery.trim() && details.artists.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {isRTL ? 'أبرز الفنانين' : 'Popular artists'}
            </h2>

            <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 pb-2 -mx-4 px-4 md:mx-0 md:px-0 no-scrollbar md:grid md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 md:gap-4 md:overflow-visible">
              {details.artists.slice(0, 6).map((artist) => (
                <div
                  key={artist.name}
                  onClick={() => openArtist(artist.name)}
                  className="group p-3.5 rounded-xl bg-transparent hover:bg-[#1F1F1F] transition-colors duration-200 cursor-pointer flex flex-col w-[148px] shrink-0 snap-start md:w-auto"
                >
                  <div className="relative w-full aspect-square mb-3.5">
                    <div className="w-full h-full rounded-full overflow-hidden bg-[#242424] shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
                      <img
                        src={artist.artworkUrl}
                        alt={artist.name}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerHaptic('light');
                        if (artist.tracks.length > 0) {
                          playTrack(artist.tracks[0], artist.tracks);
                        }
                      }}
                      aria-label={isRTL ? 'تشغيل' : 'Play'}
                      className="absolute bottom-1.5 end-1.5 w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
                    >
                      <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                    </button>
                  </div>

                  <h3 className="text-sm font-bold text-white truncate leading-snug text-start">
                    <bdi dir="auto">{artist.name}</bdi>
                  </h3>
                  <p className="text-xs text-zinc-400 truncate mt-1 text-start">
                    {isRTL ? `فنان • ${artist.trackCount} أغنية` : `Artist • ${artist.trackCount} songs`}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 2: Albums in Genre (Clean Borderless Spotify Shelf) */}
        {!filterQuery.trim() && details.albums.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {isRTL ? 'أبرز الألبومات' : 'Featured albums'}
            </h2>

            <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 pb-2 -mx-4 px-4 md:mx-0 md:px-0 no-scrollbar md:grid md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 md:gap-4 md:overflow-visible">
              {details.albums.slice(0, 6).map((album) => (
                <div
                  key={album.name}
                  onClick={() => openAlbum(album.name, album.artist)}
                  className="group p-3.5 rounded-xl bg-transparent hover:bg-[#1F1F1F] transition-colors duration-200 cursor-pointer flex flex-col w-[156px] shrink-0 snap-start md:w-auto"
                >
                  <div className="relative w-full aspect-square mb-3.5">
                    <div className="w-full h-full rounded-md overflow-hidden bg-[#242424] shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                      <img
                        src={album.artworkUrl}
                        alt={album.name}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerHaptic('light');
                        if (album.tracks.length > 0) {
                          playTrack(album.tracks[0], album.tracks);
                        }
                      }}
                      aria-label={isRTL ? 'تشغيل' : 'Play'}
                      className="absolute bottom-2 end-2 w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
                    >
                      <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                    </button>
                  </div>

                  <h3 className="text-sm font-bold text-white truncate leading-snug text-start">
                    <bdi dir="auto">{album.name}</bdi>
                  </h3>
                  <p className="text-xs text-zinc-400 truncate mt-1 text-start">
                    <bdi dir="auto">{album.artist}</bdi>
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 3: All Tracks in Genre (Clean Spotify Table) */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {isRTL ? 'الأغاني' : 'Songs'}
            </h2>
            <span className="text-xs text-zinc-400 font-medium tabular-nums">
              {filteredTracks.length} {isRTL ? 'أغنية' : 'songs'}
            </span>
          </div>

          {filteredTracks.length === 0 ? (
            <div className="py-12 text-center text-sm text-zinc-400">
              {isRTL ? 'لا توجد نتائج مطابقة لبحثك داخل هذا التصنيف.' : 'No matching songs in this genre.'}
            </div>
          ) : (
            <>
              {/* Desktop Spotify Track Table */}
              <div className="hidden md:block">
                <div className="grid grid-cols-[2.75rem_1fr_1fr_5rem_4.5rem] px-3 py-2 text-xs font-medium text-zinc-400 border-b border-white/10 mb-2">
                  <span className="text-center">#</span>
                  <span>{isRTL ? 'العنوان' : 'Title'}</span>
                  <span>{isRTL ? 'الألبوم' : 'Album'}</span>
                  <span className="flex items-center justify-end">
                    <Clock className="w-4 h-4" />
                  </span>
                  <span />
                </div>

                <div className="space-y-0.5">
                  {visibleTracks.map((track, idx) => {
                    const isCur = currentTrack?.id === track.id;
                    const isCurPlaying = isCur && isPlaying;
                    const isFav = favorites.includes(track.id);

                    return (
                      <div
                        key={track.id}
                        onClick={() => {
                          if (isCur) {
                            togglePlayPause();
                          } else {
                            playTrack(track, filteredTracks);
                          }
                        }}
                        className={`group w-full h-14 px-3 rounded-md grid grid-cols-[2.75rem_1fr_1fr_5rem_4.5rem] items-center transition-colors cursor-pointer select-none ${
                          isCur ? 'bg-white/[0.1]' : 'hover:bg-white/[0.06]'
                        }`}
                      >
                        {/* Index / Playing Equalizer / Hover Play */}
                        <div className="flex items-center justify-center text-sm text-zinc-400 tabular-nums">
                          {isCurPlaying ? (
                            <PlayingEqualizer isPlaying size="xs" />
                          ) : (
                            <>
                              <span className={`group-hover:hidden ${isCur ? 'text-[#1DB954] font-semibold' : ''}`}>
                                {idx + 1}
                              </span>
                              <button
                                type="button"
                                className="hidden group-hover:inline-flex items-center justify-center text-white"
                                aria-label={isRTL ? 'تشغيل' : 'Play'}
                              >
                                <Play className="w-4 h-4 fill-white translate-x-0.5" />
                              </button>
                            </>
                          )}
                        </div>

                        {/* Artwork + Title & Artist */}
                        <div className="flex items-center gap-3 min-w-0 pe-4">
                          <div className="w-10 h-10 rounded overflow-hidden bg-[#242424] shrink-0">
                            <img
                              src={track.artworkUrl || track.coverUrl || './logo.svg'}
                              alt={track.title}
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          </div>
                          <div className="min-w-0 text-start">
                            <p
                              className={`text-sm font-semibold truncate text-start ${
                                isCur ? 'text-[#1DB954]' : 'text-white'
                              }`}
                            >
                              <bdi dir="auto">{track.title}</bdi>
                            </p>
                            <p
                              onClick={(e) => {
                                e.stopPropagation();
                                openArtist(track.artist);
                              }}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate mt-0.5 cursor-pointer text-start"
                            >
                              <bdi dir="auto">{track.artist}</bdi>
                            </p>
                          </div>
                        </div>

                        {/* Album */}
                        <div className="min-w-0 pe-4 text-start">
                          {track.album ? (
                            <p
                              onClick={(e) => {
                                e.stopPropagation();
                                if (track.album) openAlbum(track.album, track.artist);
                              }}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate cursor-pointer text-start"
                            >
                              <bdi dir="auto">{track.album}</bdi>
                            </p>
                          ) : (
                            <span className="text-xs text-zinc-600">—</span>
                          )}
                        </div>

                        {/* Duration */}
                        <div className="text-xs font-mono text-zinc-400 tabular-nums text-end">
                          {formatTime(track.duration)}
                        </div>

                        {/* Actions: Heart + Menu */}
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => toggleFavorite(track.id)}
                            className={`p-1.5 rounded-full transition-opacity cursor-pointer ${
                              isFav
                                ? 'text-[#1DB954] opacity-100'
                                : 'text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100'
                            }`}
                            title={isFav ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
                          >
                            <Heart className={`w-4 h-4 ${isFav ? 'fill-[#1DB954]' : ''}`} />
                          </button>

                          <button
                            type="button"
                            onClick={() => setActionSheetTrack(track)}
                            className="p-1.5 rounded-full text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                            title="المزيد"
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Mobile List View */}
              <div className="md:hidden divide-y divide-white/5">
                {visibleTracks.map((track, idx) => (
                  <MobileTrackRow
                    key={track.id}
                    track={track}
                    index={idx}
                    showIndex
                    trackList={filteredTracks}
                    onOpenActionSheet={(t) => setActionSheetTrack(t)}
                  />
                ))}
              </div>

              {/* Infinite Scroll Sentinel */}
              {visibleTracks.length < filteredTracks.length && (
                <div ref={loadMoreRef} className="h-16 w-full flex items-center justify-center py-4">
                  <div className="w-6 h-6 rounded-full border-2 border-white/20 border-t-[#1DB954] animate-spin" />
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Action Sheet */}
      <TrackActionSheet
        track={actionSheetTrack}
        isOpen={!!actionSheetTrack}
        onClose={() => setActionSheetTrack(null)}
      />
    </div>
  );
};
