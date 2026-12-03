import { create } from 'zustand';
import { Track, Playlist, RepeatMode, ViewTab, EqualizerPreset, PlaybackState } from '../types';
import { djAudioEngine, AutoMixStyle, ReverbSpace, SpatialMode, audioBufferPool } from '../lib/audioEngine';
import { updateMediaSession, updateMediaSessionPosition, initMediaSessionHandlers } from '../audio/mediaSession';
import { getDB, fetchOnlineArtwork } from '../lib/metadata';
import { fetchLyricsOnline } from '../services/lyricsParser';
import { resolveCatalogCover, resolveCatalogTrackItem, getDefaultLibraryTracks, fetchCatalogTracks, TRACKS_CATALOG } from '../data/tracksCatalog';
import { authService, AuthUser } from '../services/authService';
import {
  getAudioFileFromStorage,
  getStorageStatistics,
  clearAllLocalStorage,
  saveAudioFileToStorage,
  StorageManager,
  StorageStats,
} from '../services/storageManager';
import { resolvePlayableStream, resolvePlayableStreamInfo, clearResolvedStreamCache } from '../services/streamingEngine';
import { isDevLocalServer } from '../core/audio/deviceAudioPolicy';
import { bulkSaveTracksToDexie, dexieDB, migrateAndCleanOldOfflineDB, getPlayStatsMapFromDexie, incrementPlayCountInDexie } from '../db/dexieDB';
import { queryDirectoryPermission, requestDirectoryPermission } from '../services/fileScanner';
import { wakeLockManager } from '../services/wakeLockManager';
import { triggerHaptic } from '../utils/haptics';
import { fetchCloudTracks, insertCloudTrack, deleteCloudTrack } from '../services/cloudLibraryService';
import { isCloudConfigured } from '../lib/supabase';
import { handoffService } from '../services/handoffService';
import { streamingPreloader } from '../services/streamingPreloader';
import { buildSongRadioQueue, getSmartAutoplayTrack, getVibeMatchedNextTrack } from '../utils/mixEngine';
import * as offlineStorage from '../utils/offlineStorage';
import { userSyncService, SyncStatus } from '../services/userSyncService';

// ── Offline download helpers ───────────────────────────────────────────────
let offlineDownloadCancelled = false;

// ── Network Resilience & Auto-Reconnect helpers ────────────────────────────
let networkRetryAttempts = 0;
let networkRetryTimeout: ReturnType<typeof setTimeout> | null = null;
let activeOnlineResumeHandler: (() => void) | null = null;

function cancelNetworkAutoResume() {
  if (networkRetryTimeout) {
    clearTimeout(networkRetryTimeout);
    networkRetryTimeout = null;
  }
  if (activeOnlineResumeHandler && typeof window !== 'undefined') {
    window.removeEventListener('online', activeOnlineResumeHandler);
    activeOnlineResumeHandler = null;
  }
  networkRetryAttempts = 0;
}

/** True if the origin has at least `bytes` of free quota (or if it can't be determined). */
async function hasEnoughStorageFor(bytes: number): Promise<boolean> {
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    if (!quota) return true;
    // Keep a 10% safety margin so the app/IndexedDB never hit the hard quota
    return quota - usage > Math.max(bytes, quota * 0.1);
  } catch {
    return true;
  }
}

/** Gets the audio bytes for a track from memory, its file, a direct URL, catalog fallback, or a resolved stream. */
async function fetchTrackBlob(track: Track, catalogFallback?: Track[]): Promise<Blob | null> {
  if (track.blob) return track.blob;
  if (track.file) return track.file;

  const { normalizeStreamUrl } = await import('../utils/urlUtils');
  const urls: string[] = [];
  const pushUrl = (raw?: string | null) => {
    if (!raw || raw.startsWith('/api/stream')) return;
    const isLocalHost = isDevLocalServer();
    if (!isLocalHost && raw.startsWith('/songs/')) return;
    const norm = normalizeStreamUrl(raw);
    if (norm && !urls.includes(norm)) urls.push(norm);
  };

  pushUrl(track.audioUrl);

  // Catalog HuggingFace / cloud URL fallback if track had no direct remote URL
  if (catalogFallback && catalogFallback.length > 0) {
    const match =
      catalogFallback.find((c) => c.id === track.id) ||
      (track.trackNumber ? catalogFallback.find((c) => c.trackNumber === track.trackNumber) : undefined) ||
      catalogFallback.find(
        (c) =>
          c.title.toLowerCase().trim() === track.title.toLowerCase().trim() &&
          c.artist.toLowerCase().trim() === (track.artist || '').toLowerCase().trim()
      );
    if (match?.audioUrl) pushUrl(match.audioUrl);
  }

  if (urls.length === 0) {
    try {
      const resolved = await resolvePlayableStream(track);
      if (resolved) pushUrl(resolved);
    } catch {}
  }

  for (const url of urls) {
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0) return blob;
      }
    } catch {}
  }
  return null;
}

/** Gets the cover artwork blob for a track with dual-strategy offline caching */
async function fetchTrackCoverBlob(track: Track): Promise<Blob | null> {
  const url = track.coverUrl || track.artworkUrl;
  return await offlineStorage.fetchAndCacheArtwork(track.id, url);
}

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

interface PlayerState {
  // User Auth & Session
  currentUser: AuthUser | null;
  isAuthLoading: boolean;
  isAuthScreenOpen: boolean;

  // Cloud Sync Status
  syncStatus: SyncStatus;
  lastSyncedAt: number | null;

  // Library & Data
  tracks: Track[]; // User's private personal library
  catalogTracks: Track[]; // Global exploration catalog (1,750 tracks)
  filteredTracks: Track[];
  searchQuery: string;
  playlists: Playlist[];
  favorites: string[];
  isLoadingLibrary: boolean;
  activeMood: string | null;
  activeFilterPill: 'all' | 'music' | 'podcasts';

  // Playback State
  currentTrack: Track | null;
  nextUpTrackId: string | null;
  userQueue: Track[]; // Dedicated Spotify-style dynamic queue (Max 100 tracks)
  queue: Track[]; // Sequential playlist / album context
  originalQueue: Track[];
  history: Track[];
  playbackBackStack: Track[];
  playbackForwardStack: Track[];
  isPlaying: boolean;
  playbackState: PlaybackState;
  currentTime: number;
  duration: number;
  volume: number;
  playbackRate: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  smartAutoplay: boolean;
  trackTransitionDirection: 'next' | 'prev' | 'fade';
  setTrackTransitionDirection: (direction: 'next' | 'prev' | 'fade') => void;

  // Desktop Spotify Layout
  isRightSidebarOpen: boolean;
  activeRightSidebarTab: 'queue' | 'now_playing';

  // Audio Features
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
  analogWarmth: number; // 0 to 100
  karaokeMode: boolean;
  karaokeVocalLevel: number;
  activeMoodFilter: string | null;
  reverbSpace: ReverbSpace;
  hapticFeedbackEnabled: boolean;
  reactiveVisualsEnabled: boolean;
  activeLoopRoll: null | '1/4' | '1/2' | '1';
  lyricsOffsetSec: number;
  setLyricsOffsetSec: (offset: number) => void;

  // YouTube Music Sleep Timer
  sleepTimerRemaining: number | null; // seconds countdown
  sleepTimerSetting: SleepTimerSetting;

  // Spotify Navigation Stack
  navHistory: NavEntry[];
  navIndex: number;
  selectedPlaylistId: string | null;
  selectedArtistName: string | null;
  selectedAlbumName: string | null;
  selectedGenreName: string | null;
  selectedMixId: string | null;
  setSelectedPlaylistId: (id: string | null) => void;
  setSelectedArtistName: (name: string | null) => void;
  setSelectedAlbumName: (name: string | null) => void;
  setSelectedGenreName: (name: string | null) => void;
  setSelectedMixId: (id: string | null) => void;
  openArtist: (artistName: string) => void;
  openAlbum: (albumName: string, artistHint?: string) => void;
  openGenre: (genreName: string) => void;
  openSmartMix: (mixId: string) => void;
  startSongRadio: (track: Track) => void;
  playStatsMap: Record<string, { playCount: number; lastPlayedAt: number }>;
  recordTrackPlay: (trackId: string) => Promise<void>;
  navigateTo: (entry: NavEntry | ViewTab) => void;
  goBack: () => void;
  goForward: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;

  // UI Modals, Drawers & Tabs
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
  setSettingsTab: (tab: 'main' | 'equalizer') => void;
  trackEditTarget: Track | null;
  isChangeArtworkOpen: boolean;
  artworkTargetTrack: Track | null;
  isMetadataEditorOpen: boolean;
  metadataTargetTrack: Track | null;
  isSoundboardOpen: boolean;
  isAutoMixModalOpen: boolean;
  isHarmonicJourneyOpen: boolean;
  isSyncPartyOpen: boolean;
  isDeviceSwitcherOpen: boolean;
  isSpotlightOpen: boolean;
  isCarModeOpen: boolean;
  isOnline: boolean;
  isAutoCacheEnabled: boolean;
  downloadedTrackIds: string[];
  downloadingTrackIds: string[];
  downloadAllProgress: { current: number; total: number } | null;
  toasts: ToastItem[];

  // Phase 4: Edge Cases & Offline Resilience
  unavailableTrackIds: string[];
  consecutivePlaybackErrors: number;
  needsDirectoryPermission: boolean;

  // Persistent Folder Engine
  savedFolderName: string | null;
  savedFolderTrackCount: number;
  savedFolderTimestamp: number | null;

  // Actions
  initStore: () => Promise<void>;
  setSearchQuery: (query: string) => void;
  setActiveMood: (mood: string | null) => void;
  setSavedFolderName: (name: string) => void;
  importTracks: (newTracks: Track[], folderName?: string) => Promise<void>;
  playTrack: (
    track: Track,
    newQueue?: Track[],
    navMeta?: { mode?: 'user' | 'next' | 'prev' | 'resume' }
  ) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  nextTrack: (options?: { forceImmediate?: boolean; isAutoMixTrigger?: boolean } | boolean) => Promise<void>;
  previousTrack: () => Promise<void>;
  seek: (time: number) => void;
  setVolume: (vol: number) => void;
  setPlaybackRate: (rate: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  toggleSmartAutoplay: () => void;
  setAutoMix: (enabled: boolean, duration?: number) => void;
  setAutomixStyle: (style: AutoMixStyle) => void;
  triggerAutoMixNow: () => Promise<void>;
  setSoundboardOpen: (open: boolean) => void;
  setAutoMixModalOpen: (open: boolean) => void;
  setSpotlightOpen: (open: boolean) => void;
  playDJSound: (effect: 'scratch' | 'airhorn' | 'echo_drop' | 'laser' | 'cheer') => void;
  toggleFavorite: (trackId: string) => Promise<void>;
  clearFavorites: () => Promise<void>;
  setBassBoost: (level: number) => void;
  toggleSpatialAudio: () => void;
  toggle8DSpatial: () => void;
  setSpatialAudio: (enabled: boolean) => void;
  setSpatialMode: (mode: SpatialMode) => void;
  setLoudnessNormalization: (enabled: boolean) => void;
  setAnalogWarmth: (level: number) => void;
  setKaraokeMode: (enabled: boolean) => void;
  setKaraokeVocalLevel: (level: number) => void;
  triggerVinylBrake: () => Promise<void>;
  setLoopRoll: (roll: null | '1/4' | '1/2' | '1') => void;
  setHarmonicJourneyOpen: (open: boolean) => void;
  setSyncPartyOpen: (open: boolean) => void;
  setActiveMoodFilter: (filter: string | null) => void;
  setReverbSpace: (space: ReverbSpace) => void;
  setHapticFeedbackEnabled: (enabled: boolean) => void;
  setReactiveVisualsEnabled: (enabled: boolean) => void;
  setEqGain: (index: number, gain: number) => void;
  applyEqPreset: (preset: EqualizerPreset) => void;
  reorderQueue: (startIndex: number, endIndex: number) => void;
  removeFromQueue: (index: number) => void;
  addToQueue: (track: Track) => void;
  playNext: (track: Track) => void;
  playNextInQueue: (track: Track) => void;
  playFromUserQueue: (index: number) => Promise<void>;
  removeFromUserQueue: (index: number) => void;
  reorderUserQueue: (startIndex: number, endIndex: number) => void;
  clearUserQueue: () => void;
  setCurrentUser: (user: AuthUser | null) => void;
  setIsAuthLoading: (loading: boolean) => void;
  setAuthScreenOpen: (open: boolean) => void;
  addTrackToLibrary: (track: Track) => Promise<void>;
  removeTrackFromLibrary: (trackId: string) => Promise<void>;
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
  setChangeArtworkModal: (open: boolean, track?: Track | null) => void;
  updateTrackArtwork: (trackId: string, artworkBlob: Blob, artworkUrl: string) => Promise<void>;
  setMetadataEditorModal: (open: boolean, track?: Track | null) => void;
  updateTrackMetadata: (trackId: string, metadata: Partial<Track>, newArtworkBlob?: Blob, newArtworkUrl?: string) => Promise<void>;
  cleanAndRepairLibrary: () => Promise<void>;
  setIsOnline: (online: boolean) => void;
  setSleepTimer: (setting: SleepTimerSetting) => void;
  addToast: (message: string, icon?: string, type?: 'info' | 'success' | 'warning') => void;
  removeToast: (id: string) => void;
  downloadTrackForOffline: (trackOrId: string | Track) => Promise<void>;
  downloadAudioFileToDevice: (trackOrId: string | Track) => Promise<void>;
  downloadTracksForOffline: (list: Track[], label?: string) => Promise<void>;
  downloadFavoritesOffline: () => Promise<void>;
  downloadPlaylistOffline: (playlistId: string) => Promise<void>;
  cancelOfflineDownload: () => void;
  cacheAllAvailableTracksOffline: () => Promise<void>;
  setAutoCacheEnabled: (enabled: boolean) => void;
  clearAllOfflineStorage: () => Promise<void>;
  isSettingsOpen: boolean;
  language: 'ar' | 'en';
  setLanguage: (lang: 'ar' | 'en') => void;
  storageStats: StorageStats | null;
  setSettingsOpen: (open: boolean) => void;
  refreshStorageStats: () => Promise<StorageStats>;
  clearLocalLibrary: () => Promise<void>;
  rescanLibrary: () => Promise<void>;
  createPlaylist: (name: string, trackIds?: string[]) => Promise<void>;
  renamePlaylist: (id: string, newName: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  addTrackToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  setPlaybackState: (state: PlaybackState) => void;
  toggleRightSidebar: () => void;
  setRightSidebarOpen: (open: boolean) => void;
  setActiveRightSidebarTab: (tab: 'queue' | 'now_playing') => void;
  setActiveFilterPill: (pill: 'all' | 'music' | 'podcasts') => void;
  clearQueue: () => void;
  setCarModeOpen: (open: boolean) => void;
  toggleCarMode: () => void;
  setDeviceSwitcherOpen: (open: boolean) => void;
  handleTrackPlaybackError: (
    failedTrack: Track | null,
    error?: any,
    expectedRequestId?: number,
    allowAutoAdvance?: boolean
  ) => Promise<void>;
  handleNetworkStreamError: (failedTrack: Track | null, lastPos?: number) => Promise<void>;
  handleOfflineTransition: () => Promise<void>;
  requestDirectoryAccess: () => Promise<boolean>;
  // Cloud Streaming & Storage Platform
  cloudTracks: Track[];
  isCloudSyncing: boolean;
  isCloudUploaderOpen: boolean;
  setCloudUploaderOpen: (open: boolean) => void;
  syncCloudLibrary: () => Promise<void>;
  addCloudTrack: (track: Track) => Promise<void>;
  deleteCloudTrackById: (trackId: string) => Promise<boolean>;
  triggerManualSync: () => Promise<void>;
}

let sleepTimerInterval: any = null;
let activePlayRequestId = 0;
let automixOutgoingTrack: Track | null = null;
let lastPreviousTapAt = 0;

export const resolveTrackAudioSource = async (tr: Track): Promise<Track> => {
  let resolved = tr;
  if (!resolved.file && !resolved.blob) {
    try {
      let blob = await getAudioFileFromStorage(resolved.id);
      if (!blob && resolved.trackNumber) {
        blob = await getAudioFileFromStorage(`track_catalog_${resolved.trackNumber}`);
      }
      if (blob) resolved = { ...resolved, blob };
    } catch {}
  }
  if (!resolved.file && !resolved.blob && !resolved.audioUrl && resolved.fileName) {
    try {
      const db = await getDB();
      const dirHandle = await db.get('settings', 'savedDirectoryHandle');
      if (dirHandle) {
        const perm = await dirHandle.queryPermission({ mode: 'read' });
        if (perm === 'granted') {
          const fileHandle = await dirHandle.getFileHandle(resolved.fileName);
          const file = await fileHandle.getFile();
          resolved = { ...resolved, file };
        }
      }
    } catch {}
  }
  return resolved;
};

export interface NextTrackResolution {
  targetTrack: Track;
  fromUserQueue: boolean;
  remainingUserQueue?: Track[];
  effectiveQueue: Track[];
  nextIndex: number;
}

/**
 * Pure queue resolution helper (DRY principle).
 * Resolves the next candidate track from user dynamic queue or playlist context,
 * handling shuffle, repeat modes, smart autoplay, and automatic lookahead skipping of unplayable items.
 */
export const resolveNextQueueTrack = async (state: {
  currentTrack: Track | null;
  userQueue: Track[];
  queue: Track[];
  tracks: Track[];
  catalogTracks?: Track[];
  history?: Track[];
  shuffle: boolean;
  repeatMode: RepeatMode;
  smartAutoplay?: boolean;
  automixEnabled?: boolean;
}): Promise<NextTrackResolution | null> => {
  const { userQueue, queue, tracks: rawTracks, catalogTracks, history, currentTrack, shuffle, repeatMode, smartAutoplay, automixEnabled } = state;
  const tracks = rawTracks.length > 0 ? rawTracks : (catalogTracks || []);
  const historyIds = (history || []).map((t) => t.id);

  if (!currentTrack) {
    if (tracks.length > 0) {
      const target = await resolveTrackAudioSource(tracks[0]);
      return {
        targetTrack: target,
        fromUserQueue: false,
        effectiveQueue: tracks,
        nextIndex: 0,
      };
    }
    return null;
  }

  // 1. Dynamic User Queue Priority (Spotify "Next In Queue")
  if (userQueue.length > 0) {
    const [nextUp, ...remainingUserQueue] = userQueue;
    const targetTrack = await resolveTrackAudioSource(nextUp);
    return {
      targetTrack,
      fromUserQueue: true,
      remainingUserQueue,
      effectiveQueue: queue.length > 0 ? queue : tracks,
      nextIndex: 0,
    };
  }

  // 2. Playlist / Album / Vibe Queue Context
  const effectiveQueue = queue.length > 0 ? [...queue] : [...tracks];
  if (effectiveQueue.length === 0) return null;

  let currentIndex = effectiveQueue.findIndex((t) => t.id === currentTrack.id);
  if (currentIndex === -1 && currentTrack.trackNumber) {
    currentIndex = effectiveQueue.findIndex((t) => t.trackNumber === currentTrack.trackNumber);
  }
  if (currentIndex === -1) {
    const curTitle = currentTrack.title.toLowerCase().trim();
    currentIndex = effectiveQueue.findIndex((t) => t.title.toLowerCase().trim() === curTitle);
  }

  let nextIndex = -1;
  if (shuffle) {
    // When AutoMix or Smart Autoplay is enabled over a large generic catalog, match mood/vibe instead of chaotic random!
    if ((automixEnabled || smartAutoplay) && effectiveQueue.length > 50) {
      const vibeCandidate = getVibeMatchedNextTrack(currentTrack, effectiveQueue, historyIds);
      if (vibeCandidate) {
        nextIndex = effectiveQueue.findIndex((t) => t.id === vibeCandidate.id);
      }
    }
    if (nextIndex < 0) {
      const candidateIdx = Math.floor(Math.random() * effectiveQueue.length);
      nextIndex = candidateIdx === currentIndex && effectiveQueue.length > 1
        ? (candidateIdx + 1) % effectiveQueue.length
        : candidateIdx;
    }
  } else if (currentIndex >= 0 && currentIndex < effectiveQueue.length - 1) {
    nextIndex = currentIndex + 1;
  } else if (repeatMode === 'all' && effectiveQueue.length <= 60 && !automixEnabled) {
    nextIndex = 0;
  } else if (repeatMode === 'one') {
    nextIndex = currentIndex >= 0 ? currentIndex : 0;
  }

  // If queue finished, or we fell off a generic library queue: use Vibe-Matched AutoMix continuation!
  if (nextIndex < 0 || nextIndex >= effectiveQueue.length) {
    if ((automixEnabled || smartAutoplay) && tracks.length > 0) {
      const vibePool = effectiveQueue.length > 50 ? effectiveQueue : tracks;
      const candidate = getVibeMatchedNextTrack(currentTrack, vibePool, historyIds);
      if (candidate) {
        nextIndex = effectiveQueue.findIndex((t) => t.id === candidate.id);
        if (nextIndex === -1) {
          effectiveQueue.push(candidate);
          nextIndex = effectiveQueue.length - 1;
        }
      }
    } else if (repeatMode === 'all' || currentIndex === -1) {
      nextIndex = 0;
    }
  }

  if (nextIndex >= 0 && nextIndex < effectiveQueue.length) {
    let targetTrack = await resolveTrackAudioSource(effectiveQueue[nextIndex]);

    // Auto-skip unplayable tracks forward up to 10 slots
    if (!targetTrack.file && !targetTrack.blob && !targetTrack.audioUrl) {
      for (let offset = 1; offset <= Math.min(10, effectiveQueue.length); offset++) {
        const candIdx = (nextIndex + offset) % effectiveQueue.length;
        const cand = await resolveTrackAudioSource(effectiveQueue[candIdx]);
        if (cand.file || cand.blob || cand.audioUrl) {
          targetTrack = cand;
          nextIndex = candIdx;
          break;
        }
      }
    }

    return {
      targetTrack,
      fromUserQueue: false,
      effectiveQueue,
      nextIndex,
    };
  }

  return null;
};

/**
 * Strips ephemeral blob: URLs while preserving canonical catalog/cloud URLs
 * so tracks stored in history, back/forward stacks, or localStorage never fail with ERR_FILE_NOT_FOUND.
 */
const sanitizeTrackForHistory = (track: Track): Track => {
  if (!track.audioUrl?.startsWith('blob:')) {
    return track;
  }
  const cat = resolveCatalogTrackItem(track.fileName, track.title, track.artist, track.trackNumber);
  return {
    ...track,
    audioUrl: cat?.audioUrl && !cat.audioUrl.startsWith('blob:') ? cat.audioUrl : undefined,
  };
};

const pushToBackStack = (stack: Track[], track: Track | null): Track[] => {
  if (!track) return stack;
  const clean = sanitizeTrackForHistory(track);
  if (stack.length > 0 && stack[stack.length - 1]?.id === clean.id) {
    return stack;
  }
  const updated = [...stack, clean].slice(-50);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        'aura_playback_back_stack',
        JSON.stringify(
          updated.slice(-30).map((t) => ({
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            artworkUrl: t.artworkUrl,
            coverUrl: t.coverUrl,
            duration: t.duration,
            audioUrl: t.audioUrl,
            trackNumber: t.trackNumber,
            fileName: t.fileName,
            genre: t.genre,
            category: t.category,
          }))
        )
      );
    }
  } catch {}
  return updated;
};

