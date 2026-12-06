// Vercel Serverless Function (ESM) — Resilient Stream Resolver with Strict SSRF Allowlist & Timeout Guards

const streamCache = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const CLIENT_ID_TTL_MS = 30 * 60 * 1000; // 30 minutes
const UPSTREAM_TIMEOUT_MS = 8000;

let cachedClientId = null;
let clientIdExpiry = 0;

export const ALLOWED_SOUNDCLOUD_HOSTS = new Set([
  'soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
  'api-v2.soundcloud.com',
]);

export function resetResolverCachesForTests() {
  streamCache.clear();
  cachedClientId = null;
  clientIdExpiry = 0;
}

/**
 * Rejects localhost, reserved, loopback, link-local, RFC1918, ULA IPv6, and obfuscated numeric IPs.
 */
export function isPrivateOrReservedHostname(hostname) {
  if (!hostname || typeof hostname !== 'string') return true;
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // Obfuscated single-integer / hex / octal IP representations (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  // IPv6 loopback, link-local, unique-local, unspecified, or IPv4-mapped addresses
  if (host.includes(':')) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }

  // Strict dotted IPv4 check (also block octal-prefixed segments like 0177.0.0.1)
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    if (parts.some((p) => p.length > 1 && p.startsWith('0'))) {
      return true;
    }
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = nums;
    if (
      a === 0 || // 0.0.0.0/8
      a === 10 || // 10.0.0.0/8
      a === 127 || // 127.0.0.0/8 loopback
      (a === 169 && b === 254) || // 169.254.0.0/16 link-local / metadata
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
      (a === 192 && b === 168) || // 192.168.0.0/16
      (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
      a >= 224 // multicast / reserved
    ) {
      return true;
    }
  }

  return false;
}

function isAllowedPreviewHost(host) {
  return (
    ALLOWED_SOUNDCLOUD_HOSTS.has(host) ||
    host === 'audio-ssl.itunes.apple.com' ||
    host.endsWith('.mzstatic.com') ||
    host.endsWith('.sndcdn.com')
  );
}

/**
 * Validates an HTTPS URL strictly against SSRF allowlist rules.
 */
export function validateStreamUrl(rawUrl, mode = 'soundcloud') {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'Empty URL' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Malformed URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only HTTPS URLs are permitted' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials are forbidden' };
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrReservedHostname(host)) {
    return { valid: false, reason: 'Private or reserved hosts are forbidden' };
  }

  const allowed =
    mode === 'preview' ? isAllowedPreviewHost(host) : ALLOWED_SOUNDCLOUD_HOSTS.has(host);
  if (!allowed) {
    return { valid: false, reason: `Host "${host}" is not on the allowlist` };
  }

  return { valid: true, url: parsed.toString() };
}

function isSoundCloudAssetScriptUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrReservedHostname(host)) return false;
    return host.endsWith('.sndcdn.com') || ALLOWED_SOUNDCLOUD_HOSTS.has(host);
  } catch {
    return false;
  }
}

function isSafeRedirectTarget(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || /[\r\n]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrReservedHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, acceptType = 'application/json', timeoutMs = UPSTREAM_TIMEOUT_MS) {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: acceptType,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    // Guard against upstream shortlinks redirecting into private/reserved address space
    if (response.url && !isSafeRedirectTarget(response.url)) {
      return { status: 403, data: null, error: 'DISALLOWED_REDIRECT_TARGET' };
    }

    if (acceptType === 'application/json') {
      const data = await response.json().catch(() => null);
      return { status: response.status, data, error: null };
    }
    const text = await response.text().catch(() => '');
    return { status: response.status, data: text, error: null };
  } catch (err) {
    return {
      status: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 504 : 503,
      data: null,
      error: err?.name || 'UPSTREAM_ERROR',
    };
  }
}

