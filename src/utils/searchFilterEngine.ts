import { Track } from '../types';
import { expandSearchQueries, normalizeSearchText } from '../data/tracksCatalog';
import { trackMatchesGenreQuery } from './catalogSelectors';
import { SPOTIFY_GENRES } from './genreMeta';
import type { SearchResultsCategorized } from '../services/streamingEngine';

export type SearchCategoryFilter = 'all' | 'songs' | 'artists' | 'albums';
export type SearchScopeFilter = 'all' | 'library' | 'favorites' | 'offline';
export type SearchDurationFilter = 'any' | 'short' | 'medium' | 'long';
export type SearchSortOption = 'relevance' | 'title' | 'artist' | 'duration_asc' | 'duration_desc';

export interface SearchFilterState {
  category: SearchCategoryFilter;
  scope: SearchScopeFilter;
  genre: string | null;
  artist: string | null;
  duration: SearchDurationFilter;
  sort: SearchSortOption;
}

export const DEFAULT_SEARCH_FILTERS: SearchFilterState = {
  category: 'all',
  scope: 'all',
  genre: null,
  artist: null,
  duration: 'any',
  sort: 'relevance',
};

export interface SearchFilterContext {
  favoritesSet: Set<string>;
  downloadedSet: Set<string>;
  libraryIdsSet: Set<string>;
}

export interface ArtistNarrowSuggestion {
  name: string;
  count: number;
  avatarUrl: string;
}

export interface GenreNarrowSuggestion {
  query: string;
  arName: string;
  enName: string;
  color: string;
  count: number;
}

export interface NarrowingSuggestions {
  artists: ArtistNarrowSuggestion[];
  genres: GenreNarrowSuggestion[];
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Bounded Damerau-Levenshtein distance with early exit once > maxDistance.
 * Handles adjacent character transpositions (e.g. "emienm" -> "eminem" = distance 1).
 */
export function damerauLevenshtein(a: string, b: string, maxDistance = 2): number {
  if (a === b) return 0;
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > maxDistance) return maxDistance + 1;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  const dp: number[][] = Array.from({ length: alen + 1 }, () => new Array<number>(blen + 1).fill(0));
  for (let i = 0; i <= alen; i++) dp[i][0] = i;
  for (let j = 0; j <= blen; j++) dp[0][j] = j;

  for (let i = 1; i <= alen; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= blen; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
  }

  return dp[alen][blen];
}

export function maxFuzzyDistanceForToken(token: string): number {
  if (token.length >= 7) return 2;
  if (token.length >= 4) return 1;
  return 0;
}

export function fuzzyTokenMatchesWords(token: string, words: string[]): boolean {
  const maxDist = maxFuzzyDistanceForToken(token);
  if (maxDist === 0 || words.length === 0) return false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.length < 3) continue;
    if (Math.abs(w.length - token.length) > maxDist) continue;
    if (damerauLevenshtein(token, w, maxDist) <= maxDist) return true;
  }
  return false;
}

/**
 * Scores a track against a query for smart ranking:
 * exact (100) > startsWith prefix (75) > word-boundary prefix (60) > substring (45) > all-tokens (35) > fuzzy (20–25)
 */
