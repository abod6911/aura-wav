import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type { AuthUser } from './authService';

export interface SharedPlaylistRecord {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  share_code: string;
  is_public: boolean;
  allow_collaborators: boolean;
  track_ids: string[];
  updated_at: string;
  created_at: string;
}

export interface PlaylistCollaborator {
  playlist_id: string;
  user_id: string;
  role: 'owner' | 'editor' | 'viewer';
  display_name: string | null;
  joined_at: string;
}

export type CollabAvailabilityReason = 'ok' | 'unconfigured' | 'offline' | 'guest_restricted';

const SHARE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generates an unguessable 11-character playlist share code (`PL-XXXXXXXX`) using Web Crypto.
 */
export function generatePlaylistShareCode(): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 8; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += SHARE_CODE_ALPHABET[bytes[i] % SHARE_CODE_ALPHABET.length];
  }
  return `PL-${code}`;
}

/**
 * Strips email local-part/domain patterns so personal emails never leak into collaborator rosters.
 */
export function sanitizeCollaboratorDisplayName(rawName?: string | null): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return 'Collaborator';
  const stripped = trimmed.includes('@') ? trimmed.split('@')[0].trim() : trimmed;
  return (stripped || 'Collaborator').slice(0, 28);
}

/**
 * Deterministically deduplicates and merges track ID lists safely across concurrent Realtime edits.
 */
export function mergePlaylistTrackIds(
  localIds: string[],
  remoteIds: string[],
  mode: 'union' | 'remote_authoritative' = 'union'
): string[] {
  const clean = (arr: string[]) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of arr) {
      if (typeof id === 'string' && id.trim() && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };

  if (mode === 'remote_authoritative') {
    return clean(remoteIds);
  }

  return clean([...remoteIds, ...localIds]);
}

