import React, { useState, useEffect, useTransition, useMemo, useCallback } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { LUXURY_SPRING } from '../utils/motion';
import { useTranslation } from '../i18n/useTranslation';
import {
  searchCatalogInstant,
  searchWorldwideMusic,
  SearchResultsCategorized,
} from '../services/streamingEngine';
import { buildVibeQueue } from '../utils/mixEngine';
import { trackMatchesGenreQuery, mergeLibraryAndCatalogTracks } from '../utils/catalogSelectors';
import { SPOTIFY_GENRES } from '../utils/genreMeta';
import { formatTime } from '../utils/formatters';
import { triggerHaptic } from '../utils/haptics';
import {
  DEFAULT_SEARCH_FILTERS,
  applySearchFilters,
  countActiveRefinementFilters,
  extractNarrowingSuggestions,
  splitHighlightSegments,
  type SearchFilterState,
} from '../utils/searchFilterEngine';
import { Play, Pause, X, Heart, MoreHorizontal, Loader2, Clock, Shuffle } from 'lucide-react';
import { Track } from '../types';
import { OptimizedImage } from './common/OptimizedImage';
import { MobileTrackRow } from './common/MobileTrackRow';
import { PlayingEqualizer } from './common/PlayingEqualizer';
import { TrackActionSheet } from './library/TrackActionSheet';
import { SearchFilterBar } from './search/SearchFilterBar';

const HighlightText: React.FC<{ text: string; query: string; isActiveTrack?: boolean }> = ({
  text,
  query,
  isActiveTrack = false,
}) => {
  const segments = useMemo(() => splitHighlightSegments(text, query), [text, query]);
  if (segments.length <= 1 && !segments[0]?.match) {
    return <>{text}</>;
  }
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark
            key={i}
            className={`bg-transparent font-extrabold underline decoration-2 underline-offset-2 ${
              isActiveTrack
                ? 'text-[#1DB954] decoration-[#1DB954]'
                : 'text-[#1ED760] decoration-[#1DB954]/60'
            }`}
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
};

interface RecentSearchItem {
  id: string;
  type: 'track' | 'artist' | 'album';
  title: string;
  subtitle: string;
  imageUrl: string;
  artistName?: string;
  albumName?: string;
  track?: Track;
}

const RECENT_SEARCHES_KEY = 'aura_recent_searches_v1';

function loadRecentSearches(): RecentSearchItem[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveRecentSearches(items: RecentSearchItem[]): void {
  try {
    const safe = items.slice(0, 8).map((item) => ({
      ...item,
      track: item.track
        ? {
            id: item.track.id,
            title: item.track.title,
            artist: item.track.artist,
            album: item.track.album,
            duration: item.track.duration,
            artworkUrl: item.track.artworkUrl,
            coverUrl: item.track.coverUrl,
            audioUrl: item.track.audioUrl,
            previewUrl: item.track.previewUrl,
            fileName: item.track.fileName,
            trackNumber: item.track.trackNumber,
            genre: item.track.genre,
            category: item.track.category,
            source: item.track.source,
            dateAdded: item.track.dateAdded,
          }
        : undefined,
    }));
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(safe));
  } catch {}
}

