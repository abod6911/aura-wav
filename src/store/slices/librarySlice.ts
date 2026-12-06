import type { Track, Playlist, RepeatMode, PlaybackState } from '../../types';
import { djAudioEngine } from '../../lib/audioEngine';
import { updateMediaSession } from '../../audio/mediaSession';
import { getDB } from '../../lib/metadata';
import {
  resolveCatalogCover,
  resolveCatalogTrackItem,
  getDefaultLibraryTracks,
  fetchCatalogTracks,
  TRACKS_CATALOG,
} from '../../data/tracksCatalog';
import { authService, type AuthUser } from '../../services/authService';
import {
  getStorageStatistics,
  clearAllLocalStorage,
  saveAudioFileToStorage,
  StorageManager,
} from '../../services/storageManager';
import {
  bulkSaveTracksToDexie,
  dexieDB,
  migrateAndCleanOldOfflineDB,
  getPlayStatsMapFromDexie,
  incrementPlayCountInDexie,
} from '../../db/dexieDB';
import { queryDirectoryPermission, requestDirectoryPermission } from '../../services/fileScanner';
import { triggerHaptic } from '../../utils/haptics';
import { fetchCloudTracks, deleteCloudTrack } from '../../services/cloudLibraryService';
import { isCloudConfigured } from '../../lib/supabase';
import { collaborativePlaylistService } from '../../services/collaborativePlaylistService';
import * as offlineStorage from '../../utils/offlineStorage';
import { userSyncService } from '../../services/userSyncService';
import type { LibrarySliceState, PlayerState, StoreSlice } from '../storeTypes';
import {
  storeRuntime,
  fetchTrackBlob,
  fetchTrackCoverBlob,
  getMediaSessionCallbacks,
  hasEnoughStorageFor,
  sanitizeTrackForHistory,
} from '../storeHelpers';

async function persistAndSyncPlaylistChange(
  updatedPl: Playlist,
  currentUser: AuthUser | null,
  get: () => PlayerState,
  set: (partial: Partial<PlayerState>) => void
): Promise<void> {
  const db = await getDB();
  await db.put('playlists', updatedPl);
  set({
    playlists: get().playlists.map((p) => (p.id === updatedPl.id ? updatedPl : p)),
  });
  userSyncService.syncPlaylistUpsert(updatedPl).catch(() => {});
  if (updatedPl.sharedPlaylistId) {
    void collaborativePlaylistService
      .updatePlaylistTracks(updatedPl.sharedPlaylistId, updatedPl.trackIds, currentUser)
      .catch(() => {});
  }
}

