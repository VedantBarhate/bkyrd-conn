export type BackyardErrorCode =
  | 'INVALID_CODE'
  | 'INVALID_INPUT'
  | 'INVALID_ORIGIN'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'ROOM_EXPIRED'
  | 'INVITE_REUSED'
  | 'VERSION_MISMATCH'
  | 'RATE_LIMITED'
  | 'SIGNALING_FAILED'
  | 'PEER_DISCONNECTED'
  | 'PEER_TIMEOUT'
  | 'TRANSPORT_FAILED'
  | 'BUFFER_OVERFLOW'
  | 'PAYLOAD_TOO_LARGE';

export interface BackyardErrorOptions {
  code: BackyardErrorCode;
  message: string;
  details?: Record<string, unknown> | undefined;
  retryable?: boolean | undefined;
  cause?: unknown;
}

export class BackyardError extends Error {
  readonly code: BackyardErrorCode;
  readonly details: Record<string, unknown> | undefined;
  readonly retryable: boolean;

  constructor(options: BackyardErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'BackyardError';
    this.code = options.code;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function isBackyardError(value: unknown): value is BackyardError {
  return value instanceof BackyardError;
}
