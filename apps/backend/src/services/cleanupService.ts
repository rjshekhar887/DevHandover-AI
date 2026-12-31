import { prisma } from '../prisma/client';
import { logger } from '../utils/logger';

/**
 * Safely removes expired OAuth states and already-expired session revocations.
 * Never deletes active OAuth states or revocations whose tokens have not yet expired.
 */
export async function cleanupExpiredAuthRecords(now = new Date()): Promise<{
  deletedOAuthStates: number;
  deletedRevokedSessions: number;
  deletedRateLimitBuckets: number;
  deletedOperationLocks: number;
}> {
  const [oauthResult, revokedResult, rateLimitResult, lockResult] = await Promise.all([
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
  ]);

  if (oauthResult.count > 0 || revokedResult.count > 0 || rateLimitResult.count > 0 || lockResult.count > 0) {
    logger.info('Cleaned up expired auth and reliability records', {
      deletedOAuthStates: oauthResult.count,
      deletedRevokedSessions: revokedResult.count,
      deletedRateLimitBuckets: rateLimitResult.count,
      deletedOperationLocks: lockResult.count,
    });
  }

  return {
    deletedOAuthStates: oauthResult.count,
    deletedRevokedSessions: revokedResult.count,
    deletedRateLimitBuckets: rateLimitResult.count,
    deletedOperationLocks: lockResult.count,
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
