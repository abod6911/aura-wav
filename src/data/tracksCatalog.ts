import { Track } from '../types';
import { resolveBaseAssetUrl } from '../utils/urlUtils';

// Auto-generated catalog interface for 100% offline cover art, audio streaming, and metadata resolution
export interface CatalogItem {
  number: number;
  title: string;
  artists: string;
  album: string;
  genre?: string;
  category?: string;
  duration: string;
  durationSecs?: number;
  coverUrl: string;
  fileName: string;
  audioUrl: string;
}

// In-memory runtime catalog populated asynchronously from /data/cloudCatalog.json
export const TRACKS_CATALOG: CatalogItem[] = [];

let catalogFetchPromise: Promise<Track[]> | null = null;
let cachedLibraryTracks: Track[] = [];

export function normalizeSearchText(s: string): string {
  if (!s) return '';
  return s
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[^\w\s\u0600-\u06FF]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const cleanStr = normalizeSearchText;

// Bilingual alias groups so Arabic queries find transliterated catalog artists/titles and vice versa
const BILINGUAL_SEARCH_GROUPS: string[][] = [
  ['فيروز', 'fairuz', 'fairouz'],
  ['ام كلثوم', 'oum kalsoum', 'om kolthoum', 'umm kulthum'],
  ['عمرو دياب', 'amr diab'],
  ['تامر حسني', 'tamer hosny'],
  ['كاظم الساهر', 'kazem al saher', 'kadim al sahir'],
  ['وائل كفوري', 'wael kfoury'],
  ['ماجد المهندس', 'majid al muhandis', 'majid almoha'],
  ['راشد الماجد', 'rashed almajid', 'rashed al majed'],
  ['محمد عبده', 'mohammed abdu', 'mohamed abdo'],
  ['عبدالمجيد عبدالله', 'عبد المجيد عبدالله', 'abdul majeed abdullah', 'abdulmajeed'],
  ['نانسي عجرم', 'nancy ajram'],
  ['اليسا', 'elissa'],
  ['شيرين', 'شيرين عبدالوهاب', 'sherine', 'shereen'],
  ['اصاله', 'assala', 'asala'],
  ['ورده', 'ورده الجزائريه', 'warda', 'warda el gazaerya'],
  ['عبد الحليم حافظ', 'عبدالحليم حافظ', 'abdel halim hafez'],
  ['جورج وسوف', 'george wassouf'],
  ['حماقي', 'محمد حماقي', 'hamaki', 'mohamed hamaki'],
  ['ويجز', 'wegz'],
  ['مروان بابلو', 'marwan pablo'],
  ['تامر عاشور', 'tamer ashoor', 'tamer ashour'],
  ['حمزه نمره', 'hamza namira'],
  ['احمد سعد', 'ahmed saad'],
  ['بهاء سلطان', 'bahaa sultan'],
  ['عايض', 'ayed'],
  ['راغب علامه', 'ragheb alama'],
  ['ملحم بركات', 'melhem barakat', 'melhim barakat'],
  ['نجوى كرم', 'najwa karam'],
  ['ميريام فارس', 'myriam fares'],
  ['حسين الجسمي', 'hussain al jassmi'],
  ['كايروكي', 'cairokee'],
  ['توليت', 'tul8te', 'tulleet'],
  ['رابح صقر', 'rabeh saqer'],
  ['فريد الاطرش', 'farid al atrash'],
  ['امينم', 'eminem'],
  ['سوبرمان', 'سوبر مان', 'superman'],
  ['ذا ويكند', 'the weeknd', 'weeknd'],
  ['ترافيس سكوت', 'travis scott'],
  ['كيندريك لامار', 'كندريك لامار', 'kendrick lamar'],
  ['دريك', 'drake'],
  ['كانييه ويست', 'كاني ويست', 'kanye west', 'ye'],
  ['ريهانا', 'rihanna'],
  ['اديل', 'adele'],
  ['مايكل جاكسون', 'michael jackson'],
  ['تايلور سويفت', 'taylor swift'],
  ['لانا ديل راي', 'lana del rey'],
  ['بيلي ايليش', 'billie eilish'],
  ['برونو مارس', 'bruno mars'],
  ['فيوتشر', 'future'],
  ['مترو بومين', 'metro boomin'],
  ['بلايبوي كارتي', 'playboi carti'],
  ['باد باني', 'bad bunny'],
  ['شاكيرا', 'shakira'],
];

const NORMALIZED_ALIAS_GROUPS = BILINGUAL_SEARCH_GROUPS.map((grp) => grp.map(normalizeSearchText));

export function expandSearchQueries(rawQuery: string): string[] {
  const norm = normalizeSearchText(rawQuery);
  if (!norm) return [];
  const variants = new Set<string>([norm]);
  for (const group of NORMALIZED_ALIAS_GROUPS) {
    if (group.some((alias) => alias === norm || (norm.length >= 3 && (alias.includes(norm) || norm.includes(alias))))) {
      for (const alias of group) variants.add(alias);
    }
  }
  return Array.from(variants);
}

export function matchesSearchFields(variants: string[], ...fields: (string | undefined)[]): boolean {
  const normFields = fields.map((f) => normalizeSearchText(f || '')).filter(Boolean);
  if (normFields.length === 0 || variants.length === 0) return false;
  for (const q of variants) {
    if (normFields.some((fld) => fld.includes(q))) return true;
    const tokens = q.split(/\s+/).filter(Boolean);
    if (tokens.length > 1 && tokens.every((tok) => normFields.some((fld) => fld.includes(tok)))) {
      return true;
    }
  }
  return false;
}

export interface CatalogSearchIndexEntry {
  item: CatalogItem;
  normTitle: string;
  normArtist: string;
  normAlbum: string;
  normGenre: string;
  searchableText: string;
}

// Pre-computed normalized search index built once on catalog load for O(n) microsecond substring/token scans
export const CATALOG_SEARCH_INDEX: CatalogSearchIndexEntry[] = [];

export function buildCatalogSearchIndex(items: CatalogItem[]): CatalogSearchIndexEntry[] {
  const entries: CatalogSearchIndexEntry[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const normTitle = normalizeSearchText(item.title || '');
    const normArtist = normalizeSearchText(item.artists || '');
    const normAlbum = normalizeSearchText(item.album || '');
    const normGenre = normalizeSearchText(item.genre || '');

    const parts = [normTitle, normArtist, normAlbum, normGenre];
    for (const group of NORMALIZED_ALIAS_GROUPS) {
      if (
        group.some(
          (alias) =>
            alias === normArtist ||
            alias === normTitle ||
            (alias.length >= 3 && (normArtist.includes(alias) || normTitle.includes(alias)))
        )
      ) {
        for (const alias of group) parts.push(alias);
      }
    }

    entries[i] = {
      item,
      normTitle,
      normArtist,
      normAlbum,
      normGenre,
      searchableText: parts.filter(Boolean).join(' '),
    };
  }

  return entries;
}

/**
 * Bounded Damerau-Levenshtein distance for typo-tolerant instant catalog fallback.
 */
function fuzzyEditDistance(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > maxDist) return maxDist + 1;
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
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[alen][blen];
}

