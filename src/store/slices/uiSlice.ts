import type { Track, ViewTab } from '../../types';
import { djAudioEngine } from '../../lib/audioEngine';
import type { NavEntry, SleepTimerSetting, StoreSlice, ToastItem, UiSliceState } from '../storeTypes';
import { storeRuntime } from '../storeHelpers';

let activeToastTimer: ReturnType<typeof setTimeout> | null = null;

export const createUiSlice: StoreSlice<UiSliceState> = (set, get) => ({
  activeFilterPill: 'all',
  isRightSidebarOpen: false,
  activeRightSidebarTab: 'queue',
  lyricsOffsetSec:
    (typeof localStorage !== 'undefined' && parseFloat(localStorage.getItem('aura_lyrics_offset_sec') || '0')) || 0,
  sleepTimerRemaining: null,
  sleepTimerSetting: null,
  activeTab: 'home',
  navHistory: [{ tab: 'home' }],
  navIndex: 0,
  selectedPlaylistId: null,
  selectedArtistName: null,
  selectedAlbumName: null,
  selectedGenreName: null,
  selectedMixId: null,
  expandedPlayerTab: 'main',
  isLyricsOpen: false,
  isEqualizerOpen: false,
  isQueueOpen: false,
  isMobilePlayerOpen: false,
  isSleepTimerOpen: false,
  isShortcutsOpen: false,
  isWelcomeOpen: false,
  isTrackEditOpen: false,
  settingsTab: 'main',
  trackEditTarget: null,
  isChangeArtworkOpen: false,
  artworkTargetTrack: null,
  isMetadataEditorOpen: false,
  metadataTargetTrack: null,
  isSoundboardOpen: false,
  isAutoMixModalOpen: false,
  isHarmonicJourneyOpen: false,
  isSyncPartyOpen: false,
  isCollabPlaylistOpen: false,
  collabPlaylistTargetId: null,
  pendingCollabShareCode: null,
  isDeviceSwitcherOpen: false,
  isSpotlightOpen: false,
  isCloudUploaderOpen: false,
  isCarModeOpen: false,
  isSettingsOpen: false,
  language:
    (typeof localStorage !== 'undefined' && (localStorage.getItem('aura_lang') as 'ar' | 'en')) || 'ar',
  toasts: [],

  setLyricsOffsetSec: (offset: number) => {
    const clamped = Math.max(-3, Math.min(3, Math.round(offset * 20) / 20));
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aura_lyrics_offset_sec', String(clamped));
      }
    } catch {}
    set({ lyricsOffsetSec: clamped });
  },

  setLanguage: (lang) => {
    try {
      localStorage.setItem('aura_lang', lang);
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    } catch {}
    set({ language: lang });
  },

  setSettingsOpen: (open) =>
    set({
      isSettingsOpen: open,
      ...(open ? {} : { settingsTab: 'main' as const }),
    }),

  setSettingsTab: (tab) => set({ settingsTab: tab }),
  setWelcomeOpen: (open) => set({ isWelcomeOpen: open }),
  setSoundboardOpen: (open: boolean) => set({ isSoundboardOpen: open }),
  setAutoMixModalOpen: (open: boolean) => set({ isAutoMixModalOpen: open }),
  setSpotlightOpen: (open: boolean) => set({ isSpotlightOpen: open }),
  setHarmonicJourneyOpen: (open: boolean) => set({ isHarmonicJourneyOpen: open }),
  setSyncPartyOpen: (open: boolean) => set({ isSyncPartyOpen: open }),
  setCollabPlaylistOpen: (
    open: boolean,
    playlistId: string | null = null,
    shareCode: string | null = null
  ) =>
    set({
      isCollabPlaylistOpen: open,
      collabPlaylistTargetId: playlistId,
      pendingCollabShareCode: shareCode,
    }),
  setDeviceSwitcherOpen: (open: boolean) => set({ isDeviceSwitcherOpen: open }),

  setSelectedPlaylistId: (id: string | null) => set({ selectedPlaylistId: id }),
  setSelectedArtistName: (name: string | null) => set({ selectedArtistName: name }),
  setSelectedAlbumName: (name: string | null) => set({ selectedAlbumName: name }),
  setSelectedGenreName: (name: string | null) => set({ selectedGenreName: name }),
  setSelectedMixId: (id: string | null) => set({ selectedMixId: id }),

  openArtist: (artistName: string) => {
    if (!artistName) return;
    get().navigateTo({ tab: 'artist', artistName: artistName.trim() });
    set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
    if (typeof document !== 'undefined') {
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },

  openAlbum: (albumName: string, artistHint?: string) => {
    if (!albumName) return;
    get().navigateTo({ tab: 'album', albumName: albumName.trim(), artistName: artistHint?.trim() });
    set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
    if (typeof document !== 'undefined') {
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },

  openGenre: (genreName: string) => {
    if (!genreName) return;
    get().navigateTo({ tab: 'genre', genreName: genreName.trim() });
    set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
    if (typeof document !== 'undefined') {
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },

  openSmartMix: (mixId: string) => {
    if (!mixId) return;
    get().navigateTo({ tab: 'smart_mix', mixId: mixId.trim() });
    set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
    if (typeof document !== 'undefined') {
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },

  navigateTo: (entry: NavEntry | ViewTab) => {
    const newEntry: NavEntry = typeof entry === 'string' ? { tab: entry } : entry;
    const { navHistory, navIndex } = get();
    const current = navHistory[navIndex];

    if (
      current &&
      current.tab === newEntry.tab &&
      current.playlistId === newEntry.playlistId &&
      current.artistName === newEntry.artistName &&
      current.albumName === newEntry.albumName &&
      current.genreName === newEntry.genreName &&
      current.mixId === newEntry.mixId
    ) {
      return;
    }

    const updatedHistory = navHistory.slice(0, navIndex + 1);
    updatedHistory.push(newEntry);

    set({
      navHistory: updatedHistory,
      navIndex: updatedHistory.length - 1,
      activeTab: newEntry.tab,
      selectedPlaylistId: newEntry.playlistId ?? null,
      selectedArtistName: newEntry.artistName ?? null,
      selectedAlbumName: newEntry.albumName ?? null,
      selectedGenreName: newEntry.genreName ?? null,
      selectedMixId: newEntry.mixId ?? null,
    });
  },

  setActiveTab: (tab: ViewTab) => {
    get().navigateTo(tab);
  },

  canGoBack: () => get().navIndex > 0,
  canGoForward: () => get().navIndex < get().navHistory.length - 1,

  goBack: () => {
    const { navHistory, navIndex } = get();
    if (navIndex > 0) {
      const prevIndex = navIndex - 1;
      const prevEntry = navHistory[prevIndex];
      set({
        navIndex: prevIndex,
        activeTab: prevEntry.tab,
        selectedPlaylistId: prevEntry.playlistId ?? null,
        selectedArtistName: prevEntry.artistName ?? null,
        selectedAlbumName: prevEntry.albumName ?? null,
        selectedGenreName: prevEntry.genreName ?? null,
        selectedMixId: prevEntry.mixId ?? null,
      });
    }
  },

  goForward: () => {
    const { navHistory, navIndex } = get();
    if (navIndex < navHistory.length - 1) {
      const nextIndex = navIndex + 1;
      const nextEntry = navHistory[nextIndex];
      set({
        navIndex: nextIndex,
        activeTab: nextEntry.tab,
        selectedPlaylistId: nextEntry.playlistId ?? null,
        selectedArtistName: nextEntry.artistName ?? null,
        selectedAlbumName: nextEntry.albumName ?? null,
        selectedGenreName: nextEntry.genreName ?? null,
        selectedMixId: nextEntry.mixId ?? null,
      });
    }
  },

  setTrackEditOpen: (open: boolean, track?: Track | null) =>
    set({
      isTrackEditOpen: open,
      trackEditTarget: track !== undefined ? track : open ? get().currentTrack : null,
    }),
  setChangeArtworkModal: (open: boolean, track?: Track | null) => get().setTrackEditOpen(open, track),
  setMetadataEditorModal: (open: boolean, track?: Track | null) => get().setTrackEditOpen(open, track),

  toggleRightSidebar: () => set((state) => ({ isRightSidebarOpen: !state.isRightSidebarOpen })),
  setRightSidebarOpen: (open: boolean) => set({ isRightSidebarOpen: open }),
  setActiveRightSidebarTab: (tab: 'queue' | 'now_playing') => set({ activeRightSidebarTab: tab }),
  setActiveFilterPill: (pill: 'all' | 'music' | 'podcasts') => set({ activeFilterPill: pill }),
  setExpandedPlayerTab: (tab: 'main' | 'up_next' | 'lyrics' | 'related') => set({ expandedPlayerTab: tab }),
  setLyricsOpen: (open: boolean) => set({ isLyricsOpen: open }),
  setEqualizerOpen: (open: boolean) => {
    if (open) {
      djAudioEngine.initContext().catch(() => {});
      set({ isSettingsOpen: true, settingsTab: 'equalizer', isEqualizerOpen: false });
    } else {
      set({ isEqualizerOpen: false, settingsTab: 'main' });
    }
  },
  setQueueOpen: (open: boolean) => set({ isQueueOpen: open }),
  setMobilePlayerOpen: (open: boolean) => set({ isMobilePlayerOpen: open }),
  setSleepTimerOpen: (open: boolean) => set({ isSleepTimerOpen: open }),
  setShortcutsOpen: (open: boolean) => set({ isShortcutsOpen: open }),
  setCloudUploaderOpen: (open: boolean) => set({ isCloudUploaderOpen: open }),
  setCarModeOpen: (open: boolean) => set({ isCarModeOpen: open }),
  toggleCarMode: () => set((state) => ({ isCarModeOpen: !state.isCarModeOpen })),

  setSleepTimer: (setting: SleepTimerSetting) => {
    if (storeRuntime.sleepTimerInterval) {
      clearInterval(storeRuntime.sleepTimerInterval);
      storeRuntime.sleepTimerInterval = null;
    }

    if (setting === null) {
      set({ sleepTimerSetting: null, sleepTimerRemaining: null });
      get().addToast('تم إلغاء مؤقت النوم', undefined, 'info');
      return;
    }

    if (setting === 'end_of_track') {
      set({ sleepTimerSetting: 'end_of_track', sleepTimerRemaining: null });
      get().addToast('سيتم إيقاف الموسيقى عند نهاية الأغنية الحالية', undefined, 'info');
      return;
    }

    const totalSecs = setting * 60;
    set({ sleepTimerSetting: setting, sleepTimerRemaining: totalSecs });
    get().addToast(`تم ضبط مؤقت النوم: ${setting} دقيقة`, undefined, 'info');

    storeRuntime.sleepTimerInterval = setInterval(() => {
      const cur = get().sleepTimerRemaining;
      if (cur === null || cur <= 0) {
        if (storeRuntime.sleepTimerInterval) {
          clearInterval(storeRuntime.sleepTimerInterval);
          storeRuntime.sleepTimerInterval = null;
        }
        return;
      }

      const nextSecs = cur - 1;
      if (nextSecs === 3 || (cur > 3 && nextSecs <= 3)) {
        djAudioEngine.fadeVolume(0.0001, 3);
      }

      if (nextSecs <= 0) {
        if (storeRuntime.sleepTimerInterval) {
          clearInterval(storeRuntime.sleepTimerInterval);
          storeRuntime.sleepTimerInterval = null;
        }
        djAudioEngine.pause();
        const origVol = get().volume;
        djAudioEngine.setVolume(origVol > 0 ? origVol : 0.9);
        set({ isPlaying: false, sleepTimerSetting: null, sleepTimerRemaining: null });
        get().addToast('تم إيقاف الموسيقى بواسطة مؤقت النوم', undefined, 'info');
      } else {
        set({ sleepTimerRemaining: nextSecs });
      }
    }, 1000);
  },

  addToast: (message: string, icon?: string, type: 'info' | 'success' | 'warning' = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newToast: ToastItem = { id, message, icon, type };
    if (activeToastTimer) {
      clearTimeout(activeToastTimer);
      activeToastTimer = null;
    }
    // Single-slot toast: immediately replaces any active toast so notifications never stack or queue up
    set({ toasts: [newToast] });
    activeToastTimer = setTimeout(() => {
      activeToastTimer = null;
      get().removeToast(id);
    }, 2200);
  },

  removeToast: (id: string) => {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },
});
