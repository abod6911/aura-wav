import { Track } from '../types';
import {
  resolveCatalogTrackItem,
  normalizeSearchText,
  searchIndexedCatalog,
} from '../data/tracksCatalog';
import { isDevLocalServer } from '../core/audio/deviceAudioPolicy';
import {
  buildSourceCircuitKey,
  resolveOfflineFirstTrackSource,
  streamCircuitBreaker,
} from './streamResilience';

export interface SearchResultsCategorized {
  topResult: Track | null;
  songs: Track[];
  artists: { id: string; name: string; avatarUrl: string; listeners?: string }[];
  albums: { id: string; title: string; artist: string; coverUrl: string; year?: string }[];
}

const cleanStr = normalizeSearchText;

/**
 * Synchronous instant search over the pre-loaded in-memory catalog (3,000+ cloud/studio tracks).
 */
export function searchCatalogInstant(query: string): SearchResultsCategorized {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { topResult: null, songs: [], artists: [], albums: [] };
  }

  const matchedItems = searchIndexedCatalog(cleanQuery);
  const localMatchingSongs: Track[] = [];
  const artistMap = new Map<string, { id: string; name: string; avatarUrl: string; listeners?: string }>();
  const albumMap = new Map<string, { id: string; title: string; artist: string; coverUrl: string; year?: string }>();

  for (const item of matchedItems) {
    const durSecs = item.durationSecs || 210;
    const track: Track = {
      id: `track_catalog_${item.number}`,
      title: item.title,
      artist: item.artists,
      album: item.album || 'Studio Master',
      genre: item.genre,
      category: item.category,
      duration: durSecs,
      trackNumber: item.number,
      artworkUrl: item.coverUrl,
      coverUrl: item.coverUrl,
      audioUrl: item.audioUrl,
      fileName: item.fileName,
      source: 'local',
      dominantColor: '#121212',
      accentColor: '#1DB954',
      dateAdded: Date.now(),
    };
    localMatchingSongs.push(track);

    if (item.artists && !artistMap.has(item.artists)) {
      artistMap.set(item.artists, {
        id: `artist-${item.artists}`,
        name: item.artists,
        avatarUrl: item.coverUrl,
        listeners: 'مسار كامل',
      });
    }

    if (item.album && !albumMap.has(item.album)) {
      albumMap.set(item.album, {
        id: `album-${item.album}`,
        title: item.album,
        artist: item.artists,
        coverUrl: item.coverUrl,
      });
    }
  }

  const limitedSongs = localMatchingSongs.slice(0, 80);
  return {
    topResult: limitedSongs[0] || null,
    songs: limitedSongs,
    artists: Array.from(artistMap.values()).slice(0, 8),
    albums: Array.from(albumMap.values()).slice(0, 8),
  };
}

/**
 * Universal Search across Local Catalog & Worldwide Music Endpoints
 * Prioritizes 100% full-length local studio tracks first, and resolves
 * full-length high quality streams for worldwide / Arabic tracks.
 */
