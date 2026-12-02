import {
  BackyardError,
  MAX_SIGNAL_PAYLOAD_BYTES,
  PROTOCOL_VERSION,
  type CompatInfo,
  type PeerRole,
  type SignalEnvelope,
  type SignalType,
} from '@backyard-connect/protocol';
import {
  generateRandomToken,
  generateRoomId,
  signToken,
  verifyPassphrase,
  verifySignedToken,
} from './crypto.js';
import type { RoomRecord, RoomSeat, RoomStore, SignalingStore } from './storage.js';

export interface RoomCoordinatorConfig {
  roomStore: RoomStore;
  signalingStore: SignalingStore;
  ownerPassphrase: string;
  sessionSecret: string;
  appId?: string | undefined;
  appVersion?: string | undefined;
  defaultRoomTtlSeconds?: number | undefined;
  ownerSessionTtlSeconds?: number | undefined;
}

export interface RoomSessionClaims {
  kind: 'room-peer';
  roomId: string;
  role: PeerRole;
  jti: string;
  [key: string]: unknown;
}

export interface OwnerSessionClaims {
  kind: 'owner';
  [key: string]: unknown;
}

export class RoomCoordinator {
  private readonly roomStore: RoomStore;
  private readonly signalingStore: SignalingStore;
  private readonly ownerPassphrase: string;
  private readonly sessionSecret: string;
  private readonly appId: string | undefined;
  private readonly appVersion: string | undefined;
  private readonly defaultRoomTtlSeconds: number;
  private readonly ownerSessionTtlSeconds: number;

  constructor(config: RoomCoordinatorConfig) {
    this.roomStore = config.roomStore;
    this.signalingStore = config.signalingStore;
    this.ownerPassphrase = config.ownerPassphrase;
    this.sessionSecret = config.sessionSecret;
    this.appId = config.appId;
    this.appVersion = config.appVersion;
    this.defaultRoomTtlSeconds = config.defaultRoomTtlSeconds ?? 3600;
    this.ownerSessionTtlSeconds = config.ownerSessionTtlSeconds ?? 86400;
  }

  authenticateOwner(passphrase: string): { ownerToken: string; expiresInSeconds: number } {
    if (!verifyPassphrase(passphrase, this.ownerPassphrase)) {
      throw new BackyardError({
        code: 'UNAUTHORIZED',
        message: 'Invalid owner passphrase.',
      });
    }
    const ownerToken = signToken<OwnerSessionClaims>(
      { kind: 'owner' },
      this.sessionSecret,
      this.ownerSessionTtlSeconds,
    );
    return { ownerToken, expiresInSeconds: this.ownerSessionTtlSeconds };
  }

  verifyOwnerToken(ownerToken: string): OwnerSessionClaims {
    const claims = verifySignedToken<OwnerSessionClaims>(ownerToken, this.sessionSecret);
    if (claims.kind !== 'owner') {
      throw new BackyardError({
        code: 'UNAUTHORIZED',
        message: 'Token is not an owner session token.',
      });
    }
    return claims;
  }

  verifyPeerToken(peerToken: string, expectedRoomId?: string): RoomSessionClaims {
    const claims = verifySignedToken<RoomSessionClaims>(peerToken, this.sessionSecret);
    if (claims.kind !== 'room-peer') {
      throw new BackyardError({
        code: 'UNAUTHORIZED',
        message: 'Token is not a room peer token.',
      });
    }
    if (expectedRoomId && claims.roomId !== expectedRoomId) {
      throw new BackyardError({
        code: 'FORBIDDEN',
        message: 'Peer token is not scoped to this room.',
      });
    }
    return claims;
  }

