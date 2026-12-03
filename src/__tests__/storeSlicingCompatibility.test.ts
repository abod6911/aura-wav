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
    play: vi.fn().mockResolvedValue(true),
    pause: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setPlaybackRate: vi.fn(),
    setEQ: vi.fn(),
    setEqGains: vi.fn(),
    setBassBoost: vi.fn(),
    setReverb: vi.fn(),
    setReverbSpace: vi.fn(),
    setSpatialMode: vi.fn(),
    setSpatialAudio: vi.fn(),
    setAnalogWarmth: vi.fn(),
    setKaraokeMode: vi.fn(),
    setKaraokeLevel: vi.fn(),
    setLoudnessNormalization: vi.fn(),
    setHapticFeedback: vi.fn(),
    setAutoMix: vi.fn(),
    setAutoMixStyle: vi.fn(),
    initContext: vi.fn().mockResolvedValue(undefined),
    preloadNextTrack: vi.fn(),
    cancelPreload: vi.fn(),
    purgeUnusedObjectUrls: vi.fn(),
    getActiveDeck: vi.fn(() => ({ track: null, getCurrentTime: () => 0, audio: {} })),
    transitionTo: vi.fn().mockResolvedValue(undefined),
    isPlaying: vi.fn().mockReturnValue(false),
    isMixActive: vi.fn().mockReturnValue(false),
    getSpatialMode: vi.fn().mockReturnValue('off'),
    getDuration: vi.fn().mockReturnValue(0),
    getCurrentTime: vi.fn().mockReturnValue(0),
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

vi.mock('../services/streamingPreloader', () => ({
  streamingPreloader: {
    cancelOrInvalidate: vi.fn(),
    checkAndPreload: vi.fn(),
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
    triggerFullSync: vi.fn(),
  },
}));

vi.mock('../services/handoffService', () => ({
  handoffService: {
    broadcastPlaybackState: vi.fn(),
  },
}));

vi.mock('../utils/haptics', () => ({
  triggerHaptic: vi.fn(),
}));

function makeMemoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => m.set(k, String(v)),
    removeItem: (k: string) => m.delete(k),
    clear: () => m.clear(),
  };
}

describe('Zustand Store Slicing & Backward Compatibility', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage());
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0' });
    vi.stubGlobal('window', {
      location: { hostname: 'aurawav.app', protocol: 'https:' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  it('exposes all composed slice fields, actions, and legacy exports without assigning window.usePlayerStore', async () => {
    const storeMod = await import('../store/usePlayerStore');
    const { usePlayerStore, EQ_PRESETS, MAX_USER_QUEUE, resolveTrackAudioSource, resolveNextQueueTrack } = storeMod;

    expect(EQ_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(MAX_USER_QUEUE).toBe(100);
    expect(typeof resolveTrackAudioSource).toBe('function');
    expect(typeof resolveNextQueueTrack).toBe('function');
    expect((window as any).usePlayerStore).toBeUndefined();

    const state = usePlayerStore.getState();

    // Verify presence of all 5 slice contracts
    const expectedActions: Array<keyof typeof state> = [
      // playbackSlice
      'playTrack',
      'togglePlayPause',
      'nextTrack',
      'previousTrack',
      'seek',
      'setVolume',
      'setPlaybackRate',
      'handleNetworkStreamError',
      'handleTrackPlaybackError',
      'handleOfflineTransition',
      // queueSlice
      'toggleShuffle',
      'cycleRepeat',
      'addToQueue',
      'playNext',
      'clearQueue',
      'startSongRadio',
      // dspSlice
      'setAutoMix',
      'setAutomixStyle',
      'setEqGain',
      'applyEqPreset',
      'setBassBoost',
      'setSpatialMode',
      'setReverbSpace',
      'setKaraokeMode',
      // librarySlice
      'initStore',
      'setSearchQuery',
      'importTracks',
      'toggleFavorite',
      'createPlaylist',
      'downloadTrackForOffline',
      'syncCloudLibrary',
      // uiSlice
      'navigateTo',
      'goBack',
      'goForward',
      'setSleepTimer',
      'addToast',
      'setSettingsOpen',
    ];

    for (const key of expectedActions) {
      expect(typeof state[key]).toBe('function');
    }
  });

  it('coordinates state cleanly across DSP, Library search, Queue shuffle, and UI navigation slices', async () => {
    const { usePlayerStore, EQ_PRESETS } = await import('../store/usePlayerStore');

    const sampleTracks: Track[] = [
      {
        id: 't1',
        title: 'Lose Yourself',
        artist: 'Eminem',
        album: '8 Mile',
        duration: 320,
        audioUrl: 'https://cdn.example.com/1.mp3',
        source: 'online',
        dateAdded: 1,
      },
      {
        id: 't2',
        title: 'Levitating',
        artist: 'Dua Lipa',
        album: 'Future Nostalgia',
        duration: 203,
        audioUrl: 'https://cdn.example.com/2.mp3',
        source: 'online',
        dateAdded: 2,
      },
    ];

    usePlayerStore.setState({
      tracks: sampleTracks,
      filteredTracks: sampleTracks,
      queue: sampleTracks,
      navHistory: [{ tab: 'home' }],
      navIndex: 0,
      activeTab: 'home',
      shuffle: false,
    });

    // Library slice search
    usePlayerStore.getState().setSearchQuery('eminem');
    expect(usePlayerStore.getState().filteredTracks.map((t) => t.id)).toEqual(['t1']);
    usePlayerStore.getState().setSearchQuery('');
    expect(usePlayerStore.getState().filteredTracks).toHaveLength(2);

    // DSP slice updates
    usePlayerStore.getState().applyEqPreset(EQ_PRESETS[1]);
    expect(usePlayerStore.getState().activeEqPreset).toBe('Bass Boost');
    expect(usePlayerStore.getState().eqGains).toEqual(EQ_PRESETS[1].gains);
    usePlayerStore.getState().setAutomixStyle('echo_out');
    expect(usePlayerStore.getState().automixStyle).toBe('echo_out');

    // UI navigation slice stack
    usePlayerStore.getState().navigateTo({ tab: 'artist', artistName: 'Eminem' });
    expect(usePlayerStore.getState().activeTab).toBe('artist');
    expect(usePlayerStore.getState().selectedArtistName).toBe('Eminem');
    expect(usePlayerStore.getState().canGoBack()).toBe(true);
    usePlayerStore.getState().goBack();
    expect(usePlayerStore.getState().activeTab).toBe('home');
    expect(usePlayerStore.getState().canGoForward()).toBe(true);
    usePlayerStore.getState().goForward();
    expect(usePlayerStore.getState().activeTab).toBe('artist');
  });
});
