import type { PeerRole, SignalEnvelope } from '@backyard-connect/protocol';
import {
  constantTimeEqualString,
  type ReserveSeatFailure,
  type ReserveSeatResult,
  type RoomRecord,
  type RoomSeat,
  type RoomStore,
  type SignalingStore,
} from '@backyard-connect/core/server';

export class MemoryRoomStore implements RoomStore {
  private readonly rooms = new Map<string, RoomRecord>();

  async createRoom(room: RoomRecord): Promise<void> {
    this.rooms.set(room.roomId, structuredClone(room));
  }

  async getRoom(roomId: string): Promise<RoomRecord | null> {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    if (room.expiresAt <= Date.now()) {
      this.rooms.delete(roomId);
      return null;
    }
    return structuredClone(room);
  }

  async reserveGuestSeat(
    roomId: string,
    inviteToken: string,
    guestSeat: RoomSeat,
    now: number,
  ): Promise<ReserveSeatResult | ReserveSeatFailure> {
    const room = this.rooms.get(roomId);
    if (!room) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (room.expiresAt <= now) {
      this.rooms.delete(roomId);
      return { ok: false, reason: 'EXPIRED' };
    }
    if (room.status === 'closed') {
      return { ok: false, reason: 'CLOSED' };
    }
    if (!constantTimeEqualString(inviteToken, room.inviteToken)) {
      return { ok: false, reason: 'INVALID_INVITE' };
    }
    if (room.guest !== null || room.status === 'locked') {
      return { ok: false, reason: 'FULL' };
    }
    if (room.oneTimeInvite && room.inviteConsumed) {
      return { ok: false, reason: 'INVITE_REUSED' };
    }

    room.guest = structuredClone(guestSeat);
    room.status = 'locked';
    if (room.oneTimeInvite) {
      room.inviteConsumed = true;
    }

    const cloned = structuredClone(room);
    return {
      ok: true,
      room: cloned,
      seat: cloned.guest!,
    };
  }

  async updateSeatReady(roomId: string, role: PeerRole, ready: boolean): Promise<RoomRecord | null> {
    const room = this.rooms.get(roomId);
    if (!room || room.expiresAt <= Date.now()) return null;
    if (role === 'host') {
      room.host.ready = ready;
    } else if (room.guest) {
      room.guest.ready = ready;
    } else {
      return null;
    }
    return structuredClone(room);
  }

  async rotateReconnectSession(
    roomId: string,
    reconnectToken: string,
    newSessionToken: string,
    now: number,
  ): Promise<{ room: RoomRecord; seat: RoomSeat } | null> {
    const room = this.rooms.get(roomId);
    if (!room || room.expiresAt <= now || room.status === 'closed') {
      return null;
    }
    if (constantTimeEqualString(reconnectToken, room.host.reconnectToken)) {
      room.host.sessionToken = newSessionToken;
      const cloned = structuredClone(room);
      return { room: cloned, seat: cloned.host };
    }
    if (room.guest && constantTimeEqualString(reconnectToken, room.guest.reconnectToken)) {
      room.guest.sessionToken = newSessionToken;
      const cloned = structuredClone(room);
      return { room: cloned, seat: cloned.guest! };
    }
    return null;
  }

  async closeRoom(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (room) {
      room.status = 'closed';
      this.rooms.delete(roomId);
    }
  }
}

interface MailboxBucket {
  nextSeq: number;
  expiresAt: number;
  messages: SignalEnvelope[];
}

export class MemorySignalingStore implements SignalingStore {
  private readonly mailboxes = new Map<string, MailboxBucket>();

  async pushSignal(
    roomId: string,
    signal: Omit<SignalEnvelope, 'seq'>,
    ttlSeconds: number,
  ): Promise<SignalEnvelope> {
    const now = Date.now();
    let bucket = this.mailboxes.get(roomId);
    if (!bucket || bucket.expiresAt <= now) {
      bucket = { nextSeq: 0, expiresAt: now + ttlSeconds * 1000, messages: [] };
      this.mailboxes.set(roomId, bucket);
    }
    bucket.expiresAt = now + ttlSeconds * 1000;
    const envelope: SignalEnvelope = {
      ...signal,
      seq: bucket.nextSeq++,
    };
    bucket.messages.push(envelope);
    return structuredClone(envelope);
  }

  async pollSignals(roomId: string, afterSeq: number): Promise<SignalEnvelope[]> {
    const bucket = this.mailboxes.get(roomId);
    if (!bucket || bucket.expiresAt <= Date.now()) {
      this.mailboxes.delete(roomId);
      return [];
    }
    return structuredClone(bucket.messages.filter((m) => m.seq > afterSeq));
  }

  async clearSignals(roomId: string): Promise<void> {
    this.mailboxes.delete(roomId);
  }
}

export function createMemoryStores(): { roomStore: MemoryRoomStore; signalingStore: MemorySignalingStore } {
  return {
    roomStore: new MemoryRoomStore(),
    signalingStore: new MemorySignalingStore(),
  };
}
