import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { normalizeViteBasePath, resolveBaseAssetUrl } from '../utils/urlUtils';
import { buildStreamApiUrl } from '../services/streamingEngine';

describe('Phase 5: GitHub Pages Subpath & Static-Host Deployment Compatibility', () => {
  it('normalizes VITE_BASE_PATH consistently for Capacitor (./), root (/), and GitHub Pages (/aura-wav/)', () => {
    expect(normalizeViteBasePath(undefined)).toBe('./');
    expect(normalizeViteBasePath('')).toBe('./');
    expect(normalizeViteBasePath('./')).toBe('./');
    expect(normalizeViteBasePath('/')).toBe('/');
    expect(normalizeViteBasePath('aura-wav')).toBe('/aura-wav/');
    expect(normalizeViteBasePath('/aura-wav')).toBe('/aura-wav/');
    expect(normalizeViteBasePath('/aura-wav/')).toBe('/aura-wav/');
  });

  it('resolves catalog, cover, SW, and icon URLs safely against root and subpath bases', () => {
    expect(resolveBaseAssetUrl('data/cloudCatalog.json', '/')).toBe('/data/cloudCatalog.json');
    expect(resolveBaseAssetUrl('data/cloudCatalog.json', '/aura-wav/')).toBe(
      '/aura-wav/data/cloudCatalog.json'
    );
    expect(resolveBaseAssetUrl('./covers/001.jpg', '/aura-wav/')).toBe('/aura-wav/covers/001.jpg');
    expect(resolveBaseAssetUrl('/icons/icon-512.png', '/aura-wav/')).toBe(
      '/aura-wav/icons/icon-512.png'
    );
    expect(resolveBaseAssetUrl('./sw.js', './')).toBe('./sw.js');
    expect(resolveBaseAssetUrl('https://cdn.example.com/art.jpg', '/aura-wav/')).toBe(
      'https://cdn.example.com/art.jpg'
    );
  });

  it('skips /api/stream probing on static github.io hosts without VITE_STREAM_API_BASE and honors custom base when configured', () => {
    const ghNoApi = buildStreamApiUrl('Fairuz Li Beirut', '', {
      apiBase: '',
      isLocalHost: false,
      hostname: 'abod6911.github.io',
      formatJson: true,
    });
    expect(ghNoApi).toBeNull();

    const ghWithApi = buildStreamApiUrl('Fairuz Li Beirut', '', {
      apiBase: 'https://aura-stream-api.vercel.app/',
      isLocalHost: false,
      hostname: 'abod6911.github.io',
      formatJson: true,
    });
    expect(ghWithApi).toContain('https://aura-stream-api.vercel.app/api/stream?');
    expect(ghWithApi).toContain('format=json');

    const localDev = buildStreamApiUrl('Eminem Lose Yourself', '', {
      apiBase: '',
      isLocalHost: true,
      hostname: 'localhost',
    });
    expect(localDev).toContain('/api/stream?');
  });

  it('provisions GitHub Actions Pages workflow running test, lint, and subpath build with SPA fallback & no hardcoded secrets', () => {
    const wfPath = path.resolve(process.cwd(), '.github/workflows/deploy-gh-pages.yml');
    expect(fs.existsSync(wfPath)).toBe(true);
    const yaml = fs.readFileSync(wfPath, 'utf8');

    expect(yaml).toContain('actions/checkout@v4');
    expect(yaml).toContain('actions/setup-node@v4');
    expect(yaml).toContain('actions/configure-pages@v5');
    expect(yaml).toContain('actions/upload-pages-artifact@v3');
    expect(yaml).toContain('actions/deploy-pages@v4');
    expect(yaml).toContain('npm run test');
    expect(yaml).toContain('npm run lint');
    expect(yaml).toContain('npm run build');
    expect(yaml).toContain('VITE_BASE_PATH');
    expect(yaml).toContain('secrets.VITE_SUPABASE_URL');
    expect(yaml).toContain('secrets.VITE_SUPABASE_ANON_KEY');
    expect(yaml).toContain('dist/.nojekyll');
    expect(yaml).toContain('cp dist/index.html dist/404.html');
    expect(yaml).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}/);
  });
});
