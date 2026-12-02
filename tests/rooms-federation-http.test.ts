import http from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import { createMemoryStores } from '../adapters/memory/src/index.js';
import { createRoomsServer, toNodeHttpListener } from '../packages/rooms/src/server.js';
import { createFederationServer } from '../packages/federation/src/server.js';
import { decodeSmartRoomCode, encodeSmartRoomCode, PROTOCOL_VERSION } from '../packages/protocol/src/index.js';

async function startTestServer(handler: (req: Request) => Promise<Response>): Promise<{
  origin: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(toNodeHttpListener(handler));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected AddressInfo');
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('Rooms & Federation HTTP Integration', () => {
  const closers: Array<() => Promise<void>> = [];

  afterAll(async () => {
    await Promise.all(closers.map((c) => c()));
  });

  it('runs full Rooms HTTP lifecycle on a single deployment', async () => {
    const stores = createMemoryStores();
    const srv = await startTestServer(
      createRoomsServer({
        ...stores,
        ownerPassphrase: 'rooms-owner-password',
        sessionSecret: 'rooms-session-secret-at-least-32-chars!!',
        appId: 'rooms-test',
        appVersion: '1.0.0',
      }),
    );
    closers.push(srv.close);

    // Owner login
    const loginRes = await fetch(`${srv.origin}/api/backyard/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'rooms-owner-password' }),
    });
    expect(loginRes.status).toBe(200);
    const { ownerToken } = (await loginRes.json()) as { ownerToken: string };

    // Create room
    const createRes = await fetch(`${srv.origin}/api/backyard/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ appId: 'rooms-test', appVersion: '1.0.0' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { roomId: string; inviteToken: string; peerToken: string };

    // Guest joins without owner passphrase
    const joinRes = await fetch(`${srv.origin}/api/backyard/rooms/${created.roomId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invite: created.inviteToken,
        compat: { protocolVersion: 1, appId: 'rooms-test', appVersion: '1.0.0' },
      }),
    });
    expect(joinRes.status).toBe(200);
    const joined = (await joinRes.json()) as { peerToken: string; role: string };
    expect(joined.role).toBe('guest');

    // Third participant rejected
    const thirdRes = await fetch(`${srv.origin}/api/backyard/rooms/${created.roomId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invite: created.inviteToken }),
    });
    expect(thirdRes.status).toBe(409);
  });

  it('runs cross-instance Federation flow with CORS and Smart Room Codes', async () => {
    const storesA = createMemoryStores();
    const storesB = createMemoryStores();

    const instanceA = await startTestServer(
      createFederationServer({
        ...storesA,
        ownerPassphrase: 'alice-password',
        sessionSecret: 'alice-session-secret-at-least-32-chars!!',
        appId: 'fed-game',
        appVersion: '1.0.0',
      }),
    );
    const instanceB = await startTestServer(
      createFederationServer({
        ...storesB,
        ownerPassphrase: 'bob-password',
        sessionSecret: 'bob-session-secret-at-least-32-chars!!!!',
        appId: 'fed-game',
        appVersion: '1.0.0',
      }),
    );
    closers.push(instanceA.close, instanceB.close);

    // Alice authenticates on Instance A and creates a room
    const loginA = await fetch(`${instanceA.origin}/api/backyard/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'alice-password' }),
    });
    const { ownerToken: tokenA } = (await loginA.json()) as { ownerToken: string };

    const createA = await fetch(`${instanceA.origin}/api/backyard/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ appId: 'fed-game', appVersion: '1.0.0' }),
    });
    const createdA = (await createA.json()) as { roomId: string; inviteToken: string; peerToken: string };

    const smartCode = encodeSmartRoomCode({
      v: PROTOCOL_VERSION,
      origin: instanceA.origin,
      roomId: createdA.roomId,
      invite: createdA.inviteToken,
      appId: 'fed-game',
      appVersion: '1.0.0',
    });

    // Bob decodes Smart Room Code and contacts Instance A from Instance B's origin (CORS)
    const decoded = decodeSmartRoomCode(smartCode);
    expect(decoded.origin).toBe(instanceA.origin);

    const joinRes = await fetch(`${decoded.origin}/api/backyard/rooms/${decoded.roomId}/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: instanceB.origin,
      },
      body: JSON.stringify({
        invite: decoded.invite,
        compat: { protocolVersion: 1, appId: 'fed-game', appVersion: '1.0.0' },
      }),
    });
    expect(joinRes.status).toBe(200);
    expect(joinRes.headers.get('access-control-allow-origin')).toBe(instanceB.origin);
    const joinedB = (await joinRes.json()) as { peerToken: string };

    // Ready status synchronization
    const r1 = await fetch(`${decoded.origin}/api/backyard/rooms/${decoded.roomId}/ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${createdA.peerToken}` },
      body: JSON.stringify({ ready: true }),
    });
    expect(await r1.json()).toEqual({ hostReady: true, guestReady: false, bothReady: false });

    const r2 = await fetch(`${decoded.origin}/api/backyard/rooms/${decoded.roomId}/ready`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${joinedB.peerToken}`, Origin: instanceB.origin },
      body: JSON.stringify({ ready: true }),
    });
    expect(await r2.json()).toEqual({ hostReady: true, guestReady: true, bothReady: true });
  });
});
