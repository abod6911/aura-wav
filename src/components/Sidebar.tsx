import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { useTranslation } from '../i18n/useTranslation';
import { LUXURY_SPRING, SPRING_GLIDE } from '../utils/motion';
import {
  Home,
  Search,
  Library,
  Plus,
  Heart,
  Music,
  ListMusic,
  Sliders,
  FolderOpen,
  Settings,
  Radio,
  Pin,
} from 'lucide-react';
import { getAllArtists, getAllAlbums } from '../utils/catalogSelectors';

const SIDEBAR_STORAGE_KEY = 'aura_sidebar_width';
const SIDEBAR_COLLAPSED_WIDTH = 78;
const SIDEBAR_MIN_WIDTH = 220;
const SIDEBAR_DEFAULT_WIDTH = 290;
const SIDEBAR_MAX_WIDTH = 460;
const SIDEBAR_COLLAPSE_THRESHOLD = 145;

function loadSavedSidebarWidth(): number {
  try {
    if (typeof localStorage === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
    const raw = Number(localStorage.getItem(SIDEBAR_STORAGE_KEY));
    if (!Number.isFinite(raw) || raw <= 0) return SIDEBAR_DEFAULT_WIDTH;
    if (raw <= SIDEBAR_COLLAPSE_THRESHOLD) return SIDEBAR_COLLAPSED_WIDTH;
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, raw));
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

interface SidebarProps {
  onOpenImport: () => void;
}

type LibraryFilter = 'all' | 'playlists' | 'artists' | 'albums' | 'favorites' | 'tracks';

export const Sidebar: React.FC<SidebarProps> = ({ onOpenImport }) => {
  const { isRTL, dir } = useTranslation();
  const activeTab = usePlayerStore((state) => state.activeTab);
  const navigateTo = usePlayerStore((state) => state.navigateTo);
  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(() => (rawTracks.length > 0 ? rawTracks : catalogTracks), [rawTracks, catalogTracks]);
  const favorites = usePlayerStore((state) => state.favorites);
  const playlists = usePlayerStore((state) => state.playlists);
  const createPlaylist = usePlayerStore((state) => state.createPlaylist);
  const selectedPlaylistId = usePlayerStore((state) => state.selectedPlaylistId);
  const setSelectedPlaylistId = usePlayerStore((state) => state.setSelectedPlaylistId);
  const setEqualizerOpen = usePlayerStore((state) => state.setEqualizerOpen);
  const setSettingsOpen = usePlayerStore((state) => state.setSettingsOpen);
  const addToast = usePlayerStore((state) => state.addToast);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);
  const selectedArtistName = usePlayerStore((state) => state.selectedArtistName);
  const selectedAlbumName = usePlayerStore((state) => state.selectedAlbumName);

  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadSavedSidebarWidth());
  const [isResizing, setIsResizing] = useState(false);
  const lastExpandedWidthRef = useRef<number>(
    loadSavedSidebarWidth() > SIDEBAR_COLLAPSE_THRESHOLD ? loadSavedSidebarWidth() : SIDEBAR_DEFAULT_WIDTH
  );
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  const isCollapsed = sidebarWidth <= SIDEBAR_COLLAPSE_THRESHOLD;

  const persistSidebarWidth = useCallback((w: number) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(Math.round(w)));
      }
    } catch {}
    if (w > SIDEBAR_COLLAPSE_THRESHOLD) {
      lastExpandedWidthRef.current = w;
    }
  }, []);

  const handleResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragStartRef.current = { x: e.clientX, width: sidebarWidth };
    setIsResizing(true);
  }, [sidebarWidth]);

  useEffect(() => {
    if (!isResizing) return;

    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const { x: startX, width: startW } = dragStartRef.current;
      // In RTL, sidebar is on the right -> dragging left (smaller clientX) widens it.
      // In LTR, sidebar is on the left -> dragging right (larger clientX) widens it.
      const delta = isRTL ? startX - ev.clientX : ev.clientX - startX;
      const rawNext = startW + delta;

      if (rawNext < SIDEBAR_COLLAPSE_THRESHOLD) {
        setSidebarWidth(SIDEBAR_COLLAPSED_WIDTH);
      } else {
        const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, rawNext));
        setSidebarWidth(clamped);
        lastExpandedWidthRef.current = clamped;
      }
    };

    const onUp = () => {
      setIsResizing(false);
      dragStartRef.current = null;
      setSidebarWidth((current) => {
        persistSidebarWidth(current);
        return current;
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isResizing, isRTL, persistSidebarWidth]);

  const toggleSidebarCollapse = useCallback(() => {
    setSidebarWidth((current) => {
      const next =
        current <= SIDEBAR_COLLAPSE_THRESHOLD
          ? Math.max(SIDEBAR_MIN_WIDTH, lastExpandedWidthRef.current || SIDEBAR_DEFAULT_WIDTH)
          : SIDEBAR_COLLAPSED_WIDTH;
      persistSidebarWidth(next);
      return next;
    });
  }, [persistSidebarWidth]);

  const allArtists = useMemo(() => {
    return filter === 'artists' ? getAllArtists(tracks) : [];
  }, [tracks, filter]);

  const allAlbums = useMemo(() => {
    return filter === 'albums' ? getAllAlbums(tracks) : [];
  }, [tracks, filter]);

  const handleCreatePlaylist = async () => {
    const defaultName = isRTL ? `قائمة تشغيل رقم ${playlists.length + 1}` : `My Playlist #${playlists.length + 1}`;
    const name = window.prompt(isRTL ? 'اسم قائمة التشغيل الجديدة:' : 'New playlist name:', defaultName);
    if (name && name.trim()) {
      await createPlaylist(name.trim());
      addToast(isRTL ? `تم إنشاء قائمة "${name.trim()}"` : `Created playlist "${name.trim()}"`, undefined, 'success');
      navigateTo({ tab: 'playlists' });
    }
  };

  return (
    <aside
      style={{ width: `${sidebarWidth}px` }}
      className={`hidden lg:flex relative h-[100dvh] pb-24 p-2 flex-col gap-2 select-none z-30 shrink-0 bg-[#000000] ${
        isResizing ? '' : 'transition-[width] duration-200 ease-out'
      }`}
      dir={dir}
    >
      {/* Spotify-Style Drag-to-Resize Handle on Inner Edge (Left in RTL / Right in LTR) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={isRTL ? 'تغيير عرض القائمة الجانبية' : 'Resize sidebar'}
        aria-valuenow={sidebarWidth}
        aria-valuemin={SIDEBAR_COLLAPSED_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        onPointerDown={handleResizePointerDown}
        onDoubleClick={() => {
          setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
          persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
        }}
        title={isRTL ? 'اسحب لتكبير أو تصغير القائمة (انقر مرتين لإعادة الضبط)' : 'Drag to resize sidebar (double-click to reset)'}
        className="absolute inset-y-2 end-0 w-2.5 -me-1 z-40 cursor-col-resize group flex items-center justify-center touch-none"
      >
        <div
          className={`w-[2px] rounded-full transition-[height,background-color,opacity] duration-150 ${
            isResizing
              ? 'h-[calc(100%-16px)] bg-[#1DB954] opacity-100 shadow-[0_0_8px_rgba(29,185,84,0.6)]'
              : 'h-[calc(100%-24px)] bg-white/35 opacity-0 group-hover:opacity-100'
          }`}
        />
      </div>

      {/* 1. Top Navigation Panel */}
      <div className={`bg-[#121212] rounded-xl flex flex-col gap-1 shrink-0 ${isCollapsed ? 'p-2 items-center' : 'p-3.5'}`}>
        {/* Brand Block */}
        <div className={`pt-1 pb-2.5 flex items-center ${isCollapsed ? 'justify-center px-0' : 'px-2 gap-2.5'}`}>
          <div className="w-7 h-7 rounded-lg bg-[#1DB954] flex items-center justify-center text-black font-black shrink-0 shadow-sm">
            <Radio className="w-4 h-4 text-black stroke-[2.5]" />
          </div>
          {!isCollapsed && (
            <span className="text-[15px] font-bold tracking-tight text-white truncate" dir="ltr">
              AURA<span className="text-[#1DB954]">.WAV</span>
            </span>
          )}
        </div>

        {/* Main Tabs */}
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          transition={LUXURY_SPRING}
          onClick={() => navigateTo({ tab: 'home' })}
          title={isRTL ? 'الرئيسية' : 'Home'}
          className={`relative w-full flex items-center rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
            isCollapsed ? 'justify-center p-2.5' : 'gap-4 px-3 py-2.5'
          } ${
            activeTab === 'home'
              ? 'text-white font-bold'
              : 'text-[#B3B3B3] hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          {activeTab === 'home' && (
            <motion.span
              layoutId="desktop-sidebar-active"
              transition={SPRING_GLIDE}
              className="absolute inset-0 rounded-lg bg-white/[0.08] border border-white/[0.08]"
            />
          )}
          <Home className={`relative z-10 w-5 h-5 shrink-0 ${activeTab === 'home' ? 'text-[#1DB954]' : 'text-[#B3B3B3]'}`} />
          {!isCollapsed && <span className="relative z-10 truncate">{isRTL ? 'الرئيسية' : 'Home'}</span>}
        </motion.button>

        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          transition={LUXURY_SPRING}
          onClick={() => {
            navigateTo({ tab: 'search' });
            setTimeout(() => document.getElementById('main-search-input')?.focus(), 50);
          }}
          title={isRTL ? 'البحث' : 'Search'}
          className={`relative w-full flex items-center rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
            isCollapsed ? 'justify-center p-2.5' : 'gap-4 px-3 py-2.5'
          } ${
            activeTab === 'search'
              ? 'text-white font-bold'
              : 'text-[#B3B3B3] hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          {activeTab === 'search' && (
            <motion.span
              layoutId="desktop-sidebar-active"
              transition={SPRING_GLIDE}
              className="absolute inset-0 rounded-lg bg-white/[0.08] border border-white/[0.08]"
            />
          )}
          <Search className={`relative z-10 w-5 h-5 shrink-0 ${activeTab === 'search' ? 'text-[#1DB954]' : 'text-[#B3B3B3]'}`} />
          {!isCollapsed && <span className="relative z-10 truncate">{isRTL ? 'البحث' : 'Search'}</span>}
        </motion.button>
      </div>

      {/* 2. Bottom Library Panel */}
      <div className="bg-[#121212] rounded-xl flex-1 flex flex-col min-h-0 overflow-hidden">
        {/* Library Header (Click Library icon to collapse/expand like Spotify, or open Library) */}
        <div className={`pt-3.5 pb-2 flex items-center shrink-0 ${isCollapsed ? 'justify-center px-1' : 'justify-between px-4'}`}>
          <button
            type="button"
            onClick={() => {
              if (isCollapsed) {
                toggleSidebarCollapse();
              } else {
                navigateTo({ tab: 'library' });
              }
            }}
            title={isCollapsed ? (isRTL ? 'توسيع المكتبة' : 'Expand Your Library') : (isRTL ? 'فتح المكتبة' : 'Open Your Library')}
            className={`flex items-center gap-2.5 transition-colors cursor-pointer min-w-0 ${
              activeTab === 'library' ? 'text-white' : 'text-[#B3B3B3] hover:text-white'
            }`}
          >
            <Library className={`w-5 h-5 shrink-0 ${activeTab === 'library' ? 'text-[#1DB954]' : ''}`} />
            {!isCollapsed && <span className="text-sm font-bold truncate">{isRTL ? 'مكتبتك' : 'Your Library'}</span>}
          </button>
          {!isCollapsed && (
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={handleCreatePlaylist}
                title={isRTL ? 'إنشاء قائمة تشغيل' : 'Create playlist'}
                className="p-1.5 rounded-full text-[#B3B3B3] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Filter Pills */}
        {!isCollapsed && (
        <div className="px-2.5 py-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0 scroll-smooth">
          {[
            { id: 'all' as const, label: isRTL ? 'الكل' : 'All' },
            { id: 'playlists' as const, label: isRTL ? 'قوائم التشغيل' : 'Playlists' },
            { id: 'artists' as const, label: isRTL ? 'الفنانون' : 'Artists' },
            { id: 'albums' as const, label: isRTL ? 'الألبومات' : 'Albums' },
          ].map((item) => {
            const isActive = filter === item.id;
            return (
              <motion.button
                key={item.id}
                type="button"
                whileTap={{ scale: 0.94 }}
                transition={LUXURY_SPRING}
                onClick={() => setFilter(item.id)}
                className={`relative px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? 'text-black'
                    : 'bg-[#242424] text-white hover:bg-[#2a2a2a]'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="sidebar-filter-pill"
                    transition={SPRING_GLIDE}
                    className="absolute inset-0 rounded-full bg-white shadow-sm"
                  />
                )}
                <span className="relative z-10">{item.label}</span>
              </motion.button>
            );
          })}
        </div>
        )}

        {/* Scrollable Library Content */}
        <div className={`flex-1 overflow-y-auto py-1.5 space-y-0.5 custom-scrollbar ${isCollapsed ? 'px-1.5' : 'px-2'}`}>
          {/* Pinned Item: Liked Songs */}
          {(filter === 'all' || filter === 'favorites') && (
            <button
              onClick={() => navigateTo({ tab: 'favorites' })}
              title={isRTL ? `أغانيك المفضلة (${favorites.length})` : `Liked Songs (${favorites.length})`}
              className={`w-full flex items-center rounded-lg text-start transition-colors cursor-pointer group ${
                isCollapsed ? 'justify-center p-1.5' : 'gap-3 p-2'
              } ${
                activeTab === 'favorites' ? 'bg-[#282828]' : 'hover:bg-[#1f1f1f]'
              }`}
            >
              <div className="w-12 h-12 rounded-md bg-gradient-to-br from-[#450AF5] via-[#5E3AE8] to-[#8E8EE5] flex items-center justify-center shrink-0 shadow-sm">
                <Heart className="w-5 h-5 text-white fill-white" />
              </div>
              {!isCollapsed && (
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {isRTL ? 'أغانيك المفضلة' : 'Liked Songs'}
                </div>
                <div className="text-[11px] text-[#B3B3B3] truncate flex items-center gap-1.5">
                  <Pin className="w-3 h-3 text-[#1DB954] fill-[#1DB954] shrink-0" />
                  <span>{isRTL ? `قائمة • ${favorites.length} أغنية` : `Playlist • ${favorites.length} songs`}</span>
                </div>
              </div>
              )}
            </button>
          )}

          {/* Pinned Item: All Tracks (Library) */}
          {(filter === 'all' || filter === 'tracks') && (
            <button
              onClick={() => navigateTo({ tab: 'library' })}
              title={isRTL ? `كل الأغاني (${tracks.length})` : `All Tracks (${tracks.length})`}
              className={`w-full flex items-center rounded-lg text-start transition-colors cursor-pointer group ${
                isCollapsed ? 'justify-center p-1.5' : 'gap-3 p-2'
              } ${
                activeTab === 'library' ? 'bg-[#282828]' : 'hover:bg-[#1f1f1f]'
              }`}
            >
              <div className="w-12 h-12 rounded-md bg-[#242424] border border-white/[0.06] flex items-center justify-center shrink-0 shadow-sm">
                <Music className="w-5 h-5 text-[#1DB954]" />
              </div>
              {!isCollapsed && (
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {isRTL ? 'كل الأغاني' : 'All Tracks'}
                </div>
                <div className="text-[11px] text-[#B3B3B3] truncate flex items-center gap-1.5">
                  <span>{isRTL ? `المكتبة • ${tracks.length} أغنية` : `Library • ${tracks.length} tracks`}</span>
                </div>
              </div>
              )}
            </button>
          )}

          {/* User Created Playlists */}
          {(filter === 'all' || filter === 'playlists') && (
            <>
              {playlists.map((playlist) => {
                const isSelected = activeTab === 'playlists' && selectedPlaylistId === playlist.id;
                return (
                  <button
                    key={playlist.id}
                    title={playlist.name}
                    onClick={() => {
                      setSelectedPlaylistId(playlist.id);
                      navigateTo({ tab: 'playlists', playlistId: playlist.id });
                    }}
                    className={`w-full flex items-center rounded-lg text-start transition-colors cursor-pointer group ${
                      isCollapsed ? 'justify-center p-1.5' : 'gap-3 p-2'
                    } ${
                      isSelected ? 'bg-[#282828]' : 'hover:bg-[#1f1f1f]'
                    }`}
                  >
                    <div className="w-12 h-12 rounded-md bg-[#242424] border border-white/[0.06] flex items-center justify-center shrink-0 overflow-hidden">
                      <ListMusic className="w-5 h-5 text-zinc-400 group-hover:text-white transition-colors" />
                    </div>
                    {!isCollapsed && (
                    <div className="flex-1 min-w-0">
                      <div className={`text-xs font-semibold truncate ${isSelected ? 'text-[#1DB954]' : 'text-white'}`}>
                        {playlist.name}
                      </div>
                      <div className="text-[11px] text-[#B3B3B3] truncate">
                        {isRTL ? `قائمة • ${playlist.trackIds.length} أغنية` : `Playlist • ${playlist.trackIds.length} songs`}
                      </div>
                    </div>
                    )}
                  </button>
                );
              })}
            </>
          )}

          {/* Artists List */}
          {filter === 'artists' && (
            <>
              {allArtists.map((artist) => {
                const isSelected = activeTab === 'artist' && selectedArtistName === artist.name;
                return (
                  <button
                    key={artist.name}
                    title={artist.name}
                    onClick={() => openArtist(artist.name)}
                    className={`w-full flex items-center rounded-lg text-start transition-colors cursor-pointer group ${
                      isCollapsed ? 'justify-center p-1.5' : 'gap-3 p-2'
                    } ${
                      isSelected ? 'bg-[#282828]' : 'hover:bg-[#1f1f1f]'
                    }`}
                  >
                    <div className="w-12 h-12 rounded-full bg-[#242424] border border-white/[0.06] overflow-hidden shrink-0">
                      <img
                        src={artist.artworkUrl}
                        alt={artist.name}
                        className="w-full h-full object-cover aspect-square"
                        loading="lazy"
                      />
                    </div>
                    {!isCollapsed && (
                    <div className="flex-1 min-w-0">
                      <div className={`text-xs font-semibold truncate ${isSelected ? 'text-[#1DB954]' : 'text-white'}`}>
                        {artist.name}
                      </div>
                      <div className="text-[11px] text-[#B3B3B3] truncate">
                        {isRTL ? `فنان • ${artist.trackCount} مسار` : `Artist • ${artist.trackCount} tracks`}
                      </div>
                    </div>
                    )}
                  </button>
                );
              })}
            </>
          )}

          {/* Albums List */}
          {filter === 'albums' && (
            <>
              {allAlbums.map((album) => {
                const isSelected = activeTab === 'album' && selectedAlbumName === album.name;
                return (
                  <button
                    key={album.name}
                    title={album.name}
                    onClick={() => openAlbum(album.name, album.artist)}
                    className={`w-full flex items-center rounded-lg text-start transition-colors cursor-pointer group ${
                      isCollapsed ? 'justify-center p-1.5' : 'gap-3 p-2'
                    } ${
                      isSelected ? 'bg-[#282828]' : 'hover:bg-[#1f1f1f]'
                    }`}
                  >
                    <div className="w-12 h-12 rounded-md bg-[#242424] border border-white/[0.06] overflow-hidden shrink-0">
                      <img
                        src={album.artworkUrl}
                        alt={album.name}
                        className="w-full h-full object-cover aspect-square"
                        loading="lazy"
                      />
                    </div>
                    {!isCollapsed && (
                    <div className="flex-1 min-w-0">
                      <div className={`text-xs font-semibold truncate ${isSelected ? 'text-[#1DB954]' : 'text-white'}`}>
                        {album.name}
                      </div>
                      <div className="text-[11px] text-[#B3B3B3] truncate">
                        {isRTL ? `ألبوم • ${album.artist}` : `Album • ${album.artist}`}
                      </div>
                    </div>
                    )}
                  </button>
                );
              })}
            </>
          )}
        </div>

        {/* Bottom Utility Bar */}
        <div className={`p-2 border-t border-white/[0.06] flex items-center text-[#B3B3B3] shrink-0 ${isCollapsed ? 'flex-col gap-1' : 'justify-around'}`}>
          <motion.button
            type="button"
            whileHover={{ scale: 1.12, y: -1 }}
            whileTap={{ scale: 0.88 }}
            transition={LUXURY_SPRING}
            onClick={() => setEqualizerOpen(true)}
            title="المعادل الصوتي (DSP)"
            className="p-2 rounded-lg hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <Sliders className="w-4 h-4" />
          </motion.button>
          <motion.button
            type="button"
            whileHover={{ scale: 1.12, y: -1 }}
            whileTap={{ scale: 0.88 }}
            transition={LUXURY_SPRING}
            onClick={onOpenImport}
            title={isRTL ? 'استيراد مجلد الأغاني' : 'Import Music Folder'}
            className="p-2 rounded-lg hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4" />
          </motion.button>
          <motion.button
            type="button"
            whileHover={{ scale: 1.12, y: -1 }}
            whileTap={{ scale: 0.88 }}
            transition={LUXURY_SPRING}
            onClick={() => setSettingsOpen(true)}
            title={isRTL ? 'الإعدادات' : 'Settings'}
            className="p-2 rounded-lg hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </motion.button>
        </div>
      </div>
    </aside>
  );
};
