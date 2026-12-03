import type { Track } from '../types';
import {
  detectBpmFromAudioBuffer,
  detectKeyFromAudioBuffer,
  checkHarmonicCompatibility,
  type HarmonicCompatibility,
} from '../core/audio/bpmDetector';
import {
  getAcousticMetricFromDexie,
  saveAcousticMetricToDexie,
  type AcousticMetricRecord,
} from '../db/dexieDB';
import { isDirectNativeAudioMode } from '../core/audio/deviceAudioPolicy';

export type AcousticAnalysisResult = AcousticMetricRecord;

export type CamelotRelationship = 'exact' | 'adjacent' | 'relative' | 'clash' | 'unknown';

export interface CamelotCompatibilityResult {
  compatible: boolean;
  relationship: CamelotRelationship;
  score: number;
  detail?: HarmonicCompatibility;
}

export interface AudioBufferLike {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  getChannelData: (channel: number) => Float32Array;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const SILENCE_LUFS_FLOOR = -70;
const MEMORY_CACHE_LIMIT = 250;
const memoryCache = new Map<string, AcousticAnalysisResult>();
const inFlightAnalysis = new Map<string, Promise<AcousticAnalysisResult>>();

function cacheInMemory(result: AcousticAnalysisResult): void {
  if (memoryCache.size >= MEMORY_CACHE_LIMIT && !memoryCache.has(result.trackId)) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(result.trackId, result);
}

/**
 * Computes ITU-R BS.1770-4 K-weighting cascaded biquad coefficients for arbitrary sample rates.
 */
function computeKWeightingCoeffs(fs: number): { shelf: BiquadCoeffs; highPass: BiquadCoeffs } {
  const safeFs = Math.max(8000, fs || 44100);

  // Stage 1: +4 dB high-shelf pre-filter at ~1.68 kHz
  const f0Shelf = 1681.974450955533;
  const gainShelf = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f0Shelf) / safeFs);
  const vh = Math.pow(10, gainShelf / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a01 = 1 + k1 / qShelf + k1 * k1;
  const shelf: BiquadCoeffs = {
    b0: (vh + (vb * k1) / qShelf + k1 * k1) / a01,
    b1: (2 * (k1 * k1 - vh)) / a01,
    b2: (vh - (vb * k1) / qShelf + k1 * k1) / a01,
    a1: (2 * (k1 * k1 - 1)) / a01,
    a2: (1 - k1 / qShelf + k1 * k1) / a01,
  };

  // Stage 2: RLB 2nd-order high-pass filter at ~38 Hz
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f0Hp) / safeFs);
  const a02 = 1 + k2 / qHp + k2 * k2;
  const highPass: BiquadCoeffs = {
    b0: 1 / a02,
    b1: -2 / a02,
    b2: 1 / a02,
    a1: (2 * (k2 * k2 - 1)) / a02,
    a2: (1 - k2 / qHp + k2 * k2) / a02,
  };

  return { shelf, highPass };
}

/**
 * Estimates integrated loudness (LUFS) from PCM channel data using EBU R128 / ITU-R BS.1770 K-weighting
 * with 400ms block gating. Returns -70 for pure digital silence.
 */
