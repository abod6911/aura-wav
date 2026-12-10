import type { StateCreator } from 'zustand';
import type { Track, Playlist, RepeatMode, ViewTab, EqualizerPreset, PlaybackState } from '../types';
import type { AutoMixStyle, ReverbSpace, SpatialMode } from '../lib/audioEngine';
import type { AuthUser } from '../services/authService';
import type { StorageStats } from '../services/storageManager';
import type { SyncStatus } from '../services/userSyncService';

export const EQ_PRESETS: EqualizerPreset[] = [
  { name: 'Flat', nameAr: 'افتراضي متوازن', gains: [0, 0, 0, 0, 0] },
  { name: 'Bass Boost', nameAr: 'تضخيم الباس (Bass)', gains: [6, 4, 1, 0, -1] },
  { name: 'Vocal / Acoustic', nameAr: 'وضوح الصوت والفوكال', gains: [-2, 1, 4, 3, 1] },
  { name: 'Electronic / EDM', nameAr: 'موسيقى إلكترونية', gains: [5, 3, -1, 3, 5] },
  { name: 'Rock / Metal', nameAr: 'روك وحماسي', gains: [4, 2, -1, 2, 4] },
  { name: 'Hip Hop / R&B', nameAr: 'هيب هوب وآر آند بي', gains: [5, 3, 0, 1, 3] },
];

export interface ToastItem {
  id: string;
  message: string;
  icon?: string;
  type?: 'info' | 'success' | 'warning';
}

export interface NavEntry {
  tab: ViewTab;
  playlistId?: string;
  artistName?: string;
  albumName?: string;
  genreName?: string;
  mixId?: string;
}

export type SleepTimerSetting = number | 'end_of_track' | null;

export const MAX_USER_QUEUE = 100;

export interface NextTrackResolution {
  targetTrack: Track;
  fromUserQueue: boolean;
  remainingUserQueue?: Track[];
  effectiveQueue: Track[];
  nextIndex: number;
}

export interface PlaybackSliceState {
  currentTrack: Track | null;
  isPlaying: boolean;
  playbackState: PlaybackState;
  currentTime: number;
  duration: number;
  volume: number;
  playbackRate: number;
  trackTransitionDirection: 'next' | 'prev' | 'fade';
  isOnline: boolean;
  unavailableTrackIds: string[];
  consecutivePlaybackErrors: number;

  setTrackTransitionDirection: (direction: 'next' | 'prev' | 'fade') => void;
  setPlaybackState: (state: PlaybackState) => void;
  setIsOnline: (online: boolean) => void;
  playTrack: (
    track: Track,
    newQueue?: Track[],
    navMeta?: { mode?: 'user' | 'next' | 'prev' | 'resume' }
  ) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  nextTrack: (options?: { forceImmediate?: boolean; isAutoMixTrigger?: boolean } | boolean) => Promise<void>;
  previousTrack: (options?: { forcePrev?: boolean }) => Promise<void>;
  seek: (time: number) => void;
  setVolume: (vol: number) => void;
  setPlaybackRate: (rate: number) => void;
  handleNetworkStreamError: (failedTrack: Track | null, lastPos?: number) => Promise<void>;
  handleTrackPlaybackError: (
    failedTrack: Track | null,
    error?: any,
    expectedRequestId?: number,
    allowAutoAdvance?: boolean
  ) => Promise<void>;
  handleOfflineTransition: () => Promise<void>;
}

export interface QueueSliceState {
  nextUpTrackId: string | null;
  userQueue: Track[];
  queue: Track[];
  originalQueue: Track[];
  history: Track[];
  playbackBackStack: Track[];
  playbackForwardStack: Track[];
  shuffle: boolean;
  repeatMode: RepeatMode;
  smartAutoplay: boolean;

  toggleShuffle: () => void;
  cycleRepeat: () => void;
  toggleSmartAutoplay: () => void;
  reorderQueue: (startIndex: number, endIndex: number) => void;
  removeFromQueue: (index: number) => void;
  addToQueue: (track: Track) => void;
  playNext: (track: Track) => void;
  playNextInQueue: (track: Track) => void;
  playFromUserQueue: (index: number) => Promise<void>;
  removeFromUserQueue: (index: number) => void;
  reorderUserQueue: (startIndex: number, endIndex: number) => void;
  clearUserQueue: () => void;
  clearQueue: () => void;
  startSongRadio: (track: Track) => void;
}

export interface DspSliceState {
  automixEnabled: boolean;
  automixDuration: number;
  automixStyle: AutoMixStyle;
  isAutoMixingLive: boolean;
  eqGains: [number, number, number, number, number];
  activeEqPreset: string;
  bassBoost: number;
  spatialAudio: boolean;
  spatialMode: SpatialMode;
  loudnessNormalization: boolean;
  harmonicMixEnabled: boolean;
  analogWarmth: number;
  karaokeMode: boolean;
  karaokeVocalLevel: number;
  activeMoodFilter: string | null;
  reverbSpace: ReverbSpace;
  hapticFeedbackEnabled: boolean;
  reactiveVisualsEnabled: boolean;
  activeLoopRoll: null | '1/4' | '1/2' | '1';

