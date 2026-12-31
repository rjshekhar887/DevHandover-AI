/**
 * GitHub Service
 * Handles GitHub OAuth authentication and API interactions
 */

import { config } from '../config';
import { prisma } from '../prisma/client';
import { logger } from '../utils/logger';
import { UnauthorizedError, BadRequestError, ConflictError, ServiceUnavailableError, InternalServerError } from '../utils/errors';
import { encryptOAuthToken, decryptOAuthToken } from '../utils/tokenEncryption';
import { fetchAndConsumeWithTimeoutAndRetry } from '../utils/http';

// Types
export interface GitHubTokenResponse {
  access_token: string;
  token_type: string;
  scope: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string;
  html_url: string;
}

export interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  clone_url: string;
  default_branch: string;
  language: string | null;
  description: string | null;
  private: boolean;
  fork: boolean;
  size: number;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  pushed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface GitHubTreeItem {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
  url: string;
}

export interface GitHubTreeResponse {
  sha: string;
  tree: GitHubTreeItem[];
  truncated: boolean;
}

export interface GitHubFileContent {
  content: string;
  encoding: 'base64';
  size: number;
  sha: string;
}

/**
 * Generate a cryptographically secure OAuth state parameter
 */
export function generateOAuthState(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Buffer.from(array).toString('base64url');
}

/**
 * Build GitHub OAuth authorization URL.
 * Login uses minimal identity scope ("read:user user:email"); linking uses repository scope.
 */
