import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { djAudioEngine } from '../lib/audioEngine';

export interface AuraJamParticipant {
  peerId: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
}

export type AuraJamEventType = 'track' | 'play' | 'pause' | 'seek' | 'heartbeat';

export interface RoomSyncPayload {
  type?: AuraJamEventType;
  trackId: string;
  trackTitle: string;
  artist: string;
  currentTime: number;
  isPlaying: boolean;
  timestamp: number;
  hostId: string;
}

export type SyncConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'unconfigured'
  | 'error';

export interface SyncRoomState {
  roomId: string | null;
  isHost: boolean;
  participantCount: number;
  participants: AuraJamParticipant[];
  driftMs: number;
  isSyncing: boolean;
  connectionStatus: SyncConnectionStatus;
  errorMessage?: string | null;
}

export interface DriftAdjustmentResult {
  action: 'seek' | 'rate';
  playbackRate: 0.98 | 1.0 | 1.02;
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateCryptoId(length: number, alphabet: string): string {
  const bytes = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function generateRoomCode(): string {
  return `AURA-${generateCryptoId(6, ROOM_CODE_ALPHABET)}`;
}

/** Ensures display names never leak raw email addresses over public room presence. */
function sanitizeDisplayName(rawName: string | undefined, isHost: boolean): string {
  const fallback = isHost ? 'Host' : 'Listener';
  if (!rawName) return fallback;
  const trimmed = rawName.trim();
  if (!trimmed) return fallback;
  const noEmail = trimmed.includes('@') ? trimmed.split('@')[0].trim() : trimmed;
  return (noEmail || fallback).slice(0, 28);
}

/**
 * Computes bounded clock-drift correction parameters:
 * - > 2.0s drift -> hard seek + unity 1.0x
 * - > +0.15s drift (behind host) -> gentle 1.02x catchup
 * - < -0.15s drift (ahead of host) -> gentle 0.98x wait
 * - within 150ms -> locked 1.0x
 */
export function computeDriftAdjustment(driftSec: number): DriftAdjustmentResult {
  if (Math.abs(driftSec) > 2.0) {
    return { action: 'seek', playbackRate: 1.0 };
  }
  if (driftSec > 0.15) {
    return { action: 'rate', playbackRate: 1.02 };
  }
  if (driftSec < -0.15) {
    return { action: 'rate', playbackRate: 0.98 };
  }
  return { action: 'rate', playbackRate: 1.0 };
}

/**
 * Live Aura Jam Listening Party Service
 * Uses Supabase Realtime Presence + Broadcast (`aura_jam:<roomCode>`)
 * with host-authoritative transport control and bounded clock drift alignment.
 */
export class SyncPartyService {
  private static instance: SyncPartyService;
  private currentRoomId: string | null = null;
  private isHost = false;
  private readonly peerId = `peer_${generateCryptoId(10, 'abcdefghijklmnopqrstuvwxyz0123456789')}`;
  private displayName = 'Listener';
  private realtimeChannel: RealtimeChannel | null = null;
  private localBroadcast: BroadcastChannel | null = null;
  private syncInterval: ReturnType<typeof setInterval> | null = null;
  private driftCheckInterval: ReturnType<typeof setInterval> | null = null;

  private participants: AuraJamParticipant[] = [];
  private connectionStatus: SyncConnectionStatus = 'idle';
  private errorMessage: string | null = null;
  private hasReceivedPresenceSync = false;

  private onStateChangeCb: ((state: SyncRoomState) => void) | null = null;
  private onHostTrackChangeCb: ((payload: RoomSyncPayload) => void) | null = null;
  private listeners: Set<(state: SyncRoomState) => void> = new Set();
  private lastHostPayload: RoomSyncPayload | null = null;
  private lastSyncedTrackId: string | null = null;
  private currentDriftMs = 0;

  private constructor() {
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.localBroadcast = new BroadcastChannel('aura_sync_party_channel');
        this.localBroadcast.onmessage = (e) => {
          if (!this.isHost && e.data?.type === 'ROOM_HEARTBEAT') {
            this.handleIncomingHostSync(e.data.payload);
          }
        };
      } catch {}
    }
  }

