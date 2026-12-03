import { Track } from '../types';
import { splitArtists } from './catalogSelectors';
import { getCamelotCompatibility } from '../services/audioAnalysisService';
import { buildAuraFlowMix } from '../services/recommendationEngine';
import { buildSourceCircuitKey, streamCircuitBreaker } from '../services/streamResilience';

export interface DailyMix {
  id: string; // 'daily-mix-1' to 'daily-mix-5'
  title: string; // 'ميكس يومي 1'
  subtitle: string; // 'The Weeknd، Drake، Post Malone والمزيد'
  badge: string;
  collageCovers: string[]; // 4 artwork URLs
  accentGradient: string;
  tracks: Track[];
  genre?: string;
}

export interface SmartMix {
  id: string; // 'aura-flow', 'daily-mix-1'..'daily-mix-5', 'on-repeat', 'rediscover'
  title: string;
  subtitle: string;
  badge: string;
  reasonTag?: string;
  isAuraFlow?: boolean;
  collageCovers: string[];
  accentGradient: string;
  tracks: Track[];
  genre?: string;
}

/**
 * Returns a stable daily seed number based on current UTC/local day (YYYY-MM-DD).
 * Ensures all daily mixes remain locked all day and refresh smoothly at midnight.
 */
export function getDailySeedString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function getDailySeed(): number {
  const dateStr = getDailySeedString();
  let hash = 0;
  for (let i = 0; i < dateStr.length; i++) {
    hash = (hash << 5) - hash + dateStr.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 123456789;
}

/**
 * Fast seeded PRNG (Mulberry32).
 */
function createRng(seed: number) {
  let s = seed;
  return function () {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded shuffle algorithm for reproducible daily randomness.
 */
export function seededShuffle<T>(array: T[], seed: number = getDailySeed()): T[] {
  const rng = createRng(seed);
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Prevents two consecutive songs by the same artist.
 */
export function balanceTracksByArtist(tracks: Track[]): Track[] {
  if (tracks.length <= 2) return tracks;
  const result: Track[] = [];
  const remaining = [...tracks];

  let lastArtist = '';
  while (remaining.length > 0) {
    const nextIdx = remaining.findIndex(
      (t) => (t.artist || '').trim().toLowerCase() !== lastArtist
    );

    if (nextIdx !== -1) {
      const chosen = remaining.splice(nextIdx, 1)[0];
      result.push(chosen);
      lastArtist = (chosen.artist || '').trim().toLowerCase();
    } else {
      // All remaining tracks are by the same artist, append the rest
      result.push(...remaining);
      break;
    }
  }

  return result;
}

/**
 * Extracts up to 4 unique artwork URLs for Spotify-style 2x2 collage covers.
 */
export function extractCollageCovers(tracks: Track[]): string[] {
  const seen = new Set<string>();
  const covers: string[] = [];
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const url = t.artworkUrl || t.coverUrl;
    if (url && !seen.has(url) && url !== './logo.svg') {
      seen.add(url);
      covers.push(url);
      if (covers.length === 4) break;
    }
  }

  // Fallbacks if fewer than 4 unique covers
  while (covers.length < 4) {
    covers.push(covers[0] || './logo.svg');
  }
  return covers;
}

/**
 * Formats a clean list of top 3 artists in the mix: "The Weeknd، Drake، Post Malone والمزيد"
 */
export function formatProminentArtistsSubtitle(tracks: Track[], isArabic: boolean = true): string {
  const counts = new Map<string, number>();
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const names = splitArtists(t.artist);
    const valid = names.length > 0 ? names : (t.artist ? [t.artist] : []);
    for (const n of valid) {
      counts.set(n, (counts.get(n) || 0) + 1);
    }
  }

  const sorted = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map((e) => e[0]);

  const top3 = sorted.slice(0, 3);
  if (top3.length === 0) return isArabic ? 'مجموعة من أغانيك المفضلة' : 'Curated music for you';
  if (top3.length === 1) return top3[0];
  if (top3.length === 2) return `${top3[0]}، ${top3[1]}`;
  return isArabic ? `${top3[0]}، ${top3[1]}، ${top3[2]} والمزيد` : `${top3[0]}, ${top3[1]}, ${top3[2]} and more`;
}

// 5 Core Daily Mix Configurations mapped to catalog genres
const DAILY_MIX_CONFIGS = [
  {
    id: 'daily-mix-1',
    num: 1,
    genre: 'Pop',
    keywords: ['pop'],
    gradient: 'from-[#5F2468] via-[#220B26] to-[#121212]',
  },
  {
    id: 'daily-mix-2',
    num: 2,
    genre: 'Hip-Hop & Trap',
    keywords: ['hip', 'rap', 'trap'],
    gradient: 'from-[#8C3A00] via-[#2D1200] to-[#121212]',
  },
  {
    id: 'daily-mix-3',
    num: 3,
    genre: 'R&B & Soul',
    keywords: ['r&b', 'soul'],
    gradient: 'from-[#581896] via-[#1E0536] to-[#121212]',
  },
  {
    id: 'daily-mix-4',
    num: 4,
    genre: 'EDM & Dance',
    keywords: ['edm', 'dance', 'house', 'techno', 'electronic'],
    gradient: 'from-[#005E4D] via-[#00221B] to-[#121212]',
  },
  {
    id: 'daily-mix-5',
    num: 5,
    genre: 'Rock & Alternative',
    keywords: ['rock', 'alternative', 'indie', 'metal'],
    gradient: 'from-[#6E141C] via-[#260508] to-[#121212]',
  },
  {
    id: 'daily-mix-6',
    num: 6,
    genre: 'Arabic & Tarab',
    keywords: ['arabic', 'tarab', 'khaleeji', 'عربي', 'طرب'],
    gradient: 'from-[#0E5A6D] via-[#06242D] to-[#121212]',
  },
];

// In-Memory Cache for Daily Mixes
let cachedDailySeed = '';
let cachedTracksRef: Track[] | null = null;
let cachedDailyMixes: DailyMix[] | null = null;
let cachedOnRepeat: SmartMix | null = null;
let cachedRediscover: SmartMix | null = null;

/**
 * Generates the 5 Spotify Daily Mixes based on the user's catalog and listening habits.
 */
export function generateDailyMixes(
  tracks: Track[],
  favorites: string[] = [],
  playStats: Record<string, { playCount: number; lastPlayedAt: number }> = {}
): DailyMix[] {
  const seedStr = getDailySeedString();
  const seedNum = getDailySeed();

  if (cachedDailySeed === seedStr && cachedTracksRef === tracks && cachedDailyMixes) {
    return cachedDailyMixes;
  }

  const favSet = new Set(favorites);
  const mixes: DailyMix[] = [];

  for (let idx = 0; idx < DAILY_MIX_CONFIGS.length; idx++) {
    const config = DAILY_MIX_CONFIGS[idx];
    const mixSeed = seedNum + idx * 7919;

    // Filter tracks matching this genre's keywords
    const matchingTracks = tracks.filter((t) => {
      if (!t.genre) return false;
      const g = t.genre.toLowerCase();
      return config.keywords.some((kw) => g.includes(kw));
    });

    const pool = matchingTracks.length >= 10 ? matchingTracks : tracks;

    // Divide pool into: User Loved (favorite or played) & Catalog Discovery
    const lovedTracks: Track[] = [];
    const discoveryTracks: Track[] = [];

    for (let i = 0; i < pool.length; i++) {
      const t = pool[i];
      const isFav = favSet.has(t.id);
      const playCount = playStats[t.id]?.playCount || 0;
      if (isFav || playCount > 0) {
        lovedTracks.push(t);
      } else {
        discoveryTracks.push(t);
      }
    }

    // Seeded shuffle both sub-pools
    const shuffledLoved = seededShuffle(lovedTracks, mixSeed);
    const shuffledDiscovery = seededShuffle(discoveryTracks, mixSeed + 13);

    // Blend: up to 12 loved tracks + up to 18 discovery tracks (total 25-30)
    const combined: Track[] = [];
    const targetLoved = Math.min(12, shuffledLoved.length);
    const targetDiscovery = Math.min(30 - targetLoved, shuffledDiscovery.length);

    combined.push(...shuffledLoved.slice(0, targetLoved));
    combined.push(...shuffledDiscovery.slice(0, targetDiscovery));

    // If still short, backfill with remaining from pool
    if (combined.length < 25) {
      const existingIds = new Set(combined.map((t) => t.id));
      for (const t of pool) {
        if (!existingIds.has(t.id)) {
          combined.push(t);
          if (combined.length >= 25) break;
        }
      }
    }

    // Re-shuffle combined with artist anti-consecutive distribution
    const distributed = balanceTracksByArtist(seededShuffle(combined, mixSeed + 97));
    const finalTracks = distributed.slice(0, 30);

    mixes.push({
      id: config.id,
      title: `ميكس يومي ${config.num}`,
      subtitle: formatProminentArtistsSubtitle(finalTracks),
      badge: 'ميكس يومي',
      collageCovers: extractCollageCovers(finalTracks),
      accentGradient: config.gradient,
      tracks: finalTracks,
      genre: config.genre,
    });
  }

  cachedDailySeed = seedStr;
  cachedTracksRef = tracks;
  cachedDailyMixes = mixes;

  return mixes;
}

/**
 * Generates the "On Repeat" (الأكثر تكراراً) Mix based on actual playCount and recency.
 */
export function generateOnRepeatMix(
  tracks: Track[],
  playStats: Record<string, { playCount: number; lastPlayedAt: number }> = {},
  favorites: string[] = [],
  history: Track[] = []
): SmartMix {
  const seedStr = getDailySeedString();
  if (cachedDailySeed === seedStr && cachedTracksRef === tracks && cachedOnRepeat) {
    return cachedOnRepeat;
  }

  // Rank tracks by playCount descending
  const played = tracks
    .filter((t) => (playStats[t.id]?.playCount || 0) > 0)
    .sort((a, b) => {
      const countA = playStats[a.id]?.playCount || 0;
      const countB = playStats[b.id]?.playCount || 0;
      if (countB !== countA) return countB - countA;
      return (playStats[b.id]?.lastPlayedAt || 0) - (playStats[a.id]?.lastPlayedAt || 0);
    });

  const selectedIds = new Set<string>();
  const result: Track[] = [];

  for (const t of played) {
    result.push(t);
    selectedIds.add(t.id);
    if (result.length >= 25) break;
  }

  // Fallback: If user is new and has fewer than 25 played tracks, backfill with favorites & history
  if (result.length < 25) {
    const favSet = new Set(favorites);
    for (const t of tracks) {
      if (favSet.has(t.id) && !selectedIds.has(t.id)) {
        result.push(t);
        selectedIds.add(t.id);
        if (result.length >= 25) break;
      }
    }
  }

  if (result.length < 25) {
    for (const t of history) {
      if (!selectedIds.has(t.id)) {
        result.push(t);
        selectedIds.add(t.id);
        if (result.length >= 25) break;
      }
    }
  }

  if (result.length < 25) {
    const seed = getDailySeed();
    const shuffledCatalog = seededShuffle(tracks, seed);
    for (const t of shuffledCatalog) {
      if (!selectedIds.has(t.id)) {
        result.push(t);
        selectedIds.add(t.id);
        if (result.length >= 25) break;
      }
    }
  }

  const finalTracks = balanceTracksByArtist(result.slice(0, 25));

  const mix: SmartMix = {
    id: 'on-repeat',
    title: 'الأكثر تكراراً',
    subtitle: formatProminentArtistsSubtitle(finalTracks),
    badge: 'مُعدّ خصيصاً لك',
    collageCovers: extractCollageCovers(finalTracks),
    accentGradient: 'from-[#0A4834] via-[#051C14] to-[#121212]',
    tracks: finalTracks,
  };

  cachedOnRepeat = mix;
  return mix;
}

/**
 * Generates the "Rediscover" (اكتشف من مكتبتك) Mix of 30 unplayed tracks from the 1,975 catalog.
 */
export function generateRediscoverMix(
  tracks: Track[],
  playStats: Record<string, { playCount: number; lastPlayedAt: number }> = {},
  history: Track[] = []
): SmartMix {
  const seedStr = getDailySeedString();
  if (cachedDailySeed === seedStr && cachedTracksRef === tracks && cachedRediscover) {
    return cachedRediscover;
  }

  const recentHistoryIds = new Set(history.slice(-50).map((t) => t.id));

  // Find tracks with 0 play count and not in recent history
  const unplayed = tracks.filter((t) => {
    const count = playStats[t.id]?.playCount || 0;
    return count === 0 && !recentHistoryIds.has(t.id);
  });

  const pool = unplayed.length >= 30 ? unplayed : tracks;
  const seed = getDailySeed() + 4321;
  const shuffled = seededShuffle(pool, seed);
  const balanced = balanceTracksByArtist(shuffled);
  const finalTracks = balanced.slice(0, 30);

  const mix: SmartMix = {
    id: 'rediscover',
    title: 'اكتشف من مكتبتك',
    subtitle: 'كنوز ومسارات مميزة لم تستمع إليها مؤخراً',
    badge: 'كنوز لم تكتشفها',
    collageCovers: extractCollageCovers(finalTracks),
    accentGradient: 'from-[#1E3048] via-[#0B1524] to-[#121212]',
    tracks: finalTracks,
  };

  cachedRediscover = mix;
  return mix;
}

/**
 * Generates the adaptive Aura Flow personalized mix driven by User Taste Profile,
 * Camelot harmonic affinity, time-of-day context, and anti-repeat / breaker guards.
 */
export function generateAuraFlowSmartMix(
  tracks: Track[],
  favorites: string[] = [],
  playStats: Record<string, { playCount: number; lastPlayedAt: number }> = {},
  history: Track[] = [],
  unavailableTrackIds: string[] = [],
  isRTL: boolean = true
): SmartMix {
  const flow = buildAuraFlowMix({
    tracks,
    favorites,
    playStatsMap: playStats,
    history,
    unavailableTrackIds,
    isCircuitOpenFn: (id) => !streamCircuitBreaker.canAttempt(buildSourceCircuitKey(id, 'primary')),
    isRTL,
    limit: 30,
  });

  const ordered = balanceTracksByArtist(flow.tracks);

  return {
    id: 'aura-flow',
    title: isRTL ? 'Aura Flow — تدفقك الشخصي' : 'Aura Flow — Personal Mix',
    subtitle: flow.reasonTag,
    badge: isRTL ? 'ميكس تكيّفي ذكي' : 'Adaptive Taste Flow',
    reasonTag: flow.reasonTag,
    isAuraFlow: true,
    collageCovers: extractCollageCovers(ordered),
    accentGradient: 'from-[#0E3A26] via-[#101820] to-[#121212]',
    tracks: ordered,
  };
}

/**
 * Retrieves a SmartMix by its ID ('aura-flow', 'daily-mix-1'..'daily-mix-5', 'on-repeat', 'rediscover').
 */
export function getSmartMixById(
  mixId: string | null | undefined,
  tracks: Track[],
  favorites: string[] = [],
  playStats: Record<string, { playCount: number; lastPlayedAt: number }> = {},
  history: Track[] = [],
  unavailableTrackIds: string[] = [],
  isRTL: boolean = true
): SmartMix | null {
  if (!mixId) return null;
  if (mixId === 'aura-flow') {
    return generateAuraFlowSmartMix(tracks, favorites, playStats, history, unavailableTrackIds, isRTL);
  }
  if (mixId === 'on-repeat') {
    return generateOnRepeatMix(tracks, playStats, favorites, history);
  }
  if (mixId === 'rediscover') {
    return generateRediscoverMix(tracks, playStats, history);
  }

  const dailyMixes = generateDailyMixes(tracks, favorites, playStats);
  const found = dailyMixes.find((m) => m.id === mixId);
  if (!found) return null;

  return {
    id: found.id,
    title: found.title,
    subtitle: found.subtitle,
    badge: 'مُعدّ خصيصاً لك',
    collageCovers: found.collageCovers,
    accentGradient: found.accentGradient,
    tracks: found.tracks,
    genre: found.genre,
  };
}

/**
 * Builds a cohesive 30-track Song Radio queue for a seed track.
 * Combines:
 * - The seed track itself
 * - Tracks by same artist or featuring artists (max 4)
 * - Tracks of the same genre
 * - Acoustically harmonious library tracks
 * Filters out recent history to eliminate repetitive loops.
 */
export function buildSongRadioQueue(
  seedTrack: Track,
  allTracks: Track[],
  recentHistoryIds: string[] = []
): Track[] {
  const result: Track[] = [seedTrack];
  const addedIds = new Set<string>([seedTrack.id]);
  const recentSet = new Set(recentHistoryIds.slice(-20));

  const seedArtists = splitArtists(seedTrack.artist).map((a) => a.toLowerCase());
  const seedGenre = (seedTrack.genre || '').toLowerCase().trim();

  // 1. Same artist tracks (up to 4 tracks)
  const sameArtistTracks = allTracks.filter((t) => {
    if (addedIds.has(t.id) || recentSet.has(t.id)) return false;
    const artists = splitArtists(t.artist).map((a) => a.toLowerCase());
    return artists.some((a) => seedArtists.includes(a));
  });

  const shuffledSameArtist = seededShuffle(sameArtistTracks, seedTrack.id.length * 17);
  for (const t of shuffledSameArtist.slice(0, 4)) {
    result.push(t);
    addedIds.add(t.id);
  }

  // 2. Same Genre tracks
  if (seedGenre) {
    const sameGenreTracks = allTracks.filter((t) => {
      if (addedIds.has(t.id) || recentSet.has(t.id)) return false;
      const g = (t.genre || '').toLowerCase().trim();
      return g === seedGenre || g.includes(seedGenre) || seedGenre.includes(g);
    });

    const shuffledGenre = seededShuffle(sameGenreTracks, seedTrack.id.length * 31);
    for (const t of shuffledGenre) {
      result.push(t);
      addedIds.add(t.id);
      if (result.length >= 26) break;
    }
  }

  // 3. Fallback: Complement with library tracks
  if (result.length < 30) {
    const otherTracks = allTracks.filter((t) => !addedIds.has(t.id));
    const shuffledOther = seededShuffle(otherTracks, seedTrack.id.length * 47);
    for (const t of shuffledOther) {
      result.push(t);
      addedIds.add(t.id);
      if (result.length >= 30) break;
    }
  }

  // Keep seedTrack at index 0, and balance the remaining 29 tracks
  const radioRest = balanceTracksByArtist(result.slice(1));
  return [seedTrack, ...radioRest].slice(0, 30);
}

/**
 * Intelligent Smart Autoplay resolver replacing raw Math.random().
 * Finds a harmonious, mood-matched track not recently heard and never repeating the same song title/remix.
 */
export function getSmartAutoplayTrack(
  currentTrack: Track,
  allTracks: Track[],
  recentHistoryIds: string[] = []
): Track | null {
  return getVibeMatchedNextTrack(currentTrack, allTracks, recentHistoryIds);
}

export type TrackVibe = 'hype' | 'chill' | 'rock' | 'arabic_chill' | 'arabic_hype' | 'upbeat_pop';
export type TrackEnergy = 'high' | 'medium' | 'chill';

export function normalizeBaseTitle(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat\.?|ft\.?|remix|version|edit|live|acoustic|instrumental|radio|deluxe|explicit|remaster(?:ed)?)\b/gi, ' ')
    .replace(/[-–—_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyTrackVibe(track: Track): { vibe: TrackVibe; energy: TrackEnergy } {
  const genre = (track.genre || '').toLowerCase();
  const category = (track.category || '').toLowerCase();
  const text = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${genre} ${category}`.toLowerCase();
  const hasArabic = /[\u0600-\u06FF]/.test(`${track.title || ''} ${track.artist || ''}`);

  if (hasArabic) {
    const arabicHypeRe = /(مهرجان|دبكه|دبكة|شعبي|راب|ويجز|تامر حسني|حماقي|عمرو دياب|روبي|club|remix|trap|hype|dance|party|فرح|حماس)/i;
    if (arabicHypeRe.test(text) || (track.bpm && track.bpm >= 115)) {
      return { vibe: 'arabic_hype', energy: 'high' };
    }
    return { vibe: 'arabic_chill', energy: 'chill' };
  }

  // Explicit BPM cues when available (e.g., local files analyzed by detector)
  if (typeof track.bpm === 'number' && track.bpm > 0) {
    if (track.bpm >= 122) return { vibe: 'hype', energy: 'high' };
    if (track.bpm <= 94) return { vibe: 'chill', energy: 'chill' };
  }

  const chillRe = /(r&b|soul|chill|melodic|lofi|lo-fi|ambient|acoustic|piano|ballad|sleep|slow|sad|rain|moon|night|stay|hello|someone like you|all of me|love yourself|adele|sam smith|frank ocean|billie eilish|lana del rey|hozier|daniel caesar|ed sheeran|john legend|the neighbourhood|sza)/i;
  const hypeRe = /(edm|dance|electronic|club|house|techno|dubstep|trap|hip-hop|hip hop|rap|urban|phonk|drill|workout|party|remix|dj|bass|power|pump|turn down|boom|levels|titanium|starships|right round|nicki minaj|flo rida|pitbull|david guetta|calvin harris|tiesto|martin garrix|skrillex|travis scott|eminem|50 cent|future|metro boomin|cardi b|post malone|kendrick)/i;
  const rockRe = /(rock|alternative|indie|metal|punk|grunge|queen|linkin park|coldplay|nirvana|arctic monkeys|metallica|imagine dragons|foo fighters|green day|red hot chili)/i;

  if (genre.includes('r&b') || category.includes('chill') || genre.includes('soul') || chillRe.test(text)) {
    return { vibe: 'chill', energy: 'chill' };
  }
  if (genre.includes('edm') || genre.includes('dance') || category.includes('electronic') || genre.includes('hip') || genre.includes('trap') || category.includes('rap') || hypeRe.test(text)) {
    return { vibe: 'hype', energy: 'high' };
  }
  if (genre.includes('rock') || category.includes('rock') || rockRe.test(text)) {
    return { vibe: 'rock', energy: 'medium' };
  }
  if (genre.includes('pop') || category.includes('global hits')) {
    return { vibe: 'upbeat_pop', energy: 'medium' };
  }

  return { vibe: 'upbeat_pop', energy: 'medium' };
}

export function getVibeLabel(vibe: TrackVibe, isRTL = true): string {
  switch (vibe) {
    case 'hype':
    case 'arabic_hype':
      return isRTL ? 'أجواء حماسية وإيقاع سريع' : 'High-Energy & Hype Vibe';
    case 'chill':
    case 'arabic_chill':
      return isRTL ? 'أجواء هادئة ورايقة' : 'Chill & Mellow Vibe';
    case 'rock':
      return isRTL ? 'أجواء روك وكلاسيك' : 'Rock & Alternative Vibe';
    default:
      return isRTL ? 'أجواء متناغمة' : 'Harmonious Pop Vibe';
  }
}

export function computeHarmonicScoreDelta(
  currentTrack: Track,
  candidate: Track
): number {
  let delta = 0;
  const keyA = currentTrack.camelotKey || currentTrack.key;
  const keyB = candidate.camelotKey || candidate.key;
  if (keyA && keyB) {
    const compat = getCamelotCompatibility(keyA, keyB);
    delta += compat.score * 0.45;
  }
  if (
    typeof currentTrack.bpm === 'number' &&
    currentTrack.bpm > 0 &&
    typeof candidate.bpm === 'number' &&
    candidate.bpm > 0
  ) {
    const bpmDiff = Math.abs(currentTrack.bpm - candidate.bpm);
    if (bpmDiff <= 6) delta += 28;
    else if (bpmDiff <= 14) delta += 12;
    else if (bpmDiff >= 35) delta -= 18;
  }
  return delta;
}

export function getVibeMatchedNextTrack(
  currentTrack: Track,
  allTracks: Track[],
  recentHistoryIds: string[] = [],
  options: { harmonicMixEnabled?: boolean } = {}
): Track | null {
  if (allTracks.length === 0) return null;

  const recentSet = new Set(recentHistoryIds.slice(-30));
  recentSet.add(currentTrack.id);
  const currentBaseTitle = normalizeBaseTitle(currentTrack.title);
  const currentArtists = new Set(splitArtists(currentTrack.artist).map((a) => a.toLowerCase()));
  const curProfile = classifyTrackVibe(currentTrack);
  const curGenre = (currentTrack.genre || '').toLowerCase().trim();
  const curCat = (currentTrack.category || '').toLowerCase().trim();

  const scored: Array<{ track: Track; score: number }> = [];

  for (let i = 0; i < allTracks.length; i++) {
    const candidate = allTracks[i];
    if (candidate.id === currentTrack.id) continue;

    // Never pick another version/remix with the same base title
    const candBaseTitle = normalizeBaseTitle(candidate.title);
    if (currentBaseTitle && candBaseTitle && (candBaseTitle === currentBaseTitle || (currentBaseTitle.length >= 5 && candBaseTitle.includes(currentBaseTitle)))) {
      continue;
    }

    let score = 0;
    const candProfile = classifyTrackVibe(candidate);

    if (candProfile.vibe === curProfile.vibe) {
      score += 70;
    } else if (candProfile.energy === curProfile.energy) {
      score += 35;
    } else if (
      (curProfile.energy === 'high' && candProfile.energy === 'chill') ||
      (curProfile.energy === 'chill' && candProfile.energy === 'high')
    ) {
      // Strongly avoid jumping from chill -> hype or hype -> chill
      score -= 80;
    }

    const candGenre = (candidate.genre || '').toLowerCase().trim();
    const candCat = (candidate.category || '').toLowerCase().trim();
    if (curGenre && candGenre && curGenre !== 'liked songs' && candGenre === curGenre) score += 20;
    if (curCat && candCat && curCat !== 'liked songs' && candCat === curCat) score += 20;

    // Freshness & artist variety
    if (recentSet.has(candidate.id)) score -= 65;
    const candArtists = splitArtists(candidate.artist).map((a) => a.toLowerCase());
    if (candArtists.some((a) => currentArtists.has(a))) score -= 22;

    if (candidate.file || candidate.blob || candidate.audioUrl) score += 40;
    if (options.harmonicMixEnabled) {
      score += computeHarmonicScoreDelta(currentTrack, candidate);
    }

    scored.push({ track: candidate, score });
  }

  if (scored.length === 0) {
    const fallbackPool = allTracks.filter((t) => t.id !== currentTrack.id);
    if (fallbackPool.length === 0) return null;
    return fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
  }

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  const nearTop = scored.filter((item) => item.score >= topScore - 18).slice(0, 12);
  const picked = nearTop[Math.floor(Math.random() * nearTop.length)] || scored[0];
  return picked.track;
}

/**
 * Builds a cohesive mood/vibe-matched AutoMix queue (used when playing from Search or single song).
 * Strictly excludes remixes/covers sharing the same song title as the searched song or duplicates.
 */
export function buildVibeQueue(
  seedTrack: Track,
  allTracks: Track[],
  recentHistoryIds: string[] = [],
  limit = 30
): Track[] {
  if (allTracks.length === 0) return [seedTrack];
  const seedProfile = classifyTrackVibe(seedTrack);
  const seedBaseTitle = normalizeBaseTitle(seedTrack.title);
  const recentSet = new Set(recentHistoryIds.slice(-25));
  const seedArtists = new Set(splitArtists(seedTrack.artist).map((a) => a.toLowerCase()));
  const seedGenre = (seedTrack.genre || '').toLowerCase().trim();

  const seenBaseTitles = new Set<string>();
  if (seedBaseTitle) seenBaseTitles.add(seedBaseTitle);

  const ranked: Array<{ track: Track; score: number }> = [];

  for (let i = 0; i < allTracks.length; i++) {
    const cand = allTracks[i];
    if (cand.id === seedTrack.id) continue;
    if (!cand.file && !cand.blob && !cand.audioUrl) continue;

    const baseTitle = normalizeBaseTitle(cand.title);
    if (baseTitle && (seenBaseTitles.has(baseTitle) || (seedBaseTitle.length >= 5 && baseTitle.includes(seedBaseTitle)))) {
      continue;
    }

    const candProfile = classifyTrackVibe(cand);
    let score = 0;

    if (candProfile.vibe === seedProfile.vibe) score += 75;
    else if (candProfile.energy === seedProfile.energy) score += 35;
    else if (
      (seedProfile.energy === 'high' && candProfile.energy === 'chill') ||
      (seedProfile.energy === 'chill' && candProfile.energy === 'high')
    ) {
      score -= 80;
    }

    if (seedGenre && seedGenre !== 'liked songs' && (cand.genre || '').toLowerCase().trim() === seedGenre) {
      score += 20;
    }
    if (recentSet.has(cand.id)) score -= 50;

    const candArtists = splitArtists(cand.artist).map((a) => a.toLowerCase());
    if (candArtists.some((a) => seedArtists.has(a))) score -= 12;

    if (baseTitle) seenBaseTitles.add(baseTitle);
    // Light deterministic jitter per seed so every search creates a varied vibe flow
    score += Math.random() * 14;
    ranked.push({ track: cand, score });
  }

  ranked.sort((a, b) => b.score - a.score);
  const picked = balanceTracksByArtist(ranked.slice(0, Math.max(limit - 1, 20)).map((r) => r.track));
  return [seedTrack, ...picked].slice(0, limit);
}
