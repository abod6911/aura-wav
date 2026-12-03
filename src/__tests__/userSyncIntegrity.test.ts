import { describe, it, expect, vi, beforeEach } from 'vitest';

const upsertPayloads: Record<string, any[]> = {};
let mockedCloudSettingsRow: any = null;

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
}

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: () => true,
  supabase: {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          const chain: any = {
            order: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }),
            maybeSingle: () => Promise.resolve({ data: mockedCloudSettingsRow, error: null }),
            then: (resolve: any) => resolve({ data: [], error: null }),
          };
          return chain;
        },
      }),
      upsert: vi.fn((payload: any) => {
        if (!upsertPayloads[table]) upsertPayloads[table] = [];
        upsertPayloads[table].push(payload);
        return Promise.resolve({ error: null });
      }),
      delete: () => ({ match: () => Promise.resolve({ error: null }) }),
    }),
  },
}));

vi.mock('../db/dexieDB', () => ({
  dexieDB: {
    favorites: { toArray: async () => [], bulkPut: async () => {} },
    playlists: { toArray: async () => [], put: async () => {} },
    settings: { get: async () => undefined, put: async () => {}, delete: async () => {} },
  },
}));

vi.mock('../services/authService', () => ({
  authService: {
    getCurrentUser: () => ({
      id: 'usr_sync_1',
      email: 'sync@aurawav.app',
      name: 'SyncTester',
      isGuest: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    }),
    onAuthStateChange: () => () => {},
  },
}));

const storeSetStateSpy = vi.fn();

describe('UserSyncService EQ & AutoMix Settings Integrity', () => {
  beforeEach(async () => {
    for (const k of Object.keys(upsertPayloads)) delete upsertPayloads[k];
    mockedCloudSettingsRow = null;
    storeSetStateSpy.mockClear();
    vi.stubGlobal('localStorage', makeMemoryStorage());
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('window', {});
    const { registerUserSyncStoreBridge } = await import('../services/userSyncService');
    registerUserSyncStoreBridge({
      getState: () => ({ automixDuration: 8, automixStyle: 'vinyl-brake' }),
      setState: storeSetStateSpy,
    });
  });

  it('normalizes legacy 10-band and malformed eq_gains safely to 5 bands without crashing', async () => {
    const { normalizeEqGains } = await import('../services/userSyncService');

    expect(normalizeEqGains(null)).toEqual([0, 0, 0, 0, 0]);
    expect(normalizeEqGains(undefined)).toEqual([0, 0, 0, 0, 0]);
    expect(normalizeEqGains('invalid')).toEqual([0, 0, 0, 0, 0]);

    // 10-band legacy array downsampled by adjacent pairs
    expect(normalizeEqGains([2, 4, -2, 0, 1, 3, 6, 4, -1, 1])).toEqual([3, -1, 2, 5, 0]);

    // Partial & out-of-range values clamped to [-12, 12] and padded to 5 bands
    expect(normalizeEqGains([25, -20, Number.NaN])).toEqual([12, -12, 0, 0, 0]);
  });

  it('serializes 5-band eq_gains, automix_duration, and automix_style in upsert payload', async () => {
    const { buildUserSettingsUpsertPayload, userSyncService } = await import('../services/userSyncService');

    localStorage.setItem('aura_eq_gains', JSON.stringify([4, 2, 0, -1, 3]));
    localStorage.setItem('aura_eq_preset', 'Studio');
    localStorage.setItem('aura_shuffle', 'true');
    localStorage.setItem('aura_repeat_mode', 'all');

    const payload = buildUserSettingsUpsertPayload('usr_sync_1', localStorage, {
      automixDuration: 9,
      automixStyle: 'echo-out',
    });

    expect(payload.eq_gains).toEqual([4, 2, 0, -1, 3]);
    expect(payload.eq_gains).toHaveLength(5);
    expect(payload.automix_duration).toBe(9);
    expect(payload.automix_style).toBe('echo-out');
    expect(payload.shuffle).toBe(true);
    expect(payload.repeat_mode).toBe('all');

    await userSyncService.triggerFullSync('usr_sync_1');
    expect(upsertPayloads['user_settings']).toHaveLength(1);
    const pushed = upsertPayloads['user_settings'][0];
    expect(pushed.eq_gains).toHaveLength(5);
    expect(pushed.automix_duration).toBe(8);
    expect(pushed.automix_style).toBe('vinyl-brake');
  });

  it('normalizes legacy 10-band cloud eq_gains cleanly when pulling newer cloud settings', async () => {
    const { userSyncService } = await import('../services/userSyncService');

    localStorage.setItem('aura_settings_updated_at', '1000');
    mockedCloudSettingsRow = {
      user_id: 'usr_sync_1',
      eq_gains: [4, 6, 0, 2, -2, 0, 2, 4, 6, 8],
      eq_preset: 'Legacy10Band',
      automix_duration: 7,
      automix_style: 'filter-sweep',
      shuffle: true,
      repeat_mode: 'one',
      updated_at: new Date('2026-12-01T00:00:00.000Z').toISOString(),
    };

    await userSyncService.triggerFullSync('usr_sync_1');

    const savedEq = JSON.parse(localStorage.getItem('aura_eq_gains') || '[]');
    expect(savedEq).toEqual([5, 1, -1, 3, 7]);
    expect(localStorage.getItem('aura_automix_duration')).toBe('7');
    expect(localStorage.getItem('aura_automix_style')).toBe('filter-sweep');
    expect(storeSetStateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eqGains: [5, 1, -1, 3, 7],
        automixDuration: 7,
        automixStyle: 'filter-sweep',
      })
    );
  });
});
