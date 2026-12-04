import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { APPLE_SPRING_SHEET } from '../../utils/motion';
import { usePlayerStore } from '../../store/usePlayerStore';
import { useTranslation } from '../../i18n/useTranslation';
import { syncPartyService, SyncRoomState } from '../../services/syncPartyService';
import {
  Radio,
  Users,
  Share2,
  Copy,
  Check,
  X,
  LogOut,
  Wifi,
  Headphones,
  Zap,
} from 'lucide-react';

export const SyncPartyModal: React.FC = () => {
  const { t, isRTL, dir } = useTranslation();
  const isSyncPartyOpen = usePlayerStore((state) => state.isSyncPartyOpen);
  const setSyncPartyOpen = usePlayerStore((state) => state.setSyncPartyOpen);
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const currentUser = usePlayerStore((state) => state.currentUser);
  const isOnline = usePlayerStore((state) => state.isOnline);
  const addToast = usePlayerStore((state) => state.addToast);

  const [roomState, setRoomState] = useState<SyncRoomState>(syncPartyService.getState());
  const [activeTab, setActiveTab] = useState<'host' | 'join'>('host');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const availability = syncPartyService.getAvailability();
  const canConnect = isOnline && availability.available;
  const safeDisplayName =
    currentUser && !currentUser.isGuest && currentUser.name
      ? currentUser.name
      : isRTL
      ? 'مستمع'
      : 'Listener';

  // Subscribe to real-time sync party state and prefill invite link code if present
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const codeParam = new URLSearchParams(window.location.search).get('party');
      if (codeParam && codeParam.trim()) {
        setJoinCodeInput(codeParam.trim().toUpperCase());
        setActiveTab('join');
      }
    }
    const unsubscribe = syncPartyService.subscribe((state) => {
      setRoomState(state);
    });
    return () => unsubscribe();
  }, []);

  // Handle ESC key to dismiss
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSyncPartyOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setSyncPartyOpen]);

  const getInviteUrl = useCallback((code: string) => {
    if (typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    url.searchParams.set('party', code);
    return url.toString();
  }, []);

  const handleCopyLink = async () => {
    if (!roomState.roomId) return;
    const inviteUrl = getInviteUrl(roomState.roomId);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
      } else {
        // Fallback for older webviews
        const el = document.createElement('textarea');
        el.value = inviteUrl;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopied(true);
      addToast(t.linkCopied, undefined, 'success');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      addToast(t.linkCopied, undefined, 'info');
    }
  };

  const handleShare = async () => {
    if (!roomState.roomId) return;
    const inviteUrl = getInviteUrl(roomState.roomId);
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: `AURA.WAV Sync Party`,
          text: isRTL
            ? `انضم إلى جلسة الاستماع معي على AURA.WAV! رمز الغرفة: ${roomState.roomId}`
            : `Join my live listening session on AURA.WAV! Room Code: ${roomState.roomId}`,
          url: inviteUrl,
        });
      } catch {
        // Share cancelled or unsupported; fallback to copy
        handleCopyLink();
      }
    } else {
      handleCopyLink();
    }
  };

  const handleHostRoom = async () => {
    if (!canConnect) {
      addToast(
        availability.reason === 'unconfigured'
          ? (isRTL ? 'مزامنة Aura Jam تتطلب اتصال السحابة' : 'Aura Jam requires cloud configuration')
          : (isRTL ? 'أنت غير متصل بالإنترنت حالياً' : 'You are currently offline'),
        undefined,
        'warning'
      );
      return;
    }
    setIsSubmitting(true);
    try {
      await syncPartyService.hostRoom(undefined, safeDisplayName);
      addToast(isRTL ? 'تم إنشاء غرفة الاستماع بنجاح' : 'Listening room created successfully', undefined, 'success');
    } catch {
      addToast(isRTL ? 'تعذر إنشاء الغرفة' : 'Failed to host room', undefined, 'warning');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (!code) return;
    if (!canConnect) {
      addToast(
        availability.reason === 'unconfigured'
          ? (isRTL ? 'مزامنة Aura Jam تتطلب اتصال السحابة' : 'Aura Jam requires cloud configuration')
          : (isRTL ? 'أنت غير متصل بالإنترنت حالياً' : 'You are currently offline'),
        undefined,
        'warning'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      await syncPartyService.joinRoom(code, safeDisplayName);
      addToast(isRTL ? `تم الانضمام إلى الغرفة: ${code}` : `Joined room: ${code}`, undefined, 'success');
    } catch {
      addToast(isRTL ? 'فشل الانضمام إلى الغرفة' : 'Failed to join room', undefined, 'warning');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLeaveRoom = async () => {
    await syncPartyService.leaveRoom();
    addToast(isRTL ? 'تمت مغادرة جلسة الاستماع' : 'Left listening party', undefined, 'info');
  };

  const isInRoom = !!roomState.roomId;

  return (
    <AnimatePresence>
      {isSyncPartyOpen && (
    <motion.div
      key="sync-party-root"
      role="dialog"
      aria-modal="true"
      aria-label={t.syncParty}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-70 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/72 select-none"
      dir={dir}
    >
      {/* Backdrop click dismiss */}
      <div
        onClick={() => setSyncPartyOpen(false)}
        className="absolute inset-0 -z-10"
      />

      <motion.div
        initial={{ opacity: 0, y: 40, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 40, scale: 0.96 }}
        transition={APPLE_SPRING_SHEET}
        className="ios-liquid-sheet w-full sm:max-w-lg border-t sm:border border-white/[0.14] rounded-t-[32px] sm:rounded-3xl p-5 sm:p-6 relative overflow-hidden pt-[max(1.25rem,env(safe-area-inset-top,1.25rem))] pb-[max(1.5rem,env(safe-area-inset-bottom,1.5rem))]"
      >
        {/* Ambient Radial Accent Illumination */}
        <div className="absolute -top-20 -right-20 w-64 h-64 bg-[#1DB954]/10 rounded-full blur-3xl pointer-events-none -z-10" />
        <div className="absolute -bottom-20 -left-20 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none -z-10" />

        {/* Modal Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08] relative z-10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#1DB954] text-black shadow-md shadow-black/40 flex-shrink-0 flex items-center justify-center">
              <Radio className={`w-5 h-5 text-black stroke-[2.5] ${isInRoom ? 'animate-pulse' : ''}`} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-base sm:text-lg font-black text-white truncate">
                  {t.syncParty}
                </h3>
                {isInRoom && (
                  <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-[#1DB954]/20 text-[#1DB954] border border-[#1DB954]/40 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#1DB954]" />
                    {t.liveSynced}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-400 truncate">
                {isInRoom ? t.partyActive : t.partyHostDesc}
              </p>
            </div>
          </div>

          <button
            onClick={() => setSyncPartyOpen(false)}
            className="w-9 h-9 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer flex-shrink-0"
            title={t.close}
            aria-label={t.close}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="pt-4 space-y-4">
          {isInRoom ? (
            /* ========================================================================= */
            /* ACTIVE PARTY DASHBOARD                                                   */
            /* ========================================================================= */
            <div className="space-y-4">
              {/* Active Room Code Card */}
              <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                    {t.roomCode}
                  </span>
                  <span className="apple-badge bg-emerald-500/15 border-emerald-500/30 text-emerald-400 text-[10px]">
                    <Wifi className="w-2.5 h-2.5" />
                    {roomState.isHost ? (isRTL ? 'المضيف (Host)' : 'Host') : (isRTL ? 'مستمع (Listener)' : 'Listener')}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-2xl sm:text-3xl font-black text-white tracking-widest bg-black/40 px-3.5 py-1.5 rounded-xl border border-white/10 select-all">
                    {roomState.roomId}
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className={`p-2.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                        copied
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                          : 'bg-white/[0.08] hover:bg-white/[0.14] border-white/10 text-white'
                      }`}
                      title={t.copyInviteLink}
                    >
                      {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                      <span className="hidden xs:inline">{copied ? (isRTL ? 'تم النسخ' : 'Copied') : t.copyInviteLink}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleShare}
                      className="p-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-white border border-white/10 text-xs font-bold flex items-center gap-1.5 cursor-pointer active:scale-95 transition-transform"
                      title={t.shareInvite}
                    >
                      <Share2 className="w-4 h-4" />
                      <span className="hidden xs:inline">{t.shareInvite}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Live Session Telemetry Badges */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20">
                    <Users className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] text-zinc-400 block font-medium">
                      {isRTL ? 'المستمعون المتصلون' : 'Live Participants'}
                    </span>
                    <span className="text-sm font-bold text-white font-mono tabular-nums">
                      {roomState.participantCount} {t.listenersCount}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400 border border-purple-500/20">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] text-zinc-400 block font-medium">
                      {isRTL ? 'الانجراف الزمني' : 'Clock Drift'}
                    </span>
                    <span className="text-sm font-bold text-white font-mono tabular-nums">
                      {Math.abs(roomState.driftMs)}ms
                    </span>
                  </div>
                </div>
              </div>

              {/* Ephemeral Realtime Presence List */}
              {roomState.participants.length > 0 && (
                <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                  <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                    {isRTL ? 'المتصلون الآن' : 'In Session'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {roomState.participants.map((peer) => (
                      <span
                        key={peer.peerId}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                          peer.isHost
                            ? 'bg-[#1DB954]/15 border-[#1DB954]/35 text-[#1DB954]'
                            : 'bg-white/[0.06] border-white/[0.1] text-zinc-200'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${peer.isHost ? 'bg-[#1DB954]' : 'bg-emerald-400'}`} />
                        <bdi dir="auto">{peer.name}</bdi>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Currently Syncing Track Preview */}
              {currentTrack && (
                <div className="p-3 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center gap-3">
                  <img
                    src={currentTrack.artworkUrl || './logo.svg'}
                    alt={currentTrack.title}
                    className="w-11 h-11 rounded-xl object-cover border border-white/10 flex-shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Headphones className="w-3 h-3 text-[#1DB954]" />
                      <span className="text-[10px] text-[#1DB954] font-bold uppercase tracking-wider">
                        {isRTL ? 'المسار المتزامن' : 'Synced Track'}
                      </span>
                    </div>
                    <h5 className="text-xs font-bold text-white truncate"><bdi dir="auto">{currentTrack.title}</bdi></h5>
                    <p className="text-[11px] text-zinc-400 truncate mt-0.5"><bdi dir="auto">{currentTrack.artist}</bdi></p>
                  </div>
                </div>
              )}

              {/* Leave Party Button */}
              <button
                type="button"
                onClick={handleLeaveRoom}
                className="w-full py-3 px-4 rounded-2xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 hover:text-red-200 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>{t.leaveParty}</span>
              </button>
            </div>
          ) : (
            /* ========================================================================= */
            /* INACTIVE STATE: HOST OR JOIN                                             */
            /* ========================================================================= */
            <div className="space-y-4">
              {!canConnect && (
                <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-200 text-xs leading-relaxed">
                  {availability.reason === 'unconfigured'
                    ? isRTL
                      ? 'البث الجماعي Aura Jam غير مفعّل لأن إعدادات السحابة غير مهيأة في هذه البيئة.'
                      : 'Aura Jam live rooms are disabled because cloud Realtime credentials are not configured.'
                    : isRTL
                    ? 'أنت غير متصل بالإنترنت حالياً. أعد الاتصال لاستضافة جلسة أو الانضمام إليها.'
                    : 'You appear to be offline. Reconnect to host or join a live Aura Jam.'}
                </div>
              )}

              {/* Tab Selector */}
              <div className="flex rounded-2xl bg-white/[0.05] p-1 border border-white/10">
                <button
                  type="button"
                  onClick={() => setActiveTab('host')}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'host'
                      ? 'bg-[#1DB954] text-black font-extrabold shadow-sm'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>{t.hostParty}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('join')}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'join'
                      ? 'bg-[#1DB954] text-black font-extrabold shadow-sm'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>{t.joinParty}</span>
                </button>
              </div>

              {activeTab === 'host' ? (
                <div className="space-y-3.5">
                  <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                    <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-[#1DB954]" />
                      <span>{isRTL ? 'استضافة جلسة جديدة' : 'Host a New Room'}</span>
                    </h4>
                    <p className="text-[11px] text-zinc-400 leading-relaxed">
                      {t.partyHostDesc}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleHostRoom}
                    disabled={isSubmitting || !canConnect}
                    className="w-full py-3.5 px-4 rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-black font-black text-sm shadow-md shadow-black/40 flex items-center justify-center gap-2 cursor-pointer active:scale-98 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Radio className="w-4 h-4 animate-pulse stroke-[2.5]" />
                    <span>{isSubmitting ? t.connectingParty : t.hostParty}</span>
                  </button>
                </div>
              ) : (
                <form onSubmit={handleJoinRoom} className="space-y-3.5">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-zinc-300 block">
                      {t.enterRoomCode}
                    </label>
                    <input
                      type="text"
                      value={joinCodeInput}
                      onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                      placeholder="AURA-XXXXXX"
                      disabled={!canConnect}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck="false"
                      className="w-full px-4 py-3 rounded-2xl bg-white/[0.06] border border-white/14 text-white placeholder-zinc-500 font-mono text-base focus:outline-none focus:border-[#1DB954] transition-colors disabled:opacity-50"
                      style={{ fontSize: '16px' }} // Strict 16px to prevent iOS Safari auto-zoom
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting || !canConnect || !joinCodeInput.trim()}
                    className="w-full py-3.5 px-4 rounded-2xl bg-[#1DB954] hover:bg-[#1ED760] text-black font-black text-sm shadow-md shadow-black/40 flex items-center justify-center gap-2 cursor-pointer active:scale-98 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Users className="w-4 h-4 stroke-[2.5]" />
                    <span>{isSubmitting ? t.connectingParty : t.joinParty}</span>
                  </button>
                </form>
              )}

              {/* Informational Tip Footer */}
              <p className="text-[10px] text-zinc-500 text-center leading-relaxed px-2">
                {t.syncPartyTip}
              </p>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
      )}
    </AnimatePresence>
  );
};

export default SyncPartyModal;