/**
 * Queries pre-indexed catalog entries with zero per-keystroke normalization of catalog rows.
 * Ranking tiers: exact > prefix > partial/token > bounded typo-tolerant fuzzy fallback.
 */
export function searchIndexedCatalog(
  rawQuery: string,
  entries: CatalogSearchIndexEntry[] = CATALOG_SEARCH_INDEX
): CatalogItem[] {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery || entries.length === 0) return [];

  const variants = expandSearchQueries(rawQuery);
  const variantTokens = variants.map((v) => v.split(/\s+/).filter(Boolean));
  const exactMatches: CatalogItem[] = [];
  const prefixMatches: CatalogItem[] = [];
  const partialMatches: CatalogItem[] = [];
  const matchedSet = new Set<CatalogItem>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    let matched = false;
    for (let vIdx = 0; vIdx < variants.length; vIdx++) {
      const v = variants[vIdx];
      if (entry.searchableText.includes(v)) {
        matched = true;
        break;
      }
      const tokens = variantTokens[vIdx];
      if (tokens.length > 1 && tokens.every((tok) => entry.searchableText.includes(tok))) {
        matched = true;
        break;
      }
    }

    if (matched) {
      matchedSet.add(entry.item);
      if (entry.normTitle === normQuery || entry.normArtist === normQuery) {
        exactMatches.push(entry.item);
      } else if (entry.normTitle.startsWith(normQuery) || entry.normArtist.startsWith(normQuery)) {
        prefixMatches.push(entry.item);
      } else {
        partialMatches.push(entry.item);
      }
    }
  }

  const combined = [...exactMatches, ...prefixMatches, ...partialMatches];

  // Bounded typo-tolerant fallback only when direct hits are sparse and query is meaningful
  if (combined.length < 5 && normQuery.length >= 4) {
    const queryTokens = normQuery.split(/\s+/).filter((t) => t.length >= 3);
    if (queryTokens.length > 0) {
      const fuzzyMatches: CatalogItem[] = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (matchedSet.has(entry.item)) continue;
        const words = `${entry.normTitle} ${entry.normArtist}`.split(/\s+/).filter((w) => w.length >= 3);
        if (words.length === 0) continue;

        const allFuzzyMatched = queryTokens.every((tok) => {
          if (entry.searchableText.includes(tok)) return true;
          const maxDist = tok.length >= 7 ? 2 : tok.length >= 4 ? 1 : 0;
          if (maxDist === 0) return false;
          return words.some((w) => Math.abs(w.length - tok.length) <= maxDist && fuzzyEditDistance(tok, w, maxDist) <= maxDist);
        });
        if (allFuzzyMatched) {
          fuzzyMatches.push(entry.item);
        }
      }
      if (fuzzyMatches.length > 0) {
        return [...combined, ...fuzzyMatches];
      }
    }
  }

  return combined;
}