export async function searchWorldwideMusic(query: string): Promise<SearchResultsCategorized> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { topResult: null, songs: [], artists: [], albums: [] };
  }

  const instant = searchCatalogInstant(cleanQuery);
  const localMatchingSongs = instant.songs;
  const artistMap = new Map(instant.artists.map((a) => [a.name, a]));
  const albumMap = new Map(instant.albums.map((al) => [al.title, al]));

  // 2. Query Apple Music / iTunes Worldwide Search for official album artwork & track metadata
  const onlineSongs: Track[] = [];
  try {
    const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQuery)}&entity=song&limit=30`;
    const res = await fetch(itunesUrl);
    if (res.ok) {
      const data = await res.json();
      if (data.results && data.results.length > 0) {
        for (const item of data.results) {
          const highResArtwork = item.artworkUrl100
            ? item.artworkUrl100.replace('100x100bb', '600x600bb')
            : './logo.svg';

          const trackTitle = item.trackName || 'أغنية غير معروفة';
          const trackArtist = item.artistName || 'فنان غير معروف';
          const trackAlbum = item.collectionName || 'ألبوم فردي';
          const fullDuration = Math.round((item.trackTimeMillis || 210000) / 1000);

          // Check if this online track matches a catalog song (verify BOTH title AND artist across full catalog)
          const itTitle = cleanStr(trackTitle);
          const itArtist = cleanStr(trackArtist);
          const itArtistFirst = itArtist.split(' ')[0] || '';
          const matchedCatalogItem = resolveCatalogTrackItem(undefined, trackTitle, trackArtist);
          const matchedLocal = localMatchingSongs.find(lt => {
            const ltTitle = cleanStr(lt.title);
            const ltArtist = cleanStr(lt.artist || '');
            const titleOk = ltTitle === itTitle || (itTitle.length > 3 && (ltTitle.includes(itTitle) || itTitle.includes(ltTitle)));
            const artistOk = !itArtistFirst || ltArtist.includes(itArtistFirst) || itArtist.includes(ltArtist.split(' ')[0] || '');
            return titleOk && artistOk;
          });

          const resolvedAudio =
            (matchedLocal?.audioUrl && (matchedLocal.audioUrl.startsWith('http') || matchedLocal.audioUrl.startsWith('/songs/')))
              ? matchedLocal.audioUrl
              : (matchedCatalogItem?.audioUrl && matchedCatalogItem.audioUrl.startsWith('http') ? matchedCatalogItem.audioUrl : '');

          const hasValidCatalogAudio = Boolean(resolvedAudio);
          const apiStreamEndpoint = buildStreamApiUrl(
            `${trackArtist} - ${trackTitle}`,
            item.previewUrl || '',
            { durMs: item.trackTimeMillis || 210000 }
          );
          const streamAudioUrl = hasValidCatalogAudio
            ? resolvedAudio
            : (apiStreamEndpoint || '');

          onlineSongs.push({
            id: matchedLocal ? matchedLocal.id : (matchedCatalogItem ? `track_catalog_${matchedCatalogItem.number}` : `online-${item.trackId || Math.random().toString(36).substring(2, 9)}`),
            title: trackTitle,
            artist: trackArtist,
            album: trackAlbum,
            genre: matchedLocal?.genre || matchedCatalogItem?.genre || item.primaryGenreName,
            category: matchedLocal?.category || matchedCatalogItem?.category,
            duration: fullDuration, // FULL DURATION (e.g. 240s, 310s - NOT 30s!)
            artworkUrl: highResArtwork,
            coverUrl: highResArtwork,
            audioUrl: streamAudioUrl, // Full audio stream
            previewUrl: item.previewUrl, // Direct high-fidelity stream fallback
            source: (matchedLocal || matchedCatalogItem) ? 'local' : 'online',
            dominantColor: '#121212',
            accentColor: '#1DB954',
            dateAdded: Date.now(),
          });

          if (trackArtist && !artistMap.has(trackArtist)) {
            artistMap.set(trackArtist, {
              id: `artist-${item.artistId || trackArtist}`,
              name: trackArtist,
              avatarUrl: item.artworkUrl100 ? item.artworkUrl100.replace('100x100bb', '300x300bb') : './logo.svg',
            });
          }

          if (trackAlbum && !albumMap.has(trackAlbum)) {
            albumMap.set(trackAlbum, {
              id: `album-${item.collectionId || trackAlbum}`,
              title: trackAlbum,
              artist: trackArtist,
              coverUrl: item.artworkUrl100 ? item.artworkUrl100.replace('100x100bb', '400x400bb') : './logo.svg',
              year: item.releaseDate ? new Date(item.releaseDate).getFullYear().toString() : undefined,
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('[WorldwideSearch] iTunes search error:', err);
  }

  // Combine results: local catalog tracks first, followed by non-duplicate online songs
  const seenKeys = new Set<string>();
  const mergedSongs: Track[] = [];

  for (const track of [...localMatchingSongs, ...onlineSongs]) {
    const key = `${cleanStr(track.title)}:::${cleanStr(track.artist)}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      mergedSongs.push(track);
    }
  }

  return {
    topResult: mergedSongs[0] || null,
    songs: mergedSongs,
    artists: Array.from(artistMap.values()).slice(0, 6),
    albums: Array.from(albumMap.values()).slice(0, 8),
  };
}

