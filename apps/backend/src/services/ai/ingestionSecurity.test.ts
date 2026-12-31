import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authzMock, prismaMock, loggerMock } = vi.hoisted(() => ({
  authzMock: {
    requireProjectAccess: vi.fn(),
  },
  prismaMock: {
    gitHubConnection: {
      findUnique: vi.fn(),
    },
    repository: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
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
    GITHUB_PAT: 'should-never-be-used-shared-pat',
  },
}));
vi.mock('../../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../projectAuthorization', () => authzMock);
vi.mock('../../utils/logger', () => ({ logger: loggerMock }));

import { Prisma } from '@prisma/client';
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

describe('AI ingestion security and ownership isolation', () => {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never falls back to shared GITHUB_PAT when user has no GitHub connection', async () => {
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
    expect(firstHeaders.Authorization).not.toContain('should-never-be-used-shared-pat');
  });

  it('refuses to reassign a repository already linked to another project', async () => {
    mockPublicGitHubFetch();
    prismaMock.repository.findUnique.mockResolvedValue({
      id: 'repo-existing',
      projectId: 'project-a',
      githubConnectionId: null,
    });

    await expect(
      ingestGitHubContext({
        projectId: 'project-b',
        userId: 'user-b',
        owner: 'acme',
        repo: 'public-repo',
        persist: true,
      })
    ).rejects.toThrow(ConflictError);

    expect(prismaMock.repository.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.repository.create).not.toHaveBeenCalled();
    expect(prismaMock.repositoryFile.upsert).not.toHaveBeenCalled();
  });

  it('refuses to reassign a repository already linked to another GitHub connection', async () => {
    prismaMock.gitHubConnection.findUnique.mockResolvedValue({
      id: 'conn-b',
      accessToken: 'user-b-oauth-token',
    });
    mockPublicGitHubFetch();
    prismaMock.repository.findUnique.mockResolvedValue({
      id: 'repo-existing',
      projectId: null,
      githubConnectionId: 'conn-a',
    });

    await expect(
      getDemoContext({
        projectId: 'project-b',
        userId: 'user-b',
        owner: 'acme',
        repo: 'public-repo',
        persist: true,
      })
    ).rejects.toThrow(ConflictError);

    expect(prismaMock.repository.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.repositoryFile.upsert).not.toHaveBeenCalled();
  });

  it('converts concurrent P2002 repository creation races into ConflictError instead of falling back to mock', async () => {
    mockPublicGitHubFetch();
    prismaMock.repository.findUnique.mockResolvedValue(null);
    prismaMock.repository.create.mockRejectedValue(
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
