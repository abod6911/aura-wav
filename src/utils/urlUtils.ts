/**
 * Safely normalizes audio and artwork URLs without double-encoding existing
 * `%XX` percent-escapes (such as `%2C`, `%26`, `%2B`, `%20`).
 *
 * Avoids the classic `encodeURI(decodeURI(url))` bug where `decodeURI` skips
 * reserved escapes like `%2C` and `encodeURI` turns them into `%252C` (HTTP 404).
 */
export function normalizeStreamUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }

  // Separate query/hash if present
  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';

  const queryIdx = withoutHash.indexOf('?');
  const basePath = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const queryPart = queryIdx >= 0 ? withoutHash.slice(queryIdx) : '';

  // Encode raw spaces and non-ASCII chars ONLY, preserving valid %XX escapes intact
  const encodedBase = basePath.replace(/(%[0-9A-Fa-f]{2})|([^\x21-\x7E])/g, (match, pct, nonAscii) => {
    if (pct) return pct;
    if (nonAscii) return encodeURIComponent(nonAscii);
    return match;
  }).replace(/ /g, '%20');

  return `${encodedBase}${queryPart}${hashPart}`;
}

/**
 * Normalizes VITE_BASE_PATH consistently:
 * - Unset / '.' / './' -> './' (Capacitor & portable relative bundle default)
 * - '/' -> '/'
 * - 'aura-wav' or '/aura-wav' -> '/aura-wav/'
 */
export function normalizeViteBasePath(rawBase?: string): string {
  const trimmed = (rawBase || '').trim();
  if (!trimmed || trimmed === '.' || trimmed === './') {
    return './';
  }
  const clean = trimmed.replace(/^\/+|\/+$/g, '');
  return clean ? `/${clean}/` : '/';
}

/**
 * Resolves a public static asset path against Vite's `BASE_URL` ('./', '/', or '/<repo>/')
 * without generating broken root-absolute URLs on subpath deployments.
 */
export function resolveBaseAssetUrl(
  assetPath: string,
  baseUrl: string = ((import.meta as any).env?.BASE_URL as string | undefined) || './'
): string {
  if (!assetPath) return `${baseUrl}logo.svg`;
  if (
    assetPath.startsWith('http://') ||
    assetPath.startsWith('https://') ||
    assetPath.startsWith('blob:') ||
    assetPath.startsWith('data:')
  ) {
    return assetPath;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  if (assetPath.startsWith('./')) {
    return `${normalizedBase}${assetPath.slice(2)}`;
  }
  if (assetPath.startsWith('/') && !assetPath.startsWith('//')) {
    return `${normalizedBase}${assetPath.slice(1)}`;
  }
  return `${normalizedBase}${assetPath}`;
}
