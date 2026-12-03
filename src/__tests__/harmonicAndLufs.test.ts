import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Track } from '../types';

const acousticStore = new Map<string, any>();

vi.mock('../db/dexieDB', () => ({
  dexieDB: {
    acousticMetrics: {
      get: vi.fn(async (id: string) => acousticStore.get(id)),
      put: vi.fn(async (rec: any) => {
        acousticStore.set(rec.trackId, rec);
        return rec.trackId;
      }),
    },
  },
  getAcousticMetricFromDexie: vi.fn(async (id: string) => acousticStore.get(id) ?? null),
  saveAcousticMetricToDexie: vi.fn(async (rec: any) => {
    acousticStore.set(rec.trackId, rec);
  }),
}));

vi.mock('../core/audio/deviceAudioPolicy', () => ({
  isDirectNativeAudioMode: vi.fn(() => false),
}));

import {
  getCamelotCompatibility,
  estimateLufsFromAudioBuffer,
  analyzeAudioBuffer,
  getCachedAcousticMetrics,
} from '../services/audioAnalysisService';
import { LoudnessNormalizer } from '../core/audio/dsp/LoudnessNormalizer';
import { computeHarmonicScoreDelta, getVibeMatchedNextTrack } from '../utils/mixEngine';

function createSineBuffer(
  amplitude: number,
  freqHz = 1000,
  durationSec = 1.0,
  sampleRate = 48000,
  channels = 2
): AudioBuffer {
  const length = Math.floor(sampleRate * durationSec);
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    data[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return {
    sampleRate,
    numberOfChannels: channels,
    length,
    duration: durationSec,
    getChannelData: () => data,
    copyFromChannel: vi.fn(),
    copyToChannel: vi.fn(),
  } as unknown as AudioBuffer;
}

describe('Harmonic DJ Engine & Real LUFS Normalization', () => {
  beforeEach(() => {
    acousticStore.clear();
  });

  it('scores Camelot Wheel relationships across exact, adjacent (wrap-around), relative, clash, and unknown', () => {
    expect(getCamelotCompatibility('8A', '8A')).toMatchObject({
      compatible: true,
      relationship: 'exact',
      score: 100,
    });

    expect(getCamelotCompatibility('12A', '1A')).toMatchObject({
      compatible: true,
      relationship: 'adjacent',
      score: 85,
    });

    expect(getCamelotCompatibility('8A', '8B')).toMatchObject({
      compatible: true,
      relationship: 'relative',
      score: 80,
    });

    const clash = getCamelotCompatibility('8A', '3B');
    expect(clash.compatible).toBe(false);
    expect(clash.relationship).toBe('clash');
    expect(clash.score).toBeLessThan(0);

    expect(getCamelotCompatibility(undefined, '8A')).toEqual({
      compatible: false,
      relationship: 'unknown',
      score: 0,
    });
  });

  it('estimates K-weighted LUFS accurately for loud, quiet, and silent PCM buffers', () => {
    const loudSine = createSineBuffer(0.9, 1000, 1.0);
    const quietSine = createSineBuffer(0.05, 1000, 1.0);
    const silent = createSineBuffer(0, 1000, 1.0);

    const loudLufs = estimateLufsFromAudioBuffer(loudSine);
    const quietLufs = estimateLufsFromAudioBuffer(quietSine);
    const silentLufs = estimateLufsFromAudioBuffer(silent);

    expect(loudLufs).toBeGreaterThan(-10);
    expect(loudLufs).toBeLessThanOrEqual(0);
    expect(quietLufs).toBeLessThan(loudLufs - 20);
    expect(quietLufs).toBeGreaterThan(-40);
    expect(silentLufs).toBe(-70);
  });

  it('clamps LoudnessNormalizer linear gains to [-12dB, +5dB] and returns unity for unanalyzed or disabled tracks', () => {
    const normalizer = new LoudnessNormalizer();
    const baseTrack: Track = {
      id: 't1',
      title: 'Test',
      artist: 'Artist',
      album: 'Album',
      duration: 180,
      source: 'online',
      dateAdded: Date.now(),
    };

    // Unanalyzed returns unity 1.0
    expect(normalizer.computeLinearGain(baseTrack)).toBe(1.0);

    // Silence sentinel (-70) does not boost noise
    expect(normalizer.computeLinearGain({ ...baseTrack, lufs: -70 })).toBe(1.0);

    // Target -14 LUFS returns unity 1.0
    expect(normalizer.computeLinearGain({ ...baseTrack, lufs: -14 })).toBeCloseTo(1.0, 4);

    // Extremely quiet (-26 LUFS -> +12 dB needed) clamps at +5 dB (~1.778x)
    expect(normalizer.computeLinearGain({ ...baseTrack, lufs: -26 })).toBeCloseTo(
      Math.pow(10, 5 / 20),
      4
    );

    // Very loud (-1 LUFS -> -13 dB needed) clamps at -12 dB (~0.251x)
    expect(normalizer.computeLinearGain({ ...baseTrack, lufs: -1 })).toBeCloseTo(
      Math.pow(10, -12 / 20),
      4
    );

    // Disabled returns unity 1.0
    normalizer.setEnabled(false);
    expect(normalizer.computeLinearGain({ ...baseTrack, lufs: -22 })).toBe(1.0);
  });

  it('caches analyzed BPM, Camelot key, and LUFS into Dexie acousticMetrics', async () => {
    const buffer = createSineBuffer(0.25, 440, 1.5);
    const result = await analyzeAudioBuffer('track-dexie-cache-1', buffer);

    expect(result.trackId).toBe('track-dexie-cache-1');
    expect(result.bpm).toBeGreaterThan(0);
    expect(result.camelotKey).toMatch(/^\d+[AB]$/);
    expect(result.lufs).toBeGreaterThan(-40);

    const fetched = await getCachedAcousticMetrics('track-dexie-cache-1');
    expect(fetched).toEqual(result);
    expect(acousticStore.has('track-dexie-cache-1')).toBe(true);
  });

  it('boosts harmonically compatible & BPM-matched tracks in getVibeMatchedNextTrack when harmonicMixEnabled is active', () => {
    const current: Track = {
      id: 'cur',
      title: 'Midnight Groove',
      artist: 'Artist A',
      album: 'Night',
      genre: 'Electronic',
      duration: 200,
      source: 'online',
      dateAdded: 1,
      bpm: 124,
      camelotKey: '8A',
      audioUrl: 'https://example.com/cur.mp3',
    };

    const harmonicMatch: Track = {
      ...current,
      id: 'harmonic',
      title: 'Velvet Pulse',
      artist: 'Artist B',
      bpm: 125,
      camelotKey: '9A',
    };

    const clashTrack: Track = {
      ...current,
      id: 'clash',
      title: 'Harsh Contrast',
      artist: 'Artist C',
      bpm: 168,
      camelotKey: '3B',
    };

    expect(computeHarmonicScoreDelta(current, harmonicMatch)).toBeGreaterThan(
      computeHarmonicScoreDelta(current, clashTrack)
    );

    const chosen = getVibeMatchedNextTrack(current, [clashTrack, harmonicMatch], [], {
      harmonicMixEnabled: true,
    });
    expect(chosen?.id).toBe('harmonic');
  });
});
