import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BackyardError,
  CreateRoomRequestSchema,
  JoinRoomRequestSchema,
  OwnerLoginRequestSchema,
  PROTOCOL_VERSION,
  ReadinessUpdateSchema,
  ReconnectRoomRequestSchema,
  SendSignalRequestSchema,
  isBackyardError,
} from '@backyard-connect/protocol';
import {
  RoomCoordinator,
  SlidingWindowRateLimiter,
  type RoomCoordinatorConfig,
} from '@backyard-connect/core/server';

export interface BackyardHttpHandlerConfig extends RoomCoordinatorConfig {
  mode: 'rooms' | 'federation';
  basePath?: string | undefined;
  /**
   * Explicit allowed origins for CORS.
   * In 'federation' mode, if omitted, any origin is allowed for invite-gated/peer-gated endpoints
   * (owner endpoints still require the owner token).
   */
  allowedOrigins?: string[] | undefined;
  iceServers?: RTCIceServer[] | undefined;
  rateLimitMaxRequests?: number | undefined;
  rateLimitWindowMs?: number | undefined;
}

function errorStatusCode(err: BackyardError): number {
  switch (err.code) {
    case 'INVALID_CODE':
    case 'INVALID_INPUT':
    case 'INVALID_ORIGIN':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'ROOM_NOT_FOUND':
      return 404;
    case 'ROOM_FULL':
    case 'INVITE_REUSED':
    case 'VERSION_MISMATCH':
      return 409;
    case 'ROOM_EXPIRED':
      return 410;
    case 'PAYLOAD_TOO_LARGE':
      return 413;
    case 'RATE_LIMITED':
      return 429;
    default:
      return 500;
  }
}

function resolveCorsHeaders(
  req: Request,
  config: BackyardHttpHandlerConfig,
  isOwnerOnlyRoute: boolean,
): Record<string, string> {
  const origin = req.headers.get('origin');
  if (!origin) return {};

  let allowOrigin: string | null = null;
  if (config.allowedOrigins && config.allowedOrigins.length > 0) {
    if (config.allowedOrigins.includes(origin) || config.allowedOrigins.includes('*')) {
      allowOrigin = origin;
    }
  } else if (config.mode === 'federation' && !isOwnerOnlyRoute) {
    allowOrigin = origin;
  }

  if (!allowOrigin) return {};
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  corsHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders,
    },
  });
}

function getBearerToken(req: Request): string | undefined {
  const auth = req.headers.get('authorization');
  if (!auth) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match?.[1];
}

async function parseJsonBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BackyardError({
      code: 'INVALID_INPUT',
      message: 'Request body must be valid JSON.',
    });
  }
}