export function estimateLufsFromAudioBuffer(buffer: AudioBufferLike): number {
  const numChannels = Math.min(2, buffer.numberOfChannels || 0);
  const sampleRate = buffer.sampleRate || 44100;
  const totalLength = buffer.length || 0;
  if (numChannels <= 0 || totalLength <= 0) return SILENCE_LUFS_FLOOR;

  // Cap analysis span at 60 seconds centered in the track for constant O(1) latency
  const maxSamples = Math.min(totalLength, Math.floor(sampleRate * 60));
  const startOffset = totalLength > maxSamples ? Math.floor((totalLength - maxSamples) / 2) : 0;
  const { shelf, highPass } = computeKWeightingCoeffs(sampleRate);

  // 400ms gating blocks with 100ms hop (fallback to single block for short clips)
  const blockSize = Math.max(1, Math.min(maxSamples, Math.floor(sampleRate * 0.4)));
  const hopSize = Math.max(1, Math.floor(sampleRate * 0.1));
  const blockCount = maxSamples <= blockSize ? 1 : Math.floor((maxSamples - blockSize) / hopSize) + 1;
  const blockPowerSums = new Float64Array(blockCount);

  for (let ch = 0; ch < numChannels; ch++) {
    const channelData = buffer.getChannelData(ch);
    let x1s = 0;
    let x2s = 0;
    let y1s = 0;
    let y2s = 0;
    let x1h = 0;
    let x2h = 0;
    let y1h = 0;
    let y2h = 0;

    // Accumulate squared K-weighted energy per 100ms slice, then fold into 400ms blocks
    const sqSamples = new Float32Array(maxSamples);
    for (let i = 0; i < maxSamples; i++) {
      const x = channelData[startOffset + i] || 0;
      const y1 =
        shelf.b0 * x +
        shelf.b1 * x1s +
        shelf.b2 * x2s -
        shelf.a1 * y1s -
        shelf.a2 * y2s;
      x2s = x1s;
      x1s = x;
      y2s = y1s;
      y1s = y1;

      const y2 =
        highPass.b0 * y1 +
        highPass.b1 * x1h +
        highPass.b2 * x2h -
        highPass.a1 * y1h -
        highPass.a2 * y2h;
      x2h = x1h;
      x1h = y1;
      y2h = y1h;
      y1h = y2;

      sqSamples[i] = y2 * y2;
    }

    for (let b = 0; b < blockCount; b++) {
      const bStart = b * hopSize;
      const bEnd = Math.min(maxSamples, bStart + blockSize);
      let sum = 0;
      for (let i = bStart; i < bEnd; i++) {
        sum += sqSamples[i];
      }
      blockPowerSums[b] += sum / Math.max(1, bEnd - bStart);
    }
  }

  // ITU-R BS.1770 gating stage 1: absolute gate at -70 LUFS
  const absGateLinear = Math.pow(10, (-70 + 0.691) / 10);
  let ungatedSum = 0;
  let ungatedCount = 0;
  for (let b = 0; b < blockCount; b++) {
    if (blockPowerSums[b] > absGateLinear) {
      ungatedSum += blockPowerSums[b];
      ungatedCount++;
    }
  }

  if (ungatedCount === 0) return SILENCE_LUFS_FLOOR;

  // Stage 2: relative gate at -10 LU below ungated loudness
  const relThreshold = (ungatedSum / ungatedCount) * Math.pow(10, -10 / 10);
  let gatedSum = 0;
  let gatedCount = 0;
  for (let b = 0; b < blockCount; b++) {
    if (blockPowerSums[b] >= relThreshold && blockPowerSums[b] > absGateLinear) {
      gatedSum += blockPowerSums[b];
      gatedCount++;
    }
  }

  const meanPower = gatedCount > 0 ? gatedSum / gatedCount : ungatedSum / ungatedCount;
  if (meanPower <= 1e-12) return SILENCE_LUFS_FLOOR;

  const lufs = -0.691 + 10 * Math.log10(meanPower);
  return Math.max(SILENCE_LUFS_FLOOR, Math.min(0, Math.round(lufs * 100) / 100));
}

const HARMONIC_SCORE_MAP: Record<
  HarmonicCompatibility['score'],
  { compatible: boolean; relationship: CamelotRelationship; score: number }
> = {
  perfect: { compatible: true, relationship: 'exact', score: 100 },
  energy_shift: { compatible: true, relationship: 'adjacent', score: 85 },
  mood_shift: { compatible: true, relationship: 'relative', score: 80 },
  clash: { compatible: false, relationship: 'clash', score: -40 },
};

/**
 * Evaluates harmonic compatibility between two Camelot Wheel keys (e.g. '8A' vs '9A' or '8B').
 */
