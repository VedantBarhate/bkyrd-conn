import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { BackyardError } from '@backyard-connect/protocol';

export function generateRandomToken(byteLength = 24): string {
  return randomBytes(byteLength).toString('base64url');
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomId(length = 10): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

export function hashPassphrase(passphrase: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(passphrase, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against bufA to keep timing uniform before returning false.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a candidate passphrase against either a `scrypt$salt$hash` verifier
 * or a plaintext environment passphrase using constant-time comparison.
 */
export function verifyPassphrase(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  if (expected.startsWith('scrypt$')) {
    const parts = expected.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex) return false;
    const derived = scryptSync(candidate, salt, 64);
    const expectedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length !== expectedBuf.length) return false;
    return timingSafeEqual(derived, expectedBuf);
  }
  return constantTimeEqualString(candidate, expected);
}

export interface SignedTokenClaims {
  exp: number;
  iat: number;
  [key: string]: unknown;
}

export function signToken<T extends Record<string, unknown>>(
  claims: T,
  secret: string,
  ttlSeconds: number,
): string {
  if (!secret || secret.length < 16) {
    throw new BackyardError({
      code: 'UNAUTHORIZED',
      message: 'Server session secret must be at least 16 characters.',
    });
  }
  const now = Math.floor(Date.now() / 1000);
  const fullClaims: SignedTokenClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(fullClaims), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedToken<T extends Record<string, unknown>>(
  token: string,
  secret: string,
): T & SignedTokenClaims {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) {
    throw new BackyardError({
      code: 'UNAUTHORIZED',
      message: 'Malformed session token.',
    });
  }
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = createHmac('sha256', secret).update(body).digest('base64url');
  if (!constantTimeEqualString(sig, expectedSig)) {
    throw new BackyardError({
      code: 'UNAUTHORIZED',
      message: 'Invalid session token signature.',
    });
  }
  let parsed: T & SignedTokenClaims;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & SignedTokenClaims;
  } catch {
    throw new BackyardError({
      code: 'UNAUTHORIZED',
      message: 'Invalid session token payload.',
    });
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof parsed.exp !== 'number' || parsed.exp < now) {
    throw new BackyardError({
      code: 'UNAUTHORIZED',
      message: 'Session token has expired.',
    });
  }
  return parsed;
}
