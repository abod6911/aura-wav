import { TrackActionSheet } from './TrackActionSheet';
import { MobileTrackRow } from '../common/MobileTrackRow';
import { PlaylistsView } from '../PlaylistsView';
import { triggerHaptic } from '../../utils/haptics';
import { fisherYatesShuffle } from '../../utils/shuffle';
import React, { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual';
import { usePlayerStore } from '../../store/usePlayerStore';
import { isCloudConfigured } from '../../lib/supabase';
import { Track } from '../../types';
import {
  Search,
  FolderOpen,
  Heart,
  Music,
  X,
  Play,
  Pause,
  MoreHorizontal,
  Radio,
  ListPlus,
  ListMusic,
  Plus,
  Shuffle,
  Clock,
  Mic2,
  CheckCircle2,
  Check,
  ArrowUp,
  ListEnd,
  Pencil,
  Download,
  AlertCircle,
  UploadCloud,
  Trash2,
  Users,
  Disc3,
  Loader2,
  Pin,
  LayoutGrid,
  List,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
} from 'lucide-react';
import { getAllArtists, getAllAlbums } from '../../utils/catalogSelectors';
import {
  generateAuraFlowSmartMix,
  generateDailyMixes,
  generateOnRepeatMix,
  generateRediscoverMix,
  SmartMix,
} from '../../utils/mixEngine';
import { formatTime } from '../player/TimelineSlider';
import { motion } from 'framer-motion';
import { OptimizedImage } from '../common/OptimizedImage';
import { useTranslation } from '../../i18n/useTranslation';

interface TrackListProps {
  onOpenImport: () => void;
}

type SortOption = 'number' | 'title' | 'artist' | 'duration' | 'most_played';

export type RangeOption = 'all' | '1-100' | '101-250' | '251-500' | '501-1000' | '1001-1750';

export const TRACKLIST_VIRTUALIZATION_CONFIG = {
  desktopRowHeight: 72,
  desktopOverscan: 8,
  mobileRowHeight: 58,
  mobileOverscan: 10,
} as const;

export const VirtualizedDesktopTrackList: React.FC<{
  tracks: Track[];
  onContextMenu: (track: Track, clientX?: number, clientY?: number) => void;
  getScrollElement?: () => HTMLElement | null;
}> = React.memo(({ tracks, onContextMenu, getScrollElement }) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  const resolveScrollEl = useCallback(() => {
    if (getScrollElement) return getScrollElement();
    return typeof document !== 'undefined' ? (document.querySelector('main') as HTMLElement | null) : null;
  }, [getScrollElement]);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    const scrollEl = resolveScrollEl();
    if (!listEl || !scrollEl) return;

    const measure = () => {
      const offset = listEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
      const nextMargin = Math.max(0, Math.round(offset));
      setScrollMargin((prev) => (prev !== nextMargin ? nextMargin : prev));
    };
    measure();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(scrollEl);
    }
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [tracks.length, resolveScrollEl]);

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: resolveScrollEl,
    estimateSize: () => TRACKLIST_VIRTUALIZATION_CONFIG.desktopRowHeight,
    overscan: TRACKLIST_VIRTUALIZATION_CONFIG.desktopOverscan,
    scrollMargin,
    initialRect: { width: 1024, height: 800 },
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={listRef}
      data-testid="virtualized-desktop-tracklist"
      className="relative w-full pt-1"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualItems.map((virtualRow) => {
        const track = tracks[virtualRow.index];
        if (!track) return null;
        return (
          <div
            key={track.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 left-0 w-full"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
            }}
          >
            <TrackTableRow
              track={track}
              index={virtualRow.index}
              contextList={tracks}
              onContextMenu={onContextMenu}
            />
          </div>
        );
      })}
    </div>
  );
});
VirtualizedDesktopTrackList.displayName = 'VirtualizedDesktopTrackList';

export const VirtualizedMobileTrackList: React.FC<{
  tracks: Track[];
  onOpenActionSheet: (track: Track) => void;
}> = React.memo(({ tracks, onOpenActionSheet }) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || typeof window === 'undefined') return;
    const measure = () => {
      const offset = listEl.getBoundingClientRect().top + (window.scrollY || 0);
      const nextMargin = Math.max(0, Math.round(offset));
      setScrollMargin((prev) => (prev !== nextMargin ? nextMargin : prev));
    };
    measure();
    window.addEventListener('resize', measure, { passive: true });
    return () => window.removeEventListener('resize', measure);
  }, [tracks.length]);

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useWindowVirtualizer({
    count: tracks.length,
    estimateSize: () => TRACKLIST_VIRTUALIZATION_CONFIG.mobileRowHeight,
    overscan: TRACKLIST_VIRTUALIZATION_CONFIG.mobileOverscan,
    scrollMargin,
    initialRect: { width: 390, height: 844 },
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      ref={listRef}
      data-testid="virtualized-mobile-tracklist"
      className="relative w-full"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualItems.map((virtualRow) => {
        const track = tracks[virtualRow.index];
        if (!track) return null;
        return (
          <div
            key={track.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 left-0 w-full pb-1"
            style={{
              transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
            }}
          >
            <MobileTrackRow
              track={track}
              index={virtualRow.index}
              showIndex={true}
              contextList={tracks}
              onOpenActionSheet={onOpenActionSheet}
            />
          </div>
        );
      })}
    </div>
  );
});
VirtualizedMobileTrackList.displayName = 'VirtualizedMobileTrackList';