// In-memory stream cache to avoid redundant network lookups
class BoundedMap<K, V> extends Map<K, V> {
  set(key: K, value: V) {
    if (this.size > 200) {
      const firstKey = this.keys().next().value;
      if (firstKey) this.delete(firstKey);
    }
    return super.set(key, value);
  }
}
export interface ResolvedStreamInfo {
  url: string;
  duration?: number;
  source: 'local-blob' | 'local-server' | 'soundcloud-cdn' | 'archive-org' | 'itunes-preview' | 'external' | 'yt-dlp';
  isPreview: boolean;
  isHls?: boolean;
}

const resolvedStreamCache = new BoundedMap<string, ResolvedStreamInfo>();

/**
 * Invalidate cached stream URL for track if a stream fails or retry is requested.
 */
export function clearResolvedStreamCache(track: Partial<Track>): void {
  if (!track || !track.title) return;
  const cacheKey = `${track.title}:::${track.artist || ''}`.toLowerCase().trim();
  resolvedStreamCache.delete(cacheKey);
}

export interface StreamApiUrlOptions {
  apiBase?: string;
  isLocalHost?: boolean;
  hostname?: string;
  formatJson?: boolean;
  durMs?: number;
}

/**
 * Resolves the `/api/stream` endpoint cleanly across environments:
 * - On static hosts (e.g. `*.github.io`) without `VITE_STREAM_API_BASE`, returns `null` to skip pointless 404 probes.
 * - When `VITE_STREAM_API_BASE` is set (or on local dev server), constructs the full resolver URL.
 */
export function buildStreamApiUrl(
  query: string,
  preview: string = '',
  opts: StreamApiUrlOptions = {}
): string | null {
  const configuredBase = (
    opts.apiBase !== undefined
      ? opts.apiBase
      : ((import.meta as any).env?.VITE_STREAM_API_BASE as string | undefined) || ''
  )
    .trim()
    .replace(/\/$/, '');

  const hostname =
    opts.hostname !== undefined
      ? opts.hostname
      : typeof window !== 'undefined'
      ? window.location.hostname
      : '';
  const lowerHost = hostname.toLowerCase();
  const isStaticGhPagesHost = lowerHost.endsWith('.github.io');
  const isLocal = opts.isLocalHost !== undefined ? opts.isLocalHost : isDevLocalServer();
  const hasServerlessApiRoute =
    isLocal || (Boolean(lowerHost) && !isStaticGhPagesHost && lowerHost !== 'file');

  if (!configuredBase && !hasServerlessApiRoute) {
    return null;
  }

  const params = new URLSearchParams();
  params.set('query', query);
  if (typeof opts.durMs === 'number' && opts.durMs > 0) {
    params.set('dur', String(opts.durMs));
  }
  params.set('preview', preview || '');
  if (opts.formatJson) {
    params.set('format', 'json');
  }

  const prefix = configuredBase ? `${configuredBase}` : '';
  return `${prefix}/api/stream?${params.toString()}`;
}

export interface ResolveStreamOptions {
  excludeUrls?: string[];
  skipOfflineCache?: boolean;
}

/**
 * Resolves full playable stream info for any track according to the playback chain:
 * 1. Local file (blob / OPFS) — unless skipOfflineCache is set after a broken cached blob failed
 * 2. Local /songs/ or 3,172 HuggingFace cloud catalog
 * 3. Backend /api/stream (SoundCloud full AAC HLS / progressive / yt-dlp)
 * 4. Browser-direct Audius full-track stream
 * 5. Browser-direct Archive.org title-matched full MP3
 * 6. Official iTunes AAC stream fallback (direct previewUrl or live iTunes lookup)
 */