export function buildOAuthUrl(state: string, scope = 'repo read:user user:email'): string {
  const params = new URLSearchParams({
    client_id: config.GITHUB_CLIENT_ID || '',
    redirect_uri: config.GITHUB_CALLBACK_URL || '',
    scope,
    state,
    allow_signup: 'true',
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

/**
 * Exchange authorization code for access token
 */
export async function exchangeCodeForToken(code: string): Promise<GitHubTokenResponse> {
  if (!config.GITHUB_CLIENT_ID || !config.GITHUB_CLIENT_SECRET) {
    throw new InternalServerError('GitHub OAuth not configured');
  }

  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: config.GITHUB_CLIENT_ID,
      client_secret: config.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  if (!response.ok) {
    logger.error('GitHub token exchange failed', { status: response.status });
    throw new UnauthorizedError('Failed to exchange authorization code for token');
  }

  const data = await response.json() as GitHubTokenResponse;

  if (data.error) {
    logger.error('GitHub OAuth error');
    throw new UnauthorizedError(data.error_description || 'GitHub OAuth failed');
  }

  return data;
}

/**
 * Fetch authenticated GitHub user profile
 */
export async function fetchGitHubUser(accessToken: string): Promise<GitHubUser> {
  const response = await fetch('https://api.github.com/user', {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new UnauthorizedError('Invalid or expired GitHub access token');
    }
    throw new ServiceUnavailableError('Failed to fetch GitHub user');
  }

  return response.json() as Promise<GitHubUser>;
}

/**
 * Fetch user's email addresses from GitHub
 */
export async function fetchGitHubEmails(accessToken: string): Promise<Array<{ email: string; primary: boolean; verified: boolean }>> {
  const response = await fetch('https://api.github.com/user/emails', {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!response.ok) {
    logger.warn('Failed to fetch GitHub emails', { status: response.status });
    return [];
  }

  return response.json() as Promise<Array<{ email: string; primary: boolean; verified: boolean }>>;
}

function parseOAuthScopes(scope?: string | null): Set<string> {
  if (!scope) return new Set();
  return new Set(
    scope
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Returns true when the existing stored token holds permissions NOT included
 * in the incoming login token (e.g. existing "repo" token vs minimal
 * "read:user user:email" sign-in token), so login never silently downgrades it.
 */
export function shouldPreserveExistingToken(
  existingScope: string | null | undefined,
  incomingScope: string | null | undefined,
  disconnectedAt: Date | null | undefined
): boolean {
  if (disconnectedAt) return false;
  const existing = parseOAuthScopes(existingScope);
  if (existing.size === 0) return false;
  const incoming = parseOAuthScopes(incomingScope);
  for (const s of existing) {
    if (!incoming.has(s)) return true;
  }
  return false;
}

/**
 * Sign in (or register) a platform user strictly by stable GitHub user ID.
 * Never automatically merges with an existing account solely by matching email.
 * Never downgrades an existing higher-scope repository token during minimal sign-in.
 */
export async function findOrCreateUserByGitHubIdentity(
  githubUser: GitHubUser,
  verifiedEmail: string | null | undefined,
  accessToken: string,
  scope: string
): Promise<{ id: string; email: string; name: string | null; avatarUrl: string | null; isNewUser: boolean }> {
  const githubId = githubUser.id.toString();
  const encryptedToken = encryptOAuthToken(accessToken);
  const fallbackEmail = `github-${githubId}@users.noreply.github.com`;
  const candidateEmail = (verifiedEmail || githubUser.email || fallbackEmail).trim().toLowerCase();

  return prisma.$transaction(async (tx) => {
    const existingConnection = await tx.gitHubConnection.findUnique({
      where: { githubId },
      include: {
        user: { select: { id: true, email: true, name: true, avatarUrl: true } },
      },
    });

    if (existingConnection) {
      const keepExistingToken = shouldPreserveExistingToken(
        existingConnection.scope,
        scope,
        existingConnection.disconnectedAt
      );
      await tx.gitHubConnection.update({
        where: { id: existingConnection.id },
        data: {
          login: githubUser.login,
          name: githubUser.name,
          email: verifiedEmail ?? githubUser.email,
          avatarUrl: githubUser.avatar_url,
          ...(keepExistingToken ? {} : { accessToken: encryptedToken, scope }),
          connectedAt: new Date(),
          disconnectedAt: null,
        },
      });
      return { ...existingConnection.user, isNewUser: false };
    }

    const existingUserByGitHubId = await tx.user.findUnique({
      where: { githubId },
      select: { id: true, email: true, name: true, avatarUrl: true },
    });

    if (existingUserByGitHubId) {
      const existingUserConn = await tx.gitHubConnection.findUnique({
        where: { userId: existingUserByGitHubId.id },
        select: { id: true, scope: true, disconnectedAt: true },
      });
      const keepExistingToken = existingUserConn
        ? shouldPreserveExistingToken(existingUserConn.scope, scope, existingUserConn.disconnectedAt)
        : false;

      await tx.gitHubConnection.upsert({
        where: { userId: existingUserByGitHubId.id },
        update: {
          githubId,
          login: githubUser.login,
          name: githubUser.name,
          email: verifiedEmail ?? githubUser.email,
          avatarUrl: githubUser.avatar_url,
          ...(keepExistingToken ? {} : { accessToken: encryptedToken, scope }),
          tokenType: 'bearer',
          connectedAt: new Date(),
          disconnectedAt: null,
        },
        create: {
          userId: existingUserByGitHubId.id,
          githubId,
          login: githubUser.login,
          name: githubUser.name,
          email: verifiedEmail ?? githubUser.email,
          avatarUrl: githubUser.avatar_url,
          accessToken: encryptedToken,
          scope,
          tokenType: 'bearer',
        },
      });
      return { ...existingUserByGitHubId, isNewUser: false };
    }

    // Never silently merge an unlinked account purely by email match.
    const emailOwner = await tx.user.findUnique({
      where: { email: candidateEmail },
      select: { id: true },
    });
    if (emailOwner) {
      throw new ConflictError('An account with this email already exists. Sign in first and link your GitHub account.');
    }

    const createdUser = await tx.user.create({
      data: {
        email: candidateEmail,
        name: githubUser.name || githubUser.login,
        avatarUrl: githubUser.avatar_url,
        githubId,
        githubLogin: githubUser.login,
      },
      select: { id: true, email: true, name: true, avatarUrl: true },
    });

    await tx.gitHubConnection.create({
      data: {
        userId: createdUser.id,
        githubId,
        login: githubUser.login,
        name: githubUser.name,
        email: verifiedEmail ?? githubUser.email,
        avatarUrl: githubUser.avatar_url,
        accessToken: encryptedToken,
        scope,
        tokenType: 'bearer',
      },
    });

    return { ...createdUser, isNewUser: true };
  });
}

/**
 * Store or update GitHub connection for an already-authenticated user (LINK flow).
 * Rejects linking if this GitHub account is already attached to a different user.
 */
export async function upsertGitHubConnection(
  userId: string,
  githubUser: GitHubUser,
  accessToken: string,
  scope: string
): Promise<void> {
  try {
    const githubId = githubUser.id.toString();
    const encryptedToken = encryptOAuthToken(accessToken);
    await prisma.$transaction(async (tx) => {
      const existingByGitHubId = await tx.gitHubConnection.findUnique({
        where: { githubId },
        select: { userId: true },
      });
      if (existingByGitHubId && existingByGitHubId.userId !== userId) {
        throw new ConflictError('This GitHub account is already linked to another user');
      }

      await tx.gitHubConnection.upsert({
        where: { userId },
        update: {
          githubId,
          login: githubUser.login,
          name: githubUser.name,
          email: githubUser.email,
          avatarUrl: githubUser.avatar_url,
          accessToken: encryptedToken,
          scope,
          tokenType: 'bearer',
          connectedAt: new Date(),
          disconnectedAt: null,
        },
        create: {
          userId,
          githubId,
          login: githubUser.login,
          name: githubUser.name,
          email: githubUser.email,
          avatarUrl: githubUser.avatar_url,
          accessToken: encryptedToken,
          scope,
          tokenType: 'bearer',
        },
      });

      await tx.user.update({
        where: { id: userId },
        data: {
          githubId,
          githubLogin: githubUser.login,
          avatarUrl: githubUser.avatar_url,
        },
      });
    });
  } catch (error) {
    if (error instanceof ConflictError) {
      throw error;
    }
    logger.error('GitHub connection persistence failed', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    throw new InternalServerError('Unable to persist GitHub connection');
  }
}

/**
 * Get GitHub connection for a user (decrypting the stored access token).
 */
export async function getGitHubConnection(userId: string) {
  const connection = await prisma.gitHubConnection.findUnique({
    where: { userId },
  });
  if (!connection) return null;
  return {
    ...connection,
    accessToken: decryptOAuthToken(connection.accessToken),
  };
}

/**
 * Delete GitHub connection for a user
 */
export async function deleteGitHubConnection(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.gitHubConnection.delete({
      where: { userId },
    });

    await tx.user.update({
      where: { id: userId },
      data: {
        githubId: null,
        githubLogin: null,
        accessToken: null,
      },
    });
  });
}

/**
 * Resolve the GitHub access token to use for authenticated user API calls.
 * Never falls back to a shared server-side GITHUB_PAT.
 */
export function resolveGitHubToken(storedToken?: string | null): string {
  const token = storedToken?.trim();
  if (!token) {
    throw new UnauthorizedError('No GitHub token available. Connect your GitHub account.');
  }
  return token;
}

/**
 * Fetch repositories accessible to the authenticated user
 */
export async function fetchUserRepositories(
  accessToken: string,
  options: {
    page?: number;
    perPage?: number;
    sort?: 'created' | 'updated' | 'pushed' | 'full_name';
    direction?: 'asc' | 'desc';
    type?: 'all' | 'owner' | 'public' | 'private' | 'member';
  } = {}
): Promise<{ repositories: GitHubRepository[]; hasNextPage: boolean }> {
  const {
    page = 1,
    perPage = 30,
    sort = 'updated',
    direction = 'desc',
    type = 'owner',
  } = options;

  const params = new URLSearchParams({
    page: page.toString(),
    per_page: Math.min(perPage, 100).toString(),
    sort,
    direction,
    type,
  });

  const response = await fetch(`https://api.github.com/user/repos?${params}`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new UnauthorizedError('Invalid or expired GitHub access token');
    }
    if (response.status === 403) {
      // Check rate limit
      const resetTime = response.headers.get('X-RateLimit-Reset');
      throw new ServiceUnavailableError('GitHub API rate limit exceeded', {
        resetTime: resetTime ? parseInt(resetTime, 10) * 1000 : undefined,
      });
    }
    throw new ServiceUnavailableError('Failed to fetch repositories');
  }

  const repositories = await response.json() as GitHubRepository[];
  const linkHeader = response.headers.get('Link');
  const hasNextPage = linkHeader?.includes('rel="next"') || false;

  return { repositories, hasNextPage };
}

/**
 * Build standard GitHub REST API headers.
 * Omits Authorization when no token is provided so public repositories can be fetched unauthenticated.
 */
function buildGitHubHeaders(accessToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'DevHandover-AI',
  };
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }
  return headers;
}

/**
 * Fetch a single repository by owner and name
 */
export async function fetchRepository(
  accessToken: string | null | undefined,
  owner: string,
  repo: string
): Promise<GitHubRepository> {
  return fetchAndConsumeWithTimeoutAndRetry(
    `https://api.github.com/repos/${owner}/${repo}`,
    { headers: buildGitHubHeaders(accessToken) },
    async (response) => {
      if (!response.ok) {
        if (response.status === 404) {
          throw new BadRequestError('Repository not found');
        }
        if (response.status === 401) {
          throw new UnauthorizedError('Invalid or expired GitHub access token');
        }
        if (response.status === 403) {
          const resetTime = response.headers.get('X-RateLimit-Reset');
          throw new ServiceUnavailableError('GitHub API rate limit exceeded', {
            resetTime: resetTime ? parseInt(resetTime, 10) * 1000 : undefined,
          });
        }
        throw new ServiceUnavailableError('Failed to fetch repository');
      }
      return response.json() as Promise<GitHubRepository>;
    },
    { timeoutMs: config.GITHUB_REQUEST_TIMEOUT_MS, retries: 2 }
  );
}

/**
 * Fetch repository tree (file structure)
 */
export async function fetchRepositoryTree(
  accessToken: string | null | undefined,
  owner: string,
  repo: string,
  branch: string = 'main',
  recursive: boolean = true
): Promise<GitHubTreeResponse> {
  const params = new URLSearchParams();
  if (recursive) params.append('recursive', '1');

  return fetchAndConsumeWithTimeoutAndRetry(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?${params}`,
    { headers: buildGitHubHeaders(accessToken) },
    async (response) => {
      if (!response.ok) {
        if (response.status === 404) {
          throw new BadRequestError('Repository or branch not found');
        }
        if (response.status === 401) {
          throw new UnauthorizedError('Invalid or expired GitHub access token');
        }
        if (response.status === 403) {
          const resetTime = response.headers.get('X-RateLimit-Reset');
          throw new ServiceUnavailableError('GitHub API rate limit exceeded', {
            resetTime: resetTime ? parseInt(resetTime, 10) * 1000 : undefined,
          });
        }
        throw new ServiceUnavailableError('Failed to fetch repository tree');
      }
      return response.json() as Promise<GitHubTreeResponse>;
    },
    { timeoutMs: config.GITHUB_REQUEST_TIMEOUT_MS, retries: 2 }
  );
}

/**
 * Fetch file content from repository
 */
export async function fetchFileContent(
  accessToken: string | null | undefined,
  owner: string,
  repo: string,
  path: string,
  branch: string = 'main'
): Promise<GitHubFileContent> {
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  return fetchAndConsumeWithTimeoutAndRetry(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`,
    { headers: buildGitHubHeaders(accessToken) },
    async (response) => {
      if (!response.ok) {
        if (response.status === 404) {
          throw new BadRequestError('File not found');
        }
        if (response.status === 401) {
          throw new UnauthorizedError('Invalid or expired GitHub access token');
        }
        if (response.status === 403) {
          const resetTime = response.headers.get('X-RateLimit-Reset');
          throw new ServiceUnavailableError('GitHub API rate limit exceeded', {
            resetTime: resetTime ? parseInt(resetTime, 10) * 1000 : undefined,
          });
        }
        throw new ServiceUnavailableError('Failed to fetch file content');
      }
      return response.json() as Promise<GitHubFileContent>;
    },
    { timeoutMs: config.GITHUB_REQUEST_TIMEOUT_MS, retries: 2 }
  );
}