export const TrackList: React.FC<TrackListProps> = ({ onOpenImport }) => {
  const { t, isRTL, dir } = useTranslation();
  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(() => (rawTracks.length > 0 ? rawTracks : catalogTracks), [rawTracks, catalogTracks]);
  const searchQuery = usePlayerStore((state) => state.searchQuery);
  const setSearchQuery = usePlayerStore((state) => state.setSearchQuery);
  const favorites = usePlayerStore((state) => state.favorites);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const savedFolderName = usePlayerStore((state) => state.savedFolderName);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const downloadingTrackIds = usePlayerStore((state) => state.downloadingTrackIds);
  const downloadAllProgress = usePlayerStore((state) => state.downloadAllProgress);
  const storageStats = usePlayerStore((state) => state.storageStats);
  const downloadTrackForOffline = usePlayerStore((state) => state.downloadTrackForOffline);
  const downloadTracksForOffline = usePlayerStore((state) => state.downloadTracksForOffline);
  const downloadFavoritesOffline = usePlayerStore((state) => state.downloadFavoritesOffline);
  const setCloudUploaderOpen = usePlayerStore((state) => state.setCloudUploaderOpen);
  const playlists = usePlayerStore((state) => state.playlists);
  const createPlaylist = usePlayerStore((state) => state.createPlaylist);
  const addToast = usePlayerStore((state) => state.addToast);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);
  const openSmartMix = usePlayerStore((state) => state.openSmartMix);
  const currentUser = usePlayerStore((state) => state.currentUser);
  const history = usePlayerStore((state) => state.history);
  const playStatsMap = usePlayerStore((state) => state.playStatsMap);
  const unavailableTrackIds = usePlayerStore((state) => state.unavailableTrackIds);

  const [libraryTab, setLibraryTab] = useState<'folders' | 'tracks' | 'playlists' | 'artists' | 'albums' | 'downloaded'>('folders');
  const [libraryViewMode, setLibraryViewMode] = useState<'grid' | 'list'>('list');
  const [librarySortMode, setLibrarySortMode] = useState<'recents' | 'alpha' | 'count'>('recents');
  const [isLibrarySearchOpen, setIsLibrarySearchOpen] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<'all' | 'offline'>('all');
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; track: Track } | null>(null);
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const mobileArtists = useMemo(() => {
    return (libraryTab === 'artists' || libraryTab === 'folders') ? getAllArtists(tracks) : [];
  }, [tracks, libraryTab]);

  const mobileAlbums = useMemo(() => {
    return libraryTab === 'albums' ? getAllAlbums(tracks) : [];
  }, [tracks, libraryTab]);

  const librarySmartMixes = useMemo<SmartMix[]>(() => {
    if (tracks.length === 0) return [];
    const list: SmartMix[] = [];
    const daily = generateDailyMixes(tracks, favorites, playStatsMap);
    const onRepeat = generateOnRepeatMix(tracks, playStatsMap, favorites, history);
    const auraFlow = generateAuraFlowSmartMix(tracks, favorites, playStatsMap, history, unavailableTrackIds, isRTL);
    const rediscover = generateRediscoverMix(tracks, playStatsMap, history);
    if (auraFlow.tracks.length > 0) list.push(auraFlow);
    if (daily.length > 0) list.push(...daily.slice(0, 2));
    if (onRepeat && onRepeat.tracks.length > 0) list.push(onRepeat);
    if (rediscover && rediscover.tracks.length > 0) list.push(rediscover);
    return list;
  }, [tracks, favorites, playStatsMap, history, unavailableTrackIds, isRTL]);

  const handleCreatePlaylist = async () => {
    const defaultName = isRTL ? `قائمة تشغيل رقم ${playlists.length + 1}` : `My Playlist #${playlists.length + 1}`;
    const name = window.prompt(isRTL ? 'اسم قائمة التشغيل الجديدة:' : 'New playlist name:', defaultName);
    if (name && name.trim()) {
      await createPlaylist(name.trim());
      addToast(isRTL ? `تم إنشاء قائمة "${name.trim()}"` : `Created playlist "${name.trim()}"`, undefined, 'success');
      setSelectedFolderId(null);
      setLibraryTab('playlists');
    }
  };

  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = () => setContextMenu(null);
    window.addEventListener('click', handleClose);
    const scrollTarget: EventTarget = isMobileViewport ? window : (document.querySelector('main') || window);
    scrollTarget.addEventListener('scroll', handleClose, { passive: true });
    return () => {
      window.removeEventListener('click', handleClose);
      scrollTarget.removeEventListener('scroll', handleClose);
    };
  }, [contextMenu, isMobileViewport]);

  const handleContextMenu = useCallback((track: Track, clientX?: number, clientY?: number) => {
    if (window.innerWidth < 768 || clientX === undefined) {
      triggerHaptic('light');
      setActionSheetTrack(track);
      setContextMenu(null);
      return;
    }
    const menuWidth = 240;
    const menuHeight = 320;
    let x = clientX;
    let y = clientY || 0;
    
    // Smart Positioning: flip upward if near bottom edge
    if (y + menuHeight > window.innerHeight) {
      y = Math.max(16, y - menuHeight);
    }
    // Flip leftward or clamp if near right edge
    if (x + menuWidth > window.innerWidth) {
      x = Math.max(16, window.innerWidth - menuWidth - 16);
    }
    
    setContextMenu({ x: Math.max(16, x), y: Math.max(16, y), track });
  }, []);



  const savedOfflineCount = useMemo(() => {
    return tracks.filter((t) => !!(t.blob || t.file || downloadedTrackIds.includes(t.id))).length;
  }, [tracks, downloadedTrackIds]);

  const localTracks = useMemo(() => {
    return tracks.filter((t) => t.source === 'local' || Boolean(t.file));
  }, [tracks]);

  // Spotify-authentic Your Library: Liked Songs, User Playlists, All Songs, Offline, Smart Mixes & Local Folder
  const ownerDisplayName = currentUser?.name || 'AURA.WAV';
  const libraryFolders = useMemo(() => {
    const offlineTracksList = tracks.filter((t) => !!(t.blob || t.file || downloadedTrackIds.includes(t.id)));
    const list: Array<{
      id: string;
      title: string;
      subtitle: string;
      count: number;
      covers: string[];
      kind: 'all' | 'liked' | 'offline' | 'local' | 'playlist' | 'mix';
      pinned?: boolean;
      tracksSample: Track[];
      smartMix?: SmartMix;
    }> = [
      {
        id: 'liked',
        title: isRTL ? 'الأغاني المفضلة' : 'Liked Songs',
        subtitle: isRTL ? `قائمة تشغيل • ${ownerDisplayName} • ${favorites.length}` : `Playlist • ${ownerDisplayName} • ${favorites.length}`,
        count: favorites.length,
        covers: tracks.filter((t) => favorites.includes(t.id)).slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'liked',
        pinned: true,
        tracksSample: tracks.filter((t) => favorites.includes(t.id)),
      },
      {
        id: 'all-tracks',
        title: isRTL ? 'كل الأغاني' : 'All Songs',
        subtitle: isRTL ? `المكتبة • ${tracks.length} أغنية` : `Library • ${tracks.length} songs`,
        count: tracks.length,
        covers: tracks.slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'all',
        pinned: true,
        tracksSample: tracks,
      },
    ];

    playlists.forEach((pl, idx) => {
      const plTracks = pl.trackIds
        .map((id) => tracks.find((t) => t.id === id))
        .filter((t): t is Track => Boolean(t));
      list.push({
        id: `playlist:${pl.id}`,
        title: pl.name,
        subtitle: isRTL ? `قائمة تشغيل • ${ownerDisplayName}` : `Playlist • ${ownerDisplayName}`,
        count: pl.trackIds.length,
        covers: plTracks.slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'playlist',
        pinned: idx === 0,
        tracksSample: plTracks,
      });
    });

    librarySmartMixes.forEach((mix) => {
      list.push({
        id: `mix:${mix.id}`,
        title: mix.title,
        subtitle: isRTL ? `قائمة تشغيل • مُعدّة لـ ${ownerDisplayName}` : `Playlist • Made for ${ownerDisplayName}`,
        count: mix.tracks.length,
        covers: mix.collageCovers?.length ? mix.collageCovers : mix.tracks.slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'mix',
        tracksSample: mix.tracks,
        smartMix: mix,
      });
    });

    if (offlineTracksList.length > 0) {
      list.push({
        id: 'offline',
        title: isRTL ? 'المحمّلة أوفلاين' : 'Downloaded Offline',
        subtitle: isRTL ? `محفوظة • ${offlineTracksList.length} أغنية` : `Saved • ${offlineTracksList.length} songs`,
        count: offlineTracksList.length,
        covers: offlineTracksList.slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'offline',
        tracksSample: offlineTracksList,
      });
    }

    if (localTracks.length > 0 && savedFolderName) {
      list.push({
        id: 'local',
        title: savedFolderName,
        subtitle: isRTL ? `مجلد محلي • ${localTracks.length} أغنية` : `Local Folder • ${localTracks.length} songs`,
        count: localTracks.length,
        covers: localTracks.slice(0, 4).map((t) => t.artworkUrl || './logo.svg'),
        kind: 'local',
        tracksSample: localTracks,
      });
    }

    return list;
  }, [tracks, favorites, downloadedTrackIds, localTracks, savedFolderName, playlists, librarySmartMixes, ownerDisplayName, isRTL]);

  const activeFolderInfo = useMemo(() => {
    if (!selectedFolderId) return null;
    return libraryFolders.find((f) => f.id === selectedFolderId) || null;
  }, [libraryFolders, selectedFolderId]);

  // Filter tracks
  const filtered = useMemo(() => {
    let list = [...tracks];

    if (selectedFolderId === 'liked') {
      list = list.filter((t) => favorites.includes(t.id));
    } else if (selectedFolderId === 'offline') {
      list = list.filter((t) => !!(t.blob || t.file || downloadedTrackIds.includes(t.id)));
    } else if (selectedFolderId === 'local') {
      list = list.filter((t) => t.source === 'local' || Boolean(t.file));
    } else if (selectedFolderId?.startsWith('playlist:')) {
      const plId = selectedFolderId.slice('playlist:'.length);
      const pl = playlists.find((p) => p.id === plId);
      const idOrder = new Map((pl?.trackIds || []).map((id, idx) => [id, idx]));
      list = list
        .filter((t) => idOrder.has(t.id))
        .sort((a, b) => (idOrder.get(a.id) ?? 0) - (idOrder.get(b.id) ?? 0));
    }

    // Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          t.album.toLowerCase().includes(q) ||
          (t.trackNumber && String(t.trackNumber).includes(q))
      );
    }

    // Mobile Downloaded sub-tab filter
    if (activeFilter === 'offline') {
      list = list.filter((t) => !!(t.blob || t.file || downloadedTrackIds.includes(t.id)));
    }

    // Default canonical order by trackNumber (unless preserving playlist order)
    if (!selectedFolderId?.startsWith('playlist:')) {
      list.sort((a, b) => {
        const numA = a.trackNumber || 9999;
        const numB = b.trackNumber || 9999;
        return numA - numB;
      });
    }

    return list;
  }, [tracks, searchQuery, activeFilter, downloadedTrackIds, selectedFolderId, favorites, playlists]);

  // Songs NOT yet downloaded on device (ready to save for offline anytime listening)
  const unsavedTracks = useMemo(() => {
    if (activeFilter !== 'offline') return [];
    let list = tracks.filter((t) => !(t.blob || t.file || downloadedTrackIds.includes(t.id)));
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [tracks, activeFilter, downloadedTrackIds, searchQuery]);

  // Scroll-to-top threshold toggle (zero per-frame scrollTop React state updates)
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const checkScrollThreshold = () => {
      const mainEl = document.querySelector('main');
      const st = isMobileViewport ? (window.scrollY || 0) : (mainEl?.scrollTop || 0);
      const nextShow = st > 350;
      setShowScrollTop((prev) => (prev !== nextShow ? nextShow : prev));
    };
    const scrollTarget: EventTarget = isMobileViewport ? window : (document.querySelector('main') || window);
    scrollTarget.addEventListener('scroll', checkScrollThreshold, { passive: true });
    return () => scrollTarget.removeEventListener('scroll', checkScrollThreshold);
  }, [isMobileViewport]);

  // Handle Play All
  const handlePlayAll = useCallback(() => {
    if (filtered.length > 0) {
      playTrack(filtered[0], filtered);
    }
  }, [filtered, playTrack]);

  // Handle Shuffle Play
  const handleShufflePlay = useCallback(() => {
    if (filtered.length > 0) {
      const shuffled = fisherYatesShuffle(filtered);
      playTrack(shuffled[0], shuffled);
    }
  }, [filtered, playTrack]);

  // Total duration calculation
  const totalSeconds = useMemo(() => {
    return tracks.reduce((acc, t) => acc + (t.duration || 0), 0);
  }, [tracks]);

  const formattedTotalTime = useMemo(() => {
    const hours = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    return hours > 0 ? `${hours} ساعة و ${mins} دقيقة` : `${mins} دقيقة`;
  }, [totalSeconds]);

  // 4 covers mosaic for hero banner
  const heroCovers = useMemo(() => {
    return tracks.slice(0, 4).map((t) => t.artworkUrl || './logo.svg');
  }, [tracks]);

  // Featured tracks for Apple Music / Spotify style editorial shelf
  const featuredTracks = useMemo(() => {
    if (tracks.length === 0) return [];
    const favs = tracks.filter((t) => favorites.includes(t.id));
    if (favs.length >= 6) return favs.slice(0, 6);
    const remaining = tracks.filter((t) => !favorites.includes(t.id));
    return [...favs, ...remaining].slice(0, 6);
  }, [tracks, favorites]);

  return (
    <div className="space-y-3 sm:space-y-4 pb-4 md:pb-16 w-full select-none overflow-x-hidden pt-0.5 sm:pt-2">
      {/* Spotify "Your Library" Filter Pills & Sub-Header Controls (Matches Spotify Mobile) */}
      {!selectedFolderId && (
        <div className="space-y-3">
          {/* Desktop Title Row */}
          <div className="hidden sm:flex items-center justify-between gap-3">
            <h1 className="text-2xl font-black text-white truncate">
              {isRTL ? 'مكتبتك' : 'Your Library'}
            </h1>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenImport}
                className="w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                title={isRTL ? 'استيراد مجلد من جهازك' : 'Import local folder'}
                aria-label="Import folder"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleCreatePlaylist}
                className="w-9 h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-white flex items-center justify-center transition-colors cursor-pointer"
                title={isRTL ? 'إنشاء قائمة تشغيل' : 'Create playlist'}
                aria-label="Create playlist"
              >
                <Plus className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Filter Pills Row: Playlists | Artists | Albums | All Songs | Downloaded */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5">
            {([
              { id: 'playlists' as const, label: isRTL ? 'قوائم التشغيل' : 'Playlists' },
              { id: 'artists' as const, label: isRTL ? 'الفنانون' : 'Artists' },
              { id: 'albums' as const, label: isRTL ? 'الألبومات' : 'Albums' },
              { id: 'tracks' as const, label: isRTL ? 'كل الأغاني' : 'All Songs' },
              ...(savedOfflineCount > 0 ? [{ id: 'downloaded' as const, label: isRTL ? 'المحمّلة' : 'Downloaded' }] : []),
            ]).map((pill) => {
              const isActive = libraryTab === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    if (pill.id === 'tracks') {
                      setSelectedFolderId('all-tracks');
                      setActiveFilter('all');
                      return;
                    }
                    if (pill.id === 'downloaded') {
                      setSelectedFolderId('offline');
                      setActiveFilter('offline');
                      return;
                    }
                    setLibraryTab(isActive ? 'folders' : pill.id);
                  }}
                  className={`h-8 px-3.5 rounded-full text-[13px] font-semibold shrink-0 transition-colors cursor-pointer touch-manipulation ${
                    isActive
                      ? 'bg-[#1DB954] text-black font-bold'
                      : 'bg-[#232328] text-white/90 hover:bg-[#2C2C32]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          {/* Sub-Header Row: Sort ("Recents") on Start + Search / Create / Grid-List Toggle on End */}
          {libraryTab === 'folders' && (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setLibrarySortMode((m) => (m === 'recents' ? 'alpha' : m === 'alpha' ? 'count' : 'recents'));
                }}
                className="flex items-center gap-1.5 text-[13px] font-semibold text-white/90 hover:text-white cursor-pointer py-1 touch-manipulation"
              >
                <ArrowUpDown className="w-3.5 h-3.5 text-white/80" />
                <span>
                  {librarySortMode === 'recents'
                    ? (isRTL ? 'الأحدث' : 'Recents')
                    : librarySortMode === 'alpha'
                    ? (isRTL ? 'أبجدي' : 'Alphabetical')
                    : (isRTL ? 'الأكثر أغاني' : 'Most tracks')}
                </span>
              </button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setIsLibrarySearchOpen((v) => {
                      if (v) setSearchQuery('');
                      return !v;
                    });
                  }}
                  className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                    isLibrarySearchOpen ? 'text-[#1DB954] bg-white/[0.08]' : 'text-white/80 hover:text-white'
                  }`}
                  aria-label="Search library"
                >
                  <Search className="w-4.5 h-4.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCreatePlaylist}
                  className="sm:hidden w-9 h-9 rounded-full flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
                  aria-label="Create playlist"
                >
                  <Plus className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setLibraryViewMode((m) => (m === 'grid' ? 'list' : 'grid'));
                  }}
                  className="w-9 h-9 rounded-full flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
                  title={libraryViewMode === 'grid' ? (isRTL ? 'عرض كقائمة' : 'List view') : (isRTL ? 'عرض كشبكة' : 'Grid view')}
                  aria-label="Toggle view"
                >
                  {libraryViewMode === 'grid' ? <List className="w-4.5 h-4.5" /> : <LayoutGrid className="w-4.5 h-4.5" />}
                </button>
              </div>
            </div>
          )}

          {/* Expandable Inline Search Bar (Only shown when user taps Search icon) */}
          {libraryTab === 'folders' && isLibrarySearchOpen && (
            <div className="relative w-full sm:max-w-sm">
              <Search className="w-4 h-4 text-zinc-400 absolute start-3.5 top-2.5 pointer-events-none" />
              <input
                id="library-search-input"
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoFocus
                placeholder={isRTL ? 'ابحث في قوائمك أو مكتبتك...' : 'Find in Your Library'}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ fontSize: '16px' }}
                className="w-full h-9 bg-[#232328] focus:bg-[#2A2A30] rounded-lg py-1.5 ps-10 pe-9 text-sm text-white placeholder-zinc-400 focus:outline-none transition-colors [-webkit-appearance:none] [appearance:none] [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute end-3 top-2.5 text-zinc-400 hover:text-white cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {libraryTab === 'playlists' && !selectedFolderId ? (
        <PlaylistsView />
      ) : libraryTab === 'artists' && !selectedFolderId ? (
        <div className="space-y-1">
          {mobileArtists.map((artist) => (
            <div
              key={artist.name}
              onClick={() => openArtist(artist.name)}
              className="flex items-center gap-3.5 py-2 px-1 rounded-lg hover:bg-white/[0.05] active:bg-white/[0.09] transition-colors cursor-pointer select-none"
            >
              <div className="w-16 h-16 rounded-full overflow-hidden bg-[#232328] shrink-0">
                <img
                  src={artist.artworkUrl}
                  alt={artist.name}
                  loading="lazy"
                  className="w-full h-full object-cover aspect-square"
                />
              </div>
              <div className="min-w-0 flex-1 text-start">
                <h4 className="text-[15px] font-semibold text-white truncate" dir="auto">
                  {artist.name}
                </h4>
                <p className="text-[13px] text-[#A7A7A7] mt-0.5 truncate">
                  {isRTL ? `فنان • ${artist.trackCount} أغنية` : `Artist • ${artist.trackCount} songs`}
                </p>
              </div>
            </div>
          ))}
        </div>
      ) : libraryTab === 'albums' && !selectedFolderId ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {mobileAlbums.map((album) => (
            <div
              key={album.name}
              onClick={() => openAlbum(album.name, album.artist)}
              className="p-2.5 rounded-xl bg-[#16161A] hover:bg-[#202026] transition-colors cursor-pointer flex flex-col select-none"
            >
              <div className="aspect-square w-full rounded-md overflow-hidden mb-2 bg-[#242428]">
                <img
                  src={album.artworkUrl}
                  alt={album.name}
                  loading="lazy"
                  className="w-full h-full object-cover aspect-square"
                />
              </div>
              <h4 className="text-[13px] font-semibold text-white truncate w-full" dir="auto">
                {album.name}
              </h4>
              <p className="text-[12px] text-[#A7A7A7] mt-0.5 truncate w-full">
                {album.artist}
              </p>
            </div>
          ))}
        </div>
      ) : libraryTab === 'folders' && !selectedFolderId ? (
        /* Spotify-Exact Your Library View (Matches User Reference Screenshot #2) */
        <div data-testid="library-folders-view" className="space-y-3">
          {(() => {
            const q = searchQuery.toLowerCase().trim();
            const filteredFolders = libraryFolders.filter((folder) => {
              if (!q) return true;
              return folder.title.toLowerCase().includes(q) || folder.subtitle.toLowerCase().includes(q);
            });

            const sortedFolders = [...filteredFolders].sort((a, b) => {
              if (a.pinned && !b.pinned) return -1;
              if (!a.pinned && b.pinned) return 1;
              if (librarySortMode === 'alpha') return a.title.localeCompare(b.title);
              if (librarySortMode === 'count') return b.count - a.count;
              return 0;
            });

            const handleOpenFolder = (folder: (typeof libraryFolders)[number]) => {
              triggerHaptic('light');
              if (folder.kind === 'mix' && folder.smartMix) {
                openSmartMix(folder.smartMix.id);
                return;
              }
              setSelectedFolderId(folder.id);
              setActiveFilter(folder.kind === 'offline' ? 'offline' : 'all');
            };

            return libraryViewMode === 'list' ? (
              <div className="space-y-0.5">
                {sortedFolders.map((folder) => (
                  <div
                    key={folder.id}
                    data-testid={`library-folder-${folder.id}`}
                    onClick={() => handleOpenFolder(folder)}
                    className="group flex items-center gap-3.5 py-2 px-0.5 rounded-lg hover:bg-white/[0.05] active:bg-white/[0.09] transition-colors cursor-pointer select-none"
                  >
                    {folder.kind === 'liked' ? (
                      <div className="w-16 h-16 rounded-[6px] bg-gradient-to-br from-[#450AF5] via-[#674CE6] to-[#B7D8D6] flex items-center justify-center shrink-0">
                        <Heart className="w-7 h-7 text-white fill-white" />
                      </div>
                    ) : folder.kind === 'all' ? (
                      <div className="w-16 h-16 rounded-[6px] bg-gradient-to-br from-[#0F4D2A] to-[#1DB954] flex items-center justify-center shrink-0">
                        <Music className="w-7 h-7 text-white" />
                      </div>
                    ) : folder.kind === 'offline' ? (
                      <div className="w-16 h-16 rounded-[6px] bg-gradient-to-br from-[#0E4A2B] to-[#169B46] flex items-center justify-center shrink-0">
                        <Download className="w-7 h-7 text-white" />
                      </div>
                    ) : folder.kind === 'local' && folder.covers.length === 0 ? (
                      <div className="w-16 h-16 rounded-[6px] bg-[#232328] flex items-center justify-center shrink-0">
                        <FolderOpen className="w-7 h-7 text-[#1DB954]" />
                      </div>
                    ) : folder.covers.length >= 4 ? (
                      <div className="w-16 h-16 rounded-[6px] overflow-hidden shrink-0 grid grid-cols-2 grid-rows-2 bg-[#232328]">
                        {folder.covers.slice(0, 4).map((src, idx) => (
                          <img key={idx} src={src} alt="" loading="lazy" className="w-full h-full object-cover" onError={(e) => { (e.target as HTMLImageElement).src = './logo.svg'; }} />
                        ))}
                      </div>
                    ) : folder.covers.length > 0 ? (
                      <div className="w-16 h-16 rounded-[6px] overflow-hidden shrink-0 bg-[#232328]">
                        <img src={folder.covers[0]} alt="" loading="lazy" className="w-full h-full object-cover" onError={(e) => { (e.target as HTMLImageElement).src = './logo.svg'; }} />
                      </div>
                    ) : (
                      <div className="w-16 h-16 rounded-[6px] bg-[#232328] flex items-center justify-center shrink-0">
                        <ListMusic className="w-7 h-7 text-zinc-400" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1 text-start">
                      <h3 className="text-[15.5px] font-semibold text-white truncate leading-snug" dir="auto">
                        {folder.title}
                      </h3>
                      <p className="text-[13px] text-[#A7A7A7] truncate mt-0.5 flex items-center gap-1.5" dir="auto">
                        {folder.pinned && <Pin className="w-3.5 h-3.5 text-[#1DB954] fill-[#1DB954] shrink-0 rotate-45" />}
                        <span>{folder.subtitle}</span>
                      </p>
                    </div>
                  </div>
                ))}

                {/* Top Artists right inside Spotify Your Library List */}
                {mobileArtists
                  .filter((a) => !q || a.name.toLowerCase().includes(q))
                  .slice(0, 6)
                  .map((artist) => (
                    <div
                      key={`lib-artist-${artist.name}`}
                      onClick={() => {
                        triggerHaptic('light');
                        openArtist(artist.name);
                      }}
                      className="group flex items-center gap-3.5 py-2 px-0.5 rounded-lg hover:bg-white/[0.05] active:bg-white/[0.09] transition-colors cursor-pointer select-none"
                    >
                      <div className="w-16 h-16 rounded-full overflow-hidden shrink-0 bg-[#232328]">
                        <img
                          src={artist.artworkUrl}
                          alt={artist.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1 text-start">
                        <h3 className="text-[15.5px] font-semibold text-white truncate leading-snug" dir="auto">
                          {artist.name}
                        </h3>
                        <p className="text-[13px] text-[#A7A7A7] truncate mt-0.5">
                          {isRTL ? 'فنان' : 'Artist'}
                        </p>
                      </div>
                    </div>
                  ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
                {sortedFolders.map((folder) => (
                  <div
                    key={folder.id}
                    data-testid={`library-folder-${folder.id}`}
                    onClick={() => handleOpenFolder(folder)}
                    className="group p-2.5 rounded-xl hover:bg-white/[0.06] transition-colors duration-200 cursor-pointer select-none flex flex-col"
                  >
                    <div className="relative aspect-square w-full rounded-[6px] overflow-hidden bg-[#232328] mb-2.5">
                      {folder.kind === 'liked' ? (
                        <div className="w-full h-full bg-gradient-to-br from-[#450AF5] via-[#674CE6] to-[#B7D8D6] flex items-center justify-center">
                          <Heart className="w-12 h-12 text-white fill-white" />
                        </div>
                      ) : folder.kind === 'all' ? (
                        <div className="w-full h-full bg-gradient-to-br from-[#0F4D2A] to-[#1DB954] flex items-center justify-center">
                          <Music className="w-12 h-12 text-white" />
                        </div>
                      ) : folder.kind === 'offline' && folder.covers.length === 0 ? (
                        <div className="w-full h-full bg-gradient-to-br from-[#0E4A2B] to-[#169B46] flex items-center justify-center">
                          <Download className="w-12 h-12 text-white" />
                        </div>
                      ) : folder.covers.length >= 4 ? (
                        <div className="w-full h-full grid grid-cols-2 grid-rows-2">
                          {folder.covers.slice(0, 4).map((src, idx) => (
                            <img key={idx} src={src} alt="" loading="lazy" className="w-full h-full object-cover" onError={(e) => { (e.target as HTMLImageElement).src = './logo.svg'; }} />
                          ))}
                        </div>
                      ) : folder.covers.length > 0 ? (
                        <img src={folder.covers[0]} alt={folder.title} loading="lazy" className="w-full h-full object-cover" onError={(e) => { (e.target as HTMLImageElement).src = './logo.svg'; }} />
                      ) : (
                        <div className="w-full h-full bg-[#232328] flex items-center justify-center">
                          {folder.kind === 'local' ? (
                            <FolderOpen className="w-11 h-11 text-[#1DB954]" />
                          ) : (
                            <ListMusic className="w-11 h-11 text-zinc-400" />
                          )}
                        </div>
                      )}

                      {folder.tracksSample.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            triggerHaptic('medium');
                            playTrack(folder.tracksSample[0], folder.tracksSample);
                          }}
                          className="absolute bottom-2 end-2 w-10 h-10 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black flex items-center justify-center shadow-lg opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-[opacity,transform] duration-200 cursor-pointer"
                          aria-label={`Play ${folder.title}`}
                        >
                          <Play className="w-4.5 h-4.5 fill-black translate-x-0.5" />
                        </button>
                      )}
                    </div>

                    <h3 className="text-[14px] font-semibold text-white truncate" dir="auto">
                      {folder.title}
                    </h3>
                    <p className="text-[12px] text-[#A7A7A7] truncate mt-0.5 flex items-center gap-1" dir="auto">
                      {folder.pinned && <Pin className="w-3 h-3 text-[#1DB954] fill-[#1DB954] shrink-0 rotate-45" />}
                      <span>{folder.subtitle}</span>
                    </p>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
      ) : (
        <>
          {/* Back-to-Folders Breadcrumb when inside a Folder */}
          {selectedFolderId && activeFolderInfo && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#18181D] border border-white/[0.08]">
              <button
                type="button"
                data-testid="library-back-to-folders"
                onClick={() => {
                  triggerHaptic('light');
                  setSelectedFolderId(null);
                  setLibraryTab('folders');
                  setActiveFilter('all');
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1DB954] hover:text-white transition-colors cursor-pointer"
              >
                {isRTL ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                <span>{isRTL ? 'العودة لمكتبتك' : 'Your Library'}</span>
              </button>
              <span className="text-xs font-bold text-white truncate" dir="auto">
                {activeFolderInfo.title} ({filtered.length})
              </span>
            </div>
          )}

          {/* 1. Mobile Compact Header */}
          {tracks.length > 0 && (
            <div className="sm:hidden flex items-center justify-between gap-2.5 p-2 rounded-2xl bg-[#16161A] border border-white/[0.06]">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                {activeFolderInfo?.kind === 'liked' ? (
                  <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#450AF5] via-[#5E3AE8] to-[#8E8EE5] flex items-center justify-center flex-shrink-0 shadow-md">
                    <Heart className="w-5 h-5 text-white fill-white" />
                  </div>
                ) : (
                  <div className="w-11 h-11 rounded-xl overflow-hidden shadow-md border border-white/15 flex-shrink-0 grid grid-cols-2 grid-rows-2 bg-[#121218]">
                    {(activeFolderInfo?.covers.length ? activeFolderInfo.covers : heroCovers).map((src, i) => (
                      <img
                        key={i}
                        src={src}
                        alt={`Cover ${i + 1}`}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = './logo.svg';
                        }}
                      />
                    ))}
                  </div>
                )}
                <div className="min-w-0 flex-1 text-start">
                  <h1 className="text-[13px] font-black text-white truncate leading-tight" dir="auto">
                    {activeFolderInfo ? activeFolderInfo.title : (isRTL ? 'مكتبتي' : 'Library')}
                  </h1>
                  <p className="text-[10.5px] text-zinc-400 font-medium truncate mt-0.5 tabular-nums">
                    <span>{filtered.length} {isRTL ? 'مسار' : 'tracks'}</span>
                    <span className="mx-1">•</span>
                    <span>{Math.floor(totalSeconds / 3600)} {isRTL ? 'ساعة' : 'hrs'}</span>
                  </p>
                </div>
              </div>

              {/* Compact Actions */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  className="h-8 px-2.5 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-extrabold text-[11.5px] flex items-center gap-1 shadow-md shadow-black/40 active:scale-95 transition-transform cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-black text-black" />
                  <span>{isRTL ? 'تشغيل' : 'Play'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleShufflePlay}
                  className="w-8 h-8 rounded-full bg-white/[0.08] border border-white/10 text-white flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                  title={isRTL ? 'خلط عشوائي' : 'Shuffle'}
                >
                  <Shuffle className="w-3.5 h-3.5 text-zinc-300" />
                </button>

                <button
                  type="button"
                  onClick={onOpenImport}
                  className="w-8 h-8 rounded-full bg-white/[0.08] border border-white/10 text-white flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                  title={isRTL ? 'تغيير المجلد' : 'Change folder'}
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#1DB954]" />
                </button>
              </div>
            </div>
          )}

      {/* Grand Editorial Hero Banner (Desktop: sm:block hidden) */}
      {tracks.length > 0 ? (
        <div className="hidden sm:block relative overflow-hidden rounded-2xl sm:rounded-3xl p-4 sm:p-6 md:p-8 apple-glass-card shadow-[0_20px_60px_rgba(0,0,0,0.7)] transform-gpu">
          {/* Subtle Ambient Glow */}
          <div
            className="absolute -top-20 -right-20 w-96 h-96 rounded-full pointer-events-none transform-gpu"
            style={{ background: 'radial-gradient(circle, rgba(29,185,84,0.12) 0%, transparent 70%)' }}
          />
          <div
            className="absolute -bottom-20 -left-20 w-96 h-96 rounded-full pointer-events-none transform-gpu"
            style={{ background: 'radial-gradient(circle, rgba(147,51,234,0.14) 0%, transparent 70%)' }}
          />

          <div className="relative z-10 flex flex-col md:flex-row items-stretch md:items-end gap-3.5 sm:gap-6 md:gap-8">
            {/* Top row on mobile: Cover + Info side-by-side */}
            <div className="flex items-center md:items-end gap-3.5 sm:gap-6 md:gap-8 flex-1 min-w-0">
              {activeFolderInfo?.kind === 'liked' ? (
                <div className="w-20 h-20 sm:w-36 sm:h-36 md:w-52 md:h-52 rounded-xl sm:rounded-2xl bg-gradient-to-br from-[#450AF5] via-[#5E3AE8] to-[#8E8EE5] flex items-center justify-center flex-shrink-0 shadow-[0_16px_40px_rgba(0,0,0,0.8)]">
                  <Heart className="w-12 h-12 sm:w-16 sm:h-16 md:w-20 md:h-20 text-white fill-white" />
                </div>
              ) : (
                <div className="w-20 h-20 sm:w-36 sm:h-36 md:w-52 md:h-52 rounded-xl sm:rounded-2xl overflow-hidden shadow-[0_16px_40px_rgba(0,0,0,0.8)] border border-white/15 flex-shrink-0 grid grid-cols-2 grid-rows-2 bg-[#121218]">
                  {(activeFolderInfo?.covers.length ? activeFolderInfo.covers : heroCovers).map((src, i) => (
                    <img
                      key={i}
                      src={src}
                      alt={`Cover ${i + 1}`}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = './logo.svg';
                      }}
                    />
                  ))}
                </div>
              )}

              {/* Playlist Editorial Metadata */}
              <div className="flex-1 text-start space-y-1 sm:space-y-3 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 sm:px-3 sm:py-1 rounded-full bg-white/[0.06] border border-white/[0.1] text-zinc-300 text-[10px] sm:text-xs font-semibold">
                    {activeFolderInfo?.kind === 'liked' ? (
                      <Heart className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#1DB954] fill-[#1DB954]" />
                    ) : (
                      <ListMusic className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#1DB954]" />
                    )}
                    <span>{activeFolderInfo ? activeFolderInfo.subtitle : (savedFolderName || 'Spotify Library')}</span>
                  </div>

                  <button
                    onClick={onOpenImport}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 sm:px-3 sm:py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-zinc-300 hover:text-white text-[10px] sm:text-xs font-semibold transition-[color,background-color,border-color,transform] active:scale-95 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>تغيير</span>
                  </button>
                </div>

                <h1 className="text-xl sm:text-3xl md:text-5xl font-black text-white drop-shadow-md truncate" dir="auto">
                  {activeFolderInfo ? activeFolderInfo.title : 'مكتبتي الموسيقية'}
                </h1>

                <p className="text-xs sm:text-sm text-zinc-400 font-normal leading-relaxed max-w-2xl hidden sm:block">
                  {activeFolderInfo ? activeFolderInfo.subtitle : 'مكتبتك الصوتية الكاملة مع الكلمات المتزامنة ومؤثرات الصوت.'}
                </p>

                <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-[11px] sm:text-xs font-medium text-zinc-400 pt-0.5">
                  <span className="text-white font-bold">{filtered.length} مسار</span>
                  <span>•</span>
                  <span>{formattedTotalTime}</span>
                  <span className="hidden xs:inline">•</span>
                  <span className="text-zinc-400 font-medium hidden xs:inline">Lossless Audio</span>
                </div>
              </div>
            </div>

            {/* Play & Shuffle Action Controls with 0ms Tactile Feedback */}
            <div className="flex items-center gap-2.5 sm:gap-3 flex-shrink-0 w-full md:w-auto pt-1 sm:pt-0">
              <button
                type="button"
                onClick={handlePlayAll}
                className="flex-1 md:flex-initial h-12 sm:h-14 px-6 sm:px-8 rounded-full bg-gradient-to-r from-[#1DB954] to-[#1ED760] text-white font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 sm:gap-2.5 shadow-lg shadow-[#1DB954]/35 active:scale-[0.93] transition-transform duration-75 cursor-pointer"
              >
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-white text-white" />
                <span>{isRTL ? 'تشغيل الكل' : 'Play All'}</span>
              </button>

              <button
                type="button"
                onClick={handleShufflePlay}
                className="h-12 w-12 sm:h-14 sm:w-14 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-white flex items-center justify-center active:scale-[0.93] transition-transform duration-75 cursor-pointer flex-shrink-0"
                title={isRTL ? 'خلط عشوائي' : 'Shuffle'}
              >
                <Shuffle className="w-4 h-4 sm:w-5 sm:h-5 text-zinc-300" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Empty State Hero CTA */
        <div className="relative overflow-hidden rounded-[24px] sm:rounded-[28px] p-5 sm:p-8 md:p-12 bg-gradient-to-b from-[#1DB954]/20 via-[#1DB954]/5 to-[#07070a] border border-white/[0.1] text-center space-y-3 sm:space-y-4 backdrop-blur-2xl">
          <FolderOpen className="w-10 h-10 sm:w-14 sm:h-14 mx-auto text-[#1DB954]" />
          <h2 className="text-xl sm:text-2xl md:text-3xl font-black text-white">{isRTL ? 'مكتبتك فارغة حالياً' : 'Your Library is Empty'}</h2>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-md mx-auto">
            {isRTL
              ? 'أضف أغانٍ إلى مكتبتك للاستماع دون اتصال أو تصفح الكتالوج.'
              : 'Add songs to your library for offline listening or explore the catalog.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 sm:gap-3 pt-1 sm:pt-2">
            <button
              onClick={onOpenImport}
              className="w-full sm:w-auto px-5 sm:px-6 py-3 sm:py-3.5 rounded-full bg-gradient-to-r from-[#1DB954] to-[#1ED760] text-white font-bold text-xs sm:text-sm transition-[color,background-color,border-color,transform] shadow-xl shadow-[#1DB954]/30 hover:scale-105 active:scale-95 cursor-pointer flex items-center justify-center gap-2"
            >
              <FolderOpen className="w-4 h-4" />
              <span>{isRTL ? 'استيراد أغاني من جهازي' : 'Import Local Songs'}</span>
            </button>
            <button
              onClick={() => usePlayerStore.getState().setActiveTab('search')}
              className="w-full sm:w-auto px-5 sm:px-6 py-3 sm:py-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-white font-bold text-xs sm:text-sm transition-[color,background-color,border-color,transform] active:scale-95 cursor-pointer flex items-center justify-center gap-2"
            >
              <Search className="w-4 h-4" />
              <span>{isRTL ? 'استكشف الأغاني في البحث' : 'Explore & Search'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 1.5 Featured Picks Editorial Shelf (Unified Mobile & Desktop) */}
      {tracks.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#1DB954]" />
              <h3 className="text-base sm:text-lg font-black text-white tracking-tight">
                {isRTL ? 'مختارات لك' : 'Featured Picks'}
              </h3>
            </div>
          </div>

          <div className="flex overflow-x-auto no-scrollbar pb-2 sm:grid sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 -mx-1 px-1">
            {featuredTracks.map((t) => (
              <div
                key={t.id}
                onClick={() => playTrack(t, tracks)}
                className="group relative p-3 rounded-[22px] apple-glass-card border border-white/[0.08] hover:border-white/20 transition-colors duration-200 cursor-pointer flex flex-col gap-2.5 shadow-lg hover:-translate-y-1 select-none apple-spring flex-shrink-0 w-36 sm:w-auto"
              >
                <div className="relative aspect-square w-full rounded-[16px] overflow-hidden bg-[#151520] shadow-md border border-white/5">
                  <OptimizedImage
                    src={t.artworkUrl || t.coverUrl}
                    alt={t.title}
                    size="card"
                    containerClassName="w-full h-full"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center backdrop-blur-[2px]">
                    <div className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-xl transform scale-90 group-hover:scale-100 transition-transform">
                      <Play className="w-4 h-4 fill-black translate-x-0.5" />
                    </div>
                  </div>
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs sm:text-sm font-bold text-white truncate group-hover:text-[#1DB954] transition-colors" dir="auto">
                    {t.title}
                  </h4>
                  <p className="text-[11px] text-zinc-400 truncate mt-0.5 font-medium" dir="auto">
                    {t.artist}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. Clean Minimal Search Bar (Only when library has tracks) */}
      {tracks.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3">
            {/* Search Box */}
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-zinc-500 absolute right-3.5 top-3" />
              <input
                id="library-search-input"
                type="search"
                inputMode="search"
                enterKeyHint="search"
                placeholder={isRTL ? 'ابحث في مكتبتك...' : 'Search your library...'}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ fontSize: '16px' }}
                className="w-full h-10 bg-white/[0.04] hover:bg-white/[0.07] focus:bg-white/[0.09] border border-white/[0.08] focus:border-[#1DB954]/60 rounded-xl py-2 pr-10 pl-10 text-white placeholder-zinc-500 focus:outline-none transition-colors [-webkit-appearance:none] [appearance:none] [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute left-3.5 top-3 text-zinc-500 hover:text-white cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const next = activeFilter === 'offline' ? 'all' : 'offline';
                  setActiveFilter(next);
                  setLibraryTab(next === 'offline' ? 'downloaded' : 'tracks');
                }}
                className={`inline-flex px-3 py-2 rounded-xl text-xs font-bold items-center gap-1.5 border transition-colors cursor-pointer shrink-0 ${
                  activeFilter === 'offline'
                    ? 'bg-[#1DB954] text-black border-[#1DB954]'
                    : 'bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border-white/[0.08]'
                }`}
                title={isRTL ? 'الأغاني المحفوظة بدون إنترنت' : 'Offline saved songs'}
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isRTL ? `المحمّلة (${savedOfflineCount})` : `Offline (${savedOfflineCount})`}</span>
              </button>
              <span className="text-xs font-mono text-zinc-400 tabular-nums hidden sm:inline">
                {filtered.length} {isRTL ? 'مسار' : 'tracks'}
              </span>
              {isCloudConfigured() && (
                <button
                  onClick={() => setCloudUploaderOpen(true)}
                  className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] transition-colors cursor-pointer shrink-0"
                  title="رفع ملفات موسيقية إلى السحابة"
                >
                  <UploadCloud className="w-3.5 h-3.5 text-[#1DB954]" />
                  <span className="hidden sm:inline">رفع للسحابة</span>
                </button>
              )}
            </div>
          </div>

          {/* Dedicated Offline Library Summary & Quick-Save Card */}
          {activeFilter === 'offline' && (
            <div className="rounded-2xl bg-gradient-to-br from-[#1DB954]/12 via-[#15151B] to-[#121216] border border-[#1DB954]/25 p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="text-start">
                  <div className="flex items-center gap-2">
                    <Download className="w-4 h-4 text-[#1DB954]" />
                    <h3 className="text-sm sm:text-base font-black text-white">
                      {isRTL ? 'مكتبتك بدون إنترنت' : 'Offline Library'}
                    </h3>
                  </div>
                  <p className="text-[11px] sm:text-xs text-zinc-300 mt-0.5 tabular-nums">
                    {isRTL
                      ? `${savedOfflineCount} أغنية محفوظة من أصل ${tracks.length}${storageStats?.totalSizeBytes ? ` • ${storageStats.formattedSize}` : ''}`
                      : `${savedOfflineCount} of ${tracks.length} tracks saved offline${storageStats?.totalSizeBytes ? ` • ${storageStats.formattedSize}` : ''}`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {unsavedTracks.length > 0 && (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      disabled={!!downloadAllProgress}
                      onClick={() => downloadTracksForOffline(unsavedTracks.slice(0, 25), isRTL ? 'دفعة سريعة 25 أغنية' : 'Quick Batch 25')}
                      className="px-3 py-1.5 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-bold text-[11.5px] flex items-center gap-1.5 shadow-md cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{isRTL ? `حفظ ${Math.min(25, unsavedTracks.length)} أغنية جديدة` : `Save ${Math.min(25, unsavedTracks.length)} Songs`}</span>
                    </motion.button>
                  )}

                  {favorites.length > 0 && (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      disabled={!!downloadAllProgress}
                      onClick={() => downloadFavoritesOffline()}
                      className="px-3 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-white font-semibold text-[11.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Heart className="w-3.5 h-3.5 text-[#1DB954]" />
                      <span>{isRTL ? 'حفظ المفضلة' : 'Save Favorites'}</span>
                    </motion.button>
                  )}

                  {filtered.length > 0 && (
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      onClick={handleShufflePlay}
                      className="px-3 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-white font-semibold text-[11.5px] flex items-center gap-1.5 cursor-pointer"
                    >
                      <Shuffle className="w-3.5 h-3.5 text-zinc-200" />
                      <span>{isRTL ? 'تشغيل المحفوظة' : 'Shuffle Saved'}</span>
                    </motion.button>
                  )}
                </div>
              </div>
            </div>
          )}

      {/* 3. Balanced Track Table Inside Matte Obsidian Container (Zero 64px blur GPU drain) */}
      <div ref={containerRef} className="md:bg-[#121216]/90 md:rounded-[28px] p-0 md:p-5 md:shadow-[0_24px_64px_rgba(0,0,0,0.65)] md:border md:border-white/[0.08] bg-transparent border-0 rounded-none shadow-none">
        <div dir={dir} className="w-full max-w-full">
          {/* Table Column Headers (Desktop Proportional Unified Grid) */}
          <div className="hidden md:grid grid-cols-[44px_minmax(240px,3fr)_minmax(140px,1.5fr)_auto] items-center gap-4 px-4 py-3 text-xs font-extrabold text-white/55 border-b border-white/[0.08] select-none uppercase tracking-wider">
            <span className="text-center font-mono">#</span>
            <span>{isRTL ? 'المسار والفنان' : 'Track & Artist'}</span>
            <span>{isRTL ? 'الألبوم' : 'Album'}</span>
            <span className="text-end font-mono flex items-center justify-end gap-1 pe-2">
              <Clock className="w-3.5 h-3.5" />
              <span>{isRTL ? 'المدة' : 'Time'}</span>
            </span>
          </div>

          {/* Mobile Unified 120fps Windowed List with Swipe-to-Queue */}
          {isMobileViewport && (
          <div className="block md:hidden space-y-1">
            {filtered.length > 0 ? (
              <VirtualizedMobileTrackList
                tracks={filtered}
                onOpenActionSheet={setActionSheetTrack}
              />
            ) : (
              <div className="text-center py-10 space-y-2.5 bg-white/[0.01] border border-dashed border-white/[0.06] rounded-2xl mt-2 px-4">
                {selectedFolderId === 'liked' ? (
                  <Heart className="w-8 h-8 mx-auto text-[#1DB954]" />
                ) : selectedFolderId?.startsWith('playlist:') ? (
                  <ListMusic className="w-8 h-8 mx-auto text-zinc-400" />
                ) : (
                  <Download className="w-8 h-8 mx-auto text-zinc-500" />
                )}
                <h4 className="text-sm font-bold text-white">
                  {activeFilter === 'offline'
                    ? (isRTL ? 'لم تحفظ أي أغنية بعد في وضع الأوفلاين' : 'No offline tracks saved yet')
                    : selectedFolderId === 'liked'
                    ? (isRTL ? 'لا توجد أغانٍ مفضلة بعد' : 'No Liked Songs Yet')
                    : selectedFolderId?.startsWith('playlist:')
                    ? (isRTL ? 'هذه القائمة فارغة حالياً' : 'This playlist is empty')
                    : 'لم يتم العثور على أي نتائج'}
                </h4>
                <p className="text-xs text-zinc-400 max-w-sm mx-auto">
                  {activeFilter === 'offline'
                    ? (isRTL ? 'اضغط أيقونة التنزيل بجانب أي أغنية بالأسفل لحفظها والاستماع لها وقت ما تريد بدون إنترنت.' : 'Tap download on any song below to save it for offline playback.')
                    : selectedFolderId === 'liked'
                    ? (isRTL ? 'اضغط على أيقونة القلب بجانب أي أغنية لتظهر هنا تلقائياً.' : 'Tap the heart icon on any song to save it here.')
                    : selectedFolderId?.startsWith('playlist:')
                    ? (isRTL ? 'أضف أي أغنية إلى هذه القائمة من البحث أو الرئيسية.' : 'Add songs to this playlist from Search or Home.')
                    : searchQuery
                    ? `لا توجد مسارات مطابقة لبحثك عن "${searchQuery}".`
                    : 'لا توجد مسارات متوفرة في هذا التصنيف.'}
                </p>
              </div>
            )}

            {/* Quick-Save Unsaved Songs Shelf inside Downloaded tab */}
            {activeFilter === 'offline' && unsavedTracks.length > 0 && (
              <div className="pt-4 space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-bold text-zinc-300">
                    {isRTL ? `أغانٍ غير محمّلة بعد (${unsavedTracks.length})` : `Not Yet Downloaded (${unsavedTracks.length})`}
                  </span>
                  <span className="text-[10.5px] text-emerald-400 font-medium">
                    {isRTL ? 'اضغط ⬇ للحفظ الفوري' : 'Tap ⬇ to save'}
                  </span>
                </div>
                <div className="space-y-1">
                  {unsavedTracks.slice(0, 35).map((track, idx) => (
                    <MobileTrackRow
                      key={`unsaved-${track.id}`}
                      track={track}
                      index={idx}
                      showIndex={false}
                      contextList={unsavedTracks}
                      onOpenActionSheet={setActionSheetTrack}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
          )}

          {/* Desktop Track Rows List with True TanStack Viewport Windowing */}
          {!isMobileViewport && (
          <div className="hidden md:block">
            {filtered.length > 0 ? (
              <VirtualizedDesktopTrackList
                tracks={filtered}
                onContextMenu={handleContextMenu}
              />
            ) : (
              <div className="text-center py-14 space-y-3 bg-white/[0.01] border border-dashed border-white/[0.06] rounded-2xl mt-2 px-4">
                <Download className="w-10 h-10 mx-auto text-zinc-600" />
                <h4 className="text-base font-bold text-white">
                  {activeFilter === 'offline'
                    ? (isRTL ? 'لا توجد أغانٍ محفوظة بدون إنترنت بعد' : 'No offline tracks saved yet')
                    : 'لم يتم العثور على أي نتائج'}
                </h4>
                <p className="text-xs text-zinc-400 max-w-sm mx-auto">
                  {activeFilter === 'offline'
                    ? (isRTL ? 'اضغط زر التنزيل بجانب أي أغنية بالأسفل لحفظها للاستماع في أي وقت.' : 'Click download on any track below to save it for anytime offline playback.')
                    : searchQuery
                    ? `لا توجد مسارات مطابقة لبحثك عن "${searchQuery}".`
                    : 'لا توجد مسارات متوفرة في هذا التصنيف.'}
                </p>
              </div>
            )}

            {/* Desktop Quick-Save Unsaved Songs Shelf */}
            {activeFilter === 'offline' && unsavedTracks.length > 0 && (
              <div className="pt-5 mt-4 border-t border-white/[0.08] space-y-2">
                <div className="flex items-center justify-between px-2">
                  <span className="text-sm font-bold text-white">
                    {isRTL ? `أغانٍ غير محمّلة — احفظها للاستماع وقت ما تشاء (${unsavedTracks.length})` : `Unsaved Songs — Save for Offline (${unsavedTracks.length})`}
                  </span>
                </div>
                <div className="divide-y divide-white/[0.02]">
                  {unsavedTracks.slice(0, 35).map((track, idx) => (
                    <TrackTableRow
                      key={`desk-unsaved-${track.id}`}
                      track={track}
                      index={idx}
                      contextList={unsavedTracks}
                      onContextMenu={handleContextMenu}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      </div>
      </>
      )}
      </>
      )}

      {/* Floating Scroll to Top Action Button */}
      {showScrollTop && (
        <motion.button
          initial={{ opacity: 0, y: 15, scale: 0.85 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 15, scale: 0.85 }}
          onClick={() => {
            const main = document.querySelector('main');
            if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="fixed bottom-24 right-4 z-40 px-4 py-2.5 rounded-full apple-glass-dock text-white flex items-center gap-2 text-xs font-bold hover:bg-white/20 active:scale-95 transition-[color,background-color,border-color,transform] cursor-pointer select-none apple-spring"
          title="العودة للأعلى"
        >
          <ArrowUp className="w-4 h-4 text-[#1DB954]" />
          <span>للأعلى</span>
        </motion.button>
      )}

      {/* Desktop Context Menu rendered via Portal with high z-index and smart positioning */}
      {contextMenu && typeof document !== 'undefined' && createPortal(
        <div
          style={{ top: contextMenu.y, left: contextMenu.x }}
          className="fixed z-80 bg-[#141420]/95 backdrop-blur-2xl border border-white/15 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.9)] p-1.5 w-60 flex flex-col pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              usePlayerStore.getState().playNextInQueue(contextMenu.track);
              setContextMenu(null);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <ListEnd className="w-4 h-4 text-[#1DB954]" />
            <span>تشغيل التالي</span>
          </button>
          <button
            onClick={() => {
              usePlayerStore.getState().addToQueue(contextMenu.track);
              setContextMenu(null);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <ListPlus className="w-4 h-4 text-[#1DB954]" />
            <span>إضافة للقائمة</span>
          </button>
          <button
            onClick={() => {
              const tr = contextMenu.track;
              setContextMenu(null);
              usePlayerStore.getState().startSongRadio(tr);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <Radio className="w-4 h-4 text-[#1DB954]" />
            <span>بدء راديو الأغنية</span>
          </button>
          <button
            onClick={() => {
              usePlayerStore.getState().toggleFavorite(contextMenu.track.id);
              setContextMenu(null);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <Heart className={`w-4 h-4 ${favorites.includes(contextMenu.track.id) ? 'text-[#1DB954] fill-[#1DB954]' : 'text-[#1DB954]'}`} />
            <span>{favorites.includes(contextMenu.track.id) ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}</span>
          </button>
          <button
            onClick={() => {
              usePlayerStore.getState().downloadTrackForOffline(contextMenu.track.id);
              setContextMenu(null);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <Download className="w-4 h-4 text-emerald-400" />
            <span>
              {usePlayerStore.getState().downloadedTrackIds.includes(contextMenu.track.id)
                ? 'محفوظة أوفلاين ✓'
                : 'حفظ للاستماع بدون إنترنت'}
            </span>
          </button>
          <div className="h-px bg-white/10 my-1 mx-2" />
          {contextMenu.track.artist && (
            <button
              onClick={() => {
                const art = contextMenu.track.artist;
                setContextMenu(null);
                usePlayerStore.getState().openArtist(art);
              }}
              className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
            >
              <Users className="w-4 h-4 text-cyan-400" />
              <span>الانتقال إلى الفنان</span>
            </button>
          )}
          {contextMenu.track.album && (
            <button
              onClick={() => {
                const alb = contextMenu.track.album!;
                const art = contextMenu.track.artist;
                setContextMenu(null);
                usePlayerStore.getState().openAlbum(alb, art);
              }}
              className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
            >
              <Disc3 className="w-4 h-4 text-indigo-400" />
              <span>الانتقال إلى الألبوم</span>
            </button>
          )}
          <button
            onClick={() => {
              usePlayerStore.getState().setTrackEditOpen(true, contextMenu.track);
              setContextMenu(null);
            }}
            className="px-3 py-2 text-xs sm:text-sm text-white/90 hover:bg-white/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <Pencil className="w-4 h-4 text-zinc-400" />
            <span>تعديل المسار والغلاف</span>
          </button>
          {isCloudConfigured() && (contextMenu.track.source === 'online' || (contextMenu.track.audioUrl && contextMenu.track.audioUrl.startsWith('http'))) && (
            <button
              onClick={async () => {
                const tr = contextMenu.track;
                setContextMenu(null);
                const user = usePlayerStore.getState().currentUser;
                if (!user || user.isGuest) {
                  usePlayerStore.getState().addToast(
                    'عذراً، حذف المسارات من السحابة مخصص لمالك المنصة فقط. يرجى تسجيل الدخول أولاً.',
                    undefined,
                    'warning'
                  );
                  usePlayerStore.getState().setCloudUploaderOpen(true);
                  return;
                }
                if (window.confirm(`هل أنت متأكد من حذف "${tr.title}" من السحابة نهائياً؟`)) {
                  await usePlayerStore.getState().deleteCloudTrackById(tr.id);
                }
              }}
              className="px-3 py-2 text-xs sm:text-sm text-red-400 hover:bg-red-500/10 rounded-xl flex items-center gap-2.5 cursor-pointer transition-colors"
            >
              <Trash2 className="w-4 h-4 text-red-400" />
              <span>حذف من السحابة</span>
            </button>
          )}
        </div>,
        document.body
      )}
      {/* iOS Native Track Action Sheet */}
      <TrackActionSheet
        track={actionSheetTrack}
        isOpen={!!actionSheetTrack}
        onClose={() => setActionSheetTrack(null)}
      />
    </div>
  );
};

interface TrackTableRowProps {
  track: Track;
  index: number;
  contextList?: Track[];
  onContextMenu?: (track: Track, clientX?: number, clientY?: number) => void;
}

const TrackTableRow: React.FC<TrackTableRowProps> = React.memo(({ track, index, contextList, onContextMenu }) => {
  const { t, isRTL } = useTranslation();
  const isCurrent = usePlayerStore((state) => state.currentTrack?.id === track.id);
  const isPlaying = usePlayerStore((state) => state.isPlaying && state.currentTrack?.id === track.id);
  const isFav = usePlayerStore((state) => state.favorites.includes(track.id));
  const isNextUp = usePlayerStore((state) => state.nextUpTrackId === track.id);
  const isDownloaded = usePlayerStore((state) => state.downloadedTrackIds.includes(track.id));
  const isDownloading = usePlayerStore((state) => state.downloadingTrackIds.includes(track.id));
  const isUnavailable = usePlayerStore(
    (state) => state.unavailableTrackIds.includes(track.id) || !!track.unavailable
  );

  const [isAddedFeedback, setIsAddedFeedback] = useState(false);

  const handleRowClick = () => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {}
    }
    const store = usePlayerStore.getState();
    if (isCurrent) {
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        store.setMobilePlayerOpen(true);
      } else {
        store.togglePlayPause();
      }
    } else {
      store.playTrack(track, contextList && contextList.length > 0 ? contextList : store.filteredTracks);
    }
  };

  const displayIndex = track.trackNumber !== undefined ? track.trackNumber : index + 1;

  const touchTimerRef = useRef<NodeJS.Timeout | null>(null);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (onContextMenu) onContextMenu(track, e.clientX, e.clientY);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    const clientX = touch.clientX;
    const clientY = touch.clientY;
    touchTimerRef.current = setTimeout(() => {
      triggerHaptic('medium');
      if (onContextMenu) onContextMenu(track, clientX, clientY);
    }, 450);
  };

  const clearTouchTimer = () => {
    if (touchTimerRef.current) {
      clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
  };

  return (
    <div
      onClick={handleRowClick}
      onContextMenu={handleContextMenu}
      onTouchStart={handleTouchStart}
      onTouchEnd={clearTouchTimer}
      onTouchMove={clearTouchTimer}
      style={{ contentVisibility: 'auto', containIntrinsicSize: '64px' }}
      className={`group h-16 min-h-[64px] grid grid-cols-[26px_1fr_auto] md:grid-cols-[44px_minmax(240px,3fr)_minmax(140px,1.5fr)_auto] items-center gap-2 sm:gap-4 px-2.5 sm:px-4 rounded-2xl cursor-pointer transition-transform duration-75 select-none active:scale-[0.98] my-1 specular-highlight-subtle ${
        isUnavailable ? 'opacity-50 hover:opacity-80 ' : ''
      }${
        isCurrent
          ? 'bg-[#181824]/90 border border-[#1DB954]/40 shadow-lg shadow-black/40'
          : isNextUp
          ? 'bg-purple-500/10 border border-purple-500/35'
          : 'bg-[#101016]/60 hover:bg-[#151520] border border-white/[0.05] hover:border-white/[0.1]'
      }`}
    >
      {/* 1. Track Index # or Live Equalizer */}
      <div className="text-center flex items-center justify-center">
        {/* On Desktop Hover: Play or Pause Icon */}
        <div className="hidden md:group-hover:flex items-center justify-center w-6 h-6 rounded-full text-white cursor-pointer active:scale-90">
          {isCurrent && isPlaying ? (
            <Pause className="w-3.5 h-3.5 fill-white text-white" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-white text-white translate-x-0.5" />
          )}
        </div>

        {/* When NOT hovered: Animated Bars if playing, else Track Index */}
        <div className="md:group-hover:hidden flex items-center justify-center">
          {isCurrent && isPlaying ? (
            <div className="flex items-end gap-[2px] h-3.5">
              <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-1 h-full" />
              <span className="w-1 bg-[#1ED760] rounded-full aura-soundbar-2 h-2/3" />
              <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-3 h-4/5" />
            </div>
          ) : (
            <span
              className={`text-xs font-mono tabular-nums transition-colors ${
                isCurrent ? 'text-[#1DB954] font-black' : 'text-white/50'
              }`}
            >
              {displayIndex}
            </span>
          )}
        </div>
      </div>

      {/* 2. Official Album Artwork + Title & Artist */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-black/60 border border-white/10 shadow-sm flex-shrink-0">
          <OptimizedImage
            src={track.artworkUrl || track.coverUrl}
            alt={track.title}
            size="thumb"
            containerClassName="w-full h-full"
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
          {isCurrent && isPlaying && (
            <div className="absolute inset-0 bg-black/50 backdrop-blur-[1px] flex items-center justify-center gap-[2px]">
              <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-1 h-3.5" />
              <span className="w-1 bg-[#1ED760] rounded-full aura-soundbar-2 h-2.5" />
              <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-3 h-4" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h4
              className={`text-[14px] sm:text-[15px] font-semibold truncate tracking-tight leading-snug ${
                isCurrent ? 'text-[#1DB954]' : 'text-white group-hover:text-white'
              }`}
            >
              <bdi dir="auto">{track.title}</bdi>
            </h4>
            {isDownloaded && (
              <CheckCircle2 className="w-3 h-3 text-emerald-400 flex-shrink-0" />
            )}
            {isUnavailable && (
              <span
                className="inline-flex items-center gap-1 text-[9px] text-amber-400 bg-amber-500/15 px-1.5 py-0.5 rounded-full border border-amber-500/35 font-bold flex-shrink-0"
                title={t.unavailableTrack}
              >
                <AlertCircle className="w-2.5 h-2.5 text-amber-400" />
                <span className="hidden xs:inline">{t.unavailableTrack}</span>
              </span>
            )}
            {isNextUp && (
              <span className="inline-flex items-center gap-1 text-[9px] text-[#1DB954] bg-[#1DB954]/15 px-2 py-0.5 rounded-full border border-[#1DB954]/35 font-bold flex-shrink-0">
                <ListPlus className="w-2.5 h-2.5" />
                <span>التالية</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-white/60 truncate mt-0.5">
            <span
              onClick={(e) => {
                e.stopPropagation();
                if (track.artist) usePlayerStore.getState().openArtist(track.artist);
              }}
              className="truncate font-medium hover:text-white hover:underline cursor-pointer transition-colors"
            >
              <bdi dir="auto">{track.artist}</bdi>
            </span>
            <span className="md:hidden text-white/40 font-mono tabular-nums">• {formatTime(track.duration)}</span>
            {track.syncedLyrics && track.syncedLyrics.length > 0 && (
              <span className="text-[9px] px-1.5 py-0.2 rounded bg-[#1DB954]/20 text-[#1DB954] font-bold tracking-wider uppercase flex-shrink-0 border border-[#1DB954]/30">
                LYRICS
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3. Album / Genre */}
      <div className="hidden md:block text-xs text-white/60 truncate leading-relaxed">
        <span
          onClick={(e) => {
            e.stopPropagation();
            if (track.album) usePlayerStore.getState().openAlbum(track.album, track.artist);
          }}
          className={track.album ? 'hover:text-white hover:underline cursor-pointer transition-colors' : ''}
        >
          <bdi dir="auto">{track.album || track.genre || 'Single'}</bdi>
        </span>
      </div>

      {/* 4. Action Cluster: Offline Save + Play Next + Heart + More Menu */}
      <div className="flex items-center justify-end gap-0.5 sm:gap-1 flex-shrink-0" style={{ touchAction: 'manipulation' }}>
        {/* 1-Tap Offline Save Button */}
        <motion.button
          type="button"
          whileTap={{ scale: 0.86 }}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic('light');
            if (!isDownloaded && !isDownloading) {
              usePlayerStore.getState().downloadTrackForOffline(track);
            }
          }}
          disabled={isDownloading}
          className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors ${
            isDownloaded
              ? 'text-emerald-400 cursor-default'
              : isDownloading
              ? 'text-[#1DB954] cursor-wait'
              : 'text-zinc-400 hover:text-emerald-400 hover:bg-white/[0.08] cursor-pointer'
          }`}
          title={isDownloaded ? (isRTL ? 'محفوظة بدون إنترنت' : 'Saved offline') : (isRTL ? 'حفظ للاستماع بدون إنترنت' : 'Save for offline')}
          aria-label={isDownloaded ? 'Saved offline' : 'Save for offline'}
        >
          {isDownloading ? (
            <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
          ) : isDownloaded ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          ) : (
            <Download className="w-4 h-4" />
          )}
        </motion.button>

        {/* Play Next / Add to Queue 44x44px Button */}
        <motion.button
          whileTap={{ scale: 0.86 }}
          onClick={(e) => {
            e.stopPropagation();
            triggerHaptic('success');
            usePlayerStore.getState().addToQueue(track);
            setIsAddedFeedback(true);
            setTimeout(() => setIsAddedFeedback(false), 1200);
          }}
          className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            isAddedFeedback
              ? 'bg-emerald-500 text-white scale-110 shadow-md shadow-emerald-500/40'
              : 'hover:bg-white/[0.08] active:bg-white/[0.14] text-zinc-400 hover:text-white'
          }`}
          title={isAddedFeedback ? (isRTL ? 'تمت الإضافة' : 'Added!') : t.addToQueue}
          aria-label={t.addToQueue}
        >
          {isAddedFeedback ? (
            <Check className="w-5 h-5 text-white stroke-[3]" />
          ) : (
            <ListPlus className="w-5 h-5 text-white/80 hover:text-[#1DB954]" />
          )}
        </motion.button>

        {/* Favorite 44x44px Button */}
        <motion.button
          whileTap={{ scale: 1.3 }}
          onClick={(e) => {
            e.stopPropagation();
            if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
              try { navigator.vibrate(10); } catch {}
            }
            usePlayerStore.getState().toggleFavorite(track.id);
          }}
          className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full hover:bg-white/[0.08] active:bg-white/[0.14] text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          aria-label={isFav ? "إزالة من المفضلة" : "إضافة للمفضلة"}
        >
          <Heart
            className={`w-5 h-5 transition-colors ${
              isFav ? 'text-[#1DB954] fill-[#1DB954]' : 'text-zinc-500 hover:text-zinc-200'
            }`}
          />
        </motion.button>

        <span className="hidden md:inline-block text-xs font-mono tabular-nums text-white/50 min-w-[34px] text-right">
          {formatTime(track.duration)}
        </span>

        <div className="relative flex items-center justify-center">
          <button
            onClick={(e) => {
              e.stopPropagation();
              triggerHaptic('light');
              if (onContextMenu) {
                onContextMenu(track, e.clientX, e.clientY);
              }
            }}
            className="w-8 h-8 rounded-full hover:bg-white/[0.08] text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
            aria-label="Track options"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
});
