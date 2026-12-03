import { supabase, isCloudConfigured, getPublicStorageUrl } from '../lib/supabase';
import { authService, AuthUser } from './authService';

export const MAX_AUDIO_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export interface UploadProgressEvent {
  loaded: number;
  total: number;
  percent: number;
}

export type UploadProgressCallback = (progress: UploadProgressEvent) => void;

export function validateUploadFileSize(
  file: Pick<Blob, 'size'>,
  maxBytes: number,
  kind: 'audio' | 'cover'
): { valid: boolean; error?: string } {
  if (!file || typeof file.size !== 'number' || file.size <= 0) {
    return {
      valid: false,
      error: kind === 'audio' ? 'AUDIO_FILE_INVALID' : 'COVER_FILE_INVALID',
    };
  }
  if (file.size > maxBytes) {
    return {
      valid: false,
      error: kind === 'audio' ? 'AUDIO_FILE_TOO_LARGE' : 'COVER_FILE_TOO_LARGE',
    };
  }
  return { valid: true };
}

/**
 * Sanitizes file names for safe S3/Supabase storage keys.
 */
function sanitizeStorageKey(filename: string): string {
  return filename
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .toLowerCase();
}

/**
 * Builds an authenticated user-scoped storage path and fails closed if userId is absent or guest.
 */
export function buildAuthorizedStoragePath(
  user: Pick<AuthUser, 'id' | 'isGuest'> | null | undefined,
  fileNameOrSuffix: string
): string {
  const userId = user?.id?.trim();
  if (!userId || user?.isGuest || userId === 'guest_user') {
    throw new Error('UNAUTHORIZED_STORAGE_UPLOAD: Authenticated non-guest userId is required.');
  }
  return `${userId}/${fileNameOrSuffix}`;
}

/**
 * Upload an audio file to Supabase Storage bucket 'songs' with real-time XHR upload progress.
 */
export async function uploadAudioToCloud(
  file: File,
  trackId: string,
  onProgress?: UploadProgressCallback
): Promise<{ url: string; path: string }> {
  if (!isCloudConfigured() || !supabase) {
    throw new Error('CLOUD_NOT_CONFIGURED');
  }

  const sizeCheck = validateUploadFileSize(file, MAX_AUDIO_UPLOAD_BYTES, 'audio');
  if (!sizeCheck.valid) {
    throw new Error(sizeCheck.error || 'AUDIO_FILE_TOO_LARGE');
  }

  const user = authService.getCurrentUser();
  const safeId = sanitizeStorageKey(trackId || 'track');
  const ext = sanitizeStorageKey(file.name.split('.').pop()?.toLowerCase() || 'mp3') || 'mp3';
  const storagePath = buildAuthorizedStoragePath(user, `${safeId}_${Date.now()}.${ext}`);

  const supabaseUrl = (import.meta as any).env?.VITE_SUPABASE_URL || '';
  const supabaseKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || '';

  // Get current session token if logged in
  let token = supabaseKey;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      token = session.access_token;
    }
  } catch {}

  // High-precision XHR upload for real-time progress events
  return new Promise<{ url: string; path: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const endpoint = `${supabaseUrl}/storage/v1/object/songs/${encodeURIComponent(storagePath)}`;

    xhr.open('POST', endpoint, true);
    xhr.setRequestHeader('apikey', supabaseKey);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('x-upsert', 'true');
    xhr.setRequestHeader('Content-Type', file.type || 'audio/mpeg');

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const percent = Math.min(100, Math.round((e.loaded / e.total) * 100));
          onProgress({ loaded: e.loaded, total: e.total, percent });
        }
      };
    }

    xhr.onload = async () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const publicUrl = getPublicStorageUrl('songs', storagePath);
        onProgress?.({ loaded: file.size, total: file.size, percent: 100 });
        resolve({ url: publicUrl, path: storagePath });
      } else {
        // Fallback to standard Supabase client upload
        try {
          const { error } = await supabase!.storage.from('songs').upload(storagePath, file, {
            upsert: true,
            contentType: file.type || 'audio/mpeg',
          });
          if (error) throw error;
          const publicUrl = getPublicStorageUrl('songs', storagePath);
          resolve({ url: publicUrl, path: storagePath });
        } catch (fbErr: any) {
          reject(new Error(fbErr.message || `Upload failed with status ${xhr.status}`));
        }
      }
    };

    xhr.onerror = async () => {
      // Retry via standard Supabase client
      try {
        const { error } = await supabase!.storage.from('songs').upload(storagePath, file, {
          upsert: true,
          contentType: file.type || 'audio/mpeg',
        });
        if (error) throw error;
        const publicUrl = getPublicStorageUrl('songs', storagePath);
        resolve({ url: publicUrl, path: storagePath });
      } catch (fbErr: any) {
        reject(fbErr);
      }
    };

    xhr.send(file);
  });
}

/**
 * Upload cover artwork (Blob or File) to Supabase Storage bucket 'covers'.
 */
export async function uploadCoverToCloud(
  artworkBlobOrFile: Blob | File,
  trackId: string
): Promise<string> {
  if (!isCloudConfigured() || !supabase) {
    return '';
  }

  const sizeCheck = validateUploadFileSize(artworkBlobOrFile, MAX_COVER_UPLOAD_BYTES, 'cover');
  if (!sizeCheck.valid) {
    throw new Error(sizeCheck.error || 'COVER_FILE_TOO_LARGE');
  }

  const user = authService.getCurrentUser();
  const safeId = sanitizeStorageKey(trackId || 'track');
  const storagePath = buildAuthorizedStoragePath(user, `${safeId}_cover.jpg`);

  try {
    const { error } = await supabase.storage.from('covers').upload(storagePath, artworkBlobOrFile, {
      upsert: true,
      contentType: artworkBlobOrFile.type || 'image/jpeg',
    });

    if (error) {
      console.warn('[CloudStorage] Failed to upload cover:', error.message);
      return '';
    }

    return getPublicStorageUrl('covers', storagePath);
  } catch (err) {
    console.warn('[CloudStorage] Exception uploading cover:', err);
    return '';
  }
}

/**
 * Delete audio file and cover from Supabase Storage.
 */
export async function deleteFromCloudStorage(audioPath?: string, coverPath?: string): Promise<void> {
  if (!isCloudConfigured() || !supabase) return;

  try {
    if (audioPath) {
      await supabase.storage.from('songs').remove([audioPath]);
    }
    if (coverPath) {
      await supabase.storage.from('covers').remove([coverPath]);
    }
  } catch (err) {
    console.warn('[CloudStorage] Error deleting files:', err);
  }
}
