import React, { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { usePlayerStore } from '../store/usePlayerStore';
import { useTranslation } from '../i18n/useTranslation';
import { authService, AuthUser, SavedAccount } from '../services/authService';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  X,
  FolderPlus,
  RefreshCw,
  Trash2,
  Database,
  AlertTriangle,
  Languages,
  RotateCcw,
  Sliders,
  Check,
  User,
  LogOut,
  Plus,
  Cloud,
  ChevronRight,
  ChevronLeft,
  Palette,
  Disc3,
  Camera,
  Car,
  Moon,
  Radio,
  ListMusic,
} from 'lucide-react';
import { BrandLogo } from './common/BrandLogo';
import { motion, AnimatePresence, useDragControls, useMotionValue, useTransform } from 'framer-motion';
import { AppleSwitch } from './common/AppleSwitch';
import { isMobileDevice, isCapacitorNative, isMobileDspEnabled } from '../core/audio/deviceAudioPolicy';
import { djAudioEngine } from '../lib/audioEngine';
import { APPLE_SPRING_SHEET, BACKDROP_VARIANTS } from '../utils/motion';

// Lazy-load EqualizerPanel ONLY when the user taps into the Equalizer sub-view
// Prevents 1,042 lines of DSP/SVG code from blocking the Account/Settings menu open animation on Android
const EqualizerPanel = lazy(() =>
  import('./EqualizerModal').then((m) => ({ default: m.EqualizerPanel }))
);

let lastStorageStatsRefreshTs = 0;
const STORAGE_STATS_CACHE_TTL_MS = 30_000;

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenImport: () => void;
}

function formatLastSynced(timestamp: number | null, isRTL: boolean): string {
  if (!timestamp) return isRTL ? 'لم تتم المزامنة بعد' : 'Not synced yet';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return isRTL ? 'تمت المزامنة الآن' : 'Synced just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return isRTL ? `منذ ${diffMin} د` : `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return isRTL ? `منذ ${diffHours} س` : `${diffHours}h ago`;
  return new Date(timestamp).toLocaleDateString(isRTL ? 'ar-SA' : 'en-US');
}

interface SettingRowProps {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
  isRTL?: boolean;
  showChevron?: boolean;
}