  public static getInstance(): SyncPartyService {
    if (!SyncPartyService.instance) {
      SyncPartyService.instance = new SyncPartyService();
    }
    return SyncPartyService.instance;
  }

  public getAvailability():
    | { available: true; reason: 'ok' }
    | { available: false; reason: 'unconfigured' | 'offline' } {
    if (!isSupabaseConfigured() || !supabase) {
      return { available: false, reason: 'unconfigured' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { available: false, reason: 'offline' };
    }
    return { available: true, reason: 'ok' };
  }

  public subscribe(cb: (state: SyncRoomState) => void): () => void {
    this.listeners.add(cb);
    cb(this.getState());
    return () => {
      this.listeners.delete(cb);
    };
  }

  public onStateChange(cb: (state: SyncRoomState) => void): void {
    this.onStateChangeCb = cb;
    this.subscribe(cb);
  }

  public setOnHostTrackChange(cb: ((payload: RoomSyncPayload) => void) | null): void {
    this.onHostTrackChangeCb = cb;
  }

  public getState(): SyncRoomState {
    return {
      roomId: this.currentRoomId,
      isHost: this.isHost,
      participantCount: this.currentRoomId ? this.participants.length : 0,
      participants: this.currentRoomId ? [...this.participants] : [],
      driftMs: this.currentDriftMs,
      isSyncing: !this.isHost && this.currentRoomId !== null,
      connectionStatus: this.connectionStatus,
      errorMessage: this.errorMessage,
    };
  }

  /**
   * Host a new Aura Jam listening room using Supabase Realtime Presence & Broadcast.
   */
  public async hostRoom(roomId?: string, displayName?: string): Promise<string> {
    await this.leaveRoom();

    const availability = this.getAvailability();
    if (!availability.available) {
      this.connectionStatus = availability.reason;
      this.errorMessage =
        availability.reason === 'unconfigured'
          ? 'Realtime sync requires cloud configuration.'
          : 'You appear to be offline.';
      this.notifyState();
      throw new Error(this.errorMessage);
    }
    if (!supabase) {
      this.connectionStatus = 'unconfigured';
      this.errorMessage = 'Realtime sync requires cloud configuration.';
      this.notifyState();
      throw new Error(this.errorMessage);
    }

    const id = (roomId || generateRoomCode()).trim().toUpperCase();
    this.currentRoomId = id;
    this.isHost = true;
    this.displayName = sanitizeDisplayName(displayName, true);
    this.connectionStatus = 'connecting';
    this.errorMessage = null;
    this.hasReceivedPresenceSync = false;
    this.participants = [
      {
        peerId: this.peerId,
        name: this.displayName,
        isHost: true,
        joinedAt: Date.now(),
      },
    ];

    this.connectRealtimeChannel(id);

    // Host authoritative heartbeat every 1.5s
    this.syncInterval = setInterval(() => {
      this.broadcastHostState('heartbeat');
    }, 1500);

    this.notifyState();
    return id;
  }

  /**
   * Join an existing Aura Jam listening room by room code.
   */
  public async joinRoom(roomId: string, displayName?: string): Promise<void> {
    await this.leaveRoom();

    const availability = this.getAvailability();
    if (!availability.available) {
      this.connectionStatus = availability.reason;
      this.errorMessage =
        availability.reason === 'unconfigured'
          ? 'Realtime sync requires cloud configuration.'
          : 'You appear to be offline.';
      this.notifyState();
      throw new Error(this.errorMessage);
    }
    if (!supabase) {
      this.connectionStatus = 'unconfigured';
      this.errorMessage = 'Realtime sync requires cloud configuration.';
      this.notifyState();
      throw new Error(this.errorMessage);
    }

    const cleanCode = roomId.trim().toUpperCase();
    if (!cleanCode) {
      throw new Error('Room code is required.');
    }

    this.currentRoomId = cleanCode;
    this.isHost = false;
    this.displayName = sanitizeDisplayName(displayName, false);
    this.connectionStatus = 'connecting';
    this.errorMessage = null;
    this.hasReceivedPresenceSync = false;
    this.participants = [
      {
        peerId: this.peerId,
        name: this.displayName,
        isHost: false,
        joinedAt: Date.now(),
      },
    ];

    this.connectRealtimeChannel(cleanCode);

    // Start bounded drift alignment loop
    this.driftCheckInterval = setInterval(() => {
      this.correctClockDrift();
    }, 500);

    this.notifyState();
  }

  private connectRealtimeChannel(roomCode: string): void {
    if (!supabase) return;
    try {
      const channel = supabase.channel(`aura_jam:${roomCode}`, {
        config: {
          presence: {
            key: this.peerId,
          },
        },
      });
      this.realtimeChannel = channel;

      channel
        .on('presence', { event: 'sync' }, () => {
          this.syncPresenceState();
        })
        .on('presence', { event: 'join' }, () => {
          this.syncPresenceState();
        })
        .on('presence', { event: 'leave' }, () => {
          this.syncPresenceState();
        });

      if (!this.isHost) {
        channel.on(
          'broadcast',
          { event: 'host_sync' },
          ({ payload }: { payload: RoomSyncPayload }) => {
            this.handleIncomingHostSync(payload);
          }
        );
      }

      channel.subscribe(async (status: string) => {
        if (this.realtimeChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          this.connectionStatus = 'connected';
          this.errorMessage = null;
          try {
            await channel.track({
              peerId: this.peerId,
              name: this.displayName,
              isHost: this.isHost,
              joinedAt: Date.now(),
            });
          } catch {}
          this.syncPresenceState();
          if (this.isHost) {
            this.broadcastHostState('heartbeat');
          }
          this.notifyState();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.connectionStatus = 'error';
          this.errorMessage = 'Realtime channel connection interrupted.';
          this.notifyState();
        }
      });
    } catch (err) {
      this.connectionStatus = 'error';
      this.errorMessage = err instanceof Error ? err.message : 'Realtime connection error';
    }
  }

  private syncPresenceState(): void {
    if (!this.realtimeChannel || !this.currentRoomId) return;
    try {
      const rawState = this.realtimeChannel.presenceState() as Record<
        string,
        Array<Partial<AuraJamParticipant>>
      >;
      const entries = Object.entries(rawState || {});
      if (entries.length === 0 && !this.hasReceivedPresenceSync) {
        return;
      }

      this.hasReceivedPresenceSync = true;
      const byPeer = new Map<string, AuraJamParticipant>();

      for (const [key, presences] of entries) {
        const list = Array.isArray(presences) ? presences : [];
        for (const item of list) {
          const peerId = String(item.peerId || key);
          if (!peerId) continue;
          byPeer.set(peerId, {
            peerId,
            name: sanitizeDisplayName(item.name, Boolean(item.isHost)),
            isHost: Boolean(item.isHost),
            joinedAt: typeof item.joinedAt === 'number' ? item.joinedAt : Date.now(),
          });
        }
      }

      this.participants = Array.from(byPeer.values()).sort((a, b) => {
        if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
        return a.joinedAt - b.joinedAt;
      });
      this.notifyState();
    } catch {}
  }

  /**
   * Leave currently joined room and tear down subscriptions cleanly.
   */
  public async leaveRoom(): Promise<void> {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = null;
    }
    if (this.driftCheckInterval) {
      clearInterval(this.driftCheckInterval);
      this.driftCheckInterval = null;
    }

    const activeChannel = this.realtimeChannel;
    this.realtimeChannel = null;
    if (activeChannel) {
      try {
        await (activeChannel as unknown as { untrack?: () => Promise<unknown> }).untrack?.();
      } catch {}
      if (supabase) {
        try {
          await supabase.removeChannel(activeChannel);
        } catch {}
      }
    }

    // Restore natural playback rate
    djAudioEngine.setPlaybackRate(1.0);

    this.currentRoomId = null;
    this.isHost = false;
    this.participants = [];
    this.hasReceivedPresenceSync = false;
    this.lastHostPayload = null;
    this.lastSyncedTrackId = null;
    this.currentDriftMs = 0;
    this.connectionStatus = 'idle';
    this.errorMessage = null;
    this.notifyState();
  }

