import { describe, it, expect } from 'vitest';
import {
  buildCatalogSearchIndex,
  searchIndexedCatalog,
  type CatalogItem,
} from '../data/tracksCatalog';
import {
  DEFAULT_SEARCH_FILTERS,
  applySearchFilters,
  countActiveRefinementFilters,
  extractNarrowingSuggestions,
  hasAnyActiveFilter,
  scoreTrackForQuery,
  splitHighlightSegments,
} from '../utils/searchFilterEngine';
import type { SearchResultsCategorized } from '../services/streamingEngine';
import type { Track } from '../types';

const SAMPLE_CATALOG: CatalogItem[] = [
  {
    number: 1,
    title: 'Lose Yourself',
    artists: 'Eminem',
    album: '8 Mile',
    genre: 'Hip-Hop & Trap',
    duration: '5:26',
    durationSecs: 326,
    coverUrl: './covers/1.jpg',
    fileName: '1.mp3',
    audioUrl: 'https://cdn.example.com/1.mp3',
  },
  {
    number: 2,
    title: 'Tamally Maak',
    artists: 'Amr Diab',
    album: 'Tamally Maak',
    genre: 'Arabic Hits',
    duration: '4:31',
    durationSecs: 271,
    coverUrl: './covers/2.jpg',
    fileName: '2.mp3',
    audioUrl: 'https://cdn.example.com/2.mp3',
  },
  {
    number: 3,
    title: 'Blinding Lights',
    artists: 'The Weeknd',
    album: 'After Hours',
    genre: 'Pop',
    duration: '3:20',
    durationSecs: 200,
    coverUrl: './covers/3.jpg',
    fileName: '3.mp3',
    audioUrl: 'https://cdn.example.com/3.mp3',
  },
  {
    number: 4,
    title: 'Quick Intro',
    artists: 'Amr Diab',
    album: 'Singles',
    genre: 'Arabic Hits',
    duration: '2:10',
    durationSecs: 130,
    coverUrl: './covers/4.jpg',
    fileName: '4.mp3',
    audioUrl: 'https://cdn.example.com/4.mp3',
  },
];

const SAMPLE_TRACKS: Track[] = [
  {
    id: 't1',
    title: 'Lose Yourself',
    artist: 'Eminem',
    album: '8 Mile',
    genre: 'Hip-Hop & Trap',
    duration: 326,
    artworkUrl: './covers/1.jpg',
    source: 'local',
    dateAdded: 1,
  },
  {
    id: 't2',
    title: 'Tamally Maak',
    artist: 'Amr Diab',
    album: 'Tamally Maak',
    genre: 'Arabic Hits',
    duration: 271,
    artworkUrl: './covers/2.jpg',
    source: 'local',
    dateAdded: 2,
  },
  {
    id: 't3',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    genre: 'Pop',
    duration: 200,
    artworkUrl: './covers/3.jpg',
    source: 'online',
    dateAdded: 3,
  },
  {
    id: 't4',
    title: 'Quick Intro',
    artist: 'Amr Diab',
    album: 'Singles',
    genre: 'Arabic Hits',
    duration: 130,
    artworkUrl: './covers/4.jpg',
    source: 'local',
    dateAdded: 4,
  },
];

