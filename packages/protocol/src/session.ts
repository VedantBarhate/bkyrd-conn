import type { BackyardError } from './errors.js';
import type { CompatInfo, PeerRole, SessionState } from './schemas.js';

export type Unsubscribe = () => void;

export type SessionPayload = string | Uint8Array | ArrayBuffer | Record<string, unknown>;

export interface SendOptions {
  /**
   * Reliable & ordered delivery (default: true).
   * Set to false for low-latency unreliable updates (e.g., high-frequency positions).
   */
  reliable?: boolean | undefined;
}

export interface ReadinessSnapshot {
  localReady: boolean;
  remoteReady: boolean;
  bothReady: boolean;
}

export interface SessionStats {
  state: SessionState;
  rttMs: number | null;
  bufferedAmount: number;
  bytesSent: number;
  bytesReceived: number;
}

export interface BackyardSession {
  readonly role: PeerRole;
  readonly state: SessionState;
  readonly readiness: ReadinessSnapshot;

  send(data: SessionPayload, options?: SendOptions): void;
  ping(): Promise<number>;
  setReady(ready: boolean): Promise<void>;
  disconnect(reason?: string): Promise<void>;
  getStats(): SessionStats;

  onMessage(handler: (data: unknown, meta: { binary: boolean; reliable: boolean }) => void): Unsubscribe;
  onStateChange(handler: (state: SessionState) => void): Unsubscribe;
  onReadinessChange(handler: (readiness: ReadinessSnapshot) => void): Unsubscribe;
  onError(handler: (error: BackyardError) => void): Unsubscribe;
}

export interface CreatedRoomResult {
  roomId: string;
  code: string;
  invite: string;
  expiresAt: number;
  reconnectToken: string;
}

export interface JoinedRoomResult {
  roomId: string;
  role: PeerRole;
  expiresAt: number;
  reconnectToken: string;
  compat: CompatInfo;
}
