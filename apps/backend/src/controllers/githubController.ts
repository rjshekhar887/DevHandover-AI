/**
 * GitHub Controller
 * Handles GitHub OAuth authentication and repository operations
 */

import { Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { config, isProduction } from '../config';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma/client';
import { logger } from '../utils/logger';
import { asyncHandler } from '../middleware/errorHandler';
import { UnauthorizedError, BadRequestError, ConflictError, InternalServerError, NotFoundError } from '../utils/errors';
import {
  appendQueryParams,
  resolveSafeRedirectUri,
  setSessionCookie,
} from '../utils/cookies';
import { signSessionToken } from './authController';
import { projectAccessWhere, requireProjectAccess } from '../services/projectAuthorization';
import { oauthCallbackSchema } from '../validators/githubValidator';
import {
  generateOAuthState,
  buildOAuthUrl,
  exchangeCodeForToken,
  fetchGitHubUser,
  fetchGitHubEmails,
  findOrCreateUserByGitHubIdentity,
  upsertGitHubConnection,
  getGitHubConnection,
  deleteGitHubConnection,
  resolveGitHubToken,
  fetchUserRepositories,
  fetchRepository,
  fetchRepositoryTree,
  fetchFileContent,
} from '../services/githubService';
import { startRepositoryIngestion, getIngestionStatus as getIngestionStatusService, getIngestedFiles } from '../services/ingestionService';

// Persistent, single-use OAuth state (compatible with multi-instance deployments)
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_BINDING_COOKIE = 'github_oauth_binding';
const OAUTH_CALLBACK_PATH = `${config.API_PREFIX}/github/callback`;

function hashOAuthState(state: string): string {
  return createHash('sha256').update(state, 'utf8').digest('hex');
}

const oauthBindingCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
  path: OAUTH_CALLBACK_PATH,
};

function clearOAuthBindingCookie(res: Response): void {
  res.clearCookie(OAUTH_BINDING_COOKIE, oauthBindingCookieOptions);
}