const pushTrackToHistory = (history: Track[], track: Track | null): Track[] => {
  if (!track) return history;
  const cleanTrack = sanitizeTrackForHistory(track);
  const filtered = history.filter((t) => t.id !== cleanTrack.id);
  const updated = [cleanTrack, ...filtered].slice(0, 30);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        'aura_history_last30',
        JSON.stringify(
          updated.map((t) => ({
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            artworkUrl: t.artworkUrl,
            coverUrl: t.coverUrl,
            duration: t.duration,
            audioUrl: t.audioUrl,
            trackNumber: t.trackNumber,
            fileName: t.fileName,
          }))
        )
      );
    }
  } catch {}
  userSyncService.syncHistoryItem(cleanTrack.id);
  return updated;
};

export const usePlayerStore = create<PlayerState>((set, get) => {
  const updateTrackInAllArrays = (trackId: string, updates: Partial<Track>) => {
    const state = get();
    const mapTrack = (t: Track) => t.id === trackId ? { ...t, ...updates } : t;
    const newState: Partial<PlayerState> = {};
    
    if (state.currentTrack?.id === trackId) {
      newState.currentTrack = { ...state.currentTrack, ...updates };
    }
    newState.tracks = state.tracks.map(mapTrack);
    newState.catalogTracks = state.catalogTracks.map(mapTrack);
    newState.filteredTracks = state.filteredTracks.map(mapTrack);
    newState.queue = state.queue.map(mapTrack);
    newState.userQueue = state.userQueue.map(mapTrack);
    newState.history = state.history.map(mapTrack);

    set(newState);
  };

  let currentSessionRecordedTrackId: string | null = null;
  let lastHandoffBroadcastSec = -1;
  let lockedAutoNext: {
    forTrackId: string;
    shuffle: boolean;
    repeatMode: RepeatMode;
    automixEnabled: boolean;
    queueHeadId: string | undefined;
    queueLen: number;
    resolution: NextTrackResolution;
  } | null = null;

  const getStableNextResolution = async (forceRefresh = false): Promise<NextTrackResolution | null> => {
    const s = get();
    if (!s.currentTrack) return null;
    if (s.playbackForwardStack.length > 0) {
      const fwd = s.playbackForwardStack[s.playbackForwardStack.length - 1];
      return {
        targetTrack: await resolveTrackAudioSource(fwd),
        fromUserQueue: false,
        effectiveQueue: s.queue.length > 0 ? s.queue : (s.tracks.length > 0 ? s.tracks : s.catalogTracks),
        nextIndex: 0,
      };
    }
    // Dynamic userQueue always takes priority and never caches across mutations
    if (s.userQueue.length > 0) {
      lockedAutoNext = null;
      return resolveNextQueueTrack(s);
    }
    const queueHeadId = s.queue[0]?.id;
    const queueLen = s.queue.length;
    if (
      !forceRefresh &&
      lockedAutoNext &&
      lockedAutoNext.forTrackId === s.currentTrack.id &&
      lockedAutoNext.shuffle === s.shuffle &&
      lockedAutoNext.repeatMode === s.repeatMode &&
      lockedAutoNext.automixEnabled === s.automixEnabled &&
      lockedAutoNext.queueHeadId === queueHeadId &&
      lockedAutoNext.queueLen === queueLen
    ) {
      return lockedAutoNext.resolution;
    }
    const resolution = await resolveNextQueueTrack(s);
    if (resolution && !resolution.fromUserQueue) {
      lockedAutoNext = {
        forTrackId: s.currentTrack.id,
        shuffle: s.shuffle,
        repeatMode: s.repeatMode,
        automixEnabled: s.automixEnabled,
        queueHeadId,
        queueLen,
        resolution,
      };
    } else {
      lockedAutoNext = null;
    }
    return resolution;
  };

  // Wire up audio engine callbacks
  djAudioEngine.setCallbacks({
    onTimeUpdate: (cur, dur) => {
      // Synchronize lockscreen & MediaSession position even when in background
      updateMediaSessionPosition(dur, cur, get().isPlaying ? (get().playbackRate || 1) : 0);

      // Anti-Skip Listening Counting (30s or 40% duration, counted once per playback session)
      const activeTrk = get().currentTrack;
      if (activeTrk && currentSessionRecordedTrackId !== activeTrk.id) {
        const threshold = Math.min(30, dur > 0 ? dur * 0.4 : 30);
        if (cur >= threshold && threshold > 0) {
          currentSessionRecordedTrackId = activeTrk.id;
          get().recordTrackPlay(activeTrk.id);
        }
      }

      // Smart Buffer Pre-fetch & Lookahead Streaming Preloader (only scan when near preload window: <= 20s left or >= 72% progress)
      const remaining = dur > 0 ? dur - cur : Infinity;
      const progressRatio = dur > 0 ? cur / dur : 0;
      if (remaining <= 20 || progressRatio >= 0.72) {
        const nextId = get().nextUpTrackId;
        if (nextId) {
          const nextTrk = get().tracks.find((t) => t.id === nextId) || null;
          if (nextTrk) {
            audioBufferPool.checkAndPrefetchNextTrack(cur, dur, nextTrk, fetchTrackBlob);
            streamingPreloader.checkAndPreload(cur, dur, nextTrk);
          }
        }
      }

      // Gate React state re-renders when app is hidden to eliminate background CPU/battery drain
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      set({ currentTime: cur, duration: dur });
      const flooredCur = Math.floor(cur);
      if (flooredCur !== lastHandoffBroadcastSec && flooredCur % 5 === 0) {
        lastHandoffBroadcastSec = flooredCur;
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem('aura_last_track_position', String(flooredCur));
          } catch {}
        }
        handoffService.broadcastPlaybackState(get().currentTrack, cur, dur, get().isPlaying);
      }
    },
    onBufferingStateChange: (isBuffering) => {
      set({ playbackState: isBuffering ? 'buffering' : (get().isPlaying ? 'playing' : 'paused') });
    },
    onPlaybackStateChange: (isPlaying) => {
      if (isPlaying) {
        networkRetryAttempts = 0;
        if (networkRetryTimeout) {
          clearTimeout(networkRetryTimeout);
          networkRetryTimeout = null;
        }
      }
      set({ isPlaying, playbackState: isPlaying ? 'playing' : 'paused' });
      handoffService.broadcastPlaybackState(get().currentTrack, get().currentTime, get().duration, isPlaying);
      if (isPlaying) {
        wakeLockManager.request().catch(() => {});
      } else {
        wakeLockManager.release().catch(() => {});
      }
      const current = get().currentTrack;
      if (current) {
        updateMediaSession(current, isPlaying, getMediaSessionCallbacks(get));
        updateMediaSessionPosition(
          djAudioEngine.getDuration() || current.duration || 0,
          djAudioEngine.getCurrentTime() || 0,
          isPlaying ? (get().playbackRate || 1) : 0,
          true
        );
      }
    },
    onTrackError: (failedTrack, error) => {
      const isNetworkError = (typeof navigator !== 'undefined' && !navigator.onLine) || (error && (
        error.message?.includes('network') ||
        error.message?.includes('stalled') ||
        error.message?.includes('timeout') ||
        error.name === 'NetworkError'
      ));
      const reqId = activePlayRequestId;
      if (isNetworkError) {
        get().handleNetworkStreamError(failedTrack).catch(() => {});
      } else {
        get().handleTrackPlaybackError(failedTrack, error, reqId, false).catch(() => {});
      }
    },
    onNetworkStalled: (stalledTrack, curTime) => {
      get().handleNetworkStreamError(stalledTrack, curTime).catch(() => {});
    },
    onTrackEnded: () => {
      const { repeatMode, currentTrack, sleepTimerSetting, addToast, volume } = get();

      // Guard: Never advance or play if no track was actively playing
      if (!currentTrack) {
        return;
      }

      // YouTube Music Sleep Timer: Stop at end of current track
      if (sleepTimerSetting === 'end_of_track') {
        djAudioEngine.fadeVolume(0, 2);
        setTimeout(() => {
          djAudioEngine.pause();
          djAudioEngine.setVolume(volume);
          set({ isPlaying: false, sleepTimerSetting: null, sleepTimerRemaining: null });
          addToast('تم إيقاف الموسيقى بواسطة مؤقت النوم', undefined, 'info');
        }, 2000);
        return;
      }

      if (repeatMode === 'one' && currentTrack) {
        djAudioEngine.seek(0);
        djAudioEngine.play();
      } else {
        get().nextTrack({ forceImmediate: true });
      }
    },
    onPreloadNeeded: async () => {
      const resolution = await getStableNextResolution();
      if (resolution && (resolution.targetTrack.file || resolution.targetTrack.blob || resolution.targetTrack.audioUrl)) {
        djAudioEngine.preloadNextTrack(resolution.targetTrack);
      }
    },
    onAutoMixNeeded: () => {
      get().nextTrack({ isAutoMixTrigger: true, forceImmediate: false });
    },
    onAutoMixStateChange: (isMixing) => {
      set({ isAutoMixingLive: isMixing });
    },
    onMidpointReached: (incomingTrack) => {
      // Exactly at 50% power crossing point, switch MediaSession & UI metadata cleanly
      const outgoing = automixOutgoingTrack || get().currentTrack;
      automixOutgoingTrack = null;
      const { userQueue } = get();
      const nextUpCleared = userQueue.length > 0 ? userQueue[0].id : (get().nextUpTrackId === incomingTrack.id ? null : get().nextUpTrackId);
      const liveDuration = djAudioEngine.getDuration();
      set({
        currentTrack: incomingTrack,
        nextUpTrackId: nextUpCleared,
        currentTime: 0,
        duration: isFinite(liveDuration) && liveDuration > 0 ? liveDuration : (incomingTrack.duration || 0),
        playbackState: 'playing',
        isPlaying: true,
        history: outgoing && outgoing.id !== incomingTrack.id ? pushTrackToHistory(get().history, outgoing) : get().history,
        playbackBackStack: outgoing && outgoing.id !== incomingTrack.id ? pushToBackStack(get().playbackBackStack, outgoing) : get().playbackBackStack,
      });
      updateMediaSession(incomingTrack, true, getMediaSessionCallbacks(get));
    },
    onTransitionComplete: (newTrack) => {
      const outgoing = automixOutgoingTrack;
      automixOutgoingTrack = null;
      const liveDuration = djAudioEngine.getDuration();
      const currentDur = get().duration;
      set({
        currentTrack: newTrack,
        playbackState: 'playing',
        isPlaying: true,
        duration: (isFinite(liveDuration) && liveDuration > 0 ? liveDuration : 0) || (currentDur > 0 ? currentDur : (newTrack.duration || 0)),
        isAutoMixingLive: false,
        ...(outgoing && outgoing.id !== newTrack.id && get().history[0]?.id !== outgoing.id
          ? {
              history: pushTrackToHistory(get().history, outgoing),
              playbackBackStack: pushToBackStack(get().playbackBackStack, outgoing),
            }
          : {}),
      });
      if (!newTrack.syncedLyrics || newTrack.syncedLyrics.length === 0) {
        fetchLyricsOnline(newTrack.title, newTrack.artist, newTrack.duration).then((res) => {
          if (res && (res.syncedLyrics || res.plainLyrics)) {
            updateTrackInAllArrays(newTrack.id, {
              syncedLyrics: res.syncedLyrics,
              lyrics: res.plainLyrics || newTrack.lyrics,
            });
          }
        });
      }
    },
  });

  return {
    currentUser: authService.getCurrentUser(),
    isAuthLoading: true,
    isAuthScreenOpen: false,
    syncStatus: 'idle',
    lastSyncedAt: null,
    tracks: [],
    catalogTracks: getDefaultLibraryTracks(),
    filteredTracks: [],
    searchQuery: '',
    playlists: [],
    favorites: [],
    isLoadingLibrary: true,

    currentTrack: null,
    nextUpTrackId: null,
    userQueue: [],
    queue: [],
    originalQueue: [],
    history: [],
    playbackBackStack: [],
    playbackForwardStack: [],
    isPlaying: false,
    playbackState: 'idle',
    currentTime: 0,
    duration: 0,
    volume: 0.9,
    playbackRate: 1.0,
    shuffle: false,
    repeatMode: 'all',
    trackTransitionDirection: 'fade',
    setTrackTransitionDirection: (direction: 'next' | 'prev' | 'fade') => set({ trackTransitionDirection: direction }),

    isRightSidebarOpen: false,
    activeRightSidebarTab: 'queue',
    activeFilterPill: 'all',

    automixEnabled: true,
    automixDuration: 5,
    automixStyle: (typeof localStorage !== 'undefined' && (localStorage.getItem('aura_automix_style') as AutoMixStyle)) || 'crossfade',
    isAutoMixingLive: false,
    eqGains: [0, 0, 0, 0, 0],
    activeEqPreset: 'Flat',
    bassBoost: 0,
    spatialAudio: false,
    spatialMode: 'off' as SpatialMode,
    loudnessNormalization: true,
    analogWarmth: 0,
    karaokeMode: false,
    karaokeVocalLevel: 0.85,
    lyricsOffsetSec: (typeof localStorage !== 'undefined' && parseFloat(localStorage.getItem('aura_lyrics_offset_sec') || '0')) || 0,
    setLyricsOffsetSec: (offset: number) => {
      const clamped = Math.max(-3, Math.min(3, Math.round(offset * 20) / 20));
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aura_lyrics_offset_sec', String(clamped));
        }
      } catch {}
      set({ lyricsOffsetSec: clamped });
    },
    activeMoodFilter: null,
    reverbSpace: 'off' as ReverbSpace,
    hapticFeedbackEnabled: false,
    reactiveVisualsEnabled: true,

    activeMood: null,
    smartAutoplay: true,
    expandedPlayerTab: 'main',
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
    playStatsMap: {},
    isLyricsOpen: false,
    isEqualizerOpen: false,
    isQueueOpen: false,
    isMobilePlayerOpen: false,
    isSleepTimerOpen: false,
    isShortcutsOpen: false,
    isWelcomeOpen: false,
    isTrackEditOpen: false,
    trackEditTarget: null,
    cloudTracks: [],
    isCloudSyncing: false,
    isCloudUploaderOpen: false,
    isChangeArtworkOpen: false,
    artworkTargetTrack: null,
    isMetadataEditorOpen: false,
    metadataTargetTrack: null,
    isSoundboardOpen: false,
    isAutoMixModalOpen: false,
    isHarmonicJourneyOpen: false,
    isSyncPartyOpen: false,
    isDeviceSwitcherOpen: false,
    isSpotlightOpen: false,
    activeLoopRoll: null,
    isCarModeOpen: false,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    isAutoCacheEnabled: typeof window !== 'undefined' ? localStorage.getItem('aurawave_autocache') !== 'false' : true,
    downloadedTrackIds: [],
    downloadingTrackIds: [],
    downloadAllProgress: null,
    toasts: [],
    unavailableTrackIds: [],
    consecutivePlaybackErrors: 0,
    needsDirectoryPermission: false,
    savedFolderName: null,
    savedFolderTrackCount: 0,
    savedFolderTimestamp: null,

    isSettingsOpen: false,
    settingsTab: 'main',
    language: (typeof localStorage !== 'undefined' && (localStorage.getItem('aura_lang') as 'ar' | 'en')) || 'ar',
    setLanguage: (lang) => {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aura_lang', lang);
      }
      set({ language: lang });
    },
    storageStats: null,
    setSettingsOpen: (open) =>
      set({
        isSettingsOpen: open,
        ...(open ? {} : { settingsTab: 'main' as const }),
      }),
    setSettingsTab: (tab) => set({ settingsTab: tab }),
    refreshStorageStats: async () => {
      const stats = await getStorageStatistics();
      set({ storageStats: stats });
      return stats;
    },
    clearLocalLibrary: async () => {
      await clearAllLocalStorage();
      djAudioEngine.stop();
      set({
        tracks: [],
        filteredTracks: [],
        currentTrack: null,
        queue: [],
        history: [],
        playbackBackStack: [],
        playbackForwardStack: [],
        isPlaying: false,
        currentTime: 0,
        duration: 0,
        favorites: [],
        downloadedTrackIds: [],
        savedFolderName: null,
        savedFolderTrackCount: 0,
        savedFolderTimestamp: null,
      });
      await get().refreshStorageStats();
      get().addToast('تم تفريغ المكتبة المحلية بالكامل', undefined, 'info');
    },
    rescanLibrary: async () => {
      get().addToast('جاري فحص وتحديث ملفات المكتبة المحلية...', undefined, 'info');
      await get().initStore();
      await get().refreshStorageStats();
      get().addToast('تم فحص وتحديث ملفات المكتبة بنجاح', undefined, 'success');
    },

    setWelcomeOpen: (open) => set({ isWelcomeOpen: open }),
    setIsOnline: (online) => set({ isOnline: online }),
    setSavedFolderName: (name) => {
      set({ savedFolderName: name });
      getDB().then((db) => {
        db.put('settings', name, 'savedFolderName').catch(() => {});
      });
    },

    initStore: async () => {
      try {
        initMediaSessionHandlers(getMediaSessionCallbacks(get));
        migrateAndCleanOldOfflineDB().catch(() => {});

        // Initialize Authentication & Cross-Device Sync Services
        authService.init().then((u) => {
          set({ currentUser: u, isAuthLoading: false });
        }).catch(() => {
          set({ isAuthLoading: false });
        });

        authService.onAuthStateChange((u) => {
          set({ currentUser: u, isAuthLoading: false });
        });

        userSyncService.init();
        userSyncService.onSyncStatusChange((status, lastSyncedAt) => {
          set({ syncStatus: status, lastSyncedAt });
        });

        // Listen for online/offline events for seamless offline continuity
        if (typeof window !== 'undefined') {
          window.addEventListener('offline', () => {
            set({ isOnline: false });
            get().handleOfflineTransition().catch(() => {});
          });
          window.addEventListener('online', () => {
            set({ isOnline: true });
          });
        }

        const db = await getDB();

        // Check persistent FileSystemDirectoryHandle permissions
        try {
          const dirHandle = await db.get('settings', 'savedDirectoryHandle');
          if (dirHandle) {
            const perm = await queryDirectoryPermission(dirHandle);
            if (perm === 'prompt') {
              set({ needsDirectoryPermission: true });
            }
          }
        } catch {}
        const [
          cachedTracks,
          favs,
          playlists,
          automixSetting,
          volSetting,
          audioBlobKeys,
          offlineTrackKeys,
          savedFolderNameVal,
          savedFolderTrackCountVal,
          savedFolderTimestampVal,
          savedDirNameVal,
          fetchedCatalog,
        ] = await Promise.all([
          db.getAll('tracks'),
          db.getAll('favorites'),
          db.getAll('playlists'),
          db.get('settings', 'automix'),
          db.get('settings', 'volume'),
          db.getAllKeys('audioBlobs'),
          offlineStorage.getAllTrackIds().catch(() => [] as string[]),
          db.get('settings', 'savedFolderName'),
          db.get('settings', 'savedFolderTrackCount'),
          db.get('settings', 'savedFolderTimestamp'),
          db.get('settings', 'savedDirectoryName'),
          fetchCatalogTracks().catch(() => [] as Track[]),
        ]);

        const resolvedFolderName = savedFolderNameVal || savedDirNameVal || null;

        let favIds = (favs || []).map((f: any) => f.id);
        // Purge legacy auto-polluted favorites so user only has songs they explicitly liked
        try {
          if (typeof localStorage !== 'undefined' && localStorage.getItem('aura_favorites_explicit_clean_v5') !== 'true') {
            favIds = [];
            await db.clear('favorites');
            await dexieDB.favorites.clear();
            localStorage.setItem('aura_favorites_explicit_clean_v5', 'true');
          }
        } catch {}

        const automix = automixSetting || { enabled: true, duration: 5 };
        const vol = volSetting !== undefined ? volSetting : 0.9;

        djAudioEngine.setVolume(vol);
        djAudioEngine.setAutoMix(automix.enabled, automix.duration);
        djAudioEngine.setAutoMixStyle(get().automixStyle);
        djAudioEngine.setHapticFeedback(get().hapticFeedbackEnabled);

        const playStatsMap = await getPlayStatsMapFromDexie();

        set({
          volume: vol,
          automixEnabled: automix.enabled,
          automixDuration: automix.duration,
          favorites: favIds,
          playStatsMap,
        });

        // Filter out and purge any demo tracks from previous sessions
        for (const t of (cachedTracks as any[])) {
          if (t.source === 'demo' || t.id.startsWith('demo_')) {
            try {
              await db.delete('tracks', t.id);
              await db.delete('audioBlobs', t.id);
              await db.delete('artworkBlobs', t.id);
            } catch {
              // ignore
            }
          }
        }

        const realTracks = cachedTracks.filter(
          (t: any) => t.source !== 'demo' && !t.id.startsWith('demo_')
        );

        // Canonical Catalog Slot Mapping & Auto-Healing Deduplication:
        // Anchors all 1..261 songs to canonical IDs track_catalog_1..261 and preserves original order
        const catalogSlots = new Map<number, Track>();
        const nonCatalogTracks: Track[] = [];
        const duplicateIdsToDelete: string[] = [];

        for (const track of realTracks) {
          const catItem = resolveCatalogTrackItem(track.fileName, track.title, track.artist, track.trackNumber);
          if (catItem) {
            const canonicalId = `track_catalog_${catItem.number}`;
            const existingInSlot = catalogSlots.get(catItem.number);

            // If track record had a non-canonical or duplicate ID
            if (track.id !== canonicalId) {
              duplicateIdsToDelete.push(track.id);
            }

            // If this old/duplicate record had an audio blob, transfer it to canonicalId
            if (audioBlobKeys.includes(track.id) && !audioBlobKeys.includes(canonicalId)) {
              try {
                const blobItem = await db.get('audioBlobs', track.id);
                if (blobItem && blobItem.blob) {
                  await db.put('audioBlobs', { id: canonicalId, blob: blobItem.blob });
                  if (!audioBlobKeys.includes(canonicalId)) {
                    audioBlobKeys.push(canonicalId);
                  }
                }
              } catch {}
            }

            if (!existingInSlot) {
              catalogSlots.set(catItem.number, {
                ...track,
                id: canonicalId,
                trackNumber: catItem.number,
                title: catItem.title,
                artist: catItem.artists,
                album: catItem.album,
                artworkUrl: catItem.coverUrl,
                audioUrl: catItem.audioUrl,
                fileName: track.fileName || catItem.fileName,
                duration: track.duration > 0 ? track.duration : 180,
              });
            } else {
              // Merge blob / metadata into the primary slot
              if (track.blob || track.file) {
                existingInSlot.blob = track.blob || existingInSlot.blob;
                existingInSlot.file = track.file || existingInSlot.file;
              }
              if (track.duration > 0 && (!existingInSlot.duration || existingInSlot.duration === 180)) {
                existingInSlot.duration = track.duration;
              }
              if (track.lyrics && !existingInSlot.lyrics) {
                existingInSlot.lyrics = track.lyrics;
                existingInSlot.syncedLyrics = track.syncedLyrics;
              }
            }
          } else {
            nonCatalogTracks.push(track);
          }
        }

        // Combine existing catalog tracks and non-catalog tracks from user storage
        const uniqueRealTracks: Track[] = [...catalogSlots.values(), ...nonCatalogTracks];

        // Clean up duplicate/corrupt entries from IndexedDB stores
        if (duplicateIdsToDelete.length > 0) {
          console.log(`[Aura Clean] Successfully purged ${duplicateIdsToDelete.length} redundant track records.`);
          for (const dupId of duplicateIdsToDelete) {
            try {
              await db.delete('tracks', dupId);
              await db.delete('audioBlobs', dupId);
              await db.delete('artworkBlobs', dupId);
            } catch {}
          }
        }

        // Restore cached artwork blobs into object URLs or resolve from high-res offline catalog
        const restoredTracks: Track[] = await Promise.all(
          uniqueRealTracks.map(async (track) => {
            let artworkUrl = track.artworkUrl;

            // 1. Check local catalog first (guaranteed 640x640 official artwork)
            const catalogCover = resolveCatalogCover(track.title, track.artist, track.file?.name, track.trackNumber);
            if (catalogCover) {
              artworkUrl = catalogCover;
            } else {
              try {
                const artItem = await db.get('artworkBlobs', track.id);
                if (artItem && artItem.blob) {
                  if (track.artworkUrl && track.artworkUrl.startsWith('blob:')) {
                    URL.revokeObjectURL(track.artworkUrl);
                  }
                  artworkUrl = URL.createObjectURL(artItem.blob);
                }
              } catch {
                // ignore
              }
            }

            // If still SVG fallback or missing, use catalog or fallback
            if (!artworkUrl || artworkUrl.startsWith('data:image/svg')) {
              artworkUrl = catalogCover || './logo.svg';
            }

            const updatedTrack = { ...track, artworkUrl };
            if (artworkUrl !== track.artworkUrl) {
              try {
                await db.put('tracks', updatedTrack);
              } catch {
                // ignore
              }
            }
            return updatedTrack;
          })
        );

        let finalTracks = restoredTracks;
        if (finalTracks.length > 0) {
          // Ensure every catalog track has its canonical title, artist, album, cover, audioUrl and fileName
          finalTracks = await Promise.all(
            finalTracks.map(async (tr) => {
              const num = tr.trackNumber || (tr.id.startsWith('track_catalog_') ? parseInt(tr.id.replace('track_catalog_', ''), 10) : undefined);
              if (num && num >= 1 && num <= TRACKS_CATALOG.length) {
                const catItem = TRACKS_CATALOG[num - 1];
                if (catItem) {
                  const updated: Track = {
                    ...tr,
                    title: catItem.title,
                    artist: catItem.artists,
                    album: catItem.album,
                    artworkUrl: catItem.coverUrl,
                    audioUrl: catItem.audioUrl,
                    fileName: catItem.fileName,
                  };
                  if (updated.title !== tr.title || updated.artworkUrl !== tr.artworkUrl || updated.audioUrl !== tr.audioUrl) {
                    try {
                      await db.put('tracks', updated);
                    } catch {}
                  }
                  return updated;
                }
              }
              return tr;
            })
          );
        }

        const finalFolderCount = savedFolderTrackCountVal || finalTracks.length;
        if (!savedFolderNameVal) {
          try {
            await db.put('settings', resolvedFolderName, 'savedFolderName');
            await db.put('settings', finalFolderCount, 'savedFolderTrackCount');
            await db.put('settings', Date.now(), 'savedFolderTimestamp');
          } catch {}
        }

        // Restore last played track & position for native instant-boot experience (Apple Music style)
        let initialTrack: Track | null = null;
        let initialTime = 0;
        let savedHistory: Track[] = [];
        let savedBackStack: Track[] = [];
        let savedShuffle = false;
        let savedRepeatMode: RepeatMode = 'off';
        let savedEqGains: [number, number, number, number, number] | null = null;
        let savedEqPreset: string | null = null;

        const resolvedCatalog = (fetchedCatalog && fetchedCatalog.length > 0) ? fetchedCatalog : getDefaultLibraryTracks();
        const effectivePool = finalTracks.length > 0 ? finalTracks : resolvedCatalog;

        try {
          if (typeof localStorage !== 'undefined') {
            const savedLastTrackId = localStorage.getItem('aura_last_track_id');
            const savedLastPos = parseFloat(localStorage.getItem('aura_last_track_position') || '0');
            if (savedLastTrackId) {
              initialTrack = effectivePool.find((t) => t.id === savedLastTrackId) || null;
            }
            if (!initialTrack && effectivePool.length > 0) {
              initialTrack = effectivePool[0];
            }
            if (initialTrack && !isNaN(savedLastPos) && savedLastPos > 0) {
              initialTime = Math.min(initialTrack.duration || 180, savedLastPos);
            }

            const h = localStorage.getItem('aura_history_last30');
            if (h) {
              try {
                savedHistory = JSON.parse(h).map(sanitizeTrackForHistory);
              } catch {}
            }

            const bs = localStorage.getItem('aura_playback_back_stack');
            if (bs) {
              try {
                savedBackStack = JSON.parse(bs).map(sanitizeTrackForHistory);
              } catch {}
            } else if (savedHistory.length > 1) {
              savedBackStack = [...savedHistory.slice(1)].reverse();
            }

            savedShuffle = localStorage.getItem('aura_shuffle') === 'true';
            savedRepeatMode = (localStorage.getItem('aura_repeat_mode') as RepeatMode) || 'off';

            const eqG = localStorage.getItem('aura_eq_gains');
            if (eqG) {
              try {
                savedEqGains = JSON.parse(eqG);
              } catch {}
            }
            savedEqPreset = localStorage.getItem('aura_eq_preset');
          }
        } catch {}

        if (savedEqGains && Array.isArray(savedEqGains) && savedEqGains.length === 5) {
          djAudioEngine.setEqGains(savedEqGains);
        }

        set({
          tracks: finalTracks,
          catalogTracks: resolvedCatalog,
          filteredTracks: finalTracks,
          favorites: favIds,
          playlists: playlists || [],
          automixEnabled: automix.enabled,
          automixDuration: automix.duration,
          volume: vol,
          shuffle: savedShuffle,
          repeatMode: savedRepeatMode,
          history: savedHistory,
          playbackBackStack: savedBackStack,
          ...(savedEqGains ? { eqGains: savedEqGains } : {}),
          ...(savedEqPreset ? { activeEqPreset: savedEqPreset } : {}),
          downloadedTrackIds: Array.from(new Set([...((audioBlobKeys as string[]) || []), ...(offlineTrackKeys || [])])),
          savedFolderName: resolvedFolderName,
          savedFolderTrackCount: finalFolderCount,
          savedFolderTimestamp: savedFolderTimestampVal || Date.now(),
          isLoadingLibrary: false,
          ...(initialTrack && !get().currentTrack
            ? {
                currentTrack: initialTrack,
                currentTime: initialTime,
                duration: initialTrack.duration || 180,
                queue: effectivePool,
                isPlaying: false,
                playbackState: 'paused' as PlaybackState,
              }
            : {}),
        });

        if (initialTrack && !get().currentTrack) {
          updateMediaSession(initialTrack, false, getMediaSessionCallbacks(get));
        }

        // Subscribe to offlineStorage changes
        offlineStorage.onOfflineStorageChange(async () => {
          try {
            const ids = await offlineStorage.getAllTrackIds();
            set((state) => ({
              downloadedTrackIds: Array.from(new Set([...state.downloadedTrackIds, ...ids])),
            }));
            get().refreshStorageStats().catch(() => {});
          } catch {}
        });

        // Ask the browser not to evict downloaded songs under storage pressure
        StorageManager.requestPersistence().catch(() => {});

        // Seamless Cloud Library Synchronization
        if (isCloudConfigured()) {
          get().syncCloudLibrary().catch(() => {});
        }
      } catch (e) {
        console.warn('Error loading from IndexedDB:', e);
        set({
          tracks: [],
          filteredTracks: [],
          catalogTracks: getDefaultLibraryTracks(),
          savedFolderName: null,
          savedFolderTrackCount: 0,
          savedFolderTimestamp: Date.now(),
          isLoadingLibrary: false,
        });
      }
    },

    setSearchQuery: (query: string) => {
      const { tracks } = get();
      const q = query.toLowerCase().trim();
      const filtered = q
        ? tracks.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q) ||
              t.album.toLowerCase().includes(q)
          )
        : tracks;
      set({ searchQuery: query, filteredTracks: filtered });
    },

    importTracks: async (newTracks: Track[], folderName?: string) => {
      const { tracks, downloadedTrackIds } = get();

      // User's base library
      let baseList = [...tracks];
      const updatedBlobIds = new Set<string>(downloadedTrackIds);

      newTracks.forEach((newT) => {
        // Match incoming track to a canonical catalog slot (1..261)
        const catItem = resolveCatalogTrackItem(newT.fileName, newT.title, newT.artist, newT.trackNumber);
        const targetNum = catItem ? catItem.number : newT.trackNumber;
        const targetId = catItem ? `track_catalog_${catItem.number}` : newT.id;

        if (newT.blob || newT.file) {
          updatedBlobIds.add(targetId);
        }

        // Find existing slot in baseList
        let targetIdx = -1;
        if (catItem) {
          targetIdx = baseList.findIndex((t) => t.id === targetId || t.trackNumber === catItem.number);
        }
        if (targetIdx === -1 && targetNum) {
          targetIdx = baseList.findIndex((t) => t.trackNumber === targetNum);
        }
        if (targetIdx === -1 && newT.fileName) {
          const fn = newT.fileName.toLowerCase().trim();
          targetIdx = baseList.findIndex((t) => t.fileName && t.fileName.toLowerCase().trim() === fn);
        }
        if (targetIdx === -1) {
          const sig = `${newT.title.toLowerCase().trim()}::${newT.artist.toLowerCase().trim()}`;
          targetIdx = baseList.findIndex((t) => `${t.title.toLowerCase().trim()}::${t.artist.toLowerCase().trim()}` === sig);
        }

        if (targetIdx !== -1) {
          // UPDATE IN PLACE at the exact existing slot!
          baseList[targetIdx] = {
            ...baseList[targetIdx],
            id: targetId,
            trackNumber: targetNum || baseList[targetIdx].trackNumber,
            title: (newT.title && newT.title !== newT.fileName) ? newT.title : baseList[targetIdx].title,
            artist: (newT.artist && newT.artist !== 'Unknown Artist') ? newT.artist : baseList[targetIdx].artist,
            file: newT.file || baseList[targetIdx].file,
            blob: newT.blob || baseList[targetIdx].blob,
            duration: newT.duration > 0 ? newT.duration : baseList[targetIdx].duration,
            lyrics: newT.lyrics || baseList[targetIdx].lyrics,
            syncedLyrics: newT.syncedLyrics || baseList[targetIdx].syncedLyrics,
            artworkUrl: (newT.artworkUrl && !newT.artworkUrl.startsWith('data:image/svg') && newT.artworkUrl !== './logo.svg')
              ? newT.artworkUrl
              : (catItem ? catItem.coverUrl : (newT.artworkUrl || baseList[targetIdx].artworkUrl)),
            fileName: newT.fileName || baseList[targetIdx].fileName,
            source: 'local',
          };
        } else {
          // Non-catalog track
          baseList.push(newT);
        }
      });

      // Strict sort: Keep catalog tracks in order 1..261
      baseList.sort((a, b) => {
        const numA = a.trackNumber ?? 99999;
        const numB = b.trackNumber ?? 99999;
        if (numA !== numB) return numA - numB;
        return a.title.localeCompare(b.title);
      });

      const targetFolder = folderName || get().savedFolderName || 'Liked_Songs';

      set({
        tracks: baseList,
        filteredTracks: baseList,
        savedFolderName: targetFolder,
        savedFolderTrackCount: baseList.length,
        savedFolderTimestamp: Date.now(),
        downloadedTrackIds: Array.from(updatedBlobIds),
      });

      // Persist tracks and folder metadata into IndexedDB
      try {
        const db = await getDB();
        await db.put('settings', targetFolder, 'savedFolderName');
        await db.put('settings', baseList.length, 'savedFolderTrackCount');
        await db.put('settings', Date.now(), 'savedFolderTimestamp');

        const tx = db.transaction('tracks', 'readwrite');
        for (const tr of baseList) {
          const { file: _f, blob: _b, ...serializable } = tr;
          await tx.store.put(serializable as Track);
          if (tr.blob) {
            try {
              await db.put('audioBlobs', { id: tr.id, blob: tr.blob });
              if (tr.trackNumber) {
                await db.put('audioBlobs', { id: `track_catalog_${tr.trackNumber}`, blob: tr.blob });
              }
            } catch {}
          }
        }
        await tx.done;
      } catch (err) {
        console.warn('Could not persist updated tracks/folder metadata to IndexedDB:', err);
      }

      try {
        await bulkSaveTracksToDexie(baseList);
      } catch (dexieErr) {
        console.warn('Could not persist to Dexie:', dexieErr);
      }

      get().addToast(`تم حفظ وربط ${newTracks.length} مسار في نفس أماكنها الأصلية بنجاح`, undefined, 'success');
    },

    playTrack: async (
      track: Track,
      newQueue?: Track[],
      navMeta?: { mode?: 'user' | 'next' | 'prev' | 'resume' }
    ) => {
      cancelNetworkAutoResume();
      const mode = navMeta?.mode || 'user';
      const isExplicitPick = mode === 'user' || mode === 'prev';
      const currentRequestId = ++activePlayRequestId;
      djAudioEngine.beginTrackSwitch();

      // 0ms INSTANT OPTIMISTIC UI UPDATE: Immediately switch currentTrack, queue, artwork, and status
      const initState = get();
      const outgoingTrack = initState.currentTrack;
      const initPool = initState.tracks.length > 0 ? initState.tracks : initState.catalogTracks;
      let optimisticQueue = initState.queue;
      if (newQueue && newQueue.length > 0) {
        optimisticQueue = newQueue;
      } else if (optimisticQueue.length === 0) {
        optimisticQueue = initPool;
      }

      const backStackUpdate =
        mode === 'user' && outgoingTrack && outgoingTrack.id !== track.id
          ? {
              playbackBackStack: pushToBackStack(initState.playbackBackStack, outgoingTrack),
              playbackForwardStack: [] as Track[],
            }
          : {};

      set({
        currentTrack: track,
        queue: optimisticQueue,
        isPlaying: true,
        playbackState: 'buffering',
        currentTime: 0,
        duration: track.duration || 0,
        ...(mode === 'user' ? { trackTransitionDirection: 'fade' as const } : {}),
        ...backStackUpdate,
      });

      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aura_last_track_id', track.id);
          localStorage.setItem('aura_last_track_position', '0');
        }
      } catch {}

      djAudioEngine.primeDecks();
      djAudioEngine.cancelActiveTransitions(true);
      offlineStorage.revokeActiveBlobUrl();
      const state = get();

      let playableTrack: Track = { ...track };
      // Never reuse stale/revoked blob: URLs persisted from earlier sessions or cache runs
      if (playableTrack.audioUrl?.startsWith('blob:') && !playableTrack.file && !playableTrack.blob) {
        playableTrack.audioUrl = undefined;
      }

      // Offline Guard: Prevent network fetch failure and toast informative guidance
      if (!state.isOnline) {
        const isDownloaded = state.downloadedTrackIds.includes(playableTrack.id) || !!playableTrack.file || !!playableTrack.blob;
        if (!isDownloaded) {
          const hasOffline = await offlineStorage.hasTrack(playableTrack.id);
          if (!hasOffline) {
            djAudioEngine.endTrackSwitch();
            get().addToast('هذه الأغنية غير محمّلة للاستماع بدون إنترنت', undefined, 'warning');
            return;
          }
        }
      }

      const isLocalHost = isDevLocalServer();

      // 1. Check in-memory file/blob or stored audio in AuraWaveOfflineDB / OPFS / Dexie
      if (!playableTrack.file && !playableTrack.blob) {
        try {
          const offlineRec = await offlineStorage.getTrack(playableTrack.id);
          if (offlineRec && offlineRec.audioBlob) {
            const targetDeck = djAudioEngine.getActiveChannelName ? djAudioEngine.getActiveChannelName() : 'default';
            const safeDelayMs = Math.max(5000, ((get().automixDuration || 6) + 3) * 1000);
            const blobUrl = offlineStorage.createTrackBlobUrl(offlineRec.audioBlob, targetDeck, safeDelayMs);
            playableTrack = {
              ...playableTrack,
              blob: offlineRec.audioBlob,
              audioUrl: blobUrl,
              isPreview: false,
              streamSource: 'local-blob',
            };
          } else {
            let blob = await getAudioFileFromStorage(playableTrack.id);
            if (!blob && playableTrack.trackNumber) {
              blob = await getAudioFileFromStorage(`track_catalog_${playableTrack.trackNumber}`);
            }
            if (blob) {
              playableTrack = {
                ...playableTrack,
                blob,
                audioUrl: djAudioEngine.createManagedAudioUrl(blob),
                isPreview: false,
                streamSource: 'local-blob',
              };
            }
          }
        } catch (err) {
          console.warn('Error retrieving audio blob from storage:', err);
        }
      }

      // 2. Saved Directory Handle
      if (!playableTrack.file && !playableTrack.blob && !playableTrack.audioUrl && playableTrack.fileName) {
        try {
          const db = await getDB();
          const dirHandle = await db.get('settings', 'savedDirectoryHandle');
          if (dirHandle) {
            const perm = await dirHandle.queryPermission({ mode: 'read' });
            if (perm === 'granted') {
              const fileHandle = await dirHandle.getFileHandle(playableTrack.fileName);
              const file = await fileHandle.getFile();
              playableTrack = {
                ...playableTrack,
                file,
                blob: file,
                audioUrl: djAudioEngine.createManagedAudioUrl(file),
                isPreview: false,
                streamSource: 'local-blob',
              };
            }
          }
        } catch (err) {
          console.warn('Error reading from saved directory handle:', err);
        }
      }

      // 3. Catalog & localhost resolution (always recover canonical HTTPS URL if audioUrl was cleared/local)
      if (!playableTrack.file && !playableTrack.blob) {
        if (!isLocalHost && playableTrack.audioUrl && playableTrack.audioUrl.startsWith('/songs/')) {
          playableTrack = { ...playableTrack, audioUrl: undefined };
        }
        if (!playableTrack.audioUrl) {
          const catItem = resolveCatalogTrackItem(playableTrack.fileName, playableTrack.title, playableTrack.artist, playableTrack.trackNumber);
          if (catItem && catItem.audioUrl && (catItem.audioUrl.startsWith('http') || isLocalHost)) {
            playableTrack = { ...playableTrack, audioUrl: catItem.audioUrl, fileName: catItem.fileName };
          }
        }
      }

      // 4. Resolve playable stream via SoundCloud -> Archive.org -> iTunes Preview
      let isPreviewNoticeNeeded = false;
      if (!playableTrack.file && !playableTrack.blob && (!playableTrack.audioUrl || playableTrack.audioUrl.startsWith('/api/stream'))) {
        try {
          const streamInfo = await resolvePlayableStreamInfo(playableTrack);
          if (streamInfo && streamInfo.url) {
            playableTrack = {
              ...playableTrack,
              audioUrl: streamInfo.url,
              duration: streamInfo.duration && streamInfo.duration > 30 ? streamInfo.duration : playableTrack.duration,
              isPreview: streamInfo.isPreview,
              streamSource: streamInfo.source,
            };
            if (streamInfo.isPreview) {
              isPreviewNoticeNeeded = true;
            }
          }
        } catch (streamErr) {
          console.warn('[Stream Resolver] Error resolving stream:', streamErr);
        }
      }

      // Detect if track is an iTunes preview (by flag or URL signature)
      if (
        playableTrack.isPreview ||
        isPreviewNoticeNeeded ||
        (playableTrack.audioUrl && (
          playableTrack.audioUrl.includes('mzstatic.com') ||
          playableTrack.audioUrl.includes('/AudioPreview')
        ))
      ) {
        playableTrack.isPreview = true;
        get().addToast(
          '⚠️ جاري تشغيل عينة رسمية (30 ثانية) — اسحب ملف الأغنية للاستماع للنسخة الكاملة',
          undefined,
          'warning'
        );
      }

      // If still completely unplayable, inform the user with an actionable toast
      if (!playableTrack.file && !playableTrack.blob && !playableTrack.audioUrl) {
        djAudioEngine.endTrackSwitch();
        get().addToast(`تعذر تشغيل "${track.title}" - يرجى استيراد ملف الأغنية أو التأكد من توفر الملف`, undefined, 'warning');
        return;
      }

      // Smart queue reference: only change queue if different
      const availablePool = state.tracks.length > 0 ? state.tracks : state.catalogTracks;
      let updatedQueue = state.queue;
      if (newQueue && newQueue.length > 0) {
        if (state.queue.length !== newQueue.length || state.queue[0]?.id !== newQueue[0]?.id) {
          updatedQueue = newQueue;
        }
      } else if (updatedQueue.length === 0) {
        updatedQueue = availablePool;
      }

      updateMediaSession(playableTrack, true, getMediaSessionCallbacks(get));

      // IMMEDIATE UI STATE UPDATE: gives 0ms instant feedback on mobile tap & updates Recently Played history
      set({
        currentTrack: playableTrack,
        queue: updatedQueue,
        history: pushTrackToHistory(get().history, playableTrack),
        currentTime: 0,
        duration: playableTrack.duration || 0,
        playbackState: 'buffering',
      });

      // Abort stale requests if a newer track was triggered rapidly
      if (currentRequestId !== activePlayRequestId) {
        console.log('[playTrack] Aborted stale load request for:', track.title);
        return;
      }

      djAudioEngine.purgeUnusedObjectUrls();

      // Phase 4: Watchdog timeout (10s local, 22s remote stream) to prevent silent hangs
      const isRemoteStream = !playableTrack.file && !playableTrack.blob;
      const timeoutMs = isRemoteStream ? 22000 : 10000;
      let watchdogHandled = false;
      const watchdogTimer = setTimeout(() => {
        const curState = get();
        if (
          !watchdogHandled &&
          currentRequestId === activePlayRequestId &&
          curState.playbackState === 'buffering' &&
          curState.currentTrack?.id === playableTrack.id &&
          !djAudioEngine.isPlaying()
        ) {
          watchdogHandled = true;
          console.warn(`[Audio Engine] Watchdog timeout (${timeoutMs}ms) exceeded for: ${playableTrack.title}`);
          get().handleTrackPlaybackError(playableTrack, new Error('Playback timeout'), currentRequestId, !isExplicitPick);
        }
      }, timeoutMs);

      const cancelWatchdog = () => {
        watchdogHandled = true;
        clearTimeout(watchdogTimer);
      };

      // Launch audio playback asynchronously with auto-retry fallback
      djAudioEngine.playTrack(playableTrack).then(async (success) => {
        cancelWatchdog();
        if (currentRequestId !== activePlayRequestId) {
          console.log('[playTrack] Ignored resolved playback for stale request:', playableTrack.title);
          return;
        }
        if (!success) {
          console.warn('[Audio Engine] Primary stream failed, attempting resilient direct stream fallback...');
          // 1. Direct Apple Music / AAC stream fallback (instant, guaranteed playable anywhere)
          if (playableTrack.previewUrl) {
            console.log('[Audio Engine] Playing direct preview stream:', playableTrack.previewUrl);
            const fallbackTrack = { ...playableTrack, audioUrl: playableTrack.previewUrl, isPreview: true };
            const fallbackSuccess = await djAudioEngine.playTrack(fallbackTrack);
            if (fallbackSuccess) {
              set({ isPlaying: true, playbackState: 'playing', currentTrack: fallbackTrack });
              get().addToast(
                '⚠️ جاري تشغيل عينة رسمية (30 ثانية) — اسحب ملف الأغنية للاستماع للنسخة الكاملة',
                undefined,
                'warning'
              );
              // Asynchronously resolve full-length stream and upgrade seamlessly at current position
              resolvePlayableStream({ ...playableTrack, audioUrl: undefined }).then((fullUrl) => {
                if (fullUrl && fullUrl !== fallbackTrack.audioUrl && !fullUrl.includes('mzstatic.com') && !fullUrl.includes('AudioPreview')) {
                  console.log('[Audio Engine] Seamlessly upgrading fallback to full-length stream:', fullUrl);
                  const activeDeck = djAudioEngine.getActiveDeck();
                  if (activeDeck.track?.id === fallbackTrack.id) {
                    const curTime = activeDeck.getCurrentTime();
                    activeDeck.audio.src = fullUrl;
                    activeDeck.audio.currentTime = curTime;
                    activeDeck.audio.play().catch(() => {});
                  }
                }
              });
              return;
            }
          }

          // 2. Query param preview fallback
          if (playableTrack.audioUrl && playableTrack.audioUrl.includes('preview=')) {
            try {
              const urlObj = new URL(playableTrack.audioUrl, window.location.origin);
              const prevUrl = urlObj.searchParams.get('preview');
              if (prevUrl) {
                console.log('[Audio Engine] Playing query preview stream:', prevUrl);
                const fallbackTrack = { ...playableTrack, audioUrl: prevUrl, isPreview: true };
                const fallbackSuccess = await djAudioEngine.playTrack(fallbackTrack);
                if (fallbackSuccess) {
                  set({ isPlaying: true, playbackState: 'playing', currentTrack: fallbackTrack });
                  get().addToast(
                    '⚠️ جاري تشغيل عينة رسمية (30 ثانية) — اسحب ملف الأغنية للاستماع للنسخة الكاملة',
                    undefined,
                    'warning'
                  );
                  resolvePlayableStream({ ...playableTrack, audioUrl: undefined }).then((fullUrl) => {
                    if (fullUrl && fullUrl !== fallbackTrack.audioUrl && !fullUrl.includes('mzstatic.com') && !fullUrl.includes('AudioPreview')) {
                      console.log('[Audio Engine] Seamlessly upgrading query preview to full-length stream:', fullUrl);
                      const activeDeck = djAudioEngine.getActiveDeck();
                      if (activeDeck.track?.id === fallbackTrack.id) {
                        const curTime = activeDeck.getCurrentTime();
                        activeDeck.audio.src = fullUrl;
                        activeDeck.audio.currentTime = curTime;
                        activeDeck.audio.play().catch(() => {});
                      }
                    }
                  });
                  return;
                }
              }
            } catch {}
          }

          // 3. Alternative stream resolver fallback
          clearResolvedStreamCache(playableTrack);
          const fallbackUrl = await resolvePlayableStream({ ...playableTrack, audioUrl: undefined });
          if (currentRequestId !== activePlayRequestId) return;
          if (fallbackUrl && fallbackUrl !== playableTrack.audioUrl) {
            playableTrack = { ...playableTrack, audioUrl: fallbackUrl };
            const retrySuccess = await djAudioEngine.playTrack(playableTrack);
            if (currentRequestId !== activePlayRequestId) return;
            if (retrySuccess) {
              set({ isPlaying: true, playbackState: 'playing', currentTrack: playableTrack });
              return;
            }
          }
          set({ isPlaying: false, playbackState: 'error' });
          await get().handleTrackPlaybackError(playableTrack, new Error('Stream resolution failed'), currentRequestId, !isExplicitPick);
        } else {
          set({ isPlaying: true, playbackState: 'playing', consecutivePlaybackErrors: 0 });

          // Smart Auto-Cache (LRU 25 tracks) in background after initial stream/Bluetooth buffer stabilizes
          if (get().isOnline && get().isAutoCacheEnabled && !get().downloadedTrackIds.includes(playableTrack.id)) {
            const trackToCache = { ...playableTrack };
            setTimeout(async () => {
              if (get().currentTrack?.id !== trackToCache.id || !get().isPlaying) return;
              try {
                const blob = await fetchTrackBlob(trackToCache);
                if (blob) {
                  const coverBlob = await fetchTrackCoverBlob(trackToCache);
                  await offlineStorage.saveTrack({
                    id: trackToCache.id,
                    audioBlob: blob,
                    coverBlob,
                    mimeType: blob.type || 'audio/mpeg',
                    sizeBytes: blob.size,
                    savedAt: Date.now(),
                    isManualDownload: false,
                    title: trackToCache.title,
                    artist: trackToCache.artist,
                    duration: trackToCache.duration,
                  });
                  await offlineStorage.manageLruCache(25);
                  const allIds = await offlineStorage.getAllTrackIds();
                  set((s) => ({ downloadedTrackIds: Array.from(new Set([...s.downloadedTrackIds, ...allIds])) }));
                }
              } catch {}
            }, 15000);
          }

          // Instant Pre-buffering: Prepare the true upcoming track in idle DeckChannel for <15ms skip & exact AutoMix readiness
          lockedAutoNext = null;
          getStableNextResolution(true).then((resolution) => {
            const res = resolution?.targetTrack;
            if (res && res.id !== playableTrack.id && (res.file || res.blob || res.audioUrl)) {
              djAudioEngine.preloadNextTrack(res);
            }
          }).catch(() => {});
        }
      }).catch(async (err) => {
        cancelWatchdog();
        if (currentRequestId !== activePlayRequestId) return;
        console.warn('Play track notice, trying direct stream fallback:', err);
        if (playableTrack.previewUrl) {
          const fallbackTrack = { ...playableTrack, audioUrl: playableTrack.previewUrl, isPreview: true };
          const fallbackSuccess = await djAudioEngine.playTrack(fallbackTrack);
          if (currentRequestId !== activePlayRequestId) return;
          if (fallbackSuccess) {
            set({ isPlaying: true, playbackState: 'playing', currentTrack: fallbackTrack });
            get().addToast(
              '⚠️ جاري تشغيل عينة رسمية (30 ثانية) — اسحب ملف الأغنية للاستماع للنسخة الكاملة',
              undefined,
              'warning'
            );
            return;
          }
        }
        set({ isPlaying: false, playbackState: 'error' });
        await get().handleTrackPlaybackError(playableTrack, err, currentRequestId, !isExplicitPick);
      });

      // Background cover art enrichment if track has fallback cover
      if (playableTrack.artworkUrl?.startsWith('data:image/svg')) {
        fetchOnlineArtwork(playableTrack.title, playableTrack.artist).then(async (artBlob) => {
          if (artBlob) {
            const newUrl = URL.createObjectURL(artBlob);
            const enriched: Track = { ...playableTrack, artworkUrl: newUrl };
            const db = await getDB();
            await db.put('artworkBlobs', { id: playableTrack.id, blob: artBlob });

            updateTrackInAllArrays(playableTrack.id, { artworkUrl: newUrl });
          }
        });
      }

      // Background lyrics fetch if needed
      if (!playableTrack.syncedLyrics || playableTrack.syncedLyrics.length === 0) {
        fetchLyricsOnline(playableTrack.title, playableTrack.artist, playableTrack.duration).then(
          (res) => {
            if (res && (res.syncedLyrics || res.plainLyrics)) {
              updateTrackInAllArrays(playableTrack.id, {
                syncedLyrics: res.syncedLyrics,
                lyrics: res.plainLyrics || playableTrack.lyrics,
              });
            }
          }
        );
      }
    },

    togglePlayPause: async () => {
      triggerHaptic('medium');
      djAudioEngine.primeDecks();
      const { isPlaying, currentTrack, tracks, catalogTracks, playbackState } = get();
      const effectivePool = tracks.length > 0 ? tracks : catalogTracks;
      if (!currentTrack && effectivePool.length > 0) {
        get().playTrack(effectivePool[0], effectivePool);
        return;
      }
      if (!currentTrack) return;

      const activeAudio = djAudioEngine.getActiveAudio();
      const isAudioActive = activeAudio && !activeAudio.paused && !activeAudio.ended && activeAudio.currentTime > 0;
      const isEnginePlaying = djAudioEngine.isPlaying();
      const shouldPause = isPlaying || isAudioActive || isEnginePlaying;

      if (shouldPause) {
        cancelNetworkAutoResume();
        djAudioEngine.pause();
        set({ isPlaying: false });
        updateMediaSession(currentTrack, false, getMediaSessionCallbacks(get));
      } else {
        // RESILIENT RECOVERY: If current track is unready, unprimed, in error state, or has no valid audio source,
        // re-run playTrack to establish a fresh, working playback stream rather than silently failing!
        const isBrokenOrUnprimed =
          playbackState === 'error' ||
          !activeAudio?.src ||
          activeAudio.error !== null ||
          (activeAudio.readyState === 0 && activeAudio.currentTime === 0);

        if (isBrokenOrUnprimed) {
          console.log('[togglePlayPause] Track in unready/error state, reloading via playTrack...');
          await get().playTrack(currentTrack);
          return;
        }

        const success = await djAudioEngine.play();
        if (!success) {
          console.warn('[togglePlayPause] Resume failed, recovering via fresh playTrack...');
          await get().playTrack(currentTrack);
        } else {
          set({ isPlaying: true, playbackState: 'playing' });
          updateMediaSession(currentTrack, true, getMediaSessionCallbacks(get));
        }
      }
    },

    nextTrack: async (options?: { forceImmediate?: boolean; isAutoMixTrigger?: boolean } | boolean) => {
      cancelNetworkAutoResume();
      triggerHaptic('light');
      djAudioEngine.beginTrackSwitch();
      djAudioEngine.primeDecks();
      const state = get();
      const { currentTrack, automixEnabled, isPlaying, automixStyle, playbackForwardStack } = state;
      const effectivePool = state.tracks.length > 0 ? state.tracks : state.catalogTracks;
      if (!currentTrack) {
        if (effectivePool.length > 0) {
          await get().playTrack(effectivePool[0], effectivePool, { mode: 'next' });
        } else {
          djAudioEngine.endTrackSwitch();
        }
        return;
      }

      const outgoingTrack = currentTrack;
      const isEnginePlaying = isPlaying || djAudioEngine.isPlaying();
      // AutoMix is ONLY for scheduled natural song endings, NOT manual user button taps!
      const isAutoMixTrigger = typeof options === 'object' && !!options.isAutoMixTrigger;
      const forceImmediate = typeof options === 'object' ? (options.forceImmediate !== false) : true;
      const shouldUseAutoMix = isAutoMixTrigger && !forceImmediate && automixEnabled && isEnginePlaying;

      // If the user previously pressed Previous, Next returns them right back to the song they were listening to
      if (playbackForwardStack.length > 0) {
        const forwardTrack = playbackForwardStack[playbackForwardStack.length - 1];
        const remainingForward = playbackForwardStack.slice(0, -1);
        set({
          playbackBackStack: pushToBackStack(state.playbackBackStack, outgoingTrack),
          playbackForwardStack: remainingForward,
          history: pushTrackToHistory(state.history, outgoingTrack),
          trackTransitionDirection: 'next',
        });
        if (shouldUseAutoMix) {
          automixOutgoingTrack = outgoingTrack;
          set({ isAutoMixingLive: true });
          try {
            await djAudioEngine.transitionTo(forwardTrack, automixStyle);
          } finally {
            automixOutgoingTrack = null;
            djAudioEngine.endTrackSwitch();
          }
        } else {
          automixOutgoingTrack = null;
          djAudioEngine.cancelActiveTransitions(true);
          await get().playTrack(forwardTrack, undefined, { mode: 'next' });
        }
        return;
      }

      const resolution = shouldUseAutoMix
        ? await getStableNextResolution()
        : await resolveNextQueueTrack(state);
      lockedAutoNext = null;
      if (!resolution) {
        djAudioEngine.endTrackSwitch();
        djAudioEngine.pause();
        set({ isPlaying: false });
        return;
      }

      const { targetTrack, fromUserQueue, remainingUserQueue, effectiveQueue } = resolution;

      if (fromUserQueue) {
        const nextUpCleared = remainingUserQueue?.[0]?.id || null;
        set({
          userQueue: remainingUserQueue || [],
          nextUpTrackId: nextUpCleared,
        });
      } else {
        const nextUpCleared = get().nextUpTrackId === targetTrack.id ? null : get().nextUpTrackId;
        set({
          queue: effectiveQueue,
          nextUpTrackId: nextUpCleared,
        });
      }

      if (shouldUseAutoMix) {
        // Keep outgoing track alive and visible smoothly during the intro of crossfade until midpoint 50%
        automixOutgoingTrack = outgoingTrack;
        set({
          isAutoMixingLive: true,
          trackTransitionDirection: 'next',
        });
        try {
          await djAudioEngine.transitionTo(targetTrack, automixStyle);
        } finally {
          automixOutgoingTrack = null;
          djAudioEngine.endTrackSwitch();
        }
      } else {
        automixOutgoingTrack = null;
        djAudioEngine.cancelActiveTransitions(true);
        set({
          currentTrack: targetTrack,
          isPlaying: true,
          playbackState: 'buffering',
          currentTime: 0,
          duration: targetTrack.duration || 0,
          trackTransitionDirection: 'next',
          history: pushTrackToHistory(get().history, outgoingTrack),
          playbackBackStack:
            outgoingTrack.id !== targetTrack.id
              ? pushToBackStack(get().playbackBackStack, outgoingTrack)
              : get().playbackBackStack,
        });
        await get().playTrack(targetTrack, undefined, { mode: 'next' });
      }

      if (!targetTrack.syncedLyrics || targetTrack.syncedLyrics.length === 0) {
        fetchLyricsOnline(targetTrack.title, targetTrack.artist, targetTrack.duration).then((res) => {
          if (res && (res.syncedLyrics || res.plainLyrics)) {
            updateTrackInAllArrays(targetTrack.id, {
              syncedLyrics: res.syncedLyrics,
              lyrics: res.plainLyrics || targetTrack.lyrics,
            });
          }
        });
      }
    },

    previousTrack: async () => {
      cancelNetworkAutoResume();
      triggerHaptic('light');
      djAudioEngine.primeDecks();
      const { queue, currentTrack, currentTime, playbackBackStack, playbackForwardStack, history } = get();
      if (!currentTrack) {
        djAudioEngine.endTrackSwitch();
        return;
      }

      const now = Date.now();
      const isQuickDoubleTap = now - lastPreviousTapAt <= 2000;
      lastPreviousTapAt = now;

      if (currentTime > 3 && !isQuickDoubleTap) {
        djAudioEngine.seek(0);
        set({ currentTime: 0 });
        return;
      }

      // 1. Check real playback Back Stack (works across Search, AutoMix, Shuffle & Queue changes!)
      let rawPrev: Track | null = null;
      let nextBackStack = playbackBackStack;
      for (let i = playbackBackStack.length - 1; i >= 0; i--) {
        if (playbackBackStack[i]?.id && playbackBackStack[i].id !== currentTrack.id) {
          rawPrev = playbackBackStack[i];
          nextBackStack = playbackBackStack.slice(0, i);
          break;
        }
      }

      // 2. Fallback to sequential queue position if back stack had no prior song
      if (!rawPrev) {
        const effectivePool = get().tracks.length > 0 ? get().tracks : get().catalogTracks;
        const effectiveQueue = queue.length > 0 ? queue : effectivePool;
        const currentIndex = effectiveQueue.findIndex((t) => t.id === currentTrack.id);
        if (currentIndex > 0) {
          rawPrev = effectiveQueue[currentIndex - 1];
        }
      }

      // 3. Final fallback to recently played history
      if (!rawPrev && history.length > 0) {
        rawPrev = history.find((h) => h.id !== currentTrack.id) || null;
      }

      if (rawPrev) {
        djAudioEngine.beginTrackSwitch();
        djAudioEngine.cancelActiveTransitions(true);

        const cleanOutgoing = sanitizeTrackForHistory(currentTrack);
        const nextForward =
          playbackForwardStack[playbackForwardStack.length - 1]?.id === cleanOutgoing.id
            ? playbackForwardStack
            : [...playbackForwardStack, cleanOutgoing].slice(-50);

        // Persist updated back stack cleanly
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('aura_playback_back_stack', JSON.stringify(nextBackStack.slice(-30)));
          }
        } catch {}

        const cleanPrev = sanitizeTrackForHistory(rawPrev);
        // 0ms Optimistic UI update while preserving the current song in Forward Stack so it is NEVER lost
        set({
          currentTrack: cleanPrev,
          isPlaying: true,
          playbackState: 'buffering',
          currentTime: 0,
          duration: cleanPrev.duration || 0,
          trackTransitionDirection: 'prev',
          playbackBackStack: nextBackStack,
          playbackForwardStack: nextForward,
        });

        let prevTrack = cleanPrev;
        if (!prevTrack.file && !prevTrack.blob) {
          try {
            const db = await getDB();
            let item = await db.get('audioBlobs', prevTrack.id);
            if (!item && prevTrack.trackNumber) {
              item = await db.get('audioBlobs', `track_catalog_${prevTrack.trackNumber}`);
            }
            if (item && item.blob) prevTrack = { ...cleanPrev, blob: item.blob };
          } catch {}
        }
        await get().playTrack(prevTrack, undefined, { mode: 'prev' });
      } else {
        djAudioEngine.endTrackSwitch();
        djAudioEngine.seek(0);
        set({ currentTime: 0 });
      }
    },

    seek: (time: number) => {
      djAudioEngine.seek(time);
      set({ currentTime: time });
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aura_last_track_position', String(Math.floor(time)));
        }
      } catch {}
      const { duration, isPlaying, playbackRate } = get();
      updateMediaSessionPosition(duration, time, isPlaying ? (playbackRate || 1) : 0, true);
    },

    setVolume: (vol: number) => {
      djAudioEngine.setVolume(vol);
      set({ volume: vol });
      getDB().then((db) => db.put('settings', vol, 'volume'));
    },

    setPlaybackRate: (rate: number) => {
      djAudioEngine.setPlaybackRate(rate);
      set({ playbackRate: rate });
    },

    toggleShuffle: () => {
      const state = get();
      const nextShuffle = !state.shuffle;
      streamingPreloader.cancelOrInvalidate();
      try {
        localStorage.setItem('aura_shuffle', String(nextShuffle));
      } catch {}
      userSyncService.syncSettings({ shuffle: nextShuffle });
      if (nextShuffle) {
        const origQueue = [...state.queue];
        const current = state.currentTrack;
        let pool = [...state.queue];
        if (current) {
          pool = pool.filter((t) => t.id !== current.id);
        }
        // Fisher-Yates shuffle algorithm
        for (let i = pool.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        const shuffledQueue = current ? [current, ...pool] : pool;
        set({
          shuffle: true,
          originalQueue: origQueue,
          queue: shuffledQueue,
        });
        get().addToast('تم تفعيل الخلط العشوائي الذكي (Smart Shuffle)', undefined, 'info');
      } else {
        const restored = state.originalQueue && state.originalQueue.length > 0 ? state.originalQueue : state.queue;
        set({
          shuffle: false,
          queue: restored,
          originalQueue: [],
        });
        get().addToast('تم استعادة الترتيب الأصلي لقائمة الانتظار', undefined, 'info');
      }
    },

    cycleRepeat: () => {
      set((state) => {
        const modes: RepeatMode[] = ['off', 'all', 'one'];
        const next = modes[(modes.indexOf(state.repeatMode) + 1) % modes.length];
        try {
          localStorage.setItem('aura_repeat_mode', next);
        } catch {}
        userSyncService.syncSettings({ repeat_mode: next });
        return { repeatMode: next };
      });
    },

    setAutoMix: (enabled: boolean, duration?: number) => {
      triggerHaptic('medium');
      const dur = duration !== undefined ? duration : get().automixDuration;
      djAudioEngine.setAutoMix(enabled, dur);
      set({ automixEnabled: enabled, automixDuration: dur });
      getDB().then((db) => db.put('settings', { enabled, duration: dur }, 'automix'));
      userSyncService.syncSettings({ automix_duration: dur });
    },

    setAutomixStyle: (style: AutoMixStyle) => {
      djAudioEngine.setAutoMixStyle(style);
      set({ automixStyle: style });
      try {
        localStorage.setItem('aura_automix_style', style);
      } catch {}
      userSyncService.syncSettings({ automix_style: style });
    },

    triggerAutoMixNow: async () => {
      const s = get();
      if (!s.currentTrack || djAudioEngine.isMixActive()) return;
      if (!s.automixEnabled) {
        s.setAutoMix(true);
      }
      if (!s.isPlaying && !djAudioEngine.isPlaying()) {
        await djAudioEngine.play();
        set({ isPlaying: true, playbackState: 'playing' });
      }
      await get().nextTrack({ isAutoMixTrigger: true, forceImmediate: false });
    },

    setSoundboardOpen: (open: boolean) => set({ isSoundboardOpen: open }),
    setAutoMixModalOpen: (open: boolean) => set({ isAutoMixModalOpen: open }),
    setSpotlightOpen: (open: boolean) => set({ isSpotlightOpen: open }),

    playDJSound: (effect: 'scratch' | 'airhorn' | 'echo_drop' | 'laser' | 'cheer') => {
      djAudioEngine.playDJSound(effect);
    },

    toggleFavorite: async (trackId: string) => {
      triggerHaptic('success');
      const db = await getDB();
      const existing = await db.get('favorites', trackId);
      let isFav = false;
      if (existing) {
        await db.delete('favorites', trackId);
        isFav = false;
      } else {
        await db.put('favorites', { id: trackId, addedAt: Date.now() });
        isFav = true;
      }

      set((state) => ({
        favorites: isFav
          ? [...state.favorites, trackId]
          : state.favorites.filter((id) => id !== trackId),
      }));

      userSyncService.syncFavoriteToggle(trackId, isFav).catch(() => {});
    },

    clearFavorites: async () => {
      try {
        const db = await getDB();
        await db.clear('favorites');
      } catch {}
      try {
        await dexieDB.favorites.clear();
      } catch {}
      set({ favorites: [] });
      get().addToast('تم تفريغ قائمة المفضلة بنجاح', undefined, 'info');
    },

    setBassBoost: (level: number) => {
      const clamped = Math.max(0, Math.min(18, isNaN(level) ? 0 : level));
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setBassBoost(clamped);
      set({ bassBoost: clamped });
    },

    toggleSpatialAudio: () => {
      const next = !get().spatialAudio;
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setSpatialAudio(next);
      set({ spatialAudio: next });
      get().addToast(
        next
          ? 'تم تفعيل الصوت المكاني ثلاثي الأبعاد (Apple Spatial Audio)'
          : 'تم إيقاف الصوت المكاني (Standard Stereo)',
        undefined,
        'info'
      );
    },

    setSpatialAudio: (enabled: boolean) => {
      djAudioEngine.initContext().catch(() => {});
      const mode = enabled ? 'concert' : 'off';
      djAudioEngine.setSpatialMode(mode);
      set({ spatialAudio: enabled, spatialMode: mode });
    },

    setSpatialMode: (mode: SpatialMode) => {
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setSpatialMode(mode);
      set({ spatialMode: mode, spatialAudio: mode !== 'off' });
      const names: Record<SpatialMode, string> = {
        off: 'صوت ستيريو مباشر (Direct Stereo)',
        concert: 'قاعة حفلات كبرى (Grand Concert Hall)',
        studio: 'استوديو نقي (Hi-Fi Studio)',
        club: 'نادي ونظام بيز (Club Lounge)',
        '8d': 'صوت محيطي 8D فضائي (360° Spatial Orbit)',
      };
      get().addToast(`تم تفعيل: ${names[mode]}`, undefined, 'info');
    },

    setLoudnessNormalization: (enabled: boolean) => {
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setLoudnessNormalization(enabled);
      set({ loudnessNormalization: enabled });
      get().addToast(
        enabled
          ? 'تم تفعيل تطبيع الصوت الذكي (Smart Loudness EBU R128)'
          : 'تم إيقاف تطبيع الصوت (Standard Dynamics)',
        undefined,
        'info'
      );
    },

    setAnalogWarmth: (level: number) => {
      const clamped = Math.max(0, Math.min(100, isNaN(level) ? 0 : level));
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setAnalogWarmth(clamped);
      set({ analogWarmth: clamped });
    },

    setKaraokeMode: (enabled: boolean) => {
      djAudioEngine.initContext().catch(() => {});
      const level = get().karaokeVocalLevel ?? 0.85;
      djAudioEngine.setKaraokeMode(enabled, level);
      set({ karaokeMode: enabled });
      get().addToast(
        enabled
          ? 'تم تفعيل وضع الكاريوكي وعزل صوت المغني (Karaoke Vocal Cut)'
          : 'تم إيقاف وضع الكاريوكي والعودة للستيريو الأصلي',
        undefined,
        'info'
      );
    },

    setKaraokeVocalLevel: (level: number) => {
      const clamped = Math.max(0, Math.min(1, isNaN(level) ? 0.85 : level));
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setKaraokeLevel(clamped);
      set({ karaokeVocalLevel: clamped });
    },

    triggerVinylBrake: async () => {
      set({ isPlaying: false, activeLoopRoll: null });
      get().addToast('📀 Vinyl Brake / Turntable Power-Down', undefined, 'info');
      await djAudioEngine.triggerVinylBrake();
    },

    setLoopRoll: (roll: null | '1/4' | '1/2' | '1') => {
      djAudioEngine.initContext().catch(() => {});
      set({ activeLoopRoll: roll });
      djAudioEngine.setLoopRoll(roll);
      if (roll) {
        get().addToast(`🔁 Beat Loop Roll: ${roll} Beat`, undefined, 'info');
      }
    },

    toggle8DSpatial: () => {
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.toggle8DSpatial();
      const newMode = djAudioEngine.getSpatialMode();
      set({ spatialMode: newMode, spatialAudio: newMode !== 'off' });
      get().addToast(
        newMode === '8d'
          ? '🎧 تم تفعيل الصوت المحيطي 8D Binaural مع تثبيت البيس'
          : 'تم إيقاف الصوت المحيطي 8D',
        undefined,
        'info'
      );
    },

    setHarmonicJourneyOpen: (open: boolean) => {
      set({ isHarmonicJourneyOpen: open });
    },
    setSyncPartyOpen: (open: boolean) => {
      set({ isSyncPartyOpen: open });
    },
    setDeviceSwitcherOpen: (open: boolean) => {
      set({ isDeviceSwitcherOpen: open });
    },

    setActiveMoodFilter: (filter: string | null) => {
      set({ activeMoodFilter: filter });
    },

    setReverbSpace: (space: ReverbSpace) => {
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setReverbSpace(space);
      set({ reverbSpace: space });
      const spaceNames: Record<ReverbSpace, string> = {
        off: 'بدون صدى (Studio Direct)',
        studio: 'استوديو صوتي هادئ (Acoustic Studio)',
        arena: 'صالة حفلات ضخمة (Live Arena)',
        car: 'داخل سيارة فاخرة (Luxury Car)',
        vinyl_lounge: 'صالون الفينيل الدافئ (Vinyl Lounge)',
      };
      get().addToast(`بيئة الاستماع: ${spaceNames[space]}`, undefined, 'info');
    },

    setHapticFeedbackEnabled: (enabled: boolean) => {
      djAudioEngine.setHapticFeedback(enabled);
      set({ hapticFeedbackEnabled: enabled });
      if (enabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate([25, 40, 25]);
        } catch {}
      }
      get().addToast(
        enabled ? 'تم تفعيل الاهتزاز اللمسي مع ضربات البيز' : 'تم إيقاف الاهتزاز اللمسي',
        undefined,
        'info'
      );
    },

    setReactiveVisualsEnabled: (enabled: boolean) => {
      set({ reactiveVisualsEnabled: enabled });
    },

    setEqGain: (index: number, gain: number) => {
      const newGains = [...get().eqGains] as [number, number, number, number, number];
      newGains[index] = isNaN(gain) ? 0 : gain;
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setEqGains(newGains);
      set({ eqGains: newGains, activeEqPreset: 'Custom' });
      try {
        localStorage.setItem('aura_eq_gains', JSON.stringify(newGains));
        localStorage.setItem('aura_eq_preset', 'Custom');
      } catch {}
      userSyncService.syncSettings({ eq_gains: newGains, eq_preset: 'Custom' });
    },

    applyEqPreset: (preset: EqualizerPreset) => {
      djAudioEngine.initContext().catch(() => {});
      djAudioEngine.setEqGains(preset.gains);
      try {
        localStorage.setItem('aura_eq_gains', JSON.stringify(preset.gains));
        localStorage.setItem('aura_eq_preset', preset.name);
      } catch {}
      userSyncService.syncSettings({ eq_gains: preset.gains as [number, number, number, number, number], eq_preset: preset.name });
      const extraBass =
        preset.name === 'Bass Boost'
          ? 10
          : preset.name === 'Hip Hop / R&B'
          ? 6
          : preset.name === 'Electronic / EDM'
          ? 7
          : 0;
      djAudioEngine.setBassBoost(extraBass);
      set({
        eqGains: [...preset.gains],
        activeEqPreset: preset.name,
        bassBoost: extraBass,
      });
      get().addToast(`تم تفعيل وضع: ${preset.nameAr}`, undefined, 'info');
    },

    reorderQueue: (startIndex: number, endIndex: number) => {
      djAudioEngine.cancelPreload();
      streamingPreloader.cancelOrInvalidate();
      const newQueue = [...get().queue];
      const [removed] = newQueue.splice(startIndex, 1);
      newQueue.splice(endIndex, 0, removed);
      set({ queue: newQueue });
    },

    removeFromQueue: (index: number) => {
      djAudioEngine.cancelPreload();
      streamingPreloader.cancelOrInvalidate();
      const newQueue = [...get().queue];
      newQueue.splice(index, 1);
      set({ queue: newQueue });
    },

    addToQueue: (track: Track) => {
      const { userQueue } = get();
      if (userQueue.length >= MAX_USER_QUEUE) {
        get().addToast(`وصلت قائمة الانتظار للحد الأقصى (${MAX_USER_QUEUE} مسارات)`, undefined, 'warning');
        return;
      }
      streamingPreloader.cancelOrInvalidate();
      // Deduplicate if already present
      const filtered = userQueue.filter((t) => t.id !== track.id);
      const updated = [...filtered, track];
      set({
        userQueue: updated,
        nextUpTrackId: updated[0]?.id || null,
      });

      // Preload if it's now next up
      if (updated.length === 1) {
        resolveTrackAudioSource(track).then((resolved) => {
          if (resolved.file || resolved.blob || resolved.audioUrl) {
            djAudioEngine.preloadNextTrack(resolved);
          }
        });
      }

      triggerHaptic('success');

      get().addToast(`تمت إضافة "${track.title}" إلى قائمة الانتظار (${updated.length}/${MAX_USER_QUEUE})`, undefined, 'success');
    },

    playNext: (track: Track) => {
      const { userQueue, currentTrack } = get();
      if (!currentTrack) {
        get().playTrack(track);
        return;
      }

      streamingPreloader.cancelOrInvalidate();
      const filtered = userQueue.filter((t) => t.id !== track.id);
      if (filtered.length >= MAX_USER_QUEUE) {
        filtered.pop(); // Keep within MAX_USER_QUEUE limit
      }
      const updated = [track, ...filtered];

      set({
        userQueue: updated,
        nextUpTrackId: track.id,
      });

      // Immediately preload this next track into the audio engine idle deck
      resolveTrackAudioSource(track).then((resolved) => {
        if (resolved.file || resolved.blob || resolved.audioUrl) {
          djAudioEngine.preloadNextTrack(resolved);
        }
      });

      triggerHaptic('success');

      get().addToast(`تمت إضافة "${track.title}" للتشغيل التالي مباشرة`, undefined, 'success');
    },

    playNextInQueue: (track: Track) => {
      get().playNext(track);
    },

    playFromUserQueue: async (index: number) => {
      const { userQueue } = get();
      const target = userQueue[index];
      if (!target) return;
      streamingPreloader.cancelOrInvalidate();
      const updated = userQueue.filter((_, i) => i !== index);
      set({
        userQueue: updated,
        nextUpTrackId: updated[0]?.id || null,
      });
      await get().playTrack(target);
    },

    removeFromUserQueue: (index: number) => {
      streamingPreloader.cancelOrInvalidate();
      const { userQueue } = get();
      const updated = [...userQueue];
      updated.splice(index, 1);
      set({
        userQueue: updated,
        nextUpTrackId: updated[0]?.id || null,
      });
    },

    reorderUserQueue: (startIndex: number, endIndex: number) => {
      streamingPreloader.cancelOrInvalidate();
      const { userQueue } = get();
      const updated = [...userQueue];
      const [removed] = updated.splice(startIndex, 1);
      updated.splice(endIndex, 0, removed);
      set({
        userQueue: updated,
        nextUpTrackId: updated[0]?.id || null,
      });
    },

    clearUserQueue: () => {
      streamingPreloader.cancelOrInvalidate();
      set({
        userQueue: [],
        nextUpTrackId: null,
      });
      get().addToast('تم تفريغ قائمة الانتظار', undefined, 'info');
    },

    setCurrentUser: (user: AuthUser | null) => {
      const prev = get().currentUser;
      if (prev && prev.id && prev.id !== user?.id) {
        const s = get();
        authService.saveUserSnapshot(prev.id, {
          favorites: s.favorites,
          eqGains: s.eqGains,
          activeEqPreset: s.activeEqPreset,
          bassBoost: s.bassBoost,
          automixEnabled: s.automixEnabled,
          automixDuration: s.automixDuration,
          shuffle: s.shuffle,
          repeatMode: s.repeatMode,
          language: s.language,
          lastTrackId: s.currentTrack?.id,
          lastTrackPosition: s.currentTime,
        });
      }
      set({ currentUser: user });
      if (user && user.id && user.id !== prev?.id) {
        authService.loadUserSnapshot(user.id).then((snap) => {
          if (!snap) return;
          const updates: Partial<PlayerState> = {};
          if (snap.eqGains && Array.isArray(snap.eqGains) && snap.eqGains.length === 5) {
            updates.eqGains = snap.eqGains;
            djAudioEngine.setEqGains(snap.eqGains);
          }
          if (snap.activeEqPreset) updates.activeEqPreset = snap.activeEqPreset;
          if (typeof snap.bassBoost === 'number') {
            updates.bassBoost = snap.bassBoost;
            djAudioEngine.setBassBoost(snap.bassBoost);
          }
          if (typeof snap.automixEnabled === 'boolean') {
            updates.automixEnabled = snap.automixEnabled;
            updates.automixDuration = snap.automixDuration ?? get().automixDuration;
            djAudioEngine.setAutoMix(snap.automixEnabled, updates.automixDuration);
          }
          if (typeof snap.shuffle === 'boolean') updates.shuffle = snap.shuffle;
          if (snap.repeatMode) updates.repeatMode = snap.repeatMode as RepeatMode;
          if (snap.language) updates.language = snap.language;
          if (Object.keys(updates).length > 0) {
            set(updates);
          }
        }).catch(() => {});
      }
    },
    setIsAuthLoading: (loading: boolean) => set({ isAuthLoading: loading }),
    setAuthScreenOpen: (open: boolean) => set({ isAuthScreenOpen: open }),
    addTrackToLibrary: async (track: Track) => {
      const { tracks } = get();
      if (tracks.some((t) => t.id === track.id)) {
        get().addToast('الأغنية موجودة بالفعل في مكتبتك', undefined, 'info');
        return;
      }
      const updated = [track, ...tracks];
      set({ tracks: updated, filteredTracks: updated });
      try {
        const db = await getDB();
        await db.put('tracks', track);
      } catch (err) {
        console.warn('Error saving track to library:', err);
      }
      triggerHaptic('success');
      get().addToast(`تمت إضافة "${track.title}" إلى مكتبتك الموسيقية`, undefined, 'success');
    },
    removeTrackFromLibrary: async (trackId: string) => {
      const { tracks } = get();
      const updated = tracks.filter((t) => t.id !== trackId);
      set({ tracks: updated, filteredTracks: updated });
      try {
        const db = await getDB();
        await db.delete('tracks', trackId);
      } catch (err) {
        console.warn('Error removing track from library:', err);
      }
      triggerHaptic('medium');
      get().addToast('تمت إزالة الأغنية من مكتبتك', undefined, 'info');
    },

    setSelectedPlaylistId: (id: string | null) => set({ selectedPlaylistId: id }),
    setSelectedArtistName: (name: string | null) => set({ selectedArtistName: name }),
    setSelectedAlbumName: (name: string | null) => set({ selectedAlbumName: name }),
    setSelectedGenreName: (name: string | null) => set({ selectedGenreName: name }),
    setSelectedMixId: (id: string | null) => set({ selectedMixId: id }),

    openArtist: (artistName: string) => {
      if (!artistName) return;
      get().navigateTo({ tab: 'artist', artistName: artistName.trim() });
      set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    },

    openAlbum: (albumName: string, artistHint?: string) => {
      if (!albumName) return;
      get().navigateTo({ tab: 'album', albumName: albumName.trim(), artistName: artistHint?.trim() });
      set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    },

    openGenre: (genreName: string) => {
      if (!genreName) return;
      get().navigateTo({ tab: 'genre', genreName: genreName.trim() });
      set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    },

    openSmartMix: (mixId: string) => {
      if (!mixId) return;
      get().navigateTo({ tab: 'smart_mix', mixId: mixId.trim() });
      set({ isMobilePlayerOpen: false, isSpotlightOpen: false });
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    },

    recordTrackPlay: async (trackId: string) => {
      try {
        const res = await incrementPlayCountInDexie(trackId);
        set((state) => ({
          playStatsMap: {
            ...state.playStatsMap,
            [trackId]: res,
          },
        }));
      } catch (err) {
        console.warn('Failed to record track play:', err);
      }
    },

    startSongRadio: (track: Track) => {
      const { tracks, catalogTracks, history, playTrack, addToast } = get();
      const effectivePool = tracks.length > 0 ? tracks : catalogTracks;
      const historyIds = history.map((t) => t.id);
      const radioQueue = buildSongRadioQueue(track, effectivePool, historyIds);
      playTrack(radioQueue[0], radioQueue);
      addToast(`تم بدء راديو ${track.title} — ${radioQueue.length} مساراً متناغماً`, undefined, 'success');
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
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
        trackEditTarget: track !== undefined ? track : (open ? get().currentTrack : null),
      }),
    setPlaybackState: (state: PlaybackState) => set({ playbackState: state }),
    toggleRightSidebar: () => set((state) => ({ isRightSidebarOpen: !state.isRightSidebarOpen })),
    setRightSidebarOpen: (open: boolean) => set({ isRightSidebarOpen: open }),
    setActiveRightSidebarTab: (tab: 'queue' | 'now_playing') => set({ activeRightSidebarTab: tab }),
    setActiveFilterPill: (pill: 'all' | 'music' | 'podcasts') => set({ activeFilterPill: pill }),
    clearQueue: () => {
      djAudioEngine.cancelPreload();
      streamingPreloader.cancelOrInvalidate();
      set({ queue: [], originalQueue: [], userQueue: [], nextUpTrackId: null });
    },
    setExpandedPlayerTab: (tab: 'main' | 'up_next' | 'lyrics' | 'related') =>
      set({ expandedPlayerTab: tab }),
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

    syncCloudLibrary: async () => {
      if (!isCloudConfigured()) return;
      set({ isCloudSyncing: true });
      try {
        const fetched = await fetchCloudTracks();
        if (fetched.length > 0) {
          set((state) => {
            const fetchedMap = new Map(fetched.map((t) => [t.id, t]));
            // Merge cloud tracks into local library seamlessly
            const existingIds = new Set(state.tracks.map((t) => t.id));
            const newCloudTracks = fetched.filter((t) => !existingIds.has(t.id));
            const mergedTracks = state.tracks.map((t) => {
              const cloudVer = fetchedMap.get(t.id);
              return cloudVer ? { ...t, ...cloudVer, source: 'online' as const } : t;
            });
            const allTracks = [...newCloudTracks, ...mergedTracks];
            return {
              cloudTracks: fetched,
              tracks: allTracks,
              filteredTracks: allTracks,
            };
          });

          // Cache cloud tracks to Dexie for offline lookup
          try {
            const db = await getDB();
            const tx = db.transaction('tracks', 'readwrite');
            for (const t of fetched) {
              await tx.store.put(t);
            }
            await tx.done;
          } catch {}
        } else {
          set({ cloudTracks: [] });
        }
      } catch (err) {
        console.warn('[usePlayerStore] Cloud sync notice:', err);
      } finally {
        set({ isCloudSyncing: false });
      }
    },

    addCloudTrack: async (track: Track) => {
      set((state) => {
        const exists = state.tracks.some((t) => t.id === track.id);
        const updatedTracks = exists
          ? state.tracks.map((t) => (t.id === track.id ? track : t))
          : [track, ...state.tracks];
        const updatedCloud = [track, ...state.cloudTracks.filter((t) => t.id !== track.id)];
        return {
          tracks: updatedTracks,
          cloudTracks: updatedCloud,
          filteredTracks: updatedTracks,
        };
      });
      try {
        const db = await getDB();
        await db.put('tracks', track);
      } catch {}
    },

    deleteCloudTrackById: async (trackId: string) => {
      const track = get().tracks.find((t) => t.id === trackId);
      if (!track) return false;
      const success = await deleteCloudTrack(track);
      if (success) {
        set((state) => {
          const remaining = state.tracks.filter((t) => t.id !== trackId);
          const remainingCloud = state.cloudTracks.filter((t) => t.id !== trackId);
          return {
            tracks: remaining,
            cloudTracks: remainingCloud,
            filteredTracks: remaining,
            currentTrack: state.currentTrack?.id === trackId ? null : state.currentTrack,
          };
        });
        try {
          const db = await getDB();
          await db.delete('tracks', trackId);
        } catch {}
        get().addToast('تم حذف المسار من السحابة بنجاح', undefined, 'info');
      }
      return success;
    },
    setChangeArtworkModal: (open: boolean, track?: Track | null) => get().setTrackEditOpen(open, track),
    setMetadataEditorModal: (open: boolean, track?: Track | null) => get().setTrackEditOpen(open, track),

    updateTrackArtwork: async (trackId: string, artworkBlob: Blob, artworkUrl: string) => {
      const { tracks, currentTrack } = get();
      try {
        const db = await getDB();
        await db.put('artworkBlobs', { id: trackId, blob: artworkBlob });

        const updatedTracks = tracks.map((t) => {
          if (t.id === trackId) {
            const updated = { ...t, artworkUrl };
            db.put('tracks', updated).catch(() => {});
            return updated;
          }
          return t;
        });

        const isCurrent = currentTrack?.id === trackId;
        const newCurrent = isCurrent && currentTrack ? { ...currentTrack, artworkUrl } : currentTrack;

        set({
          tracks: updatedTracks,
          filteredTracks: updatedTracks,
          currentTrack: newCurrent,
        });

        if (isCurrent && newCurrent) {
          updateMediaSession(newCurrent, get().isPlaying, getMediaSessionCallbacks(get));
        }

        get().addToast('تم تحديث غلاف الأغنية بنجاح', undefined, 'success');
      } catch (err) {
        console.warn('Error updating track artwork:', err);
        get().addToast('تعذر حفظ الغلاف الجديد', undefined, 'warning');
      }
    },


    updateTrackMetadata: async (trackId: string, metadata: Partial<Track>, newArtworkBlob?: Blob, newArtworkUrl?: string) => {
      const { tracks, currentTrack } = get();
      try {
        const db = await getDB();
        if (newArtworkBlob && newArtworkUrl) {
          await db.put('artworkBlobs', { id: trackId, blob: newArtworkBlob });
          await dexieDB.artworkBlobs.put({ id: trackId, blob: newArtworkBlob });
          metadata.artworkUrl = newArtworkUrl;
        }

        const updatedTracks = tracks.map((t) => {
          if (t.id === trackId) {
            const updated = { ...t, ...metadata };
            db.put('tracks', updated).catch(() => {});
            dexieDB.tracks.put(updated).catch(() => {});
            return updated;
          }
          return t;
        });

        const isCurrent = currentTrack?.id === trackId;
        const newCurrent = isCurrent && currentTrack ? { ...currentTrack, ...metadata } : currentTrack;

        set({
          tracks: updatedTracks,
          filteredTracks: updatedTracks,
          currentTrack: newCurrent,
        });

        if (isCurrent && newCurrent) {
          updateMediaSession(newCurrent, get().isPlaying, getMediaSessionCallbacks(get));
        }

        get().addToast('تم تحديث بيانات الأغنية بنجاح', undefined, 'success');
      } catch (err) {
        console.warn('Error updating track metadata:', err);
        get().addToast('تعذر حفظ التعديلات', undefined, 'warning');
      }
    },

    cleanAndRepairLibrary: async () => {
      get().addToast('جارٍ فحص وتنظيف المكتبة...', undefined, 'info');
      await get().initStore();
      get().addToast('تم فحص المكتبة وحفظ التغييرات بنجاح', undefined, 'success');
    },

    toggleSmartAutoplay: () => {
      const next = !get().smartAutoplay;
      set({ smartAutoplay: next });
      get().addToast(
        next ? 'تم تفعيل التشغيل التلقائي الذكي' : 'تم إيقاف التشغيل التلقائي',
        undefined,
        'info'
      );
    },

    setSleepTimer: (setting: SleepTimerSetting) => {
      if (sleepTimerInterval) {
        clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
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

      sleepTimerInterval = setInterval(() => {
        const cur = get().sleepTimerRemaining;
        if (cur === null || cur <= 0) {
          clearInterval(sleepTimerInterval);
          sleepTimerInterval = null;
          return;
        }

        const nextSecs = cur - 1;
        if (nextSecs === 3 || (cur > 3 && nextSecs <= 3)) {
          // Smooth 3-second Apple Music audio volume fade-out to 0
          djAudioEngine.fadeVolume(0.0001, 3);
        }

        if (nextSecs <= 0) {
          clearInterval(sleepTimerInterval);
          sleepTimerInterval = null;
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
      set((state) => ({ toasts: [...state.toasts.slice(-4), newToast] }));
      setTimeout(() => {
        get().removeToast(id);
      }, 3500);
    },

    removeToast: (id: string) => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    },

    setActiveMood: (mood: string | null) => {
      const { tracks } = get();
      if (!mood) {
        set({ activeMood: null, filteredTracks: tracks });
        return;
      }

      const moodKeywords: Record<string, string[]> = {
        energize: ['workout', 'dance', 'party', 'fire', 'fast', 'rock', 'hip hop', 'hyper', 'beat', 'remix', 'run', 'power'],
        relax: ['chill', 'lofi', 'slow', 'acoustic', 'piano', 'calm', 'night', 'sleep', 'r&b', 'soft', 'sad'],
        focus: ['study', 'instrumental', 'ambient', 'calm', 'electronic', 'deep', 'soundtrack', 'c418', 'minecraft'],
        commute: ['road', 'pop', 'drive', 'trip', 'summer', 'wave', 'radio', 'car', 'starships'],
        party: ['club', 'edm', 'bass', 'trap', 'loud', 'hit', 'dance', 'remix', 'drill', 'fein', 'butterfly'],
      };

      const keys = moodKeywords[mood] || [];
      const filtered = tracks.filter((t) => {
        const text = `${t.title} ${t.artist} ${t.album} ${t.genre || ''}`.toLowerCase();
        return keys.some((k) => text.includes(k));
      });

      set({ activeMood: mood, filteredTracks: filtered.length > 0 ? filtered : tracks });
    },

    createPlaylist: async (name: string, trackIds: string[] = []) => {
      const newPl: Playlist = {
        id: `pl_${Date.now()}`,
        name,
        trackIds,
        createdAt: Date.now(),
      };
      const db = await getDB();
      await db.put('playlists', newPl);
      set((state) => ({ playlists: [...state.playlists, newPl] }));
      userSyncService.syncPlaylistUpsert(newPl).catch(() => {});
    },

    renamePlaylist: async (id: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const { playlists } = get();
      const pl = playlists.find((p) => p.id === id);
      if (!pl) return;
      const updatedPl: Playlist = { ...pl, name: trimmed };
      const db = await getDB();
      await db.put('playlists', updatedPl);
      set({
        playlists: playlists.map((p) => (p.id === id ? updatedPl : p)),
      });
      userSyncService.syncPlaylistUpsert(updatedPl).catch(() => {});
    },

    deletePlaylist: async (id: string) => {
      const db = await getDB();
      await db.delete('playlists', id);
      set((state) => ({ playlists: state.playlists.filter((p) => p.id !== id) }));
      userSyncService.syncPlaylistDelete(id).catch(() => {});
    },

    addTrackToPlaylist: async (playlistId: string, trackId: string) => {
      const { playlists } = get();
      const pl = playlists.find((p) => p.id === playlistId);
      if (!pl || pl.trackIds.includes(trackId)) return;

      const updatedPl: Playlist = {
        ...pl,
        trackIds: [...pl.trackIds, trackId],
      };
      const db = await getDB();
      await db.put('playlists', updatedPl);
      set({
        playlists: playlists.map((p) => (p.id === playlistId ? updatedPl : p)),
      });
      userSyncService.syncPlaylistUpsert(updatedPl).catch(() => {});
    },

    removeTrackFromPlaylist: async (playlistId: string, trackId: string) => {
      const { playlists } = get();
      const pl = playlists.find((p) => p.id === playlistId);
      if (!pl) return;

      const updatedPl: Playlist = {
        ...pl,
        trackIds: pl.trackIds.filter((id) => id !== trackId),
      };
      const db = await getDB();
      await db.put('playlists', updatedPl);
      set({
        playlists: playlists.map((p) => (p.id === playlistId ? updatedPl : p)),
      });
      userSyncService.syncPlaylistUpsert(updatedPl).catch(() => {});
    },

    downloadTrackForOffline: async (trackOrId: string | Track) => {
      const { tracks, catalogTracks, currentTrack, queue, userQueue, downloadedTrackIds, downloadingTrackIds, addToast } = get();
      const targetId = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
      const track =
        (typeof trackOrId === 'object' && trackOrId) ||
        tracks.find((t) => t.id === targetId) ||
        catalogTracks.find((t) => t.id === targetId) ||
        (currentTrack?.id === targetId ? currentTrack : undefined) ||
        userQueue.find((t) => t.id === targetId) ||
        queue.find((t) => t.id === targetId);
      if (!track) {
        addToast('تعذر العثور على بيانات المسار للتنزيل', undefined, 'warning');
        return;
      }

      if (downloadedTrackIds.includes(track.id)) {
        addToast(`المسار "${track.title}" محفوظ مسبقاً للأوفلاين`, undefined, 'info');
        return;
      }

      if (downloadingTrackIds.includes(track.id)) {
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        addToast('لا يوجد اتصال بالإنترنت — لا يمكن التنزيل الآن', undefined, 'warning');
        return;
      }

      set({ downloadingTrackIds: [...get().downloadingTrackIds, track.id] });
      addToast(`جاري حفظ "${track.title}" للاستماع بدون إنترنت...`, undefined, 'info');
      StorageManager.requestPersistence().catch(() => {});

      try {
        const blob = await fetchTrackBlob(track, catalogTracks);
        if (blob) {
          const coverBlob = await fetchTrackCoverBlob(track);
          await offlineStorage.saveTrack({
            id: track.id,
            audioBlob: blob,
            coverBlob,
            mimeType: blob.type || 'audio/mpeg',
            sizeBytes: blob.size,
            savedAt: Date.now(),
            isManualDownload: true,
            title: track.title,
            artist: track.artist,
            duration: track.duration,
          });
          await saveAudioFileToStorage(track.id, blob);
          if (track.trackNumber) {
            await saveAudioFileToStorage(`track_catalog_${track.trackNumber}`, blob);
          }
          const latestSaved = new Set<string>(get().downloadedTrackIds);
          latestSaved.add(track.id);
          set({ downloadedTrackIds: Array.from(latestSaved) });
          get().refreshStorageStats().catch(() => {});
          addToast(`تم حفظ "${track.title}" — متاح الآن بدون إنترنت`, undefined, 'success');
        } else {
          addToast(`تعذر تنزيل "${track.title}" حالياً`, undefined, 'warning');
        }
      } catch (err) {
        console.warn('[Offline] Single track download error:', track.title, err);
        addToast(`تعذر حفظ "${track.title}" للأوفلاين`, undefined, 'warning');
      } finally {
        set({ downloadingTrackIds: get().downloadingTrackIds.filter((id) => id !== track.id) });
      }
    },

    downloadAudioFileToDevice: async (trackOrId: string | Track) => {
      const { tracks, catalogTracks, currentTrack, queue, userQueue, addToast } = get();
      const targetId = typeof trackOrId === 'string' ? trackOrId : trackOrId.id;
      const track =
        (typeof trackOrId === 'object' && trackOrId) ||
        tracks.find((t) => t.id === targetId) ||
        catalogTracks.find((t) => t.id === targetId) ||
        (currentTrack?.id === targetId ? currentTrack : undefined) ||
        userQueue.find((t) => t.id === targetId) ||
        queue.find((t) => t.id === targetId);
      if (!track) return;

      addToast(`جاري تجهيز ملف "${track.title}" للتنزيل على الجهاز...`, undefined, 'info');
      try {
        let blob: Blob | null = null;
        const offlineRec = await offlineStorage.getTrack(track.id);
        if (offlineRec?.audioBlob) {
          blob = offlineRec.audioBlob;
        } else {
          blob = await fetchTrackBlob(track, catalogTracks);
        }
        if (!blob) {
          addToast(`تعذر تحميل ملف "${track.title}" على الجهاز`, undefined, 'warning');
          return;
        }
        const safeName = `${track.artist ? track.artist + ' - ' : ''}${track.title}`
          .replace(/[\\/:*?"<>|]/g, '')
          .trim() || 'AuraWave_Track';
        const ext = blob.type.includes('mp4') || blob.type.includes('m4a') ? 'm4a' : 'mp3';
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = `${safeName}.${ext}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
        addToast(`تم بدء حفظ "${track.title}" في ملفات الجهاز`, undefined, 'success');
      } catch (err) {
        console.warn('[Device Export] Error:', err);
        addToast(`تعذر حفظ الملف على الجهاز`, undefined, 'warning');
      }
    },

    downloadTracksForOffline: async (list: Track[], label?: string) => {
      const { downloadedTrackIds, catalogTracks, addToast, downloadAllProgress } = get();
      if (downloadAllProgress) {
        addToast('هناك عملية تنزيل جارية بالفعل', undefined, 'info');
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        addToast('لا يوجد اتصال بالإنترنت — لا يمكن التنزيل الآن', undefined, 'warning');
        return;
      }

      const saved = new Set<string>(downloadedTrackIds);
      const needed = list.filter((t, i, arr) => !saved.has(t.id) && arr.findIndex((x) => x.id === t.id) === i);
      if (needed.length === 0) {
        addToast('كل هذه المسارات محفوظة أوفلاين بالفعل', undefined, 'success');
        return;
      }

      StorageManager.requestPersistence().catch(() => {});
      offlineDownloadCancelled = false;
      addToast(
        needed.length === 1
          ? `جاري تنزيل "${needed[0].title}" للعمل بدون إنترنت...`
          : `بدء حفظ ${needed.length} مسار${label ? ` (${label})` : ''} للعمل بدون إنترنت...`,
        undefined,
        'info'
      );
      set({ downloadAllProgress: { current: 0, total: needed.length } });

      let savedCount = 0;
      let failedCount = 0;
      let stoppedReason: 'cancelled' | 'storage' | 'offline' | null = null;

      try {
        // Concurrency pool with limit = 2
        const queue = [...needed];
        const runWorker = async () => {
          while (queue.length > 0) {
            if (offlineDownloadCancelled) {
              stoppedReason = 'cancelled';
              break;
            }
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
              stoppedReason = 'offline';
              break;
            }
            if (!(await hasEnoughStorageFor(25 * 1024 * 1024))) {
              stoppedReason = 'storage';
              break;
            }

            const track = queue.shift();
            if (!track) break;

            set({ downloadingTrackIds: Array.from(new Set([...get().downloadingTrackIds, track.id])) });

            try {
              const blob = await fetchTrackBlob(track, catalogTracks);
              if (blob) {
                const coverBlob = await fetchTrackCoverBlob(track);
                await offlineStorage.saveTrack({
                  id: track.id,
                  audioBlob: blob,
                  coverBlob,
                  mimeType: blob.type || 'audio/mpeg',
                  sizeBytes: blob.size,
                  savedAt: Date.now(),
                  isManualDownload: true,
                  title: track.title,
                  artist: track.artist,
                  duration: track.duration,
                });
                await saveAudioFileToStorage(track.id, blob);
                if (track.trackNumber) {
                  await saveAudioFileToStorage(`track_catalog_${track.trackNumber}`, blob);
                }
                saved.add(track.id);
                savedCount++;
              } else {
                failedCount++;
              }
            } catch (err) {
              failedCount++;
              console.warn('[Offline] Failed to save track:', track.title, err);
            } finally {
              set({
                downloadingTrackIds: get().downloadingTrackIds.filter((id) => id !== track.id),
                downloadAllProgress: { current: savedCount + failedCount, total: needed.length },
                downloadedTrackIds: Array.from(saved),
              });
            }
          }
        };

        await Promise.all([runWorker(), runWorker()]);
      } catch (err) {
        console.warn('Error during offline caching:', err);
        addToast('حدث خطأ أثناء الحفظ للأوفلاين', undefined, 'warning');
      } finally {
        set({ downloadAllProgress: null, downloadedTrackIds: Array.from(saved) });
        get().refreshStorageStats().catch(() => {});
      }

      if (stoppedReason === 'storage') {
        addToast(`توقف التنزيل: مساحة التخزين شبه ممتلئة (تم حفظ ${savedCount})`, undefined, 'warning');
      } else if (stoppedReason === 'offline') {
        addToast(`انقطع الاتصال أثناء التنزيل (تم حفظ ${savedCount})`, undefined, 'warning');
      } else if (stoppedReason === 'cancelled') {
        addToast(`تم إلغاء التنزيل (تم حفظ ${savedCount})`, undefined, 'info');
      } else if (savedCount > 0) {
        addToast(
          failedCount > 0
            ? `تم حفظ ${savedCount} مسار أوفلاين — تعذر حفظ ${failedCount}`
            : needed.length === 1
              ? `تم حفظ "${needed[0].title}" أوفلاين بنجاح`
              : `تم حفظ ${savedCount} مسار أوفلاين بنجاح`,
          undefined,
          failedCount > 0 ? 'warning' : 'success'
        );
      } else {
        addToast('تعذر حفظ المسارات أوفلاين', undefined, 'warning');
      }
    },

    cancelOfflineDownload: () => {
      offlineDownloadCancelled = true;
    },

    downloadFavoritesOffline: async () => {
      const { tracks, catalogTracks, favorites, addToast } = get();
      const pool = tracks.length > 0 ? tracks : catalogTracks;
      const favSet = new Set(favorites);
      const list = pool.filter((t) => favSet.has(t.id));
      if (list.length === 0) {
        addToast('لا توجد أغاني في المفضلة للتنزيل', undefined, 'info');
        return;
      }
      await get().downloadTracksForOffline(list, 'المفضلة');
    },

    downloadPlaylistOffline: async (playlistId: string) => {
      const { tracks, catalogTracks, playlists, addToast } = get();
      const pl = playlists.find((p) => p.id === playlistId);
      if (!pl) return;
      const pool = tracks.length > 0 ? tracks : catalogTracks;
      const idSet = new Set(pl.trackIds);
      const list = pool.filter((t) => idSet.has(t.id));
      if (list.length === 0) {
        addToast('قائمة التشغيل فارغة', undefined, 'info');
        return;
      }
      await get().downloadTracksForOffline(list, pl.name);
    },

    cacheAllAvailableTracksOffline: async () => {
      const { tracks, catalogTracks } = get();
      const pool = tracks.length > 0 ? tracks : catalogTracks;
      if (pool.length === 0) return;
      await get().downloadTracksForOffline(pool, 'المكتبة كاملة');
    },

    setAutoCacheEnabled: (enabled: boolean) => {
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('aurawave_autocache', enabled ? 'true' : 'false');
        } catch {}
      }
      set({ isAutoCacheEnabled: enabled });
    },

    clearAllOfflineStorage: async () => {
      await offlineStorage.clearAllDownloads();
      await clearAllLocalStorage();
      set({ downloadedTrackIds: [] });
      get().refreshStorageStats().catch(() => {});
      get().addToast('تم مسح جميع الملفات المحمّلة للاستماع دون إنترنت بنجاح', undefined, 'success');
    },
    setCarModeOpen: (open: boolean) => set({ isCarModeOpen: open }),
    toggleCarMode: () => set((state) => ({ isCarModeOpen: !state.isCarModeOpen })),

    handleNetworkStreamError: async (failedTrack: Track | null, lastPos?: number) => {
      const state = get();
      const current = failedTrack || state.currentTrack;
      if (!current) return;

      // If it's a downloaded or local blob/file, fall back to handleTrackPlaybackError directly
      const isDirectLocal = !!current.file || !!current.blob || state.downloadedTrackIds.includes(current.id);
      if (isDirectLocal) {
        await state.handleTrackPlaybackError(current, new Error('Local audio file read error'));
        return;
      }

      const activeAudio = djAudioEngine.getActiveAudio();
      const lastKnownTime = (typeof lastPos === 'number' && lastPos > 0)
        ? lastPos
        : (activeAudio?.currentTime || state.currentTime || 0);

      // Clean up previous retry timeout & handler
      if (networkRetryTimeout) {
        clearTimeout(networkRetryTimeout);
        networkRetryTimeout = null;
      }
      if (activeOnlineResumeHandler && typeof window !== 'undefined') {
        window.removeEventListener('online', activeOnlineResumeHandler);
        activeOnlineResumeHandler = null;
      }

      const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

      if (!isOnline) {
        state.addToast('انقطع الاتصال — سيستأنف التشغيل تلقائياً عند عودة الشبكة', undefined, 'info');
        set({ playbackState: 'buffering' });

        activeOnlineResumeHandler = async () => {
          activeOnlineResumeHandler = null;
          networkRetryAttempts = 0;
          get().addToast('تمت استعادة الاتصال — جاري استئناف التشغيل...', undefined, 'success');
          try {
            await get().playTrack(current);
            if (lastKnownTime > 0) {
              get().seek(lastKnownTime);
            }
          } catch (err) {
            console.warn('[AutoResume] Resume after online failed:', err);
          }
        };

        if (typeof window !== 'undefined') {
          window.addEventListener('online', activeOnlineResumeHandler, { once: true });
        }
        return;
      }

      // If online, retry up to 3 times with exponential backoff (1.5s, 3s, 6s)
      if (networkRetryAttempts < 3) {
        networkRetryAttempts++;
        const delays = [1500, 3000, 6000];
        const delay = delays[networkRetryAttempts - 1] || 3000;

        state.addToast(`ضعف في الاتصال، جاري إعادة المحاولة (${networkRetryAttempts}/3)...`, undefined, 'info');
        set({ playbackState: 'buffering' });

        networkRetryTimeout = setTimeout(async () => {
          networkRetryTimeout = null;
          try {
            await get().playTrack(current);
            if (lastKnownTime > 0) {
              get().seek(lastKnownTime);
            }
          } catch (err) {
            console.warn(`[AutoRetry] Attempt ${networkRetryAttempts} failed:`, err);
          }
        }, delay);
      } else {
        // Exceeded 3 retries: delegate to standard error handler
        networkRetryAttempts = 0;
        await state.handleTrackPlaybackError(current, new Error('Network retries exhausted'));
      }
    },

    handleTrackPlaybackError: async (
      failedTrack: Track | null,
      error?: any,
      expectedRequestId?: number,
      allowAutoAdvance: boolean = true
    ) => {
      const state = get();
      if (expectedRequestId !== undefined && expectedRequestId !== activePlayRequestId) {
        return;
      }
      const current = failedTrack || state.currentTrack;
      if (current && state.currentTrack && state.currentTrack.id !== current.id) {
        return;
      }
      if (current && djAudioEngine.isPlaying() && djAudioEngine.getActiveTrack()?.id === current.id) {
        return;
      }
      console.warn('[handleTrackPlaybackError] Handling playback error for track:', current?.title, error);

      // Never silently hijack an explicitly picked track by auto-skipping to another song
      if (!allowAutoAdvance) {
        set({ isPlaying: false, playbackState: 'error' });
        state.addToast(
          `تعذر تشغيل "${current?.title || 'المسار'}" — تحقق من الشبكة واضغط تشغيل لإعادة المحاولة`,
          undefined,
          'warning'
        );
        return;
      }

      if (current && current.id) {
        const unavail = new Set(state.unavailableTrackIds);
        unavail.add(current.id);
        set({ unavailableTrackIds: Array.from(unavail) });
      }

      const errors = state.consecutivePlaybackErrors + 1;
      set({ consecutivePlaybackErrors: errors });

      // Circuit Breaker: 3 consecutive errors halts auto-skip to prevent infinite loops
      if (errors >= 3) {
        set({ isPlaying: false, playbackState: 'error', consecutivePlaybackErrors: 0 });
        state.addToast(
          'تم إيقاف التشغيل مؤقتاً: تعذر تشغيل 3 مسارات متتالية. يرجى التحقق من الملفات أو الشبكة.',
          undefined,
          'warning'
        );
        return;
      }

      state.addToast(
        'تعذر تشغيل المسار، جاري التخطي للتالي تلقائياً...',
        undefined,
        'info'
      );

      // Fault-tolerant 500ms auto-skip debounce with stale-request recheck
      await new Promise((r) => setTimeout(r, 500));

      const latest = get();
      if (expectedRequestId !== undefined && expectedRequestId !== activePlayRequestId) return;
      if (current && latest.currentTrack?.id !== current.id) return;
      if (djAudioEngine.isPlaying() && djAudioEngine.getActiveTrack()?.id === current?.id) return;

      // If offline, try offline fallback queue switch
      if (!latest.isOnline) {
        await latest.handleOfflineTransition();
      } else {
        await latest.nextTrack({ forceImmediate: true });
      }
    },

    handleOfflineTransition: async () => {
      const state = get();
      state.addToast(
        'وضع الأوفلاين نشط — تم تحويل التشغيل إلى المكتبة المحفوظة',
        undefined,
        'info'
      );

      // Filter offline-playable tracks
      const localCandidates = state.tracks.filter((t) => {
        return (
          t.file ||
          t.blob ||
          state.downloadedTrackIds.includes(t.id) ||
          (t.audioUrl && (t.audioUrl.startsWith('blob:') || t.audioUrl.startsWith('/songs/')))
        );
      });

      if (localCandidates.length > 0) {
        set({ queue: localCandidates });
        const cur = state.currentTrack;
        const isCurOffline = cur && localCandidates.some((t) => t.id === cur.id);
        if (!isCurOffline) {
          await state.playTrack(localCandidates[0], localCandidates);
        }
      }
    },

    requestDirectoryAccess: async () => {
      try {
        const db = await getDB();
        const dirHandle = await db.get('settings', 'savedDirectoryHandle');
        if (!dirHandle) return false;
        const granted = await requestDirectoryPermission(dirHandle);
        if (granted) {
          set({ needsDirectoryPermission: false });
          get().addToast('تمت استعادة إذن قراءة المجلد بنجاح!', undefined, 'success');
          get().rescanLibrary().catch(() => {});
          return true;
        } else {
          get().addToast('لم يتم منح إذن الوصول للمجلد', undefined, 'warning');
          return false;
        }
      } catch (err) {
        console.warn('requestDirectoryAccess error:', err);
        return false;
      }
    },

    triggerManualSync: async () => {
      await userSyncService.triggerFullSync();
    },
  };
});

function getMediaSessionCallbacks(get: () => PlayerState) {
  return {
    onPlay: async () => {
      const state = get();
      djAudioEngine.primeDecks();
      if (!state.currentTrack) {
        const effectivePool = state.tracks.length > 0 ? state.tracks : state.catalogTracks;
        if (effectivePool.length > 0) {
          await state.playTrack(effectivePool[0], effectivePool);
        }
        return;
      }
      const activeAudio = djAudioEngine.getActiveAudio();
      const needsReload =
        state.playbackState === 'error' ||
        !activeAudio?.src ||
        activeAudio.error !== null ||
        (activeAudio.readyState === 0 && activeAudio.currentTime === 0);

      if (needsReload) {
        await state.playTrack(state.currentTrack);
        return;
      }

      const ok = await djAudioEngine.play();
      if (!ok) {
        await state.playTrack(state.currentTrack);
      } else {
        usePlayerStore.setState({ isPlaying: true, playbackState: 'playing' });
        updateMediaSession(state.currentTrack, true, getMediaSessionCallbacks(get));
        updateMediaSessionPosition(
          djAudioEngine.getDuration() || state.duration,
          djAudioEngine.getCurrentTime(),
          state.playbackRate || 1,
          true
        );
      }
    },
    onPause: () => {
      const state = get();
      cancelNetworkAutoResume();
      djAudioEngine.pause();
      usePlayerStore.setState({ isPlaying: false, playbackState: 'paused' });
      if (state.currentTrack) {
        updateMediaSession(state.currentTrack, false, getMediaSessionCallbacks(get));
        updateMediaSessionPosition(
          djAudioEngine.getDuration() || state.duration,
          djAudioEngine.getCurrentTime(),
          0,
          true
        );
      }
    },
    onNext: () => {
      get().nextTrack({ forceImmediate: true });
    },
    onPrevious: () => {
      get().previousTrack();
    },
    onSeek: (t: number) => {
      get().seek(t);
    },
    onBackPressed: () => {
      const s = get();
      if (s.isCarModeOpen) { s.setCarModeOpen(false); return true; }
      if (s.isMobilePlayerOpen) { s.setMobilePlayerOpen(false); return true; }
      if (s.isSettingsOpen) { s.setSettingsOpen(false); return true; }
      if (s.isEqualizerOpen) { s.setEqualizerOpen(false); return true; }
      if (s.isQueueOpen) { s.setQueueOpen(false); return true; }
      if (s.isLyricsOpen) { s.setLyricsOpen(false); return true; }
      if (s.isSleepTimerOpen) { s.setSleepTimerOpen(false); return true; }
      if (s.isSpotlightOpen) { s.setSpotlightOpen(false); return true; }
      if (s.isTrackEditOpen) { s.setTrackEditOpen(false); return true; }
      if (s.canGoBack()) { s.goBack(); return true; }
      return false;
    },
  };
}

if (typeof window !== 'undefined') {
  (window as any).usePlayerStore = usePlayerStore;
}

// Seamless background-to-foreground UI synchronization
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      try {
        const snap = djAudioEngine.syncPlaybackState();
        const current = usePlayerStore.getState().currentTrack;
        if (snap.duration > 0 || snap.isPlaying) {
          usePlayerStore.setState({
            currentTime: snap.currentTime,
            duration: snap.duration > 0 ? snap.duration : usePlayerStore.getState().duration,
            isPlaying: snap.isPlaying,
          });
          if (current) {
            updateMediaSessionPosition(
              snap.duration > 0 ? snap.duration : usePlayerStore.getState().duration,
              snap.currentTime
            );
          }
        }
      } catch (err) {
        console.warn('Playback state synchronization error:', err);
      }
    }
  });
}

if (typeof window !== 'undefined') {
  (window as any).usePlayerStore = usePlayerStore;
}
