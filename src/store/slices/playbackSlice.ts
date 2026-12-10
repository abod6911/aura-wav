import type { Track, PlaybackState } from '../../types';
import { djAudioEngine } from '../../lib/audioEngine';
import { updateMediaSession, updateMediaSessionPosition } from '../../audio/mediaSession';
import { getDB } from '../../lib/metadata';
import { fetchLyricsOnline } from '../../services/lyricsParser';
import { fetchOnlineArtwork } from '../../lib/metadata';
import { resolveCatalogTrackItem } from '../../data/tracksCatalog';
import { getAudioFileFromStorage, deleteAudioFileFromStorage } from '../../services/storageManager';
import { resolvePlayableStreamInfo, clearResolvedStreamCache } from '../../services/streamingEngine';
import { isDevLocalServer } from '../../core/audio/deviceAudioPolicy';
import { triggerHaptic } from '../../utils/haptics';
import * as offlineStorage from '../../utils/offlineStorage';
import { syncPartyService } from '../../services/syncPartyService';
import {
  buildSourceCircuitKey,
  computeRetryBackoffMs,
  streamCircuitBreaker,
} from '../../services/streamResilience';
import type { PlaybackSliceState, StoreSlice } from '../storeTypes';
import {
  storeRuntime,
  cancelNetworkAutoResume,
  fetchTrackBlob,
  fetchTrackCoverBlob,
  getMediaSessionCallbacks,
  getStableNextResolution,
  pushToBackStack,
  pushTrackToHistory,
  resolveNextQueueTrack,
  sanitizeTrackForHistory,
  updateTrackInAllArrays,
} from '../storeHelpers';