  setAutoMix: (enabled: boolean, duration?: number) => void;
  setAutomixStyle: (style: AutoMixStyle) => void;
  triggerAutoMixNow: () => Promise<void>;
  playDJSound: (effect: 'scratch' | 'airhorn' | 'echo_drop' | 'laser' | 'cheer') => void;
  setBassBoost: (level: number) => void;
  toggleSpatialAudio: () => void;
  toggle8DSpatial: () => void;
  setSpatialAudio: (enabled: boolean) => void;
  setSpatialMode: (mode: SpatialMode) => void;
  setLoudnessNormalization: (enabled: boolean) => void;
  setHarmonicMixEnabled: (enabled: boolean) => void;
  setAnalogWarmth: (level: number) => void;
  setKaraokeMode: (enabled: boolean) => void;
  setKaraokeVocalLevel: (level: number) => void;
  triggerVinylBrake: () => Promise<void>;
  setLoopRoll: (roll: null | '1/4' | '1/2' | '1') => void;
  setActiveMoodFilter: (filter: string | null) => void;
  setReverbSpace: (space: ReverbSpace) => void;
  setHapticFeedbackEnabled: (enabled: boolean) => void;
  setReactiveVisualsEnabled: (enabled: boolean) => void;
  setEqGain: (index: number, gain: number) => void;
  applyEqPreset: (preset: EqualizerPreset) => void;
}

export interface LibrarySliceState {
  currentUser: AuthUser | null;
  isAuthLoading: boolean;
  isAuthScreenOpen: boolean;
  syncStatus: SyncStatus;
  lastSyncedAt: number | null;
  tracks: Track[];
  catalogTracks: Track[];
  filteredTracks: Track[];
  searchQuery: string;
  playlists: Playlist[];
  favorites: string[];
  isLoadingLibrary: boolean;
  activeMood: string | null;
  playStatsMap: Record<string, { playCount: number; lastPlayedAt: number }>;
  isAutoCacheEnabled: boolean;
  downloadedTrackIds: string[];
  downloadingTrackIds: string[];
  downloadAllProgress: { current: number; total: number } | null;
  needsDirectoryPermission: boolean;
  savedFolderName: string | null;
  savedFolderTrackCount: number;
  savedFolderTimestamp: number | null;
  storageStats: StorageStats | null;
  cloudTracks: Track[];
  isCloudSyncing: boolean;

  initStore: () => Promise<void>;
  setCurrentUser: (user: AuthUser | null) => void;
  setIsAuthLoading: (loading: boolean) => void;
  setAuthScreenOpen: (open: boolean) => void;
  setSearchQuery: (query: string) => void;
  setActiveMood: (mood: string | null) => void;
  setSavedFolderName: (name: string) => void;
  importTracks: (newTracks: Track[], folderName?: string) => Promise<void>;
  toggleFavorite: (trackId: string) => Promise<void>;
  clearFavorites: () => Promise<void>;
  addTrackToLibrary: (track: Track) => Promise<void>;
  removeTrackFromLibrary: (trackId: string) => Promise<void>;
  recordTrackPlay: (trackId: string) => Promise<void>;
  updateTrackArtwork: (trackId: string, artworkBlob: Blob, artworkUrl: string) => Promise<void>;
  updateTrackMetadata: (
    trackId: string,
    metadata: Partial<Track>,
    newArtworkBlob?: Blob,
    newArtworkUrl?: string
  ) => Promise<void>;
  cleanAndRepairLibrary: () => Promise<void>;
  refreshStorageStats: () => Promise<StorageStats>;
  clearLocalLibrary: () => Promise<void>;
  rescanLibrary: () => Promise<void>;
  createPlaylist: (name: string, trackIds?: string[]) => Promise<void>;
  renamePlaylist: (id: string, newName: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  addTrackToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  syncSharedPlaylistToLocal: (params: {
    name: string;
    trackIds: string[];
    localPlaylistId?: string | null;
    sharedPlaylistId?: string;
    shareCode?: string;
  }) => Promise<string>;
  downloadTrackForOffline: (trackOrId: string | Track) => Promise<void>;
  downloadAudioFileToDevice: (trackOrId: string | Track) => Promise<void>;
  downloadTracksForOffline: (list: Track[], label?: string) => Promise<void>;
  downloadFavoritesOffline: () => Promise<void>;
  downloadPlaylistOffline: (playlistId: string) => Promise<void>;
  cancelOfflineDownload: () => void;
  cacheAllAvailableTracksOffline: () => Promise<void>;
  setAutoCacheEnabled: (enabled: boolean) => void;
  clearAllOfflineStorage: () => Promise<void>;
  requestDirectoryAccess: () => Promise<boolean>;
  syncCloudLibrary: () => Promise<void>;
  addCloudTrack: (track: Track) => Promise<void>;
  deleteCloudTrackById: (trackId: string) => Promise<boolean>;
  triggerManualSync: () => Promise<void>;
}

export interface UiSliceState {
  activeFilterPill: 'all' | 'music' | 'podcasts';
  isRightSidebarOpen: boolean;
  activeRightSidebarTab: 'queue' | 'now_playing';
  lyricsOffsetSec: number;
  sleepTimerRemaining: number | null;
  sleepTimerSetting: SleepTimerSetting;
  navHistory: NavEntry[];
  navIndex: number;
  selectedPlaylistId: string | null;
  selectedArtistName: string | null;
  selectedAlbumName: string | null;
  selectedGenreName: string | null;
  selectedMixId: string | null;
  activeTab: ViewTab;
  expandedPlayerTab: 'main' | 'up_next' | 'lyrics' | 'related';
  isLyricsOpen: boolean;
  isEqualizerOpen: boolean;
  isQueueOpen: boolean;
  isMobilePlayerOpen: boolean;
  isSleepTimerOpen: boolean;
  isShortcutsOpen: boolean;
  isWelcomeOpen: boolean;
  isTrackEditOpen: boolean;
  settingsTab: 'main' | 'equalizer';
  trackEditTarget: Track | null;
  isChangeArtworkOpen: boolean;
  artworkTargetTrack: Track | null;
  isMetadataEditorOpen: boolean;
  metadataTargetTrack: Track | null;
  isSoundboardOpen: boolean;
  isAutoMixModalOpen: boolean;
  isHarmonicJourneyOpen: boolean;
  isSyncPartyOpen: boolean;
  isCollabPlaylistOpen: boolean;
  collabPlaylistTargetId: string | null;
  pendingCollabShareCode: string | null;
  isDeviceSwitcherOpen: boolean;
  isSpotlightOpen: boolean;
  isCloudUploaderOpen: boolean;
  isCarModeOpen: boolean;
  isSettingsOpen: boolean;
  language: 'ar' | 'en';
  toasts: ToastItem[];