export const InfiniteSearchView: React.FC = () => {
  const { t, isRTL, dir } = useTranslation();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<SearchFilterState>(DEFAULT_SEARCH_FILTERS);
  const [results, setResults] = useState<SearchResultsCategorized>({
    topResult: null,
    songs: [],
    artists: [],
    albums: [],
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isEnriching, setIsEnriching] = useState(false);
  const [recentSearches, setRecentSearches] = useState<RecentSearchItem[]>(() => loadRecentSearches());
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [visibleSongCount, setVisibleSongCount] = useState(50);
  const [, startTransition] = useTransition();

  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(
    () => mergeLibraryAndCatalogTracks(rawTracks, catalogTracks),
    [rawTracks, catalogTracks]
  );
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playbackState = usePlayerStore((state) => state.playbackState);
  const favorites = usePlayerStore((state) => state.favorites);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const toggleFavorite = usePlayerStore((state) => state.toggleFavorite);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);
  const openGenre = usePlayerStore((state) => state.openGenre);

  const filterContext = useMemo(
    () => ({
      favoritesSet: new Set(favorites),
      downloadedSet: new Set(downloadedTrackIds),
      libraryIdsSet: new Set(rawTracks.map((trk) => trk.id)),
    }),
    [favorites, downloadedTrackIds, rawTracks]
  );

  const pushRecentSearch = useCallback((entry: RecentSearchItem) => {
    setRecentSearches((prev) => {
      const next = [entry, ...prev.filter((item) => item.id !== entry.id)].slice(0, 8);
      saveRecentSearches(next);
      return next;
    });
  }, []);

  const removeRecentSearch = useCallback((id: string) => {
    setRecentSearches((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveRecentSearches(next);
      return next;
    });
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    saveRecentSearches([]);
  }, []);

  // Reset pagination & query-scoped contextual filters on query clear
  useEffect(() => {
    setVisibleSongCount(50);
    if (!query.trim()) {
      setFilters((prev) =>
        prev.category !== 'all' || prev.artist !== null
          ? { ...prev, category: 'all', artist: null }
          : prev
      );
    }
  }, [query]);

  // Instant catalog search + non-blocking debounced worldwide enrichment
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults({ topResult: null, songs: [], artists: [], albums: [] });
      setIsLoading(false);
      setIsEnriching(false);
      return;
    }

    let cancelled = false;
    const instant = searchCatalogInstant(q);
    if (instant.songs.length > 0) {
      setResults(instant);
      setIsLoading(false);
      setIsEnriching(true);
    } else {
      setIsLoading(true);
      setIsEnriching(true);
    }

    const timer = setTimeout(async () => {
      try {
        const res = await searchWorldwideMusic(q);
        if (cancelled) return;
        startTransition(() => {
          setResults(res);
          setIsLoading(false);
          setIsEnriching(false);
        });
      } catch (err) {
        console.error('Search error:', err);
        if (!cancelled) {
          setIsLoading(false);
          setIsEnriching(false);
        }
      }
    }, 240);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const handlePlaySong = useCallback(
    (track: Track, recordRecent = true) => {
      triggerHaptic('light');
      if (recordRecent) {
        pushRecentSearch({
          id: `track:${track.id}`,
          type: 'track',
          title: track.title,
          subtitle: track.artist,
          imageUrl: track.coverUrl || track.artworkUrl || './logo.svg',
          track,
        });
      }
      const historyIds = usePlayerStore.getState().history.map((h) => h.id);
      if (currentTrack?.id === track.id) {
        if (isPlaying) {
          togglePlayPause();
        } else if (playbackState === 'buffering') {
          return;
        } else {
          const vibeQueue = buildVibeQueue(track, tracks, historyIds);
          playTrack(track, vibeQueue);
        }
      } else {
        const vibeQueue = buildVibeQueue(track, tracks, historyIds);
        playTrack(track, vibeQueue);
      }
    },
    [currentTrack?.id, isPlaying, playbackState, togglePlayPause, tracks, playTrack, pushRecentSearch]
  );

  const handlePlayArtist = useCallback(
    (artistName: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      triggerHaptic('light');
      const target = artistName.toLowerCase();
      const artistTracks = tracks.filter((trk) => trk.artist.toLowerCase().includes(target));
      if (artistTracks.length > 0) {
        playTrack(artistTracks[0], artistTracks);
      } else {
        openArtist(artistName);
      }
    },
    [tracks, playTrack, openArtist]
  );

  const handlePlayAlbum = useCallback(
    (albumTitle: string, artistName: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      triggerHaptic('light');
      const target = albumTitle.toLowerCase();
      const albumTracks = tracks.filter((trk) => (trk.album || '').toLowerCase() === target);
      if (albumTracks.length > 0) {
        playTrack(albumTracks[0], albumTracks);
      } else {
        openAlbum(albumTitle, artistName);
      }
    },
    [tracks, playTrack, openAlbum]
  );

  // Narrowed results for both active query search AND filter-only library browsing
  const hasQuery = Boolean(query.trim());
  const activeRefinementCount = countActiveRefinementFilters(filters);
  const isFilterBrowseMode = !hasQuery && activeRefinementCount > 0;

  const baseResults = useMemo<SearchResultsCategorized>(() => {
    if (hasQuery) return results;
    if (isFilterBrowseMode) {
      return {
        topResult: tracks[0] || null,
        songs: tracks,
        artists: [],
        albums: [],
      };
    }
    return results;
  }, [hasQuery, isFilterBrowseMode, results, tracks]);

  const filteredResults = useMemo(
    () => applySearchFilters(baseResults, filters, filterContext),
    [baseResults, filters, filterContext]
  );

  const narrowingSuggestions = useMemo(
    () => extractNarrowingSuggestions(hasQuery ? results.songs : [], filters),
    [hasQuery, results.songs, filters]
  );

  const handleClearQuery = useCallback(() => {
    setQuery('');
    setFilters((prev) => ({ ...prev, category: 'all', artist: null, genre: null }));
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_SEARCH_FILTERS);
  }, []);

  const handlePlayAllFiltered = useCallback(() => {
    if (filteredResults.songs.length === 0) return;
    triggerHaptic('medium');
    playTrack(filteredResults.songs[0], filteredResults.songs);
  }, [filteredResults.songs, playTrack]);

  const handleShuffleFiltered = useCallback(() => {
    if (filteredResults.songs.length === 0) return;
    triggerHaptic('medium');
    const copy = [...filteredResults.songs];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    playTrack(copy[0], copy);
  }, [filteredResults.songs, playTrack]);

  // Strictly memoized Spotify Browse All tiles with 1:1 matched counts & single crisp cover art
  const browseTiles = useMemo(() => {
    const usedCovers = new Set<string>();
    return SPOTIFY_GENRES.map((genre) => {
      const matched = tracks.filter((trk) => trackMatchesGenreQuery(trk, genre.query));
      let cover = '';
      for (const trk of matched) {
        const art = trk.artworkUrl || trk.coverUrl || '';
        if (art && !art.endsWith('logo.svg') && !usedCovers.has(art)) {
          cover = art;
          usedCovers.add(art);
          break;
        }
      }
      if (!cover && matched[0]) {
        cover = matched[0].artworkUrl || matched[0].coverUrl || './logo.svg';
      }
      if (!cover) {
        const distinctFallback = tracks.find((trk) => {
          const art = trk.artworkUrl || trk.coverUrl || '';
          return art && !art.endsWith('logo.svg') && !usedCovers.has(art);
        });
        if (distinctFallback) {
          cover = distinctFallback.artworkUrl || distinctFallback.coverUrl || './logo.svg';
          usedCovers.add(cover);
        } else if (tracks[0]) {
          cover = tracks[0].artworkUrl || tracks[0].coverUrl || './logo.svg';
        }
      }
      return {
        ...genre,
        displayName: isRTL ? genre.arName : genre.enName,
        count: matched.length,
        cover,
      };
    });
  }, [tracks, isRTL]);

  const hasRawResults =
    results.songs.length > 0 || results.artists.length > 0 || results.albums.length > 0;
  const hasFilteredResults =
    filteredResults.songs.length > 0 ||
    filteredResults.artists.length > 0 ||
    filteredResults.albums.length > 0;

  return (
    <div className="w-full text-white pb-6 md:pb-16 pt-1 select-none overflow-x-clip space-y-6" dir={dir}>
      {/* ── Spotify Pill Search Bar + Smart Narrowing Filter Rail & Sheet ── */}
      <SearchFilterBar
        query={query}
        onQueryChange={setQuery}
        onClearQuery={handleClearQuery}
        filters={filters}
        onFiltersChange={setFilters}
        onResetFilters={handleResetFilters}
        suggestions={narrowingSuggestions}
        categoryCounts={{
          songs: filteredResults.songs.length,
          artists: filteredResults.artists.length,
          albums: filteredResults.albums.length,
        }}
        filteredCount={filteredResults.songs.length}
        isEnriching={isEnriching}
        isRTL={isRTL}
        dir={dir}
        clearSearchLabel={t.clearSearch}
        allLabel={t.all}
      />

      {/* ── State 1A: Filter-Only Library Browse Mode (empty query + active scope/genre/duration/sort) ── */}
      {isFilterBrowseMode && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 text-start">
              <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                {isRTL ? 'النتائج المُصفّاة' : 'Filtered tracks'}
              </h2>
              <p className="text-xs text-zinc-400 tabular-nums">
                {isRTL
                  ? `${filteredResults.songs.length} من أصل ${tracks.length} أغنية`
                  : `${filteredResults.songs.length} of ${tracks.length} tracks`}
              </p>
            </div>

            {filteredResults.songs.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleShuffleFiltered}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>{isRTL ? 'عشوائي' : 'Shuffle'}</span>
                </button>
                <button
                  type="button"
                  onClick={handlePlayAllFiltered}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black text-xs font-extrabold transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-black text-black" />
                  <span>{isRTL ? 'تشغيل الكل' : 'Play all'}</span>
                </button>
              </div>
            )}
          </div>

          {filteredResults.songs.length === 0 ? (
            <div className="py-16 text-center space-y-4 rounded-2xl bg-[#141418] border border-white/[0.06] px-4">
              <p className="text-base font-bold text-white">
                {isRTL ? 'لا توجد أغاني تطابق الفلاتر الحالية' : 'No songs match these filters'}
              </p>
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-5 h-10 rounded-full bg-white text-black text-xs font-extrabold hover:bg-zinc-200 transition-colors cursor-pointer"
              >
                {isRTL ? 'إعادة تعيين الفلاتر' : 'Reset filters'}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Desktop Spotify Table */}
              <div className="hidden md:block">
                <div className="grid grid-cols-[2.5rem_1fr_1fr_5rem_4.5rem] px-3 py-2 text-xs font-medium text-zinc-400 border-b border-white/10 mb-2">
                  <span className="text-center">#</span>
                  <span>{isRTL ? 'العنوان' : 'Title'}</span>
                  <span>{isRTL ? 'الألبوم' : 'Album'}</span>
                  <span className="flex items-center justify-end">
                    <Clock className="w-4 h-4" />
                  </span>
                  <span />
                </div>

                <div className="space-y-0.5">
                  {filteredResults.songs.slice(0, visibleSongCount).map((trk, idx) => {
                    const isCur = currentTrack?.id === trk.id;
                    const isCurPlaying = isCur && isPlaying;
                    const isFav = favorites.includes(trk.id);

                    return (
                      <div
                        key={trk.id}
                        onClick={() => handlePlaySong(trk, false)}
                        className={`group h-14 px-3 rounded-md grid grid-cols-[2.5rem_1fr_1fr_5rem_4.5rem] items-center transition-colors cursor-pointer ${
                          isCur ? 'bg-white/[0.1]' : 'hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-center text-sm text-zinc-400 tabular-nums">
                          {isCurPlaying ? (
                            <PlayingEqualizer isPlaying size="xs" />
                          ) : (
                            <>
                              <span className={`group-hover:hidden ${isCur ? 'text-[#1DB954] font-semibold' : ''}`}>
                                {idx + 1}
                              </span>
                              <Play className="hidden group-hover:block w-4 h-4 text-white fill-white translate-x-0.5" />
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-3 min-w-0 pe-4">
                          <img
                            src={trk.coverUrl || trk.artworkUrl || './logo.svg'}
                            alt={trk.title}
                            loading="lazy"
                            className="w-10 h-10 rounded object-cover bg-[#242424] shrink-0"
                          />
                          <div className="min-w-0 text-start">
                            <p className={`text-sm font-semibold truncate text-start ${isCur ? 'text-[#1DB954]' : 'text-white'}`}>
                              <bdi dir="auto">{trk.title}</bdi>
                            </p>
                            <p
                              onClick={(e) => {
                                e.stopPropagation();
                                openArtist(trk.artist);
                              }}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate mt-0.5 text-start"
                            >
                              <bdi dir="auto">{trk.artist}</bdi>
                            </p>
                          </div>
                        </div>
                        <div className="min-w-0 pe-4 text-start">
                          <p
                            onClick={(e) => {
                              e.stopPropagation();
                              if (trk.album) openAlbum(trk.album, trk.artist);
                            }}
                            className="text-xs text-zinc-400 hover:text-white hover:underline truncate cursor-pointer text-start"
                          >
                            <bdi dir="auto">{trk.album || '—'}</bdi>
                          </p>
                        </div>
                        <div className="text-xs font-mono text-zinc-400 tabular-nums text-end">
                          {formatTime(trk.duration)}
                        </div>
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => toggleFavorite(trk.id)}
                            className={`p-1.5 rounded-full transition-opacity cursor-pointer ${
                              isFav
                                ? 'text-[#1DB954]'
                                : 'text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <Heart className={`w-4 h-4 ${isFav ? 'fill-[#1DB954]' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setActionSheetTrack(trk)}
                            className="p-1.5 rounded-full text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Mobile Compact List */}
              <div className="md:hidden divide-y divide-white/5">
                {filteredResults.songs.slice(0, visibleSongCount).map((trk) => (
                  <MobileTrackRow
                    key={trk.id}
                    track={trk}
                    onPlayTrack={(t) => handlePlaySong(t, false)}
                    onOpenActionSheet={setActionSheetTrack}
                  />
                ))}
              </div>

              {filteredResults.songs.length > visibleSongCount && (
                <button
                  type="button"
                  onClick={() => setVisibleSongCount((prev) => prev + 50)}
                  className="w-full py-3 mt-3 rounded-full bg-white/[0.07] hover:bg-white/[0.12] text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  {isRTL
                    ? `عرض المزيد (${filteredResults.songs.length - visibleSongCount} أغنية)`
                    : `Show more (${filteredResults.songs.length - visibleSongCount} more)`}
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* ── State 1B: Empty Search & No Filters -> Recent Searches + Spotify Browse All Grid ── */}
      {!hasQuery && !isFilterBrowseMode && (
        <div className="space-y-8">
          {/* Recent Searches Shelf (Spotify style) */}
          {recentSearches.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  {isRTL ? 'عمليات البحث الأخيرة' : 'Recent searches'}
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-xs font-bold text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  {isRTL ? 'مسح الكل' : 'Clear all'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {recentSearches.map((item) => {
                  const isArtist = item.type === 'artist';
                  const isCur = item.track && currentTrack?.id === item.track.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (item.type === 'track' && item.track) {
                          handlePlaySong(item.track, false);
                        } else if (item.type === 'artist' && item.artistName) {
                          openArtist(item.artistName);
                        } else if (item.type === 'album' && item.albumName) {
                          openAlbum(item.albumName, item.artistName);
                        }
                      }}
                      className="group relative flex flex-col p-3.5 rounded-xl bg-[#181818] hover:bg-[#282828] transition-colors duration-200 cursor-pointer"
                    >
                      {/* Remove X */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRecentSearch(item.id);
                        }}
                        aria-label={isRTL ? 'إزالة' : 'Remove'}
                        className="absolute top-2.5 end-2.5 z-20 w-7 h-7 rounded-full bg-black/65 hover:bg-black text-zinc-300 hover:text-white flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>

                      {/* Cover */}
                      <div
                        className={`relative w-full aspect-square mb-3 overflow-hidden bg-[#282828] shadow-[0_8px_24px_rgba(0,0,0,0.45)] ${
                          isArtist ? 'rounded-full' : 'rounded-md'
                        }`}
                      >
                        <OptimizedImage
                          src={item.imageUrl}
                          alt={item.title}
                          size="card"
                          containerClassName="w-full h-full"
                          className="w-full h-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (item.type === 'track' && item.track) {
                              handlePlaySong(item.track, false);
                            } else if (item.type === 'artist' && item.artistName) {
                              handlePlayArtist(item.artistName, e);
                            } else if (item.type === 'album' && item.albumName) {
                              handlePlayAlbum(item.albumName, item.artistName || '', e);
                            }
                          }}
                          className={`absolute bottom-2 end-2 w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] transition-all duration-200 cursor-pointer ${
                            isCur && isPlaying
                              ? 'opacity-100 translate-y-0'
                              : 'opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0'
                          }`}
                          aria-label={t.play}
                        >
                          {isCur && isPlaying ? (
                            <Pause className="w-5 h-5 fill-black text-black" />
                          ) : (
                            <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                          )}
                        </button>
                      </div>

                      <h3
                        className={`text-sm font-bold truncate leading-snug text-start ${
                          isCur ? 'text-[#1DB954]' : 'text-white'
                        }`}
                      >
                        <bdi dir="auto">{item.title}</bdi>
                      </h3>
                      <p className="text-xs text-zinc-400 truncate mt-1 text-start">
                        <bdi dir="auto">
                          {item.type === 'artist'
                            ? isRTL
                              ? 'فنان'
                              : 'Artist'
                            : item.subtitle}
                        </bdi>
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Browse All Section — Authentic Spotify Solid Color Tiles */}
          <section className="space-y-4">
            <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {isRTL ? 'تصفح الكل' : 'Browse all'}
            </h2>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-5">
              {browseTiles.map((tile) => (
                <motion.button
                  key={tile.query}
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={LUXURY_SPRING}
                  onClick={() => {
                    triggerHaptic('light');
                    openGenre(tile.query);
                  }}
                  style={{ backgroundColor: tile.color }}
                  className="group relative h-[130px] sm:h-[164px] lg:h-[184px] rounded-xl p-4 sm:p-5 overflow-hidden text-start cursor-pointer shadow-lg shadow-black/25 hover:brightness-110 transition-[filter,transform] duration-200 flex flex-col justify-between"
                >
                  {/* Subtle top-to-bottom natural shade for crisp text legibility */}
                  <div className="absolute inset-0 bg-gradient-to-b from-white/[0.05] via-transparent to-black/25 pointer-events-none" />

                  <div className="relative z-10 max-w-[74%]">
                    <span className="block text-[17px] sm:text-[21px] font-black text-white leading-snug tracking-tight">
                      {tile.displayName}
                    </span>
                    {tile.count > 0 && (
                      <span className="block text-[11px] sm:text-xs font-semibold text-white/80 mt-1 tabular-nums">
                        {isRTL ? `${tile.count} أغنية` : `${tile.count} tracks`}
                      </span>
                    )}
                  </div>

                  {/* Single Crisp Rotated Spotify Artwork in Bottom-End Corner */}
                  {tile.cover && (
                    <div
                      className={`absolute -bottom-2.5 -end-3 w-[82px] h-[82px] sm:w-[104px] sm:h-[104px] rounded-md overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.45)] pointer-events-none transition-transform duration-300 ease-out group-hover:scale-105 ${
                        isRTL ? '-rotate-[25deg]' : 'rotate-[25deg]'
                      }`}
                    >
                      <img
                        src={tile.cover}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                </motion.button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* ── State 2: Initial Loading (only when zero instant catalog hits yet) ── */}
      {isLoading && (
        <div className="py-20 flex flex-col items-center justify-center space-y-3">
          <div className="w-9 h-9 rounded-full border-2 border-white/15 border-t-[#1DB954] animate-spin" />
          <p className="text-xs text-zinc-400 font-medium">
            {isRTL ? 'جاري البحث...' : 'Searching...'}
          </p>
        </div>
      )}

      {/* ── State 3: Spotify Search Results ── */}
      {!isLoading && hasQuery && (
        <div className="space-y-8">
          {/* Narrowed Status Bar when refinement filters narrow active query hits */}
          {activeRefinementCount > 0 && hasRawResults && (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl bg-[#18181C] border border-white/[0.07] text-xs">
              <span className="text-zinc-300 font-medium tabular-nums">
                {isRTL
                  ? `عرض ${filteredResults.songs.length} من أصل ${results.songs.length} نتيجة مطابقة`
                  : `Showing ${filteredResults.songs.length} of ${results.songs.length} results`}
              </span>
              <button
                type="button"
                onClick={handleResetFilters}
                className="font-bold text-[#1DB954] hover:text-[#1ED760] transition-colors cursor-pointer shrink-0"
              >
                {isRTL ? 'إعادة تعيين الفلاتر' : 'Reset filters'}
              </button>
            </div>
          )}

          {!hasRawResults && (
            <div className="py-20 text-center space-y-2">
              <p className="text-lg font-bold text-white">
                {isRTL ? `لم يتم العثور على نتائج لـ "${query.trim()}"` : `No results found for "${query.trim()}"`}
              </p>
              <p className="text-sm text-zinc-400">
                {isRTL
                  ? 'تأكد من كتابة الكلمات بشكل صحيح أو جرّب اسم فنان أو أغنية أخرى.'
                  : 'Please check your spelling or try different keywords.'}
              </p>
            </div>
          )}

          {hasRawResults && !hasFilteredResults && (
            <div className="py-16 text-center space-y-4 rounded-2xl bg-[#141418] border border-white/[0.06] px-4">
              <p className="text-base font-bold text-white">
                {isRTL ? 'لا توجد نتائج تطابق الفلاتر المختارة' : 'No results match the selected filters'}
              </p>
              <p className="text-xs text-zinc-400">
                {isRTL
                  ? `تم العثور على ${results.songs.length} نتيجة قبل التصفية.`
                  : `${results.songs.length} results were found before filtering.`}
              </p>
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-5 h-10 rounded-full bg-white text-black text-xs font-extrabold hover:bg-zinc-200 transition-colors cursor-pointer"
              >
                {isRTL ? 'إعادة تعيين الفلاتر' : 'Reset filters'}
              </button>
            </div>
          )}

          {/* Spotify Signature Split Grid: Top Result (Start) + 4 Songs (End) */}
          {filters.category === 'all' && filteredResults.topResult && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Top Result Card */}
              <div className="lg:col-span-5 space-y-3">
                <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  {isRTL ? 'أفضل نتيجة' : 'Top result'}
                </h2>

                <div
                  onClick={() => handlePlaySong(filteredResults.topResult!)}
                  className="group relative p-5 rounded-xl bg-[#181818] hover:bg-[#282828] transition-colors duration-200 cursor-pointer min-h-[224px] flex flex-col justify-between overflow-hidden"
                >
                  <div className="space-y-4">
                    <div className="w-24 h-24 rounded-lg overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.5)] bg-[#242424]">
                      <OptimizedImage
                        src={filteredResults.topResult.coverUrl || filteredResults.topResult.artworkUrl}
                        alt={filteredResults.topResult.title}
                        size="card"
                        containerClassName="w-full h-full"
                        className="w-full h-full object-cover"
                      />
                    </div>

                    <div className="min-w-0 space-y-1.5 pe-14 text-start">
                      <h3 className="text-2xl sm:text-[28px] font-black text-white truncate leading-tight text-start">
                        <bdi dir="auto">
                          <HighlightText
                            text={filteredResults.topResult.title}
                            query={query}
                            isActiveTrack={currentTrack?.id === filteredResults.topResult.id}
                          />
                        </bdi>
                      </h3>

                      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
                        <span className="text-xs font-semibold text-white/90">
                          {isRTL ? 'أغنية' : 'Song'}
                        </span>
                        <span className="text-zinc-600">•</span>
                        <span
                          onClick={(e) => {
                            e.stopPropagation();
                            if (filteredResults.topResult?.artist) openArtist(filteredResults.topResult.artist);
                          }}
                          className="text-white/90 font-semibold hover:underline truncate max-w-[220px]"
                        >
                          <bdi dir="auto">
                            <HighlightText text={filteredResults.topResult.artist} query={query} />
                          </bdi>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Spotify Floating Play Button */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePlaySong(filteredResults.topResult!);
                    }}
                    aria-label={t.play}
                    className={`absolute bottom-5 end-5 w-12 h-12 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_24px_rgba(0,0,0,0.55)] transition-all duration-200 cursor-pointer ${
                      currentTrack?.id === filteredResults.topResult.id && isPlaying
                        ? 'opacity-100 translate-y-0'
                        : 'opacity-100 sm:opacity-0 sm:translate-y-2 sm:group-hover:opacity-100 sm:group-hover:translate-y-0'
                    }`}
                  >
                    {currentTrack?.id === filteredResults.topResult.id && isPlaying ? (
                      <Pause className="w-5 h-5 fill-black text-black" />
                    ) : currentTrack?.id === filteredResults.topResult.id && playbackState === 'buffering' ? (
                      <Loader2 className="w-5 h-5 animate-spin text-black" />
                    ) : (
                      <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Compact 4-Row Songs Column */}
              <div className="lg:col-span-7 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                    {isRTL ? 'الأغاني' : 'Songs'}
                  </h2>
                  {filteredResults.songs.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setFilters((prev) => ({ ...prev, category: 'songs' }))}
                      className="text-xs font-bold text-zinc-400 hover:text-white hover:underline transition-colors cursor-pointer"
                    >
                      {isRTL
                        ? `عرض الكل (${filteredResults.songs.length})`
                        : `Show all (${filteredResults.songs.length})`}
                    </button>
                  )}
                </div>

                <div className="flex flex-col">
                  {filteredResults.songs.slice(0, 4).map((trk) => {
                    const isCur = currentTrack?.id === trk.id;
                    const isCurPlaying = isCur && isPlaying;
                    const isFav = favorites.includes(trk.id);

                    return (
                      <div
                        key={trk.id}
                        onClick={() => handlePlaySong(trk)}
                        className={`group flex items-center justify-between gap-3 h-14 px-2.5 rounded-lg transition-colors cursor-pointer ${
                          isCur ? 'bg-white/[0.1]' : 'hover:bg-white/[0.07]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="relative w-10 h-10 rounded overflow-hidden bg-[#242424] shrink-0">
                            <img
                              src={trk.coverUrl || trk.artworkUrl || './logo.svg'}
                              alt={trk.title}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                            <div
                              className={`absolute inset-0 bg-black/55 flex items-center justify-center transition-opacity ${
                                isCurPlaying
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isCurPlaying ? (
                                <PlayingEqualizer isPlaying size="xs" />
                              ) : (
                                <Play className="w-4 h-4 text-white fill-white translate-x-0.5" />
                              )}
                            </div>
                          </div>

                          <div className="min-w-0 flex-1 text-start">
                            <p
                              className={`text-sm font-semibold truncate leading-snug text-start ${
                                isCur ? 'text-[#1DB954]' : 'text-white'
                              }`}
                            >
                              <bdi dir="auto">
                                <HighlightText text={trk.title} query={query} isActiveTrack={isCur} />
                              </bdi>
                            </p>
                            <p
                              onClick={(e) => {
                                e.stopPropagation();
                                if (trk.artist) openArtist(trk.artist);
                              }}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate mt-0.5 text-start"
                            >
                              <bdi dir="auto">
                                <HighlightText text={trk.artist} query={query} />
                              </bdi>
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => toggleFavorite(trk.id)}
                            className={`p-1.5 rounded-full transition-opacity cursor-pointer ${
                              isFav
                                ? 'text-[#1DB954] opacity-100'
                                : 'text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100'
                            }`}
                            aria-label={isFav ? t.favoriteRemoved : t.favoriteAdded}
                          >
                            <Heart className={`w-4 h-4 ${isFav ? 'fill-[#1DB954]' : ''}`} />
                          </button>
                          <span className="text-xs font-mono text-zinc-400 tabular-nums w-10 text-end">
                            {formatTime(trk.duration)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setActionSheetTrack(trk)}
                            className="p-1.5 rounded-full text-zinc-400 hover:text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                            aria-label={isRTL ? 'المزيد' : 'More'}
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Artists Shelf (Spotify Circular Portraits + Hover Play) */}
          {filteredResults.artists.length > 0 && (filters.category === 'all' || filters.category === 'artists') && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  {isRTL ? 'الفنانون' : 'Artists'}
                </h2>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {filteredResults.artists.map((art) => (
                  <div
                    key={art.id}
                    onClick={() => {
                      pushRecentSearch({
                        id: `artist:${art.name.toLowerCase()}`,
                        type: 'artist',
                        title: art.name,
                        subtitle: isRTL ? 'فنان' : 'Artist',
                        imageUrl: art.avatarUrl,
                        artistName: art.name,
                      });
                      openArtist(art.name);
                    }}
                    className="group p-3.5 rounded-xl bg-transparent hover:bg-[#1F1F1F] transition-colors duration-200 cursor-pointer flex flex-col"
                  >
                    <div className="relative w-full aspect-square mb-3.5">
                      <div className="w-full h-full rounded-full overflow-hidden bg-[#282828] shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
                        <OptimizedImage
                          src={art.avatarUrl}
                          alt={art.name}
                          size="card"
                          containerClassName="w-full h-full"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handlePlayArtist(art.name, e)}
                        aria-label={t.play}
                        className="absolute bottom-1.5 end-1.5 w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
                      >
                        <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                      </button>
                    </div>

                    <h3 className="text-sm font-bold text-white truncate leading-snug text-start">
                      <bdi dir="auto">{art.name}</bdi>
                    </h3>
                    <span className="text-xs text-zinc-400 mt-1 text-start">
                      {isRTL ? 'فنان' : 'Artist'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Albums Shelf (Spotify Square Cards + Hover Play) */}
          {filteredResults.albums.length > 0 && (filters.category === 'all' || filters.category === 'albums') && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  {isRTL ? 'الألبومات' : 'Albums'}
                </h2>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {filteredResults.albums.map((alb) => (
                  <div
                    key={alb.id}
                    onClick={() => {
                      pushRecentSearch({
                        id: `album:${alb.title.toLowerCase()}`,
                        type: 'album',
                        title: alb.title,
                        subtitle: alb.artist,
                        imageUrl: alb.coverUrl,
                        albumName: alb.title,
                        artistName: alb.artist,
                      });
                      openAlbum(alb.title, alb.artist);
                    }}
                    className="group p-3.5 rounded-xl bg-transparent hover:bg-[#1F1F1F] transition-colors duration-200 cursor-pointer flex flex-col"
                  >
                    <div className="relative w-full aspect-square mb-3.5">
                      <div className="w-full h-full rounded-md overflow-hidden bg-[#282828] shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                        <OptimizedImage
                          src={alb.coverUrl}
                          alt={alb.title}
                          size="card"
                          containerClassName="w-full h-full"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handlePlayAlbum(alb.title, alb.artist, e)}
                        aria-label={t.play}
                        className="absolute bottom-2 end-2 w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ED760] hover:scale-105 active:scale-95 text-black flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200 cursor-pointer"
                      >
                        <Play className="w-5 h-5 fill-black text-black translate-x-0.5" />
                      </button>
                    </div>

                    <h3 className="text-sm font-bold text-white truncate leading-snug text-start">
                      <bdi dir="auto">{alb.title}</bdi>
                    </h3>
                    <span className="text-xs text-zinc-400 truncate mt-1 text-start">
                      <bdi dir="auto">{alb.year ? `${alb.year} • ${alb.artist}` : alb.artist}</bdi>
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Full Songs Table (shown when Songs tab is active) */}
          {filteredResults.songs.length > 0 && filters.category === 'songs' && (
            <section className="space-y-3">
              {/* Desktop Spotify Table */}
              <div className="hidden md:block">
                <div className="grid grid-cols-[2.5rem_1fr_1fr_5rem_4.5rem] px-3 py-2 text-xs font-medium text-zinc-400 border-b border-white/10 mb-2">
                  <span className="text-center">#</span>
                  <span>{isRTL ? 'العنوان' : 'Title'}</span>
                  <span>{isRTL ? 'الألبوم' : 'Album'}</span>
                  <span className="flex items-center justify-end">
                    <Clock className="w-4 h-4" />
                  </span>
                  <span />
                </div>

                <div className="space-y-0.5">
                  {filteredResults.songs.slice(0, visibleSongCount).map((trk, idx) => {
                    const isCur = currentTrack?.id === trk.id;
                    const isCurPlaying = isCur && isPlaying;
                    const isFav = favorites.includes(trk.id);

                    return (
                      <div
                        key={trk.id}
                        onClick={() => handlePlaySong(trk)}
                        className={`group h-14 px-3 rounded-md grid grid-cols-[2.5rem_1fr_1fr_5rem_4.5rem] items-center transition-colors cursor-pointer ${
                          isCur ? 'bg-white/[0.1]' : 'hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-center text-sm text-zinc-400 tabular-nums">
                          {isCurPlaying ? (
                            <PlayingEqualizer isPlaying size="xs" />
                          ) : (
                            <>
                              <span className={`group-hover:hidden ${isCur ? 'text-[#1DB954] font-semibold' : ''}`}>
                                {idx + 1}
                              </span>
                              <Play className="hidden group-hover:block w-4 h-4 text-white fill-white translate-x-0.5" />
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-3 min-w-0 pe-4">
                          <img
                            src={trk.coverUrl || trk.artworkUrl || './logo.svg'}
                            alt={trk.title}
                            loading="lazy"
                            className="w-10 h-10 rounded object-cover bg-[#242424] shrink-0"
                          />
                          <div className="min-w-0 text-start">
                            <p className={`text-sm font-semibold truncate text-start ${isCur ? 'text-[#1DB954]' : 'text-white'}`}>
                              <bdi dir="auto">
                                <HighlightText text={trk.title} query={query} isActiveTrack={isCur} />
                              </bdi>
                            </p>
                            <p
                              onClick={(e) => {
                                e.stopPropagation();
                                openArtist(trk.artist);
                              }}
                              className="text-xs text-zinc-400 hover:text-white hover:underline truncate mt-0.5 text-start"
                            >
                              <bdi dir="auto">
                                <HighlightText text={trk.artist} query={query} />
                              </bdi>
                            </p>
                          </div>
                        </div>

                        <div className="min-w-0 pe-4 text-start">
                          <p
                            onClick={(e) => {
                              e.stopPropagation();
                              if (trk.album) openAlbum(trk.album, trk.artist);
                            }}
                            className="text-xs text-zinc-400 hover:text-white hover:underline truncate cursor-pointer text-start"
                          >
                            <bdi dir="auto">{trk.album || '—'}</bdi>
                          </p>
                        </div>

                        <div className="text-xs font-mono text-zinc-400 tabular-nums text-end">
                          {formatTime(trk.duration)}
                        </div>

                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => toggleFavorite(trk.id)}
                            className={`p-1.5 rounded-full transition-opacity cursor-pointer ${
                              isFav
                                ? 'text-[#1DB954]'
                                : 'text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <Heart className={`w-4 h-4 ${isFav ? 'fill-[#1DB954]' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setActionSheetTrack(trk)}
                            className="p-1.5 rounded-full text-zinc-400 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Mobile Compact List */}
              <div className="md:hidden divide-y divide-white/5">
                {filteredResults.songs.slice(0, visibleSongCount).map((trk) => (
                  <MobileTrackRow
                    key={trk.id}
                    track={trk}
                    onPlayTrack={handlePlaySong}
                    onOpenActionSheet={setActionSheetTrack}
                  />
                ))}
              </div>

              {filteredResults.songs.length > visibleSongCount && (
                <button
                  type="button"
                  onClick={() => setVisibleSongCount((prev) => prev + 50)}
                  className="w-full py-3 mt-3 rounded-full bg-white/[0.07] hover:bg-white/[0.12] text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  {isRTL
                    ? `عرض المزيد (${filteredResults.songs.length - visibleSongCount} أغنية)`
                    : `Show more (${filteredResults.songs.length - visibleSongCount} more)`}
                </button>
              )}
            </section>
          )}
        </div>
      )}

      {/* Track Action Sheet */}
      <TrackActionSheet
        track={actionSheetTrack}
        isOpen={!!actionSheetTrack}
        onClose={() => setActionSheetTrack(null)}
      />
    </div>
  );
};
