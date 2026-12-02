import { z } from 'zod';
import { PROTOCOL_VERSION } from './smart-code.js';

export const PeerRoleSchema = z.enum(['host', 'guest']);
export type PeerRole = z.infer<typeof PeerRoleSchema>;

export const RoomStatusSchema = z.enum(['waiting', 'locked', 'closed']);
export type RoomStatus = z.infer<typeof RoomStatusSchema>;

export const SessionStateSchema = z.enum([
  'idle',
  'creating',
  'waiting_for_peer',
  'joining',
  'signaling',
  'connecting',
  'connected',
  'ready',
  'reconnecting',
  'closed',
  'error',
]);
export type SessionState = z.infer<typeof SessionStateSchema>;

export const SignalTypeSchema = z.enum([
  'offer',
  'answer',
  'ice',
  'ready',
  'bye',
  'compat',
]);
export type SignalType = z.infer<typeof SignalTypeSchema>;

export const SignalEnvelopeSchema = z.object({
  id: z.string().min(1).max(128),
  seq: z.number().int().nonnegative(),
  from: PeerRoleSchema,
  type: SignalTypeSchema,
  payload: z.unknown(),
  createdAt: z.number().int().nonnegative(),
});
export type SignalEnvelope = z.infer<typeof SignalEnvelopeSchema>;

export const CompatInfoSchema = z.object({
  protocolVersion: z.number().int().positive().default(PROTOCOL_VERSION),
  appId: z.string().min(1).max(128).optional(),
  appVersion: z.string().min(1).max(64).optional(),
});
export type CompatInfo = z.infer<typeof CompatInfoSchema>;

export const IceServerSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

export const MAX_SIGNAL_PAYLOAD_BYTES = 64 * 1024;
export const MAX_DATA_MESSAGE_BYTES = 256 * 1024;

export const SendSignalRequestSchema = z.object({
  type: SignalTypeSchema,
  payload: z.unknown(),
});

export const ReadinessUpdateSchema = z.object({
  ready: z.boolean(),
});

export const JoinRoomRequestSchema = z.object({
  invite: z.string().min(8).max(256),
  compat: CompatInfoSchema.optional(),
});

export const ReconnectRoomRequestSchema = z.object({
  reconnectToken: z.string().min(16).max(256),
});

export const CreateRoomRequestSchema = z.object({
  appId: z.string().min(1).max(128).optional(),
  appVersion: z.string().min(1).max(64).optional(),
  ttlSeconds: z.number().int().min(30).max(86400).optional(),
  oneTimeInvite: z.boolean().optional(),
});

export const OwnerLoginRequestSchema = z.object({
  passphrase: z.string().min(1).max(512),
});