function readOAuthBindingCookie(req: Request): string | undefined {
  const cookieHeader = req.header('cookie');
  if (!cookieHeader) return undefined;

  const matchingCookies = cookieHeader
    .split(';')
    .map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`));

  if (matchingCookies.length !== 1) return undefined;

  const value = matchingCookies[0].slice(OAUTH_BINDING_COOKIE.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}

function matchesOAuthBinding(expected: string, actual: string | undefined): boolean {
  if (!actual) return false;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const actualBytes = Buffer.from(actual, 'utf8');
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

/**
 * GET /api/v1/github/auth
 * Initiate GitHub OAuth flow
 */
export const initiateOAuth = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  if (!config.GITHUB_CLIENT_ID || !config.GITHUB_CLIENT_SECRET) {
    throw new InternalServerError('GitHub OAuth is not configured. Please set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.');
  }

  const { redirectUri } = req.query as { redirectUri?: string };
  const safeRedirectUri = resolveSafeRedirectUri(redirectUri, '/github/callback');
  const state = generateOAuthState();
  const browserBinding = generateOAuthState();

  // Bind the one-time LINK state to this authenticated user and browser in PostgreSQL.
  const userId = req.user!.id;
  const now = new Date(Date.now());
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_MS);

  await prisma.oAuthState.create({
    data: {
      stateHash: hashOAuthState(state),
      intent: 'LINK',
      userId,
      browserBinding,
      redirectUri: safeRedirectUri,
      expiresAt,
    },
  });

  // Best-effort cleanup of expired OAuth states.
  void prisma.oAuthState.deleteMany({
    where: { expiresAt: { lt: now } },
  }).catch(() => undefined);

  const authUrl = buildOAuthUrl(state);

  res.cookie(OAUTH_BINDING_COOKIE, browserBinding, {
    ...oauthBindingCookieOptions,
    maxAge: OAUTH_STATE_TTL_MS,
  });
  res.json({
    success: true,
    data: {
      authUrl,
      state,
    },
  });
});

/**
 * GET /api/v1/github/callback
 * Handle GitHub OAuth callback
 */
export const handleOAuthCallback = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const browserBinding = readOAuthBindingCookie(req);
  clearOAuthBindingCookie(res);

  if (!state) {
    throw new BadRequestError('Invalid or expired OAuth state or browser binding');
  }

  const now = new Date(Date.now());
  const stateHash = hashOAuthState(state);

  const stateData = await prisma.$transaction(async (tx) => {
    const record = await tx.oAuthState.findUnique({
      where: { stateHash },
    });
    if (!record || record.consumedAt || record.expiresAt <= now) {
      return null;
    }

    // Atomically mark state consumed so concurrent replays cannot succeed.
    const claimed = await tx.oAuthState.updateMany({
      where: {
        id: record.id,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: { consumedAt: now },
    });
    if (claimed.count !== 1) {
      return null;
    }

    return record;
  });

  if (
    !stateData ||
    !matchesOAuthBinding(stateData.browserBinding, browserBinding)
  ) {
    throw new BadRequestError('Invalid or expired OAuth state or browser binding');
  }

  const parsedCallback = oauthCallbackSchema.safeParse({ query: req.query });
  if (!parsedCallback.success) {
    throw new BadRequestError('Invalid OAuth callback parameters', parsedCallback.error.issues);
  }

  const { code, error, error_description } = parsedCallback.data.query;
  if (stateData.intent !== 'LOGIN' && stateData.intent !== 'LINK') {
    throw new BadRequestError('Invalid OAuth state intent');
  }
  const isLoginIntent = stateData.intent === 'LOGIN';
  if (!isLoginIntent && !stateData.userId) {
    throw new BadRequestError('Invalid OAuth linking state');
  }
  const fallbackTarget = resolveSafeRedirectUri(
    stateData.redirectUri ?? undefined,
    isLoginIntent ? '/' : '/github/callback'
  );

  if (error) {
    logger.warn('GitHub OAuth error', { intent: stateData.intent });
    const errorUrl = appendQueryParams(fallbackTarget, {
      error,
      ...(error_description ? { error_description } : {}),
    });
    res.redirect(errorUrl);
    return;
  }

  if (!code) {
    throw new BadRequestError('Missing authorization code');
  }

  try {
    // Exchange code for access token
    const tokenResponse = await exchangeCodeForToken(code);

    // Fetch GitHub user profile
    const githubUser = await fetchGitHubUser(tokenResponse.access_token);

    // Fetch primary verified email
    const emails = await fetchGitHubEmails(tokenResponse.access_token);
    const primaryEmail = emails.find(e => e.primary && e.verified)?.email || githubUser.email;

    if (isLoginIntent) {
      // Unauthenticated sign-in: identify/create strictly by stable githubId; never auto-merge by email.
      const user = await findOrCreateUserByGitHubIdentity(
        githubUser,
        primaryEmail,
        tokenResponse.access_token,
        tokenResponse.scope
      );

      // Issue HttpOnly session cookie — NEVER pass JWT or GitHub token in redirect URL!
      const sessionToken = signSessionToken(user);
      setSessionCookie(res, sessionToken);
      res.redirect(fallbackTarget);
      return;
    }

    // Authenticated linking flow: require bound userId and reject cross-user GitHub ID conflicts.
    if (!stateData.userId) {
      throw new BadRequestError('Invalid OAuth linking state');
    }

    await upsertGitHubConnection(
      stateData.userId,
      githubUser,
      tokenResponse.access_token,
      tokenResponse.scope
    );

    res.redirect(fallbackTarget);
  } catch (error) {
    const errorCode = error instanceof ConflictError
      ? (isLoginIntent ? 'email_in_use' : 'github_already_linked')
      : 'callback_failed';
    logger.error('OAuth callback failed', {
      intent: stateData.intent,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });

    res.redirect(appendQueryParams(fallbackTarget, { error: errorCode }));
  }
});

/**
 * GET /api/v1/github/connection
 * Get current GitHub connection status
 */
export const getConnectionStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);

  if (!connection) {
    res.json({
      success: true,
      data: {
        connected: false,
      },
    });
    return;
  }

  res.json({
    success: true,
    data: {
      connected: true,
      githubId: connection.githubId,
      login: connection.login,
      name: connection.name,
      email: connection.email,
      avatarUrl: connection.avatarUrl,
      scope: connection.scope,
      connectedAt: connection.connectedAt,
    },
  });
});

/**
 * DELETE /api/v1/github/connection
 * Disconnect GitHub account
 */
export const disconnectGitHub = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);
  if (!connection) {
    throw new NotFoundError('GitHub connection');
  }

  await deleteGitHubConnection(userId);

  res.json({
    success: true,
    message: 'GitHub account disconnected successfully',
  });
});

/**
 * GET /api/v1/github/repositories
 * List repositories accessible to the authenticated user
 */
export const listRepositories = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);
  if (!connection) {
    throw new UnauthorizedError('GitHub account not connected');
  }

  const accessToken = resolveGitHubToken(connection.accessToken);
  const { page, perPage, sort, direction, type } = req.query as {
    page?: string;
    perPage?: string;
    sort?: string;
    direction?: string;
    type?: string;
  };

  const result = await fetchUserRepositories(accessToken, {
    page: parseInt(page || '1', 10),
    perPage: parseInt(perPage || '30', 10),
    sort: (sort as any) || 'updated',
    direction: (direction as any) || 'desc',
    type: (type as any) || 'owner',
  });

  // Store/update repositories scoped strictly to this user's GitHub connection.
  for (const repo of result.repositories) {
    const githubId = repo.id.toString();
    const existing = await prisma.repository.findFirst({
      where: { githubConnectionId: connection.id, githubId, projectId: null },
      select: { id: true },
    });

    const repoData = {
      name: repo.name,
      fullName: repo.full_name,
      url: repo.html_url,
      cloneUrl: repo.clone_url,
      defaultBranch: repo.default_branch,
      language: repo.language,
      description: repo.description,
      isPrivate: repo.private,
      isFork: repo.fork,
      size: repo.size,
      stargazersCount: repo.stargazers_count,
      forksCount: repo.forks_count,
      openIssuesCount: repo.open_issues_count,
      pushedAt: repo.pushed_at ? new Date(repo.pushed_at) : null,
      githubCreatedAt: new Date(repo.created_at),
      githubUpdatedAt: new Date(repo.updated_at),
    };

    if (existing) {
      await prisma.repository.updateMany({
        where: { id: existing.id, githubConnectionId: connection.id },
        data: repoData,
      });
      continue;
    }

    try {
      await prisma.repository.create({
        data: {
          githubId,
          ...repoData,
          githubConnectionId: connection.id,
        },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
        throw error;
      }
    }
  }

  res.json({
    success: true,
    data: result.repositories.map(repo => ({
      id: repo.id.toString(),
      name: repo.name,
      fullName: repo.full_name,
      url: repo.html_url,
      cloneUrl: repo.clone_url,
      defaultBranch: repo.default_branch,
      language: repo.language,
      description: repo.description,
      isPrivate: repo.private,
      isFork: repo.fork,
      size: repo.size,
      stargazersCount: repo.stargazers_count,
      forksCount: repo.forks_count,
      openIssuesCount: repo.open_issues_count,
      pushedAt: repo.pushed_at,
      createdAt: repo.created_at,
      updatedAt: repo.updated_at,
    })),
    pagination: {
      page: parseInt(page || '1', 10),
      perPage: parseInt(perPage || '30', 10),
      hasNextPage: result.hasNextPage,
    },
  });
});

/**
 * GET /api/v1/github/repositories/:owner/:repo
 * Get repository details
 */
export const getRepository = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);
  if (!connection) {
    throw new UnauthorizedError('GitHub account not connected');
  }

  const { owner, repo } = req.params;
  const accessToken = resolveGitHubToken(connection.accessToken);

  const githubRepo = await fetchRepository(accessToken, owner, repo);

  // Store/update strictly within this user's GitHub connection scope.
  const githubId = githubRepo.id.toString();
  const repoData = {
    name: githubRepo.name,
    fullName: githubRepo.full_name,
    url: githubRepo.html_url,
    cloneUrl: githubRepo.clone_url,
    defaultBranch: githubRepo.default_branch,
    language: githubRepo.language,
    description: githubRepo.description,
    isPrivate: githubRepo.private,
    isFork: githubRepo.fork,
    size: githubRepo.size,
    stargazersCount: githubRepo.stargazers_count,
    forksCount: githubRepo.forks_count,
    openIssuesCount: githubRepo.open_issues_count,
    pushedAt: githubRepo.pushed_at ? new Date(githubRepo.pushed_at) : null,
    githubCreatedAt: new Date(githubRepo.created_at),
    githubUpdatedAt: new Date(githubRepo.updated_at),
  };

  const existing = await prisma.repository.findFirst({
    where: { githubConnectionId: connection.id, githubId, projectId: null },
    select: { id: true },
  });

  const repository = existing
    ? await prisma.repository.update({
        where: { id: existing.id },
        data: repoData,
      })
    : await prisma.repository.create({
        data: {
          githubId,
          ...repoData,
          githubConnectionId: connection.id,
        },
      });

  res.json({
    success: true,
    data: {
      id: repository.id,
      githubId: repository.githubId,
      name: repository.name,
      fullName: repository.fullName,
      url: repository.url,
      cloneUrl: repository.cloneUrl,
      defaultBranch: repository.defaultBranch,
      language: repository.language,
      description: repository.description,
      isPrivate: repository.isPrivate,
      isFork: repository.isFork,
      size: repository.size,
      stargazersCount: repository.stargazersCount,
      forksCount: repository.forksCount,
      openIssuesCount: repository.openIssuesCount,
      pushedAt: repository.pushedAt,
      githubCreatedAt: repository.githubCreatedAt,
      githubUpdatedAt: repository.githubUpdatedAt,
      createdAt: repository.createdAt,
      updatedAt: repository.updatedAt,
    },
  });
});

/**
 * GET /api/v1/github/repositories/:owner/:repo/contents/*
 * Get file content from repository
 */
export const getFileContent = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);
  if (!connection) {
    throw new UnauthorizedError('GitHub account not connected');
  }

  const { owner, repo, path } = req.params;
  const { branch = 'main' } = req.query as { branch?: string };
  const accessToken = resolveGitHubToken(connection.accessToken);

  const fileContent = await fetchFileContent(accessToken, owner, repo, path, branch);

  // Decode base64 content
  let content: string;
  if (fileContent.encoding === 'base64') {
    content = Buffer.from(fileContent.content, 'base64').toString('utf-8');
  } else {
    content = fileContent.content;
  }

  res.json({
    success: true,
    data: {
      path,
      name: path.split('/').pop() || path,
      size: fileContent.size,
      sha: fileContent.sha,
      content,
      encoding: fileContent.encoding,
    },
  });
});

/**
 * POST /api/v1/github/repositories/:owner/:repo/ingest
 * Start repository ingestion
 */
export const startIngestion = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;

  const connection = await getGitHubConnection(userId);
  if (!connection) {
    throw new UnauthorizedError('GitHub account not connected');
  }

  const { owner, repo } = req.params;
  const { branch, projectId } = req.body;
  const accessToken = resolveGitHubToken(connection.accessToken);

  if (projectId) {
    await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER']);
  }

  // Find repository scoped to the target project (when given) or the caller's unlinked connection.
  // This lets the same user/connection ingest the same GitHub repository into multiple projects
  // without reassigning or overwriting another project's record.
  let repository = projectId
    ? await prisma.repository.findFirst({
        where: { fullName: `${owner}/${repo}`, projectId },
      })
    : await prisma.repository.findFirst({
        where: { fullName: `${owner}/${repo}`, githubConnectionId: connection.id, projectId: null },
      });

  if (!repository && projectId) {
    repository = await prisma.repository.findFirst({
      where: { fullName: `${owner}/${repo}`, githubConnectionId: connection.id, projectId: null },
    });
  }

  if (!repository) {
    // Fetch from GitHub and create scoped to this user's connection (and target project if given).
    const githubRepo = await fetchRepository(accessToken, owner, repo);
    try {
      repository = await prisma.repository.create({
        data: {
          githubId: githubRepo.id.toString(),
          name: githubRepo.name,
          fullName: githubRepo.full_name,
          url: githubRepo.html_url,
          cloneUrl: githubRepo.clone_url,
          defaultBranch: githubRepo.default_branch,
          language: githubRepo.language,
          description: githubRepo.description,
          isPrivate: githubRepo.private,
          isFork: githubRepo.fork,
          size: githubRepo.size,
          stargazersCount: githubRepo.stargazers_count,
          forksCount: githubRepo.forks_count,
          openIssuesCount: githubRepo.open_issues_count,
          pushedAt: githubRepo.pushed_at ? new Date(githubRepo.pushed_at) : null,
          githubCreatedAt: new Date(githubRepo.created_at),
          githubUpdatedAt: new Date(githubRepo.updated_at),
          projectId: projectId ?? null,
          githubConnectionId: connection.id,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError('Repository is already registered in this connection or project');
      }
      throw error;
    }
  }

  const repositoryRecord = repository;
  const linkedProjectId = await prisma.$transaction(async (tx) => {
    const currentRepository = await tx.repository.findFirst({
      where: { id: repositoryRecord.id, githubConnectionId: connection.id },
      select: { projectId: true },
    });

    if (!currentRepository) {
      throw new NotFoundError('Repository', repositoryRecord.id);
    }

    const nextProjectId = projectId || currentRepository.projectId;
    if (currentRepository.projectId && currentRepository.projectId !== nextProjectId) {
      await requireProjectAccess(currentRepository.projectId, userId, ['OWNER'], tx);
    }
    if (nextProjectId) {
      await requireProjectAccess(nextProjectId, userId, ['OWNER', 'MEMBER'], tx);
    }

    if (projectId && currentRepository.projectId !== projectId) {
      const accessConditions = [];
      if (currentRepository.projectId) {
        accessConditions.push({
          project: { is: projectAccessWhere(userId, ['OWNER'], currentRepository.projectId) },
        });
      }
      if (projectId) {
        accessConditions.push({
          project: { is: projectAccessWhere(userId, ['OWNER', 'MEMBER'], projectId) },
        });
      }

      const update = await tx.repository.updateMany({
        where: {
          id: repositoryRecord.id,
          githubConnectionId: connection.id,
          projectId: currentRepository.projectId,
          AND: accessConditions,
        },
        data: { projectId },
      });

      if (update.count === 0) {
        throw new BadRequestError('Repository project association changed; retry the request');
      }
    }

    return nextProjectId;
  });
  repository = { ...repositoryRecord, projectId: linkedProjectId };

  // Start ingestion
  const ingestion = await startRepositoryIngestion(
    repository.id,
    accessToken,
    owner,
    repo,
    branch || repository.defaultBranch
  );

  res.status(202).json({
    success: true,
    data: {
      ingestionId: ingestion.id,
      repositoryId: repository.id,
      status: ingestion.status,
      message: 'Repository ingestion started',
    },
  });
});

/**
 * GET /api/v1/github/ingestions/:ingestionId
 * Get ingestion status
 */
export const getIngestionStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { ingestionId } = req.params;
  const userId = req.user!.id;

  const ingestion = await getIngestionStatusService(ingestionId, userId);
  if (!ingestion) {
    throw new NotFoundError('Ingestion', ingestionId);
  }

  res.json({
    success: true,
    data: {
      id: ingestion.id,
      repositoryId: ingestion.repositoryId,
      status: ingestion.status,
      totalFiles: ingestion.totalFiles,
      processedFiles: ingestion.processedFiles,
      totalSize: ingestion.totalSize,
      processedSize: ingestion.processedSize,
      error: ingestion.error,
      errorDetails: ingestion.errorDetails,
      startedAt: ingestion.startedAt,
      completedAt: ingestion.completedAt,
      createdAt: ingestion.createdAt,
      updatedAt: ingestion.updatedAt,
    },
  });
});

/**
 * GET /api/v1/github/ingestions/:ingestionId/files
 * Get ingested files
 */
export const getIngestionFiles = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { ingestionId } = req.params;
  const userId = req.user!.id;
  const { page = '1', limit = '50', language, isTest, isConfig, isDocumentation } = req.query as {
    page?: string;
    limit?: string;
    language?: string;
    isTest?: string;
    isConfig?: string;
    isDocumentation?: string;
  };

  const files = await getIngestedFiles(ingestionId, userId, {
    page: parseInt(page, 10),
    limit: parseInt(limit, 10),
    language,
    isTest: isTest === 'true',
    isConfig: isConfig === 'true',
    isDocumentation: isDocumentation === 'true',
  });

  res.json({
    success: true,
    data: files.data,
    pagination: files.pagination,
  });
});