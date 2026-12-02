import {
  BackyardError,
  PROTOCOL_VERSION,
  type BackyardSession,
  type CompatInfo,
  type CreatedRoomResult,
  type JoinedRoomResult,
} from '@backyard-connect/protocol';
import {
  createHttpSignaledPeer,
  fetchBackyardJson,
} from '@backyard-connect/core';

export const LOCAL_ROOM_CODE_PREFIX = 'BYR1.' as const;

export interface RoomsClientConfig {
  /** Base origin of the shared deployment (defaults to window.location.origin in browsers). */
  origin?: string | undefined;
  basePath?: string | undefined;
  appId?: string | undefined;
  appVersion?: string | undefined;
  iceServers?: RTCIceServer[] | undefined;
  pollIntervalMs?: number | undefined;
  peerConnectionFactory?: ((config: RTCConfiguration) => RTCPeerConnection) | undefined;
}

export interface CreateRoomOptions {
  ttlSeconds?: number | undefined;
  oneTimeInvite?: boolean | undefined;
}

export function encodeLocalRoomCode(roomId: string, invite: string): string {
  return `${LOCAL_ROOM_CODE_PREFIX}${roomId}.${invite}`;
}

export function decodeLocalRoomCode(rawCode: string): { roomId: string; invite: string } {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(LOCAL_ROOM_CODE_PREFIX)) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Local room code must start with "BYR1.".',
    });
  }
  const rest = trimmed.slice(LOCAL_ROOM_CODE_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Malformed local room code.',
    });
  }
  return {
    roomId: rest.slice(0, dot),
    invite: rest.slice(dot + 1),
  };
}

export interface RoomsClient {
  login(passphrase: string): Promise<{ expiresInSeconds: number }>;
  setOwnerToken(token: string): void;
  createRoom(options?: CreateRoomOptions): Promise<CreatedRoomResult & { session: BackyardSession }>;
  joinRoom(code: string): Promise<JoinedRoomResult & { session: BackyardSession }>;
  reconnect(roomId: string, reconnectToken: string): Promise<{ roomId: string; peerToken: string; expiresAt: number }>;
}

export function createClient(config: RoomsClientConfig = {}): RoomsClient {
  const origin = (
    config.origin ??
    (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');

  if (!origin) {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Rooms client requires an origin when used outside a browser window.',
    });
  }

  const basePath = (config.basePath ?? '/api/backyard').replace(/\/+$/, '');
  const localCompat: CompatInfo = {
    protocolVersion: PROTOCOL_VERSION,
    ...(config.appId ? { appId: config.appId } : {}),
    ...(config.appVersion ? { appVersion: config.appVersion } : {}),
  };

  let ownerToken: string | null = null;

  return {
    async login(passphrase: string) {
      const res = await fetchBackyardJson<{ ownerToken: string; expiresInSeconds: number }>(
        `${origin}${basePath}/auth/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase }),
        },
      );
      ownerToken = res.ownerToken;
      return { expiresInSeconds: res.expiresInSeconds };
    },

    setOwnerToken(token: string) {
      ownerToken = token;
    },

    async createRoom(options: CreateRoomOptions = {}) {
      if (!ownerToken) {
        throw new BackyardError({
          code: 'UNAUTHORIZED',
          message: 'Owner must log in before creating a room.',
        });
      }

      const created = await fetchBackyardJson<{
        roomId: string;
        inviteToken: string;
        expiresAt: number;
        reconnectToken: string;
        peerToken: string;
      }>(`${origin}${basePath}/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          appId: config.appId,
          appVersion: config.appVersion,
          ttlSeconds: options.ttlSeconds,
          oneTimeInvite: options.oneTimeInvite,
        }),
      });

      const { peer } = createHttpSignaledPeer({
        origin,
        basePath,
        roomId: created.roomId,
        peerToken: created.peerToken,
        role: 'host',
        iceServers: config.iceServers,
        compat: localCompat,
        pollIntervalMs: config.pollIntervalMs,
        peerConnectionFactory: config.peerConnectionFactory,
      });

      return {
        roomId: created.roomId,
        code: encodeLocalRoomCode(created.roomId, created.inviteToken),
        invite: created.inviteToken,
        expiresAt: created.expiresAt,
        reconnectToken: created.reconnectToken,
        session: peer,
      };
    },

    async joinRoom(code: string) {
      const { roomId, invite } = decodeLocalRoomCode(code);
      const joined = await fetchBackyardJson<{
        roomId: string;
        role: 'guest';
        peerToken: string;
        reconnectToken: string;
        expiresAt: number;
        compat: CompatInfo;
      }>(`${origin}${basePath}/rooms/${encodeURIComponent(roomId)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invite, compat: localCompat }),
      });

      const { peer } = createHttpSignaledPeer({
        origin,
        basePath,
        roomId: joined.roomId,
        peerToken: joined.peerToken,
        role: 'guest',
        iceServers: config.iceServers,
        compat: localCompat,
        pollIntervalMs: config.pollIntervalMs,
        peerConnectionFactory: config.peerConnectionFactory,
      });

      return {
        roomId: joined.roomId,
        role: 'guest',
        expiresAt: joined.expiresAt,
        reconnectToken: joined.reconnectToken,
        compat: joined.compat,
        session: peer,
      };
    },

    async reconnect(roomId: string, reconnectToken: string) {
      return fetchBackyardJson<{ roomId: string; peerToken: string; expiresAt: number }>(
        `${origin}${basePath}/rooms/${encodeURIComponent(roomId)}/reconnect`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reconnectToken }),
        },
      );
    },
  };
}
