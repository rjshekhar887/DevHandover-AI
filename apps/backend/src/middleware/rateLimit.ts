import { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { prisma } from '../prisma/client';
import { TooManyRequestsError } from '../utils/errors';

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  consume(key: string, windowMs: number, max: number): Promise<RateLimitDecision> | RateLimitDecision;
  clear?(): void;
}

/**
 * In-memory fixed-window store (useful for isolated unit tests / explicit memory mode).
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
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

  consume(key: string, windowMs: number, max: number): RateLimitDecision {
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

/**
 * Shared PostgreSQL fixed-window rate-limit store (multi-instance atomic).
 * Uses a single INSERT ... ON CONFLICT DO UPDATE ... RETURNING statement so
 * concurrent instances cannot race on the same bucket.
 */
export class PostgresRateLimitStore implements RateLimitStore {
  async consume(key: string, windowMs: number, max: number): Promise<RateLimitDecision> {
    const now = new Date();
    const nextResetAt = new Date(now.getTime() + windowMs);

    const rows = await prisma.$queryRaw<Array<{ count: number; resetAt: Date }>>`
      INSERT INTO "rate_limit_buckets" ("key", "count", "resetAt")
      VALUES (${key}, 1, ${nextResetAt})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "rate_limit_buckets"."resetAt" <= ${now} THEN 1
          ELSE "rate_limit_buckets"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "rate_limit_buckets"."resetAt" <= ${now} THEN ${nextResetAt}
          ELSE "rate_limit_buckets"."resetAt"
        END
      RETURNING "count", "resetAt"
    `;

    const row = rows[0];
    const resetAtMs = new Date(row.resetAt).getTime();
    const count = Number(row.count);
    const allowed = count <= max;
    const remaining = Math.max(0, max - count);
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now.getTime()) / 1000));

    return { allowed, remaining, resetAt: resetAtMs, retryAfterSeconds };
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

const memoryStore = new InMemoryRateLimitStore();
const postgresStore = new PostgresRateLimitStore();

function getDefaultStore(): RateLimitStore {
  return config.RATE_LIMIT_STORE === 'memory' ? memoryStore : postgresStore;
}

export function createRateLimiter(options: CreateRateLimiterOptions) {
  const keyGenerator =
    options.keyGenerator ??
    ((req: Request) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || 'unknown'}`));

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (config.RATE_LIMIT_ENABLED === false) {
      next();
      return;
    }

    try {
      const store = options.store ?? getDefaultStore();
      const key = `${options.name}:${keyGenerator(req)}`;
      const result = await store.consume(key, options.windowMs, options.max);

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
    } catch (error) {
      next(error);
    }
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