describe('Spotify-style Search Filter & Narrowing Engine', () => {
  it('supports typo-tolerant fuzzy matching and ranks exact > prefix > substring > fuzzy', () => {
    const index = buildCatalogSearchIndex(SAMPLE_CATALOG);

    // Transposition typo "emienm" finds Eminem
    const eminemHits = searchIndexedCatalog('emienm', index);
    expect(eminemHits.map((i) => i.number)).toContain(1);

    // Missing/altered char "amro" finds Amr Diab
    const amrHits = searchIndexedCatalog('amro', index);
    expect(amrHits.map((i) => i.number)).toEqual(expect.arrayContaining([2, 4]));

    // Score ordering verification
    const exactScore = scoreTrackForQuery({ title: 'Superman', artist: 'Eminem', album: '' }, 'Superman');
    const prefixScore = scoreTrackForQuery({ title: 'Superman Remix', artist: 'DJ', album: '' }, 'Superman');
    const subScore = scoreTrackForQuery({ title: 'The Real Superman', artist: 'DJ', album: '' }, 'Superman');
    const fuzzyScore = scoreTrackForQuery({ title: 'Supremna', artist: 'DJ', album: '' }, 'Superman');

    expect(exactScore).toBeGreaterThan(prefixScore);
    expect(prefixScore).toBeGreaterThan(subScore);
    expect(subScore).toBeGreaterThan(fuzzyScore);
    expect(fuzzyScore).toBeGreaterThan(0);
  });

  it('narrows songs, artists, albums, and topResult across scope, genre, artist, duration, and sort', () => {
    const results: SearchResultsCategorized = {
      topResult: SAMPLE_TRACKS[0],
      songs: SAMPLE_TRACKS,
      artists: [
        { id: 'a1', name: 'Eminem', avatarUrl: './covers/1.jpg' },
        { id: 'a2', name: 'Amr Diab', avatarUrl: './covers/2.jpg' },
        { id: 'a3', name: 'The Weeknd', avatarUrl: './covers/3.jpg' },
      ],
      albums: [
        { id: 'al1', title: '8 Mile', artist: 'Eminem', coverUrl: './covers/1.jpg' },
        { id: 'al2', title: 'Tamally Maak', artist: 'Amr Diab', coverUrl: './covers/2.jpg' },
        { id: 'al3', title: 'After Hours', artist: 'The Weeknd', coverUrl: './covers/3.jpg' },
      ],
    };

    const ctx = {
      favoritesSet: new Set(['t2', 't3']),
      downloadedSet: new Set(['t1', 't4']),
      libraryIdsSet: new Set(['t1', 't2', 't4']),
    };

    // Scope: favorites
    const favs = applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, scope: 'favorites' }, ctx);
    expect(favs.songs.map((s) => s.id)).toEqual(['t2', 't3']);
    expect(favs.topResult?.id).toBe('t2');
    expect(favs.artists.map((a) => a.name)).toEqual(['Amr Diab', 'The Weeknd']);

    // Scope: offline
    const offline = applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, scope: 'offline' }, ctx);
    expect(offline.songs.map((s) => s.id)).toEqual(['t1', 't4']);

    // Scope: library
    const lib = applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, scope: 'library' }, ctx);
    expect(lib.songs.map((s) => s.id)).toEqual(['t1', 't2', 't4']);

    // Duration: short (<3 min), medium (3–5 min), long (>5 min)
    expect(applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, duration: 'short' }, ctx).songs.map((s) => s.id)).toEqual(['t4']);
    expect(applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, duration: 'medium' }, ctx).songs.map((s) => s.id)).toEqual(['t2', 't3']);
    expect(applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, duration: 'long' }, ctx).songs.map((s) => s.id)).toEqual(['t1']);

    // Artist + sort by duration_asc
    const amrSorted = applySearchFilters(
      results,
      { ...DEFAULT_SEARCH_FILTERS, artist: 'Amr Diab', sort: 'duration_asc' },
      ctx
    );
    expect(amrSorted.songs.map((s) => s.id)).toEqual(['t4', 't2']);
    expect(amrSorted.topResult?.id).toBe('t4');

    // Genre filter
    const popOnly = applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, genre: 'Pop' }, ctx);
    expect(popOnly.songs.map((s) => s.id)).toEqual(['t3']);

    // Sort by title
    const byTitle = applySearchFilters(results, { ...DEFAULT_SEARCH_FILTERS, sort: 'title' }, ctx);
    expect(byTitle.songs.map((s) => s.title)).toEqual([
      'Blinding Lights',
      'Lose Yourself',
      'Quick Intro',
      'Tamally Maak',
    ]);

    // Filter counters
    expect(countActiveRefinementFilters(DEFAULT_SEARCH_FILTERS)).toBe(0);
    expect(hasAnyActiveFilter(DEFAULT_SEARCH_FILTERS)).toBe(false);
    expect(hasAnyActiveFilter({ ...DEFAULT_SEARCH_FILTERS, category: 'songs' })).toBe(true);
    expect(
      countActiveRefinementFilters({
        ...DEFAULT_SEARCH_FILTERS,
        scope: 'offline',
        genre: 'Pop',
        sort: 'title',
      })
    ).toBe(3);
  });

  it('extracts top artist and genre narrowing chips sorted by frequency', () => {
    const suggestions = extractNarrowingSuggestions(SAMPLE_TRACKS, DEFAULT_SEARCH_FILTERS);
    expect(suggestions.artists[0]).toMatchObject({ name: 'Amr Diab', count: 2 });
    expect(suggestions.genres[0]).toMatchObject({ query: 'Arabic', count: 2 });
  });

  it('highlights matching text segments while preserving exact original casing and Arabic characters', () => {
    expect(splitHighlightSegments('Tamally Maak (Remix)', 'maak')).toEqual([
      { text: 'Tamally ', match: false },
      { text: 'Maak', match: true },
      { text: ' (Remix)', match: false },
    ]);

    expect(splitHighlightSegments('يا مسهرني - أم كلثوم', 'كلثوم')).toEqual([
      { text: 'يا مسهرني - أم ', match: false },
      { text: 'كلثوم', match: true },
    ]);
  });
});