const SettingRow: React.FC<SettingRowProps> = ({
  icon,
  title,
  subtitle,
  right,
  onClick,
  danger = false,
  isRTL = true,
  showChevron = false,
}) => {
  const ChevronIcon = isRTL ? ChevronLeft : ChevronRight;
  const content = (
    <div className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-start">
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <div
          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
            danger ? 'bg-red-500/12 text-red-400' : 'bg-white/[0.06] text-zinc-300'
          }`}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className={`text-[13.5px] font-semibold truncate ${danger ? 'text-red-400' : 'text-white'}`}>
            {title}
          </div>
          {subtitle && (
            <div className="text-[11px] text-zinc-400 truncate mt-0.5">{subtitle}</div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {right}
        {showChevron && <ChevronIcon className="w-4 h-4 text-zinc-500" />}
      </div>
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="w-full hover:bg-white/[0.04] active:bg-white/[0.07] transition-colors cursor-pointer"
      >
        {content}
      </button>
    );
  }
  return <div>{content}</div>;
};

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose, onOpenImport }) => {
  const dragControls = useDragControls();
  const { t, language, setLanguage, isRTL, dir } = useTranslation();

  const settingsTab = usePlayerStore((state) => state.settingsTab);
  const setSettingsTab = usePlayerStore((state) => state.setSettingsTab);
  const currentUser = usePlayerStore((state) => state.currentUser);
  const setCurrentUser = usePlayerStore((state) => state.setCurrentUser);
  const setAuthScreenOpen = usePlayerStore((state) => state.setAuthScreenOpen);
  const storageStats = usePlayerStore((state) => state.storageStats);
  const refreshStorageStats = usePlayerStore((state) => state.refreshStorageStats);
  const clearLocalLibrary = usePlayerStore((state) => state.clearLocalLibrary);
  const isAutoCacheEnabled = usePlayerStore((state) => state.isAutoCacheEnabled);
  const setAutoCacheEnabled = usePlayerStore((state) => state.setAutoCacheEnabled);
  const clearAllOfflineStorage = usePlayerStore((state) => state.clearAllOfflineStorage);
  const downloadedTrackIds = usePlayerStore((state) => state.downloadedTrackIds);
  const rescanLibrary = usePlayerStore((state) => state.rescanLibrary);
  const addToast = usePlayerStore((state) => state.addToast);
  const syncStatus = usePlayerStore((state) => state.syncStatus);
  const lastSyncedAt = usePlayerStore((state) => state.lastSyncedAt);
  const triggerManualSync = usePlayerStore((state) => state.triggerManualSync);

  const automixEnabled = usePlayerStore((state) => state.automixEnabled);
  const automixDuration = usePlayerStore((state) => state.automixDuration);
  const setAutoMix = usePlayerStore((state) => state.setAutoMix);
  const setCarModeOpen = usePlayerStore((state) => state.setCarModeOpen);
  const setSleepTimerOpen = usePlayerStore((state) => state.setSleepTimerOpen);
  const setSyncPartyOpen = usePlayerStore((state) => state.setSyncPartyOpen);
  const setQueueOpen = usePlayerStore((state) => state.setQueueOpen);
  const sleepTimerSetting = usePlayerStore((state) => state.sleepTimerSetting);
  const reactiveVisualsEnabled = usePlayerStore((state) => state.reactiveVisualsEnabled);
  const setReactiveVisualsEnabled = usePlayerStore((state) => state.setReactiveVisualsEnabled);

  // Cinematic 1:1 GPU swipe-down-to-close physics for Settings sheet
  const settingsScrollRef = useRef<HTMLDivElement | null>(null);
  const settingsDragY = useMotionValue(0);
  const settingsDragScale = useTransform(settingsDragY, [0, 320], [1, 0.92]);
  const settingsDragRadius = useTransform(settingsDragY, [0, 90], [32, 42]);
  const settingsBackdropOpacity = useTransform(settingsDragY, [0, 300], [1, 0.14]);
  const [isDismissingSheet, setIsDismissingSheet] = useState(false);
  const sheetDragIntentRef = useRef<{ startX: number; startY: number; decided: boolean } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setIsDismissingSheet(false);
      settingsDragY.set(0);
    }
  }, [isOpen, settingsDragY]);

  const handleSheetBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (typeof window !== 'undefined' && window.innerWidth >= 768) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [role="slider"]')) {
      sheetDragIntentRef.current = null;
      return;
    }
    const scrollTop = settingsScrollRef.current?.scrollTop ?? 0;
    if (scrollTop > 2) {
      sheetDragIntentRef.current = null;
      return;
    }
    sheetDragIntentRef.current = { startX: e.clientX, startY: e.clientY, decided: false };
  };

  const handleSheetBodyPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const intent = sheetDragIntentRef.current;
    if (!intent || intent.decided) return;
    const dx = e.clientX - intent.startX;
    const dy = e.clientY - intent.startY;
    if (Math.abs(dx) < 7 && Math.abs(dy) < 7) return;
    const scrollTop = settingsScrollRef.current?.scrollTop ?? 0;
    if (dy > 8 && Math.abs(dy) > Math.abs(dx) * 1.25 && scrollTop <= 2) {
      intent.decided = true;
      dragControls.start(e);
    } else {
      intent.decided = true;
    }
  };

  const handleSheetBodyPointerEnd = () => {
    sheetDragIntentRef.current = null;
  };

  const [isLoadingStats, setIsLoadingStats] = useState(false);
  const [showConfirmClear, setShowConfirmClear] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [isRescanning, setIsRescanning] = useState(false);
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([]);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState('');
  const [isUpdatingAvatar, setIsUpdatingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [mobileDspEnabled, setMobileDspEnabledState] = useState<boolean>(() => isMobileDspEnabled());

  useEffect(() => {
    if (!isOpen) return;

    // Read cached saved accounts once per open
    setSavedAccounts(authService.getSavedAccounts());

    // Defer heavy IndexedDB & storage.estimate() scan until AFTER the 280ms Apple spring slide-up settles
    // Prevents Android main-thread stutter during menu open
    const now = Date.now();
    if (storageStats && now - lastStorageStatsRefreshTs < STORAGE_STATS_CACHE_TTL_MS) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const runRefresh = () => {
        if (cancelled) return;
        setIsLoadingStats(true);
        refreshStorageStats()
          .then(() => {
            lastStorageStatsRefreshTs = Date.now();
          })
          .finally(() => {
            if (!cancelled) setIsLoadingStats(false);
          });
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(runRefresh, { timeout: 600 });
      } else {
        runRefresh();
      }
    }, 340);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, refreshStorageStats, storageStats]);

  const handleToggleMobileDsp = (val: boolean) => {
    setMobileDspEnabledState(val);
    djAudioEngine.updateMobileDspMode(val);
    addToast(
      isRTL
        ? val
          ? 'تم تفعيل معالج الاستوديو (DSP) — يُفضّل إعادة تشغيل المسار'
          : 'تم تفعيل وضع البلوتوث والسيارة المباشر النقي — صفر تشويش أو تأخير'
        : val
          ? 'Studio DSP enabled — re-play track to apply'
          : 'Direct Bluetooth / Car Safe Mode enabled',
      undefined,
      'info'
    );
  };

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addToast(isRTL ? 'يرجى اختيار ملف صورة صالح' : 'Please select a valid image file', undefined, 'warning');
      return;
    }

    setIsUpdatingAvatar(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('READ_FAILED'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('DECODE_FAILED'));
          img.onload = () => {
            const size = 256;
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              reject(new Error('CANVAS_FAILED'));
              return;
            }
            const minSide = Math.min(img.width, img.height);
            const sx = (img.width - minSide) / 2;
            const sy = (img.height - minSide) / 2;
            ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
            resolve(canvas.toDataURL('image/jpeg', 0.84));
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });

      const updated = await authService.updateProfile({ avatarUrl: dataUrl });
      if (updated) {
        setCurrentUser(updated);
        setSavedAccounts(authService.getSavedAccounts());
        addToast(isRTL ? 'تم تحديث صورة الحساب بنجاح' : 'Profile photo updated', undefined, 'success');
      }
    } catch {
      addToast(isRTL ? 'تعذر معالجة الصورة، جرب صورة أخرى' : 'Could not process image', undefined, 'warning');
    } finally {
      setIsUpdatingAvatar(false);
    }
  };

  const handleResetAvatar = async () => {
    if (!currentUser?.avatarUrl || isUpdatingAvatar) return;
    setIsUpdatingAvatar(true);
    try {
      const updated = await authService.updateProfile({ avatarUrl: '' });
      if (updated) {
        setCurrentUser(updated);
        setSavedAccounts(authService.getSavedAccounts());
        addToast(isRTL ? 'تمت إزالة الصورة الشخصية' : 'Profile photo removed', undefined, 'info');
      }
    } finally {
      setIsUpdatingAvatar(false);
    }
  };

  const handleClear = async () => {
    setIsClearing(true);
    try {
      await clearLocalLibrary();
      setShowConfirmClear(false);
      addToast(isRTL ? 'تم تفريغ المكتبة بنجاح' : 'Library cleared successfully', undefined, 'info');
    } finally {
      setIsClearing(false);
    }
  };

  const handleRescan = async () => {
    setIsRescanning(true);
    try {
      await rescanLibrary();
      addToast(isRTL ? 'تم تحديث ملفات المكتبة بنجاح' : 'Library rescanned successfully', undefined, 'success');
    } finally {
      setIsRescanning(false);
    }
  };

  const handleLanguageChange = (newLang: 'ar' | 'en') => {
    if (newLang === language) return;
    setLanguage(newLang);
    addToast(
      newLang === 'ar' ? 'تم تحويل لغة التطبيق إلى العربية' : 'Language switched to English',
      undefined,
      'success'
    );
  };

  const handleSwitchTo = (acc: SavedAccount) => {
    const user: AuthUser = {
      id: acc.id,
      email: acc.email,
      name: acc.name,
      avatarUrl: acc.avatarUrl,
      isGuest: acc.isGuest,
      createdAt: acc.lastLoginAt,
    };
    authService.switchAccount(user);
    setCurrentUser(user);
    setSavedAccounts(authService.getSavedAccounts());
    addToast(isRTL ? `تم التبديل إلى "${acc.name}"` : `Switched to "${acc.name}"`, undefined, 'success');
  };

  const handleSignOut = async () => {
    await authService.signOut();
    setCurrentUser(null);
    onClose();
    setAuthScreenOpen(true);
    addToast(isRTL ? 'تم تسجيل الخروج بنجاح' : 'Signed out successfully', undefined, 'info');
  };

  const BackIcon = isRTL ? ChevronRight : ChevronLeft;

  return (
    <AnimatePresence>
      {isOpen && (
      <motion.div
        key="settings-modal-root"
        data-testid="settings-modal"
        initial={{ opacity: 1 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 1 }}
        className="fixed inset-0 z-70 select-none flex items-end md:items-center justify-center p-0 md:p-6"
        dir={dir}
      >
        {/* Clean High-Contrast Scrim: enter/exit opacity decoupled from live swipe-down fade */}
        <motion.div
          variants={BACKDROP_VARIANTS}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={onClose}
          className="fixed inset-0 cursor-pointer"
        >
          <motion.div
            style={{ opacity: settingsBackdropOpacity }}
            className="w-full h-full bg-black/75"
          />
        </motion.div>

        {/* Outer Apple Spring Enter/Exit Shell (Pure GPU translateY — never fights live drag motion values) */}
        <motion.div
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          exit={{ y: '100%' }}
          transition={APPLE_SPRING_SHEET}
          className="relative z-10 w-full max-w-2xl will-change-transform"
        >
        {/* Inner 1:1 Interactive Swipe-Down Gesture Surface */}
        <motion.div
          drag="y"
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0 }}
          dragSnapToOrigin={!isDismissingSheet}
          dragElastic={{ top: 0.04, bottom: 0.72 }}
          dragTransition={{ bounceStiffness: 420, bounceDamping: 34 }}
          onDragEnd={(_, info) => {
            if (info.offset.y > 85 || info.velocity.y > 260) {
              setIsDismissingSheet(true);
              onClose();
            }
          }}
          style={{
            y: settingsDragY,
            scale: settingsDragScale,
            borderTopLeftRadius: settingsDragRadius,
            borderTopRightRadius: settingsDragRadius,
            transformOrigin: 'center bottom',
          }}
          className="ios-liquid-sheet md:bg-[#121216] relative w-full max-h-[90dvh] border-t md:border border-white/[0.11] rounded-t-[32px] md:rounded-2xl shadow-2xl flex flex-col overflow-hidden will-change-transform"
        >
          {/* Mobile Drag Handle + Draggable Header */}
          <div
            onPointerDown={(e) => dragControls.start(e)}
            style={{ touchAction: 'none' }}
            className="shrink-0 cursor-grab active:cursor-grabbing"
          >
            <div className="md:hidden w-full pt-2.5 pb-1 flex justify-center">
              <div className="w-10 h-[5px] rounded-full bg-white/30" />
            </div>

            {/* Sticky Header */}
            <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3 bg-transparent md:bg-[#121212]">
              <div className="flex items-center gap-2.5 min-w-0">
                {settingsTab === 'equalizer' && (
                  <motion.button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    whileTap={{ scale: 0.9 }}
                    onClick={() => setSettingsTab('main')}
                    className="p-1.5 -ms-1.5 rounded-full text-zinc-300 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
                    aria-label={isRTL ? 'العودة للإعدادات' : 'Back to Settings'}
                  >
                    <BackIcon className="w-5 h-5" />
                  </motion.button>
                )}
                <h2 className="text-lg font-black text-white tracking-tight truncate">
                  {settingsTab === 'equalizer'
                    ? isRTL ? 'الإيكولايزر' : 'Equalizer'
                    : isRTL ? 'الإعدادات' : 'Settings'}
                </h2>
              </div>

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onClose}
                className="p-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white transition-colors cursor-pointer"
                aria-label="Close Settings"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Scrollable Body (Supports 1:1 cinematic swipe-down when scrolled to top) */}
          <div
            ref={settingsScrollRef}
            onPointerDown={handleSheetBodyPointerDown}
            onPointerMove={handleSheetBodyPointerMove}
            onPointerUp={handleSheetBodyPointerEnd}
            onPointerCancel={handleSheetBodyPointerEnd}
            className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-5 pb-[calc(env(safe-area-inset-bottom,0px)+24px)] space-y-6"
          >
            <AnimatePresence mode="wait" initial={false}>
              {settingsTab === 'equalizer' ? (
                <motion.div
                  key="settings-eq-view"
                  initial={{ opacity: 0, x: isRTL ? -14 : 14 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: isRTL ? 14 : -14 }}
                  transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                >
                  <Suspense
                    fallback={
                      <div className="py-12 flex items-center justify-center">
                        <div className="w-6 h-6 rounded-full border-2 border-white/20 border-t-[#1DB954] animate-spin" />
                      </div>
                    }
                  >
                    <EqualizerPanel embedded manualOnly onDone={() => setSettingsTab('main')} />
                  </Suspense>
                </motion.div>
              ) : (
                <motion.div
                  key="settings-main-view"
                  initial={{ opacity: 0, x: isRTL ? 14 : -14 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: isRTL ? -14 : 14 }}
                  transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
                  className="space-y-6"
                >
                  {/* ── 1. ACCOUNT ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'الحساب' : 'Account'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      {/* Profile Row */}
                      <div className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <input
                            ref={avatarInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handleAvatarSelected}
                            data-testid="avatar-file-input"
                          />
                          <button
                            type="button"
                            disabled={!currentUser || isUpdatingAvatar}
                            onClick={() => avatarInputRef.current?.click()}
                            className="relative w-12 h-12 rounded-full bg-[#1DB954]/15 border border-[#1DB954]/30 flex items-center justify-center text-[#1DB954] font-black text-base shrink-0 overflow-hidden cursor-pointer group disabled:opacity-60"
                            title={isRTL ? 'تغيير صورة الحساب' : 'Change profile photo'}
                            data-testid="change-avatar-btn"
                          >
                            {currentUser?.avatarUrl ? (
                              <img src={currentUser.avatarUrl} alt={currentUser.name} className="w-full h-full object-cover" />
                            ) : currentUser?.name ? (
                              currentUser.name.charAt(0).toUpperCase()
                            ) : (
                              <User className="w-5 h-5" />
                            )}
                            <span className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                              <Camera className="w-4 h-4 text-white" />
                            </span>
                            <span className="absolute bottom-0 end-0 w-4 h-4 rounded-full bg-[#1DB954] text-black flex items-center justify-center border border-[#181818]">
                              <Camera className="w-2.5 h-2.5" />
                            </span>
                          </button>
                          <div className="min-w-0 flex-1">
                            {isEditingName ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editNameValue}
                                  onChange={(e) => setEditNameValue(e.target.value)}
                                  className="px-2.5 py-1 rounded-lg bg-black/50 border border-white/20 text-xs text-white focus:outline-none focus:border-[#1DB954] w-40"
                                  autoFocus
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && editNameValue.trim()) {
                                      authService.updateProfile({ name: editNameValue.trim() }).then((u) => {
                                        if (u) setCurrentUser(u);
                                        setIsEditingName(false);
                                      });
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (editNameValue.trim()) {
                                      const u = await authService.updateProfile({ name: editNameValue.trim() });
                                      if (u) setCurrentUser(u);
                                    }
                                    setIsEditingName(false);
                                  }}
                                  className="p-1.5 rounded-lg bg-[#1DB954] text-black cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <>
                                <div className="text-sm font-bold text-white truncate">
                                  {currentUser?.name || (isRTL ? 'ضيف' : 'Guest')}
                                </div>
                                <div className="text-[11px] text-zinc-400 truncate">
                                  {currentUser?.email || (currentUser?.isGuest ? (isRTL ? 'حساب محلي مؤقت' : 'Local Guest') : '')}
                                </div>
                              </>
                            )}
                          </div>
                        </div>

                        {!isEditingName && currentUser && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={isUpdatingAvatar}
                              onClick={() => avatarInputRef.current?.click()}
                              className="px-2.5 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.12] text-xs font-semibold text-zinc-200 transition-colors cursor-pointer"
                            >
                              {isRTL ? 'الصورة' : 'Photo'}
                            </button>
                            {currentUser.avatarUrl && (
                              <button
                                type="button"
                                disabled={isUpdatingAvatar}
                                onClick={handleResetAvatar}
                                className="p-1.5 rounded-full bg-white/[0.05] hover:bg-red-500/20 text-zinc-400 hover:text-red-400 transition-colors cursor-pointer"
                                title={isRTL ? 'إزالة الصورة' : 'Remove photo'}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditNameValue(currentUser.name || '');
                                setIsEditingName(true);
                              }}
                              className="px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.12] text-xs font-semibold text-white transition-colors cursor-pointer"
                            >
                              {isRTL ? 'تعديل' : 'Edit'}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Database Sync Status */}
                      <div className="px-4 py-2.5 flex items-center justify-between gap-2 bg-white/[0.015]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isSupabaseConfigured() ? 'bg-[#1DB954]' : 'bg-amber-400'
                            }`}
                          />
                          <p className="text-xs font-semibold text-white truncate">
                            {isSupabaseConfigured()
                              ? isRTL
                                ? 'حفظ سحابي متصل'
                                : 'Cloud Sync Connected'
                              : isRTL
                              ? 'حفظ محلي على المتصفح'
                              : 'Local Browser Storage'}
                          </p>
                        </div>
                        <Database className={`w-3.5 h-3.5 shrink-0 ${isSupabaseConfigured() ? 'text-[#1DB954]' : 'text-amber-400'}`} />
                      </div>

                      {/* Saved Accounts Quick Switch */}
                      {savedAccounts.length > 1 && (
                        <div className="px-4 py-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
                          {savedAccounts.map((acc) => {
                            const isCurrent = acc.id === currentUser?.id;
                            return (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={() => !isCurrent && handleSwitchTo(acc)}
                                className={`px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                                  isCurrent
                                    ? 'bg-[#1DB954]/20 text-[#1DB954] border border-[#1DB954]/40'
                                    : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'
                                }`}
                              >
                                {acc.name}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Cloud Sync Row */}
                      {currentUser && !currentUser.isGuest && (
                        <SettingRow
                          icon={<Cloud className="w-4 h-4 text-[#1DB954]" />}
                          title={isRTL ? 'المزامنة السحابية' : 'Cloud Sync'}
                          subtitle={
                            syncStatus === 'syncing'
                              ? isRTL ? 'جاري المزامنة...' : 'Syncing...'
                              : formatLastSynced(lastSyncedAt, isRTL)
                          }
                          onClick={() => triggerManualSync()}
                          right={
                            <RefreshCw className={`w-4 h-4 text-zinc-400 ${syncStatus === 'syncing' ? 'animate-spin text-[#1DB954]' : ''}`} />
                          }
                        />
                      )}

                      {/* Switch / Add Account */}
                      <SettingRow
                        icon={<Plus className="w-4 h-4" />}
                        title={isRTL ? 'تبديل أو إضافة حساب' : 'Switch or Add Account'}
                        onClick={() => {
                          onClose();
                          setAuthScreenOpen(true);
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      {/* Sign Out */}
                      {currentUser && (
                        <SettingRow
                          icon={<LogOut className="w-4 h-4" />}
                          title={isRTL ? 'تسجيل الخروج' : 'Sign Out'}
                          onClick={handleSignOut}
                          danger
                        />
                      )}
                    </div>
                  </section>

                  {/* ── 2. AUDIO & EQUALIZER ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'الصوت والمعادل الصوتي' : 'Audio & Equalizer'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      <SettingRow
                        icon={<Sliders className="w-4 h-4 text-[#1DB954]" />}
                        title={isRTL ? 'الإيكولايزر' : 'Equalizer'}
                        onClick={() => setSettingsTab('equalizer')}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<Disc3 className="w-4 h-4 text-[#1DB954]" />}
                        title={isRTL ? 'الدمج التلقائي (AutoMix)' : 'AutoMix (Crossfade)'}
                        subtitle={isRTL ? 'دمج ناعم ومتصل بين نهاية الأغنية وبداية التالية' : 'Smooth crossfade transition between songs'}
                        right={
                          <AppleSwitch
                            checked={automixEnabled}
                            onChange={(val) => setAutoMix(val)}
                            activeColor="bg-[#1DB954]"
                            label="AutoMix"
                            size="sm"
                          />
                        }
                      />

                      {automixEnabled && (
                        <div className="px-4 py-3 flex items-center justify-between gap-3 bg-white/[0.02]">
                          <span className="text-xs font-semibold text-zinc-300">
                            {isRTL ? 'مدة الدمج التلقائي' : 'Crossfade Duration'}
                          </span>
                          <div className="flex items-center gap-1 p-0.5 rounded-full bg-black/40 border border-white/[0.08]" dir="ltr">
                            {[3, 5, 8, 12].map((sec) => {
                              const active = Math.round(automixDuration || 5) === sec;
                              return (
                                <button
                                  key={sec}
                                  type="button"
                                  onClick={() => setAutoMix(true, sec)}
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors cursor-pointer ${
                                    active ? 'bg-[#1DB954] text-black' : 'text-zinc-400 hover:text-white'
                                  }`}
                                >
                                  {sec}s
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {(isMobileDevice() || isCapacitorNative()) && (
                        <SettingRow
                          icon={<Sliders className="w-4 h-4" />}
                          title={isRTL ? 'معالج الصوت المتقدم (DSP) على الجوال' : 'Mobile Studio DSP'}
                          right={
                            <AppleSwitch
                              checked={mobileDspEnabled}
                              onChange={handleToggleMobileDsp}
                              activeColor="bg-[#1DB954]"
                              label="Mobile DSP"
                              size="sm"
                            />
                          }
                        />
                      )}
                    </div>
                  </section>

                  {/* ── 3. PLAYBACK & EXPERIENCE ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'التشغيل والمظهر' : 'Playback & Experience'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      <SettingRow
                        icon={<Languages className="w-4 h-4" />}
                        title={isRTL ? 'اللغة' : 'Language'}
                        right={
                          <div className="flex items-center p-0.5 rounded-lg bg-black/40 border border-white/[0.08] text-[11px] font-bold">
                            <button
                              type="button"
                              onClick={() => handleLanguageChange('ar')}
                              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                                language === 'ar' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                              }`}
                            >
                              العربية
                            </button>
                            <button
                              type="button"
                              onClick={() => handleLanguageChange('en')}
                              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                                language === 'en' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                              }`}
                            >
                              English
                            </button>
                          </div>
                        }
                      />

                      <SettingRow
                        icon={<Palette className="w-4 h-4" />}
                        title={isRTL ? 'خلفيات تفاعلية مع الصوت' : 'Audio-Reactive Visuals'}
                        right={
                          <AppleSwitch
                            checked={reactiveVisualsEnabled}
                            onChange={setReactiveVisualsEnabled}
                            activeColor="bg-[#1DB954]"
                            label="Reactive Visuals"
                            size="sm"
                          />
                        }
                      />
                    </div>
                  </section>

                  {/* ── 3B. NATIVE MODES & LISTENING TOOLS (Full Parity on Mobile & Desktop) ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'أوضاع الاستماع والأدوات' : 'Modes & Listening Tools'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      <SettingRow
                        icon={<Car className="w-4 h-4 text-[#1DB954]" />}
                        title={isRTL ? 'وضع السيارة (CarPlay)' : 'CarPlay / Driving Mode'}
                        subtitle={isRTL ? 'واجهة كبيرة ومبسطة للتحكم الآمن أثناء القيادة' : 'Large minimal controls for driving'}
                        onClick={() => {
                          onClose();
                          setCarModeOpen(true);
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<Moon className="w-4 h-4 text-indigo-400" />}
                        title={isRTL ? 'مؤقت النوم' : 'Sleep Timer'}
                        subtitle={
                          sleepTimerSetting
                            ? sleepTimerSetting === 'end_of_track'
                              ? isRTL ? 'مفعّل: نهاية الأغنية الحالية' : 'Active: End of track'
                              : isRTL ? `مفعّل: ${sleepTimerSetting} دقيقة` : `Active: ${sleepTimerSetting} min`
                            : isRTL ? 'إيقاف التشغيل تلقائياً بعد وقت محدد' : 'Auto-pause after a set time'
                        }
                        onClick={() => {
                          onClose();
                          setSleepTimerOpen(true);
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<Radio className="w-4 h-4 text-[#1DB954]" />}
                        title={isRTL ? 'جلسة استماع جماعية (Aura Jam)' : 'Sync Party (Aura Jam)'}
                        subtitle={isRTL ? 'استمع مع أصدقائك بنفس اللحظة عبر رمز الجلسة' : 'Listen together in real time'}
                        onClick={() => {
                          onClose();
                          setSyncPartyOpen(true);
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<ListMusic className="w-4 h-4 text-zinc-300" />}
                        title={isRTL ? 'قائمة الانتظار (Queue)' : 'Play Queue'}
                        subtitle={isRTL ? 'إدارة وترتيب الأغاني القادمة' : 'Manage upcoming tracks'}
                        onClick={() => {
                          onClose();
                          setQueueOpen(true);
                        }}
                        isRTL={isRTL}
                        showChevron
                      />
                    </div>
                  </section>

                  {/* ── 4. LIBRARY & STORAGE ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'المكتبة والتخزين' : 'Library & Storage'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      <SettingRow
                        icon={<FolderPlus className="w-4 h-4 text-[#1DB954]" />}
                        title={t.importFolder}
                        onClick={() => {
                          onClose();
                          onOpenImport();
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<RefreshCw className={`w-4 h-4 ${isRescanning ? 'animate-spin text-[#1DB954]' : ''}`} />}
                        title={isRescanning ? (isRTL ? 'جاري الفحص...' : 'Scanning...') : t.rescanLibrary}
                        onClick={handleRescan}
                        isRTL={isRTL}
                        showChevron
                      />

                      <SettingRow
                        icon={<Database className="w-4 h-4" />}
                        title={isRTL ? 'التخزين التلقائي' : 'Smart Auto-Cache'}
                        right={
                          <div className="flex items-center gap-2.5">
                            <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                              {isLoadingStats ? '...' : `${downloadedTrackIds.length} • ${storageStats?.formattedSize || '0 MB'}`}
                            </span>
                            <AppleSwitch
                              checked={isAutoCacheEnabled}
                              onChange={setAutoCacheEnabled}
                              activeColor="bg-[#1DB954]"
                              label="Smart Auto-Cache"
                              size="sm"
                            />
                          </div>
                        }
                      />

                      {downloadedTrackIds.length > 0 && (
                        <SettingRow
                          icon={<Trash2 className="w-4 h-4" />}
                          title={isRTL ? 'مسح الأغاني المحفوظة بدون إنترنت' : 'Clear Offline Downloads'}
                          onClick={async () => {
                            if (window.confirm(isRTL ? 'هل تريد مسح جميع الأغاني المحمّلة؟' : 'Clear all offline downloads?')) {
                              await clearAllOfflineStorage();
                            }
                          }}
                          danger
                        />
                      )}
                    </div>
                  </section>

                  {/* ── 5. SYSTEM ── */}
                  <section className="space-y-2">
                    <h3 className="text-sm font-bold text-white px-1">
                      {isRTL ? 'النظام' : 'System'}
                    </h3>
                    <div className="rounded-2xl bg-[#181818] border border-white/[0.06] overflow-hidden divide-y divide-white/[0.05]">
                      <SettingRow
                        icon={<RotateCcw className="w-4 h-4" />}
                        title={isRTL ? 'تحديث التطبيق وإفراغ الكاش' : 'Reload App & Clear Cache'}
                        onClick={async () => {
                          if ('serviceWorker' in navigator) {
                            const regs = await navigator.serviceWorker.getRegistrations();
                            for (const reg of regs) await reg.unregister();
                          }
                          if ('caches' in window) {
                            const keys = await caches.keys();
                            for (const key of keys) await caches.delete(key);
                          }
                          window.location.href = window.location.pathname + '?t=' + Date.now();
                        }}
                        isRTL={isRTL}
                        showChevron
                      />

                      {!showConfirmClear ? (
                        <SettingRow
                          icon={<Trash2 className="w-4 h-4" />}
                          title={t.clearCache}
                          onClick={() => setShowConfirmClear(true)}
                          danger
                        />
                      ) : (
                        <div className="p-4 bg-red-950/30 space-y-3">
                          <div className="flex items-start gap-2.5 text-red-200 text-xs">
                            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                            <p>{t.clearCacheConfirm}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleClear}
                              disabled={isClearing}
                              className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs cursor-pointer"
                            >
                              {isClearing ? '...' : isRTL ? 'نعم، تفريغ المكتبة' : 'Yes, clear'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowConfirmClear(false)}
                              className="py-2 px-4 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] text-zinc-200 font-bold text-xs cursor-pointer"
                            >
                              {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </section>

                  {/* Version Footer */}
                  <div className="text-center pt-1 pb-2">
                    <p className="text-[11px] font-semibold text-zinc-500">
                      {t.versionLabel} • AURA.WAV
                    </p>
                  </div>
                  {/* Brand Footer */}
                  <div className="pt-2 pb-1 flex items-center justify-center gap-2 text-zinc-500 text-xs">
                    <BrandLogo size={20} />
                    <span dir="ltr" className="font-semibold tracking-wider text-zinc-400">
                      AURA<span className="text-[#1DB954]">.</span>WAV
                    </span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
        </motion.div>
      </motion.div>
      )}
    </AnimatePresence>
  );
};
