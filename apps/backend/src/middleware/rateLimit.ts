import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { TooManyRequestsError } from '../utils/errors';

export interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  consume(key: string, windowMs: number, max: number): {
    allowed: boolean;
    remaining: number;
    resetAt: number;
    retryAfterSeconds: number;
  };
  clear?(): void;
}

/**
 * Default in-memory fixed-window rate-limit store.
 * For multi-instance production deployments, replace with a shared Redis store
 * implementing RateLimitStore.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, RateLimitEntry>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor(cleanupIntervalMs = 5 * 60 * 1000) {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.buckets.entries()) {
        if (entry.resetAt <= now) {
          this.buckets.delete(key);
        }
      }
    }, cleanupIntervalMs);
    this.cleanupTimer.unref?.();
  }

  consume(key: string, windowMs: number, max: number) {
    const now = Date.now();
    let entry = this.buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, entry);
    }

    entry.count += 1;
    const allowed = entry.count <= max;
    const remaining = Math.max(0, max - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    return { allowed, remaining, resetAt: entry.resetAt, retryAfterSeconds };
  }

  clear(): void {
    this.buckets.clear();
  }
}

export interface CreateRateLimiterOptions {
  name: string;
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  store?: RateLimitStore;
  message?: string;
}

const defaultStore = new InMemoryRateLimitStore();

export function createRateLimiter(options: CreateRateLimiterOptions) {
  const store = options.store ?? defaultStore;
  const keyGenerator =
    options.keyGenerator ??
    ((req: Request) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || 'unknown'}`));

  return (req: Request, res: Response, next: NextFunction): void => {
    if (config.RATE_LIMIT_ENABLED === false) {
      next();
      return;
    }

    const key = `${options.name}:${keyGenerator(req)}`;
    const result = store.consume(key, options.windowMs, options.max);

    res.setHeader('X-RateLimit-Limit', String(options.max));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      next(
        new TooManyRequestsError(
          options.message || 'Too many requests. Please try again later.',
          result.retryAfterSeconds
        )
      );
      return;
    }

    next();
  };
}

export const authRateLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 15 * 60 * 1000,
  max: config.AUTH_RATE_LIMIT_MAX ?? 20,
  keyGenerator: (req) => `ip:${req.ip || 'unknown'}`,
  message: 'Too many authentication attempts. Please try again later.',
});

export const apiRateLimiter = createRateLimiter({
  name: 'api',
  windowMs: 60 * 1000,
  max: config.API_RATE_LIMIT_MAX ?? 200,
  message: 'Too many API requests. Please slow down.',
});

export const expensiveRateLimiter = createRateLimiter({
  name: 'expensive',
  windowMs: 15 * 60 * 1000,
  max: config.EXPENSIVE_RATE_LIMIT_MAX ?? 15,
  message: 'Too many ingestion or AI analysis requests. Please wait before retrying.',
});
