import {
  BackyardError,
  MAX_DATA_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  type BackyardSession,
  type CompatInfo,
  type PeerRole,
  type ReadinessSnapshot,
  type SendOptions,
  type SessionPayload,
  type SessionState,
  type SessionStats,
  type Unsubscribe,
} from '@backyard-connect/protocol';

export interface SignalingTransport {
  sendSignal(type: 'offer' | 'answer' | 'ice' | 'ready' | 'bye' | 'compat', payload: unknown): Promise<void>;
  onSignal(handler: (signal: { type: string; from: PeerRole; payload: unknown }) => void): Unsubscribe;
}

export interface CreatePeerOptions {
  role: PeerRole;
  iceServers?: RTCIceServer[] | undefined;
  maxBufferedBytes?: number | undefined;
  maxMessageBytes?: number | undefined;
  enableUnreliableChannel?: boolean | undefined;
  compat?: CompatInfo | undefined;
  /** Optional custom RTCPeerConnection factory for testing or polyfills. */
  peerConnectionFactory?: ((config: RTCConfiguration) => RTCPeerConnection) | undefined;
}

type ControlFrame =
  | { kind: 'ping'; id: string; sentAt: number }
  | { kind: 'pong'; id: string; sentAt: number }
  | { kind: 'ready'; ready: boolean }
  | { kind: 'compat'; compat: CompatInfo }
  | { kind: 'bye'; reason?: string | undefined };

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

export interface BackyardPeer extends BackyardSession {
  createOffer(): Promise<RTCSessionDescriptionInit>;
  acceptOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit>;
  acceptAnswer(answer: RTCSessionDescriptionInit): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  onIceCandidate(handler: (candidate: RTCIceCandidateInit) => void): Unsubscribe;
  attachSignaling(transport: SignalingTransport): Unsubscribe;
}

