import type { IncomingMessage, ServerResponse } from 'http';
import http from 'http';
import https from 'https';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { URL } from 'url';

// In-memory cache for resolved stream URLs to avoid re-invoking yt-dlp repeatedly
interface CachedStream {
  url: string;
  expiresAt: number;
}
const streamUrlCache = new Map<string, CachedStream>();

// Cache directory for downloaded/streamed audio tracks (kept outside public/ so builds & APKs stay lean)
const CACHE_DIR = path.resolve(process.cwd(), '.stream-cache');
const PUBLIC_SONGS_DIR = path.resolve(process.cwd(), 'public', 'songs');
const SONGS_DIR = fs.existsSync(PUBLIC_SONGS_DIR)
  ? PUBLIC_SONGS_DIR
  : path.resolve(process.cwd(), '..', 'Liked_Songs');

// Ensure cache directory exists
if (!fs.existsSync(CACHE_DIR)) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch {}
}

const activeDownloads = new Set<string>();

function triggerBackgroundDownload(query: string, targetPath: string): void {
  if (activeDownloads.has(query) || fs.existsSync(targetPath)) return;
  activeDownloads.add(query);

  const cleanQ = query.trim().slice(0, 200);
  const args = [
    '-f',
    '140/ba[ext=m4a]/ba[ext=mp3]/ba/b',
    '--no-playlist',
    '--no-warnings',
    '--extractor-args',
    'youtube:player_client=android,web',
    '-o',
    targetPath,
    '--',
    `ytsearch1:${cleanQ} audio`,
  ];

  const child = spawn('yt-dlp', args, {
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });

  child.on('close', (code) => {
    activeDownloads.delete(query);
    if (code === 0 && fs.existsSync(targetPath)) {
      console.log(`[StreamServer] Background download cached: ${path.basename(targetPath)}`);
    }
  });

  child.on('error', () => {
    activeDownloads.delete(query);
  });
}

function cleanFilename(str: string): string {
  const cleaned = str
    .replace(/\.\.+/g, '_')
    .replace(/[^\w\s\u0600-\u06FF-]/gi, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[._\s]+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || 'track';
}

function resolveSafeCachePath(baseName: string, ext: 'm4a' | 'mp3'): string | null {
  const safeBase = cleanFilename(baseName);
  const resolved = path.resolve(CACHE_DIR, `${safeBase}.${ext}`);
  if (!resolved.startsWith(CACHE_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

function isAllowedRemotePreviewUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^(\d+\.){3}\d+$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return (
      host === 'audio-ssl.itunes.apple.com' ||
      host.endsWith('.mzstatic.com') ||
      host.endsWith('.sndcdn.com') ||
      host === 'soundcloud.com' ||
      host === 'm.soundcloud.com'
    );
  } catch {
    return false;
  }
}

/**
 * Searches public/songs/ for an existing local audio file matching the query.
 */
function findExistingLocalSong(query: string): string | null {
  if (!fs.existsSync(SONGS_DIR)) return null;

  try {
    const files = fs.readdirSync(SONGS_DIR);
    const cleanQ = query.toLowerCase().replace(/[^\w\s\u0600-\u06FF]/gi, ' ').trim();
    const tokens = cleanQ.split(/\s+/).filter(t => t.length > 2);

    if (tokens.length === 0) return null;

    // 1. Check exact match (skip truncated 30s preview files < 650KB)
    for (const file of files) {
      if (file.endsWith('.part') || file.endsWith('.ytdl')) continue;
      const cleanF = file.toLowerCase().replace(/[^\w\s\u0600-\u06FF]/gi, ' ');
      if (cleanF.includes(cleanQ)) {
        const fullPath = path.join(SONGS_DIR, file);
        try {
          if (fs.statSync(fullPath).size < 650_000) continue;
        } catch {
          continue;
        }
        return fullPath;
      }
    }

    // 2. Check if all query tokens match filename (skip truncated 30s preview files < 650KB)
    for (const file of files) {
      if (file.endsWith('.part') || file.endsWith('.ytdl')) continue;
      const cleanF = file.toLowerCase().replace(/[^\w\s\u0600-\u06FF]/gi, ' ');
      const allTokensMatch = tokens.every(t => cleanF.includes(t));
      if (allTokensMatch) {
        const fullPath = path.join(SONGS_DIR, file);
        try {
          if (fs.statSync(fullPath).size < 650_000) continue;
        } catch {
          continue;
        }
        return fullPath;
      }
    }
  } catch (err) {
    console.warn('[StreamServer] Error searching local songs:', err);
  }

  return null;
}

/**
 * Resolves a full-length YouTube audio stream URL using yt-dlp via spawn (UTF-8 safe for Arabic).
 * Prioritizes format 140 (AAC / m4a) which is universally compatible with iOS, Safari, CarPlay, Android & Windows.
 */
function resolveStreamUrlViaYtDlp(query: string): Promise<string> {
  const cacheKey = query.toLowerCase().trim();
  const cached = streamUrlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.url);
  }

  return new Promise((resolve, reject) => {
    const cleanQ = query.trim().slice(0, 200);
    const args = [
      '-f',
      '140/ba[ext=m4a]/ba[ext=mp3]/ba/b',
      '--no-playlist',
      '--no-warnings',
      '--match-filter',
      'duration > 55 & duration < 720',
      '--extractor-args',
      'youtube:player_client=android,web',
      '-g',
      '--',
      `ytsearch1:${cleanQ} audio`,
    ];

    const child = spawn('yt-dlp', args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });

    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      reject(new Error(`yt-dlp timeout for query: ${cleanQ}`));
    }, 15000);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && stdout) {
        const lines = stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('http'));
        if (lines.length > 0) {
          const directUrl = lines[0];
          // Cache URL for 3 hours (GoogleVideo URLs expire in ~6 hours)
          streamUrlCache.set(cacheKey, {
            url: directUrl,
            expiresAt: Date.now() + 3 * 3600 * 1000,
          });
          resolve(directUrl);
          return;
        }
      }
      reject(new Error(`yt-dlp failed (code ${code}): ${stderr || 'No stream URL'}`));
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Streams a local audio file with full HTTP Range request support (206 Partial Content).
 */
