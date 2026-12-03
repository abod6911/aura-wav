import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

interface PublicCatalogRecord {
  id: string;
  title: string;
  artist: string;
  album?: string;
  audioUrl: string;
  fileName: string;
  duration: number;
}

describe('Runtime Public Catalog Integrity (public/data/cloudCatalog.json)', () => {
  it('contains zero duplicate IDs, fileNames, or audioUrls and valid required track metadata', () => {
    const catalogPath = path.resolve(process.cwd(), 'public/data/cloudCatalog.json');
    const raw = fs.readFileSync(catalogPath, 'utf8');
    const catalog = JSON.parse(raw) as PublicCatalogRecord[];

    expect(Array.isArray(catalog)).toBe(true);
    expect(catalog.length).toBeGreaterThan(3000);

    const seenIds = new Set<string>();
    const seenFileNames = new Set<string>();
    const seenAudioUrls = new Set<string>();

    for (const track of catalog) {
      expect(typeof track.id).toBe('string');
      expect(track.id.trim().length).toBeGreaterThan(0);
      expect(seenIds.has(track.id)).toBe(false);
      seenIds.add(track.id);

      expect(typeof track.title).toBe('string');
      expect(track.title.trim().length).toBeGreaterThan(0);

      expect(typeof track.artist).toBe('string');
      expect(track.artist.trim().length).toBeGreaterThan(0);

      expect(typeof track.fileName).toBe('string');
      expect(track.fileName.trim().length).toBeGreaterThan(0);
      const normFn = track.fileName.toLowerCase().trim();
      expect(seenFileNames.has(normFn)).toBe(false);
      seenFileNames.add(normFn);

      expect(typeof track.audioUrl).toBe('string');
      expect(track.audioUrl.trim().length).toBeGreaterThan(0);
      const normUrl = track.audioUrl.trim();
      expect(seenAudioUrls.has(normUrl)).toBe(false);
      seenAudioUrls.add(normUrl);

      expect(typeof track.duration).toBe('number');
      expect(Number.isFinite(track.duration)).toBe(true);
      expect(track.duration).toBeGreaterThan(0);
    }
  });
});
