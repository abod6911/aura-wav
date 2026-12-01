import { Track, LyricLine } from '../types';
import { parseLRC } from './lyricsParser';
import { getLyricsFromDexie, saveLyricsToDexie } from '../db/dexieDB';

/**
 * Clean track title and artist from track numbers, "(feat. X)", "[Remastered]", and Arabic diacritics.
 */
function cleanSearchQuery(text: string): string {
  return (text || '')
    .replace(/^\d+\s*[-_.]\s*/, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s*[([](?:feat|ft|with|remastered|bonus|version|explicit|radio edit|slowed|sped up|remix|official|audio|video).*?[)\]]/gi, '')
    .replace(/\s*[-–]\s*(?:remastered|bonus track|radio edit|single version|explicit).*$/gi, '')
    .replace(/\b(?:feat\.?|ft\.?)\s+.*$/i, '')
    .replace(/[^\w\s\u0600-\u06FF']/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function primaryArtistOnly(artist: string): string {
  return cleanSearchQuery(artist.split(/,|&|\band\b|\bfeat\b|\bft\b/i)[0] || artist);
}

function scoreLyricCandidate(item: any, cleanTitle: string, cleanArtist: string, duration?: number): number {
  if (!item) return -1;
  let score = 0;
  if (item.syncedLyrics) score += 100;
  else if (item.plainLyrics) score += 10;
  else return -1;

  const itemTitle = cleanSearchQuery(item.trackName || item.name || '').toLowerCase();
  const itemArtist = cleanSearchQuery(item.artistName || '').toLowerCase();
  const targetTitle = cleanTitle.toLowerCase();
  const targetArtist = cleanArtist.toLowerCase();

  if (itemTitle === targetTitle) score += 40;
  else if (itemTitle.includes(targetTitle) || targetTitle.includes(itemTitle)) score += 20;

  if (itemArtist === targetArtist) score += 30;
  else if (itemArtist.includes(targetArtist) || targetArtist.includes(itemArtist)) score += 15;

  if (duration && duration > 0 && item.duration) {
    const diff = Math.abs(Number(item.duration) - duration);
    if (diff <= 2) score += 25;
    else if (diff <= 5) score += 15;
    else if (diff <= 10) score += 5;
    else if (diff > 25) score -= 25;
  }

  return score;
}

export interface SyncedLyricsResult {
  syncedLyrics: LyricLine[];
  plainLyrics?: string;
  rawLrc?: string;
  source: 'local' | 'cache' | 'lrclib';
}

/**
 * Multi-tier Automated Lyrics Service
 * Priority:
 * 1. Track object's embedded syncedLyrics or .lrc string
 * 2. Dexie.js offline cached .lrc record
 * 3. LRCLIB exact + scored fuzzy search with automatic Dexie offline caching
 */
export async function getTrackLyrics(track: Track): Promise<SyncedLyricsResult | null> {
  if (!track) return null;

  // Tier 1: Check track object directly
  if (track.syncedLyrics && track.syncedLyrics.length > 0) {
    return {
      syncedLyrics: track.syncedLyrics,
      plainLyrics: track.lyrics,
      source: 'local',
    };
  }

  if (track.lyrics && /\[\d{2}:\d{2}/.test(track.lyrics)) {
    const parsed = parseLRC(track.lyrics);
    if (parsed.length > 0) {
      return {
        syncedLyrics: parsed,
        rawLrc: track.lyrics,
        source: 'local',
      };
    }
  }

  // Tier 2: Check Dexie.js offline persistent cache
  try {
    const cachedLrc = await getLyricsFromDexie(track.id);
    if (cachedLrc) {
      const parsed = parseLRC(cachedLrc);
      if (parsed.length > 0) {
        return {
          syncedLyrics: parsed,
          rawLrc: cachedLrc,
          source: 'cache',
        };
      }
    }
  } catch (err) {
    console.warn('[LyricsService] Dexie cache lookup notice:', err);
  }

  // Tier 3: Query LRCLIB API (exact get -> scored search)
  try {
    const cleanTitle = cleanSearchQuery(track.title);
    const cleanArtist = primaryArtistOnly(track.artist);

    const params = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist,
    });
    if (track.duration && track.duration > 0) {
      params.append('duration', Math.round(track.duration).toString());
    }

    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);
    if (res.ok) {
      const data = await res.json();
      if (data.syncedLyrics) {
        const rawLrc = data.syncedLyrics as string;
        const parsed = parseLRC(rawLrc);
        if (parsed.length > 0) {
          await saveLyricsToDexie(track.id, rawLrc);
          return {
            syncedLyrics: parsed,
            plainLyrics: data.plainLyrics,
            rawLrc,
            source: 'lrclib',
          };
        }
      }
    }

    // Scored search fallback (handles slight duration differences & multi-artist credits)
    const searchRes = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`.trim())}`
    );
    if (searchRes.ok) {
      const results = await searchRes.json();
      if (Array.isArray(results) && results.length > 0) {
        let bestItem: any = null;
        let bestScore = -1;
        for (const item of results) {
          const sc = scoreLyricCandidate(item, cleanTitle, cleanArtist, track.duration);
          if (sc > bestScore) {
            bestScore = sc;
            bestItem = item;
          }
        }
        if (bestItem?.syncedLyrics) {
          const rawLrc = bestItem.syncedLyrics as string;
          const parsed = parseLRC(rawLrc);
          if (parsed.length > 0) {
            await saveLyricsToDexie(track.id, rawLrc);
            return {
              syncedLyrics: parsed,
              plainLyrics: bestItem.plainLyrics,
              rawLrc,
              source: 'lrclib',
            };
          }
        }
        if (bestItem?.plainLyrics) {
          return {
            syncedLyrics: [],
            plainLyrics: bestItem.plainLyrics,
            source: 'lrclib',
          };
        }
      }
    }
  } catch (err) {
    console.warn('[LyricsService] Online fetch notice:', err);
  }

  return null;
}