  async createRoom(options: {
    ownerToken?: string | undefined;
    passphrase?: string | undefined;
    appId?: string | undefined;
    appVersion?: string | undefined;
    ttlSeconds?: number | undefined;
    oneTimeInvite?: boolean | undefined;
  }): Promise<{
    room: RoomRecord;
    hostPeerToken: string;
  }> {
    if (options.ownerToken) {
      this.verifyOwnerToken(options.ownerToken);
    } else if (options.passphrase) {
      if (!verifyPassphrase(options.passphrase, this.ownerPassphrase)) {
        throw new BackyardError({
          code: 'UNAUTHORIZED',
          message: 'Invalid owner passphrase.',
        });
      }
    } else {
      throw new BackyardError({
        code: 'UNAUTHORIZED',
        message: 'Owner authentication is required to create a room.',
      });
    }

    const now = Date.now();
    const ttlSeconds = options.ttlSeconds ?? this.defaultRoomTtlSeconds;
    const roomId = generateRoomId(10);
    const inviteToken = generateRandomToken(24);
    const hostJti = generateRandomToken(16);
    const hostReconnectToken = generateRandomToken(24);

    const compat: CompatInfo = {
      protocolVersion: PROTOCOL_VERSION,
      ...(options.appId ?? this.appId ? { appId: options.appId ?? this.appId } : {}),
      ...(options.appVersion ?? this.appVersion ? { appVersion: options.appVersion ?? this.appVersion } : {}),
    };

    const hostPeerToken = signToken<RoomSessionClaims>(
      { kind: 'room-peer', roomId, role: 'host', jti: hostJti },
      this.sessionSecret,
      ttlSeconds,
    );

    const room: RoomRecord = {
      roomId,
      status: 'waiting',
      inviteToken,
      oneTimeInvite: options.oneTimeInvite ?? true,
      inviteConsumed: false,
      compat,
      createdAt: now,
      expiresAt: now + ttlSeconds * 1000,
      host: {
        role: 'host',
        sessionToken: hostJti,
        reconnectToken: hostReconnectToken,
        joinedAt: now,
        ready: false,
      },
      guest: null,
    };

    await this.roomStore.createRoom(room);
    return { room, hostPeerToken };
  }

  async joinRoom(options: {
    roomId: string;
    inviteToken: string;
    compat?: CompatInfo | undefined;
  }): Promise<{
    room: RoomRecord;
    guestPeerToken: string;
    reconnectToken: string;
  }> {
    const existing = await this.roomStore.getRoom(options.roomId);
    if (!existing) {
      throw new BackyardError({
        code: 'ROOM_NOT_FOUND',
        message: 'Room not found.',
      });
    }

    if (options.compat) {
      this.assertCompat(existing.compat, options.compat);
    }

    const now = Date.now();
    const remainingTtlSeconds = Math.max(30, Math.ceil((existing.expiresAt - now) / 1000));
    const guestJti = generateRandomToken(16);
    const guestReconnectToken = generateRandomToken(24);

    const guestSeat: RoomSeat = {
      role: 'guest',
      sessionToken: guestJti,
      reconnectToken: guestReconnectToken,
      joinedAt: now,
      ready: false,
    };

    const result = await this.roomStore.reserveGuestSeat(
      options.roomId,
      options.inviteToken,
      guestSeat,
      now,
    );

    if (!result.ok) {
      switch (result.reason) {
        case 'NOT_FOUND':
          throw new BackyardError({ code: 'ROOM_NOT_FOUND', message: 'Room not found.' });
        case 'EXPIRED':
          throw new BackyardError({ code: 'ROOM_EXPIRED', message: 'Room has expired.' });
        case 'CLOSED':
          throw new BackyardError({ code: 'ROOM_EXPIRED', message: 'Room has been closed.' });
        case 'FULL':
          throw new BackyardError({ code: 'ROOM_FULL', message: 'Room is already locked at 2 players.' });
        case 'INVITE_REUSED':
          throw new BackyardError({ code: 'INVITE_REUSED', message: 'One-time invite has already been used.' });
        case 'INVALID_INVITE':
          throw new BackyardError({ code: 'UNAUTHORIZED', message: 'Invalid room invite token.' });
      }
    }

    const guestPeerToken = signToken<RoomSessionClaims>(
      { kind: 'room-peer', roomId: options.roomId, role: 'guest', jti: guestJti },
      this.sessionSecret,
      remainingTtlSeconds,
    );

    return {
      room: result.room,
      guestPeerToken,
      reconnectToken: guestReconnectToken,
    };
  }

  async reconnect(options: {
    roomId: string;
    reconnectToken: string;
  }): Promise<{
    room: RoomRecord;
    role: PeerRole;
    peerToken: string;
  }> {
    const now = Date.now();
    const newJti = generateRandomToken(16);
    const rotated = await this.roomStore.rotateReconnectSession(
      options.roomId,
      options.reconnectToken,
      newJti,
      now,
    );
    if (!rotated) {
      throw new BackyardError({
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired reconnect token.',
      });
    }
    const remainingTtlSeconds = Math.max(30, Math.ceil((rotated.room.expiresAt - now) / 1000));
    const peerToken = signToken<RoomSessionClaims>(
      { kind: 'room-peer', roomId: options.roomId, role: rotated.seat.role, jti: newJti },
      this.sessionSecret,
      remainingTtlSeconds,
    );
    return {
      room: rotated.room,
      role: rotated.seat.role,
      peerToken,
    };
  }

