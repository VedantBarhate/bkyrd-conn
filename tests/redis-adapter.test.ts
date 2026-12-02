import { describe, expect, it } from 'vitest';
import {
  RedisRoomStore,
  RedisSignalingStore,
  type RedisExecutor,
} from '@backyard-connect/adapter-redis';
import type { RoomRecord, RoomSeat } from '@backyard-connect/core/server';

class MockRedisExecutor implements RedisExecutor {
  private readonly kv = new Map<string, string>();
  private readonly lists = new Map<string, string[]>();

  async command<T = unknown>(args: (string | number)[]): Promise<T> {
    const cmd = String(args[0]).toUpperCase();
    if (cmd === 'SET') {
      this.kv.set(String(args[1]), String(args[2]));
      return 'OK' as T;
    }
    if (cmd === 'GET') {
      return (this.kv.get(String(args[1])) ?? null) as T;
    }
    if (cmd === 'DEL') {
      for (let i = 1; i < args.length; i += 1) {
        this.kv.delete(String(args[i]));
        this.lists.delete(String(args[i]));
      }
      return 1 as T;
    }
    if (cmd === 'LRANGE') {
      const list = this.lists.get(String(args[1])) ?? [];
      const start = Number(args[2]);
      const stop = Number(args[3]);
      const end = stop === -1 ? list.length : stop + 1;
      return list.slice(start, end) as T;
    }
    if (cmd === 'EVAL') {
      const script = String(args[1]);
      const numKeys = Number(args[2]);
      if (script.includes('reserveGuestSeat') || script.includes('inviteConsumed')) {
        const key = String(args[3]);
        const now = Number(args[4]);
        const invite = String(args[5]);
        const guestSeat = JSON.parse(String(args[6])) as RoomSeat;
        const raw = this.kv.get(key);
        if (!raw) return JSON.stringify({ ok: false, reason: 'NOT_FOUND' }) as T;
        const room = JSON.parse(raw) as RoomRecord;
        if (room.expiresAt <= now) {
          this.kv.delete(key);
          return JSON.stringify({ ok: false, reason: 'EXPIRED' }) as T;
        }
        if (room.status === 'closed') return JSON.stringify({ ok: false, reason: 'CLOSED' }) as T;
        if (room.inviteToken !== invite) return JSON.stringify({ ok: false, reason: 'INVALID_INVITE' }) as T;
        if (room.guest !== null || room.status === 'locked') {
          return JSON.stringify({ ok: false, reason: 'FULL' }) as T;
        }
        if (room.oneTimeInvite && room.inviteConsumed) {
          return JSON.stringify({ ok: false, reason: 'INVITE_REUSED' }) as T;
        }
        room.guest = guestSeat;
        room.status = 'locked';
        if (room.oneTimeInvite) room.inviteConsumed = true;
        this.kv.set(key, JSON.stringify(room));
        return JSON.stringify({ ok: true, room, seat: guestSeat }) as T;
      }

      if (numKeys === 2) {
        const seqKey = String(args[3]);
        const listKey = String(args[4]);
        const env = JSON.parse(String(args[5])) as Record<string, unknown>;
        const next = Number(this.kv.get(seqKey) ?? '0');
        this.kv.set(seqKey, String(next + 1));
        env.seq = next;
        const encoded = JSON.stringify(env);
        const list = this.lists.get(listKey) ?? [];
        list.push(encoded);
        this.lists.set(listKey, list);
        return encoded as T;
      }
    }
    throw new Error(`Unsupported mock Redis command: ${cmd}`);
  }
}

describe('Redis Adapter', () => {
  it('atomically reserves guest seat, rejects 3rd peer, and orders signaling mailbox', async () => {
    const exec = new MockRedisExecutor();
    const roomStore = new RedisRoomStore(exec, 'test:');
    const sigStore = new RedisSignalingStore(exec, 'test:');

    const now = Date.now();
    const room: RoomRecord = {
      roomId: 'R1234',
      status: 'waiting',
      inviteToken: 'secret-invite-token-123456',
      oneTimeInvite: true,
      inviteConsumed: false,
      compat: { protocolVersion: 1 },
      createdAt: now,
      expiresAt: now + 60_000,
      host: {
        role: 'host',
        sessionToken: 'h-jti',
        reconnectToken: 'h-rec',
        joinedAt: now,
        ready: false,
      },
      guest: null,
    };

    await roomStore.createRoom(room);
    const guestSeat: RoomSeat = {
      role: 'guest',
      sessionToken: 'g-jti',
      reconnectToken: 'g-rec',
      joinedAt: now,
      ready: false,
    };

    const res1 = await roomStore.reserveGuestSeat('R1234', 'secret-invite-token-123456', guestSeat, now);
    expect(res1.ok).toBe(true);

    const res2 = await roomStore.reserveGuestSeat('R1234', 'secret-invite-token-123456', guestSeat, now);
    expect(res2).toEqual({ ok: false, reason: 'FULL' });

    const s0 = await sigStore.pushSignal(
      'R1234',
      { id: '1', from: 'host', type: 'offer', payload: { sdp: 'a' }, createdAt: now },
      60,
    );
    const s1 = await sigStore.pushSignal(
      'R1234',
      { id: '2', from: 'guest', type: 'answer', payload: { sdp: 'b' }, createdAt: now },
      60,
    );
    expect(s0.seq).toBe(0);
    expect(s1.seq).toBe(1);

    const polled = await sigStore.pollSignals('R1234', 0);
    expect(polled).toHaveLength(1);
    expect(polled[0]!.seq).toBe(1);
  });
});
