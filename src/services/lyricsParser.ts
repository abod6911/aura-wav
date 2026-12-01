import { LyricLine } from '../types';

/**
 * Parses standard LRC timestamped string into an array of LyricLine objects
 * e.g. [01:23.45] Hello world -> { time: 83.45, text: "Hello world" }
 */
export function parseLRC(lrcText: string): LyricLine[] {
  if (!lrcText) return [];

  const lines = lrcText.split(/\r?\n/);
  const result: LyricLine[] = [];
  const timeRegex = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Matches all timestamps on the line (some lines have multiple timestamps)
    const matches = [...trimmed.matchAll(timeRegex)];
    if (matches.length === 0) continue;

    const text = trimmed.replace(timeRegex, '').trim();

    for (const match of matches) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const millisStr = match[3] || '0';
      const millis = parseInt(millisStr.padEnd(3, '0').slice(0, 3), 10);

      const totalSeconds = minutes * 60 + seconds + millis / 1000;

      result.push({
        time: totalSeconds,
        text: text || '♪',
      });
    }
  }

  // Sort chronologically
  return result.sort((a, b) => a.time - b.time);
}

/**
 * Binary-search active lyric index for O(log n) 60-120fps precision
 */
export function getActiveLyricIndex(lyrics: LyricLine[], currentTime: number): number {
  if (!lyrics || lyrics.length === 0) return -1;
  if (currentTime < lyrics[0].time) return -1;

  let lo = 0;
  let hi = lyrics.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].time <= currentTime) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Clean track title and artist from track numbers, "(feat. X)", "[Remastered]", and Arabic diacritics
 * to maximize LRCLIB API match rate.
 */
function cleanSongSearchString(str: string): string {
  return (str || '')
    .replace(/^\d+\s*[-_.]\s*/, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s*[([](?:feat|ft|with|remastered|bonus|version|explicit|radio edit|slowed|sped up|remix|official|audio|video).*?[)\]]/gi, '')
    .replace(/\s*[-–]\s*(?:remastered|bonus track|radio edit|single version|explicit).*$/gi, '')
    .replace(/\b(?:feat\.?|ft\.?)\s+.*$/i, '')
    .replace(/[^\w\s\u0600-\u06FF']/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function primaryArtistName(str: string): string {
  return cleanSongSearchString((str || '').split(/,|&|\band\b|\bfeat\b|\bft\b/i)[0] || str);
}

/**
 * Free LRCLIB API fallback to fetch synced lyrics for songs without local .lrc
 */
export async function fetchLyricsOnline(
  title: string,
  artist: string,
  duration?: number
): Promise<{ syncedLyrics?: LyricLine[]; plainLyrics?: string } | null> {
  try {
    const cleanTitle = cleanSongSearchString(title);
    const cleanArtist = primaryArtistName(artist);

    // Try exact search first
    const params = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist,
    });
    if (duration && duration > 0) {
      params.append('duration', Math.round(duration).toString());
    }

    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`);

    if (res.ok) {
      const data = await res.json();
      if (data.syncedLyrics) {
        return {
          syncedLyrics: parseLRC(data.syncedLyrics),
          plainLyrics: data.plainLyrics,
        };
      }
    }

    // Scored search fallback (prefers results that actually have syncedLyrics & closest duration)
    const searchRes = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`.trim())}`
    );
    if (searchRes.ok) {
      const results = await searchRes.json();
      if (Array.isArray(results) && results.length > 0) {
        const bestSynced =
          results.find((r: any) => r?.syncedLyrics && (!duration || !r.duration || Math.abs(r.duration - duration) <= 12)) ||
          results.find((r: any) => r?.syncedLyrics) ||
          results[0];
        if (bestSynced?.syncedLyrics) {
          return {
            syncedLyrics: parseLRC(bestSynced.syncedLyrics),
            plainLyrics: bestSynced.plainLyrics,
          };
        } else if (bestSynced?.plainLyrics) {
          return { plainLyrics: bestSynced.plainLyrics };
        }
      }
    }

    return null;
  } catch {
    return null;
  }
}