  /**
   * Explicit host transport broadcast (track change, play/pause toggle, manual seek).
   */
  public broadcastHostEvent(type: AuraJamEventType): void {
    this.broadcastHostState(type);
  }

  private broadcastHostState(type: AuraJamEventType = 'heartbeat'): void {
    if (!this.isHost || !this.currentRoomId) return;

    const track = djAudioEngine.getActiveTrack();
    if (!track) return;

    const payload: RoomSyncPayload = {
      type,
      trackId: track.id,
      trackTitle: track.title,
      artist: track.artist,
      currentTime: djAudioEngine.getCurrentTime(),
      isPlaying: djAudioEngine.isPlaying(),
      timestamp: Date.now(),
      hostId: this.peerId,
    };

    const ch = this.realtimeChannel;
    if (ch) {
      ch.send({
        type: 'broadcast',
        event: 'host_sync',
        payload,
      }).catch(() => {});
    }

    if (this.localBroadcast) {
      this.localBroadcast.postMessage({
        type: 'ROOM_HEARTBEAT',
        payload,
      });
    }
  }

  private handleIncomingHostSync(payload: RoomSyncPayload): void {
    if (this.isHost || !payload) return;
    const isTrackChanged =
      Boolean(payload.trackId) && payload.trackId !== this.lastSyncedTrackId;
    this.lastHostPayload = payload;

    if (isTrackChanged) {
      this.lastSyncedTrackId = payload.trackId;
      this.onHostTrackChangeCb?.(payload);
    }

    if (payload.type === 'play' && !djAudioEngine.isPlaying()) {
      djAudioEngine.play().catch(() => {});
    } else if (payload.type === 'pause' && djAudioEngine.isPlaying()) {
      djAudioEngine.pause();
    }

    this.correctClockDrift();
  }