export async function resolvePlayableStreamInfo(
  track: Track,
  opts: ResolveStreamOptions = {}
): Promise<ResolvedStreamInfo | null> {
  if (!track) return null;
  const excluded = new Set((opts.excludeUrls || []).filter(Boolean));
  const isExcluded = (u?: string | null) => Boolean(u && excluded.has(u));

  // 1. Offline-First Priority: in-memory Blob/File OR verified Dexie audioBlobs cache
  if (!opts.skipOfflineCache) {
    const offlineFirst = await resolveOfflineFirstTrackSource(track);
    if (offlineFirst.tier === 'dexie-offline' && offlineFirst.url && !isExcluded(offlineFirst.url)) {
      return {
        url: offlineFirst.url,
        duration: track.duration,
        source: 'local-blob',
        isPreview: false,
      };
    }
  }

  const primaryKey = buildSourceCircuitKey(track.id, 'primary');
  const isPrimaryAllowed = streamCircuitBreaker.canAttempt(primaryKey);

  const cacheKey = `${track.title}:::${track.artist || ''}`.toLowerCase().trim();
  if (isPrimaryAllowed && resolvedStreamCache.has(cacheKey)) {
    const cached = resolvedStreamCache.get(cacheKey)!;
    if (!isExcluded(cached.url)) {
      return cached;
    }
  }

  const isLocalHost = isDevLocalServer();

  // 2. Local /songs/ path ONLY on localhost (production hosts do not host static songs)
  if (isLocalHost && track.audioUrl && track.audioUrl.startsWith('/songs/')) {
    try {
      const fileName = decodeURIComponent(track.audioUrl.slice('/songs/'.length));
      const info: ResolvedStreamInfo = {
        url: `/songs/${encodeURIComponent(fileName)}`,
        duration: track.duration,
        source: 'local-server',
        isPreview: false,
      };
      resolvedStreamCache.set(cacheKey, info);
      return info;
    } catch (err) {
      console.warn('[resolvePlayableStream] Decode error:', err);
    }
  }

  // 3. Check if track matches cloud/local catalog item (skip if catalog copy is a 30s preview so we resolve full audio!)
  const catItem = resolveCatalogTrackItem(track.fileName, track.title, track.artist, track.trackNumber);
  const catDuration = catItem?.durationSecs || 0;
  const isCatalogShortPreview = catDuration > 0 && catDuration <= 35;
  if (catItem && catItem.audioUrl && !isCatalogShortPreview && !isExcluded(catItem.audioUrl)) {
    if (isPrimaryAllowed && catItem.audioUrl.startsWith('http')) {
      const info: ResolvedStreamInfo = {
        url: catItem.audioUrl,
        duration: catItem.durationSecs || track.duration,
        source: 'external',
        isPreview: false,
      };
      resolvedStreamCache.set(cacheKey, info);
      return info;
    }
    if (isLocalHost && catItem.audioUrl.startsWith('/songs/')) {
      const info: ResolvedStreamInfo = {
        url: catItem.audioUrl,
        duration: catItem.durationSecs || track.duration,
        source: 'local-server',
        isPreview: false,
      };
      resolvedStreamCache.set(cacheKey, info);
      return info;
    }
  }

  // 4. Direct HTTP/HTTPS audio URL that is already a full external stream (skip if track is a 30s preview)
  const isItunesPreview = !!(
    (track.audioUrl && (
      track.audioUrl.includes('mzstatic.com') ||
      track.audioUrl.includes('itunes.apple.com') ||
      track.audioUrl.includes('/AudioPreview')
    )) ||
    track.isPreview
  );
  const isKnownShortTrack = typeof track.duration === 'number' && track.duration > 0 && track.duration <= 35;

  if (
    isPrimaryAllowed &&
    track.audioUrl &&
    track.audioUrl.startsWith('http') &&
    !isExcluded(track.audioUrl) &&
    !isItunesPreview &&
    !isKnownShortTrack &&
    !track.audioUrl.includes('/api/stream')
  ) {
    const info: ResolvedStreamInfo = {
      url: track.audioUrl,
      duration: track.duration,
      source: 'external',
      isPreview: false,
      isHls: Boolean(track.isHls),
    };
    return info;
  }

  // 5. Clean search terms for worldwide full-track resolution
  const cleanTitle = (track.title || '')
    .replace(/^\d+\s*[-_.]\s*/, '')
    .replace(/\(.*?\)/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/ft\..*$/i, '')
    .replace(/feat\..*$/i, '')
    .trim();

  const cleanArtist = (track.artist || '')
    .replace(/feat\..*$/i, '')
    .replace(/ft\..*$/i, '')
    .replace(/,.*$/, '')
    .trim();

  const fullStreamQuery = `${cleanArtist} ${cleanTitle}`.trim();
  const previewParam = track.previewUrl || (isItunesPreview ? track.audioUrl : '') || '';

  // 5A. Query backend /api/stream on localhost, Vercel, or custom VITE_STREAM_API_BASE (never on bare static github.io)
  const jsonStreamUrl = buildStreamApiUrl(fullStreamQuery, previewParam, { formatJson: true });
  if (jsonStreamUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9500);
      const res = await fetch(jsonStreamUrl, { signal: controller.signal });
      clearTimeout(timer);

      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const data = await res.json();
          if (data.success && data.url && !isExcluded(data.url)) {
            const isHls =
              Boolean(data.isHls) ||
              /\.m3u8(\?|$)/i.test(data.url) ||
              String(data.url).includes('media-streaming.soundcloud.cloud');
            const info: ResolvedStreamInfo = {
              url: data.url,
              duration: data.duration || track.duration,
              source: (data.source as any) || (data.isPreview ? 'itunes-preview' : 'soundcloud-cdn'),
              isPreview: !!data.isPreview,
              isHls,
            };
            if (info.duration && info.duration > 35) {
              track.duration = info.duration;
            }
            track.isPreview = info.isPreview;
            track.isHls = info.isHls;
            resolvedStreamCache.set(cacheKey, info);
            return info;
          }
        }
      }
    } catch (err) {
      console.warn('[resolvePlayableStream] API stream resolution error:', err);
    }
  }

  // 5B. Browser-direct full-track fallback (CORS-safe, works on GitHub Pages & Android APK with no backend!)
  // Try Audius Open Network first, then title-matched Archive.org public audio
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    const audRes = await fetch(
      `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(fullStreamQuery)}&app_name=AURA_WAV`,
      { signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (audRes.ok) {
      const audJson = await audRes.json();
      const tracksList = audJson?.data || [];
      const normTitle = cleanStr(cleanTitle);
      const match = tracksList.find((item: any) => {
        const itTitle = cleanStr(item?.title || '');
        const itDur = Number(item?.duration || 0);
        const candidateUrl = item?.id
          ? `https://discoveryprovider.audius.co/v1/tracks/${item.id}/stream?app_name=AURA_WAV`
          : '';
        return (
          item?.is_streamable !== false &&
          itDur > 55 &&
          !isExcluded(candidateUrl) &&
          (itTitle.includes(normTitle) || normTitle.includes(itTitle))
        );
      });
      if (match?.id) {
        const info: ResolvedStreamInfo = {
          url: `https://discoveryprovider.audius.co/v1/tracks/${match.id}/stream?app_name=AURA_WAV`,
          duration: Math.round(match.duration || track.duration || 210),
          source: 'external',
          isPreview: false,
        };
        track.isPreview = false;
        resolvedStreamCache.set(cacheKey, info);
        return info;
      }
    }
  } catch {}

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4500);
    const arcRes = await fetch(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`${fullStreamQuery} mediatype:audio`)}&fl[]=identifier,title&rows=3&page=1&output=json`,
      { signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (arcRes.ok) {
      const arcJson = await arcRes.json();
      const docs = arcJson?.response?.docs || [];
      const normTitle = cleanStr(cleanTitle);
      const titleTokens = normTitle.split(/\s+/).filter((w) => w.length >= 3);
      for (const doc of docs) {
        if (!doc?.identifier) continue;
        const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`);
        if (!metaRes.ok) continue;
        const metaJson = await metaRes.json();
        const files = metaJson?.result || [];
        const docNormTitle = cleanStr(doc.title || '');
        const mp3 = files.find((f: any) => {
          if (typeof f?.name !== 'string' || !f.name.toLowerCase().endsWith('.mp3')) return false;
          const sz = Number(f.size || 0);
          if (sz < 650000 || sz > 25 * 1024 * 1024) return false; // reject tiny previews & 1-hour podcasts
          const fNorm = cleanStr(f.name);
          const candidateText = `${docNormTitle} ${fNorm}`;
          if (normTitle.length >= 3 && candidateText.includes(normTitle)) return true;
          return titleTokens.length >= 2 && titleTokens.every((tok) => candidateText.includes(tok));
        });
        if (mp3?.name) {
          const arcUrl = `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(mp3.name)}`;
          if (isExcluded(arcUrl)) continue;
          const info: ResolvedStreamInfo = {
            url: arcUrl,
            duration: Math.round(parseFloat(mp3.length || '210')),
            source: 'archive-org',
            isPreview: false,
          };
          track.isPreview = false;
          resolvedStreamCache.set(cacheKey, info);
          return info;
        }
      }
    }
  } catch {}

  // 6. If track had a short/preview fallback URL (or live iTunes lookup when previewUrl was not stored), return it as last resort
  if (isKnownShortTrack && track.audioUrl && track.audioUrl.startsWith('http') && !isExcluded(track.audioUrl)) {
    return {
      url: track.audioUrl,
      duration: track.duration,
      source: 'external',
      isPreview: true,
    };
  }

  if (previewParam && !isExcluded(previewParam)) {
    const previewInfo: ResolvedStreamInfo = {
      url: previewParam,
      duration: 30,
      source: 'itunes-preview',
      isPreview: true,
    };
    track.isPreview = true;
    resolvedStreamCache.set(cacheKey, previewInfo);
    return previewInfo;
  }

  // 6B. Live CORS-safe iTunes lookup so saved online songs without previewUrl never dead-end
  if (fullStreamQuery) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const itRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(fullStreamQuery)}&entity=song&limit=3`,
        { signal: ctrl.signal }
      );
      clearTimeout(timer);
      if (itRes.ok) {
        const itJson = await itRes.json();
        const hit = (itJson?.results || []).find((r: any) => r?.previewUrl && !isExcluded(r.previewUrl));
        if (hit?.previewUrl) {
          const previewInfo: ResolvedStreamInfo = {
            url: hit.previewUrl,
            duration: 30,
            source: 'itunes-preview',
            isPreview: true,
          };
          track.previewUrl = hit.previewUrl;
          track.isPreview = true;
          resolvedStreamCache.set(cacheKey, previewInfo);
          return previewInfo;
        }
      }
    } catch {}
  }

  const directFallbackUrl = buildStreamApiUrl(fullStreamQuery, '');
  if (directFallbackUrl) {
    const fallbackInfo: ResolvedStreamInfo = {
      url: directFallbackUrl,
      duration: track.duration,
      source: 'soundcloud-cdn',
      isPreview: false,
    };
    resolvedStreamCache.set(cacheKey, fallbackInfo);
    return fallbackInfo;
  }

  return null;
}

/**
 * Resolves a high-bitrate playable audio stream URL for any track.
 */
export async function resolvePlayableStream(track: Track): Promise<string | null> {
  const info = await resolvePlayableStreamInfo(track);
  return info ? info.url : null;
}