  async postSignal(options: {
    roomId: string;
    peerToken: string;
    type: SignalType;
    payload: unknown;
  }): Promise<SignalEnvelope> {
    const claims = this.verifyPeerToken(options.peerToken, options.roomId);
    const room = await this.assertActivePeer(options.roomId, claims);

    const serializedSize = Buffer.byteLength(JSON.stringify(options.payload ?? null), 'utf8');
    if (serializedSize > MAX_SIGNAL_PAYLOAD_BYTES) {
      throw new BackyardError({
        code: 'PAYLOAD_TOO_LARGE',
        message: `Signal payload exceeds ${MAX_SIGNAL_PAYLOAD_BYTES} bytes.`,
      });
    }

    const ttlSeconds = Math.max(30, Math.ceil((room.expiresAt - Date.now()) / 1000));
    return this.signalingStore.pushSignal(
      options.roomId,
      {
        id: generateRandomToken(12),
        from: claims.role,
        type: options.type,
        payload: options.payload,
        createdAt: Date.now(),
      },
      ttlSeconds,
    );
  }

  async pollSignals(options: {
    roomId: string;
    peerToken: string;
    afterSeq: number;
  }): Promise<{ signals: SignalEnvelope[]; roomStatus: RoomRecord['status']; hostReady: boolean; guestReady: boolean }> {
    const claims = this.verifyPeerToken(options.peerToken, options.roomId);
    const room = await this.assertActivePeer(options.roomId, claims);
    const signals = await this.signalingStore.pollSignals(options.roomId, options.afterSeq);
    return {
      signals,
      roomStatus: room.status,
      hostReady: room.host.ready,
      guestReady: room.guest?.ready ?? false,
    };
  }

  async setReady(options: {
    roomId: string;
    peerToken: string;
    ready: boolean;
  }): Promise<{ hostReady: boolean; guestReady: boolean; bothReady: boolean }> {
    const claims = this.verifyPeerToken(options.peerToken, options.roomId);
    await this.assertActivePeer(options.roomId, claims);
    const updated = await this.roomStore.updateSeatReady(options.roomId, claims.role, options.ready);
    if (!updated) {
      throw new BackyardError({ code: 'ROOM_NOT_FOUND', message: 'Room not found.' });
    }
    const hostReady = updated.host.ready;
    const guestReady = updated.guest?.ready ?? false;
    return { hostReady, guestReady, bothReady: hostReady && guestReady };
  }

  async closeRoom(options: { roomId: string; peerToken: string }): Promise<void> {
    const claims = this.verifyPeerToken(options.peerToken, options.roomId);
    await this.assertActivePeer(options.roomId, claims);
    await this.roomStore.closeRoom(options.roomId);
    await this.signalingStore.clearSignals(options.roomId);
  }

  private async assertActivePeer(roomId: string, claims: RoomSessionClaims): Promise<RoomRecord> {
    const room = await this.roomStore.getRoom(roomId);
    if (!room) {
      throw new BackyardError({ code: 'ROOM_NOT_FOUND', message: 'Room not found.' });
    }
    if (room.status === 'closed' || room.expiresAt <= Date.now()) {
      throw new BackyardError({ code: 'ROOM_EXPIRED', message: 'Room has expired or closed.' });
    }
    const seat = claims.role === 'host' ? room.host : room.guest;
    if (!seat || seat.sessionToken !== claims.jti) {
      throw new BackyardError({ code: 'UNAUTHORIZED', message: 'Peer session is no longer active.' });
    }
    return room;
  }

  private assertCompat(expected: CompatInfo, actual: CompatInfo): void {
    if (expected.protocolVersion !== actual.protocolVersion) {
      throw new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Protocol mismatch: host uses v${expected.protocolVersion}, joiner uses v${actual.protocolVersion}.`,
        details: { expected, actual },
      });
    }
    if (expected.appId && actual.appId && expected.appId !== actual.appId) {
      throw new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Application mismatch: host runs "${expected.appId}", joiner runs "${actual.appId}".`,
        details: { expected, actual },
      });
    }
    if (expected.appVersion && actual.appVersion && expected.appVersion !== actual.appVersion) {
      throw new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Application version mismatch: host is v${expected.appVersion}, joiner is v${actual.appVersion}.`,
        details: { expected, actual },
      });
    }
  }
}