export const createPlaybackSlice: StoreSlice<PlaybackSliceState> = (set, get) => ({
  currentTrack: null,
  isPlaying: false,
  playbackState: 'idle',
  currentTime: 0,
  duration: 0,
  volume: 0.9,
  playbackRate: 1.0,
  trackTransitionDirection: 'fade',
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  unavailableTrackIds: [],
  consecutivePlaybackErrors: 0,

  setTrackTransitionDirection: (direction: 'next' | 'prev' | 'fade') =>
    set({ trackTransitionDirection: direction }),

  setPlaybackState: (state: PlaybackState) => set({ playbackState: state }),

  setIsOnline: (online: boolean) => set({ isOnline: online }),

  playTrack: async (
    track: Track,
    newQueue?: Track[],
    navMeta?: { mode?: 'user' | 'next' | 'prev' | 'resume' }
  ) => {
    cancelNetworkAutoResume();
    const mode = navMeta?.mode || 'user';
    const isExplicitPick = mode === 'user' || mode === 'prev';
    const currentRequestId = ++storeRuntime.activePlayRequestId;
    djAudioEngine.beginTrackSwitch();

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
    if (mode === 'user') {
      streamCircuitBreaker.resetTrack(track.id);
    }
    const state = get();

    let playableTrack: Track = { ...track };
    if (playableTrack.audioUrl?.startsWith('blob:') && !playableTrack.file && !playableTrack.blob) {
      playableTrack.audioUrl = undefined;
    }

    if (!state.isOnline) {
      const isDownloaded =
        state.downloadedTrackIds.includes(playableTrack.id) || !!playableTrack.file || !!playableTrack.blob;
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

    // 1. Offline / Blob Storage (attach raw Blob only; DJAudioEngineFacade creates the single deck-owned ObjectURL)
    if (!playableTrack.file && !playableTrack.blob) {
      try {
        const offlineRec = await offlineStorage.getTrack(playableTrack.id);
        if (offlineRec && offlineRec.audioBlob) {
          const minValidBytes = (playableTrack.duration || 0) >= 30 ? 32 * 1024 : 8 * 1024;
          if (offlineRec.audioBlob.size < minValidBytes && state.isOnline) {
            // Self-heal truncated/corrupt cached blob automatically
            await offlineStorage.deleteTrack(playableTrack.id).catch(() => {});
          } else {
            playableTrack = {
              ...playableTrack,
              blob: offlineRec.audioBlob,
              isPreview: false,
              streamSource: 'local-blob',
            };
          }
        } else {
          let blob = await getAudioFileFromStorage(playableTrack.id);
          if (!blob && playableTrack.trackNumber) {
            blob = await getAudioFileFromStorage(`track_catalog_${playableTrack.trackNumber}`);
          }
          if (blob) {
            playableTrack = {
              ...playableTrack,
              blob,
              isPreview: false,
              streamSource: 'local-blob',
            };
          }
        }
      } catch (err) {
        console.warn('Error retrieving audio blob from storage:', err);
      }
    }

    if (currentRequestId !== storeRuntime.activePlayRequestId) return;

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
          } else if (perm === 'prompt') {
            set({ needsDirectoryPermission: true });
          }
        }
      } catch (err) {
        console.warn('Error reading from saved directory handle:', err);
      }
    }

    if (currentRequestId !== storeRuntime.activePlayRequestId) return;

    // 3. Catalog & localhost resolution (always recover canonical HTTPS URL if audioUrl was cleared/local)
    if (!playableTrack.file && !playableTrack.blob) {
      if (!isLocalHost && playableTrack.audioUrl && playableTrack.audioUrl.startsWith('/songs/')) {
        playableTrack = { ...playableTrack, audioUrl: undefined };
      }
      if (!playableTrack.audioUrl) {
        const catItem = resolveCatalogTrackItem(
          playableTrack.fileName,
          playableTrack.title,
          playableTrack.artist,
          playableTrack.trackNumber
        );
        if (catItem && catItem.audioUrl && (catItem.audioUrl.startsWith('http') || isLocalHost)) {
          playableTrack = { ...playableTrack, audioUrl: catItem.audioUrl, fileName: catItem.fileName };
        }
      }
    }

    // 4. Resolve full-length playable stream (also auto-upgrades any 30s preview or short <=35s track!)
    let isPreviewNoticeNeeded = false;
    const needsFullStreamResolution =
      !playableTrack.audioUrl ||
      playableTrack.audioUrl.startsWith('/api/stream') ||
      playableTrack.audioUrl.includes('/api/stream?') ||
      playableTrack.audioUrl.includes('mzstatic.com') ||
      playableTrack.audioUrl.includes('/AudioPreview') ||
      Boolean(playableTrack.isPreview) ||
      (typeof playableTrack.duration === 'number' && playableTrack.duration > 0 && playableTrack.duration <= 35);

    if (!playableTrack.file && !playableTrack.blob && needsFullStreamResolution) {
      try {
        const streamInfo = await resolvePlayableStreamInfo(playableTrack);
        if (streamInfo && streamInfo.url) {
          playableTrack = {
            ...playableTrack,
            audioUrl: streamInfo.url,
            duration: streamInfo.duration && streamInfo.duration > 35 ? streamInfo.duration : playableTrack.duration,
            isPreview: streamInfo.isPreview,
            isHls: Boolean(streamInfo.isHls),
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

    if (currentRequestId !== storeRuntime.activePlayRequestId) return;

    // Detect if track is an iTunes preview (by flag or URL signature)
    if (
      playableTrack.isPreview ||
      isPreviewNoticeNeeded ||
      (playableTrack.audioUrl &&
        (playableTrack.audioUrl.includes('mzstatic.com') || playableTrack.audioUrl.includes('/AudioPreview')))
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
      await get().handleTrackPlaybackError(
        playableTrack,
        new Error(`تعذر تشغيل "${track.title}" - يرجى استيراد ملف الأغنية أو التأكد من توفر الملف`),
        currentRequestId,
        !isExplicitPick
      );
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

    updateMediaSession(playableTrack, true, getMediaSessionCallbacks(get, set));

    // IMMEDIATE UI STATE UPDATE: gives 0ms instant feedback on mobile tap & updates Recently Played history
    set({
      currentTrack: playableTrack,
      queue: updatedQueue,
      history: pushTrackToHistory(get().history, playableTrack),
      currentTime: 0,
      duration: playableTrack.duration || 0,
      playbackState: 'buffering',
    });

    if (currentRequestId !== storeRuntime.activePlayRequestId) {
      return;
    }

    djAudioEngine.purgeUnusedObjectUrls();

    const isRemoteStream = !playableTrack.file && !playableTrack.blob;
    const timeoutMs = isRemoteStream ? 22000 : 10000;
    let watchdogHandled = false;
    const watchdogTimer = setTimeout(() => {
      const curState = get();
      if (
        !watchdogHandled &&
        currentRequestId === storeRuntime.activePlayRequestId &&
        curState.playbackState === 'buffering' &&
        curState.currentTrack?.id === playableTrack.id &&
        !djAudioEngine.isPlaying()
      ) {
        watchdogHandled = true;
        console.warn(`[Audio Engine] Watchdog timeout (${timeoutMs}ms) exceeded for: ${playableTrack.title}`);
        get().handleTrackPlaybackError(
          playableTrack,
          new Error('Playback timeout'),
          currentRequestId,
          !isExplicitPick
        );
      }
    }, timeoutMs);

    const cancelWatchdog = () => {
      watchdogHandled = true;
      clearTimeout(watchdogTimer);
    };

    djAudioEngine
      .playTrack(playableTrack)
      .then(async (success) => {
        cancelWatchdog();
        if (currentRequestId !== storeRuntime.activePlayRequestId) {
          return;
        }
        if (!success) {
          const failedUrls: string[] = [];
          if (playableTrack.audioUrl) failedUrls.push(playableTrack.audioUrl);

          // Self-heal broken/unplayable cached offline blobs (e.g. corrupt IndexedDB/OPFS blob on iOS Safari)
          const wasCachedBlob = Boolean(playableTrack.blob || playableTrack.streamSource === 'local-blob');
          if (wasCachedBlob && get().isOnline) {
            console.warn(`[Audio Engine] Cached offline blob failed for "${playableTrack.title}" — evicting and recovering via live stream.`);
            await offlineStorage.deleteTrack(playableTrack.id).catch(() => {});
            await deleteAudioFileFromStorage(playableTrack.id).catch(() => {});
            set((s) => ({
              downloadedTrackIds: s.downloadedTrackIds.filter((id) => id !== playableTrack.id),
            }));
          }

          clearResolvedStreamCache(playableTrack);
          const cleanRetryTrack: Track = {
            ...playableTrack,
            blob: undefined,
            file: undefined,
            audioUrl: wasCachedBlob && track.audioUrl?.startsWith('http') ? track.audioUrl : undefined,
          };

          // Try up to 2 distinct fallback stream sources (skipping already-failed URLs & broken offline cache)
          for (let attempt = 0; attempt < 2; attempt++) {
            const fallbackInfo = await resolvePlayableStreamInfo(cleanRetryTrack, {
              excludeUrls: failedUrls,
              skipOfflineCache: true,
            });
            if (currentRequestId !== storeRuntime.activePlayRequestId) return;
            if (!fallbackInfo?.url) break;

            failedUrls.push(fallbackInfo.url);
            const retryTrack: Track = {
              ...cleanRetryTrack,
              audioUrl: fallbackInfo.url,
              duration:
                fallbackInfo.duration && fallbackInfo.duration > 35
                  ? fallbackInfo.duration
                  : cleanRetryTrack.duration,
              isPreview: fallbackInfo.isPreview,
              isHls: Boolean(fallbackInfo.isHls),
              streamSource: fallbackInfo.source,
            };
            const retrySuccess = await djAudioEngine.playTrack(retryTrack);
            if (currentRequestId !== storeRuntime.activePlayRequestId) return;
            if (retrySuccess) {
              set({
                isPlaying: true,
                playbackState: 'playing',
                currentTrack: retryTrack,
                consecutivePlaybackErrors: 0,
              });
              if (retryTrack.isPreview) {
                get().addToast(
                  '⚠️ جاري تشغيل عينة رسمية (30 ثانية) لعدم توفر البث الكامل حالياً',
                  undefined,
                  'warning'
                );
              }
              return;
            }
          }

          set({ isPlaying: false, playbackState: 'error' });
          await get().handleTrackPlaybackError(
            playableTrack,
            new Error('Stream resolution failed'),
            currentRequestId,
            !isExplicitPick
          );
        } else {
          streamCircuitBreaker.recordSuccess(buildSourceCircuitKey(playableTrack.id, 'primary'));
          set({ isPlaying: true, playbackState: 'playing', consecutivePlaybackErrors: 0 });
          if (syncPartyService.getState().isHost) {
            syncPartyService.broadcastHostEvent('track');
          }

          if (
            get().isOnline &&
            get().isAutoCacheEnabled &&
            !playableTrack.isHls &&
            !playableTrack.isPreview &&
            !get().downloadedTrackIds.includes(playableTrack.id)
          ) {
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

          storeRuntime.lockedAutoNext = null;
          getStableNextResolution(get, true)
            .then((resolution) => {
              const res = resolution?.targetTrack;
              if (res && res.id !== playableTrack.id && (res.file || res.blob || res.audioUrl)) {
                djAudioEngine.preloadNextTrack(res);
              }
            })
            .catch(() => {});
        }
      })
      .catch(async (err) => {
        cancelWatchdog();
        if (currentRequestId !== storeRuntime.activePlayRequestId) return;
        console.warn('Play track notice, trying self-healing fallback:', err);
        const wasCachedBlob = Boolean(playableTrack.blob || playableTrack.streamSource === 'local-blob');
        if (wasCachedBlob && get().isOnline) {
          await offlineStorage.deleteTrack(playableTrack.id).catch(() => {});
          await deleteAudioFileFromStorage(playableTrack.id).catch(() => {});
          set((s) => ({
            downloadedTrackIds: s.downloadedTrackIds.filter((id) => id !== playableTrack.id),
          }));
        }
        clearResolvedStreamCache(playableTrack);
        const fallbackInfo = await resolvePlayableStreamInfo(
          { ...playableTrack, blob: undefined, file: undefined, audioUrl: undefined },
          { excludeUrls: playableTrack.audioUrl ? [playableTrack.audioUrl] : [], skipOfflineCache: true }
        );
        if (currentRequestId !== storeRuntime.activePlayRequestId) return;
        if (fallbackInfo?.url) {
          const fallbackTrack: Track = {
            ...playableTrack,
            blob: undefined,
            file: undefined,
            audioUrl: fallbackInfo.url,
            isPreview: fallbackInfo.isPreview,
            isHls: Boolean(fallbackInfo.isHls),
            streamSource: fallbackInfo.source,
          };
          const fallbackSuccess = await djAudioEngine.playTrack(fallbackTrack);
          if (currentRequestId !== storeRuntime.activePlayRequestId) return;
          if (fallbackSuccess) {
            set({ isPlaying: true, playbackState: 'playing', currentTrack: fallbackTrack });
            return;
          }
        }
        set({ isPlaying: false, playbackState: 'error' });
        await get().handleTrackPlaybackError(playableTrack, err, currentRequestId, !isExplicitPick);
      });

    if (playableTrack.artworkUrl?.startsWith('data:image/svg')) {
      fetchOnlineArtwork(playableTrack.title, playableTrack.artist).then(async (artBlob) => {
        if (artBlob) {
          const newUrl = URL.createObjectURL(artBlob);
          const db = await getDB();
          await db.put('artworkBlobs', { id: playableTrack.id, blob: artBlob });
          updateTrackInAllArrays(set, get, playableTrack.id, { artworkUrl: newUrl });
        }
      });
    }

    if (!playableTrack.syncedLyrics || playableTrack.syncedLyrics.length === 0) {
      fetchLyricsOnline(playableTrack.title, playableTrack.artist, playableTrack.duration).then((res) => {
        if (res && (res.syncedLyrics || res.plainLyrics)) {
          updateTrackInAllArrays(set, get, playableTrack.id, {
            syncedLyrics: res.syncedLyrics,
            lyrics: res.plainLyrics || playableTrack.lyrics,
          });
        }
      });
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
      updateMediaSession(currentTrack, false, getMediaSessionCallbacks(get, set));
    } else {
      const isBrokenOrUnprimed =
        playbackState === 'error' ||
        !activeAudio?.src ||
        activeAudio.error !== null ||
        (activeAudio.readyState === 0 && activeAudio.currentTime === 0);

      if (isBrokenOrUnprimed) {
        await get().playTrack(currentTrack);
        return;
      }

      const success = await djAudioEngine.play();
      if (!success) {
        await get().playTrack(currentTrack);
      } else {
        set({ isPlaying: true, playbackState: 'playing' });
        updateMediaSession(currentTrack, true, getMediaSessionCallbacks(get, set));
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
    const isAutoMixTrigger = typeof options === 'object' && !!options.isAutoMixTrigger;
    const forceImmediate = typeof options === 'object' ? options.forceImmediate !== false : true;
    const shouldUseAutoMix = isAutoMixTrigger && !forceImmediate && automixEnabled && isEnginePlaying;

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
        storeRuntime.automixOutgoingTrack = outgoingTrack;
        set({ isAutoMixingLive: true });
        try {
          await djAudioEngine.transitionTo(forwardTrack, automixStyle);
        } finally {
          storeRuntime.automixOutgoingTrack = null;
          djAudioEngine.endTrackSwitch();
        }
      } else {
        storeRuntime.automixOutgoingTrack = null;
        djAudioEngine.cancelActiveTransitions(true);
        await get().playTrack(forwardTrack, undefined, { mode: 'next' });
      }
      return;
    }

    const resolution = shouldUseAutoMix
      ? await getStableNextResolution(get)
      : await resolveNextQueueTrack(state);
    storeRuntime.lockedAutoNext = null;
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
      storeRuntime.automixOutgoingTrack = outgoingTrack;
      set({
        isAutoMixingLive: true,
        trackTransitionDirection: 'next',
      });
      try {
        await djAudioEngine.transitionTo(targetTrack, automixStyle);
      } finally {
        storeRuntime.automixOutgoingTrack = null;
        djAudioEngine.endTrackSwitch();
      }
    } else {
      storeRuntime.automixOutgoingTrack = null;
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
          updateTrackInAllArrays(set, get, targetTrack.id, {
            syncedLyrics: res.syncedLyrics,
            lyrics: res.plainLyrics || targetTrack.lyrics,
          });
        }
      });
    }
  },

  previousTrack: async (options?: { forcePrev?: boolean }) => {
    cancelNetworkAutoResume();
    triggerHaptic('light');
    djAudioEngine.primeDecks();
    const { queue, currentTrack, currentTime, playbackBackStack, playbackForwardStack, history } = get();
    if (!currentTrack) {
      djAudioEngine.endTrackSwitch();
      return;
    }

    const now = Date.now();
    const isQuickDoubleTap = now - storeRuntime.lastPreviousTapAt <= 2000;
    storeRuntime.lastPreviousTapAt = now;

    // A swipe that turned the cover has already said "the previous one" - the
    // in-song restart that a button tap does would contradict what was shown.
    const forcePrev = options?.forcePrev === true;

    if (currentTime > 3 && !isQuickDoubleTap && !forcePrev) {
      djAudioEngine.seek(0);
      set({ currentTime: 0 });
      return;
    }

    let rawPrev: Track | null = null;
    let nextBackStack = playbackBackStack;
    for (let i = playbackBackStack.length - 1; i >= 0; i--) {
      if (playbackBackStack[i]?.id && playbackBackStack[i].id !== currentTrack.id) {
        rawPrev = playbackBackStack[i];
        nextBackStack = playbackBackStack.slice(0, i);
        break;
      }
    }

    if (!rawPrev) {
      const effectivePool = get().tracks.length > 0 ? get().tracks : get().catalogTracks;
      const effectiveQueue = queue.length > 0 ? queue : effectivePool;
      const currentIndex = effectiveQueue.findIndex((t) => t.id === currentTrack.id);
      if (currentIndex > 0) {
        rawPrev = effectiveQueue[currentIndex - 1];
      }
    }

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

      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aura_playback_back_stack', JSON.stringify(nextBackStack.slice(-30)));
        }
      } catch {}

      const cleanPrev = sanitizeTrackForHistory(rawPrev);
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
    if (syncPartyService.getState().isHost) {
      syncPartyService.broadcastHostEvent('seek');
    }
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

  handleNetworkStreamError: async (failedTrack: Track | null, lastPos?: number) => {
    const state = get();
    const current = failedTrack || state.currentTrack;
    if (!current) return;

    // Never interrupt or skip a song that is actively playing with buffered audio ready
    const liveAudio = djAudioEngine.getActiveAudio();
    if (
      djAudioEngine.isPlaying() &&
      djAudioEngine.getActiveTrack()?.id === current.id &&
      liveAudio &&
      liveAudio.readyState >= 3 &&
      !liveAudio.paused &&
      !liveAudio.ended
    ) {
      return;
    }

    const activeAudio = djAudioEngine.getActiveAudio();
    const lastKnownTime =
      typeof lastPos === 'number' && lastPos > 0
        ? lastPos
        : activeAudio?.currentTime || state.currentTime || 0;

    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

    // If a cached/auto-cached Dexie blob cut off prematurely (not a user-imported local File),
    // evict the corrupted cache entry and seamlessly recover from the live HTTPS stream at lastKnownTime!
    const isCachedBlob = !current.file && (Boolean(current.blob) || state.downloadedTrackIds.includes(current.id) || Boolean(activeAudio?.src?.startsWith('blob:')));
    if (isCachedBlob && isOnline) {
      try {
        await offlineStorage.deleteTrack(current.id);
        set((s) => ({
          downloadedTrackIds: s.downloadedTrackIds.filter((id) => id !== current.id),
        }));
      } catch {}
      clearResolvedStreamCache(current);
      const healedTrack: Track = {
        ...current,
        blob: undefined,
        audioUrl: current.audioUrl?.startsWith('blob:') ? undefined : current.audioUrl,
      };
      try {
        await get().playTrack(healedTrack, undefined, { mode: 'resume' });
        if (lastKnownTime > 0) {
          get().seek(lastKnownTime);
        }
        return;
      } catch (err) {
        console.warn('[SelfHeal] Live stream recovery after corrupt blob failed:', err);
      }
    }

    const isDirectLocal = !!current.file;
    if (isDirectLocal) {
      await state.handleTrackPlaybackError(current, new Error('Local audio file read error'), storeRuntime.activePlayRequestId, false);
      return;
    }

    if (storeRuntime.networkRetryTimeout) {
      clearTimeout(storeRuntime.networkRetryTimeout);
      storeRuntime.networkRetryTimeout = null;
    }
    if (storeRuntime.activeOnlineResumeHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', storeRuntime.activeOnlineResumeHandler);
      storeRuntime.activeOnlineResumeHandler = null;
    }

    if (!isOnline) {
      state.addToast('انقطع الاتصال — سيستأنف التشغيل تلقائياً عند عودة الشبكة', undefined, 'info');
      set({ playbackState: 'buffering' });

      storeRuntime.activeOnlineResumeHandler = async () => {
        storeRuntime.activeOnlineResumeHandler = null;
        storeRuntime.networkRetryAttempts = 0;
        get().addToast('تمت استعادة الاتصال — جاري استئناف التشغيل...', undefined, 'success');
        try {
          await get().playTrack(current, undefined, { mode: 'resume' });
          if (lastKnownTime > 0) {
            get().seek(lastKnownTime);
          }
        } catch (err) {
          console.warn('[AutoResume] Resume after online failed:', err);
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('online', storeRuntime.activeOnlineResumeHandler, { once: true });
      }
      return;
    }

    if (storeRuntime.networkRetryAttempts < 3) {
      storeRuntime.networkRetryAttempts++;
      streamCircuitBreaker.recordFailure(buildSourceCircuitKey(current.id, 'primary'));
      const delay = computeRetryBackoffMs(storeRuntime.networkRetryAttempts);
      const isEn = state.language === 'en';

      state.addToast(
        isEn
          ? `Weak connection, retrying stream (${storeRuntime.networkRetryAttempts}/3)...`
          : `ضعف في الاتصال، جاري إعادة المحاولة (${storeRuntime.networkRetryAttempts}/3)...`,
        undefined,
        'info'
      );
      set({ playbackState: 'buffering' });

      storeRuntime.networkRetryTimeout = setTimeout(async () => {
        storeRuntime.networkRetryTimeout = null;
        try {
          await get().playTrack(current, undefined, { mode: 'resume' });
          if (lastKnownTime > 0) {
            get().seek(lastKnownTime);
          }
        } catch (err) {
          console.warn(`[AutoRetry] Attempt ${storeRuntime.networkRetryAttempts} failed:`, err);
        }
      }, delay);
    } else {
      storeRuntime.networkRetryAttempts = 0;
      // Never silently skip to a different song when a stream fails mid-playback; pause cleanly so user stays in control
      await state.handleTrackPlaybackError(current, new Error('Network retries exhausted'), storeRuntime.activePlayRequestId, false);
    }
  },

  handleTrackPlaybackError: async (
    failedTrack: Track | null,
    error?: any,
    expectedRequestId?: number,
    allowAutoAdvance: boolean = true
  ) => {
    const state = get();
    if (expectedRequestId !== undefined && expectedRequestId !== storeRuntime.activePlayRequestId) {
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

    if (current?.id) {
      streamCircuitBreaker.recordFailure(buildSourceCircuitKey(current.id, 'primary'));
    }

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

    if (errors >= 3) {
      set({ isPlaying: false, playbackState: 'error', consecutivePlaybackErrors: 0 });
      state.addToast(
        'تم إيقاف التشغيل مؤقتاً: تعذر تشغيل 3 مسارات متتالية. يرجى التحقق من الملفات أو الشبكة.',
        undefined,
        'warning'
      );
      return;
    }

    state.addToast('تعذر تشغيل المسار، جاري التخطي للتالي تلقائياً...', undefined, 'info');

    await new Promise((r) => setTimeout(r, 500));

    const latest = get();
    if (expectedRequestId !== undefined && expectedRequestId !== storeRuntime.activePlayRequestId) return;
    if (current && latest.currentTrack?.id !== current.id) return;
    if (djAudioEngine.isPlaying() && djAudioEngine.getActiveTrack()?.id === current?.id) return;

    if (!latest.isOnline) {
      await latest.handleOfflineTransition();
    } else {
      await latest.nextTrack({ forceImmediate: true });
    }
  },

  handleOfflineTransition: async () => {
    const state = get();
    state.addToast('وضع الأوفلاين نشط — تم تحويل التشغيل إلى المكتبة المحفوظة', undefined, 'info');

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
});