export function createBackyardHttpHandler(config: BackyardHttpHandlerConfig) {
  const coordinator = new RoomCoordinator(config);
  const basePath = (config.basePath ?? '/api/backyard').replace(/\/+$/, '');
  const limiter = new SlidingWindowRateLimiter({
    windowMs: config.rateLimitWindowMs ?? 60_000,
    maxRequests: config.rateLimitMaxRequests ?? 240,
  });

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const pathname = url.pathname;
    if (!pathname.startsWith(basePath)) {
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
    }
    const route = pathname.slice(basePath.length) || '/';
    const isOwnerOnlyRoute = route === '/auth/login' || route === '/rooms';
    const cors = resolveCorsHeaders(req, config, isOwnerOnlyRoute);

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      const clientIp =
        req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        req.headers.get('x-real-ip') ||
        'local';
      limiter.assertAllowed(`${clientIp}:${route}`);

      if (req.method === 'GET' && route === '/health') {
        return jsonResponse(
          {
            ok: true,
            mode: config.mode,
            protocolVersion: PROTOCOL_VERSION,
            appId: config.appId ?? null,
            appVersion: config.appVersion ?? null,
            iceServers: config.iceServers ?? [{ urls: 'stun:stun.l.google.com:19302' }],
          },
          200,
          cors,
        );
      }

      if (req.method === 'POST' && route === '/auth/login') {
        const parsed = OwnerLoginRequestSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Passphrase is required.',
          });
        }
        const result = coordinator.authenticateOwner(parsed.data.passphrase);
        return jsonResponse(result, 200, cors);
      }

      if (req.method === 'POST' && route === '/rooms') {
        const parsed = CreateRoomRequestSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Invalid room creation options.',
            details: { issues: parsed.error.issues },
          });
        }
        const ownerToken = getBearerToken(req);
        const created = await coordinator.createRoom({
          ownerToken,
          appId: parsed.data.appId,
          appVersion: parsed.data.appVersion,
          ttlSeconds: parsed.data.ttlSeconds,
          oneTimeInvite: parsed.data.oneTimeInvite,
        });
        return jsonResponse(
          {
            roomId: created.room.roomId,
            inviteToken: created.room.inviteToken,
            expiresAt: created.room.expiresAt,
            reconnectToken: created.room.host.reconnectToken,
            peerToken: created.hostPeerToken,
            compat: created.room.compat,
          },
          201,
          cors,
        );
      }

      const roomMatch = /^\/rooms\/([A-Za-z0-9_-]+)\/(join|reconnect|signals|ready|close)$/.exec(route);
      if (!roomMatch) {
        return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }, 404, cors);
      }

      const roomId = roomMatch[1]!;
      const action = roomMatch[2]!;

      if (req.method === 'POST' && action === 'join') {
        const parsed = JoinRoomRequestSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Invalid join request.',
            details: { issues: parsed.error.issues },
          });
        }
        const joined = await coordinator.joinRoom({
          roomId,
          inviteToken: parsed.data.invite,
          compat: parsed.data.compat,
        });
        return jsonResponse(
          {
            roomId: joined.room.roomId,
            role: 'guest',
            peerToken: joined.guestPeerToken,
            reconnectToken: joined.reconnectToken,
            expiresAt: joined.room.expiresAt,
            compat: joined.room.compat,
          },
          200,
          cors,
        );
      }

      if (req.method === 'POST' && action === 'reconnect') {
        const parsed = ReconnectRoomRequestSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Invalid reconnect request.',
          });
        }
        const reconnected = await coordinator.reconnect({
          roomId,
          reconnectToken: parsed.data.reconnectToken,
        });
        return jsonResponse(
          {
            roomId: reconnected.room.roomId,
            role: reconnected.role,
            peerToken: reconnected.peerToken,
            expiresAt: reconnected.room.expiresAt,
          },
          200,
          cors,
        );
      }

      const peerToken = getBearerToken(req);
      if (!peerToken) {
        throw new BackyardError({
          code: 'UNAUTHORIZED',
          message: 'Missing peer Bearer token.',
        });
      }

      if (req.method === 'POST' && action === 'signals') {
        const parsed = SendSignalRequestSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Invalid signal payload.',
          });
        }
        const envelope = await coordinator.postSignal({
          roomId,
          peerToken,
          type: parsed.data.type,
          payload: parsed.data.payload,
        });
        return jsonResponse({ envelope }, 201, cors);
      }

      if (req.method === 'GET' && action === 'signals') {
        const afterSeqRaw = url.searchParams.get('afterSeq');
        const afterSeq = afterSeqRaw !== null ? Number(afterSeqRaw) : -1;
        if (!Number.isInteger(afterSeq) || afterSeq < -1) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'afterSeq must be an integer >= -1.',
          });
        }
        const poll = await coordinator.pollSignals({ roomId, peerToken, afterSeq });
        return jsonResponse(poll, 200, cors);
      }

      if (req.method === 'POST' && action === 'ready') {
        const parsed = ReadinessUpdateSchema.safeParse(await parseJsonBody(req));
        if (!parsed.success) {
          throw new BackyardError({
            code: 'INVALID_INPUT',
            message: 'Invalid readiness payload.',
          });
        }
        const readiness = await coordinator.setReady({
          roomId,
          peerToken,
          ready: parsed.data.ready,
        });
        return jsonResponse(readiness, 200, cors);
      }

      if (req.method === 'POST' && action === 'close') {
        await coordinator.closeRoom({ roomId, peerToken });
        return jsonResponse({ closed: true }, 200, cors);
      }

      return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } }, 405, cors);
    } catch (err) {
      if (isBackyardError(err)) {
        return jsonResponse({ error: err.toJSON() }, errorStatusCode(err), cors);
      }
      return jsonResponse(
        { error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } },
        500,
        cors,
      );
    }
  };
}

/**
 * Adapts a Web Fetch `(Request) => Promise<Response>` handler into a Node.js `http.RequestListener`.
 */
export function toNodeHttpListener(handler: (req: Request) => Promise<Response>) {
  return async (nodeReq: IncomingMessage, nodeRes: ServerResponse): Promise<void> => {
    const protocol = 'http';
    const host = nodeReq.headers.host ?? 'localhost';
    const url = `${protocol}://${host}${nodeReq.url ?? '/'}`;

    const chunks: Buffer[] = [];
    for await (const chunk of nodeReq) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    const headers = new Headers();
    for (const [k, v] of Object.entries(nodeReq.headers)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else if (v !== undefined) {
        headers.set(k, v);
      }
    }

    const method = nodeReq.method ?? 'GET';
    const reqInit: RequestInit = { method, headers };
    if (body && method !== 'GET' && method !== 'HEAD') {
      reqInit.body = body;
    }

    const webRes = await handler(new Request(url, reqInit));
    nodeRes.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => {
      nodeRes.setHeader(key, value);
    });
    const resBuf = Buffer.from(await webRes.arrayBuffer());
    nodeRes.end(resBuf);
  };
}
