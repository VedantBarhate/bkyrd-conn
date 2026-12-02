import {
  BackyardError,
  PROTOCOL_VERSION,
  decodeSmartRoomCode,
  encodeSmartRoomCode,
  normalizeAndValidateOrigin,
  type BackyardSession,
  type CompatInfo,
  type CreatedRoomResult,
  type JoinedRoomResult,
  type SmartRoomCodePayload,
} from '@backyard-connect/protocol';
import {
  createHttpSignaledPeer,
  fetchBackyardJson,
} from '@backyard-connect/core';

export interface FederationClientConfig {
  /** Base origin of THIS user's personal deployment (defaults to window.location.origin). */
  origin?: string | undefined;
  basePath?: string | undefined;
  appId?: string | undefined;
  appVersion?: string | undefined;
  iceServers?: RTCIceServer[] | undefined;
  pollIntervalMs?: number | undefined;
  allowHttpLocalhost?: boolean | undefined;
  peerConnectionFactory?: ((config: RTCConfiguration) => RTCPeerConnection) | undefined;
}

export interface CreateFederatedRoomOptions {
  ttlSeconds?: number | undefined;
  oneTimeInvite?: boolean | undefined;
}

export interface FederationClient {
  login(passphrase: string): Promise<{ expiresInSeconds: number }>;
  setOwnerToken(token: string): void;
  createRoom(options?: CreateFederatedRoomOptions): Promise<CreatedRoomResult & { session: BackyardSession }>;
  parseCode(smartCode: string): SmartRoomCodePayload;
  joinRoom(smartCode: string): Promise<JoinedRoomResult & { remoteOrigin: string; session: BackyardSession }>;
  reconnect(
    remoteOrigin: string,
    roomId: string,
    reconnectToken: string,
  ): Promise<{ roomId: string; peerToken: string; expiresAt: number }>;
}

export function createClient(config: FederationClientConfig = {}): FederationClient {
  const rawOrigin = config.origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!rawOrigin) {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Federation client requires an origin when used outside a browser window.',
    });
  }

  const allowHttpLocalhost = config.allowHttpLocalhost ?? true;
  const selfOrigin = normalizeAndValidateOrigin(rawOrigin, { allowHttpLocalhost });
  const basePath = (config.basePath ?? '/api/backyard').replace(/\/+$/, '');
  const localCompat: CompatInfo = {
    protocolVersion: PROTOCOL_VERSION,
    ...(config.appId ? { appId: config.appId } : {}),
    ...(config.appVersion ? { appVersion: config.appVersion } : {}),
  };

  let ownerToken: string | null = null;

  function parseCode(smartCode: string): SmartRoomCodePayload {
    return decodeSmartRoomCode(smartCode, { allowHttpLocalhost });
  }

  return {
    async login(passphrase: string) {
      const res = await fetchBackyardJson<{ ownerToken: string; expiresInSeconds: number }>(
        `${selfOrigin}${basePath}/auth/login`,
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

    async createRoom(options: CreateFederatedRoomOptions = {}) {
      if (!ownerToken) {
        throw new BackyardError({
          code: 'UNAUTHORIZED',
          message: 'Owner must log in on their own instance before creating a room.',
        });
      }

      const created = await fetchBackyardJson<{
        roomId: string;
        inviteToken: string;
        expiresAt: number;
        reconnectToken: string;
        peerToken: string;
      }>(`${selfOrigin}${basePath}/rooms`, {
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

      const code = encodeSmartRoomCode(
        {
          v: PROTOCOL_VERSION,
          origin: selfOrigin,
          roomId: created.roomId,
          invite: created.inviteToken,
          ...(config.appId ? { appId: config.appId } : {}),
          ...(config.appVersion ? { appVersion: config.appVersion } : {}),
        },
        { allowHttpLocalhost },
      );

      const { peer } = createHttpSignaledPeer({
        origin: selfOrigin,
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
        code,
        invite: created.inviteToken,
        expiresAt: created.expiresAt,
        reconnectToken: created.reconnectToken,
        session: peer,
      };
    },

    parseCode,

    async joinRoom(smartCode: string) {
      const decoded = parseCode(smartCode);

      if (localCompat.appId && decoded.appId && localCompat.appId !== decoded.appId) {
        throw new BackyardError({
          code: 'VERSION_MISMATCH',
          message: `Application mismatch: local "${localCompat.appId}" vs remote "${decoded.appId}".`,
        });
      }
      if (localCompat.appVersion && decoded.appVersion && localCompat.appVersion !== decoded.appVersion) {
        throw new BackyardError({
          code: 'VERSION_MISMATCH',
          message: `Version mismatch: local v${localCompat.appVersion} vs remote v${decoded.appVersion}.`,
        });
      }

      const joined = await fetchBackyardJson<{
        roomId: string;
        role: 'guest';
        peerToken: string;
        reconnectToken: string;
        expiresAt: number;
        compat: CompatInfo;
      }>(`${decoded.origin}${basePath}/rooms/${encodeURIComponent(decoded.roomId)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invite: decoded.invite,
          compat: localCompat,
        }),
      });

      const { peer } = createHttpSignaledPeer({
        origin: decoded.origin,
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
        remoteOrigin: decoded.origin,
        expiresAt: joined.expiresAt,
        reconnectToken: joined.reconnectToken,
        compat: joined.compat,
        session: peer,
      };
    },

    async reconnect(remoteOrigin: string, roomId: string, reconnectToken: string) {
      const validatedOrigin = normalizeAndValidateOrigin(remoteOrigin, { allowHttpLocalhost });
      return fetchBackyardJson<{ roomId: string; peerToken: string; expiresAt: number }>(
        `${validatedOrigin}${basePath}/rooms/${encodeURIComponent(roomId)}/reconnect`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reconnectToken }),
        },
      );
    },
  };
}