export function getCamelotCompatibility(
  keyA?: string,
  keyB?: string
): CamelotCompatibilityResult {
  if (!keyA || !keyB) {
    return {
      compatible: false,
      relationship: 'unknown',
      score: 0,
    };
  }
  const detail = checkHarmonicCompatibility(keyA, keyB);
  const mapped = HARMONIC_SCORE_MAP[detail.score];
  return {
    compatible: mapped.compatible,
    relationship: mapped.relationship,
    score: mapped.score,
    detail,
  };
}

/**
 * Analyzes an in-memory decoded AudioBuffer for BPM, Camelot Key, and LUFS,
 * caching the result in memory and Dexie `acousticMetrics`.
 */
export async function analyzeAudioBuffer(
  trackId: string,
  audioBuffer: AudioBuffer
): Promise<AcousticAnalysisResult> {
  const cachedMem = memoryCache.get(trackId);
  if (cachedMem) return cachedMem;

  const existingPromise = inFlightAnalysis.get(trackId);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<AcousticAnalysisResult> => {
    const existingDb = await getAcousticMetricFromDexie(trackId);
    if (existingDb) {
      cacheInMemory(existingDb);
      return existingDb;
    }

    const bpm = detectBpmFromAudioBuffer(audioBuffer);
    const { camelot, keyName } = detectKeyFromAudioBuffer(audioBuffer);
    const lufs = estimateLufsFromAudioBuffer(audioBuffer);

    const record: AcousticAnalysisResult = {
      trackId,
      bpm,
      camelotKey: camelot,
      keyLabel: keyName,
      lufs,
      analyzedAt: Date.now(),
    };

    cacheInMemory(record);
    await saveAcousticMetricToDexie(record);
    return record;
  })().finally(() => {
    inFlightAnalysis.delete(trackId);
  });

  inFlightAnalysis.set(trackId, task);
  return task;
}

export async function getCachedAcousticMetrics(
  trackId: string
): Promise<AcousticAnalysisResult | null> {
  if (!trackId) return null;
  const mem = memoryCache.get(trackId);
  if (mem) return mem;
  const dbRecord = await getAcousticMetricFromDexie(trackId);
  if (dbRecord) {
    cacheInMemory(dbRecord);
    return dbRecord;
  }
  return null;
}

export async function hydrateTrackAcousticMetrics(track: Track): Promise<Track> {
  const cached = await getCachedAcousticMetrics(track.id);
  if (!cached) return track;
  return {
    ...track,
    bpm: track.bpm ?? cached.bpm,
    key: track.key ?? cached.camelotKey,
    camelotKey: track.camelotKey ?? track.key ?? cached.camelotKey,
    keyLabel: track.keyLabel ?? cached.keyLabel,
    lufs: track.lufs ?? cached.lufs,
  };
}

/**
 * Schedules non-blocking background acoustic analysis strictly from an already-decoded AudioBuffer.
 * Never fetches streams or triggers Web Audio decode when running in Direct Native Mobile Mode.
 */
export function scheduleBackgroundAnalysis(
  track: Track | null | undefined,
  audioBuffer?: AudioBuffer | null,
  onResolved?: (metrics: AcousticAnalysisResult) => void
): void {
  if (!track?.id) return;

  // Fast path: if metadata is already cached in memory or Dexie, resolve without decoding
  const runIdle = (fn: () => void) => {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback(
        fn,
        { timeout: 1500 }
      );
    } else {
      setTimeout(fn, 0);
    }
  };

  runIdle(() => {
    void (async () => {
      try {
        const cached = await getCachedAcousticMetrics(track.id);
        if (cached) {
          onResolved?.(cached);
          return;
        }

        // Strict boundary: never force decodeAudioData in Direct Native Mobile Mode unless buffer already supplied
        if (isDirectNativeAudioMode() && !audioBuffer) {
          return;
        }

        if (!audioBuffer) return;

        const analyzed = await analyzeAudioBuffer(track.id, audioBuffer);
        onResolved?.(analyzed);
      } catch {
        // Non-fatal background analysis
      }
    })();
  });
}
