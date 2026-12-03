import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  cloudConfigured: true,
  channelName: '',
  presenceData: {} as Record<string, Array<{ peerId: string; name: string; isHost: boolean; joinedAt: number }>>,
  handlers: new Map<string, (payload?: any) => void>(),
  trackedPayloads: [] as any[],
  untrackMock: vi.fn().mockResolvedValue('ok'),
  removeChannelMock: vi.fn().mockResolvedValue('ok'),
  sendMock: vi.fn().mockResolvedValue('ok'),
  playbackRate: 1.0,
  currentTime: 50,
  playing: true,
  activeTrack: {
    id: 'trk-1',
    title: 'Neon Horizon',
    artist: 'Aura',
    album: 'Waves',
    duration: 210,
    source: 'online' as const,
    dateAdded: 1,
  },
}));

vi.mock('../lib/supabase', () => {
  const createChannel = (name: string) => {
    state.channelName = name;
    state.handlers.clear();
    const channelObj: any = {
      on: vi.fn((type: string, filter: { event: string }, cb: (p?: any) => void) => {
        state.handlers.set(`${type}:${filter.event}`, cb);
        return channelObj;
      }),
      subscribe: vi.fn(async (cb?: (status: string) => void) => {
        if (cb) await cb('SUBSCRIBED');
        return channelObj;
      }),
      track: vi.fn(async (payload: any) => {
        state.trackedPayloads.push(payload);
        state.presenceData[payload.peerId] = [payload];
        return 'ok';
      }),
      untrack: state.untrackMock,
      presenceState: vi.fn(() => state.presenceData),
      send: state.sendMock,
    };
    return channelObj;
  };

  return {
    isSupabaseConfigured: () => state.cloudConfigured,
    supabase: {
      channel: vi.fn((name: string) => createChannel(name)),
      removeChannel: state.removeChannelMock,
    },
  };
});

vi.mock('../lib/audioEngine', () => ({
  djAudioEngine: {
    getActiveTrack: vi.fn(() => state.activeTrack),
    getCurrentTime: vi.fn(() => state.currentTime),
    isPlaying: vi.fn(() => state.playing),
    setPlaybackRate: vi.fn((rate: number) => {
      state.playbackRate = rate;
    }),
    seek: vi.fn((time: number) => {
      state.currentTime = time;
    }),
    play: vi.fn(async () => {
      state.playing = true;
      return true;
    }),
    pause: vi.fn(() => {
      state.playing = false;
    }),
  },
}));

import { syncPartyService, computeDriftAdjustment } from '../services/syncPartyService';

describe('Aura Jam Live Listening Party & Realtime Presence', () => {
  beforeEach(async () => {
    state.cloudConfigured = true;
    state.channelName = '';
    state.presenceData = {};
    state.trackedPayloads = [];
    state.playbackRate = 1.0;
    state.currentTime = 50;
    state.playing = true;
    vi.clearAllMocks();
    await syncPartyService.leaveRoom();
  });

  afterEach(async () => {
    await syncPartyService.leaveRoom();
  });

  it('hosts a room under aura_jam:<code >, sanitizes display names, and tracks live multi-peer Presence', async () => {
    const code = await syncPartyService.hostRoom('jam99', 'listener@example.com');

    expect(code).toBe('JAM99');
    expect(state.channelName).toBe('aura_jam:JAM99');
    expect(state.trackedPayloads.length).toBe(1);
    expect(state.trackedPayloads[0].name).toBe('listener');
    expect(JSON.stringify(state.trackedPayloads[0])).not.toContain('@example.com');

    // Simulate 2 additional remote listeners joining Realtime Presence
    state.presenceData['peer_b'] = [{ peerId: 'peer_b', name: 'Nadia', isHost: false, joinedAt: 2 }];
    state.presenceData['peer_c'] = [{ peerId: 'peer_c', name: 'Omar', isHost: false, joinedAt: 3 }];
    state.handlers.get('presence:join')?.();

    let room = syncPartyService.getState();
    expect(room.participantCount).toBe(3);
    expect(room.participants.map((p) => p.name)).toEqual(['listener', 'Nadia', 'Omar']);

    // Simulate 1 remote listener leaving
    delete state.presenceData['peer_c'];
    state.handlers.get('presence:leave')?.();

    room = syncPartyService.getState();
    expect(room.participantCount).toBe(2);
    expect(room.connectionStatus).toBe('connected');
  });

  it('synchronizes listener track changes and clamps clock-drift rate adjustments cleanly', async () => {
    const trackChangeSpy = vi.fn();
    syncPartyService.setOnHostTrackChange(trackChangeSpy);

    expect(computeDriftAdjustment(0.05)).toEqual({ action: 'rate', playbackRate: 1.0 });
    expect(computeDriftAdjustment(0.6)).toEqual({ action: 'rate', playbackRate: 1.02 });
    expect(computeDriftAdjustment(-0.6)).toEqual({ action: 'rate', playbackRate: 0.98 });
    expect(computeDriftAdjustment(3.2)).toEqual({ action: 'seek', playbackRate: 1.0 });

    await syncPartyService.joinRoom('PARTY77', 'Guest');
    expect(state.channelName).toBe('aura_jam:PARTY77');

    // Host broadcasts a new track slightly ahead (0.5s) -> rate smoothly nudges to 1.02
    state.currentTime = 50.0;
    state.handlers.get('broadcast:host_sync')?.({
      payload: {
        type: 'track',
        trackId: 'trk-next',
        trackTitle: 'Midnight Pulse',
        artist: 'Artist Z',
        currentTime: 50.5,
        isPlaying: true,
        timestamp: Date.now(),
        hostId: 'host-peer',
      },
    });

    expect(trackChangeSpy).toHaveBeenCalledTimes(1);
    expect(state.playbackRate).toBe(1.02);

    // Host jumps far ahead (+10s) -> hard seek + rate resets to 1.0
    state.handlers.get('broadcast:host_sync')?.({
      payload: {
        type: 'seek',
        trackId: 'trk-next',
        trackTitle: 'Midnight Pulse',
        artist: 'Artist Z',
        currentTime: 60.0,
        isPlaying: true,
        timestamp: Date.now(),
        hostId: 'host-peer',
      },
    });

    expect(Math.round(state.currentTime)).toBe(60);
    expect(state.playbackRate).toBe(1.0);
  });

  it('tears down subscriptions, presence tracking, and playback rate cleanly on leaveRoom', async () => {
    await syncPartyService.hostRoom('ROOM1', 'HostUser');
    await syncPartyService.leaveRoom();

    expect(state.untrackMock).toHaveBeenCalledTimes(1);
    expect(state.removeChannelMock).toHaveBeenCalledTimes(1);
    const room = syncPartyService.getState();
    expect(room.roomId).toBeNull();
    expect(room.participantCount).toBe(0);
    expect(room.participants).toEqual([]);
    expect(state.playbackRate).toBe(1.0);
  });

  it('handles unconfigured cloud Realtime gracefully without ghost rooms', async () => {
    state.cloudConfigured = false;
    await expect(syncPartyService.hostRoom('ANY')).rejects.toThrow(/cloud configuration/i);

    const room = syncPartyService.getState();
    expect(room.roomId).toBeNull();
    expect(room.connectionStatus).toBe('unconfigured');
    expect(room.participantCount).toBe(0);
  });
});
