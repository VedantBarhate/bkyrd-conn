import type { PeerRole, SignalEnvelope } from '@backyard-connect/protocol';
import {
  type ReserveSeatFailure,
  type ReserveSeatResult,
  type RoomRecord,
  type RoomSeat,
  type RoomStore,
  type SignalingStore,
} from '@backyard-connect/core/server';

export interface RedisExecutor {
  command<T = unknown>(args: (string | number)[]): Promise<T>;
}

export interface UpstashRestConfig {
  url: string;
  token: string;
  keyPrefix?: string | undefined;
}

export class UpstashRestExecutor implements RedisExecutor {
  private readonly url: string;
  private readonly token: string;

  constructor(config: UpstashRestConfig) {
    this.url = config.url.replace(/\/+$/, '');
    this.token = config.token;
  }

  async command<T = unknown>(args: (string | number)[]): Promise<T> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      throw new Error(`Upstash Redis HTTP error: ${res.status} ${res.statusText}`);
    }
    const json = (await res.json()) as { result?: T; error?: string };
    if (json.error) {
      throw new Error(`Upstash Redis error: ${json.error}`);
    }
    return json.result as T;
  }
}

const RESERVE_GUEST_SEAT_LUA = `
local raw = redis.call("GET", KEYS[1])
if not raw then
  return cjson.encode({ ok = false, reason = "NOT_FOUND" })
end
local room = cjson.decode(raw)
local now = tonumber(ARGV[1])
local invite = ARGV[2]
local guestSeat = cjson.decode(ARGV[3])

if room.expiresAt <= now then
  redis.call("DEL", KEYS[1])
  return cjson.encode({ ok = false, reason = "EXPIRED" })
end
if room.status == "closed" then
  return cjson.encode({ ok = false, reason = "CLOSED" })
end
if room.inviteToken ~= invite then
  return cjson.encode({ ok = false, reason = "INVALID_INVITE" })
end
if room.guest ~= cjson.null and room.guest ~= nil then
  return cjson.encode({ ok = false, reason = "FULL" })
end
if room.status == "locked" then
  return cjson.encode({ ok = false, reason = "FULL" })
end
if room.oneTimeInvite and room.inviteConsumed then
  return cjson.encode({ ok = false, reason = "INVITE_REUSED" })
end

room.guest = guestSeat
room.status = "locked"
if room.oneTimeInvite then
  room.inviteConsumed = true
end

local ttl = math.max(1, math.ceil((room.expiresAt - now) / 1000))
redis.call("SET", KEYS[1], cjson.encode(room), "EX", ttl)
return cjson.encode({ ok = true, room = room, seat = guestSeat })
`;

const PUSH_SIGNAL_LUA = `
local seq = redis.call("INCR", KEYS[1]) - 1
local env = cjson.decode(ARGV[1])
env.seq = seq
local encoded = cjson.encode(env)
redis.call("RPUSH", KEYS[2], encoded)
local ttl = tonumber(ARGV[2])
redis.call("EXPIRE", KEYS[1], ttl)
redis.call("EXPIRE", KEYS[2], ttl)
return encoded
`;

export class RedisRoomStore implements RoomStore {
  private readonly redis: RedisExecutor;
  private readonly prefix: string;

  constructor(redis: RedisExecutor, prefix = 'byc:') {
    this.redis = redis;
    this.prefix = prefix;
  }

  private roomKey(roomId: string): string {
    return `${this.prefix}room:${roomId}`;
  }

  async createRoom(room: RoomRecord): Promise<void> {
    const ttl = Math.max(1, Math.ceil((room.expiresAt - Date.now()) / 1000));
    await this.redis.command(['SET', this.roomKey(room.roomId), JSON.stringify(room), 'EX', ttl]);
  }

  async getRoom(roomId: string): Promise<RoomRecord | null> {
    const raw = await this.redis.command<string | null>(['GET', this.roomKey(roomId)]);
    if (!raw) return null;
    const room = JSON.parse(raw) as RoomRecord;
    if (room.expiresAt <= Date.now()) {
      await this.redis.command(['DEL', this.roomKey(roomId)]);
      return null;
    }
    return room;
  }

