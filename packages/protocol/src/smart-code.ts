import { z } from 'zod';
import { BackyardError } from './errors.js';

export const PROTOCOL_VERSION = 1 as const;
export const SMART_CODE_PREFIX = 'BYC1.' as const;
export const MAX_SMART_CODE_LENGTH = 2048;

export const SmartRoomCodePayloadSchema = z.object({
  v: z.literal(PROTOCOL_VERSION),
  origin: z.string().url(),
  roomId: z.string().min(4).max(128),
  invite: z.string().min(16).max(256),
  appId: z.string().min(1).max(128).optional(),
  appVersion: z.string().min(1).max(64).optional(),
});

export type SmartRoomCodePayload = z.infer<typeof SmartRoomCodePayloadSchema>;

export interface ValidateOriginOptions {
  allowHttpLocalhost?: boolean | undefined;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Validates that an origin string is an HTTP(S) origin without credentials,
 * path, query, or fragment. Rejects non-HTTPS origins unless localhost is allowed.
 */
export function normalizeAndValidateOrigin(
  rawOrigin: string,
  options: ValidateOriginOptions = {},
): string {
  const allowLocalhost = options.allowHttpLocalhost ?? true;
  let parsed: URL;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Origin is not a valid URL.',
    });
  }

  if (parsed.username || parsed.password) {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Origin must not contain credentials.',
    });
  }

  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    allowLocalhost &&
    parsed.protocol === 'http:' &&
    LOCALHOST_HOSTNAMES.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isLocalHttp) {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Origin must use HTTPS (or HTTP localhost for local development).',
    });
  }

  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Origin must not include a path.',
    });
  }

  if (parsed.search || parsed.hash) {
    throw new BackyardError({
      code: 'INVALID_ORIGIN',
      message: 'Origin must not include query parameters or hash fragments.',
    });
  }

  return parsed.origin;
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): string {
  if (!/^[A-Za-z0-9\-_]+$/.test(encoded)) {
    throw new Error('Invalid base64url characters');
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') +
    '==='.slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeSmartRoomCode(
  payload: SmartRoomCodePayload,
  options: ValidateOriginOptions = {},
): string {
  const normalizedOrigin = normalizeAndValidateOrigin(payload.origin, options);
  const validated = SmartRoomCodePayloadSchema.parse({
    ...payload,
    origin: normalizedOrigin,
  });
  const json = JSON.stringify(validated);
  const code = `${SMART_CODE_PREFIX}${toBase64Url(json)}`;
  if (code.length > MAX_SMART_CODE_LENGTH) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Encoded Smart Room Code exceeds maximum length.',
    });
  }
  return code;
}

export function decodeSmartRoomCode(
  rawCode: string,
  options: ValidateOriginOptions = {},
): SmartRoomCodePayload {
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(SMART_CODE_PREFIX) || trimmed.length > MAX_SMART_CODE_LENGTH) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Smart Room Code must start with "BYC1." and be within size limits.',
    });
  }

  const encoded = trimmed.slice(SMART_CODE_PREFIX.length);
  let parsedJson: unknown;
  try {
    const json = fromBase64Url(encoded);
    parsedJson = JSON.parse(json);
  } catch (cause) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Smart Room Code could not be decoded.',
      cause,
    });
  }

  const result = SmartRoomCodePayloadSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new BackyardError({
      code: 'INVALID_CODE',
      message: 'Smart Room Code payload failed validation.',
      details: { issues: result.error.issues },
    });
  }

  const normalizedOrigin = normalizeAndValidateOrigin(result.data.origin, options);
  return {
    ...result.data,
    origin: normalizedOrigin,
  };
}
