import React, { useState, useRef, useEffect, useMemo } from 'react';
import { motion } from 'framer-motion';
import { usePlayerStore } from '../store/usePlayerStore';
import { fisherYatesShuffle } from '../utils/shuffle';
import { ListMusic, Plus, Play, Trash2, ArrowRight, Heart, MoreHorizontal, Radio, ListPlus, Clock, Shuffle, Pencil, Check, X, Share2, Users } from 'lucide-react';
import { formatTime } from './player/TimelineSlider';
import { useTranslation } from '../i18n/useTranslation';
import { triggerHaptic } from '../utils/haptics';
import { TrackActionSheet } from './library/TrackActionSheet';
import { MobileTrackRow } from './common/MobileTrackRow';
import { Track } from '../types';

export const PlaylistsView: React.FC = () => {
  const { t, isRTL, dir } = useTranslation();
  const playlists = usePlayerStore((state) => state.playlists);
  const rawTracks = usePlayerStore((state) => state.tracks);
  const catalogTracks = usePlayerStore((state) => state.catalogTracks);
  const tracks = useMemo(() => (rawTracks.length > 0 ? rawTracks : catalogTracks), [rawTracks, catalogTracks]);
  const createPlaylist = usePlayerStore((state) => state.createPlaylist);
  const renamePlaylist = usePlayerStore((state) => state.renamePlaylist);
  const deletePlaylist = usePlayerStore((state) => state.deletePlaylist);
  const removeTrackFromPlaylist = usePlayerStore((state) => state.removeTrackFromPlaylist);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const toggleFavorite = usePlayerStore((state) => state.toggleFavorite);
  const favorites = usePlayerStore((state) => state.favorites);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const togglePlayPause = usePlayerStore((state) => state.togglePlayPause);
  const addToQueue = usePlayerStore((state) => state.addToQueue);
  const playNextInQueue = usePlayerStore((state) => state.playNextInQueue);
  const addToast = usePlayerStore((state) => state.addToast);
  const selectedPlaylistId = usePlayerStore((state) => state.selectedPlaylistId);
  const setSelectedPlaylistId = usePlayerStore((state) => state.setSelectedPlaylistId);
  const setCollabPlaylistOpen = usePlayerStore((state) => state.setCollabPlaylistOpen);
  const openArtist = usePlayerStore((state) => state.openArtist);
  const openAlbum = usePlayerStore((state) => state.openAlbum);

  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [actionSheetTrack, setActionSheetTrack] = useState<Track | null>(null);

  const selectedPlaylist = playlists.find((p) => p.id === selectedPlaylistId);
  const playlistTracks = useMemo(() => {
    return selectedPlaylist
      ? tracks.filter((t) => selectedPlaylist.trackIds.includes(t.id))
      : [];
  }, [selectedPlaylist, tracks]);

  const [visibleCount, setVisibleCount] = useState(50);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleCount(50);
  }, [selectedPlaylistId]);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisibleCount((prev) => Math.min(prev + 50, playlistTracks.length));
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [playlistTracks.length]);

  const visibleTracks = useMemo(() => {
    return playlistTracks.slice(0, visibleCount);
  }, [playlistTracks, visibleCount]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;
    await createPlaylist(newPlaylistName.trim());
    addToast(`تم إنشاء قائمة: ${newPlaylistName.trim()}`, undefined, 'success');
    setNewPlaylistName('');
    setIsCreating(false);
  };

  const handlePlayAll = () => {
    if (playlistTracks.length > 0) {
      playTrack(playlistTracks[0], playlistTracks);
      addToast(`تشغيل قائمة: ${selectedPlaylist?.name}`, undefined, 'info');
    }
  };

  const handleShufflePlay = () => {
    if (playlistTracks.length === 0) return;
    triggerHaptic('light');
    const shuffled = fisherYatesShuffle(playlistTracks);
    playTrack(shuffled[0], shuffled);
    addToast(isRTL ? `تشغيل عشوائي: ${selectedPlaylist?.name}` : `Shuffle Play: ${selectedPlaylist?.name}`, undefined, 'info');
  };

  if (selectedPlaylist) {
    return (
      <motion.div
        key={`playlist-${selectedPlaylist.id}`}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
        className="space-y-4 pb-4 md:pb-16 w-full select-none overflow-x-clip pt-2"
      >
        {/* Back Button & Playlist Info */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              onClick={() => setSelectedPlaylistId(null)}
              className="p-2.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] text-white transition-colors cursor-pointer"
            >
              <ArrowRight className="w-5 h-5" />
            </motion.button>
            <div>
              {isRenaming ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!renameValue.trim()) return;
                    await renamePlaylist(selectedPlaylist.id, renameValue.trim());
                    addToast(isRTL ? 'تم تغيير اسم القائمة' : 'Playlist renamed', undefined, 'success');
                    setIsRenaming(false);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    autoFocus
                    className="h-9 px-3 rounded-xl bg-white/[0.08] border border-white/20 text-white font-bold text-sm focus:outline-none focus:border-[#1DB954]"
                    style={{ fontSize: '16px' }}
                  />
                  <button
                    type="submit"
                    className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors cursor-pointer"
                    title={isRTL ? 'حفظ' : 'Save'}
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsRenaming(false)}
                    className="p-2 rounded-xl bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                    title={isRTL ? 'إلغاء' : 'Cancel'}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-2">
                  <h2 className="text-xl sm:text-2xl md:text-3xl font-black text-white tracking-tight">{selectedPlaylist.name}</h2>
                  <button
                    onClick={() => {
                      setRenameValue(selectedPlaylist.name);
                      setIsRenaming(true);
                    }}
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    title={isRTL ? 'تعديل الاسم' : 'Rename'}
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                </div>
              )}
              <p className="text-xs text-zinc-400 mt-0.5 font-medium">
                {playlistTracks.length} مسار في هذه القائمة
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {playlistTracks.length > 0 && (
              <>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    triggerHaptic('light');
                    handlePlayAll();
                  }}
                  className="h-11 px-6 rounded-full bg-white hover:bg-zinc-100 text-[#09090B] font-bold text-xs sm:text-sm flex items-center gap-2 shadow-[0_6px_18px_rgba(0,0,0,0.4)] transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-[#09090B] text-[#09090B]" />
                  <span>{isRTL ? 'تشغيل الكل' : 'Play All'}</span>
                </motion.button>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={handleShufflePlay}
                  className="h-11 px-5 rounded-full bg-[#1C1C22] hover:bg-[#26262E] border border-white/[0.09] text-white font-semibold text-xs sm:text-sm flex items-center gap-2 transition-colors cursor-pointer"
                  title={isRTL ? 'تشغيل عشوائي' : 'Shuffle Play'}
                >
                  <Shuffle className="w-4 h-4 text-zinc-200" />
                  <span className="hidden sm:inline">{isRTL ? 'عشوائي' : 'Shuffle'}</span>
                </motion.button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setCollabPlaylistOpen(true, selectedPlaylist.id, selectedPlaylist.shareCode || null);
              }}
              className="h-11 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-white font-bold text-xs sm:text-sm flex items-center gap-2 active:scale-[0.95] transition-transform duration-75 cursor-pointer"
              title={t.sharePlaylistAction}
              aria-label={t.sharePlaylistAction}
            >
              <Share2 className="w-4 h-4 text-[#1DB954]" />
              <span className="hidden sm:inline">{t.sharePlaylistAction}</span>
            </button>
            <button
              onClick={() => {
                triggerHaptic('medium');
                deletePlaylist(selectedPlaylist.id);
                addToast(isRTL ? 'تم حذف قائمة التشغيل' : 'Playlist deleted', undefined, 'info');
                setSelectedPlaylistId(null);
              }}
              className="h-11 w-11 rounded-full bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 flex items-center justify-center transition-colors cursor-pointer active:scale-[0.93] duration-75"
              title={isRTL ? 'حذف القائمة' : 'Delete Playlist'}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tracks List */}
        {playlistTracks.length > 0 ? (
          <div>
            {/* Mobile Fast Track List (120fps Native Rows + Swipe-to-Queue) */}
            <div className="block md:hidden space-y-1">
              {visibleTracks.map((track) => (
                <MobileTrackRow
                  key={track.id}
                  track={track}
                  trackList={playlistTracks}
                  onOpenActionSheet={(t) => setActionSheetTrack(t)}
                />
              ))}
            </div>

            {/* Desktop Table View */}
            <div dir={dir} className="hidden md:block w-full max-w-full space-y-1">
              <div className="grid grid-cols-[40px_48px_minmax(180px,2fr)_minmax(120px,1.2fr)_44px_44px_60px_44px] items-center gap-4 px-4 py-3 text-xs font-bold text-zinc-400 border-b border-white/[0.08] select-none uppercase tracking-wider">
                <span className="text-center font-mono">#</span>
                <span>{isRTL ? 'الغلاف' : 'Cover'}</span>
                <span>{isRTL ? 'العنوان والفنان' : 'Title & Artist'}</span>
                <span>{isRTL ? 'الألبوم' : 'Album'}</span>
                <span className="text-center"><Heart className="w-3.5 h-3.5 mx-auto opacity-70" /></span>
                <span className="text-center"><ListPlus className="w-3.5 h-3.5 mx-auto opacity-70" /></span>
                <span className="text-end font-mono flex items-center justify-end gap-1"><Clock className="w-3 h-3" /><span>{isRTL ? 'المدة' : 'Time'}</span></span>
                <span />
              </div>

            {visibleTracks.map((track, idx) => {
              const isCur = currentTrack?.id === track.id;
              const isFav = favorites.includes(track.id);
              const isNextUp = usePlayerStore.getState().nextUpTrackId === track.id;

              return (
                <div
                  key={track.id}
                  onClick={() => (isCur ? togglePlayPause() : playTrack(track, playlistTracks))}
                  className={`group grid grid-cols-[40px_48px_minmax(180px,2fr)_minmax(120px,1.2fr)_44px_44px_60px_44px] items-center gap-4 px-4 py-2.5 rounded-2xl cursor-pointer transition-colors duration-150 select-none my-0.5 ${
                    isCur
                      ? 'bg-white/[0.08] border border-[#1DB954]/40 shadow-lg shadow-black/40'
                      : isNextUp
                      ? 'bg-white/[0.05] border border-[#1DB954]/30'
                      : 'bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06]'
                  }`}
                >
                    <div className="text-center flex items-center justify-center">
                      {isCur && isPlaying ? (
                        <div className="flex items-end gap-[3px] h-3.5">
                          <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-1 h-full" />
                          <span className="w-1 bg-[#1ED760] rounded-full aura-soundbar-2 h-2/3" />
                          <span className="w-1 bg-[#1DB954] rounded-full aura-soundbar-3 h-4/5" />
                        </div>
                      ) : (
                        <span className={`text-xs font-mono group-hover:hidden ${isCur ? 'text-[#1DB954] font-bold' : 'text-zinc-500'}`}>
                          {idx + 1}
                        </span>
                      )}
                      <Play className="w-3.5 h-3.5 text-white hidden group-hover:block fill-white" />
                    </div>

                    <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-black/60 border border-white/10 shadow-sm flex-shrink-0">
                      <img src={track.artworkUrl || './logo.svg'} alt={track.title} className="w-full h-full object-cover" />
                    </div>

                    <div className="min-w-0 pe-2">
                      <div className="flex items-center gap-2">
                        <h4 className={`text-sm md:text-[15px] font-bold truncate tracking-tight ${isCur ? 'text-[#1DB954]' : 'text-white'}`}>
                          <bdi dir="auto">{track.title}</bdi>
                        </h4>
                        {isNextUp && (
                          <span className="inline-flex items-center gap-1 text-[9px] text-[#1DB954] bg-[#1DB954]/15 px-2 py-0.5 rounded-full border border-[#1DB954]/35 font-bold flex-shrink-0">
                            <ListPlus className="w-2.5 h-2.5" />
                            <span>{isRTL ? 'التالية' : 'Next'}</span>
                          </span>
                        )}
                      </div>
                      <p
                        onClick={(e) => {
                          e.stopPropagation();
                          if (track.artist) openArtist(track.artist);
                        }}
                        className="text-xs text-zinc-400 hover:text-white hover:underline cursor-pointer truncate mt-0.5 font-medium transition-colors"
                      >
                        <bdi dir="auto">{track.artist}</bdi>
                      </p>
                    </div>

                    <div className="hidden md:block text-xs text-zinc-400 truncate font-medium">
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          if (track.album) openAlbum(track.album, track.artist);
                        }}
                        className={track.album ? 'hover:text-white hover:underline cursor-pointer transition-colors' : ''}
                      >
                        <bdi dir="auto">{track.album || (isRTL ? 'أغنية منفردة' : 'Single')}</bdi>
                      </span>
                    </div>

                    <div className="text-center">
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleFavorite(track.id); }}
                        className="p-2 rounded-full hover:bg-white/10 cursor-pointer"
                      >
                        <Heart className={`w-4 h-4 ${isFav ? 'text-[#1DB954] fill-[#1DB954]' : 'text-zinc-600'}`} />
                      </button>
                    </div>

                    {/* Quick Add to Queue */}
                    <div className="text-center">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerHaptic('success');
                          addToQueue(track);
                        }}
                        className="p-2 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer active:scale-90"
                        title={isRTL ? 'إضافة إلى قائمة الانتظار' : 'Add to Queue'}
                      >
                        <ListPlus className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="text-xs font-mono text-zinc-400 text-end tabular-nums">{formatTime(track.duration)}</div>

                    <div className="relative group/menu">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (window.innerWidth < 768) {
                            setActionSheetTrack(track);
                          }
                        }}
                        className="p-2 text-zinc-400 hover:text-white cursor-pointer"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                      <div className="hidden group-hover/menu:block absolute end-0 top-8 z-30 w-44 bg-[#0d0d14]/95 border border-white/[0.12] backdrop-blur-2xl rounded-2xl p-1.5 shadow-2xl space-y-1">
                        <button onClick={(e) => { e.stopPropagation(); playNextInQueue(track); }} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-white hover:bg-white/10 text-start cursor-pointer">
                          <ListPlus className="w-3.5 h-3.5 text-[#1DB954]" />
                          <span>{isRTL ? 'تشغيل التالي مباشرة' : 'Play Next'}</span>
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); addToQueue(track); }} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-white hover:bg-white/10 text-start cursor-pointer">
                          <Radio className="w-3.5 h-3.5 text-[#1DB954]" />
                          <span>{isRTL ? 'إضافة للانتظار' : 'Add to Queue'}</span>
                        </button>
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            await removeTrackFromPlaylist(selectedPlaylist.id, track.id);
                            addToast(isRTL ? 'تمت إزالة الأغنية من القائمة' : 'Removed from playlist', undefined, 'info');
                          }}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-red-400 hover:bg-red-500/10 text-start cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-red-400" />
                          <span>{isRTL ? 'إزالة من القائمة' : 'Remove from playlist'}</span>
                        </button>
                      </div>
                    </div>
                </div>
              );
            })}
            </div>

            {visibleTracks.length < playlistTracks.length && (
              <div ref={loadMoreRef} className="h-10 w-full flex items-center justify-center py-2">
                <div className="w-5 h-5 rounded-full border-2 border-white/20 border-t-[#1DB954] animate-spin" />
              </div>
            )}
          </div>
        ) : (
          <div className="text-center py-20 text-zinc-400 text-sm border border-dashed border-white/10 rounded-3xl">
            لا توجد أغانٍ في هذه القائمة بعد. يمكنك إضافة أي أغنية من القائمة الرئيسية عبر قائمة الخيارات (...).
          </div>
        )}

        {/* Track Action Sheet */}
        <TrackActionSheet
          track={actionSheetTrack}
          isOpen={!!actionSheetTrack}
          onClose={() => setActionSheetTrack(null)}
          currentPlaylistId={selectedPlaylist.id}
        />
      </motion.div>
    );
  }

  return (
    <div className="space-y-4 pb-4 md:pb-16 w-full select-none overflow-x-hidden pt-2" dir={dir}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-white">قوائم التشغيل الخاصة</h2>
          <p className="text-xs text-zinc-400 mt-0.5 font-medium">قم بتنظيم أغانيك حسب المود والأنواع</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setCollabPlaylistOpen(true, null, null);
            }}
            className="px-3.5 py-2 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Users className="w-3.5 h-3.5 text-[#1DB954]" />
            <span className="hidden sm:inline">{t.joinSharedPlaylist}</span>
          </button>
          <button
            onClick={() => {
              triggerHaptic('light');
              setIsCreating(!isCreating);
            }}
            className="px-4 py-2 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black font-bold text-xs flex items-center gap-1.5 transition-colors shadow-md shadow-black/40 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>{isRTL ? 'قائمة جديدة' : 'New Playlist'}</span>
          </button>
        </div>
      </div>

      {/* Create Playlist Form */}
      {isCreating && (
        <form
          onSubmit={handleCreate}
          className="p-3.5 rounded-2xl bg-white/[0.04] border border-[#1DB954]/30 flex items-center gap-2.5 animate-fadeIn"
        >
          <input
            type="text"
            placeholder="اسم قائمة التشغيل (مثال: أغاني الخط السريع، ليلية...)"
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            style={{ fontSize: '16px' }}
            className="flex-1 bg-white/[0.05] border border-white/10 rounded-xl px-3.5 py-2 text-base sm:text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-[#1DB954] transition-colors"
            autoFocus
          />
          <button type="submit" className="px-4 py-2 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black text-xs font-bold transition-colors shadow-md shadow-black/40 cursor-pointer">
            إنشاء
          </button>
          <button type="button" onClick={() => setIsCreating(false)} className="px-3 py-2 rounded-full bg-white/5 text-zinc-400 text-xs hover:text-white cursor-pointer aura-tap-btn">
            إلغاء
          </button>
        </form>
      )}

      {/* Playlists Grid (Standardized 2-Column Mobile Grid) */}
      {playlists.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
          {playlists.map((pl) => (
            <div
              key={pl.id}
              onClick={() => {
                triggerHaptic('light');
                setSelectedPlaylistId(pl.id);
              }}
              className="group p-3 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] active:bg-white/[0.12] border border-white/[0.08] hover:border-[#1DB954]/40 transition-colors cursor-pointer space-y-2.5 aura-tap-btn"
            >
              <div className="w-full aspect-square rounded-xl bg-gradient-to-tr from-[#1DB954]/20 via-[#1ED760]/15 to-purple-500/10 border border-white/10 flex items-center justify-center group-hover:scale-105 transition-transform">
                <ListMusic className="w-8 h-8 sm:w-10 sm:h-10 text-[#1ED760]" />
              </div>
              <div className="min-w-0">
                <h4 className="font-bold text-white text-xs sm:text-sm truncate">{pl.name}</h4>
                <p className="text-[10px] sm:text-xs text-zinc-400 mt-0.5">{pl.trackIds.length} أغنية</p>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-center py-16 space-y-4 rounded-3xl bg-white/[0.03] border border-dashed border-white/10 p-6">
          <ListMusic className="w-12 h-12 mx-auto text-[#1DB954]" />
          <h4 className="text-sm sm:text-base font-bold text-white">{isRTL ? 'لا توجد قوائم تشغيل بعد' : 'No playlists yet'}</h4>
          <p className="text-xs text-zinc-400 max-w-sm mx-auto">
            {isRTL
              ? 'أنشئ قائمتك الأولى أو أضف أغانٍ من البحث.'
              : 'Create your first playlist or add songs from search.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
            <button
              onClick={() => {
                triggerHaptic('light');
                setIsCreating(true);
              }}
              className="w-full sm:w-auto px-6 py-2.5 rounded-full bg-[#1DB954] hover:bg-[#1ED760] text-black text-xs font-bold transition-[color,background-color,border-color,transform] shadow-md shadow-black/40 hover:scale-105 active:scale-95 cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isRTL ? 'إنشاء قائمة جديدة' : 'Create New Playlist'}</span>
            </button>
            <button
              onClick={() => usePlayerStore.getState().setActiveTab('search')}
              className="w-full sm:w-auto px-6 py-2.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/[0.1] text-white text-xs font-bold transition-[color,background-color,border-color,transform] cursor-pointer active:scale-95 flex items-center justify-center gap-1.5"
            >
              <span>{isRTL ? 'استكشف الأغاني في البحث' : 'Explore & Search'}</span>
            </button>
          </div>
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
