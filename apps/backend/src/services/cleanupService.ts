import { prisma } from '../prisma/client';
import { logger } from '../utils/logger';
import { recoverStaleIngestions } from './ingestionService';

/**
 * Safely removes expired OAuth states, already-expired session revocations,
 * expired rate-limit buckets, expired locks, and recovers stalled ingestions.
 * Never deletes active OAuth states or revocations whose tokens have not yet expired.
 */
export async function cleanupExpiredAuthRecords(now = new Date()): Promise<{
  deletedOAuthStates: number;
  deletedRevokedSessions: number;
  deletedRateLimitBuckets: number;
  deletedOperationLocks: number;
  recoveredIngestions: number;
}> {
  const [oauthResult, revokedResult, rateLimitResult, lockResult, recoveredIngestions] = await Promise.all([
    prisma.oAuthState.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    prisma.revokedSession.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    prisma.rateLimitBucket.deleteMany({
      where: { resetAt: { lt: now } },
    }),
    prisma.operationLock.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    recoverStaleIngestions(),
  ]);

  if (
    oauthResult.count > 0 ||
    revokedResult.count > 0 ||
    rateLimitResult.count > 0 ||
    lockResult.count > 0 ||
    recoveredIngestions > 0
  ) {
    logger.info('Cleaned up expired auth and reliability records', {
      deletedOAuthStates: oauthResult.count,
      deletedRevokedSessions: revokedResult.count,
      deletedRateLimitBuckets: rateLimitResult.count,
      deletedOperationLocks: lockResult.count,
      recoveredIngestions,
    });
  }

  return {
    deletedOAuthStates: oauthResult.count,
    deletedRevokedSessions: revokedResult.count,
    deletedRateLimitBuckets: rateLimitResult.count,
    deletedOperationLocks: lockResult.count,
    recoveredIngestions,
  };
}

export function startAuthCleanupScheduler(intervalMs = 60 * 60 * 1000): () => void {
  const timer = setInterval(() => {
    void cleanupExpiredAuthRecords().catch((error: unknown) => {
      logger.warn('Auth cleanup job failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, intervalMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
