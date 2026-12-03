import React, { useState, useEffect, useTransition, useMemo } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { LUXURY_SPRING } from '../utils/motion';
import { useTranslation } from '../i18n/useTranslation';
import { searchCatalogInstant, searchWorldwideMusic, SearchResultsCategorized } from '../services/streamingEngine';
import { buildVibeQueue } from '../utils/mixEngine';
import { Search, Play, Pause, X, CheckCircle2, Loader2 } from 'lucide-react';
import { Track } from '../types';
import { OptimizedImage } from './common/OptimizedImage';
import { MobileTrackRow } from './common/MobileTrackRow';
import { TrackActionSheet } from './library/TrackActionSheet';

interface GenreDef {
  arName: string;
  enName: string;
  query: string;
  gradient: string;
}

const GENRE_DEFS: GenreDef[] = [
  { arName: 'موسيقى عربية', enName: 'Arabic Hits', query: 'Arabic', gradient: 'from-[#450AF5] to-[#8E8EE5]' },
  { arName: 'بوب عالمي (Pop)', enName: 'Global Pop', query: 'Pop', gradient: 'from-[#8d67ab] to-[#5a3a78]' },
  { arName: 'هيب هوب وراب', enName: 'Hip-Hop & Rap', query: 'Hip-Hop', gradient: 'from-[#ba5d07] to-[#803d00]' },
  { arName: 'R&B وهادئة', enName: 'R&B & Chill', query: 'Chill', gradient: 'from-[#1e3264] to-[#111c38]' },
  { arName: 'روك وبديل', enName: 'Rock & Alternative', query: 'Rock', gradient: 'from-[#603080] to-[#381850]' },
  { arName: 'إلكترونيك و EDM', enName: 'EDM & Dance', query: 'EDM', gradient: 'from-[#006450] to-[#003d31]' },
  { arName: 'طرب وجلسات', enName: 'Classic Tarab', query: 'Tarab', gradient: 'from-[#af2896] to-[#6d135c]' },
  { arName: 'لاتيني وعالمي', enName: 'Latin & Afrobeats', query: 'Latin', gradient: 'from-[#503750] to-[#2c1d2c]' },
];

