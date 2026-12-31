import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { decryptOAuthToken, encryptOAuthToken, isEncryptedToken } from '../utils/tokenEncryption';
import {
  acquireDistributedLock,
  assertLockStillOwned,
  releaseDistributedLock,
  renewDistributedLock,
} from '../utils/concurrency';
import { recoverStaleIngestions } from '../services/ingestionService';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const describePg = TEST_DB_URL ? describe : describe.skip;

describePg('PostgreSQL integration: tenant isolation, constraints, OAuth state & encryption', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    prisma = new PrismaClient({
      datasources: { db: { url: TEST_DB_URL } },
    });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('allows the same user and GitHub connection to persist the same repo in two different projects', { timeout: 15_000 }, async () => {
    const suffix = randomUUID().slice(0, 8);
    const sharedGithubId = `same-user-${suffix}`;
    const sharedFullName = `acme/shared-${suffix}`;
    const now = new Date();

    const user = await prisma.user.create({
      data: { email: `pg-same-${suffix}@example.test`, name: 'Same User' },
    });
    const conn = await prisma.gitHubConnection.create({
      data: {
        userId: user.id,
        githubId: `conn-${suffix}`,
        login: `same-${suffix}`,
        accessToken: encryptOAuthToken(`gho_same_${suffix}`),
      },
    });
    const project1 = await prisma.project.create({
      data: { name: `Project 1 ${suffix}`, ownerId: user.id },
    });
    const project2 = await prisma.project.create({
      data: { name: `Project 2 ${suffix}`, ownerId: user.id },
    });

    const [repo1, repo2] = await Promise.all([
      prisma.repository.create({
        data: {
          githubId: sharedGithubId,
          name: `shared-${suffix}`,
          fullName: sharedFullName,
          url: `https://github.com/${sharedFullName}`,
          cloneUrl: `https://github.com/${sharedFullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: project1.id,
          githubConnectionId: conn.id,
        },
      }),
      prisma.repository.create({
        data: {
          githubId: sharedGithubId,
          name: `shared-${suffix}`,
          fullName: sharedFullName,
          url: `https://github.com/${sharedFullName}`,
          cloneUrl: `https://github.com/${sharedFullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: project2.id,
          githubConnectionId: conn.id,
        },
      }),
    ]);

    expect(repo1.id).not.toBe(repo2.id);
    expect(repo1.githubConnectionId).toBe(conn.id);
    expect(repo2.githubConnectionId).toBe(conn.id);

    await prisma.repositoryFile.create({
      data: { repositoryId: repo1.id, path: 'p1.txt', name: 'p1.txt', content: 'project 1' },
    });
    await prisma.repositoryFile.create({
      data: { repositoryId: repo2.id, path: 'p2.txt', name: 'p2.txt', content: 'project 2' },
    });

    expect((await prisma.repositoryFile.findMany({ where: { repositoryId: repo1.id } })).map((f) => f.path)).toEqual(['p1.txt']);
    expect((await prisma.repositoryFile.findMany({ where: { repositoryId: repo2.id } })).map((f) => f.path)).toEqual(['p2.txt']);
  });

  it('allows independent users/projects to persist and isolate the exact same public GitHub repo', async () => {
    const suffix = randomUUID().slice(0, 8);
    const sharedGithubId = `pub-${suffix}`;
    const sharedFullName = `open-org/shared-${suffix}`;
    const now = new Date();

    const userA = await prisma.user.create({
      data: { email: `pg-a-${suffix}@example.test`, name: 'User A' },
    });
    const userB = await prisma.user.create({
      data: { email: `pg-b-${suffix}@example.test`, name: 'User B' },
    });
    const projectA = await prisma.project.create({
      data: { name: `Project A ${suffix}`, ownerId: userA.id },
    });
    const projectB = await prisma.project.create({
      data: { name: `Project B ${suffix}`, ownerId: userB.id },
    });

    const [repoA, repoB] = await Promise.all([
      prisma.repository.create({
        data: {
          githubId: sharedGithubId,
          name: `shared-${suffix}`,
          fullName: sharedFullName,
          url: `https://github.com/${sharedFullName}`,
          cloneUrl: `https://github.com/${sharedFullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: projectA.id,
        },
      }),
      prisma.repository.create({
        data: {
          githubId: sharedGithubId,
          name: `shared-${suffix}`,
          fullName: sharedFullName,
          url: `https://github.com/${sharedFullName}`,
          cloneUrl: `https://github.com/${sharedFullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: projectB.id,
        },
      }),
    ]);

    expect(repoA.id).not.toBe(repoB.id);

    // Same (projectId, githubId) must still be rejected by PostgreSQL UNIQUE constraint.
    await expect(
      prisma.repository.create({
        data: {
          githubId: sharedGithubId,
          name: `shared-${suffix}`,
          fullName: `${sharedFullName}-dup`,
          url: `https://github.com/${sharedFullName}`,
          cloneUrl: `https://github.com/${sharedFullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: projectA.id,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('enforces partial unique index for unlinked connection repos and rejects ownerless rows via CHECK', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const user = await prisma.user.create({
      data: { email: `pg-chk-${suffix}@example.test`, name: 'Check User' },
    });
    const conn = await prisma.gitHubConnection.create({
      data: {
        userId: user.id,
        githubId: `chk-conn-${suffix}`,
        login: `chk-${suffix}`,
        accessToken: encryptOAuthToken(`gho_chk_${suffix}`),
      },
    });

    // First unlinked row succeeds.
    await prisma.repository.create({
      data: {
        githubId: `unlinked-${suffix}`,
        name: `unlinked-${suffix}`,
        fullName: `acme/unlinked-${suffix}`,
        url: `https://github.com/acme/unlinked-${suffix}`,
        cloneUrl: `https://github.com/acme/unlinked-${suffix}.git`,
        githubCreatedAt: now,
        githubUpdatedAt: now,
        projectId: null,
        githubConnectionId: conn.id,
      },
    });

    // Duplicate unlinked row on the same connection is rejected by partial unique index.
    await expect(
      prisma.repository.create({
        data: {
          githubId: `unlinked-${suffix}`,
          name: `unlinked-${suffix}`,
          fullName: `acme/unlinked-other-${suffix}`,
          url: `https://github.com/acme/unlinked-${suffix}`,
          cloneUrl: `https://github.com/acme/unlinked-${suffix}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: null,
          githubConnectionId: conn.id,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    // Ownerless row (both projectId and githubConnectionId NULL) is rejected by CHECK constraint.
    await expect(
      prisma.repository.create({
        data: {
          githubId: `orphan-${suffix}`,
          name: `orphan-${suffix}`,
          fullName: `acme/orphan-${suffix}`,
          url: `https://github.com/acme/orphan-${suffix}`,
          cloneUrl: `https://github.com/acme/orphan-${suffix}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: null,
          githubConnectionId: null,
        },
      })
    ).rejects.toThrow(/repositories_owner_required_check|check constraint/i);
  });

  it('handles concurrent repository upserts atomically within the same project', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const user = await prisma.user.create({
      data: { email: `pg-race-${suffix}@example.test`, name: 'Race User' },
    });
    const project = await prisma.project.create({
      data: { name: `Race Project ${suffix}`, ownerId: user.id },
    });

    const githubId = `race-${suffix}`;
    const fullName = `acme/race-${suffix}`;
    const results = await Promise.allSettled([
      prisma.repository.upsert({
        where: { projectId_githubId: { projectId: project.id, githubId } },
        update: { githubUpdatedAt: now },
        create: {
          githubId,
          name: `race-${suffix}`,
          fullName,
          url: `https://github.com/${fullName}`,
          cloneUrl: `https://github.com/${fullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: project.id,
        },
      }),
      prisma.repository.upsert({
        where: { projectId_githubId: { projectId: project.id, githubId } },
        update: { githubUpdatedAt: now },
        create: {
          githubId,
          name: `race-${suffix}`,
          fullName,
          url: `https://github.com/${fullName}`,
          cloneUrl: `https://github.com/${fullName}.git`,
          githubCreatedAt: now,
          githubUpdatedAt: now,
          projectId: project.id,
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    const rows = await prisma.repository.findMany({
      where: { projectId: project.id, githubId },
    });
    expect(rows).toHaveLength(1);
  });

  it('enforces single-use atomic consumption and expiry for persisted OAuth states', async () => {
    const suffix = randomUUID().slice(0, 8);
    const user = await prisma.user.create({
      data: { email: `pg-oauth-${suffix}@example.test`, name: 'OAuth User' },
    });

    const stateHash = createHash('sha256').update(`state-${suffix}`).digest('hex');
    const created = await prisma.oAuthState.create({
      data: {
        stateHash,
        userId: user.id,
        browserBinding: 'binding-value-123456789012345678901234567890',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    // Two concurrent consumers race; exactly one must succeed.
    const now = new Date();
    const [claim1, claim2] = await Promise.all([
      prisma.oAuthState.updateMany({
        where: { id: created.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      }),
      prisma.oAuthState.updateMany({
        where: { id: created.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      }),
    ]);

    expect(claim1.count + claim2.count).toBe(1);

    // Expired state cannot be claimed.
    const expiredHash = createHash('sha256').update(`expired-${suffix}`).digest('hex');
    const expired = await prisma.oAuthState.create({
      data: {
        stateHash: expiredHash,
        userId: user.id,
        browserBinding: 'binding-value-123456789012345678901234567890',
        expiresAt: new Date(Date.now() - 10_000),
      },
    });
    const expiredClaim = await prisma.oAuthState.updateMany({
      where: { id: expired.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    expect(expiredClaim.count).toBe(0);
  });

  it('stores encrypted GitHub OAuth tokens in PostgreSQL and round-trips plaintext', async () => {
    const suffix = randomUUID().slice(0, 8);
    const rawToken = `gho_pg_test_${suffix}`;
    const user = await prisma.user.create({
      data: { email: `pg-tok-${suffix}@example.test`, name: 'Token User' },
    });
    const encrypted = encryptOAuthToken(rawToken);

    const saved = await prisma.gitHubConnection.create({
      data: {
        userId: user.id,
        githubId: `gh-${suffix}`,
        login: `login-${suffix}`,
        accessToken: encrypted,
      },
    });

    expect(isEncryptedToken(saved.accessToken)).toBe(true);
    expect(saved.accessToken).not.toContain(rawToken);
    expect(decryptOAuthToken(saved.accessToken)).toBe(rawToken);
  });

  it('persists revoked session token hashes and enforces uniqueness in PostgreSQL', async () => {
    const suffix = randomUUID().slice(0, 8);
    const tokenHash = createHash('sha256').update(`logout-token-${suffix}`).digest('hex');
    const user = await prisma.user.create({
      data: { email: `pg-rev-${suffix}@example.test`, name: 'Revoke User' },
    });

    const created = await prisma.revokedSession.create({
      data: {
        tokenHash,
        userId: user.id,
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    expect(created.tokenHash).toBe(tokenHash);

    const found = await prisma.revokedSession.findUnique({ where: { tokenHash } });
    expect(found?.id).toBe(created.id);

    await expect(
      prisma.revokedSession.create({
        data: {
          tokenHash,
          userId: user.id,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('safely cleans up expired OAuth states and expired revocations while retaining active ones', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const user = await prisma.user.create({
      data: { email: `pg-clean-${suffix}@example.test`, name: 'Cleanup User' },
    });

    const expiredOAuth = await prisma.oAuthState.create({
      data: {
        stateHash: createHash('sha256').update(`exp-oauth-${suffix}`).digest('hex'),
        intent: 'LOGIN',
        browserBinding: 'b'.repeat(43),
        expiresAt: new Date(now.getTime() - 60_000),
      },
    });
    const activeOAuth = await prisma.oAuthState.create({
      data: {
        stateHash: createHash('sha256').update(`act-oauth-${suffix}`).digest('hex'),
        intent: 'LOGIN',
        browserBinding: 'b'.repeat(43),
        expiresAt: new Date(now.getTime() + 600_000),
      },
    });
    const expiredRev = await prisma.revokedSession.create({
      data: {
        tokenHash: createHash('sha256').update(`exp-rev-${suffix}`).digest('hex'),
        userId: user.id,
        expiresAt: new Date(now.getTime() - 60_000),
      },
    });
    const activeRev = await prisma.revokedSession.create({
      data: {
        tokenHash: createHash('sha256').update(`act-rev-${suffix}`).digest('hex'),
        userId: user.id,
        expiresAt: new Date(now.getTime() + 600_000),
      },
    });

    await Promise.all([
      prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.revokedSession.deleteMany({ where: { expiresAt: { lt: now } } }),
    ]);

    expect(await prisma.oAuthState.findUnique({ where: { id: expiredOAuth.id } })).toBeNull();
    expect(await prisma.oAuthState.findUnique({ where: { id: activeOAuth.id } })).not.toBeNull();
    expect(await prisma.revokedSession.findUnique({ where: { id: expiredRev.id } })).toBeNull();
    expect(await prisma.revokedSession.findUnique({ where: { id: activeRev.id } })).not.toBeNull();
  });

  it('enforces shared rate-limit buckets atomically across separate PrismaClient instances', async () => {
    const suffix = randomUUID().slice(0, 8);
    const key = `api:user:shared-${suffix}`;
    const nextResetAt = new Date(Date.now() + 60_000);
    const clientA = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    const clientB = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });

    try {
      const hit = async (client: PrismaClient) => {
        const now = new Date();
        const rows = await client.$queryRaw<Array<{ count: number; resetAt: Date }>>`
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
        return Number(rows[0].count);
      };

      const counts = (await Promise.all([hit(clientA), hit(clientB), hit(clientA)])).sort((a, b) => a - b);
      expect(counts).toEqual([1, 2, 3]);
    } finally {
      await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
    }
  });

  it('enforces cross-instance distributed locks with safe owner release and expired lease recovery', async () => {
    const suffix = randomUUID().slice(0, 8);
    const key = `analyze:proj-${suffix}`;
    const clientA = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    const clientB = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });

    try {
      const [lockA, lockB] = await Promise.all([
        acquireDistributedLock(key, 60_000, clientA),
        acquireDistributedLock(key, 60_000, clientB),
      ]);
      expect(Number(lockA.acquired) + Number(lockB.acquired)).toBe(1);

      const winner = lockA.acquired ? { client: clientA, token: lockA.ownerToken } : { client: clientB, token: lockB.ownerToken };
      const loser = lockA.acquired ? { client: clientB, token: lockB.ownerToken } : { client: clientA, token: lockA.ownerToken };

      // Wrong owner token cannot release winner's active lock.
      expect(await releaseDistributedLock(key, loser.token, loser.client)).toBe(false);
      expect((await acquireDistributedLock(key, 60_000, loser.client)).acquired).toBe(false);

      // Winner releases safely.
      expect(await releaseDistributedLock(key, winner.token, winner.client)).toBe(true);

      // Simulate crashed instance leaving an expired lease -> recovery succeeds.
      await clientA.operationLock.create({
        data: {
          key: `${key}-stale`,
          ownerToken: 'crashed-owner',
          expiresAt: new Date(Date.now() - 10_000),
        },
      });
      const recovered = await acquireDistributedLock(`${key}-stale`, 60_000, clientB);
      expect(recovered.acquired).toBe(true);
      await releaseDistributedLock(`${key}-stale`, recovered.ownerToken, clientB);
    } finally {
      await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
    }
  });

  it('prevents duplicate concurrent active ingestions across separate instances via partial unique index', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const user = await prisma.user.create({
      data: { email: `pg-ing-${suffix}@example.test`, name: 'Ingestion User' },
    });
    const project = await prisma.project.create({
      data: { name: `Ing Project ${suffix}`, ownerId: user.id },
    });
    const repo = await prisma.repository.create({
      data: {
        githubId: `ing-${suffix}`,
        name: `ing-${suffix}`,
        fullName: `acme/ing-${suffix}`,
        url: `https://github.com/acme/ing-${suffix}`,
        cloneUrl: `https://github.com/acme/ing-${suffix}.git`,
        githubCreatedAt: now,
        githubUpdatedAt: now,
        projectId: project.id,
      },
    });

    const clientA = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    const clientB = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    try {
      const results = await Promise.allSettled([
        clientA.repositoryIngestion.create({ data: { repositoryId: repo.id, status: 'PROCESSING', startedAt: now } }),
        clientB.repositoryIngestion.create({ data: { repositoryId: repo.id, status: 'PROCESSING', startedAt: now } }),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      // Once marked FAILED/COMPLETED, a subsequent ingestion is allowed.
      const winnerId = (fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id;
      await clientA.repositoryIngestion.update({
        where: { id: winnerId },
        data: { status: 'FAILED', error: 'timeout', completedAt: new Date() },
      });
      const retry = await clientB.repositoryIngestion.create({
        data: { repositoryId: repo.id, status: 'PROCESSING', startedAt: new Date() },
      });
      expect(retry.status).toBe('PROCESSING');
    } finally {
      await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
    }
  });

  it('prevents a stalled worker A from committing or releasing after worker B reclaims an expired lease', async () => {
    const suffix = randomUUID().slice(0, 8);
    const key = `fence:proj-${suffix}`;
    const clientA = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    const clientB = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });

    try {
      // Worker A acquires with a very short lease (150ms).
      const lockA = await acquireDistributedLock(key, 150, clientA);
      expect(lockA.acquired).toBe(true);
      expect(lockA.fencingToken).toBe(1n);

      // Worker A stalls until lease expires.
      await new Promise((resolve) => setTimeout(resolve, 250));

      // Worker B reclaims the expired lease and receives a strictly higher fencingToken.
      const lockB = await acquireDistributedLock(key, 60_000, clientB);
      expect(lockB.acquired).toBe(true);
      expect(lockB.fencingToken).toBe(2n);
      expect(lockB.ownerToken).not.toBe(lockA.ownerToken);

      // Worker A resumes: cannot assert ownership, cannot renew, and cannot release B's lock.
      await expect(
        assertLockStillOwned(key, lockA.ownerToken, lockA.fencingToken!, clientA)
      ).rejects.toThrow(/lease expired|reclaimed/i);
      expect(await renewDistributedLock(key, lockA.ownerToken, lockA.fencingToken!, 60_000, clientA)).toBe(false);
      expect(await releaseDistributedLock(key, lockA.ownerToken, clientA)).toBe(false);

      // Worker B still owns the lock and releases it cleanly.
      await assertLockStillOwned(key, lockB.ownerToken, lockB.fencingToken!, clientB);
      expect(await releaseDistributedLock(key, lockB.ownerToken, clientB)).toBe(true);
    } finally {
      await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
    }
  });

  it('recovers stale crashed ingestions without interrupting live workers', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const staleTime = new Date(now.getTime() - 20 * 60 * 1000);
    const user = await prisma.user.create({
      data: { email: `pg-rec-${suffix}@example.test`, name: 'Recovery User' },
    });
    const project = await prisma.project.create({
      data: { name: `Rec Project ${suffix}`, ownerId: user.id },
    });
    const staleRepo = await prisma.repository.create({
      data: {
        githubId: `stale-${suffix}`,
        name: `stale-${suffix}`,
        fullName: `acme/stale-${suffix}`,
        url: `https://github.com/acme/stale-${suffix}`,
        cloneUrl: `https://github.com/acme/stale-${suffix}.git`,
        githubCreatedAt: now,
        githubUpdatedAt: now,
        projectId: project.id,
      },
    });
    const liveRepo = await prisma.repository.create({
      data: {
        githubId: `live-${suffix}`,
        name: `live-${suffix}`,
        fullName: `acme/live-${suffix}`,
        url: `https://github.com/acme/live-${suffix}`,
        cloneUrl: `https://github.com/acme/live-${suffix}.git`,
        githubCreatedAt: now,
        githubUpdatedAt: now,
        projectId: project.id,
      },
    });

    const staleJob = await prisma.repositoryIngestion.create({
      data: {
        repositoryId: staleRepo.id,
        status: 'PROCESSING',
        startedAt: staleTime,
        lastHeartbeatAt: staleTime,
      },
    });
    const liveJob = await prisma.repositoryIngestion.create({
      data: {
        repositoryId: liveRepo.id,
        status: 'PROCESSING',
        startedAt: staleTime,
        lastHeartbeatAt: now, // Live worker recently heartbeated!
      },
    });

    const recoveredCount = await recoverStaleIngestions(15 * 60 * 1000, undefined, prisma);
    expect(recoveredCount).toBeGreaterThanOrEqual(1);

    const afterStale = await prisma.repositoryIngestion.findUniqueOrThrow({ where: { id: staleJob.id } });
    const afterLive = await prisma.repositoryIngestion.findUniqueOrThrow({ where: { id: liveJob.id } });
    expect(afterStale.status).toBe('FAILED');
    expect(afterLive.status).toBe('PROCESSING');

    // Stale repo is unblocked for retry; live repo remains protected by partial unique index.
    const retryStale = await prisma.repositoryIngestion.create({
      data: { repositoryId: staleRepo.id, status: 'PROCESSING', startedAt: now, lastHeartbeatAt: now },
    });
    expect(retryStale.status).toBe('PROCESSING');
    await expect(
      prisma.repositoryIngestion.create({
        data: { repositoryId: liveRepo.id, status: 'PROCESSING', startedAt: now, lastHeartbeatAt: now },
      })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('blocks a resumed stale ingestion worker from overwriting FAILED back to COMPLETED at the DB write boundary', async () => {
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const staleTime = new Date(now.getTime() - 20 * 60 * 1000);
    const user = await prisma.user.create({
      data: { email: `pg-stale-wb-${suffix}@example.test`, name: 'Stale WB User' },
    });
    const project = await prisma.project.create({
      data: { name: `Stale WB Project ${suffix}`, ownerId: user.id },
    });
    const repo = await prisma.repository.create({
      data: {
        githubId: `stale-wb-${suffix}`,
        name: `stale-wb-${suffix}`,
        fullName: `acme/stale-wb-${suffix}`,
        url: `https://github.com/acme/stale-wb-${suffix}`,
        cloneUrl: `https://github.com/acme/stale-wb-${suffix}.git`,
        githubCreatedAt: now,
        githubUpdatedAt: now,
        projectId: project.id,
      },
    });

    const stalledJob = await prisma.repositoryIngestion.create({
      data: {
        repositoryId: repo.id,
        status: 'PROCESSING',
        startedAt: staleTime,
        lastHeartbeatAt: staleTime,
      },
    });

    // Recovery transitions the stalled job to FAILED.
    const recovered = await recoverStaleIngestions(15 * 60 * 1000, repo.id, prisma);
    expect(recovered).toBe(1);

    // Worker B starts a fresh PROCESSING ingestion for the same repo.
    const replacementJob = await prisma.repositoryIngestion.create({
      data: { repositoryId: repo.id, status: 'PROCESSING', startedAt: now, lastHeartbeatAt: now },
    });

    // Resumed stalled Worker A attempts the guarded write-boundary heartbeat and completion update.
    const staleHeartbeat = await prisma.repositoryIngestion.updateMany({
      where: { id: stalledJob.id, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { processedFiles: 99, lastHeartbeatAt: new Date() },
    });
    const staleComplete = await prisma.repositoryIngestion.updateMany({
      where: { id: stalledJob.id, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { status: 'COMPLETED', completedAt: new Date(), processedFiles: 99 },
    });

    expect(staleHeartbeat.count).toBe(0);
    expect(staleComplete.count).toBe(0);

    // Database confirms stalled job remains FAILED and replacement job remains PROCESSING.
    expect((await prisma.repositoryIngestion.findUniqueOrThrow({ where: { id: stalledJob.id } })).status).toBe('FAILED');
    expect((await prisma.repositoryIngestion.findUniqueOrThrow({ where: { id: replacementJob.id } })).status).toBe('PROCESSING');
  });
});
