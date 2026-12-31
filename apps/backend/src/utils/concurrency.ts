import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { config } from '../config';
import { prisma as defaultPrisma } from '../prisma/client';
import { ConflictError } from './errors';

const DEFAULT_LOCK_TTL_MS = 5 * 60 * 1000;

export interface DistributedLockResult {
  acquired: boolean;
  ownerToken: string;
}

/**
 * Atomically acquires a shared PostgreSQL lease lock.
 * Succeeds if the key does not exist OR its previous lease has already expired.
 */
export async function acquireDistributedLock(
  key: string,
  ttlMs = config.OPERATION_LOCK_TTL_MS ?? DEFAULT_LOCK_TTL_MS,
  db: PrismaClient = defaultPrisma
): Promise<DistributedLockResult> {
  const ownerToken = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  const rows = await db.$queryRaw<Array<{ ownerToken: string }>>`
    INSERT INTO "operation_locks" ("key", "ownerToken", "expiresAt", "createdAt")
    VALUES (${key}, ${ownerToken}, ${expiresAt}, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "ownerToken" = ${ownerToken},
      "expiresAt" = ${expiresAt}
    WHERE "operation_locks"."expiresAt" <= ${now}
    RETURNING "ownerToken"
  `;

  return {
    acquired: rows.length === 1 && rows[0].ownerToken === ownerToken,
    ownerToken,
  };
}

/**
 * Releases a distributed lock ONLY if the caller still owns it.
 * Prevents a slow job whose lease expired from deleting another instance's lock.
 */
export async function releaseDistributedLock(
  key: string,
  ownerToken: string,
  db: PrismaClient = defaultPrisma
): Promise<boolean> {
  const result = await db.operationLock.deleteMany({
    where: { key, ownerToken },
  });
  return result.count === 1;
}

/**
 * Prevents duplicate concurrent expensive operations across all backend instances.
 * Uses PostgreSQL lease locks with ownership-based release in finally.
 */
export async function withConcurrencyLock<T>(
  key: string,
  message: string,
  fn: () => Promise<T>,
  ttlMs = config.OPERATION_LOCK_TTL_MS ?? DEFAULT_LOCK_TTL_MS,
  db: PrismaClient = defaultPrisma
): Promise<T> {
  const { acquired, ownerToken } = await acquireDistributedLock(key, ttlMs, db);
  if (!acquired) {
    throw new ConflictError(message);
  }

  try {
    return await fn();
  } finally {
    await releaseDistributedLock(key, ownerToken, db).catch(() => false);
  }
}
