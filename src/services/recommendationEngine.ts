import type { Track } from '../types';
import { splitArtists } from '../utils/catalogSelectors';
import { getCamelotCompatibility } from './audioAnalysisService';

export type TimeOfDayBucket = 'morning' | 'afternoon' | 'evening' | 'late_night';

export interface AcousticHint {
  bpm?: number;
  camelotKey?: string;
}

export interface TasteProfile {
  artistWeights: Map<string, number>;
  genreWeights: Map<string, number>;
  albumWeights: Map<string, number>;
  topArtists: string[];
  topGenres: string[];
  preferredBpm: { min: number; max: number; center: number } | null;
  preferredCamelotKeys: string[];
  timeOfDay: TimeOfDayBucket;
  totalSignals: number;
}

export interface AuraFlowInput {
  tracks: Track[];
  history?: Track[];
  playStatsMap?: Record<string, { playCount: number; lastPlayedAt: number }>;
  favorites?: string[];
  unavailableTrackIds?: string[];
  acousticMetricsMap?: Record<string, AcousticHint>;
  isCircuitOpenFn?: (trackId: string) => boolean;
  isRTL?: boolean;
  now?: number;
  limit?: number;
}

export interface AuraFlowResult {
  tracks: Track[];
  profile: TasteProfile;
  reasonTag: string;
  reasonTagEn: string;
  reasonTagAr: string;
  breakdown: {
    proven: number;
    adjacent: number;
    discovery: number;
  };
}

const MS_PER_DAY = 86_400_000;

export function getTimeOfDayBucket(date: Date = new Date()): TimeOfDayBucket {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'late_night';
}

function getTimeOfDayBpmRange(bucket: TimeOfDayBucket): { min: number; max: number; labelAr: string; labelEn: string } {
  switch (bucket) {
    case 'morning':
      return { min: 92, max: 122, labelAr: 'صباحك', labelEn: 'Morning Flow' };
    case 'afternoon':
      return { min: 110, max: 140, labelAr: 'نشاط النهار', labelEn: 'Afternoon Drive' };
    case 'evening':
      return { min: 95, max: 125, labelAr: 'أمسيتك', labelEn: 'Evening Flow' };
    case 'late_night':
      return { min: 68, max: 106, labelAr: 'سكون الليل', labelEn: 'Late Night Vibe' };
  }
}

function addWeight(map: Map<string, number>, key: string | undefined, weight: number): void {
  const clean = key?.trim().toLowerCase();
  if (!clean || clean === 'unknown artist' || clean === 'liked songs' || clean === 'single') return;
  map.set(clean, (map.get(clean) || 0) + weight);
}

/**
 * Computes a fast O(N + H) Adaptive Taste Profile driven by recency-decayed plays,
 * favorites boost, Dexie acoustic BPM/Camelot hints, and time-of-day context.
 */
