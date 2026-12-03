import type { Track } from '../types';
import { getAudioFileFromStorage } from './storageManager';

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitRecord {
  failures: number;
  state: CircuitState;
  openedAt: number;
  halfOpenProbeInFlight: boolean;
}

export interface StreamBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
}

/**
 * Lightweight per-source / per-track Circuit Breaker stopping rapid retry/skip storms
 * on weak cellular/Bluetooth networks while resetting cleanly on recovery or manual tap.
 */
export class StreamCircuitBreaker {
  private readonly records = new Map<string, CircuitRecord>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options: StreamBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 2;
    this.cooldownMs = options.cooldownMs ?? 30_000;
  }

  public getState(key: string, now = Date.now()): CircuitState {
    const rec = this.records.get(key);
    if (!rec) return 'closed';
    if (rec.state === 'open') {
      if (now - rec.openedAt >= this.cooldownMs) {
        rec.state = 'half-open';
        rec.halfOpenProbeInFlight = false;
      }
    }
    return rec.state;
  }

  public canAttempt(key: string, now = Date.now()): boolean {
    const state = this.getState(key, now);
    if (state === 'closed') return true;
    if (state === 'open') return false;
    const rec = this.records.get(key);
    if (!rec || rec.halfOpenProbeInFlight) return false;
    rec.halfOpenProbeInFlight = true;
    return true;
  }

  public recordFailure(key: string, now = Date.now()): CircuitState {
    const prev = this.records.get(key) || {
      failures: 0,
      state: 'closed' as CircuitState,
      openedAt: 0,
      halfOpenProbeInFlight: false,
    };

    const failures = prev.failures + 1;
    const shouldOpen = prev.state === 'half-open' || failures >= this.failureThreshold;
    const next: CircuitRecord = {
      failures,
      state: shouldOpen ? 'open' : 'closed',
      openedAt: shouldOpen ? now : prev.openedAt,
      halfOpenProbeInFlight: false,
    };
    this.records.set(key, next);
    return next.state;
  }

  public recordSuccess(key: string): void {
    this.records.delete(key);
  }

  public reset(key: string): void {
    this.records.delete(key);
  }

  public resetTrack(trackId: string): void {
    const prefix = `${trackId}:`;
    for (const key of Array.from(this.records.keys())) {
      if (key === trackId || key.startsWith(prefix)) {
        this.records.delete(key);
      }
    }
  }

  public clearAll(): void {
    this.records.clear();
  }
}

export const streamCircuitBreaker = new StreamCircuitBreaker({
  failureThreshold: 2,
  cooldownMs: 30_000,
});

export function buildSourceCircuitKey(trackId: string, sourceTag: string): string {
  return `${trackId}:${sourceTag}`;
}

export function computeRetryBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(8000, 1500 * Math.pow(2, safeAttempt - 1));
}

export type ResilientSourceTier = 'dexie-offline' | 'primary-url' | 'fallback-preview';

export interface ResilientResolutionResult {
  url: string | null;
  tier: ResilientSourceTier | null;
  fallbackUsed: boolean;
  blob?: Blob;
  blockedByCircuit: boolean;
}

/**
 * Offline-First & Multi-Source Fallback Priority:
 * 1. Verified local memory File/Blob or Dexie `audioBlobs` cache when downloaded
 * 2. Primary track `audioUrl` (if not circuit-broken)
 * 3. Secondary `previewUrl` fallback (if primary is circuit-broken or missing)
 */
export async function resolveOfflineFirstTrackSource(
  track: Track,
  breaker: StreamCircuitBreaker = streamCircuitBreaker
): Promise<ResilientResolutionResult> {
  if (!track) {
    return { url: null, tier: null, fallbackUsed: false, blockedByCircuit: false };
  }

  // Tier 1: Direct in-memory local file/blob or Dexie cached blob
  if (track.blob) {
    return {
      url: typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(track.blob) : 'blob:memory',
      tier: 'dexie-offline',
      fallbackUsed: false,
      blob: track.blob,
      blockedByCircuit: false,
    };
  }
  if (track.file) {
    return {
      url: typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(track.file) : 'blob:file',
      tier: 'dexie-offline',
      fallbackUsed: false,
      blob: track.file,
      blockedByCircuit: false,
    };
  }

  try {
    let cachedBlob = await getAudioFileFromStorage(track.id);
    if (!cachedBlob && track.trackNumber) {
      cachedBlob = await getAudioFileFromStorage(`track_catalog_${track.trackNumber}`);
    }
    if (cachedBlob) {
      return {
        url: typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(cachedBlob) : 'blob:dexie',
        tier: 'dexie-offline',
        fallbackUsed: false,
        blob: cachedBlob,
        blockedByCircuit: false,
      };
    }
  } catch {
    // Dexie lookup non-fatal; continue to online tiers
  }

  // Tier 2: Primary CDN / cloud URL (respect circuit breaker)
  const primaryKey = buildSourceCircuitKey(track.id, 'primary');
  const primaryUrl = track.audioUrl?.trim();
  let primaryBlocked = false;
  if (primaryUrl && !primaryUrl.startsWith('/api/stream')) {
    if (breaker.canAttempt(primaryKey)) {
      return {
        url: primaryUrl,
        tier: 'primary-url',
        fallbackUsed: false,
        blockedByCircuit: false,
      };
    }
    primaryBlocked = true;
  }

  // Tier 3: Configured fallback preview URL if primary unavailable or circuit-broken
  const fallbackKey = buildSourceCircuitKey(track.id, 'preview');
  const previewUrl = track.previewUrl?.trim();
  if (previewUrl && breaker.canAttempt(fallbackKey)) {
    return {
      url: previewUrl,
      tier: 'fallback-preview',
      fallbackUsed: true,
      blockedByCircuit: primaryBlocked,
    };
  }

  return {
    url: null,
    tier: null,
    fallbackUsed: false,
    blockedByCircuit: primaryBlocked,
  };
}
