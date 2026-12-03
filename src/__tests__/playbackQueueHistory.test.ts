import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Track } from '../types';

vi.mock('../lib/audioEngine', () => ({
  djAudioEngine: {
    setCallbacks: vi.fn(),
    beginTrackSwitch: vi.fn(),
    endTrackSwitch: vi.fn(),
    primeDecks: vi.fn(),
    cancelActiveTransitions: vi.fn(),
    playTrack: vi.fn().mockResolvedValue(true),
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setEQ: vi.fn(),
    setBassBoost: vi.fn(),
    setReverb: vi.fn(),
    setSpatialMode: vi.fn(),
    setAnalogWarmth: vi.fn(),
    setKaraokeMode: vi.fn(),
    setLoudnessNormalization: vi.fn(),
    setAutoMix: vi.fn(),
    setAutoMixStyle: vi.fn(),
    preloadNextTrack: vi.fn(),
    purgeUnusedObjectUrls: vi.fn(),
    getActiveDeck: vi.fn(() => ({ track: null, getCurrentTime: () => 0, audio: {} })),
    transitionTo: vi.fn().mockResolvedValue(undefined),
    isPlaying: vi.fn().mockReturnValue(false),
    audioBufferPool: {
      checkAndPrefetchNextTrack: vi.fn(),
    },
  },
  audioBufferPool: {
    checkAndPrefetchNextTrack: vi.fn(),
  },
}));

vi.mock('../audio/mediaSession', () => ({
  updateMediaSession: vi.fn(),
  updateMediaSessionPosition: vi.fn(),
  initMediaSessionHandlers: vi.fn(),
}));

vi.mock('../lib/metadata', () => ({
  getDB: vi.fn().mockResolvedValue({
    get: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
  }),
  fetchOnlineArtwork: vi.fn().mockResolvedValue(null),
}));

vi.mock('../services/lyricsParser', () => ({
  fetchLyricsOnline: vi.fn().mockResolvedValue(null),
}));

vi.mock('../services/storageManager', () => ({
  getAudioFileFromStorage: vi.fn().mockResolvedValue(null),
  getStorageStatistics: vi.fn().mockResolvedValue({ usedBytes: 0, trackCount: 0 }),
  clearAllLocalStorage: vi.fn(),
  saveAudioFileToStorage: vi.fn(),
  StorageManager: {},
}));

vi.mock('../services/streamingEngine', () => ({
  resolvePlayableStream: vi.fn().mockImplementation((t: Track) => Promise.resolve(t.audioUrl || '')),
  resolvePlayableStreamInfo: vi.fn().mockImplementation((t: Track) =>
    Promise.resolve({ url: t.audioUrl || '', headers: {} })
  ),
  clearResolvedStreamCache: vi.fn(),
}));

vi.mock('../services/streamingPreloader', () => ({
  streamingPreloader: {
    cancelOrInvalidate: vi.fn(),
    preloadNextTrack: vi.fn(),
  },
}));

vi.mock('../services/userSyncService', () => ({
  registerUserSyncStoreBridge: vi.fn(),
  userSyncService: {
    init: vi.fn(),
    syncHistoryItem: vi.fn(),
    syncSettings: vi.fn(),
    syncFavoriteToggle: vi.fn(),
    syncPlaylistUpsert: vi.fn(),
    syncPlaylistDelete: vi.fn(),
  },
}));

vi.mock('../services/handoffService', () => ({
  handoffService: {
    broadcastPlaybackState: vi.fn(),
  },
}));

vi.mock('../utils/offlineStorage', () => ({
  hasTrack: vi.fn().mockResolvedValue(false),
  getTrack: vi.fn().mockResolvedValue(null),
  revokeActiveBlobUrl: vi.fn(),
  createTrackBlobUrl: vi.fn(),
}));

vi.mock('../utils/haptics', () => ({
  triggerHaptic: vi.fn(),
}));

vi.mock('../services/wakeLockManager', () => ({
  wakeLockManager: { acquire: vi.fn(), release: vi.fn() },
}));

const makeTrack = (n: number): Track => ({
  id: `trk_${n}`,
  title: `Song ${n}`,
  artist: `Artist ${n}`,
  album: `Album ${n}`,
  duration: 210,
  audioUrl: `https://cdn.example.com/songs/${n}.mp3`,
  source: 'online',
  dateAdded: 1700000000000 + n,
});

function createMemoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => m.set(k, String(v)),
    removeItem: (k: string) => m.delete(k),
    clear: () => m.clear(),
  };
}

describe('Playback Queue Cap & History Back/Forward Stacks (d94677d Regression Guard)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0' });
    vi.stubGlobal('window', {
      location: { hostname: 'aurawav.app', protocol: 'https:' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      matchMedia: vi.fn(() => ({ matches: false })),
    });
  });

  it('enforces MAX_USER_QUEUE (100) cap without exceeding or duplicating items', async () => {
    const { usePlayerStore, MAX_USER_QUEUE } = await import('../store/usePlayerStore');
    expect(MAX_USER_QUEUE).toBe(100);

    usePlayerStore.setState({
      userQueue: [],
      nextUpTrackId: null,
      toasts: [],
    });

    for (let i = 1; i <= MAX_USER_QUEUE; i++) {
      usePlayerStore.getState().addToQueue(makeTrack(i));
    }

    expect(usePlayerStore.getState().userQueue).toHaveLength(100);
    expect(usePlayerStore.getState().nextUpTrackId).toBe('trk_1');

    // Attempt to enqueue item #101 must fail gracefully and keep queue at 100
    usePlayerStore.getState().addToQueue(makeTrack(101));
    expect(usePlayerStore.getState().userQueue).toHaveLength(100);
    expect(usePlayerStore.getState().userQueue.some((t) => t.id === 'trk_101')).toBe(false);
    expect(usePlayerStore.getState().toasts.some((t) => t.type === 'warning')).toBe(true);
  });

  it('preserves playbackBackStack and playbackForwardStack across playTrack, previousTrack, and nextTrack without queue corruption', async () => {
    const { usePlayerStore } = await import('../store/usePlayerStore');

    const t1 = makeTrack(1);
    const t2 = makeTrack(2);
    const t3 = makeTrack(3);
    const initialQueue = [t1, t2, t3];

    usePlayerStore.setState({
      tracks: initialQueue,
      catalogTracks: initialQueue,
      queue: initialQueue,
      originalQueue: initialQueue,
      userQueue: [],
      history: [],
      currentTrack: null,
      playbackBackStack: [],
      playbackForwardStack: [],
      currentTime: 0,
      isOnline: true,
      isAutoCacheEnabled: false,
      automixEnabled: false,
      isPlaying: false,
    });

    await usePlayerStore.getState().playTrack(t1, initialQueue, { mode: 'user' });
    await usePlayerStore.getState().playTrack(t2, undefined, { mode: 'user' });
    await usePlayerStore.getState().playTrack(t3, undefined, { mode: 'user' });

    let state = usePlayerStore.getState();
    expect(state.currentTrack?.id).toBe('trk_3');
    expect(state.playbackBackStack.map((t) => t.id)).toEqual(['trk_1', 'trk_2']);
    expect(state.playbackForwardStack).toEqual([]);
    expect(state.queue.map((t) => t.id)).toEqual(['trk_1', 'trk_2', 'trk_3']);

    // Press Previous at currentTime=0 -> pops t2 from backStack, pushes t3 onto forwardStack
    usePlayerStore.setState({ currentTime: 0 });
    await usePlayerStore.getState().previousTrack();

    state = usePlayerStore.getState();
    expect(state.currentTrack?.id).toBe('trk_2');
    expect(state.playbackBackStack.map((t) => t.id)).toEqual(['trk_1']);
    expect(state.playbackForwardStack.map((t) => t.id)).toEqual(['trk_3']);
    expect(state.queue.map((t) => t.id)).toEqual(['trk_1', 'trk_2', 'trk_3']);

    // Press Next -> pops t3 right back from forwardStack and pushes t2 to backStack
    await usePlayerStore.getState().nextTrack({ forceImmediate: true });

    state = usePlayerStore.getState();
    expect(state.currentTrack?.id).toBe('trk_3');
    expect(state.playbackBackStack.map((t) => t.id)).toEqual(['trk_1', 'trk_2']);
    expect(state.playbackForwardStack).toEqual([]);
    expect(state.queue.map((t) => t.id)).toEqual(['trk_1', 'trk_2', 'trk_3']);
  });
});