export function computeUserTasteProfile(params: {
  tracks: Track[];
  history?: Track[];
  playStatsMap?: Record<string, { playCount: number; lastPlayedAt: number }>;
  favorites?: string[];
  acousticMetricsMap?: Record<string, AcousticHint>;
  now?: number;
}): TasteProfile {
  const {
    tracks,
    history = [],
    playStatsMap = {},
    favorites = [],
    acousticMetricsMap = {},
    now = Date.now(),
  } = params;

  const trackById = new Map<string, Track>();
  for (let i = 0; i < tracks.length; i++) {
    trackById.set(tracks[i].id, tracks[i]);
  }

  const favSet = new Set(favorites);
  const artistWeights = new Map<string, number>();
  const genreWeights = new Map<string, number>();
  const albumWeights = new Map<string, number>();
  const camelotWeights = new Map<string, number>();

  let bpmWeightedSum = 0;
  let bpmWeightTotal = 0;
  let totalSignals = 0;

  const accumulateTrackSignal = (track: Track, weight: number) => {
    if (weight <= 0) return;
    totalSignals++;
    const artists = splitArtists(track.artist);
    for (const a of artists) {
      addWeight(artistWeights, a, weight);
    }
    addWeight(genreWeights, track.genre || track.category, weight * 0.9);
    addWeight(albumWeights, track.album, weight * 0.45);

    const acoustic = acousticMetricsMap[track.id];
    const bpm = acoustic?.bpm ?? track.bpm;
    const key = acoustic?.camelotKey ?? track.camelotKey ?? track.key;

    if (typeof bpm === 'number' && bpm >= 50 && bpm <= 220) {
      bpmWeightedSum += bpm * weight;
      bpmWeightTotal += weight;
    }
    if (key) {
      const kClean = key.trim().toUpperCase();
      camelotWeights.set(kClean, (camelotWeights.get(kClean) || 0) + weight);
    }
  };

  // 1. Recency-decayed playStats
  for (const [trackId, stat] of Object.entries(playStatsMap)) {
    const trk = trackById.get(trackId);
    if (!trk || !stat || stat.playCount <= 0) continue;
    const ageDays = Math.max(0, (now - (stat.lastPlayedAt || now)) / MS_PER_DAY);
    const decay = Math.exp(-ageDays / 14);
    const weight = Math.min(12, stat.playCount) * (0.35 + 1.4 * decay);
    accumulateTrackSignal(trk, weight);
  }

  // 2. Explicit favorites boost
  for (const favId of favSet) {
    const trk = trackById.get(favId);
    if (trk) {
      accumulateTrackSignal(trk, 3.5);
    }
  }

  // 3. Recent listening history order (gentle recency ramp)
  for (let i = 0; i < Math.min(history.length, 40); i++) {
    const h = history[i];
    const rankWeight = 1.6 / (1 + i * 0.14);
    accumulateTrackSignal(h, rankWeight);
  }

  const topArtists = Array.from(artistWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map((e) => e[0]);

  const topGenres = Array.from(genreWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map((e) => e[0]);

  const preferredCamelotKeys = Array.from(camelotWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map((e) => e[0]);

  const preferredBpm =
    bpmWeightTotal > 0
      ? (() => {
          const center = Math.round(bpmWeightedSum / bpmWeightTotal);
          return { min: Math.max(60, center - 16), max: Math.min(200, center + 16), center };
        })()
      : null;

  return {
    artistWeights,
    genreWeights,
    albumWeights,
    topArtists,
    topGenres,
    preferredBpm,
    preferredCamelotKeys,
    timeOfDay: getTimeOfDayBucket(new Date(now)),
    totalSignals,
  };
}

/**
 * Generates an adaptive Aura Flow mix blending:
 * - ~40% proven high-affinity favorites / top artists
 * - ~35% adjacent genre & album matches
 * - ~25% harmonically compatible discovery tracks
 * Excludes recently played, unavailable, and circuit-broken tracks.
 */
export function buildAuraFlowMix(input: AuraFlowInput): AuraFlowResult {
  const {
    tracks,
    history = [],
    playStatsMap = {},
    favorites = [],
    unavailableTrackIds = [],
    acousticMetricsMap = {},
    isCircuitOpenFn,
    isRTL = true,
    now = Date.now(),
    limit = 30,
  } = input;

  const profile = computeUserTasteProfile({
    tracks,
    history,
    playStatsMap,
    favorites,
    acousticMetricsMap,
    now,
  });

  const timeProfile = getTimeOfDayBpmRange(profile.timeOfDay);
  const favSet = new Set(favorites);
  const recentSet = new Set(history.slice(0, 25).map((t) => t.id));
  const unavailableSet = new Set(unavailableTrackIds);
  const anchorKey = profile.preferredCamelotKeys[0];

  const provenBucket: Array<{ track: Track; score: number }> = [];
  const adjacentBucket: Array<{ track: Track; score: number }> = [];
  const discoveryBucket: Array<{ track: Track; score: number }> = [];

  for (let i = 0; i < tracks.length; i++) {
    const trk = tracks[i];
    if (trk.unavailable || trk.isCorrupted || unavailableSet.has(trk.id)) continue;
    if (isCircuitOpenFn?.(trk.id)) continue;
    if (recentSet.has(trk.id)) continue;

    const artists = splitArtists(trk.artist).map((a) => a.toLowerCase());
    let artistScore = 0;
    for (const a of artists) {
      artistScore = Math.max(artistScore, profile.artistWeights.get(a) || 0);
    }

    const genreKey = (trk.genre || trk.category || '').trim().toLowerCase();
    const genreScore = profile.genreWeights.get(genreKey) || 0;
    const albumScore = profile.albumWeights.get((trk.album || '').trim().toLowerCase()) || 0;
    const isFav = favSet.has(trk.id);
    const playCount = playStatsMap[trk.id]?.playCount || 0;

    // Acoustic & time-of-day compatibility boost
    const acoustic = acousticMetricsMap[trk.id];
    const trkBpm = acoustic?.bpm ?? trk.bpm;
    const trkKey = acoustic?.camelotKey ?? trk.camelotKey ?? trk.key;

    let harmonicBonus = 0;
    if (anchorKey && trkKey) {
      const compat = getCamelotCompatibility(anchorKey, trkKey);
      harmonicBonus += compat.score * 0.2;
    }

    let bpmBonus = 0;
    if (typeof trkBpm === 'number' && trkBpm > 0) {
      if (profile.preferredBpm && trkBpm >= profile.preferredBpm.min && trkBpm <= profile.preferredBpm.max) {
        bpmBonus += 14;
      }
      if (trkBpm >= timeProfile.min && trkBpm <= timeProfile.max) {
        bpmBonus += 10;
      }
    }

    const playableBonus = trk.file || trk.blob || trk.audioUrl ? 12 : 0;

    if (isFav || artistScore >= 2.0 || playCount >= 2) {
      const score = (isFav ? 40 : 0) + artistScore * 8 + playCount * 3 + harmonicBonus + bpmBonus + playableBonus;
      provenBucket.push({ track: trk, score });
    } else if (genreScore > 0 || albumScore > 0 || artistScore > 0) {
      const score = genreScore * 6 + albumScore * 5 + artistScore * 6 + harmonicBonus + bpmBonus + playableBonus;
      adjacentBucket.push({ track: trk, score });
    } else {
      const score = harmonicBonus * 1.4 + bpmBonus + playableBonus + (trk.artworkUrl ? 2 : 0);
      discoveryBucket.push({ track: trk, score });
    }
  }

  provenBucket.sort((a, b) => b.score - a.score);
  adjacentBucket.sort((a, b) => b.score - a.score);
  discoveryBucket.sort((a, b) => b.score - a.score);

  const targetProven = Math.round(limit * 0.4);
  const targetAdjacent = Math.round(limit * 0.35);
  const targetDiscovery = Math.max(0, limit - targetProven - targetAdjacent);

  const selected: Track[] = [];
  const selectedIds = new Set<string>();
  let provenCount = 0;
  let adjacentCount = 0;
  let discoveryCount = 0;

  const takeFrom = (
    bucket: Array<{ track: Track; score: number }>,
    maxCount: number,
    onTake: () => void
  ) => {
    let taken = 0;
    for (let i = 0; i < bucket.length && taken < maxCount && selected.length < limit; i++) {
      const t = bucket[i].track;
      if (selectedIds.has(t.id)) continue;
      selectedIds.add(t.id);
      selected.push(t);
      taken++;
      onTake();
    }
  };

  takeFrom(provenBucket, targetProven, () => provenCount++);
  takeFrom(adjacentBucket, targetAdjacent, () => adjacentCount++);
  takeFrom(discoveryBucket, targetDiscovery, () => discoveryCount++);

  // Backfill any shortfall cleanly across remaining buckets without relaxing exclusions
  if (selected.length < limit) {
    takeFrom(adjacentBucket, limit - selected.length, () => adjacentCount++);
  }
  if (selected.length < limit) {
    takeFrom(provenBucket, limit - selected.length, () => provenCount++);
  }
  if (selected.length < limit) {
    takeFrom(discoveryBucket, limit - selected.length, () => discoveryCount++);
  }

  const primaryArtistLabel = tracks.find((t) =>
    profile.topArtists[0] && t.artist?.toLowerCase().includes(profile.topArtists[0])
  )?.artist;

  const reasonTagAr = primaryArtistLabel
    ? `${timeProfile.labelAr} على ذوقك · مستوحى من ${primaryArtistLabel.split(/[,،]/)[0].trim()}`
    : `${timeProfile.labelAr} · تدرج هارموني متناغم`;

  const reasonTagEn = primaryArtistLabel
    ? `${timeProfile.labelEn} · Inspired by ${primaryArtistLabel.split(/[,،]/)[0].trim()}`
    : `${timeProfile.labelEn} · Harmonic Discovery`;

  return {
    tracks: selected,
    profile,
    reasonTag: isRTL ? reasonTagAr : reasonTagEn,
    reasonTagAr,
    reasonTagEn,
    breakdown: {
      proven: provenCount,
      adjacent: adjacentCount,
      discovery: discoveryCount,
    },
  };
}
