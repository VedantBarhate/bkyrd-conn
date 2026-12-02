import { describe, expect, it } from 'vitest';
import {
  BackyardError,
  PROTOCOL_VERSION,
  decodeSmartRoomCode,
  encodeSmartRoomCode,
  normalizeAndValidateOrigin,
} from '../packages/protocol/src/index.js';

describe('Smart Room Code & Origin Validation', () => {
  it('encodes and decodes a valid BYC1 Smart Room Code', () => {
    const code = encodeSmartRoomCode({
      v: PROTOCOL_VERSION,
      origin: 'https://alice-game.vercel.app',
      roomId: 'ROOM123456',
      invite: 'secret-invite-token-123456',
      appId: 'backyard-football',
      appVersion: '1.0.0',
    });

    expect(code.startsWith('BYC1.')).toBe(true);
    const decoded = decodeSmartRoomCode(code);
    expect(decoded).toEqual({
      v: 1,
      origin: 'https://alice-game.vercel.app',
      roomId: 'ROOM123456',
      invite: 'secret-invite-token-123456',
      appId: 'backyard-football',
      appVersion: '1.0.0',
    });
  });

  it('rejects malformed codes and non-HTTP(S) origins', () => {
    expect(() => decodeSmartRoomCode('INVALID.abc')).toThrowError(BackyardError);
    expect(() => decodeSmartRoomCode('BYC1.!!!not-base64!!!')).toThrowError(BackyardError);
    expect(() => normalizeAndValidateOrigin('javascript:alert(1)')).toThrowError(BackyardError);
    expect(() => normalizeAndValidateOrigin('http://example.com', { allowHttpLocalhost: true })).toThrowError(
      BackyardError,
    );
    expect(() => normalizeAndValidateOrigin('https://user:pass@example.com')).toThrowError(BackyardError);
    expect(() => normalizeAndValidateOrigin('https://example.com/some/path')).toThrowError(BackyardError);
    expect(normalizeAndValidateOrigin('http://localhost:4201', { allowHttpLocalhost: true })).toBe(
      'http://localhost:4201',
    );
  });
});
