import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { config } from '../config';
import { prisma as defaultPrisma } from '../prisma/client';
import { ConflictError } from './errors';

const DEFAULT_LOCK_TTL_MS = 5 * 60 * 1000;

type LockClient = PrismaClient | Prisma.TransactionClient;

export interface DistributedLockResult {
  acquired: boolean;
  ownerToken: string;
  fencingToken: bigint | null;
}

export interface LockHandle {
  key: string;
  ownerToken: string;
  fencingToken: bigint;
  assertStillOwned: (db?: LockClient) => Promise<void>;
  renew: (ttlMs?: number, db?: LockClient) => Promise<boolean>;
}

/**
 * Atomically acquires a shared PostgreSQL lease lock with a monotonically
 * increasing fencingToken. Succeeds if the key does not exist OR its previous
 * lease has already expired.
 */
export async function acquireDistributedLock(
  key: string,
  ttlMs = config.OPERATION_LOCK_TTL_MS ?? DEFAULT_LOCK_TTL_MS,
  db: PrismaClient = defaultPrisma
): Promise<DistributedLockResult> {
  const ownerToken = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  const rows = await db.$queryRaw<Array<{ ownerToken: string; fencingToken: bigint }>>`
    INSERT INTO "operation_locks" ("key", "ownerToken", "fencingToken", "expiresAt", "createdAt")
    VALUES (${key}, ${ownerToken}, 1, ${expiresAt}, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "ownerToken" = ${ownerToken},
      "fencingToken" = "operation_locks"."fencingToken" + 1,
      "expiresAt" = ${expiresAt}
    WHERE "operation_locks"."expiresAt" <= ${now}
    RETURNING "ownerToken", "fencingToken"
  `;

  if (rows.length === 1 && rows[0].ownerToken === ownerToken) {
    return {
      acquired: true,
      ownerToken,
      fencingToken: BigInt(rows[0].fencingToken),
    };
  }

  return {
    acquired: false,
    ownerToken,
    fencingToken: null,
  };
}

/**
 * Checks whether the caller still holds an unexpired lock with matching ownerToken
 * and fencingToken. Throws ConflictError if ownership was lost.
 */
export async function assertLockStillOwned(
  key: string,
  ownerToken: string,
  fencingToken: bigint,
  db: LockClient = defaultPrisma
): Promise<void> {
  const now = new Date();
  const row = await db.operationLock.findFirst({
    where: {
      key,
      ownerToken,
      fencingToken,
      expiresAt: { gt: now },
    },
    select: { key: true },
  });

  if (!row) {
    throw new ConflictError('Operation lease expired or was reclaimed; aborting commit to prevent stale write');
  }
}

/**
 * Extends the lease TTL only if the caller still owns the lock.
 */
export async function renewDistributedLock(
  key: string,
  ownerToken: string,
  fencingToken: bigint,
  ttlMs = config.OPERATION_LOCK_TTL_MS ?? DEFAULT_LOCK_TTL_MS,
  db: LockClient = defaultPrisma
): Promise<boolean> {
  const now = new Date();
  const nextExpiry = new Date(now.getTime() + ttlMs);
  const result = await db.operationLock.updateMany({
    where: {
      key,
      ownerToken,
      fencingToken,
      expiresAt: { gt: now },
    },
    data: {
      expiresAt: nextExpiry,
    },
  });
  return result.count === 1;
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
 * Uses PostgreSQL lease locks with monotonic fencingToken, ownership checks,
 * renewal support, and guaranteed owner-scoped release in finally.
 */
export async function withConcurrencyLock<T>(
  key: string,
  message: string,
  fn: (lock: LockHandle) => Promise<T>,
  ttlMs = config.OPERATION_LOCK_TTL_MS ?? DEFAULT_LOCK_TTL_MS,
  db: PrismaClient = defaultPrisma
): Promise<T> {
  const { acquired, ownerToken, fencingToken } = await acquireDistributedLock(key, ttlMs, db);
  if (!acquired || fencingToken === null) {
    throw new ConflictError(message);
  }

  const handle: LockHandle = {
    key,
    ownerToken,
    fencingToken,
    assertStillOwned: (client = db) => assertLockStillOwned(key, ownerToken, fencingToken, client),
    renew: (nextTtlMs = ttlMs, client = db) => renewDistributedLock(key, ownerToken, fencingToken, nextTtlMs, client),
  };

  try {
    return await fn(handle);
  } finally {
    await releaseDistributedLock(key, ownerToken, db).catch(() => false);
  }
}
