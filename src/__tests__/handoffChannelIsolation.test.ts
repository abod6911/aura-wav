import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthUser } from '../services/authService';

const channelSubscribeSpy = vi.fn();
const channelOnSpy = vi.fn().mockReturnThis();
const channelSendSpy = vi.fn().mockResolvedValue({});
const removeChannelSpy = vi.fn().mockResolvedValue('ok');
const createdChannels: Array<{ name: string }> = [];

const supabaseChannelMock = vi.fn((name: string) => {
  const ch = {
    name,
    on: channelOnSpy,
    subscribe: channelSubscribeSpy,
    send: channelSendSpy,
  };
  createdChannels.push(ch);
  return ch;
});

let mockCurrentUser: AuthUser | null = null;
const authListeners = new Set<(user: AuthUser | null) => void>();

vi.mock('../lib/supabase', () => ({
  supabase: {
    channel: supabaseChannelMock,
    removeChannel: removeChannelSpy,
  },
  isSupabaseConfigured: () => true,
  isCloudConfigured: () => true,
}));

vi.mock('../services/authService', () => ({
  authService: {
    getCurrentUser: () => mockCurrentUser,
    onAuthStateChange: (cb: (user: AuthUser | null) => void) => {
      authListeners.add(cb);
      return () => authListeners.delete(cb);
    },
  },
}));

describe('Handoff Realtime Channel Isolation', () => {
  beforeEach(() => {
    createdChannels.length = 0;
    supabaseChannelMock.mockClear();
    channelSubscribeSpy.mockClear();
    removeChannelSpy.mockClear();
    mockCurrentUser = null;
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0' });
  });

  it('returns null channel for guests/unauthenticated users and scoped channel for signed-in users', async () => {
    const { getHandoffChannelName } = await import('../services/handoffService');

    expect(getHandoffChannelName(null)).toBeNull();
    expect(getHandoffChannelName({ id: 'guest_user', isGuest: true })).toBeNull();
    expect(getHandoffChannelName({ id: '   ', isGuest: false })).toBeNull();
    expect(getHandoffChannelName({ id: 'usr_999', isGuest: false })).toBe('aura_handoff_room:usr_999');
  });

  it('no-ops Realtime subscription for guests and isolates Realtime channels per userId', async () => {
    const { handoffService } = await import('../services/handoffService');

    // Initial unauthenticated state: zero global 'aura_handoff_room' subscriptions
    expect(handoffService.getActiveRealtimeChannelName()).toBeNull();
    expect(supabaseChannelMock).not.toHaveBeenCalled();

    // Guest login must not subscribe to Realtime
    const guestUser: AuthUser = {
      id: 'guest_user',
      email: 'guest@aurawav.app',
      name: 'Guest',
      isGuest: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    mockCurrentUser = guestUser;
    handoffService.syncRealtimeSubscription(guestUser);
    expect(handoffService.getActiveRealtimeChannelName()).toBeNull();
    expect(supabaseChannelMock).not.toHaveBeenCalled();

    // Authenticated user 1 subscribes strictly to user-scoped channel
    const userA: AuthUser = {
      id: 'uid_alpha',
      email: 'alpha@aurawav.app',
      name: 'Alpha',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    mockCurrentUser = userA;
    handoffService.syncRealtimeSubscription(userA);
    expect(handoffService.getActiveRealtimeChannelName()).toBe('aura_handoff_room:uid_alpha');
    expect(supabaseChannelMock).toHaveBeenCalledWith('aura_handoff_room:uid_alpha');
    expect(channelSubscribeSpy).toHaveBeenCalledTimes(1);

    // Switching to user 2 removes user 1 channel cleanly before subscribing to user 2 channel
    const userB: AuthUser = {
      id: 'uid_beta',
      email: 'beta@aurawav.app',
      name: 'Beta',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    mockCurrentUser = userB;
    handoffService.syncRealtimeSubscription(userB);
    expect(removeChannelSpy).toHaveBeenCalledTimes(1);
    expect(handoffService.getActiveRealtimeChannelName()).toBe('aura_handoff_room:uid_beta');

    // Signing out / returning to guest tears down active channel
    mockCurrentUser = null;
    handoffService.syncRealtimeSubscription(null);
    expect(removeChannelSpy).toHaveBeenCalledTimes(2);
    expect(handoffService.getActiveRealtimeChannelName()).toBeNull();
  });
});
