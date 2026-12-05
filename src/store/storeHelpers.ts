import type { Track, RepeatMode } from '../types';
import { djAudioEngine, audioBufferPool } from '../lib/audioEngine';
import { updateMediaSession, updateMediaSessionPosition } from '../audio/mediaSession';
import { getDB } from '../lib/metadata';
import { fetchLyricsOnline } from '../services/lyricsParser';
import { resolveCatalogTrackItem } from '../data/tracksCatalog';
import { getAudioFileFromStorage } from '../services/storageManager';
import { resolvePlayableStream } from '../services/streamingEngine';
import { isDevLocalServer } from '../core/audio/deviceAudioPolicy';
import { wakeLockManager } from '../services/wakeLockManager';
import { handoffService } from '../services/handoffService';
import { streamingPreloader } from '../services/streamingPreloader';
import { getVibeMatchedNextTrack } from '../utils/mixEngine';
import { scheduleBackgroundAnalysis } from '../services/audioAnalysisService';
import { syncPartyService } from '../services/syncPartyService';
import * as offlineStorage from '../utils/offlineStorage';
import { userSyncService } from '../services/userSyncService';
import type { NextTrackResolution, PlayerState } from './storeTypes';

export interface LockedAutoNextState {
  forTrackId: string;
  shuffle: boolean;
  repeatMode: RepeatMode;
  automixEnabled: boolean;
  queueHeadId: string | undefined;
  queueLen: number;
  resolution: NextTrackResolution;
}

/** Shared mutable coordination handles isolated across slices without window globals */
export const storeRuntime = {
  offlineDownloadCancelled: false,
  networkRetryAttempts: 0,
  networkRetryTimeout: null as ReturnType<typeof setTimeout> | null,
  activeOnlineResumeHandler: null as (() => void) | null,
  sleepTimerInterval: null as ReturnType<typeof setInterval> | null,
  activePlayRequestId: 0,
  automixOutgoingTrack: null as Track | null,
  lastPreviousTapAt: 0,
  currentSessionRecordedTrackId: null as string | null,
  lastHandoffBroadcastSec: -1,
  lockedAutoNext: null as LockedAutoNextState | null,
};

export function cancelNetworkAutoResume(): void {
  if (storeRuntime.networkRetryTimeout) {
    clearTimeout(storeRuntime.networkRetryTimeout);
    storeRuntime.networkRetryTimeout = null;
  }
  if (storeRuntime.activeOnlineResumeHandler && typeof window !== 'undefined') {
    window.removeEventListener('online', storeRuntime.activeOnlineResumeHandler);
    storeRuntime.activeOnlineResumeHandler = null;
  }
  storeRuntime.networkRetryAttempts = 0;
}

/** True if the origin has at least `bytes` of free quota (or if it can't be determined). */
export async function hasEnoughStorageFor(bytes: number): Promise<boolean> {
  try {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    if (!quota) return true;
    return quota - usage > Math.max(bytes, quota * 0.1);
  } catch {
    return true;
  }
}

/** Gets the audio bytes for a track from memory, its file, a direct URL, catalog fallback, or a resolved stream. */
export async function fetchTrackBlob(track: Track, catalogFallback?: Track[]): Promise<Blob | null> {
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
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        // Never cache HTML error pages or JSON responses as audio blobs
        if (contentType.includes('text/html') || contentType.includes('application/json') || contentType.includes('text/plain')) {
          continue;
        }
        const expectedLength = parseInt(res.headers.get('content-length') || '0', 10);
        const blob = await res.blob();
        if (!blob || blob.size === 0) continue;
        // Reject truncated downloads where connection dropped mid-stream
        if (isFinite(expectedLength) && expectedLength > 0 && blob.size < expectedLength * 0.98) {
          console.warn(`[fetchTrackBlob] Rejecting truncated download for "${track.title}" (${blob.size}/${expectedLength} bytes)`);
          continue;
        }
        // Reject suspiciously tiny payloads for full-length tracks
        const minExpectedBytes = (track.duration || 0) >= 30 ? 32 * 1024 : 8 * 1024;
        if (blob.size < minExpectedBytes) {
          console.warn(`[fetchTrackBlob] Rejecting undersized audio payload for "${track.title}" (${blob.size} bytes)`);
          continue;
        }
        return blob;
      }
    } catch {}
  }
  return null;
}

