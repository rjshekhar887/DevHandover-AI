import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const { authzMock, prismaMock, loggerMock } = vi.hoisted(() => ({
  authzMock: {
    requireProjectAccess: vi.fn(),
  },
  prismaMock: {
    gitHubConnection: {
      findUnique: vi.fn(),
    },
    repository: {
      upsert: vi.fn(),
    },
    repositoryFile: {
      upsert: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  loggerMock: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../config', () => ({
  config: {
    LLM_MODEL: 'gpt-4o',
    LLM_API_KEY: undefined,
  },
}));
vi.mock('../../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../projectAuthorization', () => authzMock);
vi.mock('../../utils/logger', () => ({ logger: loggerMock }));

import { getDemoContext, ingestGitHubContext } from './ingestion.service';
import { ConflictError } from '../../utils/errors';

const mockPublicGitHubFetch = () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        id: 777,
        name: 'public-repo',
        full_name: 'acme/public-repo',
        html_url: 'https://github.com/acme/public-repo',
        clone_url: 'https://github.com/acme/public-repo.git',
        default_branch: 'main',
        language: 'TypeScript',
        description: 'Public repository',
        private: false,
        fork: false,
        size: 100,
        stargazers_count: 1,
        forks_count: 0,
        open_issues_count: 0,
        pushed_at: '2026-01-01T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        sha: 'abc',
        truncated: false,
        tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: '1', url: '' }],
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        content: Buffer.from('# Public Repo').toString('base64'),
        encoding: 'base64',
        size: 13,
        sha: '1',
      }),
    });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('AI ingestion security and tenant-scoped persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authzMock.requireProjectAccess.mockResolvedValue({
      id: 'project-b',
      ownerId: 'user-b',
      workspaceId: null,
      role: 'OWNER',
    });
    prismaMock.gitHubConnection.findUnique.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof prismaMock) => Promise<unknown>) => callback(prismaMock)
    );
    prismaMock.repository.upsert.mockResolvedValue({ id: 'repo-project-b' });
    prismaMock.repositoryFile.upsert.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches public repos unauthenticated when user has no GitHub connection', async () => {
    const fetchMock = mockPublicGitHubFetch();

    const context = await ingestGitHubContext({
      projectId: 'project-b',
      userId: 'user-b',
      owner: 'acme',
      repo: 'public-repo',
      persist: false,
    });

    expect(context.source).toBe('GITHUB_PUBLIC');
    for (const call of fetchMock.mock.calls) {
      const headers = call[1]?.headers as Record<string, string> | undefined;
      expect(headers?.Authorization).toBeUndefined();
    }
  });

  it('uses only the authenticated user stored OAuth token when connected', async () => {
    prismaMock.gitHubConnection.findUnique.mockResolvedValue({
      id: 'conn-b',
      accessToken: 'user-b-oauth-token',
    });
    const fetchMock = mockPublicGitHubFetch();

    const context = await ingestGitHubContext({
      projectId: 'project-b',
      userId: 'user-b',
      owner: 'acme',
      repo: 'public-repo',
      persist: false,
    });

    expect(context.source).toBe('GITHUB_OAUTH');
    const firstHeaders = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(firstHeaders.Authorization).toBe('Bearer user-b-oauth-token');
  });

  it('upserts repositories strictly by (projectId, githubId) for independent tenant persistence', async () => {
    mockPublicGitHubFetch();

    await ingestGitHubContext({
      projectId: 'project-b',
      userId: 'user-b',
      owner: 'acme',
      repo: 'public-repo',
      persist: true,
    });

    expect(prismaMock.repository.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        projectId_githubId: {
          projectId: 'project-b',
          githubId: '777',
        },
      },
      create: expect.objectContaining({
        projectId: 'project-b',
        githubId: '777',
      }),
    }));
  });

  it('converts concurrent P2002 upsert races into ConflictError instead of falling back to mock', async () => {
    mockPublicGitHubFetch();
    prismaMock.repository.upsert.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.22.0',
      })
    );

    await expect(
      getDemoContext({
        projectId: 'project-b',
        userId: 'user-b',
        owner: 'acme',
        repo: 'public-repo',
        persist: true,
      })
    ).rejects.toThrow(ConflictError);
  });
});