  /**
   * Auto-drift clock synchronization using bounded playback-rate micro adjustments (0.98 / 1.0 / 1.02).
   */
  public correctClockDrift(): void {
    if (this.isHost || !this.lastHostPayload) return;

    const payload = this.lastHostPayload;
    const now = Date.now();
    const networkLatencySec = Math.max(0, (now - payload.timestamp) / 1000);

    const projectedHostTime = payload.isPlaying
      ? payload.currentTime + networkLatencySec
      : payload.currentTime;

    const myTime = djAudioEngine.getCurrentTime();
    const driftSec = projectedHostTime - myTime;
    this.currentDriftMs = Math.round(driftSec * 1000);

    if (payload.isPlaying && !djAudioEngine.isPlaying()) {
      djAudioEngine.play().catch(() => {});
    } else if (!payload.isPlaying && djAudioEngine.isPlaying()) {
      djAudioEngine.pause();
    }

    const adjustment = computeDriftAdjustment(driftSec);
    if (adjustment.action === 'seek') {
      djAudioEngine.seek(projectedHostTime);
      djAudioEngine.setPlaybackRate(1.0);
    } else {
      djAudioEngine.setPlaybackRate(adjustment.playbackRate);
    }

    this.notifyState();
  }

  private notifyState(): void {
    const state = this.getState();
    if (this.onStateChangeCb) {
      this.onStateChangeCb(state);
    }
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (err) {
        console.error('[SyncParty] Listener error:', err);
      }
    });
  }
}

export const syncPartyService = SyncPartyService.getInstance();
