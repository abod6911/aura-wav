import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { APPLE_SPRING_SHEET, BACKDROP_VARIANTS } from '../../utils/motion';
import {
  Share2,
  Users,
  Copy,
  Check,
  X,
  Link2,
  Shield,
  Radio,
  WifiOff,
  Loader2,
} from 'lucide-react';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import {
  checkCollabAvailability,
  collaborativePlaylistService,
  mergePlaylistTrackIds,
  type PlaylistCollaborator,
  type SharedPlaylistRecord,
} from '../../services/collaborativePlaylistService';
import { AppleSwitch } from '../common/AppleSwitch';

export const CollaborativePlaylistModal: React.FC = () => {
  const { t, isRTL, dir } = useTranslation();
  const isOpen = usePlayerStore((state) => state.isCollabPlaylistOpen);
  const targetPlaylistId = usePlayerStore((state) => state.collabPlaylistTargetId);
  const pendingShareCode = usePlayerStore((state) => state.pendingCollabShareCode);
  const setCollabPlaylistOpen = usePlayerStore((state) => state.setCollabPlaylistOpen);
  const playlists = usePlayerStore((state) => state.playlists);
  const currentUser = usePlayerStore((state) => state.currentUser);
  const syncSharedPlaylistToLocal = usePlayerStore((state) => state.syncSharedPlaylistToLocal);
  const setSelectedPlaylistId = usePlayerStore((state) => state.setSelectedPlaylistId);
  const setActiveTab = usePlayerStore((state) => state.setActiveTab);
  const addToast = usePlayerStore((state) => state.addToast);

  const targetPlaylist = useMemo(
    () => playlists.find((p) => p.id === targetPlaylistId) || null,
    [playlists, targetPlaylistId]
  );

  const [mode, setMode] = useState<'share' | 'join'>(pendingShareCode ? 'join' : 'share');
  const [joinCodeInput, setJoinCodeInput] = useState(pendingShareCode || '');
  const [activeShared, setActiveShared] = useState<SharedPlaylistRecord | null>(null);
  const [collaborators, setCollaborators] = useState<PlaylistCollaborator[]>([]);
  const [allowEditors, setAllowEditors] = useState(true);
  const [copied, setCopied] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  const availability = checkCollabAvailability(currentUser);

  useEffect(() => {
    if (pendingShareCode) {
      setJoinCodeInput(pendingShareCode.toUpperCase());
      setMode('join');
    } else if (targetPlaylist) {
      setMode('share');
    }
  }, [pendingShareCode, targetPlaylist]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCollabPlaylistOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCollabPlaylistOpen]);

  // Realtime channel subscription for collaborative track edits & member changes
  useEffect(() => {
    if (!activeShared?.id || !availability.available) return;

    const refreshMembers = () => {
      void collaborativePlaylistService
        .fetchCollaborators(activeShared.id, currentUser)
        .then(setCollaborators)
        .catch(() => {});
    };

    refreshMembers();

    const unsubscribe = collaborativePlaylistService.subscribeToPlaylist(activeShared.id, {
      onTracksUpdated: (remoteIds) => {
        setActiveShared((prev) => (prev ? { ...prev, track_ids: remoteIds } : prev));
        void syncSharedPlaylistToLocal({
          name: activeShared.name,
          trackIds: mergePlaylistTrackIds(
            targetPlaylist?.trackIds || [],
            remoteIds,
            'remote_authoritative'
          ),
          localPlaylistId: targetPlaylist?.id || null,
          sharedPlaylistId: activeShared.id,
          shareCode: activeShared.share_code,
        });
      },
      onCollaboratorsChanged: refreshMembers,
    });

    return () => {
      unsubscribe();
    };
  }, [
    activeShared?.id,
    activeShared?.name,
    activeShared?.share_code,
    availability.available,
    currentUser,
    syncSharedPlaylistToLocal,
    targetPlaylist?.id,
    targetPlaylist?.trackIds,
  ]);

  const getShareUrl = useCallback((code: string) => {
    if (typeof window === 'undefined') return code;
    const url = new URL(window.location.href);
    url.searchParams.set('playlist', code);
    return url.toString();
  }, []);

  const handleCopyInvite = async (code: string) => {
    const url = getShareUrl(code);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      setCopied(true);
      addToast(t.linkCopied, undefined, 'success');
      setTimeout(() => setCopied(false), 2200);
    } catch {
      addToast(code, undefined, 'info');
    }
  };

  const handlePublish = async () => {
    if (!targetPlaylist || !availability.available) return;
    setIsBusy(true);
    try {
      const created = await collaborativePlaylistService.createSharedPlaylist({
        name: targetPlaylist.name,
        trackIds: targetPlaylist.trackIds,
        isPublic: false,
        allowCollaborators: allowEditors,
        currentUser,
      });
      setActiveShared(created);
      await syncSharedPlaylistToLocal({
        name: created.name,
        trackIds: created.track_ids,
        localPlaylistId: targetPlaylist.id,
        sharedPlaylistId: created.id,
        shareCode: created.share_code,
      });
      addToast(
        isRTL ? `تم تفعيل المشاركة: ${created.share_code}` : `Playlist shared: ${created.share_code}`,
        undefined,
        'success'
      );
    } catch {
      addToast(
        isRTL ? 'تعذر نشر القائمة السحابية' : 'Failed to publish shared playlist',
        undefined,
        'warning'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (!code || !availability.available) return;
    setIsBusy(true);
    try {
      const joined = await collaborativePlaylistService.joinSharedPlaylist(code, currentUser);
      setActiveShared(joined);
      const localId = await syncSharedPlaylistToLocal({
        name: joined.name,
        trackIds: joined.track_ids,
        sharedPlaylistId: joined.id,
        shareCode: joined.share_code,
      });
      setActiveTab('playlists');
      setSelectedPlaylistId(localId);
      addToast(
        isRTL ? `تم الانضمام للقائمة: ${joined.name}` : `Joined playlist: ${joined.name}`,
        undefined,
        'success'
      );
    } catch {
      addToast(
        isRTL ? 'رمز القائمة غير صالح أو غير متاح' : 'Invalid or unavailable playlist code',
        undefined,
        'warning'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleEditors = async (nextVal: boolean) => {
    setAllowEditors(nextVal);
    if (!activeShared || !availability.available) return;
    try {
      await collaborativePlaylistService.updateSharingSettings(
        activeShared.id,
        { allow_collaborators: nextVal },
        currentUser
      );
      setActiveShared((prev) => (prev ? { ...prev, allow_collaborators: nextVal } : prev));
    } catch {}
  };

  const displayShareCode = activeShared?.share_code || targetPlaylist?.shareCode || null;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="collab-playlist-root"
          role="dialog"
          aria-modal="true"
          aria-label={t.collaboratePlaylist}
          dir={dir}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 1 }}
          className="fixed inset-0 z-70 flex items-end sm:items-center justify-center p-0 sm:p-4 select-none"
        >
          <motion.div
            variants={BACKDROP_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={() => setCollabPlaylistOpen(false)}
            className="fixed inset-0 bg-black/72 cursor-pointer"
          />

          <motion.div
            initial={{ opacity: 0, y: 40, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 40, scale: 0.96 }}
            transition={APPLE_SPRING_SHEET}
            className="ios-liquid-sheet relative z-10 w-full sm:max-w-lg border-t sm:border border-white/[0.14] rounded-t-[32px] sm:rounded-3xl p-5 sm:p-6 overflow-hidden"
          >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#1DB954] text-black flex items-center justify-center shrink-0">
              <Share2 className="w-5 h-5 stroke-[2.3]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-black text-white truncate">
                {t.collaboratePlaylist}
              </h3>
              <p className="text-[11px] text-zinc-400 truncate">
                <bdi dir="auto">
                  {activeShared?.name ||
                    targetPlaylist?.name ||
                    (isRTL ? 'مزامنة القوائم لحظياً عبر Realtime' : 'Real-time cloud playlist sync')}
                </bdi>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setCollabPlaylistOpen(false)}
            className="w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            aria-label={t.close}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="pt-4 space-y-4">
          {!availability.available && (
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs leading-relaxed flex items-start gap-2.5">
              {availability.reason === 'offline' ? (
                <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <Shield className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>
                {availability.reason === 'guest_restricted'
                  ? t.collabGuestNotice
                  : availability.reason === 'offline'
                  ? isRTL
                    ? 'أنت غير متصل بالإنترنت حالياً.'
                    : 'You appear to be offline.'
                  : isRTL
                  ? 'خدمة السحابة غير مهيأة في هذه البيئة.'
                  : 'Cloud Realtime credentials are not configured in this environment.'}
              </span>
            </div>
          )}

          {/* Tab Switcher */}
          <div className="flex rounded-2xl bg-white/[0.05] p-1 border border-white/10">
            <button
              type="button"
              onClick={() => setMode('share')}
              className={`flex-1 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                mode === 'share' ? 'bg-[#1DB954] text-black font-extrabold' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {t.sharePlaylistAction}
            </button>
            <button
              type="button"
              onClick={() => setMode('join')}
              className={`flex-1 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                mode === 'join' ? 'bg-[#1DB954] text-black font-extrabold' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {t.joinSharedPlaylist}
            </button>
          </div>

          {mode === 'share' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-xs font-bold text-white block">
                    {t.allowCollaboratorsLabel}
                  </span>
                  <span className="text-[11px] text-zinc-400 block mt-0.5">
                    {isRTL
                      ? 'يمكن للأصدقاء إضافة أو ترتيب المسارات فوراً'
                      : 'Friends with the invite code can add & reorder tracks live'}
                  </span>
                </div>
                <AppleSwitch
                  checked={allowEditors}
                  onChange={handleToggleEditors}
                  activeColor="bg-[#1DB954]"
                  label={t.allowCollaboratorsLabel}
                />
              </div>

              {displayShareCode ? (
                <div className="p-4 rounded-2xl bg-white/[0.04] border border-[#1DB954]/30 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5" />
                      {isRTL ? 'رمز الدعوة المباشر' : 'Live Share Code'}
                    </span>
                    <span className="text-[11px] text-zinc-400 font-mono tabular-nums">
                      {collaborators.length || 1} {isRTL ? 'متعاون' : 'members'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="font-mono text-lg sm:text-xl font-black text-white tracking-wider bg-black/40 px-3.5 py-2 rounded-xl border border-white/10 select-all">
                      {displayShareCode}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyInvite(displayShareCode)}
                      className="px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/10 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                      <span>{copied ? (isRTL ? 'تم النسخ' : 'Copied') : t.copyInviteLink}</span>
                    </button>
                  </div>

                  {collaborators.length > 0 && (
                    <div className="pt-2 border-t border-white/[0.08] flex flex-wrap gap-1.5">
                      {collaborators.map((c) => (
                        <span
                          key={c.user_id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/[0.1] text-[11px] text-zinc-200"
                        >
                          <Users className="w-3 h-3 text-[#1DB954]" />
                          <bdi dir="auto">{c.display_name}</bdi>
                          <span className="text-[9px] uppercase font-mono text-zinc-400">({c.role})</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!targetPlaylist || !availability.available || isBusy}
                  onClick={handlePublish}
                  className="w-full py-3.5 px-4 rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-black font-black text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                  <span>
                    {targetPlaylist
                      ? isRTL
                        ? 'إنشاء رابط دعوة تعاوني'
                        : 'Create Collaborative Invite Link'
                      : isRTL
                      ? 'اختر قائمة تشغيل أولاً للمشاركة'
                      : 'Open a playlist first to share it'}
                  </span>
                </button>
              )}
            </div>
          ) : (
            <form onSubmit={handleJoin} className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-zinc-300 block">
                  {isRTL ? 'أدخل رمز القائمة المشتركة' : 'Enter Shared Playlist Code'}
                </label>
                <input
                  type="text"
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                  placeholder="PL-XXXXXXXX"
                  disabled={!availability.available}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck="false"
                  className="w-full px-4 py-3 rounded-2xl bg-white/[0.06] border border-white/14 text-white placeholder-zinc-500 font-mono text-base focus:outline-none focus:border-[#1DB954] disabled:opacity-50"
                  style={{ fontSize: '16px' }}
                />
              </div>

              <button
                type="submit"
                disabled={!availability.available || isBusy || !joinCodeInput.trim()}
                className="w-full py-3.5 px-4 rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-black font-black text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
                <span>{t.joinSharedPlaylist}</span>
              </button>
            </form>
          )}
        </div>
      </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default CollaborativePlaylistModal;
