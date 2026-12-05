import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Track } from '../types';

vi.hoisted(() => {
  if (typeof (globalThis as any).Audio === 'undefined') {
    class FakeAudio extends EventTarget {
      src = '';
      preload = 'auto';
      crossOrigin: string | null = null;
      preservesPitch = true;
      volume = 1;
      playbackRate = 1;
      currentTime = 0;
      duration = NaN;
      paused = true;
      ended = false;
      readyState = 4;
      error: MediaError | null = null;
      style: Record<string, string> = {};
      setAttribute() {}
      removeAttribute() {}
      load() {}
      pause() {
        this.paused = true;
      }
      play() {
        this.paused = false;
        return Promise.resolve();
      }
    }
    (globalThis as any).Audio = FakeAudio;
  }
});

import {
  createTrackBlobUrl,
  registerBlobUrlInUseGuard,
  revokeActiveBlobUrl,
  revokeAllDeckBlobUrls,
} from '../utils/offlineStorage';
import { DJAudioEngineFacade } from '../core/audio/DJAudioEngineFacade';
import '../store/usePlayerStore';
import { fetchTrackBlob } from '../store/storeHelpers';

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'track_skip_guard_1',
    title: 'Test Track',
    artist: 'Test Artist',
    album: 'Test Album',
    duration: 210,
    artworkUrl: './logo.svg',
    audioUrl: 'https://cdn.example.com/song.mp3',
    source: 'online',
    dateAdded: Date.now(),
    ...overrides,
  };
}

describe('Mid-song random skip prevention guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registerBlobUrlInUseGuard(null);
  });

  afterEach(() => {
    registerBlobUrlInUseGuard(null);
    revokeAllDeckBlobUrls();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never revokes an active deck blob URL when another track creates a blob URL on default/preloading', () => {
    let seq = 0;
    const revoked: string[] = [];
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++seq}`);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => {
      revoked.push(u);
    });

    const activeBlobUrl = createTrackBlobUrl(new Blob(['audio-a']), 'default', 5000);
    // Simulate Deck A actively playing activeBlobUrl
    registerBlobUrlInUseGuard((url) => url === activeBlobUrl);

    // Simulate preloading next track creating a second URL on default slot + calling revokeActiveBlobUrl
    const nextBlobUrl = createTrackBlobUrl(new Blob(['audio-b']), 'default', 5000);
    revokeActiveBlobUrl();

    // Advance well past the 4s & 5s revocation timers
    vi.advanceTimersByTime(15000);

    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(nextBlobUrl).not.toBe(activeBlobUrl);
    expect(revoked).not.toContain(activeBlobUrl);
    expect(revokeSpy).not.toHaveBeenCalledWith(activeBlobUrl);
  });

  it('recovers the SAME track instead of skipping when premature ended fires mid-song', () => {
    const engine = new DJAudioEngineFacade();
    const onTrackEnded = vi.fn();
    const onNetworkStalled = vi.fn();
    engine.setCallbacks({ onTrackEnded, onNetworkStalled });

    const track = makeTrack({ id: 'track_long_210', duration: 210 });
    const deck = engine.getActiveDeck();
    deck.track = track;
    deck.lastLoadedSrc = 'https://cdn.example.com/song.mp3';

    Object.defineProperty(deck.audio, 'src', { value: 'https://cdn.example.com/song.mp3', configurable: true });
    Object.defineProperty(deck.audio, 'duration', { value: 210, configurable: true });
    Object.defineProperty(deck.audio, 'currentTime', { value: 8.5, configurable: true });

    // Fire a premature 'ended' event at 8.5s into a 210s track
    deck.audio.dispatchEvent(new Event('ended'));

    expect(onTrackEnded).not.toHaveBeenCalled();
    expect(onNetworkStalled).toHaveBeenCalledTimes(1);
    expect(onNetworkStalled).toHaveBeenCalledWith(track, 8.5);
  });

  it('advances normally via onTrackEnded when a track genuinely reaches the end', () => {
    const engine = new DJAudioEngineFacade();
    const onTrackEnded = vi.fn();
    const onNetworkStalled = vi.fn();
    engine.setCallbacks({ onTrackEnded, onNetworkStalled });

    const track = makeTrack({ id: 'track_finished_210', duration: 210 });
    const deck = engine.getActiveDeck();
    deck.track = track;
    deck.lastLoadedSrc = 'https://cdn.example.com/song.mp3';

    Object.defineProperty(deck.audio, 'src', { value: 'https://cdn.example.com/song.mp3', configurable: true });
    Object.defineProperty(deck.audio, 'duration', { value: 210, configurable: true });
    Object.defineProperty(deck.audio, 'currentTime', { value: 209.4, configurable: true });

    deck.audio.dispatchEvent(new Event('ended'));

    expect(onNetworkStalled).not.toHaveBeenCalled();
    expect(onTrackEnded).toHaveBeenCalledTimes(1);
  });

  it('rejects HTML error pages and truncated HTTP responses in fetchTrackBlob', async () => {
    const htmlRes = new Response('<html>404</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(htmlRes);

    const track = makeTrack({ audioUrl: 'https://cdn.example.com/bad.mp3', duration: 180 });
    const res1 = await fetchTrackBlob(track);
    expect(res1).toBeNull();

    // Truncated download: Content-Length says 4,000,000 bytes, body only has 40,000 bytes
    const truncatedBytes = new Uint8Array(40_000);
    const truncatedRes = new Response(truncatedBytes, {
      status: 200,
      headers: {
        'content-type': 'audio/mpeg',
        'content-length': '4000000',
      },
    });
    fetchSpy.mockResolvedValueOnce(truncatedRes);

    const res2 = await fetchTrackBlob(track);
    expect(res2).toBeNull();
  });
});
