import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { githubServiceMock, prismaMock } = vi.hoisted(() => ({
  githubServiceMock: {
    getGitHubConnection: vi.fn(),
    resolveGitHubToken: vi.fn(),
    fetchUserRepositories: vi.fn(),
    fetchRepository: vi.fn(),
    fetchFileContent: vi.fn(),
  },
  prismaMock: {
    repository: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock('../config', () => ({
  config: { API_PREFIX: '/api/v1', CORS_ORIGIN: 'http://localhost:5173' },
  isProduction: false,
}));
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../services/projectAuthorization', () => ({
  projectAccessWhere: vi.fn(),
  requireProjectAccess: vi.fn(),
}));
vi.mock('../services/githubService', () => ({
  ...githubServiceMock,
  generateOAuthState: vi.fn(),
  buildOAuthUrl: vi.fn(),
  exchangeCodeForToken: vi.fn(),
  fetchGitHubUser: vi.fn(),
  fetchGitHubEmails: vi.fn(),
  upsertGitHubConnection: vi.fn(),
  deleteGitHubConnection: vi.fn(),
  fetchRepositoryTree: vi.fn(),
}));
vi.mock('../services/ingestionService', () => ({
  startRepositoryIngestion: vi.fn(),
  getIngestionStatus: vi.fn(),
  getIngestedFiles: vi.fn(),
}));

import {
  getFileContent,
  getRepository,
  listRepositories,
} from './githubController';

const USER_ID = 'platform-user-42';
const STORED_TOKEN = 'synthetic-stored-token';
const RESOLVED_TOKEN = 'synthetic-controller-test-token';

type ControllerHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => void;

function invoke(
  handler: ControllerHandler,
  params: Record<string, string> = {}
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const response = {
      json: (body: unknown) => {
        resolve(body);
        return response;
      },
      status: () => response,
    } as unknown as Response;
    const request = {
      user: { id: USER_ID },
      params,
      query: {},
      body: {},
      header: () => undefined,
    } as unknown as Request;

    handler(request, response, (error?: unknown) => {
      if (error) reject(error);
    });
  });
}

