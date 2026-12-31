import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { decryptOAuthToken, encryptOAuthToken, isEncryptedToken } from '../utils/tokenEncryption';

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

  it('allows independent projects to persist and isolate the exact same public GitHub repo', async () => {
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

    await prisma.repositoryFile.create({
      data: { repositoryId: repoA.id, path: 'secret-a.txt', name: 'secret-a.txt', content: 'A-only' },
    });
    await prisma.repositoryFile.create({
      data: { repositoryId: repoB.id, path: 'secret-b.txt', name: 'secret-b.txt', content: 'B-only' },
    });

    const filesA = await prisma.repositoryFile.findMany({ where: { repositoryId: repoA.id } });
    const filesB = await prisma.repositoryFile.findMany({ where: { repositoryId: repoB.id } });
    expect(filesA.map((f) => f.path)).toEqual(['secret-a.txt']);
    expect(filesB.map((f) => f.path)).toEqual(['secret-b.txt']);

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
});
