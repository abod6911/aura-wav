import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isAuthorizedOwner,
  hashPassword,
  verifyPassword,
  AuthUser,
} from '../services/authService';
import {
  MAX_AUDIO_UPLOAD_BYTES,
  MAX_COVER_UPLOAD_BYTES,
  validateUploadFileSize,
  buildAuthorizedStoragePath,
  uploadAudioToCloud,
} from '../services/cloudStorageService';

vi.mock('../lib/supabase', () => ({
  supabase: { storage: { from: vi.fn() }, auth: { getSession: vi.fn() } },
  isCloudConfigured: () => true,
  isSupabaseConfigured: () => true,
  getPublicStorageUrl: (bucket: string, path: string) => `https://cdn.example.com/${bucket}/${path}`,
}));

const makeUser = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  id: 'user-uuid-1',
  email: 'owner@aurawav.app',
  name: 'Owner',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('Owner Gate, Password Hashing & Upload Validation', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it('fails closed when VITE_OWNER_EMAIL is unset or blank', () => {
    const user = makeUser({ email: 'owner@aurawav.app' });
    expect(isAuthorizedOwner(user, '')).toBe(false);
    expect(isAuthorizedOwner(user, '   ')).toBe(false);
    expect(isAuthorizedOwner(user, undefined)).toBe(false);
  });

  it('rejects null, guest, and non-owner authenticated emails', () => {
    expect(isAuthorizedOwner(null, 'owner@aurawav.app')).toBe(false);
    expect(
      isAuthorizedOwner(makeUser({ isGuest: true, email: 'owner@aurawav.app' }), 'owner@aurawav.app')
    ).toBe(false);
    expect(
      isAuthorizedOwner(makeUser({ email: 'attacker@example.com' }), 'owner@aurawav.app')
    ).toBe(false);
  });

  it('authorizes matching owner email case-insensitively with whitespace trimmed', () => {
    expect(
      isAuthorizedOwner(makeUser({ email: '  OWNER@AuraWav.app ' }), ' owner@aurawav.app ')
    ).toBe(true);
  });

  it('hashes offline credentials with salted PBKDF2-SHA256 and rejects non-crypto fallback hashes', async () => {
    const h1 = await hashPassword('SuperSecret!123');
    const h2 = await hashPassword('SuperSecret!123');

    expect(h1.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(h2.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(h1).not.toBe(h2); // Unique random salt per call

    expect(await verifyPassword('SuperSecret!123', h1)).toEqual({ valid: true, needsRehash: false });
    expect(await verifyPassword('WrongPass', h1)).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPassword('anything', 'hash_123456')).toEqual({ valid: false, needsRehash: false });
  });

  it('enforces 50 MB audio and 5 MB cover art upload limits', () => {
    expect(validateUploadFileSize({ size: 1024 }, MAX_AUDIO_UPLOAD_BYTES, 'audio').valid).toBe(true);
    expect(validateUploadFileSize({ size: MAX_AUDIO_UPLOAD_BYTES }, MAX_AUDIO_UPLOAD_BYTES, 'audio').valid).toBe(true);
    expect(validateUploadFileSize({ size: MAX_AUDIO_UPLOAD_BYTES + 1 }, MAX_AUDIO_UPLOAD_BYTES, 'audio')).toEqual({
      valid: false,
      error: 'AUDIO_FILE_TOO_LARGE',
    });

    expect(validateUploadFileSize({ size: MAX_COVER_UPLOAD_BYTES }, MAX_COVER_UPLOAD_BYTES, 'cover').valid).toBe(true);
    expect(validateUploadFileSize({ size: MAX_COVER_UPLOAD_BYTES + 1 }, MAX_COVER_UPLOAD_BYTES, 'cover')).toEqual({
      valid: false,
      error: 'COVER_FILE_TOO_LARGE',
    });
    expect(validateUploadFileSize({ size: 0 }, MAX_AUDIO_UPLOAD_BYTES, 'audio').valid).toBe(false);
  });

  it('rejects missing or guest userId instead of falling back to "public" storage path', async () => {
    expect(() => buildAuthorizedStoragePath(null, 'track.mp3')).toThrow(/UNAUTHORIZED_STORAGE_UPLOAD/);
    expect(() => buildAuthorizedStoragePath({ id: '', isGuest: false }, 'track.mp3')).toThrow(
      /UNAUTHORIZED_STORAGE_UPLOAD/
    );
    expect(() => buildAuthorizedStoragePath({ id: 'guest_user', isGuest: true }, 'track.mp3')).toThrow(
      /UNAUTHORIZED_STORAGE_UPLOAD/
    );
    expect(buildAuthorizedStoragePath({ id: 'user-abc', isGuest: false }, 'trk_1.mp3')).toBe(
      'user-abc/trk_1.mp3'
    );

    const smallMockAudio = { name: 'song.mp3', size: 1024, type: 'audio/mpeg' } as File;
    await expect(uploadAudioToCloud(smallMockAudio, 'trk_1')).rejects.toThrow(/UNAUTHORIZED_STORAGE_UPLOAD/);
  });
});