export function scoreTrackForQuery(track: Pick<Track, 'title' | 'artist' | 'album' | 'genre'>, rawQuery: string): number {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) return 0;

  const normTitle = normalizeSearchText(track.title || '');
  const normArtist = normalizeSearchText(track.artist || '');
  const normAlbum = normalizeSearchText(track.album || '');
  const normGenre = normalizeSearchText(track.genre || '');
  const combined = `${normTitle} ${normArtist} ${normAlbum} ${normGenre}`.trim();
  const titleArtistWords = `${normTitle} ${normArtist}`.split(/\s+/).filter(Boolean);
  const combinedWords = combined.split(/\s+/).filter(Boolean);

  const variants = expandSearchQueries(rawQuery);
  let best = 0;

  for (const v of variants) {
    if (!v) continue;
    if (normTitle === v || normArtist === v) {
      return 100;
    }
    if (normTitle.startsWith(v) || normArtist.startsWith(v)) {
      if (75 > best) best = 75;
      continue;
    }
    if (titleArtistWords.some((w) => w.startsWith(v))) {
      if (60 > best) best = 60;
      continue;
    }
    if (normTitle.includes(v) || normArtist.includes(v) || combined.includes(v)) {
      if (45 > best) best = 45;
      continue;
    }

    const tokens = v.split(/\s+/).filter(Boolean);
    if (tokens.length > 1 && tokens.every((tok) => combined.includes(tok))) {
      if (35 > best) best = 35;
      continue;
    }

    if (tokens.length > 0 && tokens.every((tok) => combined.includes(tok) || fuzzyTokenMatchesWords(tok, combinedWords))) {
      const hasPrimaryFuzzy = tokens.every(
        (tok) => normTitle.includes(tok) || normArtist.includes(tok) || fuzzyTokenMatchesWords(tok, titleArtistWords)
      );
      const fuzzyScore = hasPrimaryFuzzy ? 25 : 20;
      if (fuzzyScore > best) best = fuzzyScore;
    }
  }

  return best;
}

export function countActiveRefinementFilters(filters: SearchFilterState): number {
  let count = 0;
  if (filters.scope !== 'all') count++;
  if (filters.genre) count++;
  if (filters.artist) count++;
  if (filters.duration !== 'any') count++;
  if (filters.sort !== 'relevance') count++;
  return count;
}

export function hasAnyActiveFilter(filters: SearchFilterState): boolean {
  return filters.category !== 'all' || countActiveRefinementFilters(filters) > 0;
}

function matchesDuration(duration: number, filter: SearchDurationFilter): boolean {
  if (filter === 'any') return true;
  if (filter === 'short') return duration > 0 && duration < 180;
  if (filter === 'medium') return duration >= 180 && duration <= 300;
  return duration > 300;
}

/**
 * Multi-axis result narrowing for songs, artists, albums, and topResult.
 */