function streamLocalFile(filePath: string, req: IncomingMessage, res: ServerResponse): void {
  try {
    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const range = req.headers.range;

    const ext = path.extname(filePath).toLowerCase();
    const contentType = ext === '.webm' ? 'audio/webm' : ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg';

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Length': totalSize,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      res.end();
      return;
    }

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

      if (start >= totalSize || end >= totalSize || start > end) {
        res.writeHead(416, {
          'Content-Range': `bytes */${totalSize}`,
          'Access-Control-Allow-Origin': '*',
        });
        res.end();
        return;
      }

      const chunksize = end - start + 1;
      const fileStream = fs.createReadStream(filePath, { start, end });

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });

      fileStream.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': totalSize,
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });

      fs.createReadStream(filePath).pipe(res);
    }
  } catch (err) {
    console.error('[StreamServer] Error streaming local file:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Access-Control-Allow-Origin': '*' });
      res.end('File read error');
    }
  }
}

/**
 * Proxies a remote audio stream to client with full Range support, CORS headers, and redirect following.
 */
function proxyRemoteAudio(
  targetUrl: string,
  req: IncomingMessage,
  res: ServerResponse,
  redirectCount = 0
): void {
  if (redirectCount > 5) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Access-Control-Allow-Origin': '*' });
      res.end('Too many redirects');
    }
    return;
  }

  try {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'http:' ? http : https;
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: '*/*',
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const remoteReq = client.get(targetUrl, { headers }, (remoteRes) => {
      // Follow redirects
      if (
        (remoteRes.statusCode === 301 ||
          remoteRes.statusCode === 302 ||
          remoteRes.statusCode === 303 ||
          remoteRes.statusCode === 307 ||
          remoteRes.statusCode === 308) &&
        remoteRes.headers.location
      ) {
        const nextUrl = new URL(remoteRes.headers.location, targetUrl).toString();
        proxyRemoteAudio(nextUrl, req, res, redirectCount + 1);
        return;
      }

      const rawType = (remoteRes.headers['content-type'] || '').toLowerCase();
      let contentType = 'audio/mp4';
      if (rawType.includes('webm') || targetUrl.includes('.webm') || targetUrl.includes('mime=audio%2Fwebm')) {
        contentType = 'audio/webm';
      } else if (rawType.includes('mpeg') || rawType.includes('mp3') || targetUrl.includes('.mp3')) {
        contentType = 'audio/mpeg';
      } else {
        contentType = 'audio/mp4';
      }

      const statusCode = remoteRes.statusCode || 200;
      const responseHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
      };

      if (remoteRes.headers['content-length']) {
        responseHeaders['Content-Length'] = remoteRes.headers['content-length'];
      }
      if (remoteRes.headers['content-range']) {
        responseHeaders['Content-Range'] = remoteRes.headers['content-range'];
      }

      res.writeHead(statusCode, responseHeaders);

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      remoteRes.pipe(res);
    });

    remoteReq.on('error', (err) => {
      console.error('[StreamServer] Remote proxy error:', err);
      if (!res.headersSent) {
        res.writeHead(502, { 'Access-Control-Allow-Origin': '*' });
        res.end('Remote stream proxy error');
      }
    });
  } catch (err) {
    console.error('[StreamServer] Invalid proxy URL:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Access-Control-Allow-Origin': '*' });
      res.end('Stream URL error');
    }
  }
}

