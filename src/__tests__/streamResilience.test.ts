import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { Track } from '../types';

const dexieAudioStore = new Map<string, Blob>();

vi.mock('../services/storageManager', () => ({
  getAudioFileFromStorage: vi.fn(async (id: string) => dexieAudioStore.get(id) ?? null),
}));

import streamHandler, {
  validateStreamUrl,
  isPrivateOrReservedHostname,
  resetResolverCachesForTests,
} from '../../api/stream.js';
import {
  StreamCircuitBreaker,
  resolveOfflineFirstTrackSource,
  buildSourceCircuitKey,
  computeRetryBackoffMs,
} from '../services/streamResilience';
import { buildStreamApiUrl, resolvePlayableStreamInfo } from '../services/streamingEngine';
import { createTrackBlobUrl } from '../utils/offlineStorage';

function createMockRes() {
  let statusCode = 0;
  let headers: Record<string, string> = {};
  let rawBody = '';
  return {
    setHeader: vi.fn((k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    }),
    writeHead: vi.fn((code: number, hdrs: Record<string, string> = {}) => {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        headers[k.toLowerCase()] = v;
      }
    }),
    end: vi.fn((body?: string) => {
      if (body) rawBody = body;
    }),
    getResult: () => ({
      statusCode,
      headers,
      json: rawBody ? JSON.parse(rawBody) : null,
    }),
  };
}