export function applySearchFilters(
  results: SearchResultsCategorized,
  filters: SearchFilterState,
  ctx: SearchFilterContext
): SearchResultsCategorized {
  const hasRefinements =
    filters.scope !== 'all' ||
    Boolean(filters.genre) ||
    Boolean(filters.artist) ||
    filters.duration !== 'any';

  const normArtistFilter = filters.artist ? normalizeSearchText(filters.artist) : '';

  const filteredSongs = results.songs.filter((track) => {
    if (filters.scope === 'library') {
      if (track.source !== 'local' && !ctx.libraryIdsSet.has(track.id)) return false;
    } else if (filters.scope === 'favorites') {
      if (!ctx.favoritesSet.has(track.id)) return false;
    } else if (filters.scope === 'offline') {
      if (!ctx.downloadedSet.has(track.id)) return false;
    }

    if (filters.genre && !trackMatchesGenreQuery(track, filters.genre)) {
      return false;
    }

    if (normArtistFilter) {
      const normTrackArtist = normalizeSearchText(track.artist || '');
      if (!normTrackArtist.includes(normArtistFilter)) return false;
    }

    if (!matchesDuration(track.duration || 0, filters.duration)) {
      return false;
    }

    return true;
  });

  const sortedSongs =
    filters.sort === 'relevance'
      ? filteredSongs
      : [...filteredSongs].sort((a, b) => {
          switch (filters.sort) {
            case 'title':
              return (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
            case 'artist':
              return (a.artist || '').localeCompare(b.artist || '', undefined, { sensitivity: 'base' });
            case 'duration_asc':
              return (a.duration || 0) - (b.duration || 0);
            case 'duration_desc':
              return (b.duration || 0) - (a.duration || 0);
            default:
              return 0;
          }
        });

  let filteredArtists = results.artists;
  let filteredAlbums = results.albums;

  if (hasRefinements) {
    const artistTokens = sortedSongs.map((t) => normalizeSearchText(t.artist || '')).filter(Boolean);
    const albumSet = new Set(sortedSongs.map((t) => normalizeSearchText(t.album || '')).filter(Boolean));

    filteredArtists = results.artists.filter((art) => {
      const normArt = normalizeSearchText(art.name || '');
      if (!normArt) return false;
      if (normArtistFilter && !normArt.includes(normArtistFilter) && !normArtistFilter.includes(normArt)) {
        return false;
      }
      return artistTokens.some((tok) => tok === normArt || tok.includes(normArt) || normArt.includes(tok));
    });

    filteredAlbums = results.albums.filter((alb) => {
      const normAlb = normalizeSearchText(alb.title || '');
      if (normArtistFilter) {
        const normAlbArtist = normalizeSearchText(alb.artist || '');
        if (!normAlbArtist.includes(normArtistFilter)) return false;
      }
      return Boolean(normAlb && albumSet.has(normAlb));
    });
  }

  return {
    topResult: sortedSongs[0] || null,
    songs: sortedSongs,
    artists: filteredArtists,
    albums: filteredAlbums,
  };
}

/**
 * Computes dynamic contextual narrowing chips (top artists + matching genres)
 * from the active song result list so users can narrow results in one tap.
 */
export function extractNarrowingSuggestions(
  songs: Track[],
  filters: SearchFilterState
): NarrowingSuggestions {
  if (songs.length === 0) {
    return { artists: [], genres: [] };
  }

  // Top artists by frequency (split collaborating artists on comma)
  const artistBuckets = new Map<string, ArtistNarrowSuggestion>();
  for (const track of songs) {
    const rawArtists = (track.artist || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cover = track.coverUrl || track.artworkUrl || './logo.svg';
    const seenInTrack = new Set<string>();

    for (const artistName of rawArtists) {
      const key = normalizeSearchText(artistName);
      if (!key || seenInTrack.has(key)) continue;
      seenInTrack.add(key);

      const existing = artistBuckets.get(key);
      if (existing) {
        existing.count += 1;
        if ((!existing.avatarUrl || existing.avatarUrl.endsWith('logo.svg')) && cover && !cover.endsWith('logo.svg')) {
          existing.avatarUrl = cover;
        }
      } else {
        artistBuckets.set(key, { name: artistName, count: 1, avatarUrl: cover });
      }
    }
  }

  const activeArtistNorm = filters.artist ? normalizeSearchText(filters.artist) : '';
  const artists = Array.from(artistBuckets.values())
    .sort((a, b) => {
      const aActive = activeArtistNorm && normalizeSearchText(a.name) === activeArtistNorm ? 1 : 0;
      const bActive = activeArtistNorm && normalizeSearchText(b.name) === activeArtistNorm ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.count - a.count;
    })
    .slice(0, 4);

  // Matching genres by frequency (skip synthetic 'Liked Songs' collection)
  const genres: GenreNarrowSuggestion[] = [];
  for (const meta of SPOTIFY_GENRES) {
    if (meta.query === 'Liked Songs') continue;
    let count = 0;
    for (const track of songs) {
      if (trackMatchesGenreQuery(track, meta.query)) {
        count += 1;
      }
    }
    if (count > 0) {
      genres.push({
        query: meta.query,
        arName: meta.arName,
        enName: meta.enName,
        color: meta.color,
        count,
      });
    }
  }

  genres.sort((a, b) => {
    const aActive = filters.genre === a.query ? 1 : 0;
    const bActive = filters.genre === b.query ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return b.count - a.count;
  });

  return {
    artists,
    genres: genres.slice(0, 5),
  };
}

/**
 * Splits `text` into matched / unmatched segments preserving exact original casing and Unicode.
 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const trimmedQuery = (query || '').trim();
  if (!trimmedQuery) return [{ text, match: false }];

  const tokens = trimmedQuery
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return [{ text, match: false }];

  const lowerText = text.toLowerCase();
  const ranges: [number, number][] = [];

  for (const tok of tokens) {
    const lowerTok = tok.toLowerCase();
    let idx = lowerText.indexOf(lowerTok);
    while (idx !== -1) {
      ranges.push([idx, idx + tok.length]);
      idx = lowerText.indexOf(lowerTok, idx + Math.max(1, tok.length));
    }
  }

  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = ranges[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), match: false });
    }
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