// Dynamic SoundCloud client ID holder (always fetched live on first use)
let scClientId = '';
let scClientIdExpiry = 0;

async function getWorkingSoundCloudClientId(forceRefresh = false): Promise<string> {
  if (!forceRefresh && scClientId && scClientIdExpiry > Date.now()) return scClientId;
  try {
    const pageRes = await fetch('https://soundcloud.com', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(8000),
    });
    const html = await pageRes.text();
    const scriptUrls = [...html.matchAll(/src="(https:\/\/[^"]+\.js)"/g)].map(m => m[1]);
    for (const s of scriptUrls.slice(-6).reverse()) {
      const sRes = await fetch(s, { signal: AbortSignal.timeout(5000) });
      const jsText = await sRes.text();
      const m = jsText.match(/client_id[:=]"([a-zA-Z0-9]{24,48})"/);
      if (m) {
        scClientId = m[1];
        scClientIdExpiry = Date.now() + 6 * 3600 * 1000;
        return scClientId;
      }
    }
  } catch {}
  return scClientId;
}

async function resolveViaSoundCloud(
  query: string,
  isRetry = false
): Promise<{ url: string; duration: number; title: string; isHls: boolean } | null> {
  try {
    const clientId = await getWorkingSoundCloudClientId(isRetry);
    if (!clientId) return null;
    const cleanQ = query
      .replace(/[([][^\])]*[)\]]/g, ' ')
      .replace(/ft\.?|feat\.?|remix|official|video|lyrics/gi, ' ')
      .replace(/[^\w\s\u0600-\u06FF-]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const searchUrl = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(cleanQ)}&client_id=${clientId}&limit=20`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(8000),
    });
    if ((res.status === 401 || res.status === 403) && !isRetry) {
      return resolveViaSoundCloud(query, true);
    }
    if (!res.ok) return null;
    const data: any = await res.json();
    if (!data || !data.collection || data.collection.length === 0) return null;

    // Strictly reject Go+ SNIP / BLOCK / 30s preview tracks
    const fullTracks = data.collection.filter((t: any) => {
      const policy = String(t?.policy || '').toUpperCase();
      if (policy === 'SNIP' || policy === 'BLOCK') return false;
      if (Number(t?.duration || 0) <= 50000) return false;
      const trans = t?.media?.transcodings || [];
      return trans.some((tr: any) => tr?.url && !tr.snipped && !String(tr.url).includes('/preview/'));
    });

    const penaltyTerms = ['8d', 'slowed', 'reverb', 'nightcore', 'sped up', 'karaoke', 'instrumental', 'cover', 'mashup', 'remix'];
    const lowerQ = cleanQ.toLowerCase();
    const qTokens = lowerQ.split(/\s+/).filter((w) => w.length >= 2);

    const ranked = fullTracks
      .map((t: any) => {
        const title = String(t.title || '').toLowerCase();
        const user = String(t.user?.username || '').toLowerCase();
        const combined = `${title} ${user}`;
        let score = 0;
        for (const tok of qTokens) {
          if (title.includes(tok)) score += 3;
          else if (user.includes(tok)) score += 2;
        }
        for (const pen of penaltyTerms) {
          if (combined.includes(pen) && !lowerQ.includes(pen)) score -= 4;
        }
        return { track: t, score };
      })
      .sort((a: any, b: any) => b.score - a.score);

    // Only use SoundCloud immediately when we have a solid non-remix/non-cover match;
    // otherwise let yt-dlp below fetch the exact official full audio track!
    for (const { track, score } of ranked.slice(0, 6)) {
      if (score < 2) continue;
      const trans = (track.media?.transcodings || []).filter(
        (tr: any) => tr?.url && !tr.snipped && !String(tr.url).includes('/preview/')
      );
      const selected =
        trans.find((t: any) => t.format?.protocol === 'progressive') ||
        trans.find((t: any) => t.format?.protocol === 'hls' && String(t.format?.mime_type || '').includes('audio/mp4')) ||
        trans.find((t: any) => t.format?.protocol === 'hls');

      if (selected && selected.url) {
        const streamRes = await fetch(`${selected.url}?client_id=${clientId}`);
        if (streamRes.ok) {
          const sData: any = await streamRes.json();
          if (sData && sData.url) {
            const isHls =
              selected.format?.protocol === 'hls' ||
              /\.m3u8(\?|$)/i.test(sData.url) ||
              String(sData.url).includes('media-streaming.soundcloud.cloud');
            return {
              url: sData.url,
              duration: Math.round(track.duration / 1000),
              title: track.title,
              isHls,
            };
          }
        }
      }
    }
  } catch (err) {
    console.warn('[StreamServer] SoundCloud resolution error:', err);
  }
  return null;
}

/**
 * Handles incoming /api/stream HTTP requests.
 */
export async function handleStreamRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '', 'http://localhost');
  const query = parsedUrl.searchParams.get('query') || parsedUrl.searchParams.get('q') || '';
  const videoId = parsedUrl.searchParams.get('id') || '';
  const previewUrl = parsedUrl.searchParams.get('preview') || '';
  const format = parsedUrl.searchParams.get('format') || '';

  const effectiveQuery = query || (videoId ? `videoId:${videoId}` : '');

  if (!effectiveQuery && !previewUrl) {
    res.writeHead(400, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing query or preview parameter' }));
    return;
  }

  // 1. Check if matching full song exists in public/songs/
  if (effectiveQuery) {
    const localSong = findExistingLocalSong(effectiveQuery);
    if (localSong) {
      if (format === 'json') {
        const relUrl = `/songs/${encodeURIComponent(path.basename(localSong))}`;
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, url: relUrl, source: 'local' }));
        return;
      }
      streamLocalFile(localSong, req, res);
      return;
    }
  }

  // 2. Check if cached in .stream-cache/ (strictly confined inside CACHE_DIR)
  if (effectiveQuery) {
    const safeBase = cleanFilename(effectiveQuery);
    const cachedM4a = resolveSafeCachePath(safeBase, 'm4a');
    const cachedMp3 = resolveSafeCachePath(safeBase, 'mp3');

    if (cachedM4a && fs.existsSync(cachedM4a)) {
      if (format === 'json') {
        const relUrl = `/stream-cache/${encodeURIComponent(`${safeBase}.m4a`)}`;
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, url: relUrl, source: 'cache' }));
        return;
      }
      streamLocalFile(cachedM4a, req, res);
      return;
    }
    if (cachedMp3 && fs.existsSync(cachedMp3)) {
      if (format === 'json') {
        const relUrl = `/stream-cache/${encodeURIComponent(`${safeBase}.mp3`)}`;
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, url: relUrl, source: 'cache' }));
        return;
      }
      streamLocalFile(cachedMp3, req, res);
      return;
    }
  }

  // 3. Fast SoundCloud full-track CDN resolution (never 30s Go+ snips)
  if (effectiveQuery) {
    const scResult = await resolveViaSoundCloud(effectiveQuery);
    if (scResult && scResult.url) {
      if (format === 'json') {
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            url: scResult.url,
            duration: scResult.duration,
            title: scResult.title,
            source: 'soundcloud-cdn',
            isPreview: false,
            isHls: scResult.isHls,
          })
        );
        return;
      }
      // For direct <audio src="/api/stream"> requests, only redirect if progressive (not m3u8)
      if (!scResult.isHls) {
        res.writeHead(307, {
          Location: scResult.url,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=3600',
        });
        res.end();
        return;
      }
    }
  }

  // 4. Resolve direct high-bitrate stream URL via yt-dlp
  if (effectiveQuery) {
    try {
      const streamUrl = await resolveStreamUrlViaYtDlp(effectiveQuery);
      if (format === 'json') {
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, url: streamUrl, source: 'yt-dlp' }));
        return;
      }
      proxyRemoteAudio(streamUrl, req, res);

      // Trigger background download to local cache as universal m4a so future plays/seeks are instant
      const targetCachedPath = resolveSafeCachePath(effectiveQuery, 'm4a');
      if (targetCachedPath) {
        triggerBackgroundDownload(effectiveQuery, targetCachedPath);
      }
      return;
    } catch (err) {
      console.warn(`[StreamServer] yt-dlp resolution failed for "${effectiveQuery}":`, err);
    }
  }

  // 5. Fallback to allowlisted iTunes/SoundCloud previewUrl only (SSRF protected)
  if (previewUrl) {
    if (!isAllowedRemotePreviewUrl(previewUrl)) {
      res.writeHead(400, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid or disallowed preview URL' }));
      return;
    }
    if (format === 'json') {
      res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, url: previewUrl, duration: 30, source: 'preview' }));
      return;
    }
    proxyRemoteAudio(previewUrl, req, res);
    return;
  }

  res.writeHead(404, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Stream not found' }));
}
