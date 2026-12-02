import {
  BackyardError,
  type BackyardErrorCode,
  type CompatInfo,
  type PeerRole,
  type SignalEnvelope,
  type Unsubscribe,
} from '@backyard-connect/protocol';
import { createPeer, type BackyardPeer, type SignalingTransport } from './peer.js';

export interface HttpApiErrorBody {
  error?: {
    code?: BackyardErrorCode;
    message?: string;
    details?: Record<string, unknown>;
    retryable?: boolean;
  };
}

export async function fetchBackyardJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (cause) {
    throw new BackyardError({
      code: 'SIGNALING_FAILED',
      message: `Network request to ${url} failed.`,
      retryable: true,
      cause,
    });
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    const errBody = body as HttpApiErrorBody | null;
    const code = errBody?.error?.code ?? (res.status === 401 ? 'UNAUTHORIZED' : 'SIGNALING_FAILED');
    throw new BackyardError({
      code,
      message: errBody?.error?.message ?? `HTTP ${res.status} ${res.statusText}`,
      details: errBody?.error?.details,
      retryable: errBody?.error?.retryable ?? res.status >= 500,
    });
  }

  return body as T;
}

export interface HttpMailboxConfig {
  origin: string;
  basePath: string;
  roomId: string;
  peerToken: string;
  role: PeerRole;
  pollIntervalMs?: number | undefined;
  onPeerJoined?: (() => void) | undefined;
}

export class HttpMailboxTransport implements SignalingTransport {
  private readonly origin: string;
  private readonly basePath: string;
  private readonly roomId: string;
  private peerToken: string;
  private readonly role: PeerRole;
  private readonly pollIntervalMs: number;
  private readonly onPeerJoined: (() => void) | undefined;

  private readonly handlers = new Set<(signal: { type: string; from: PeerRole; payload: unknown }) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private lastSeq = -1;
  private peerJoinedNotified = false;

  constructor(config: HttpMailboxConfig) {
    this.origin = config.origin.replace(/\/+$/, '');
    this.basePath = config.basePath.replace(/\/+$/, '');
    this.roomId = config.roomId;
    this.peerToken = config.peerToken;
    this.role = config.role;
    this.pollIntervalMs = config.pollIntervalMs ?? 350;
    this.onPeerJoined = config.onPeerJoined;
  }

  updatePeerToken(token: string): void {
    this.peerToken = token;
  }

  start(): void {
    if (this.stopped && this.timer) return;
    this.stopped = false;
    void this.pollOnce();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private endpoint(suffix: string): string {
    return `${this.origin}${this.basePath}/rooms/${encodeURIComponent(this.roomId)}${suffix}`;
  }

  async sendSignal(
    type: 'offer' | 'answer' | 'ice' | 'ready' | 'bye' | 'compat',
    payload: unknown,
  ): Promise<void> {
    await fetchBackyardJson(this.endpoint('/signals'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.peerToken}`,
      },
      body: JSON.stringify({ type, payload }),
    });
  }

  onSignal(handler: (signal: { type: string; from: PeerRole; payload: unknown }) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async setServerReady(ready: boolean): Promise<void> {
    await fetchBackyardJson(this.endpoint('/ready'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.peerToken}`,
      },
      body: JSON.stringify({ ready }),
    });
  }

  async closeServerRoom(): Promise<void> {
    await fetchBackyardJson(this.endpoint('/close'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.peerToken}`,
      },
    }).catch(() => undefined);
  }

  private async pollOnce(): Promise<void> {
    if (this.stopped) return;
    try {
      const res = await fetchBackyardJson<{
        signals: SignalEnvelope[];
        roomStatus: 'waiting' | 'locked' | 'closed';
      }>(this.endpoint(`/signals?afterSeq=${this.lastSeq}`), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.peerToken}`,
        },
      });

      if (res.roomStatus === 'locked' && !this.peerJoinedNotified) {
        this.peerJoinedNotified = true;
        this.onPeerJoined?.();
      }

      for (const sig of res.signals) {
        if (sig.seq > this.lastSeq) {
          this.lastSeq = sig.seq;
        }
        if (sig.from !== this.role) {
          for (const h of this.handlers) {
            h({ type: sig.type, from: sig.from, payload: sig.payload });
          }
        }
      }
    } catch {
      // Transient polling errors are retried on the next tick until stopped.
    } finally {
      if (!this.stopped) {
        this.timer = setTimeout(() => {
          void this.pollOnce();
        }, this.pollIntervalMs);
      }
    }
  }
}

export interface WireHttpPeerSessionOptions {
  origin: string;
  basePath: string;
  roomId: string;
  peerToken: string;
  role: PeerRole;
  iceServers?: RTCIceServer[] | undefined;
  compat?: CompatInfo | undefined;
  pollIntervalMs?: number | undefined;
  peerConnectionFactory?: ((config: RTCConfiguration) => RTCPeerConnection) | undefined;
}

export function createHttpSignaledPeer(options: WireHttpPeerSessionOptions): {
  peer: BackyardPeer;
  mailbox: HttpMailboxTransport;
  cleanup: () => void;
} {
  let offerSent = false;
  const peer = createPeer({
    role: options.role,
    iceServers: options.iceServers,
    compat: options.compat,
    peerConnectionFactory: options.peerConnectionFactory,
  });

  const mailbox = new HttpMailboxTransport({
    origin: options.origin,
    basePath: options.basePath,
    roomId: options.roomId,
    peerToken: options.peerToken,
    role: options.role,
    pollIntervalMs: options.pollIntervalMs,
    onPeerJoined: () => {
      if (options.role === 'host' && !offerSent) {
        offerSent = true;
        void (async () => {
          const offer = await peer.createOffer();
          await mailbox.sendSignal('offer', offer);
        })();
      }
    },
  });

  const unsubAttach = peer.attachSignaling(mailbox);
  const unsubState = peer.onStateChange((state) => {
    if (state === 'closed') {
      mailbox.stop();
      unsubAttach();
      unsubState();
    }
  });

  mailbox.start();

  return {
    peer,
    mailbox,
    cleanup: () => {
      mailbox.stop();
      unsubAttach();
      unsubState();
    },
  };
}
