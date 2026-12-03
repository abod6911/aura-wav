import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const collabState = vi.hoisted(() => ({
  cloudConfigured: true,
  channelName: '',
  handlers: new Map<string, (payload?: any) => void>(),
  removeChannelMock: vi.fn().mockResolvedValue('ok'),
  insertMock: vi.fn(),
  upsertMock: vi.fn().mockResolvedValue({ error: null }),
  rpcMock: vi.fn(),
  updateEqMock: vi.fn().mockResolvedValue({ error: null }),
  playlistDbPut: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/audioEngine', () => ({
  djAudioEngine: {
    setCallbacks: vi.fn(),
    primeDecks: vi.fn(),
    setVolume: vi.fn(),
    setAutoMix: vi.fn(),
    setAutoMixStyle: vi.fn(),
    isPlaying: vi.fn(() => false),
    getActiveDeck: vi.fn(() => ({ track: null, getCurrentTime: () => 0, audio: {} })),
    purgeUnusedObjectUrls: vi.fn(),
  },
  audioBufferPool: {
    setOnDecodedCallback: vi.fn(),
    checkAndPrefetchNextTrack: vi.fn(),
  },
}));

vi.mock('../lib/metadata', () => ({
  getDB: vi.fn(async () => ({
    put: collabState.playlistDbPut,
    get: vi.fn().mockResolvedValue(null),
    getAll: vi.fn().mockResolvedValue([]),
    getAllKeys: vi.fn().mockResolvedValue([]),
  })),
  fetchOnlineArtwork: vi.fn().mockResolvedValue(null),
  extractAudioMetadata: vi.fn(),
}));

vi.mock('../services/userSyncService', () => ({
  registerUserSyncStoreBridge: vi.fn(),
  userSyncService: {
    init: vi.fn(),
    onSyncStatusChange: vi.fn(),
    syncPlaylistUpsert: vi.fn().mockResolvedValue(undefined),
    syncPlaylistDelete: vi.fn().mockResolvedValue(undefined),
    syncFavoriteToggle: vi.fn().mockResolvedValue(undefined),
    syncSettings: vi.fn().mockResolvedValue(undefined),
    syncHistoryItem: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: () => collabState.cloudConfigured,
  supabase: {
    from: vi.fn((table: string) => {
      if (table === 'shared_playlists') {
        return {
          insert: vi.fn((row: any) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                collabState.insertMock(row);
                return {
                  data: {
                    id: 'uuid-shared-pl-1',
                    ...row,
                    created_at: '2026-12-03T00:00:00Z',
                    updated_at: '2026-12-03T00:00:00Z',
                  },
                  error: null,
                };
              }),
            })),
          })),
          update: vi.fn(() => ({
            eq: collabState.updateEqMock,
          })),
        };
      }
      return {
        upsert: collabState.upsertMock,
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            order: vi.fn(async () => ({
              data: [
                {
                  playlist_id: 'uuid-shared-pl-1',
                  user_id: 'user-1',
                  role: 'owner',
                  display_name: 'alice@secret.com',
                  joined_at: '2026-12-03T00:00:00Z',
                },
              ],
              error: null,
            })),
          })),
        })),
      };
    }),
    rpc: collabState.rpcMock,
    channel: vi.fn((name: string) => {
      collabState.channelName = name;
      collabState.handlers.clear();
      const ch: any = {
        on: vi.fn((type: string, filter: { event: string }, cb: (p?: any) => void) => {
          collabState.handlers.set(`${type}:${filter.event}`, cb);
          return ch;
        }),
        subscribe: vi.fn(() => ch),
        send: vi.fn().mockResolvedValue('ok'),
      };
      return ch;
    }),
    removeChannel: collabState.removeChannelMock,
  },
}));

import {
  generatePlaylistShareCode,
  sanitizeCollaboratorDisplayName,
  mergePlaylistTrackIds,
  checkCollabAvailability,
  collaborativePlaylistService,
} from '../services/collaborativePlaylistService';

