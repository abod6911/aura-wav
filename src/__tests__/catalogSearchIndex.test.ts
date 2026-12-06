import { describe, it, expect } from 'vitest';
import {
  buildCatalogSearchIndex,
  searchIndexedCatalog,
  normalizeSearchText,
  type CatalogItem,
} from '../data/tracksCatalog';
import {
  mergeLibraryAndCatalogTracks,
  getGenreDetails,
} from '../utils/catalogSelectors';
import type { Track } from '../types';

const SAMPLE_ITEMS: CatalogItem[] = [
  {
    number: 116,
    title: 'Superman',
    artists: 'Eminem, Dina Rae',
    album: 'The Eminem Show',
    genre: 'Hip-Hop & Trap',
    duration: '5:50',
    durationSecs: 350,
    coverUrl: './covers/116.jpg',
    fileName: '116 - Eminem, Dina Rae - Superman.mp3',
    audioUrl: 'https://cdn.example.com/116.mp3',
  },
  {
    number: 201,
    title: 'Kifak Inta',
    artists: 'Fairuz',
    album: 'Kifak Inta',
    genre: 'Arabic Classics',
    duration: '3:32',
    durationSecs: 212,
    coverUrl: './covers/201.jpg',
    fileName: '201 - Fairuz - Kifak Inta.mp3',
    audioUrl: 'https://cdn.example.com/201.mp3',
  },
  {
    number: 202,
    title: 'يا مسهرني',
    artists: 'أم كلثوم',
    album: 'طربيات',
    genre: 'Tarab',
    duration: '6:15',
    durationSecs: 375,
    coverUrl: './covers/202.jpg',
    fileName: '202 - Oum Kalsoum.mp3',
    audioUrl: 'https://cdn.example.com/202.mp3',
  },
  {
    number: 301,
    title: 'Save Your Tears',
    artists: 'The Weeknd',
    album: 'After Hours (Deluxe)',
    genre: 'Pop',
    duration: '3:24',
    durationSecs: 204,
    coverUrl: './covers/301.jpg',
    fileName: '301 - Save Your Tears.mp3',
    audioUrl: 'https://cdn.example.com/301.mp3',
  },
];

describe('Pre-Indexed Bilingual Catalog Search', () => {
  it('normalizes Arabic orthography variations deterministically', () => {
    expect(normalizeSearchText('أَمِينِمْ')).toBe('امينم');
    expect(normalizeSearchText('إبراهيمِية')).toBe('ابراهيميه');
    expect(normalizeSearchText('منى')).toBe('مني');
  });

  it('matches English, Arabic, and BILINGUAL_SEARCH_GROUPS transliterations via pre-built index', () => {
    const index = buildCatalogSearchIndex(SAMPLE_ITEMS);

    // Transliterated Arabic query finds English catalog artist/title
    const eminemArabic = searchIndexedCatalog('أمينم سوبر مان', index);
    expect(eminemArabic.map((i) => i.number)).toContain(116);

    const fairuzArabic = searchIndexedCatalog('فيروز', index);
    expect(fairuzArabic.map((i) => i.number)).toEqual([201]);

    // Transliterated English query finds Arabic catalog artist
    const ummKulthumEnglish = searchIndexedCatalog('umm kulthum', index);
    expect(ummKulthumEnglish.map((i) => i.number)).toEqual([202]);

    // Standard multi-token query across artist + album/title
    const weekndHits = searchIndexedCatalog('weeknd tears', index);
    expect(weekndHits.map((i) => i.number)).toEqual([301]);
  });

  it('ranks exact title/artist matches first and returns empty for blank queries', () => {
    const extra: CatalogItem[] = [
      ...SAMPLE_ITEMS,
      {
        number: 999,
        title: 'Superman Remix Pt 2',
        artists: 'DJ Someone',
        album: 'Mixes',
        duration: '2:30',
        durationSecs: 150,
        coverUrl: './covers/999.jpg',
        fileName: '999 - Remix.mp3',
        audioUrl: 'https://cdn.example.com/999.mp3',
      },
    ];
    const index = buildCatalogSearchIndex(extra);

    expect(searchIndexedCatalog('   ', index)).toEqual([]);
    const results = searchIndexedCatalog('Superman', index);
    expect(results[0]?.number).toBe(116);
    expect(results.map((r) => r.number)).toEqual([116, 999]);
  });

  it('merges stale mobile IndexedDB tracks with full catalogTracks without losing genres, covers, or full durations', () => {
    const staleCachedTracks: Track[] = [
      {
        id: 'track_catalog_1',
        title: 'Starships',
        artist: 'Nicki Minaj',
        album: 'Pink Friday',
        duration: 30,
        artworkUrl: './covers/1.jpg',
        source: 'local',
        dateAdded: 1,
      },
    ];
    const fullCatalog: Track[] = [
      {
        id: 'track_catalog_1',
        title: 'Starships',
        artist: 'Nicki Minaj',
        album: 'Pink Friday',
        genre: 'Pop',
        category: 'Global Hits',
        duration: 211,
        artworkUrl: './covers/1.jpg',
        coverUrl: './covers/1.jpg',
        source: 'online',
        dateAdded: 2,
      },
      {
        id: 'track_catalog_2065',
        title: 'Tamally Maak',
        artist: 'Amr Diab',
        album: 'Tamally Maak',
        genre: 'Arabic Hits',
        category: 'Arabic Pop',
        duration: 271,
        artworkUrl: './covers/2065.jpg',
        coverUrl: './covers/2065.jpg',
        source: 'online',
        dateAdded: 2,
      },
    ];

    const merged = mergeLibraryAndCatalogTracks(staleCachedTracks, fullCatalog);
    expect(merged).toHaveLength(2);
    const starships = merged.find((t) => t.id === 'track_catalog_1');
    expect(starships?.genre).toBe('Pop');
    expect(starships?.duration).toBe(211);

    const arabic = getGenreDetails(merged, 'Arabic');
    expect(arabic.tracks).toHaveLength(1);
    expect(arabic.tracks[0].title).toBe('Tamally Maak');
  });
});