  setLyricsOffsetSec: (offset: number) => void;
  setSelectedPlaylistId: (id: string | null) => void;
  setSelectedArtistName: (name: string | null) => void;
  setSelectedAlbumName: (name: string | null) => void;
  setSelectedGenreName: (name: string | null) => void;
  setSelectedMixId: (id: string | null) => void;
  openArtist: (artistName: string) => void;
  openAlbum: (albumName: string, artistHint?: string) => void;
  openGenre: (genreName: string) => void;
  openSmartMix: (mixId: string) => void;
  navigateTo: (entry: NavEntry | ViewTab) => void;
  goBack: () => void;
  goForward: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  setActiveTab: (tab: ViewTab) => void;
  setExpandedPlayerTab: (tab: 'main' | 'up_next' | 'lyrics' | 'related') => void;
  setLyricsOpen: (open: boolean) => void;
  setEqualizerOpen: (open: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  setMobilePlayerOpen: (open: boolean) => void;
  setSleepTimerOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setWelcomeOpen: (open: boolean) => void;
  setTrackEditOpen: (open: boolean, track?: Track | null) => void;
  setSettingsTab: (tab: 'main' | 'equalizer') => void;
  setChangeArtworkModal: (open: boolean, track?: Track | null) => void;
  setMetadataEditorModal: (open: boolean, track?: Track | null) => void;
  setSoundboardOpen: (open: boolean) => void;
  setAutoMixModalOpen: (open: boolean) => void;
  setHarmonicJourneyOpen: (open: boolean) => void;
  setSyncPartyOpen: (open: boolean) => void;
  setCollabPlaylistOpen: (
    open: boolean,
    playlistId?: string | null,
    shareCode?: string | null
  ) => void;
  setDeviceSwitcherOpen: (open: boolean) => void;
  setSpotlightOpen: (open: boolean) => void;
  setCloudUploaderOpen: (open: boolean) => void;
  setCarModeOpen: (open: boolean) => void;
  toggleCarMode: () => void;
  setSettingsOpen: (open: boolean) => void;
  setLanguage: (lang: 'ar' | 'en') => void;
  toggleRightSidebar: () => void;
  setRightSidebarOpen: (open: boolean) => void;
  setActiveRightSidebarTab: (tab: 'queue' | 'now_playing') => void;
  setActiveFilterPill: (pill: 'all' | 'music' | 'podcasts') => void;
  setSleepTimer: (setting: SleepTimerSetting) => void;
  addToast: (message: string, icon?: string, type?: 'info' | 'success' | 'warning') => void;
  removeToast: (id: string) => void;
}

export type PlayerState = PlaybackSliceState &
  QueueSliceState &
  DspSliceState &
  LibrarySliceState &
  UiSliceState;

export type StoreSlice<T> = StateCreator<PlayerState, [], [], T>;