describe('Phase 4: Realtime Collaborative & Shareable Playlists', () => {
  beforeEach(() => {
    collabState.cloudConfigured = true;
    collabState.channelName = '';
    collabState.handlers.clear();
    vi.clearAllMocks();
    collaborativePlaylistService.teardownAll();
  });

  it('generates unguessable PL-XXXXXXXX share codes and strips email addresses from display names', () => {
    const c1 = generatePlaylistShareCode();
    const c2 = generatePlaylistShareCode();
    expect(c1).toMatch(/^PL-[A-HJ-NP-Z2-9]{8}$/);
    expect(c2).toMatch(/^PL-[A-HJ-NP-Z2-9]{8}$/);
    expect(c1).not.toBe(c2);

    expect(sanitizeCollaboratorDisplayName('abod@example.com')).toBe('abod');
    expect(sanitizeCollaboratorDisplayName('  ')).toBe('Collaborator');
  });

  it('merges and deduplicates track IDs deterministically', () => {
    expect(mergePlaylistTrackIds(['t2', 't3', 't2'], ['t1', 't2'], 'union')).toEqual([
      't1',
      't2',
      't3',
    ]);
    expect(
      mergePlaylistTrackIds(['t2', 't3'], ['t1', 't3', 't1'], 'remote_authoritative')
    ).toEqual(['t1', 't3']);
  });

  it('rejects Guest, offline, and unconfigured sessions without faking cloud writes', async () => {
    expect(checkCollabAvailability({ id: 'guest', name: 'Guest', isGuest: true } as any)).toEqual({
      available: false,
      reason: 'guest_restricted',
    });

    await expect(
      collaborativePlaylistService.createSharedPlaylist({
        name: 'Roadtrip',
        trackIds: ['t1'],
        currentUser: { id: 'g', name: 'Guest', isGuest: true } as any,
      })
    ).rejects.toThrow('guest_restricted');

    collabState.cloudConfigured = false;
    expect(checkCollabAvailability({ id: 'u1', name: 'A', isGuest: false } as any)).toEqual({
      available: false,
      reason: 'unconfigured',
    });
  });

  it('publishes playlist, strips emails on collaborator fetch, syncs Realtime updates, and tears down channels', async () => {
    const authUser = { id: 'user-1', name: 'owner@domain.com', email: 'owner@domain.com', isGuest: false } as any;

    const created = await collaborativePlaylistService.createSharedPlaylist({
      name: 'Midnight Drive',
      trackIds: ['t1', 't2', 't1'],
      currentUser: authUser,
    });

    expect(created.share_code).toMatch(/^PL-/);
    expect(created.track_ids).toEqual(['t1', 't2']);

    const members = await collaborativePlaylistService.fetchCollaborators(created.id, authUser);
    expect(members[0].display_name).toBe('alice');
    expect(JSON.stringify(members)).not.toContain('@secret.com');

    const updatedIds: string[][] = [];
    const unsubscribe = collaborativePlaylistService.subscribeToPlaylist(created.id, {
      onTracksUpdated: (ids) => updatedIds.push(ids),
    });

    expect(collabState.channelName).toBe(`aura_playlist:${created.id}`);
    collabState.handlers.get('postgres_changes:UPDATE')?.({
      new: { track_ids: ['t1', 't3', 't3'] },
    });
    expect(updatedIds).toEqual([['t1', 't3']]);

    unsubscribe();
    expect(collabState.removeChannelMock).toHaveBeenCalledTimes(1);
  });

  it('enforces BEFORE UPDATE editor scope restriction in supabase/schema.sql', () => {
    const sql = fs.readFileSync(path.resolve(process.cwd(), 'supabase/schema.sql'), 'utf8');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.enforce_shared_playlist_editor_scope()');
    expect(sql).toContain('BEFORE UPDATE ON public.shared_playlists');
    expect(sql).toContain('NEW.owner_id IS DISTINCT FROM OLD.owner_id');
    expect(sql).toContain('NEW.share_code IS DISTINCT FROM OLD.share_code');
    expect(sql).toContain('NEW.is_public IS DISTINCT FROM OLD.is_public');
    expect(sql).toContain('NEW.allow_collaborators IS DISTINCT FROM OLD.allow_collaborators');
    expect(sql).toContain('NEW.name IS DISTINCT FROM OLD.name');
    expect(sql).toContain('NEW.description IS DISTINCT FROM OLD.description');
  });

  it('auto-pushes collaborative track_ids diffs for linked playlists and skips personal playlists', async () => {
    const { usePlayerStore } = await import('../store/usePlayerStore');
    const spy = vi
      .spyOn(collaborativePlaylistService, 'updatePlaylistTracks')
      .mockResolvedValue(['t1', 't2']);

    const authUser = { id: 'user-1', name: 'Editor', email: 'e@example.com', isGuest: false } as any;
    usePlayerStore.setState({
      currentUser: authUser,
      playlists: [
        {
          id: 'pl-linked',
          name: 'Linked Collab',
          trackIds: ['t1'],
          createdAt: 1,
          sharedPlaylistId: 'uuid-shared-pl-1',
          shareCode: 'PL-ABCDEFGH',
        },
        {
          id: 'pl-personal',
          name: 'Personal Only',
          trackIds: ['t1'],
          createdAt: 2,
        },
      ],
    });

    await usePlayerStore.getState().addTrackToPlaylist('pl-linked', 't2');
    expect(spy).toHaveBeenCalledWith('uuid-shared-pl-1', ['t1', 't2'], authUser);

    await usePlayerStore.getState().removeTrackFromPlaylist('pl-linked', 't1');
    expect(spy).toHaveBeenCalledWith('uuid-shared-pl-1', ['t2'], authUser);

    spy.mockClear();
    await usePlayerStore.getState().addTrackToPlaylist('pl-personal', 't2');
    await usePlayerStore.getState().removeTrackFromPlaylist('pl-personal', 't1');
    expect(spy).not.toHaveBeenCalled();

    spy.mockRestore();
  });
});
