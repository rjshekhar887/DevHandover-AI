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
});