describe('GitHub token read controllers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubServiceMock.getGitHubConnection.mockResolvedValue({
      id: 'connection-1',
      accessToken: STORED_TOKEN,
    });
    githubServiceMock.resolveGitHubToken.mockReturnValue(RESOLVED_TOKEN);
    githubServiceMock.fetchUserRepositories.mockResolvedValue({
      repositories: [],
      hasNextPage: false,
    });
    githubServiceMock.fetchRepository.mockResolvedValue({
      id: 123,
      name: 'repo',
      full_name: 'owner/repo',
      html_url: 'https://github.com/owner/repo',
      clone_url: 'https://github.com/owner/repo.git',
      default_branch: 'main',
      language: 'TypeScript',
      description: null,
      private: true,
      fork: false,
      size: 10,
      stargazers_count: 0,
      forks_count: 0,
      open_issues_count: 0,
      pushed_at: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    });
    githubServiceMock.fetchFileContent.mockResolvedValue({
      content: Buffer.from('safe file contents').toString('base64'),
      encoding: 'base64',
      size: 18,
      sha: 'file-sha',
    });
    const repoRecord = {
      id: 'repository-1',
      githubId: '123',
      name: 'repo',
      fullName: 'owner/repo',
      url: 'https://github.com/owner/repo',
      cloneUrl: 'https://github.com/owner/repo.git',
      defaultBranch: 'main',
      language: 'TypeScript',
      description: null,
      isPrivate: true,
      isFork: false,
      size: 10,
      stargazersCount: 0,
      forksCount: 0,
      openIssuesCount: 0,
      pushedAt: null,
      githubCreatedAt: new Date('2026-01-01T00:00:00Z'),
      githubUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    prismaMock.repository.findFirst.mockResolvedValue(null);
    prismaMock.repository.create.mockResolvedValue(repoRecord);
    prismaMock.repository.update.mockResolvedValue(repoRecord);
    prismaMock.repository.updateMany.mockResolvedValue({ count: 1 });
  });

  it('resolves repository-listing tokens for the authenticated user without returning them', async () => {
    const response = await invoke(listRepositories);

    expect(githubServiceMock.resolveGitHubToken).toHaveBeenCalledWith(STORED_TOKEN);
    expect(githubServiceMock.fetchUserRepositories).toHaveBeenCalledWith(
      RESOLVED_TOKEN,
      expect.any(Object)
    );
    expect(JSON.stringify(response)).not.toContain(RESOLVED_TOKEN);
    expect(JSON.stringify(response)).not.toContain(STORED_TOKEN);
  });

  it('resolves repository-detail tokens for the authenticated user without returning them', async () => {
    const response = await invoke(getRepository, { owner: 'owner', repo: 'repo' });

    expect(githubServiceMock.resolveGitHubToken).toHaveBeenCalledWith(STORED_TOKEN);
    expect(githubServiceMock.fetchRepository).toHaveBeenCalledWith(
      RESOLVED_TOKEN,
      'owner',
      'repo'
    );
    expect(JSON.stringify(response)).not.toContain(RESOLVED_TOKEN);
    expect(JSON.stringify(response)).not.toContain(STORED_TOKEN);
  });

  it('resolves file-access tokens for the authenticated user without returning them', async () => {
    const response = await invoke(getFileContent, {
      owner: 'owner',
      repo: 'repo',
      path: 'src/index.ts',
    });

    expect(githubServiceMock.resolveGitHubToken).toHaveBeenCalledWith(STORED_TOKEN);
    expect(githubServiceMock.fetchFileContent).toHaveBeenCalledWith(
      RESOLVED_TOKEN,
      'owner',
      'repo',
      'src/index.ts',
      'main'
    );
    expect(JSON.stringify(response)).not.toContain(RESOLVED_TOKEN);
    expect(JSON.stringify(response)).not.toContain(STORED_TOKEN);
  });

  it('does not make GitHub requests when no token can be resolved', async () => {
    githubServiceMock.resolveGitHubToken.mockImplementation(() => {
      throw new Error('No GitHub token available');
    });

    await expect(invoke(getRepository, { owner: 'owner', repo: 'repo' }))
      .rejects.toThrow('No GitHub token available');

    expect(githubServiceMock.fetchRepository).not.toHaveBeenCalled();
  });

  it('creates a connection-scoped repository record on getRepository without touching other users', async () => {
    prismaMock.repository.findFirst.mockResolvedValue(null);

    const response = await invoke(getRepository, { owner: 'owner', repo: 'repo' }) as {
      data: { id: string; githubId: string };
    };

    expect(response.data.githubId).toBe('123');
    expect(prismaMock.repository.findFirst).toHaveBeenCalledWith({
      where: { githubConnectionId: 'connection-1', githubId: '123', projectId: null },
      select: { id: true },
    });
    expect(prismaMock.repository.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        githubId: '123',
        githubConnectionId: 'connection-1',
      }),
    }));
  });

  it('scopes listRepositories lookups strictly to the authenticated user connection', async () => {
    githubServiceMock.fetchUserRepositories.mockResolvedValue({
      repositories: [
        {
          id: 123,
          name: 'repo',
          full_name: 'owner/repo',
          html_url: 'https://github.com/owner/repo',
          clone_url: 'https://github.com/owner/repo.git',
          default_branch: 'main',
          language: 'TypeScript',
          description: null,
          private: false,
          fork: false,
          size: 10,
          stargazers_count: 0,
          forks_count: 0,
          open_issues_count: 0,
          pushed_at: null,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
      hasNextPage: false,
    });
    prismaMock.repository.findFirst.mockResolvedValue({ id: 'own-repo-id' });

    await invoke(listRepositories);

    expect(prismaMock.repository.findFirst).toHaveBeenCalledWith({
      where: { githubConnectionId: 'connection-1', githubId: '123', projectId: null },
      select: { id: true },
    });
    expect(prismaMock.repository.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'own-repo-id', githubConnectionId: 'connection-1' },
    }));
  });
});