export const createLibrarySlice: StoreSlice<LibrarySliceState> = (set, get) => ({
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
  activeMood: null,
  playStatsMap: {},
  isAutoCacheEnabled:
    typeof window !== 'undefined' ? localStorage.getItem('aurawave_autocache') !== 'false' : true,
  downloadedTrackIds: [],
  downloadingTrackIds: [],
  downloadAllProgress: null,
  needsDirectoryPermission: false,
  savedFolderName: null,
  savedFolderTrackCount: 0,
  savedFolderTimestamp: null,
  storageStats: null,
  cloudTracks: [],
  isCloudSyncing: false,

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

  setSavedFolderName: (name) => {
    set({ savedFolderName: name });
    getDB().then((db) => {
      db.put('settings', name, 'savedFolderName').catch(() => {});
    });
  },

  initStore: async () => {
    try {
      const { initMediaSessionHandlers } = await import('../../audio/mediaSession');
      initMediaSessionHandlers(getMediaSessionCallbacks(get, set));
      migrateAndCleanOldOfflineDB().catch(() => {});

      authService
        .init()
        .then((u) => {
          set({ currentUser: u, isAuthLoading: false });
        })
        .catch(() => {
          set({ isAuthLoading: false });
        });

      authService.onAuthStateChange((u) => {
        set({ currentUser: u, isAuthLoading: false });
      });

      userSyncService.init();
      userSyncService.onSyncStatusChange((status, lastSyncedAt) => {
        set({ syncStatus: status, lastSyncedAt });
      });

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

      for (const t of cachedTracks as any[]) {
        if (t.source === 'demo' || t.id.startsWith('demo_')) {
          try {
            await db.delete('tracks', t.id);
            await db.delete('audioBlobs', t.id);
            await db.delete('artworkBlobs', t.id);
          } catch {}
        }
      }

      const realTracks = cachedTracks.filter((t: any) => t.source !== 'demo' && !t.id.startsWith('demo_'));
      const catalogSlots = new Map<number, Track>();
      const nonCatalogTracks: Track[] = [];
      const duplicateIdsToDelete: string[] = [];

      for (const track of realTracks) {
        const catItem = resolveCatalogTrackItem(track.fileName, track.title, track.artist, track.trackNumber);
        if (catItem) {
          const canonicalId = `track_catalog_${catItem.number}`;
          const existingInSlot = catalogSlots.get(catItem.number);

          if (track.id !== canonicalId) {
            duplicateIdsToDelete.push(track.id);
          }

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
              genre: catItem.genre || track.genre,
              category: catItem.category || track.category,
              artworkUrl: catItem.coverUrl,
              coverUrl: catItem.coverUrl,
              audioUrl: catItem.audioUrl,
              fileName: track.fileName || catItem.fileName,
              duration:
                catItem.durationSecs && catItem.durationSecs > 35
                  ? catItem.durationSecs
                  : track.duration > 0
                  ? track.duration
                  : 180,
              isPreview: false,
            });
          } else {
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

      const uniqueRealTracks: Track[] = [...catalogSlots.values(), ...nonCatalogTracks];

      if (duplicateIdsToDelete.length > 0) {
        for (const dupId of duplicateIdsToDelete) {
          try {
            await db.delete('tracks', dupId);
            await db.delete('audioBlobs', dupId);
            await db.delete('artworkBlobs', dupId);
          } catch {}
        }
      }

      const restoredTracks: Track[] = await Promise.all(
        uniqueRealTracks.map(async (track) => {
          let artworkUrl = track.artworkUrl;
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
            } catch {}
          }

          if (!artworkUrl || artworkUrl.startsWith('data:image/svg')) {
            artworkUrl = catalogCover || './logo.svg';
          }

          const updatedTrack = { ...track, artworkUrl };
          if (artworkUrl !== track.artworkUrl) {
            try {
              await db.put('tracks', updatedTrack);
            } catch {}
          }
          return updatedTrack;
        })
      );

      let finalTracks = restoredTracks;
      if (finalTracks.length > 0) {
        finalTracks = await Promise.all(
          finalTracks.map(async (tr) => {
            const num =
              tr.trackNumber ||
              (tr.id.startsWith('track_catalog_') ? parseInt(tr.id.replace('track_catalog_', ''), 10) : undefined);
            if (num && num >= 1 && num <= TRACKS_CATALOG.length) {
              const catItem = TRACKS_CATALOG[num - 1];
              if (catItem) {
                const upgradedDuration =
                  catItem.durationSecs && catItem.durationSecs > 35
                    ? catItem.durationSecs
                    : tr.duration;
                const updated: Track = {
                  ...tr,
                  title: catItem.title,
                  artist: catItem.artists,
                  album: catItem.album,
                  genre: catItem.genre || tr.genre,
                  category: catItem.category || tr.category,
                  artworkUrl: catItem.coverUrl,
                  coverUrl: catItem.coverUrl,
                  audioUrl: catItem.audioUrl,
                  fileName: catItem.fileName,
                  duration: upgradedDuration,
                  isPreview: false,
                };
                if (
                  updated.title !== tr.title ||
                  updated.artworkUrl !== tr.artworkUrl ||
                  updated.audioUrl !== tr.audioUrl ||
                  updated.genre !== tr.genre ||
                  updated.category !== tr.category ||
                  updated.duration !== tr.duration
                ) {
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

      let initialTrack: Track | null = null;
      let initialTime = 0;
      let savedHistory: Track[] = [];
      let savedBackStack: Track[] = [];
      let savedShuffle = false;
      let savedRepeatMode: RepeatMode = 'off';
      let savedEqGains: [number, number, number, number, number] | null = null;
      let savedEqPreset: string | null = null;

      const resolvedCatalog = fetchedCatalog && fetchedCatalog.length > 0 ? fetchedCatalog : getDefaultLibraryTracks();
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
        updateMediaSession(initialTrack, false, getMediaSessionCallbacks(get, set));
      }

      offlineStorage.onOfflineStorageChange(async () => {
        try {
          const ids = await offlineStorage.getAllTrackIds();
          set((state) => ({
            downloadedTrackIds: Array.from(new Set([...state.downloadedTrackIds, ...ids])),
          }));
          get().refreshStorageStats().catch(() => {});
        } catch {}
      });

      StorageManager.requestPersistence().catch(() => {});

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
            t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q) || t.album.toLowerCase().includes(q)
        )
      : tracks;
    set({ searchQuery: query, filteredTracks: filtered });
  },

  importTracks: async (newTracks: Track[], folderName?: string) => {
    const { tracks, downloadedTrackIds } = get();
    const baseList = [...tracks];
    const updatedBlobIds = new Set<string>(downloadedTrackIds);

    newTracks.forEach((newT) => {
      const catItem = resolveCatalogTrackItem(newT.fileName, newT.title, newT.artist, newT.trackNumber);
      const targetNum = catItem ? catItem.number : newT.trackNumber;
      const targetId = catItem ? `track_catalog_${catItem.number}` : newT.id;

      if (newT.blob || newT.file) {
        updatedBlobIds.add(targetId);
      }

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
        baseList[targetIdx] = {
          ...baseList[targetIdx],
          id: targetId,
          trackNumber: targetNum || baseList[targetIdx].trackNumber,
          title: newT.title && newT.title !== newT.fileName ? newT.title : baseList[targetIdx].title,
          artist: newT.artist && newT.artist !== 'Unknown Artist' ? newT.artist : baseList[targetIdx].artist,
          file: newT.file || baseList[targetIdx].file,
          blob: newT.blob || baseList[targetIdx].blob,
          duration: newT.duration > 0 ? newT.duration : baseList[targetIdx].duration,
          lyrics: newT.lyrics || baseList[targetIdx].lyrics,
          syncedLyrics: newT.syncedLyrics || baseList[targetIdx].syncedLyrics,
          artworkUrl:
            newT.artworkUrl && !newT.artworkUrl.startsWith('data:image/svg') && newT.artworkUrl !== './logo.svg'
              ? newT.artworkUrl
              : catItem
              ? catItem.coverUrl
              : newT.artworkUrl || baseList[targetIdx].artworkUrl,
          fileName: newT.fileName || baseList[targetIdx].fileName,
          source: 'local',
        };
      } else {
        baseList.push(newT);
      }
    });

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
      favorites: isFav ? [...state.favorites, trackId] : state.favorites.filter((id) => id !== trackId),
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
      authService
        .loadUserSnapshot(user.id)
        .then((snap) => {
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
        })
        .catch(() => {});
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

  syncCloudLibrary: async () => {
    if (!isCloudConfigured()) return;
    set({ isCloudSyncing: true });
    try {
      const fetched = await fetchCloudTracks();
      if (fetched.length > 0) {
        set((state) => {
          const fetchedMap = new Map(fetched.map((t) => [t.id, t]));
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
      const updatedTracks = exists ? state.tracks.map((t) => (t.id === track.id ? track : t)) : [track, ...state.tracks];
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
        updateMediaSession(newCurrent, get().isPlaying, getMediaSessionCallbacks(get, set));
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
        updateMediaSession(newCurrent, get().isPlaying, getMediaSessionCallbacks(get, set));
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

  syncSharedPlaylistToLocal: async (params) => {
    const { name, trackIds, localPlaylistId, sharedPlaylistId, shareCode } = params;
    const { playlists } = get();
    const existing =
      (localPlaylistId && playlists.find((p) => p.id === localPlaylistId)) ||
      (sharedPlaylistId && playlists.find((p) => p.sharedPlaylistId === sharedPlaylistId)) ||
      (shareCode && playlists.find((p) => p.shareCode === shareCode));

    const db = await getDB();
    if (existing) {
      const updatedPl: Playlist = {
        ...existing,
        name: name || existing.name,
        trackIds,
        sharedPlaylistId: sharedPlaylistId ?? existing.sharedPlaylistId,
        shareCode: shareCode ?? existing.shareCode,
      };
      await db.put('playlists', updatedPl);
      set((state) => ({
        playlists: state.playlists.map((p) => (p.id === existing.id ? updatedPl : p)),
      }));
      return existing.id;
    }

    const created: Playlist = {
      id: sharedPlaylistId ? `pl_shared_${sharedPlaylistId.slice(0, 8)}` : `pl_${Date.now()}`,
      name: name || 'Shared Playlist',
      trackIds,
      createdAt: Date.now(),
      sharedPlaylistId,
      shareCode,
    };
    await db.put('playlists', created);
    set((state) => ({ playlists: [...state.playlists, created] }));
    return created.id;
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
    const { playlists, currentUser } = get();
    const pl = playlists.find((p) => p.id === playlistId);
    if (!pl || pl.trackIds.includes(trackId)) return;

    const updatedPl: Playlist = { ...pl, trackIds: [...pl.trackIds, trackId] };
    await persistAndSyncPlaylistChange(updatedPl, currentUser, get, set);
  },

  removeTrackFromPlaylist: async (playlistId: string, trackId: string) => {
    const { playlists, currentUser } = get();
    const pl = playlists.find((p) => p.id === playlistId);
    if (!pl) return;

    const updatedPl: Playlist = {
      ...pl,
      trackIds: pl.trackIds.filter((id) => id !== trackId),
    };
    await persistAndSyncPlaylistChange(updatedPl, currentUser, get, set);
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
      const safeName =
        `${track.artist ? track.artist + ' - ' : ''}${track.title}`.replace(/[\\/:*?"<>|]/g, '').trim() ||
        'AuraWave_Track';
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
      addToast('تعذر حفظ الملف على الجهاز', undefined, 'warning');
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
    storeRuntime.offlineDownloadCancelled = false;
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
      const queue = [...needed];
      const runWorker = async () => {
        while (queue.length > 0) {
          if (storeRuntime.offlineDownloadCancelled) {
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
    storeRuntime.offlineDownloadCancelled = true;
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
});
