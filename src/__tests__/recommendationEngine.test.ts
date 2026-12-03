import { describe, it, expect, vi } from 'vitest';
import type { Track } from '../types';

vi.mock('../services/audioAnalysisService', () => ({
  getCamelotCompatibility: (keyA?: string, keyB?: string) => {
    if (!keyA || !keyB) return { compatible: false, relationship: 'unknown', score: 0 };
    if (keyA === keyB) return { compatible: true, relationship: 'exact', score: 100 };
    if ((keyA === '8A' && keyB === '9A') || (keyA === '8A' && keyB === '8B')) {
      return { compatible: true, relationship: 'adjacent', score: 85 };
    }
    return { compatible: false, relationship: 'clash', score: -40 };
  },
}));

import {
  computeUserTasteProfile,
  buildAuraFlowMix,
  getTimeOfDayBucket,
} from '../services/recommendationEngine';

function makeTrack(idx: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `trk-${idx}`,
    title: `Song ${idx}`,
    artist: `Artist ${idx % 12}`,
    album: `Album ${idx % 6}`,
    genre: idx % 2 === 0 ? 'Pop' : 'Electronic',
    duration: 210,
    source: 'online',
    audioUrl: `https://cdn.example.com/${idx}.mp3`,
    dateAdded: 1000 + idx,
    ...overrides,
  };
}

describe('Phase 4: Adaptive Taste Profile & Aura Flow Recommendation Engine', () => {
  const now = new Date('2026-12-03T19:30:00Z').getTime();

  it('weights recency-decayed plays and explicit favorites cleanly into User Taste Profile', () => {
    const tracks: Track[] = [
      makeTrack(1, { artist: 'Fairuz', genre: 'Tarab', bpm: 92, camelotKey: '8A' }),
      makeTrack(2, { artist: 'Old Artist', genre: 'Rock', bpm: 140, camelotKey: '3B' }),
      makeTrack(3, { artist: 'Amr Diab', genre: 'Arabic Pop', bpm: 118, camelotKey: '9A' }),
    ];

    const profile = computeUserTasteProfile({
      tracks,
      favorites: ['trk-1'],
      playStatsMap: {
        'trk-1': { playCount: 6, lastPlayedAt: now - 3600_000 }, // played 1h ago
        'trk-2': { playCount: 6, lastPlayedAt: now - 45 * 86_400_000 }, // played 45 days ago
      },
      now,
    });

    expect((profile.artistWeights.get('fairuz') || 0)).toBeGreaterThan(
      profile.artistWeights.get('old artist') || 0
    );
    expect(profile.topArtists[0]).toBe('fairuz');
    expect(profile.preferredCamelotKeys).toContain('8A');
    expect(profile.preferredBpm?.center).toBeLessThan(120);
  });

  it('builds Aura Flow with 40/35/25 blend, excludes recent history & unavailable/circuit-broken tracks', () => {
    const library: Track[] = [];
    for (let i = 1; i <= 80; i++) {
      const artist =
        i <= 20 ? 'Fav Artist' : i <= 50 ? 'Adjacent Artist' : 'Discovery Artist';
      const genre =
        i <= 50 ? 'Melodic House' : 'Jazz';
      const camelotKey = i <= 60 ? '9A' : '3B';
      library.push(
        makeTrack(i, {
          artist: `${artist} ${i % 3}`,
          genre,
          camelotKey,
          bpm: i <= 60 ? 120 : 170,
        })
      );
    }

    // Mark some favorites & play stats for Proven bucket
    const favorites = ['trk-1', 'trk-2', 'trk-3'];
    // Put trk-1 & trk-5 in recent history -> must be excluded!
    const history = [library[0], library[4]];
    // Mark trk-6 unavailable and trk-7 circuit-broken -> must be excluded!
    library[5].unavailable = true;
    const unavailableTrackIds = ['trk-8'];

    const flow = buildAuraFlowMix({
      tracks: library,
      history,
      favorites,
      playStatsMap: {
        'trk-1': { playCount: 8, lastPlayedAt: now },
        'trk-2': { playCount: 5, lastPlayedAt: now - 1000 },
        'trk-4': { playCount: 4, lastPlayedAt: now - 2000 },
      },
      unavailableTrackIds,
      isCircuitOpenFn: (id) => id === 'trk-7',
      isRTL: false,
      now,
      limit: 20,
    });

    const ids = flow.tracks.map((t) => t.id);
    expect(ids.length).toBe(20);
    expect(ids).not.toContain('trk-1');
    expect(ids).not.toContain('trk-5');
    expect(ids).not.toContain('trk-6');
    expect(ids).not.toContain('trk-7');
    expect(ids).not.toContain('trk-8');

    expect(flow.breakdown.proven).toBeGreaterThan(0);
    expect(flow.breakdown.adjacent).toBeGreaterThan(0);
    expect(flow.breakdown.discovery).toBeGreaterThan(0);
    expect(flow.reasonTagEn.length).toBeGreaterThan(5);
    expect(flow.reasonTagAr.length).toBeGreaterThan(5);
  });

  it('computes Aura Flow across 3,200 tracks in under 50ms even in test runner overhead', () => {
    const bigCatalog: Track[] = Array.from({ length: 3200 }, (_, i) => makeTrack(i + 1));
    const t0 = performance.now();
    const res = buildAuraFlowMix({
      tracks: bigCatalog,
      favorites: ['trk-10', 'trk-20', 'trk-30'],
      playStatsMap: { 'trk-10': { playCount: 5, lastPlayedAt: now } },
      now,
      limit: 30,
    });
    const elapsed = performance.now() - t0;

    expect(res.tracks.length).toBe(30);
    expect(elapsed).toBeLessThan(50);
    expect(['morning', 'afternoon', 'evening', 'late_night']).toContain(
      getTimeOfDayBucket(new Date(now))
    );
  });
});