/**
 * Asynchronously loads /data/cloudCatalog.json on application boot.
 * Populates TRACKS_CATALOG, CATALOG_SEARCH_INDEX, and cachedLibraryTracks.
 */
export async function fetchCatalogTracks(): Promise<Track[]> {
  if (cachedLibraryTracks.length > 0) return cachedLibraryTracks;
  if (catalogFetchPromise) return catalogFetchPromise;

  catalogFetchPromise = (async () => {
    try {
      const catalogUrl = resolveBaseAssetUrl('data/cloudCatalog.json');
      const res = await fetch(catalogUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: Track[] = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const base = import.meta.env.BASE_URL || './';
        for (let i = 0; i < data.length; i++) {
          data[i].artworkUrl = resolveBaseAssetUrl(data[i].artworkUrl || data[i].coverUrl || 'logo.svg', base);
          data[i].coverUrl = resolveBaseAssetUrl(data[i].coverUrl || data[i].artworkUrl || 'logo.svg', base);
        }
        cachedLibraryTracks = data;
        TRACKS_CATALOG.length = 0;
        for (let i = 0; i < data.length; i++) {
          const t = data[i];
          const durSecs = typeof t.duration === 'number' ? t.duration : 210;
          const mins = Math.floor(durSecs / 60);
          const secs = Math.floor(durSecs % 60).toString().padStart(2, '0');
          TRACKS_CATALOG.push({
            number: t.trackNumber || (i + 1),
            title: t.title,
            artists: t.artist,
            album: t.album || 'AuraWave Master',
            genre: t.genre,
            category: t.category,
            duration: `${mins}:${secs}`,
            durationSecs: durSecs,
            coverUrl: t.artworkUrl || t.coverUrl || './logo.svg',
            fileName: t.fileName || `${t.title}.mp3`,
            audioUrl: t.audioUrl || '',
          });
        }
        const builtIndex = buildCatalogSearchIndex(TRACKS_CATALOG);
        CATALOG_SEARCH_INDEX.length = 0;
        for (let i = 0; i < builtIndex.length; i++) {
          CATALOG_SEARCH_INDEX.push(builtIndex[i]);
        }
        return data;
      }
    } catch (err) {
      console.warn('[tracksCatalog] Failed to fetch /data/cloudCatalog.json:', err);
    }
    return cachedLibraryTracks;
  })();

  return catalogFetchPromise;
}

