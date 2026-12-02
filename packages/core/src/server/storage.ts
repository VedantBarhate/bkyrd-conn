import type { CompatInfo, PeerRole, RoomStatus, SignalEnvelope } from '@backyard-connect/protocol';

export interface RoomSeat {
  role: PeerRole;
  sessionToken: string;
  reconnectToken: string;
  joinedAt: number;
  ready: boolean;
}

export interface RoomRecord {
  roomId: string;
  status: RoomStatus;
  inviteToken: string;
  oneTimeInvite: boolean;
  inviteConsumed: boolean;
  compat: CompatInfo;
  createdAt: number;
  expiresAt: number;
  host: RoomSeat;
  guest: RoomSeat | null;
}

export interface ReserveSeatResult {
  ok: true;
  room: RoomRecord;
  seat: RoomSeat;
}

export interface ReserveSeatFailure {
  ok: false;
  reason: 'NOT_FOUND' | 'EXPIRED' | 'FULL' | 'INVALID_INVITE' | 'INVITE_REUSED' | 'CLOSED';
}

export interface RoomStore {
  createRoom(room: RoomRecord): Promise<void>;
  getRoom(roomId: string): Promise<RoomRecord | null>;
  /**
   * Atomically validates the invite and reserves the guest seat.
   * Implementations MUST guarantee that concurrent calls cannot both succeed.
   */
  reserveGuestSeat(
    roomId: string,
    inviteToken: string,
    guestSeat: RoomSeat,
    now: number,
  ): Promise<ReserveSeatResult | ReserveSeatFailure>;
  updateSeatReady(roomId: string, role: PeerRole, ready: boolean): Promise<RoomRecord | null>;
  rotateReconnectSession(
    roomId: string,
    reconnectToken: string,
    newSessionToken: string,
    now: number,
  ): Promise<{ room: RoomRecord; seat: RoomSeat } | null>;
  closeRoom(roomId: string): Promise<void>;
}

export interface SignalingStore {
  pushSignal(roomId: string, signal: Omit<SignalEnvelope, 'seq'>, ttlSeconds: number): Promise<SignalEnvelope>;
  pollSignals(roomId: string, afterSeq: number): Promise<SignalEnvelope[]>;
  clearSignals(roomId: string): Promise<void>;
}