async function getWorkingClientId(forceRefresh = false) {
  const envClientId = process.env.SOUNDCLOUD_CLIENT_ID?.trim();
  if (envClientId) {
    return envClientId;
  }

  if (!forceRefresh && cachedClientId && clientIdExpiry > Date.now()) {
    return cachedClientId;
  }

  try {
    const page = await fetchWithTimeout('https://soundcloud.com', 'text/html', UPSTREAM_TIMEOUT_MS);
    if (typeof page.data !== 'string' || !page.data) {
      return null;
    }

    const scriptUrls = [...page.data.matchAll(/src="(https:\/\/[^"]+\.js)"/g)]
      .map((m) => m[1])
      .filter(isSoundCloudAssetScriptUrl)
      .slice(-5)
      .reverse();

    for (const scriptUrl of scriptUrls) {
      const scriptRes = await fetchWithTimeout(scriptUrl, 'text/plain', 5000);
      if (typeof scriptRes.data === 'string' && scriptRes.data) {
        const match = scriptRes.data.match(/client_id[:=]"([a-zA-Z0-9]{24,48})"/);
        if (match && match[1]) {
          cachedClientId = match[1];
          clientIdExpiry = Date.now() + CLIENT_ID_TTL_MS;
          return cachedClientId;
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

function cleanQueryString(q) {
  return String(q || '')
    .replace(/[([][^\])]*[)\]]/g, ' ')
    .replace(/ft\.?|feat\.?|remix|official|video|lyrics/gi, ' ')
    .replace(/[^\w\s\u0600-\u06FF-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFullPlayableSoundCloudTrack(track) {
  if (!track || typeof track !== 'object') return false;
  const policy = String(track.policy || '').toUpperCase();
  if (policy === 'SNIP' || policy === 'BLOCK') return false;
  const durationMs = Number(track.duration || 0);
  if (durationMs <= 50000) return false;
  const transcodings = track.media?.transcodings || [];
  return transcodings.some(
    (t) => t?.url && !t.snipped && !String(t.url).includes('/preview/')
  );
}

const PENALTY_TERMS = [
  '8d',
  'slowed',
  'reverb',
  'nightcore',
  'sped up',
  'karaoke',
  'instrumental',
  'cover',
  'mashup',
  'tutorial',
  'ringtone',
  'live',
  'remix',
];

function scoreSoundCloudCandidate(track, query) {
  const cleanQ = cleanQueryString(query).toLowerCase();
  const qTokens = cleanQ.split(/\s+/).filter((w) => w.length >= 2);
  const title = cleanQueryString(track.title || '').toLowerCase();
  const user = cleanQueryString(track.user?.username || '').toLowerCase();
  const combined = `${title} ${user}`;

  let score = 0;
  for (const tok of qTokens) {
    if (title.includes(tok)) score += 3;
    else if (user.includes(tok)) score += 2;
  }

  // Penalize covers / 8D / slowed / remixes unless explicitly requested
  for (const pen of PENALTY_TERMS) {
    if (combined.includes(pen) && !cleanQ.includes(pen)) {
      score -= 4;
    }
  }

  // Prefer progressive non-snipped over HLS when otherwise equal
  const transcodings = (track.media?.transcodings || []).filter(
    (t) => t?.url && !t.snipped && !String(t.url).includes('/preview/')
  );
  if (transcodings.some((t) => t.format?.protocol === 'progressive')) {
    score += 2;
  }

  // Prefer normal song lengths (1.5 to 9 minutes)
  const durSec = Math.round((track.duration || 0) / 1000);
  if (durSec >= 90 && durSec <= 540) score += 2;

  return score;
}

async function resolveTrackCandidate(track, clientId) {
  if (!isFullPlayableSoundCloudTrack(track)) return null;

  const transcodings = (track?.media?.transcodings || []).filter(
    (t) => t?.url && !t.snipped && !String(t.url).includes('/preview/')
  );

  // Order of preference:
  // 1. Progressive MP3/AAC (direct <audio> playback everywhere)
  // 2. HLS AAC 160k (audio/mp4 — CORS '*' supported via hls.js & native Safari)
  // 3. HLS MP3 / MPEG
  const selected =
    transcodings.find((t) => t.format?.protocol === 'progressive') ||
    transcodings.find(
      (t) =>
        t.format?.protocol === 'hls' &&
        String(t.format?.mime_type || '').includes('audio/mp4')
    ) ||
    transcodings.find(
      (t) =>
        t.format?.protocol === 'hls' &&
        String(t.format?.mime_type || '').includes('mpeg')
    ) ||
    transcodings.find((t) => t.format?.protocol === 'hls');

  if (!selected?.url) return null;
  const checkTranscoding = validateStreamUrl(selected.url, 'soundcloud');
  if (!checkTranscoding.valid) return null;

  const streamRes = await fetchWithTimeout(
    `${checkTranscoding.url}?client_id=${encodeURIComponent(clientId)}`,
    'application/json',
    UPSTREAM_TIMEOUT_MS
  );
  if (streamRes.status === 401 || streamRes.status === 403) {
    return { unauthorized: true };
  }
  if (streamRes.data?.url) {
    const isHls =
      selected.format?.protocol === 'hls' ||
      /\.m3u8(\?|$)/i.test(streamRes.data.url) ||
      String(streamRes.data.url).includes('media-streaming.soundcloud.cloud');
    return {
      stream: {
        url: streamRes.data.url,
        duration: Math.round((track.duration || 0) / 1000),
        title: track.title,
        source: 'soundcloud-cdn',
        isPreview: false,
        isHls,
      },
    };
  }
  return null;
}

async function resolveViaSoundCloud({ query, targetUrl }, isRetry = false) {
  let clientId = await getWorkingClientId(isRetry);
  if (!clientId) {
    return { stream: null, unavailable: true };
  }

  const endpoint = targetUrl
    ? `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(targetUrl)}&client_id=${encodeURIComponent(clientId)}`
    : `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(cleanQueryString(query))}&client_id=${encodeURIComponent(clientId)}&limit=20`;

  const res = await fetchWithTimeout(endpoint, 'application/json', UPSTREAM_TIMEOUT_MS);

  if ((res.status === 401 || res.status === 403) && !isRetry && !process.env.SOUNDCLOUD_CLIENT_ID) {
    cachedClientId = null;
    clientIdExpiry = 0;
    return resolveViaSoundCloud({ query, targetUrl }, true);
  }

  if (res.status >= 500 || res.status === 0) {
    return { stream: null, unavailable: true };
  }

  const collection = targetUrl
    ? (res.data?.media ? [res.data] : [])
    : (res.data?.collection || []);

  if (collection.length === 0) {
    return { stream: null, unavailable: false };
  }

  // Strictly reject SoundCloud Go+ 30-second SNIP previews — ONLY accept full non-snipped tracks
  const candidates = collection
    .filter(isFullPlayableSoundCloudTrack)
    .sort((a, b) => scoreSoundCloudCandidate(b, query || '') - scoreSoundCloudCandidate(a, query || ''))
    .slice(0, 8);

  for (const track of candidates) {
    const resolved = await resolveTrackCandidate(track, clientId);
    if (resolved?.unauthorized && !isRetry && !process.env.SOUNDCLOUD_CLIENT_ID) {
      cachedClientId = null;
      clientIdExpiry = 0;
      return resolveViaSoundCloud({ query, targetUrl }, true);
    }
    if (resolved?.stream) {
      return { stream: resolved.stream, unavailable: false };
    }
  }

  return { stream: null, unavailable: false };
}

async function resolveViaAudius(query) {
  const cleanQ = cleanQueryString(query);
  if (!cleanQ) return { stream: null, unavailable: false };
  const searchUrl = `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(cleanQ)}&app_name=AURA_WAV`;
  const res = await fetchWithTimeout(searchUrl, 'application/json', UPSTREAM_TIMEOUT_MS);
  if (res.status >= 500 || res.status === 0) {
    return { stream: null, unavailable: true };
  }
  const tracks = res.data?.data || [];
  const valid = tracks.find((t) => t.is_streamable !== false && (t.duration || 0) > 60);
  if (valid?.id) {
    return {
      stream: {
        url: `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(valid.id)}/stream?app_name=AURA_WAV`,
        duration: Math.round(valid.duration || 210),
        title: valid.title || query,
        source: 'audius-open',
        isPreview: false,
      },
      unavailable: false,
    };
  }
  return { stream: null, unavailable: false };
}

async function resolveViaArchive(query) {
  const cleanQ = cleanQueryString(query);
  if (!cleanQ) return { stream: null, unavailable: false };
  const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(cleanQ + ' mediatype:audio')}&fl[]=identifier,title,duration&rows=3&page=1&output=json`;
  const res = await fetchWithTimeout(searchUrl, 'application/json', UPSTREAM_TIMEOUT_MS);
  if (res.status >= 500 || res.status === 0) {
    return { stream: null, unavailable: true };
  }
  const docs = res.data?.response?.docs || [];
  for (const doc of docs) {
    if (!doc?.identifier) continue;
    const metaUrl = `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`;
    const metaRes = await fetchWithTimeout(metaUrl, 'application/json', UPSTREAM_TIMEOUT_MS);
    const files = metaRes.data?.result || [];
    const mp3 = files.find(
      (f) => f.name?.toLowerCase().endsWith('.mp3') && (f.length || Number(f.size || 0) > 1000000)
    );
    if (mp3?.name) {
      return {
        stream: {
          url: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(mp3.name)}`,
          duration: Math.round(parseFloat(mp3.length || doc.duration || '240')),
          title: doc.title || query,
          source: 'archive-org',
          isPreview: false,
        },
        unavailable: false,
      };
    }
  }
  return { stream: null, unavailable: false };
}

async function resolveViaItunes(query) {
  const cleanQ = cleanQueryString(query);
  if (!cleanQ) return { stream: null, unavailable: false };
  const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQ)}&entity=song&limit=1`;
  const res = await fetchWithTimeout(itunesUrl, 'application/json', UPSTREAM_TIMEOUT_MS);
  if (res.status >= 500 || res.status === 0) {
    return { stream: null, unavailable: true };
  }
  const item = res.data?.results?.[0];
  if (item?.previewUrl) {
    return {
      stream: {
        url: item.previewUrl,
        duration: 30,
        title: item.trackName || query,
        source: 'itunes-preview',
        isPreview: true,
      },
      unavailable: false,
    };
  }
  return { stream: null, unavailable: false };
}

function sendJson(res, statusCode, body, cacheControl = 'no-store') {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const host = req.headers?.host || 'aura-wav.vercel.app';
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/api/stream', `https://${host}`);
  } catch {
    sendJson(res, 400, { error: 'INVALID_REQUEST_URL' });
    return;
  }

  const query = (parsedUrl.searchParams.get('query') || parsedUrl.searchParams.get('q') || '').trim().slice(0, 240);
  const rawScUrl = (parsedUrl.searchParams.get('url') || '').trim();
  const rawPreview = (parsedUrl.searchParams.get('preview') || '').trim();
  const format = (parsedUrl.searchParams.get('format') || '').trim();

  if (rawScUrl) {
    const check = validateStreamUrl(rawScUrl, 'soundcloud');
    if (!check.valid) {
      sendJson(res, 400, { error: 'INVALID_STREAM_URL', message: check.reason });
      return;
    }
  }

  if (rawPreview) {
    const check = validateStreamUrl(rawPreview, 'preview');
    if (!check.valid) {
      sendJson(res, 400, { error: 'INVALID_PREVIEW_URL', message: check.reason });
      return;
    }
  }

  if (!query && !rawScUrl && !rawPreview) {
    sendJson(res, 400, { error: 'MISSING_PARAMETERS', message: 'Provide query or validated url parameter' });
    return;
  }

  const cacheKey = `${rawScUrl}|${query}|${rawPreview}`.toLowerCase();
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (format === 'json') {
      sendJson(
        res,
        200,
        { success: true, ...cached },
        'public, max-age=1800, stale-while-revalidate=3600'
      );
      return;
    }
    res.writeHead(307, {
      Location: cached.url,
      'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return;
  }

  let resolved = null;
  let anyUpstreamUnavailable = false;

  if (rawScUrl || query) {
    const sc = await resolveViaSoundCloud({ query, targetUrl: rawScUrl || undefined });
    resolved = sc.stream;
    if (sc.unavailable) anyUpstreamUnavailable = true;
  }

  if (!resolved && query) {
    const audius = await resolveViaAudius(query);
    resolved = audius.stream;
    if (audius.unavailable) anyUpstreamUnavailable = true;
  }

  if (!resolved && query) {
    const archive = await resolveViaArchive(query);
    resolved = archive.stream;
    if (archive.unavailable) anyUpstreamUnavailable = true;
  }

  if (!resolved && rawPreview) {
    resolved = {
      url: rawPreview,
      duration: 30,
      title: query || 'Preview Stream',
      source: 'itunes-preview',
      isPreview: true,
    };
  }

  if (!resolved && query) {
    const itunes = await resolveViaItunes(query);
    resolved = itunes.stream;
    if (itunes.unavailable) anyUpstreamUnavailable = true;
  }

  if (resolved?.url && isSafeRedirectTarget(resolved.url)) {
    if (streamCache.size >= 300) {
      const oldestKey = streamCache.keys().next().value;
      if (oldestKey) streamCache.delete(oldestKey);
    }
    streamCache.set(cacheKey, {
      url: resolved.url,
      duration: resolved.duration,
      title: resolved.title,
      source: resolved.source,
      isPreview: Boolean(resolved.isPreview),
      isHls: Boolean(resolved.isHls),
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    if (format === 'json') {
      sendJson(
        res,
        200,
        { success: true, ...resolved },
        'public, max-age=1800, stale-while-revalidate=3600'
      );
      return;
    }

    res.writeHead(307, {
      Location: resolved.url,
      'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return;
  }

  if (anyUpstreamUnavailable) {
    sendJson(res, 503, {
      error: 'STREAM_RESOLVER_UNAVAILABLE',
      message: 'Upstream stream resolver is temporarily unavailable.',
    });
    return;
  }

  sendJson(res, 404, {
    error: 'STREAM_NOT_FOUND',
    message: 'Audio stream not found for requested query.',
  });
}