/**
 * Returns loaded catalog tracks synchronously (empty array until fetch completes)
 */
export function getDefaultLibraryTracks(): Track[] {
  return cachedLibraryTracks;
}

/**
 * Resolves high-resolution official album artwork for any track.
 */
export function resolveCatalogCover(
  title?: string,
  artist?: string,
  filename?: string,
  trackNumber?: number
): string | null {
  // 1. Check exact filename match in catalog
  if (filename) {
    const cleanF = filename.toLowerCase().replace(/\.[^/.]+$/, '').trim();
    for (const item of TRACKS_CATALOG) {
      const itemF = item.fileName.toLowerCase().replace(/\.[^/.]+$/, '').trim();
      if (cleanF === itemF || cleanF.includes(itemF) || itemF.includes(cleanF)) {
        return item.coverUrl;
      }
    }
  }

  // 2. Direct track number
  if (trackNumber && trackNumber >= 1 && trackNumber <= TRACKS_CATALOG.length) {
    return TRACKS_CATALOG[trackNumber - 1].coverUrl;
  }

  // 3. Check filename prefix (e.g. "001 - ...", "0001 - ...")
  if (filename) {
    const match = filename.match(/^(\d+)\s*[-_.]/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num >= 1 && num <= TRACKS_CATALOG.length) {
        return TRACKS_CATALOG[num - 1].coverUrl;
      }
    }
  }

  // 4. Match by clean title and artist
  if (title) {
    const cleanT = cleanStr(title);
    const cleanA = artist ? cleanStr(artist) : '';
    const primaryA = cleanA.split(' ')[0] || '';

    for (const item of TRACKS_CATALOG) {
      const itemT = cleanStr(item.title);
      const itemA = cleanStr(item.artists);

      if (cleanT === itemT) {
        return item.coverUrl;
      }
      if (cleanT.length > 3 && (cleanT.includes(itemT) || itemT.includes(cleanT))) {
        if (!cleanA || itemA.includes(primaryA) || cleanA.includes(itemA.split(' ')[0])) {
          return item.coverUrl;
        }
      }
    }
  }

  return null;
}

/**
 * Resolves a file and metadata to a specific CatalogItem (1 to 1750).
 */
export function resolveCatalogTrackItem(
  filename?: string,
  title?: string,
  artist?: string,
  trackNumber?: number
): CatalogItem | null {
  // 1. Check exact or normalized filename
  if (filename) {
    const cleanF = filename.toLowerCase().replace(/\.[^/.]+$/, '').trim();
    for (const item of TRACKS_CATALOG) {
      const itemF = item.fileName.toLowerCase().replace(/\.[^/.]+$/, '').trim();
      if (cleanF === itemF || (cleanF.length >= 8 && (cleanF.includes(itemF) || itemF.includes(cleanF)))) {
        return item;
      }
    }
  }

  // 2. Match by clean title and artist
  if (title) {
    const cleanT = cleanStr(title);
    const cleanA = artist ? cleanStr(artist) : '';
    const primaryA = cleanA.split(' ')[0] || '';

    for (const item of TRACKS_CATALOG) {
      const itemT = cleanStr(item.title);
      const itemA = cleanStr(item.artists);

      if (cleanT === itemT) {
        return item;
      }
      if (cleanT.length > 3 && (cleanT.includes(itemT) || itemT.includes(cleanT))) {
        if (!cleanA || itemA.includes(primaryA) || cleanA.includes(itemA.split(' ')[0])) {
          return item;
        }
      }
    }
  }

  // 3. Check direct track number
  if (trackNumber && trackNumber >= 1 && trackNumber <= TRACKS_CATALOG.length) {
    return TRACKS_CATALOG[trackNumber - 1];
  }

  // 4. Check filename prefix (e.g. "001 - ...", "0001 - ...", "1. ...")
  if (filename) {
    const match = filename.match(/^(?:track\s*[-_.]?\s*)?0*(\d{1,4})(?:[-_.\s]|$)/i) || filename.match(/^(\d+)\s*[-_.]/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num >= 1 && num <= TRACKS_CATALOG.length) {
        return TRACKS_CATALOG[num - 1];
      }
    }
  }

  return null;
}