  async reserveGuestSeat(
    roomId: string,
    inviteToken: string,
    guestSeat: RoomSeat,
    now: number,
  ): Promise<ReserveSeatResult | ReserveSeatFailure> {
    const raw = await this.redis.command<string>([
      'EVAL',
      RESERVE_GUEST_SEAT_LUA,
      1,
      this.roomKey(roomId),
      now,
      inviteToken,
      JSON.stringify(guestSeat),
    ]);
    return JSON.parse(raw) as ReserveSeatResult | ReserveSeatFailure;
  }

  async updateSeatReady(roomId: string, role: PeerRole, ready: boolean): Promise<RoomRecord | null> {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    if (role === 'host') {
      room.host.ready = ready;
    } else if (room.guest) {
      room.guest.ready = ready;
    } else {
      return null;
    }
    const ttl = Math.max(1, Math.ceil((room.expiresAt - Date.now()) / 1000));
    await this.redis.command(['SET', this.roomKey(roomId), JSON.stringify(room), 'EX', ttl]);
    return room;
  }

  async rotateReconnectSession(
    roomId: string,
    reconnectToken: string,
    newSessionToken: string,
    now: number,
  ): Promise<{ room: RoomRecord; seat: RoomSeat } | null> {
    const room = await this.getRoom(roomId);
    if (!room || room.expiresAt <= now || room.status === 'closed') return null;

    let seat: RoomSeat | null = null;
    if (room.host.reconnectToken === reconnectToken) {
      room.host.sessionToken = newSessionToken;
      seat = room.host;
    } else if (room.guest && room.guest.reconnectToken === reconnectToken) {
      room.guest.sessionToken = newSessionToken;
      seat = room.guest;
    }
    if (!seat) return null;

    const ttl = Math.max(1, Math.ceil((room.expiresAt - now) / 1000));
    await this.redis.command(['SET', this.roomKey(roomId), JSON.stringify(room), 'EX', ttl]);
    return { room, seat };
  }

  async closeRoom(roomId: string): Promise<void> {
    await this.redis.command(['DEL', this.roomKey(roomId)]);
  }
}

export class RedisSignalingStore implements SignalingStore {
  private readonly redis: RedisExecutor;
  private readonly prefix: string;

  constructor(redis: RedisExecutor, prefix = 'byc:') {
    this.redis = redis;
    this.prefix = prefix;
  }

  private seqKey(roomId: string): string {
    return `${this.prefix}sigseq:${roomId}`;
  }

  private listKey(roomId: string): string {
    return `${this.prefix}siglist:${roomId}`;
  }

  async pushSignal(
    roomId: string,
    signal: Omit<SignalEnvelope, 'seq'>,
    ttlSeconds: number,
  ): Promise<SignalEnvelope> {
    const raw = await this.redis.command<string>([
      'EVAL',
      PUSH_SIGNAL_LUA,
      2,
      this.seqKey(roomId),
      this.listKey(roomId),
      JSON.stringify(signal),
      Math.max(1, ttlSeconds),
    ]);
    return JSON.parse(raw) as SignalEnvelope;
  }

  async pollSignals(roomId: string, afterSeq: number): Promise<SignalEnvelope[]> {
    const start = Math.max(0, afterSeq + 1);
    const items = await this.redis.command<string[]>(['LRANGE', this.listKey(roomId), start, -1]);
    if (!Array.isArray(items)) return [];
    return items.map((item) => JSON.parse(item) as SignalEnvelope);
  }

  async clearSignals(roomId: string): Promise<void> {
    await this.redis.command(['DEL', this.seqKey(roomId), this.listKey(roomId)]);
  }
}

export function createUpstashRedisStores(config: UpstashRestConfig): {
  roomStore: RedisRoomStore;
  signalingStore: RedisSignalingStore;
} {
  const executor = new UpstashRestExecutor(config);
  const prefix = config.keyPrefix ?? 'byc:';
  return {
    roomStore: new RedisRoomStore(executor, prefix),
    signalingStore: new RedisSignalingStore(executor, prefix),
  };
}
