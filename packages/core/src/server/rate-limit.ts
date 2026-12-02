import { BackyardError } from '@backyard-connect/protocol';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(options: RateLimitOptions) {
    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
  }

  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetMs: number } {
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      return {
        allowed: false,
        remaining: 0,
        resetMs: Math.max(0, oldest + this.windowMs - now),
      };
    }

    active.push(now);
    this.buckets.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetMs: this.windowMs,
    };
  }

  assertAllowed(key: string, now = Date.now()): void {
    const result = this.check(key, now);
    if (!result.allowed) {
      throw new BackyardError({
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down and try again.',
        retryable: true,
        details: { resetMs: result.resetMs },
      });
    }
  }
}