/** Gets the cover artwork blob for a track with dual-strategy offline caching */
export async function fetchTrackCoverBlob(track: Track): Promise<Blob | null> {
  const url = track.coverUrl || track.artworkUrl;
  return await offlineStorage.fetchAndCacheArtwork(track.id, url);
}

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
  harmonicMixEnabled?: boolean;
}): Promise<NextTrackResolution | null> => {
  const { userQueue, queue, tracks: rawTracks, catalogTracks, history, currentTrack, shuffle, repeatMode, smartAutoplay, automixEnabled, harmonicMixEnabled } = state;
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
    if ((automixEnabled || smartAutoplay) && effectiveQueue.length > 50) {
      const vibeCandidate = getVibeMatchedNextTrack(currentTrack, effectiveQueue, historyIds, { harmonicMixEnabled });
      if (vibeCandidate) {
        nextIndex = effectiveQueue.findIndex((t) => t.id === vibeCandidate.id);
      }
    }
    if (nextIndex < 0) {
      const candidateIdx = Math.floor(Math.random() * effectiveQueue.length);
      nextIndex =
        candidateIdx === currentIndex && effectiveQueue.length > 1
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

  if (nextIndex < 0 || nextIndex >= effectiveQueue.length) {
    if ((automixEnabled || smartAutoplay) && tracks.length > 0) {
      const vibePool = effectiveQueue.length > 50 ? effectiveQueue : tracks;
      const candidate = getVibeMatchedNextTrack(currentTrack, vibePool, historyIds, { harmonicMixEnabled });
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

/** Strips ephemeral blob: URLs while preserving canonical catalog/cloud URLs. */
export const sanitizeTrackForHistory = (track: Track): Track => {
  if (!track.audioUrl?.startsWith('blob:')) {
    return track;
  }
  const cat = resolveCatalogTrackItem(track.fileName, track.title, track.artist, track.trackNumber);
  return {
    ...track,
    audioUrl: cat?.audioUrl && !cat.audioUrl.startsWith('blob:') ? cat.audioUrl : undefined,
  };
};

export const pushToBackStack = (stack: Track[], track: Track | null): Track[] => {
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

export const pushTrackToHistory = (history: Track[], track: Track | null): Track[] => {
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

export function updateTrackInAllArrays(
  set: (partial: Partial<PlayerState>) => void,
  get: () => PlayerState,
  trackId: string,
  updates: Partial<Track>
): void {
  const state = get();
  const mapTrack = (t: Track) => (t.id === trackId ? { ...t, ...updates } : t);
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
}

export const getStableNextResolution = async (
  get: () => PlayerState,
  forceRefresh = false
): Promise<NextTrackResolution | null> => {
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
  if (s.userQueue.length > 0) {
    storeRuntime.lockedAutoNext = null;
    return resolveNextQueueTrack(s);
  }
  const queueHeadId = s.queue[0]?.id;
  const queueLen = s.queue.length;
  const locked = storeRuntime.lockedAutoNext;
  if (
    !forceRefresh &&
    locked &&
    locked.forTrackId === s.currentTrack.id &&
    locked.shuffle === s.shuffle &&
    locked.repeatMode === s.repeatMode &&
    locked.automixEnabled === s.automixEnabled &&
    locked.queueHeadId === queueHeadId &&
    locked.queueLen === queueLen
  ) {
    return locked.resolution;
  }
  const resolution = await resolveNextQueueTrack(s);
  if (resolution && !resolution.fromUserQueue) {
    storeRuntime.lockedAutoNext = {
      forTrackId: s.currentTrack.id,
      shuffle: s.shuffle,
      repeatMode: s.repeatMode,
      automixEnabled: s.automixEnabled,
      queueHeadId,
      queueLen,
      resolution,
    };
  } else {
    storeRuntime.lockedAutoNext = null;
  }
  return resolution;
};

export function getMediaSessionCallbacks(
  get: () => PlayerState,
  set: (partial: Partial<PlayerState>) => void
) {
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
        set({ isPlaying: true, playbackState: 'playing' });
        updateMediaSession(state.currentTrack, true, getMediaSessionCallbacks(get, set));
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
      set({ isPlaying: false, playbackState: 'paused' });
      if (state.currentTrack) {
        updateMediaSession(state.currentTrack, false, getMediaSessionCallbacks(get, set));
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

export function bindAudioEngineCallbacks(
  set: (partial: Partial<PlayerState>) => void,
  get: () => PlayerState
): void {
  const applyAcousticMetrics = (
    trackId: string,
    metrics: { bpm: number; camelotKey: string; keyLabel: string; lufs: number }
  ) => {
    const s = get();
    const target =
      s.currentTrack?.id === trackId
        ? s.currentTrack
        : s.tracks.find((t) => t.id === trackId);
    if (
      target &&
      target.bpm === metrics.bpm &&
      (target.camelotKey || target.key) === metrics.camelotKey &&
      target.lufs === metrics.lufs
    ) {
      return;
    }
    updateTrackInAllArrays(set, get, trackId, {
      bpm: target?.bpm ?? metrics.bpm,
      key: target?.key ?? metrics.camelotKey,
      camelotKey: target?.camelotKey ?? metrics.camelotKey,
      keyLabel: target?.keyLabel ?? metrics.keyLabel,
      lufs: target?.lufs ?? metrics.lufs,
    });
    djAudioEngine.refreshPreampForTrack?.(trackId, target?.lufs ?? metrics.lufs);
  };

  audioBufferPool.setOnDecodedCallback?.((track, buffer) => {
    scheduleBackgroundAnalysis(track, buffer, (metrics) => {
      applyAcousticMetrics(track.id, metrics);
    });
  });

  syncPartyService.setOnHostTrackChange((payload) => {
    const s = get();
    if (s.currentTrack?.id === payload.trackId) return;
    const pool = s.tracks.length > 0 ? s.tracks : s.catalogTracks;
    const matched =
      pool.find((t) => t.id === payload.trackId) ||
      s.catalogTracks.find((t) => t.id === payload.trackId) ||
      pool.find(
        (t) =>
          t.title.toLowerCase().trim() === payload.trackTitle.toLowerCase().trim() &&
          t.artist.toLowerCase().trim() === payload.artist.toLowerCase().trim()
      );
    if (matched) {
      void get().playTrack(matched);
    }
  });

  djAudioEngine.setCallbacks({
    onAcousticMetricsResolved: applyAcousticMetrics,
    onTimeUpdate: (cur, dur) => {
      updateMediaSessionPosition(dur, cur, get().isPlaying ? (get().playbackRate || 1) : 0);

      const activeTrk = get().currentTrack;
      if (activeTrk && storeRuntime.currentSessionRecordedTrackId !== activeTrk.id) {
        const threshold = Math.min(30, dur > 0 ? dur * 0.4 : 30);
        if (cur >= threshold && threshold > 0) {
          storeRuntime.currentSessionRecordedTrackId = activeTrk.id;
          get().recordTrackPlay(activeTrk.id);
        }
      }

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

      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      set({ currentTime: cur, duration: dur });
      const flooredCur = Math.floor(cur);
      if (flooredCur !== storeRuntime.lastHandoffBroadcastSec && flooredCur % 5 === 0) {
        storeRuntime.lastHandoffBroadcastSec = flooredCur;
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
        storeRuntime.networkRetryAttempts = 0;
        if (storeRuntime.networkRetryTimeout) {
          clearTimeout(storeRuntime.networkRetryTimeout);
          storeRuntime.networkRetryTimeout = null;
        }
      }
      set({ isPlaying, playbackState: isPlaying ? 'playing' : 'paused' });
      handoffService.broadcastPlaybackState(get().currentTrack, get().currentTime, get().duration, isPlaying);
      if (syncPartyService.getState().isHost) {
        syncPartyService.broadcastHostEvent(isPlaying ? 'play' : 'pause');
      }
      if (isPlaying) {
        wakeLockManager.request().catch(() => {});
      } else {
        wakeLockManager.release().catch(() => {});
      }
      const current = get().currentTrack;
      if (current) {
        updateMediaSession(current, isPlaying, getMediaSessionCallbacks(get, set));
        updateMediaSessionPosition(
          djAudioEngine.getDuration() || current.duration || 0,
          djAudioEngine.getCurrentTime() || 0,
          isPlaying ? (get().playbackRate || 1) : 0,
          true
        );
      }
    },
    onTrackError: (failedTrack, error) => {
      const isNetworkError =
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        (error &&
          (error.message?.includes('network') ||
            error.message?.includes('stalled') ||
            error.message?.includes('timeout') ||
            error.name === 'NetworkError'));
      const reqId = storeRuntime.activePlayRequestId;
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
      if (!currentTrack) return;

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
      const resolution = await getStableNextResolution(get);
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
      const outgoing = storeRuntime.automixOutgoingTrack || get().currentTrack;
      storeRuntime.automixOutgoingTrack = null;
      const { userQueue } = get();
      const nextUpCleared =
        userQueue.length > 0 ? userQueue[0].id : (get().nextUpTrackId === incomingTrack.id ? null : get().nextUpTrackId);
      const liveDuration = djAudioEngine.getDuration();
      set({
        currentTrack: incomingTrack,
        nextUpTrackId: nextUpCleared,
        currentTime: 0,
        duration: isFinite(liveDuration) && liveDuration > 0 ? liveDuration : (incomingTrack.duration || 0),
        playbackState: 'playing',
        isPlaying: true,
        history: outgoing && outgoing.id !== incomingTrack.id ? pushTrackToHistory(get().history, outgoing) : get().history,
        playbackBackStack:
          outgoing && outgoing.id !== incomingTrack.id ? pushToBackStack(get().playbackBackStack, outgoing) : get().playbackBackStack,
      });
      updateMediaSession(incomingTrack, true, getMediaSessionCallbacks(get, set));
    },
    onTransitionComplete: (newTrack) => {
      const outgoing = storeRuntime.automixOutgoingTrack;
      storeRuntime.automixOutgoingTrack = null;
      const liveDuration = djAudioEngine.getDuration();
      const currentDur = get().duration;
      set({
        currentTrack: newTrack,
        playbackState: 'playing',
        isPlaying: true,
        duration:
          (isFinite(liveDuration) && liveDuration > 0 ? liveDuration : 0) ||
          (currentDur > 0 ? currentDur : (newTrack.duration || 0)),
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
            updateTrackInAllArrays(set, get, newTrack.id, {
              syncedLyrics: res.syncedLyrics,
              lyrics: res.plainLyrics || newTrack.lyrics,
            });
          }
        });
      }
    },
  });
}
