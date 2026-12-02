import { describe, expect, it } from 'vitest';
import { BackyardError } from '@backyard-connect/protocol';
import {
  RoomCoordinator,
  SlidingWindowRateLimiter,
  hashPassphrase,
  signToken,
  verifyPassphrase,
  verifySignedToken,
} from '@backyard-connect/core/server';
import { createMemoryStores } from '@backyard-connect/adapter-memory';

const TEST_SECRET = 'test-session-secret-with-enough-entropy-32+';

describe('Core Server Primitives', () => {
  it('hashes and verifies passphrases with scrypt and supports constant-time plaintext', () => {
    const hashed = hashPassphrase('my-secret-pass');
    expect(hashed.startsWith('scrypt$')).toBe(true);
    expect(verifyPassphrase('my-secret-pass', hashed)).toBe(true);
    expect(verifyPassphrase('wrong-pass', hashed)).toBe(false);
    expect(verifyPassphrase('plain-pass', 'plain-pass')).toBe(true);
    expect(verifyPassphrase('plain-pasx', 'plain-pass')).toBe(false);
  });

  it('signs and verifies HMAC tokens and rejects tampering', () => {
    const token = signToken({ kind: 'owner', sub: 'alice' }, TEST_SECRET, 60);
    const claims = verifySignedToken<{ kind: string; sub: string }>(token, TEST_SECRET);
    expect(claims.sub).toBe('alice');

    const tampered = `${token.slice(0, -2)}xx`;
    expect(() => verifySignedToken(tampered, TEST_SECRET)).toThrowError(BackyardError);
  });

  it('enforces sliding window rate limits', () => {
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1000, maxRequests: 2 });
    limiter.assertAllowed('ip1', 100);
    limiter.assertAllowed('ip1', 200);
    expect(() => limiter.assertAllowed('ip1', 300)).toThrowError(BackyardError);
    limiter.assertAllowed('ip1', 1200);
  });

  it('enforces atomic 2-peer lock, one-time invites, compat check, and reconnect rotation', async () => {
    const { roomStore, signalingStore } = createMemoryStores();
    const coordinator = new RoomCoordinator({
      roomStore,
      signalingStore,
      ownerPassphrase: hashPassphrase('host-pass'),
      sessionSecret: TEST_SECRET,
      appId: 'test-app',
      appVersion: '1.0.0',
    });

    expect(() => coordinator.authenticateOwner('wrong')).toThrowError(BackyardError);
    const { ownerToken } = coordinator.authenticateOwner('host-pass');

    const created = await coordinator.createRoom({ ownerToken, oneTimeInvite: true });
    const roomId = created.room.roomId;
    const inviteToken = created.room.inviteToken;

    // Version mismatch rejected before seat reservation
    await expect(
      coordinator.joinRoom({
        roomId,
        inviteToken,
        compat: { protocolVersion: 1, appId: 'test-app', appVersion: '2.0.0' },
      }),
    ).rejects.toMatchObject({ code: 'VERSION_MISMATCH' });

    // Concurrent joins: only one can succeed
    const [r1, r2] = await Promise.allSettled([
      coordinator.joinRoom({ roomId, inviteToken, compat: { protocolVersion: 1, appId: 'test-app', appVersion: '1.0.0' } }),
      coordinator.joinRoom({ roomId, inviteToken, compat: { protocolVersion: 1, appId: 'test-app', appVersion: '1.0.0' } }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const guestJoin = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof coordinator.joinRoom>>>).value;

    // Third join rejected
    await expect(coordinator.joinRoom({ roomId, inviteToken })).rejects.toMatchObject({
      code: 'ROOM_FULL',
    });

    // Signaling mailbox exchange
    await coordinator.postSignal({
      roomId,
      peerToken: created.hostPeerToken,
      type: 'offer',
      payload: { sdp: 'fake-offer' },
    });
    const polled = await coordinator.pollSignals({
      roomId,
      peerToken: guestJoin.guestPeerToken,
      afterSeq: -1,
    });
    expect(polled.signals).toHaveLength(1);
    expect(polled.signals[0]!.type).toBe('offer');

    // Reconnect rotates session token and invalidates the old token
    const reconnected = await coordinator.reconnect({
      roomId,
      reconnectToken: guestJoin.reconnectToken,
    });
    expect(reconnected.role).toBe('guest');
    await expect(
      coordinator.pollSignals({ roomId, peerToken: guestJoin.guestPeerToken, afterSeq: -1 }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const polledAfterReconnect = await coordinator.pollSignals({
      roomId,
      peerToken: reconnected.peerToken,
      afterSeq: -1,
    });
    expect(polledAfterReconnect.signals).toHaveLength(1);
  });
});