export function checkCollabAvailability(
  currentUser: AuthUser | null | undefined
): { available: true; reason: 'ok' } | { available: false; reason: Exclude<CollabAvailabilityReason, 'ok'> } {
  if (!isSupabaseConfigured() || !supabase) {
    return { available: false, reason: 'unconfigured' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { available: false, reason: 'offline' };
  }
  if (!currentUser || currentUser.isGuest || !currentUser.id) {
    return { available: false, reason: 'guest_restricted' };
  }
  return { available: true, reason: 'ok' };
}

class CollaborativePlaylistService {
  private activeChannels = new Map<string, RealtimeChannel>();

  private requireCloudSession(currentUser: AuthUser | null | undefined): void {
    const status = checkCollabAvailability(currentUser);
    if (!status.available) {
      throw new Error(status.reason);
    }
  }

  public async createSharedPlaylist(params: {
    name: string;
    description?: string;
    trackIds: string[];
    isPublic?: boolean;
    allowCollaborators?: boolean;
    currentUser: AuthUser | null | undefined;
  }): Promise<SharedPlaylistRecord> {
    this.requireCloudSession(params.currentUser);
    if (!supabase || !params.currentUser) throw new Error('unconfigured');

    const shareCode = generatePlaylistShareCode();
    const dedupedTracks = mergePlaylistTrackIds(params.trackIds, [], 'union');

    const { data, error } = await supabase
      .from('shared_playlists')
      .insert({
        owner_id: params.currentUser.id,
        name: params.name.trim() || 'Shared Playlist',
        description: (params.description || '').trim(),
        share_code: shareCode,
        is_public: Boolean(params.isPublic),
        allow_collaborators: params.allowCollaborators ?? true,
        track_ids: dedupedTracks,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(error?.message || 'Failed to create shared playlist');
    }

    const safeName = sanitizeCollaboratorDisplayName(params.currentUser.name);
    await supabase.from('playlist_collaborators').upsert(
      {
        playlist_id: data.id,
        user_id: params.currentUser.id,
        role: 'owner',
        display_name: safeName,
      },
      { onConflict: 'playlist_id,user_id' }
    );

    return {
      ...data,
      track_ids: Array.isArray(data.track_ids) ? data.track_ids : dedupedTracks,
    } as SharedPlaylistRecord;
  }

  public async joinSharedPlaylist(
    shareCode: string,
    currentUser: AuthUser | null | undefined
  ): Promise<SharedPlaylistRecord> {
    this.requireCloudSession(currentUser);
    if (!supabase || !currentUser) throw new Error('unconfigured');

    const cleanCode = shareCode.trim().toUpperCase();
    if (!cleanCode) throw new Error('Share code required');

    const safeName = sanitizeCollaboratorDisplayName(currentUser.name);
    const { data, error } = await supabase.rpc('join_shared_playlist', {
      p_share_code: cleanCode,
      p_display_name: safeName,
    });

    if (error || !data) {
      throw new Error(error?.message || 'Playlist not found');
    }

    const row = Array.isArray(data) ? data[0] : data;
    return {
      ...row,
      track_ids: Array.isArray(row?.track_ids) ? row.track_ids : [],
    } as SharedPlaylistRecord;
  }

  public async fetchCollaborators(
    playlistId: string,
    currentUser: AuthUser | null | undefined
  ): Promise<PlaylistCollaborator[]> {
    this.requireCloudSession(currentUser);
    if (!supabase) return [];

    const { data, error } = await supabase
      .from('playlist_collaborators')
      .select('playlist_id, user_id, role, display_name, joined_at')
      .eq('playlist_id', playlistId)
      .order('joined_at', { ascending: true });

    if (error || !Array.isArray(data)) {
      return [];
    }

    return data.map((row: any) => ({
      playlist_id: String(row.playlist_id),
      user_id: String(row.user_id),
      role: row.role === 'owner' || row.role === 'editor' ? row.role : 'viewer',
      display_name: sanitizeCollaboratorDisplayName(row.display_name),
      joined_at: String(row.joined_at || ''),
    }));
  }

  public async updatePlaylistTracks(
    playlistId: string,
    trackIds: string[],
    currentUser: AuthUser | null | undefined
  ): Promise<string[]> {
    this.requireCloudSession(currentUser);
    if (!supabase) throw new Error('unconfigured');

    const deduped = mergePlaylistTrackIds(trackIds, [], 'union');
    const { error } = await supabase
      .from('shared_playlists')
      .update({
        track_ids: deduped,
        updated_at: new Date().toISOString(),
      })
      .eq('id', playlistId);

    if (error) {
      throw new Error(error.message);
    }

    const active = this.activeChannels.get(playlistId);
    if (active) {
      active
        .send({
          type: 'broadcast',
          event: 'playlist_sync',
          payload: { playlistId, track_ids: deduped, updatedAt: Date.now() },
        })
        .catch(() => {});
    }

    return deduped;
  }

  public async updateSharingSettings(
    playlistId: string,
    settings: { allow_collaborators?: boolean; is_public?: boolean },
    currentUser: AuthUser | null | undefined
  ): Promise<void> {
    this.requireCloudSession(currentUser);
    if (!supabase) throw new Error('unconfigured');

    const { error } = await supabase
      .from('shared_playlists')
      .update({
        ...settings,
        updated_at: new Date().toISOString(),
      })
      .eq('id', playlistId);

    if (error) {
      throw new Error(error.message);
    }
  }

  public subscribeToPlaylist(
    playlistId: string,
    handlers: {
      onTracksUpdated?: (trackIds: string[]) => void;
      onCollaboratorsChanged?: () => void;
    }
  ): () => void {
    if (!isSupabaseConfigured() || !supabase || !playlistId) {
      return () => {};
    }

    this.unsubscribeFromPlaylist(playlistId);

    const channel = supabase
      .channel(`aura_playlist:${playlistId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'shared_playlists',
          filter: `id=eq.${playlistId}`,
        },
        (payload: any) => {
          const nextIds = payload?.new?.track_ids;
          if (Array.isArray(nextIds)) {
            handlers.onTracksUpdated?.(mergePlaylistTrackIds([], nextIds, 'remote_authoritative'));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'playlist_collaborators',
          filter: `playlist_id=eq.${playlistId}`,
        },
        () => {
          handlers.onCollaboratorsChanged?.();
        }
      )
      .on('broadcast', { event: 'playlist_sync' }, ({ payload }: any) => {
        if (Array.isArray(payload?.track_ids)) {
          handlers.onTracksUpdated?.(
            mergePlaylistTrackIds([], payload.track_ids, 'remote_authoritative')
          );
        }
      });

    channel.subscribe();
    this.activeChannels.set(playlistId, channel);

    return () => {
      this.unsubscribeFromPlaylist(playlistId);
    };
  }

  public unsubscribeFromPlaylist(playlistId: string): void {
    const existing = this.activeChannels.get(playlistId);
    if (existing && supabase) {
      try {
        void Promise.resolve(supabase.removeChannel(existing)).catch(() => {});
      } catch {}
    }
    this.activeChannels.delete(playlistId);
  }

  public teardownAll(): void {
    for (const id of Array.from(this.activeChannels.keys())) {
      this.unsubscribeFromPlaylist(id);
    }
  }
}

export const collaborativePlaylistService = new CollaborativePlaylistService();