describe('Phase 4: api/stream.js Security & Client Stream Resilience', () => {
  const originalFetch = globalThis.fetch;
  const originalScId = process.env.SOUNDCLOUD_CLIENT_ID;

  beforeEach(() => {
    resetResolverCachesForTests();
    dexieAudioStore.clear();
    delete process.env.SOUNDCLOUD_CLIENT_ID;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalScId === undefined) delete process.env.SOUNDCLOUD_CLIENT_ID;
    else process.env.SOUNDCLOUD_CLIENT_ID = originalScId;
  });

  it('contains zero hardcoded SoundCloud client_id secrets in api/stream.js', () => {
    const rawSource = fs.readFileSync(
      path.resolve(process.cwd(), 'api/stream.js'),
      'utf8'
    );
    expect(rawSource).not.toContain('pmagYZKQF6mRtNmtRzPkXSQJ76jYHLN8');
    expect(rawSource).not.toMatch(/cachedClientId\s*=\s*['"][a-zA-Z0-9]{20,}['"]/);
  });

  it('rejects SSRF vectors, private IPs, and non-SoundCloud URLs with HTTP 400', async () => {
    expect(isPrivateOrReservedHostname('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedHostname('localhost')).toBe(true);
    expect(isPrivateOrReservedHostname('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedHostname('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedHostname('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedHostname('2130706433')).toBe(true);
    expect(isPrivateOrReservedHostname('::1')).toBe(true);
    expect(isPrivateOrReservedHostname('soundcloud.com')).toBe(false);

    expect(validateStreamUrl('https://soundcloud.com/artist/song', 'soundcloud').valid).toBe(true);
    expect(validateStreamUrl('http://soundcloud.com/artist/song', 'soundcloud').valid).toBe(false);
    expect(validateStreamUrl('file:///etc/passwd', 'soundcloud').valid).toBe(false);
    expect(validateStreamUrl('https://evil.attacker.com/stream', 'soundcloud').valid).toBe(false);

    const maliciousTargets = [
      'http://soundcloud.com/artist/track',
      'file:///etc/passwd',
      'https://127.0.0.1/admin',
      'https://169.254.169.254/latest/meta-data',
      'https://evil.example.org/payload',
    ];

    for (const target of maliciousTargets) {
      const res = createMockRes();
      await streamHandler(
        {
          method: 'GET',
          headers: { host: 'aura-wav.vercel.app' },
          url: `/api/stream?url=${encodeURIComponent(target)}`,
        } as any,
        res as any
      );
      const out = res.getResult();
      expect(out.statusCode).toBe(400);
      expect(out.json.error).toBe('INVALID_STREAM_URL');
    }
  });

  it('returns structured 503 STREAM_RESOLVER_UNAVAILABLE when upstreams fail or time out', async () => {
    globalThis.fetch = vi.fn(async () => {
      const err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      throw err;
    }) as any;

    const res = createMockRes();
    await streamHandler(
      {
        method: 'GET',
        headers: { host: 'aura-wav.vercel.app' },
        url: '/api/stream?query=fairuz&format=json',
      } as any,
      res as any
    );

    const out = res.getResult();
    expect(out.statusCode).toBe(503);
    expect(out.json.error).toBe('STREAM_RESOLVER_UNAVAILABLE');
    expect(out.headers['cache-control']).toBe('no-store');
  });

  it('opens circuit breaker on consecutive failures, cools down to half-open, and resets on manual tap', () => {
    const breaker = new StreamCircuitBreaker({ failureThreshold: 2, cooldownMs: 5000 });
    const key = buildSourceCircuitKey('trk-1', 'primary');

    expect(breaker.canAttempt(key, 1000)).toBe(true);
    expect(breaker.recordFailure(key, 1000)).toBe('closed');
    expect(breaker.recordFailure(key, 1100)).toBe('open');
    expect(breaker.canAttempt(key, 2000)).toBe(false);

    // After cooldown expires -> half-open allows single probe
    expect(breaker.canAttempt(key, 7000)).toBe(true);
    expect(breaker.canAttempt(key, 7100)).toBe(false);

    // Success or manual reset closes circuit
    breaker.recordSuccess(key);
    expect(breaker.getState(key, 7200)).toBe('closed');
    expect(breaker.canAttempt(key, 7200)).toBe(true);

    breaker.recordFailure(key, 8000);
    breaker.recordFailure(key, 8100);
    expect(breaker.getState(key, 8200)).toBe('open');
    breaker.resetTrack('trk-1');
    expect(breaker.getState(key, 8300)).toBe('closed');
    expect(computeRetryBackoffMs(1)).toBe(1500);
    expect(computeRetryBackoffMs(3)).toBe(6000);
  });

  it('enforces offline-first Dexie blob priority and falls back to previewUrl when primary is circuit-broken', async () => {
    const track: Track = {
      id: 'trk-resilient-1',
      title: 'Offline Priority Track',
      artist: 'Aura',
      album: 'Test',
      duration: 200,
      source: 'online',
      audioUrl: 'https://cdn.example.com/full.mp3',
      previewUrl: 'https://audio-ssl.itunes.apple.com/sample.m4a',
      dateAdded: 1,
    };

    const originalCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock-dexie-url');

    try {
      // 1. When Dexie blob exists, it takes top priority over remote CDN URL
      dexieAudioStore.set('trk-resilient-1', new Blob(['mp3-data'], { type: 'audio/mpeg' }));
      const breaker = new StreamCircuitBreaker({ failureThreshold: 2, cooldownMs: 30_000 });
      const offlineRes = await resolveOfflineFirstTrackSource(track, breaker);
      expect(offlineRes.tier).toBe('dexie-offline');
      expect(offlineRes.url).toBe('blob:mock-dexie-url');
      expect(offlineRes.fallbackUsed).toBe(false);

      // 2. Without Dexie blob & after primary failures trip breaker (within cooldown window), falls back cleanly to previewUrl
      dexieAudioStore.clear();
      const pKey = buildSourceCircuitKey(track.id, 'primary');
      const now = Date.now();
      breaker.recordFailure(pKey, now);
      breaker.recordFailure(pKey, now + 10);

      const fallbackRes = await resolveOfflineFirstTrackSource(track, breaker);
      expect(fallbackRes.tier).toBe('fallback-preview');
      expect(fallbackRes.url).toBe(track.previewUrl);
      expect(fallbackRes.fallbackUsed).toBe(true);
      expect(fallbackRes.blockedByCircuit).toBe(true);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
    }
  });

  it('rejects SoundCloud 30s SNIP previews and resolves full-length non-snipped HLS tracks instead', async () => {
    process.env.SOUNDCLOUD_CLIENT_ID = 'test_client_id_1234567890123456';
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/search/tracks')) {
        return {
          status: 200,
          url,
          json: async () => ({
            collection: [
              {
                title: 'Taki Taki',
                duration: 30000,
                full_duration: 213000,
                policy: 'SNIP',
                user: { username: 'DJ Snake' },
                media: {
                  transcodings: [
                    {
                      url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/preview/progressive',
                      snipped: true,
                      format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    },
                  ],
                },
              },
              {
                title: 'DJ Snake - Taki Taki Full Audio',
                duration: 213000,
                full_duration: 213000,
                policy: 'ALLOW',
                user: { username: 'DJ Snake Official' },
                media: {
                  transcodings: [
                    {
                      url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:2/stream/hls',
                      snipped: false,
                      format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      if (url.includes('/media/soundcloud:tracks:2/stream/hls')) {
        return {
          status: 200,
          url,
          json: async () => ({
            url: 'https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/playlist.m3u8',
          }),
        };
      }
      return { status: 404, url, json: async () => ({}) };
    }) as any;

    const res = createMockRes();
    await streamHandler(
      {
        method: 'GET',
        headers: { host: 'aura-wav.vercel.app' },
        url: '/api/stream?query=DJ+Snake+Taki+Taki&format=json',
      } as any,
      res as any
    );

    const out = res.getResult();
    expect(out.statusCode).toBe(200);
    expect(out.json.success).toBe(true);
    expect(out.json.isPreview).toBe(false);
    expect(out.json.isHls).toBe(true);
    expect(out.json.duration).toBe(213);
    expect(out.json.url).toContain('playback.media-streaming.soundcloud.cloud');
  });

  it('enables /api/stream on Vercel hosts while still skipping bare static github.io hosts', () => {
    const vercelUrl = buildStreamApiUrl('Amr Diab Tamally Maak', '', {
      apiBase: '',
      isLocalHost: false,
      hostname: 'aura-wav.vercel.app',
      formatJson: true,
    });
    expect(vercelUrl).toContain('/api/stream?');
    expect(vercelUrl).toContain('format=json');

    const ghUrl = buildStreamApiUrl('Amr Diab Tamally Maak', '', {
      apiBase: '',
      isLocalHost: false,
      hostname: 'abod6911.github.io',
      formatJson: true,
    });
    expect(ghUrl).toBeNull();
  });

  it('normalizes empty-MIME OPFS/IndexedDB blobs to audio/mpeg for iOS Safari and advances past excluded failing URLs', async () => {
    const createdBlobs: Blob[] = [];
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = vi.fn((b: any) => {
      createdBlobs.push(b);
      return 'blob:typed-audio';
    });
    try {
      const untypedBlob = new Blob(['fake-mp3-bytes']);
      expect(untypedBlob.type).toBe('');
      const url = createTrackBlobUrl(untypedBlob, 'A', 5000);
      expect(url).toBe('blob:typed-audio');
      expect(createdBlobs[0]?.type).toBe('audio/mpeg');
    } finally {
      URL.createObjectURL = origCreate;
    }

    globalThis.fetch = vi.fn(async (input: any) => {
      const u = String(input);
      if (u.includes('discoveryprovider.audius.co')) {
        return {
          ok: true,
          json: async () => ({
            data: [{ id: 'wY0Eb', title: "01 - Lustra - Scotty Doesn't Know", duration: 177, is_streamable: true }],
          }),
        };
      }
      if (u.includes('archive.org')) {
        return { ok: true, json: async () => ({ response: { docs: [] } }) };
      }
      if (u.includes('itunes.apple.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ previewUrl: 'https://audio-ssl.itunes.apple.com/scotty.m4a' }],
          }),
        };
      }
      return { ok: false, json: async () => ({}) };
    }) as any;

    const track: Track = {
      id: 'online-scotty',
      title: "Scotty Doesn't Know",
      artist: 'Lustra',
      album: 'Left for Dead',
      duration: 175,
      source: 'online',
      dateAdded: 1,
    };

    // First attempt gets full Audius stream
    const first = await resolvePlayableStreamInfo(track, { skipOfflineCache: true });
    expect(first?.url).toContain('discoveryprovider.audius.co/v1/tracks/wY0Eb/stream');
    expect(first?.isPreview).toBe(false);

    // If Audius fails on device, excluding it advances cleanly to live iTunes fallback instead of looping
    const second = await resolvePlayableStreamInfo(track, {
      skipOfflineCache: true,
      excludeUrls: first?.url ? [first.url] : [],
    });
    expect(second?.url).toBe('https://audio-ssl.itunes.apple.com/scotty.m4a');
  });
});
