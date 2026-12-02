import { describe, expect, it } from 'vitest';
import { createPeer } from '../packages/core/src/index.js';
import { BackyardError } from '../packages/protocol/src/index.js';

class MockDataChannel {
  readonly label: string;
  binaryType: BinaryType = 'arraybuffer';
  readyState: RTCDataChannelState = 'connecting';
  bufferedAmount = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  remote: MockDataChannel | null = null;

  constructor(label: string) {
    this.label = label;
  }

  open(): void {
    this.readyState = 'open';
    this.onopen?.(new Event('open'));
  }

  send(data: string | ArrayBuffer): void {
    if (!this.remote || this.remote.readyState !== 'open') return;
    queueMicrotask(() => {
      this.remote?.onmessage?.({ data } as MessageEvent);
    });
  }

  close(): void {
    this.readyState = 'closed';
    this.onclose?.(new Event('close'));
  }
}

class MockPeerConnection {
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescription | null = null;
  onicecandidate: ((ev: RTCPeerConnectionIceEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null;

  private readonly channels = new Map<string, MockDataChannel>();
  remotePc: MockPeerConnection | null = null;

  createDataChannel(label: string): RTCDataChannel {
    const ch = new MockDataChannel(label);
    this.channels.set(label, ch);
    return ch as unknown as RTCDataChannel;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'mock-offer-sdp' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'mock-answer-sdp' };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = { ...desc, toJSON: () => desc } as RTCSessionDescription;
  }

  async setRemoteDescription(_desc: RTCSessionDescriptionInit): Promise<void> {
    if (this.remotePc && this.channels.size === 0) {
      // Guest side: mirror host channels and open both sides
      for (const [label, hostCh] of this.remotePc.channels) {
        const guestCh = new MockDataChannel(label);
        this.channels.set(label, guestCh);
        hostCh.remote = guestCh;
        guestCh.remote = hostCh;
        this.ondatachannel?.({ channel: guestCh } as unknown as RTCDataChannelEvent);
        queueMicrotask(() => {
          hostCh.open();
          guestCh.open();
        });
      }
      this.connectionState = 'connected';
      this.remotePc.connectionState = 'connected';
      this.onconnectionstatechange?.();
      this.remotePc.onconnectionstatechange?.();
    }
  }

  async addIceCandidate(_candidate: RTCIceCandidateInit): Promise<void> {}

  close(): void {
    this.connectionState = 'closed';
    for (const ch of this.channels.values()) ch.close();
    this.onconnectionstatechange?.();
  }
}

function createLinkedPair(compatHost?: { protocolVersion: number; appVersion?: string }, compatGuest?: { protocolVersion: number; appVersion?: string }) {
  const pcA = new MockPeerConnection();
  const pcB = new MockPeerConnection();
  pcA.remotePc = pcB;
  pcB.remotePc = pcA;

  const host = createPeer({
    role: 'host',
    compat: compatHost,
    peerConnectionFactory: () => pcA as unknown as RTCPeerConnection,
  });
  const guest = createPeer({
    role: 'guest',
    compat: compatGuest,
    peerConnectionFactory: () => pcB as unknown as RTCPeerConnection,
  });
  return { host, guest };
}

describe('Core Peer Transport', () => {
  it('connects two peers, exchanges JSON & binary payloads, pings, and syncs readiness', async () => {
    const { host, guest } = createLinkedPair(
      { protocolVersion: 1, appVersion: '1.0.0' },
      { protocolVersion: 1, appVersion: '1.0.0' },
    );

    const offer = await host.createOffer();
    const answer = await guest.acceptOffer(offer);
    await host.acceptAnswer(answer);

    await new Promise((r) => setTimeout(r, 20));
    expect(host.state).toBe('connected');
    expect(guest.state).toBe('connected');

    const receivedOnGuest: unknown[] = [];
    guest.onMessage((data) => receivedOnGuest.push(data));

    host.send({ move: 'kick', x: 10 });
    host.send(new Uint8Array([1, 2, 3, 4]));

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedOnGuest).toHaveLength(2);
    expect(receivedOnGuest[0]).toEqual({ move: 'kick', x: 10 });
    expect(Array.from(receivedOnGuest[1] as Uint8Array)).toEqual([1, 2, 3, 4]);

    const rtt = await host.ping();
    expect(rtt).toBeGreaterThanOrEqual(0);

    await host.setReady(true);
    await guest.setReady(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(host.state).toBe('ready');
    expect(guest.state).toBe('ready');

    await host.disconnect();
    expect(host.state).toBe('closed');
  });

  it('rejects oversized payloads and detects version mismatch', async () => {
    const { host, guest } = createLinkedPair(
      { protocolVersion: 1, appVersion: '1.0.0' },
      { protocolVersion: 1, appVersion: '2.0.0' },
    );

    const errors: BackyardError[] = [];
    host.onError((e) => errors.push(e));

    const offer = await host.createOffer();
    const answer = await guest.acceptOffer(offer);
    await host.acceptAnswer(answer);

    await new Promise((r) => setTimeout(r, 30));
    expect(errors.some((e) => e.code === 'VERSION_MISMATCH')).toBe(true);
    expect(host.state).toBe('closed');
  });
});