export const InfiniteSearchView: React.FC = () => {
  const { t, isRTL, dir } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'all' | 'songs' | 'artists' | 'albums'>('all');
  const [results, setResults] = useState<SearchResultsCategorized>({
    topResult: null,
    songs: [],
    artists: [],
    albums: [],
  });
  const [isLoading, setIsLoading] = useState(false);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [visibleSongCount, setVisibleSongCount] = useState(50);
  const [, startTransition] = useTransition();

  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(() => (rawTracks.length > 0 ? rawTracks : catalogTracks), [rawTracks, catalogTracks]);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playbackState = usePlayerStore((state) => state.playbackState);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);
  const openGenre = usePlayerStore((state) => state.openGenre);

  // Reset progressive count on query change
  useEffect(() => {
    setVisibleSongCount(50);
  }, [query]);

  // Instant catalog search + non-blocking debounced worldwide enrichment
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults({ topResult: null, songs: [], artists: [], albums: [] });
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    const instant = searchCatalogInstant(q);
    if (instant.songs.length > 0) {
      setResults(instant);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }

    const timer = setTimeout(async () => {
      try {
        const res = await searchWorldwideMusic(q);
        if (cancelled) return;
        startTransition(() => {
          setResults(res);
          setIsLoading(false);
        });
      } catch (err) {
        console.error('Search error:', err);
        if (!cancelled) setIsLoading(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const formatDuration = (seconds: number) => {
    if (!seconds || isNaN(seconds)) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const handlePlaySong = (track: Track) => {
    const historyIds = usePlayerStore.getState().history.map((h) => h.id);
    if (currentTrack?.id === track.id) {
      if (isPlaying) {
        togglePlayPause();
      } else if (playbackState === 'buffering') {
        // Buffering in progress, prevent spam clicks from aborting the stream
        return;
      } else {
        // Play with a curated same-vibe queue (never cycling through duplicate search keyword hits)
        const vibeQueue = buildVibeQueue(track, tracks, historyIds);
        playTrack(track, vibeQueue);
      }
    } else {
      const vibeQueue = buildVibeQueue(track, tracks, historyIds);
      playTrack(track, vibeQueue);
    }
  };

  const categories = [
    { id: 'all' as const, label: t.all },
    { id: 'songs' as const, label: isRTL ? 'الأغاني' : 'Songs' },
    { id: 'artists' as const, label: isRTL ? 'الفنانون' : 'Artists' },
    { id: 'albums' as const, label: isRTL ? 'الألبومات' : 'Albums' },
  ];

  // Strictly memoize genre stats to avoid 14,000 loop passes on every keystroke
  const genreStats = useMemo(() => {
    return GENRE_DEFS.map((g) => {
      const name = isRTL ? g.arName : g.enName;
      const q = g.query.toLowerCase();
      const matched = tracks.filter((t) => {
        const genre = (t.genre || '').toLowerCase();
        const cat = (t.category || '').toLowerCase();
        const title = (t.title || '').toLowerCase();
        const artist = (t.artist || '').toLowerCase();
        if (q === 'arabic') {
          return /arabic|عربي|khaleeji|طرب|tarab/.test(`${genre} ${cat}`) || /[\u0600-\u06FF]/.test(`${title} ${artist}`);
        }
        if (q === 'chill') {
          return /r&b|soul|chill|tarab|acoustic/.test(`${genre} ${cat}`);
        }
        if (q === 'tarab') {
          return /tarab|طرب|classic arabic/.test(`${genre} ${cat}`);
        }
        if (q === 'latin') {
          return /latin|afro|reggaeton|world/.test(`${genre} ${cat}`);
        }
        return genre.includes(q) || cat.includes(q) || title.includes(q) || artist.includes(q);
      });
      const count = matched.length;
      const covers: string[] = [];
      const seenArt = new Set<string>();
      for (const t of matched) {
        const art = t.artworkUrl || t.coverUrl;
        if (art && !seenArt.has(art)) {
          seenArt.add(art);
          covers.push(art);
          if (covers.length === 3) break;
        }
      }
      let idx = 0;
      while (covers.length < 3 && idx < tracks.length) {
        const fb = tracks[idx]?.artworkUrl || tracks[idx]?.coverUrl;
        if (fb && !seenArt.has(fb)) {
          seenArt.add(fb);
          covers.push(fb);
        }
        idx++;
      }
      return { name, query: g.query, gradient: g.gradient, count, covers };
    });
  }, [tracks, isRTL]);

  return (
    <div className="w-full text-white pb-4 md:pb-16 pt-2 select-none overflow-x-clip" dir={dir}>
      {/* Search Input Bar - Ergonomic iOS 18 Design */}
      <div className="relative max-w-xl mx-auto mb-4">
        <div className="relative flex items-center bg-[#1C1C22] hover:bg-[#202026] focus-within:bg-[#24242C] focus-within:ring-1 focus-within:ring-[#1DB954]/50 rounded-xl transition-colors shadow-md border border-white/[0.08] px-3.5 h-11">
          <Search className="w-4 h-4 text-zinc-400 flex-shrink-0" />
          <input
            id="main-search-input"
            type="search"
            autoFocus
            inputMode="search"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isRTL ? 'ابحث عن أغانٍ، فنانين أو ألبومات...' : 'Search songs, artists, albums...'}
            style={{ fontSize: '16px' }}
            className="w-full h-full px-2.5 sm:px-3 bg-transparent font-medium text-white placeholder-zinc-400/80 focus:outline-none [-webkit-appearance:none] [appearance:none] [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="p-1 text-zinc-400 hover:text-white transition-colors cursor-pointer rounded-full flex-shrink-0"
              aria-label={t.clearSearch}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Filter Category Pills */}
      {query.trim() && (
        <div className="flex items-center gap-2 mb-4 overflow-x-auto no-scrollbar pb-1">
          {categories.map((cat) => {
            const isActive = activeCategory === cat.id;
            return (
              <motion.button
                key={cat.id}
                type="button"
                whileTap={{ scale: 0.94 }}
                onClick={() => setActiveCategory(cat.id)}
                className={`relative px-4 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? 'text-black font-semibold'
                    : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="search-category-pill"
                    transition={LUXURY_SPRING}
                    className="absolute inset-0 rounded-full bg-white shadow-sm"
                  />
                )}
                <span className="relative z-10">{cat.label}</span>
              </motion.button>
            );
          })}
        </div>
      )}

      {/* State 1: Empty Search -> Browse Genres */}
      {!query.trim() && (
        <div className="max-w-5xl mx-auto space-y-4">
          <div className="flex items-center justify-between gap-1 mb-2">
            <h2 className="text-base sm:text-xl font-bold text-white">
              {isRTL ? 'استكشف الأنواع والموسيقى' : 'Browse Categories & Genres'}
            </h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-3.5">
            {genreStats.map((g) => (
              <motion.div
                key={g.name}
                whileTap={{ scale: 0.96 }}
                transition={LUXURY_SPRING}
                onClick={() => openGenre(g.query)}
                className={`h-32 sm:h-36 rounded-2xl p-3 sm:p-4 bg-gradient-to-br ${g.gradient} border border-white/20 cursor-pointer shadow-lg relative overflow-hidden flex flex-col justify-between group select-none`}
              >
                <div className="z-10 relative">
                  <span className="text-sm font-black text-white leading-tight drop-shadow-md block">
                    {g.name}
                  </span>
                  <span className="text-[10px] font-bold text-white/80 mt-1 block">
                    {g.count > 0 ? (isRTL ? `${g.count} مسار` : `${g.count} tracks`) : (isRTL ? 'استكشف الآن' : 'Explore')}
                  </span>
                </div>

                {/* 3D Tilted Artwork Cascade in Bottom Corner */}
                <div className="absolute -bottom-2 -end-2 w-24 h-24 pointer-events-none transform rotate-12 group-hover:scale-105 transition-transform duration-300 ease-out">
                  {g.covers[0] && (
                    <div className="absolute top-0 end-0 w-14 h-14 rounded-xl overflow-hidden shadow-2xl border border-white/20 z-30">
                      <img src={g.covers[0]} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    </div>
                  )}
                  {g.covers[1] && (
                    <div className="absolute top-2.5 end-4 w-12 h-12 rounded-xl overflow-hidden shadow-xl border border-white/15 opacity-80 z-20">
                      <img src={g.covers[1]} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    </div>
                  )}
                  {g.covers[2] && (
                    <div className="absolute top-5 end-8 w-10 h-10 rounded-xl overflow-hidden shadow-lg border border-white/10 opacity-60 z-10">
                      <img src={g.covers[2]} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    </div>
                  )}
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      )}

      {/* State 2: Loading State */}
      {isLoading && (
        <div className="py-20 flex flex-col items-center justify-center space-y-4">
          <div className="w-10 h-10 rounded-full border-3 border-[#1DB954]/20 border-t-[#1DB954] animate-spin" />
          <p className="text-xs text-zinc-400 font-medium">
            {isRTL ? 'جاري استخراج المسارات الكاملة...' : 'Resolving full tracks...'}
          </p>
        </div>
      )}

      {/* State 3: Search Results */}
      {!isLoading && query.trim() && (
        <div className="max-w-5xl mx-auto space-y-8">
          {results.songs.length === 0 && results.artists.length === 0 && (
            <div className="py-20 text-center text-zinc-500 text-sm font-medium">
              {t.noTracksFound}
            </div>
          )}

          {/* Top Result Banner */}
          {results.topResult && activeCategory === 'all' && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={LUXURY_SPRING}
              className="space-y-3"
            >
              <h3 className="text-sm font-bold text-zinc-400 uppercase tracking-wider">
                {isRTL ? 'أفضل نتيجة' : 'Top Result'}
              </h3>
              <motion.div
                whileTap={{ scale: 0.98 }}
                whileHover={{ scale: 1.005 }}
                transition={LUXURY_SPRING}
                onClick={() => handlePlaySong(results.topResult!)}
                className="p-3.5 sm:p-5 rounded-2xl bg-gradient-to-br from-white/[0.08] to-white/[0.02] border border-white/[0.1] hover:bg-white/[0.1] transition-colors cursor-pointer flex items-center justify-between gap-3 sm:gap-4 group min-w-0"
              >
                <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
                  <div className="relative flex-shrink-0">
                    <OptimizedImage
                      src={results.topResult.coverUrl || results.topResult.artworkUrl}
                      alt={results.topResult.title}
                      size="card"
                      containerClassName="w-14 h-14 sm:w-20 sm:h-20 rounded-xl sm:rounded-2xl shadow-xl flex-shrink-0"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/40 rounded-xl sm:rounded-2xl opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                      <Play className="w-6 h-6 text-white fill-current translate-x-0.5" />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 mb-1">
                      <span className="text-[9px] sm:text-[10px] px-2 py-0.5 rounded-full font-bold bg-[#1DB954]/15 text-[#1DB954] border border-[#1DB954]/30 flex items-center gap-1 shrink-0">
                        <CheckCircle2 className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                        {results.topResult.source === 'local'
                          ? (isRTL ? 'استوديو • كامل' : 'Studio Master')
                          : (isRTL ? 'بث سحابي • HD' : 'Cloud Stream')}
                      </span>
                    </div>
                    <h2 className="text-sm sm:text-xl font-black text-white truncate group-hover:text-[#1DB954] transition-colors leading-tight">
                      {results.topResult.title}
                    </h2>
                    <p className="text-xs sm:text-sm text-zinc-300 font-medium truncate mt-0.5">
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          if (results.topResult?.artist) openArtist(results.topResult.artist);
                        }}
                        className="hover:text-white hover:underline cursor-pointer"
                      >
                        {results.topResult.artist}
                      </span>
                      {results.topResult.album && (
                        <>
                          {' • '}
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              if (results.topResult?.album) openAlbum(results.topResult.album, results.topResult.artist);
                            }}
                            className="hover:text-white hover:underline cursor-pointer"
                          >
                            {results.topResult.album}
                          </span>
                        </>
                      )}
                    </p>
                    <span className="text-[10px] sm:text-xs text-zinc-400 font-mono mt-0.5 inline-block">
                      {formatDuration(results.topResult.duration)}
                    </span>
                  </div>
                </div>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handlePlaySong(results.topResult!);
                  }}
                  className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black flex items-center justify-center shadow-lg shadow-black/40 hover:scale-105 active:scale-95 transition-colors cursor-pointer shrink-0"
                  aria-label="Play song"
                >
                  {currentTrack?.id === results.topResult.id && isPlaying ? (
                    <Pause className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
                  ) : currentTrack?.id === results.topResult.id && playbackState === 'buffering' ? (
                    <Loader2 className="w-4 h-4 sm:w-5 sm:h-5 animate-spin text-black" />
                  ) : (
                    <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current translate-x-0.5" />
                  )}
                </button>
              </motion.div>
            </motion.div>
          )}

          {/* Artists Row */}
          {results.artists.length > 0 && (activeCategory === 'all' || activeCategory === 'artists') && (
            <div className="space-y-3">
              <h3 className="text-lg font-black text-white">
                {isRTL ? 'الفنانون' : 'Artists'}
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                {results.artists.map((art) => {
                  const artistSongCount = tracks.filter((t) => t.artist.toLowerCase().includes(art.name.toLowerCase())).length;
                  const subtitle = artistSongCount > 0
                    ? (isRTL ? `${artistSongCount} مسار في مكتبتك` : `${artistSongCount} songs in library`)
                    : (art.listeners || (isRTL ? 'فنان عالمي' : 'Artist'));

                  return (
                    <div
                      key={art.id}
                      onClick={() => openArtist(art.name)}
                      className="p-4 rounded-2xl apple-glass-card hover:bg-white/[0.08] border border-white/[0.08] hover:border-white/20 flex flex-col items-center text-center cursor-pointer transition-[color,background-color,border-color,transform] hover:scale-[1.03] active:scale-[0.98] group apple-spring"
                    >
                      <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-full p-[2px] bg-[#242424] border border-white/10 group-hover:border-[#1DB954] group-hover:scale-105 transition-transform duration-300 shadow-md mb-3">
                        <div className="w-full h-full rounded-full overflow-hidden bg-black/60">
                          <OptimizedImage
                            src={art.avatarUrl}
                            alt={art.name}
                            size="thumb"
                            containerClassName="w-full h-full"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      </div>
                      <h4 className="text-xs sm:text-sm font-bold text-white w-full px-1 break-words line-clamp-2 leading-snug group-hover:text-[#1DB954] transition-colors" dir="auto">
                        {art.name}
                      </h4>
                      <span className="text-[11px] font-medium text-zinc-400 mt-1 line-clamp-1">
                        {subtitle}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Songs List */}
          {results.songs.length > 0 && (activeCategory === 'all' || activeCategory === 'songs') && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-black text-white">
                  {isRTL ? 'الأغاني (مسارات كاملة)' : 'Songs (Full Length)'}
                </h3>
                <span className="text-xs text-zinc-400 font-mono">
                  {results.songs.length} {isRTL ? 'مسار' : 'tracks'}
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                {results.songs.slice(0, visibleSongCount).map((trk) => (
                  <MobileTrackRow
                    key={trk.id}
                    track={trk}
                    onPlayTrack={handlePlaySong}
                    onOpenActionSheet={setActionSheetTrack}
                  />
                ))}
                {results.songs.length > visibleSongCount && (
                  <button
                    onClick={() => setVisibleSongCount((prev) => prev + 50)}
                    className="w-full py-3 mt-2 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] text-xs font-bold text-zinc-300 transition-colors cursor-pointer"
                  >
                    {isRTL
                      ? `عرض المزيد (${results.songs.length - visibleSongCount} مسار إضافي)`
                      : `Load More (${results.songs.length - visibleSongCount} remaining)`}
                  </button>
                )}
              </div>
            </div>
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
