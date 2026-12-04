import type { Track, RepeatMode } from '../../types';
import { djAudioEngine } from '../../lib/audioEngine';
import { streamingPreloader } from '../../services/streamingPreloader';
import { buildSongRadioQueue } from '../../utils/mixEngine';
import { triggerHaptic } from '../../utils/haptics';
import { userSyncService } from '../../services/userSyncService';
import { MAX_USER_QUEUE, type QueueSliceState, type StoreSlice } from '../storeTypes';
import { resolveTrackAudioSource } from '../storeHelpers';

export const createQueueSlice: StoreSlice<QueueSliceState> = (set, get) => ({
  nextUpTrackId: null,
  userQueue: [],
  queue: [],
  originalQueue: [],
  history: [],
  playbackBackStack: [],
  playbackForwardStack: [],
  shuffle: false,
  repeatMode: 'all',
  smartAutoplay: true,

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

  toggleSmartAutoplay: () => {
    const next = !get().smartAutoplay;
    set({ smartAutoplay: next });
    get().addToast(
      next ? 'تم تفعيل التشغيل التلقائي الذكي' : 'تم إيقاف التشغيل التلقائي',
      undefined,
      'info'
    );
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
    const filtered = userQueue.filter((t) => t.id !== track.id);
    const updated = [...filtered, track];
    set({
      userQueue: updated,
      nextUpTrackId: updated[0]?.id || null,
    });

    if (updated.length === 1) {
      resolveTrackAudioSource(track).then((resolved) => {
        if (resolved.file || resolved.blob || resolved.audioUrl) {
          djAudioEngine.preloadNextTrack(resolved);
        }
      });
    }

    triggerHaptic('success');
    const isAr = get().language === 'ar';
    get().addToast(
      isAr ? `تمت إضافة "${track.title}" للتشغيل التالي` : `Added "${track.title}" to Queue`,
      undefined,
      'success'
    );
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
      filtered.pop();
    }
    const updated = [track, ...filtered];

    set({
      userQueue: updated,
      nextUpTrackId: track.id,
    });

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

  clearQueue: () => {
    djAudioEngine.cancelPreload();
    streamingPreloader.cancelOrInvalidate();
    set({ queue: [], originalQueue: [], userQueue: [], nextUpTrackId: null });
  },

  startSongRadio: (track: Track) => {
    const { tracks, catalogTracks, history, playTrack, addToast } = get();
    const effectivePool = tracks.length > 0 ? tracks : catalogTracks;
    const historyIds = history.map((t) => t.id);
    const radioQueue = buildSongRadioQueue(track, effectivePool, historyIds);
    playTrack(radioQueue[0], radioQueue);
    addToast(`تم بدء راديو ${track.title} — ${radioQueue.length} مساراً متناغماً`, undefined, 'success');
    if (typeof document !== 'undefined') {
      const main = document.querySelector('main');
      if (main) main.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },
});