export function createPeer(options: CreatePeerOptions): BackyardPeer {
  const role = options.role;
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const maxMessageBytes = options.maxMessageBytes ?? MAX_DATA_MESSAGE_BYTES;
  const enableUnreliable = options.enableUnreliableChannel ?? true;
  const localCompat: CompatInfo = options.compat ?? { protocolVersion: PROTOCOL_VERSION };

  const iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
  const pc = options.peerConnectionFactory
    ? options.peerConnectionFactory({ iceServers })
    : new RTCPeerConnection({ iceServers });

  let state: SessionState = 'idle';
  let localReady = false;
  let remoteReady = false;
  let rttMs: number | null = null;
  let bytesSent = 0;
  let bytesReceived = 0;
  let closed = false;

  let controlChannel: RTCDataChannel | null = null;
  let reliableChannel: RTCDataChannel | null = null;
  let unreliableChannel: RTCDataChannel | null = null;

  const pendingIceCandidates: RTCIceCandidateInit[] = [];
  let remoteDescriptionSet = false;

  const pendingPings = new Map<string, { resolve: (rtt: number) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  const messageHandlers = new Set<(data: unknown, meta: { binary: boolean; reliable: boolean }) => void>();
  const stateHandlers = new Set<(state: SessionState) => void>();
  const readinessHandlers = new Set<(readiness: ReadinessSnapshot) => void>();
  const errorHandlers = new Set<(error: BackyardError) => void>();
  const iceHandlers = new Set<(candidate: RTCIceCandidateInit) => void>();

  function setState(next: SessionState): void {
    if (state === next || (closed && next !== 'closed')) return;
    state = next;
    for (const h of stateHandlers) {
      h(state);
    }
  }

  function emitError(error: BackyardError): void {
    for (const h of errorHandlers) {
      h(error);
    }
  }

  function getReadinessSnapshot(): ReadinessSnapshot {
    return {
      localReady,
      remoteReady,
      bothReady: localReady && remoteReady,
    };
  }

  function emitReadiness(): void {
    const snap = getReadinessSnapshot();
    for (const h of readinessHandlers) {
      h(snap);
    }
    if (snap.bothReady && state === 'connected') {
      setState('ready');
    } else if (!snap.bothReady && state === 'ready') {
      setState('connected');
    }
  }

  function sendControl(frame: ControlFrame): void {
    if (!controlChannel || controlChannel.readyState !== 'open') return;
    controlChannel.send(JSON.stringify(frame));
  }

  function checkCompat(remote: CompatInfo): void {
    if (remote.protocolVersion !== localCompat.protocolVersion) {
      const err = new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Protocol version mismatch: local v${localCompat.protocolVersion} vs remote v${remote.protocolVersion}.`,
        details: { local: localCompat, remote },
      });
      emitError(err);
      void disconnect('version_mismatch');
      return;
    }
    if (localCompat.appId && remote.appId && localCompat.appId !== remote.appId) {
      const err = new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Application mismatch: expected "${localCompat.appId}", got "${remote.appId}".`,
        details: { local: localCompat, remote },
      });
      emitError(err);
      void disconnect('app_mismatch');
      return;
    }
    if (localCompat.appVersion && remote.appVersion && localCompat.appVersion !== remote.appVersion) {
      const err = new BackyardError({
        code: 'VERSION_MISMATCH',
        message: `Application version mismatch: local "${localCompat.appVersion}" vs remote "${remote.appVersion}".`,
        details: { local: localCompat, remote },
      });
      emitError(err);
      void disconnect('version_mismatch');
    }
  }

  function wireControlChannel(ch: RTCDataChannel): void {
    controlChannel = ch;
    ch.onopen = () => {
      sendControl({ kind: 'compat', compat: localCompat });
      if (localReady) {
        sendControl({ kind: 'ready', ready: true });
      }
      maybeMarkConnected();
    };
    ch.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let frame: ControlFrame;
      try {
        frame = JSON.parse(event.data) as ControlFrame;
      } catch {
        return;
      }
      switch (frame.kind) {
        case 'ping':
          sendControl({ kind: 'pong', id: frame.id, sentAt: frame.sentAt });
          break;
        case 'pong': {
          const pending = pendingPings.get(frame.id);
          if (pending) {
            clearTimeout(pending.timer);
            pendingPings.delete(frame.id);
            const rtt = Math.max(0, Date.now() - frame.sentAt);
            rttMs = rtt;
            pending.resolve(rtt);
          }
          break;
        }
        case 'ready':
          remoteReady = Boolean(frame.ready);
          emitReadiness();
          break;
        case 'compat':
          checkCompat(frame.compat);
          break;
        case 'bye':
          void disconnect(frame.reason ?? 'remote_bye');
          break;
      }
    };
  }

  function wireDataChannel(ch: RTCDataChannel, reliable: boolean): void {
    if (reliable) {
      reliableChannel = ch;
    } else {
      unreliableChannel = ch;
    }
    ch.binaryType = 'arraybuffer';
    ch.onopen = () => {
      maybeMarkConnected();
    };
    ch.onmessage = (event) => {
      const raw = event.data;
      if (typeof raw === 'string') {
        bytesReceived += raw.length;
        let parsed: unknown = raw;
        if (raw.startsWith('__BYC_JSON__:')) {
          try {
            parsed = JSON.parse(raw.slice('__BYC_JSON__:'.length));
          } catch {
            parsed = raw;
          }
        }
        for (const h of messageHandlers) {
          h(parsed, { binary: false, reliable });
        }
      } else if (raw instanceof ArrayBuffer) {
        bytesReceived += raw.byteLength;
        for (const h of messageHandlers) {
          h(new Uint8Array(raw), { binary: true, reliable });
        }
      } else if (ArrayBuffer.isView(raw)) {
        bytesReceived += raw.byteLength;
        const copy = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        for (const h of messageHandlers) {
          h(copy, { binary: true, reliable });
        }
      }
    };
    ch.onclose = () => {
      if (!closed && reliable) {
        setState('closed');
      }
    };
  }

  function maybeMarkConnected(): void {
    if (closed) return;
    if (
      controlChannel?.readyState === 'open' &&
      reliableChannel?.readyState === 'open'
    ) {
      if (localReady && remoteReady) {
        setState('ready');
      } else {
        setState('connected');
      }
    }
  }

  if (role === 'host') {
    wireControlChannel(pc.createDataChannel('backyard-control', { ordered: true }));
    wireDataChannel(pc.createDataChannel('backyard-reliable', { ordered: true }), true);
    if (enableUnreliable) {
      wireDataChannel(
        pc.createDataChannel('backyard-unreliable', { ordered: false, maxRetransmits: 0 }),
        false,
      );
    }
  } else {
    pc.ondatachannel = (event) => {
      const ch = event.channel;
      if (ch.label === 'backyard-control') {
        wireControlChannel(ch);
      } else if (ch.label === 'backyard-reliable') {
        wireDataChannel(ch, true);
      } else if (ch.label === 'backyard-unreliable') {
        wireDataChannel(ch, false);
      }
    };
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      const init = event.candidate.toJSON();
      for (const h of iceHandlers) {
        h(init);
      }
    }
  };

  pc.onconnectionstatechange = () => {
    if (closed) return;
    switch (pc.connectionState) {
      case 'connecting':
        if (state !== 'connected' && state !== 'ready') {
          setState('connecting');
        }
        break;
      case 'connected':
        maybeMarkConnected();
        break;
      case 'disconnected':
        setState('reconnecting');
        break;
      case 'failed':
        emitError(
          new BackyardError({
            code: 'TRANSPORT_FAILED',
            message: 'WebRTC peer connection failed. Direct path or TURN relay may be blocked.',
            retryable: true,
          }),
        );
        setState('error');
        break;
      case 'closed':
        setState('closed');
        break;
    }
  };

  async function flushPendingIce(): Promise<void> {
    while (pendingIceCandidates.length > 0) {
      const candidate = pendingIceCandidates.shift()!;
      await pc.addIceCandidate(candidate);
    }
  }

  async function createOffer(): Promise<RTCSessionDescriptionInit> {
    setState('signaling');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    return pc.localDescription ? pc.localDescription.toJSON() : offer;
  }

  async function acceptOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    setState('signaling');
    await pc.setRemoteDescription(offer);
    remoteDescriptionSet = true;
    await flushPendingIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return pc.localDescription ? pc.localDescription.toJSON() : answer;
  }

  async function acceptAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    await pc.setRemoteDescription(answer);
    remoteDescriptionSet = true;
    await flushPendingIce();
  }

  async function addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!remoteDescriptionSet) {
      pendingIceCandidates.push(candidate);
      return;
    }
    await pc.addIceCandidate(candidate);
  }

  function send(data: SessionPayload, sendOptions?: SendOptions): void {
    const reliable = sendOptions?.reliable ?? true;
    const channel = reliable
      ? reliableChannel
      : unreliableChannel ?? reliableChannel;

    if (!channel || channel.readyState !== 'open') {
      throw new BackyardError({
        code: 'TRANSPORT_FAILED',
        message: 'Data channel is not open.',
        retryable: true,
      });
    }

    if (channel.bufferedAmount > maxBufferedBytes) {
      throw new BackyardError({
        code: 'BUFFER_OVERFLOW',
        message: `Send buffer exceeded limit (${maxBufferedBytes} bytes).`,
        retryable: true,
      });
    }

    if (typeof data === 'string') {
      if (data.length > maxMessageBytes) {
        throw new BackyardError({
          code: 'PAYLOAD_TOO_LARGE',
          message: `Payload exceeds maximum size of ${maxMessageBytes} bytes.`,
        });
      }
      channel.send(data);
      bytesSent += data.length;
      return;
    }

    if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
      const byteLength = data.byteLength;
      if (byteLength > maxMessageBytes) {
        throw new BackyardError({
          code: 'PAYLOAD_TOO_LARGE',
          message: `Binary payload exceeds maximum size of ${maxMessageBytes} bytes.`,
        });
      }
      if (data instanceof ArrayBuffer) {
        channel.send(data);
      } else {
        const slice = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        channel.send(slice);
      }
      bytesSent += byteLength;
      return;
    }

    const encoded = `__BYC_JSON__:${JSON.stringify(data)}`;
    if (encoded.length > maxMessageBytes) {
      throw new BackyardError({
        code: 'PAYLOAD_TOO_LARGE',
        message: `JSON payload exceeds maximum size of ${maxMessageBytes} bytes.`,
      });
    }
    channel.send(encoded);
    bytesSent += encoded.length;
  }

  function ping(): Promise<number> {
    if (!controlChannel || controlChannel.readyState !== 'open') {
      return Promise.reject(
        new BackyardError({
          code: 'TRANSPORT_FAILED',
          message: 'Control channel is not open for ping.',
          retryable: true,
        }),
      );
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingPings.delete(id);
        reject(
          new BackyardError({
            code: 'PEER_TIMEOUT',
            message: 'Ping timed out.',
            retryable: true,
          }),
        );
      }, 5000);
      pendingPings.set(id, { resolve, reject, timer });
      sendControl({ kind: 'ping', id, sentAt: Date.now() });
    });
  }

  async function setReady(ready: boolean): Promise<void> {
    localReady = ready;
    sendControl({ kind: 'ready', ready });
    emitReadiness();
  }

  async function disconnect(reason?: string): Promise<void> {
    if (closed) return;
    closed = true;
    sendControl({ kind: 'bye', reason });
    for (const [, pending] of pendingPings) {
      clearTimeout(pending.timer);
      pending.reject(
        new BackyardError({
          code: 'PEER_DISCONNECTED',
          message: 'Session disconnected.',
        }),
      );
    }
    pendingPings.clear();
    try {
      controlChannel?.close();
      reliableChannel?.close();
      unreliableChannel?.close();
      pc.close();
    } catch {
      // Ignore teardown errors on already-closed channels.
    }
    setState('closed');
  }

  function attachSignaling(transport: SignalingTransport): Unsubscribe {
    const unsubIce = onIceCandidate((candidate) => {
      void transport.sendSignal('ice', candidate).catch((err) => {
        emitError(
          new BackyardError({
            code: 'SIGNALING_FAILED',
            message: 'Failed to send ICE candidate.',
            cause: err,
          }),
        );
      });
    });

    const unsubSig = transport.onSignal((sig) => {
      if (sig.from === role) return;
      if (sig.type === 'offer') {
        void (async () => {
          const answer = await acceptOffer(sig.payload as RTCSessionDescriptionInit);
          await transport.sendSignal('answer', answer);
        })().catch((err) => {
          emitError(
            new BackyardError({
              code: 'SIGNALING_FAILED',
              message: 'Failed to handle remote offer.',
              cause: err,
            }),
          );
        });
      } else if (sig.type === 'answer') {
        void acceptAnswer(sig.payload as RTCSessionDescriptionInit).catch((err) => {
          emitError(
            new BackyardError({
              code: 'SIGNALING_FAILED',
              message: 'Failed to handle remote answer.',
              cause: err,
            }),
          );
        });
      } else if (sig.type === 'ice') {
        void addIceCandidate(sig.payload as RTCIceCandidateInit).catch((err) => {
          emitError(
            new BackyardError({
              code: 'SIGNALING_FAILED',
              message: 'Failed to add remote ICE candidate.',
              cause: err,
            }),
          );
        });
      }
    });

    return () => {
      unsubIce();
      unsubSig();
    };
  }

  function onIceCandidate(handler: (candidate: RTCIceCandidateInit) => void): Unsubscribe {
    iceHandlers.add(handler);
    return () => iceHandlers.delete(handler);
  }

  return {
    get role() {
      return role;
    },
    get state() {
      return state;
    },
    get readiness() {
      return getReadinessSnapshot();
    },
    send,
    ping,
    setReady,
    disconnect,
    getStats(): SessionStats {
      return {
        state,
        rttMs,
        bufferedAmount: reliableChannel?.bufferedAmount ?? 0,
        bytesSent,
        bytesReceived,
      };
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onStateChange(handler) {
      stateHandlers.add(handler);
      return () => stateHandlers.delete(handler);
    },
    onReadinessChange(handler) {
      readinessHandlers.add(handler);
      return () => readinessHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    createOffer,
    acceptOffer,
    acceptAnswer,
    addIceCandidate,
    onIceCandidate,
    attachSignaling,
  };
}
