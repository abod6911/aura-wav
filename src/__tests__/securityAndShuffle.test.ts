import { describe, it, expect } from 'vitest';
import { fisherYatesShuffle } from '../utils/shuffle';
import { generateLuxuriousGeometricCover } from '../lib/metadata';
import { validateStreamUrl } from '../../api/stream.js';

describe('Security Hardening & Unbiased Shuffle', () => {
  it('fisherYatesShuffle preserves exact elements without mutating source array', () => {
    const original = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const snapshot = [...original];
    const shuffled = fisherYatesShuffle(original);

    expect(original).toEqual(snapshot);
    expect(shuffled).toHaveLength(original.length);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(original);
  });

  it('XML-escapes special characters in generated SVG covers', () => {
    const dataUrl = generateLuxuriousGeometricCover('<script>alert(1)</script>', '&Me');
    const decoded = decodeURIComponent(dataUrl.replace('data:image/svg+xml;utf8,', ''));
    expect(decoded).toContain('&amp;');
    expect(decoded).not.toContain('<script>');
    expect(decoded).not.toContain('neonGlow');
  });

  it('rejects private IPs, metadata endpoints, non-HTTPS, and non-allowlisted hosts in api/stream', () => {
    expect(validateStreamUrl('http://169.254.169.254/latest/meta-data/', 'preview').valid).toBe(false);
    expect(validateStreamUrl('https://127.0.0.1/secret', 'preview').valid).toBe(false);
    expect(validateStreamUrl('https://localhost:3000/admin', 'preview').valid).toBe(false);
    expect(validateStreamUrl('https://0x7f000001/internal', 'preview').valid).toBe(false);
    expect(validateStreamUrl('https://evil.example.com/track.mp3', 'preview').valid).toBe(false);
    expect(validateStreamUrl('https://audio-ssl.itunes.apple.com/itunes-assets/test.m4a', 'preview').valid).toBe(true);
  });
});
