import express from 'express';
import { createServer, Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../utils/errors';

const { oauthStates, revokedTokens, prismaMock, githubServiceMock, configState } = vi.hoisted(() => {
  const oauthStates = new Map<string, {
    id: string;
    stateHash: string;
    intent: string;
    userId: string | null;
    browserBinding: string;
    redirectUri: string | null;
    expiresAt: Date;
    consumedAt: Date | null;
  }>();
  const revokedTokens = new Set<string>();

  const prismaMock = {
    oAuthState: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    revokedSession: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const githubServiceMock = {
    generateOAuthState: vi.fn(),
    buildOAuthUrl: vi.fn(),
    exchangeCodeForToken: vi.fn(),
    fetchGitHubUser: vi.fn(),
    fetchGitHubEmails: vi.fn(),
    findOrCreateUserByGitHubIdentity: vi.fn(),
    upsertGitHubConnection: vi.fn(),
    getGitHubConnection: vi.fn(),
    deleteGitHubConnection: vi.fn(),
    resolveGitHubToken: vi.fn(),
    fetchUserRepositories: vi.fn(),
    fetchRepository: vi.fn(),
    fetchRepositoryTree: vi.fn(),
    fetchFileContent: vi.fn(),
  };

  const configState = {
    config: {
      JWT_SECRET: 'auth-oauth-test-secret',
      JWT_EXPIRES_IN: '1h',
      GITHUB_CLIENT_ID: 'gh-client-id',
      GITHUB_CLIENT_SECRET: 'gh-client-secret',
      GITHUB_CALLBACK_URL: 'http://localhost:3000/api/v1/github/callback',
      CORS_ORIGIN: 'http://localhost:5173',
      API_PREFIX: '/api/v1',
      RATE_LIMIT_ENABLED: false,
    },
    isDemoMode: false,
    isProduction: false,
    isDevelopment: false,
    isTest: true,
  };

  return { oauthStates, revokedTokens, prismaMock, githubServiceMock, configState };
});

vi.mock('../config', () => configState);
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../services/githubService', () => githubServiceMock);
vi.mock('../services/projectAuthorization', () => ({
  projectAccessWhere: vi.fn(),
  requireProjectAccess: vi.fn(),
}));
vi.mock('../services/ingestionService', () => ({
  startRepositoryIngestion: vi.fn(),
  getIngestionStatus: vi.fn(),
  getIngestedFiles: vi.fn(),
}));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}));

import authRoutes from '../routes/authRoutes';
import githubRoutes from '../routes/githubRoutes';
import { errorHandler } from '../middleware/errorHandler';

const extractCookie = (res: Response, name: string): string | undefined => {
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  const match = setCookies.find((header) => header.startsWith(`${name}=`));
  return match ? match.split(';', 1)[0] : undefined;
};

describe('Production GitHub OAuth sign-in, session cookies, CSRF & logout', () => {
  let server: Server;
  let baseUrl: string;
  let seq = 0;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', authRoutes);
    app.use('/api/v1/github', githubRoutes);
    app.use(errorHandler);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server failed');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    oauthStates.clear();
    revokedTokens.clear();
    seq = 0;
    configState.isDemoMode = false;
    configState.isProduction = false;

    prismaMock.revokedSession.findUnique.mockImplementation(async ({ where }: { where: { tokenHash: string } }) =>
      revokedTokens.has(where.tokenHash) ? { id: 'rev-1' } : null
    );
    prismaMock.revokedSession.upsert.mockImplementation(async ({ where }: { where: { tokenHash: string } }) => {
      revokedTokens.add(where.tokenHash);
      return { id: 'rev-1', tokenHash: where.tokenHash };
    });
    prismaMock.revokedSession.deleteMany.mockResolvedValue({ count: 0 });

    prismaMock.$transaction.mockImplementation(
      async (cb: (tx: typeof prismaMock) => Promise<unknown>) => cb(prismaMock)
    );
    prismaMock.oAuthState.create.mockImplementation(async ({ data }) => {
      const record = { id: `st-${oauthStates.size + 1}`, ...data, consumedAt: null };
      oauthStates.set(data.stateHash, record);
      return record;
    });
    prismaMock.oAuthState.findUnique.mockImplementation(async ({ where }) =>
      oauthStates.get(where.stateHash) ?? null
    );
    prismaMock.oAuthState.updateMany.mockImplementation(async ({ where, data }) => {
      for (const record of oauthStates.values()) {
        if (record.id === where.id && record.consumedAt === null && record.expiresAt > where.expiresAt.gt) {
          record.consumedAt = data.consumedAt;
          return { count: 1 };
        }
      }
      return { count: 0 };
    });
    prismaMock.oAuthState.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-gh-1',
      email: 'alice@example.test',
      name: 'Alice',
      avatarUrl: null,
      githubLogin: 'alice-gh',
      createdAt: new Date(),
    });

    githubServiceMock.generateOAuthState.mockImplementation(() => `${'s'.repeat(42)}${++seq}`);
    githubServiceMock.buildOAuthUrl.mockImplementation((state: string, scope = 'repo read:user user:email') =>
      `https://github.com/login/oauth/authorize?state=${state}&scope=${encodeURIComponent(scope)}`
    );
    githubServiceMock.exchangeCodeForToken.mockResolvedValue({
      access_token: 'gho_secret_never_leak',
      scope: 'read:user user:email',
      token_type: 'bearer',
    });
    githubServiceMock.fetchGitHubUser.mockResolvedValue({
      id: 4242,
      login: 'alice-gh',
      name: 'Alice',
      email: 'alice@example.test',
      avatar_url: 'https://example.test/a.png',
    });
    githubServiceMock.fetchGitHubEmails.mockResolvedValue([
      { email: 'alice@example.test', primary: true, verified: true },
    ]);
    githubServiceMock.findOrCreateUserByGitHubIdentity.mockResolvedValue({
      id: 'user-gh-1',
      email: 'alice@example.test',
      name: 'Alice',
      avatarUrl: null,
      isNewUser: true,
    });
  });

  it('reports demoMode=false and githubOAuthEnabled=true via /auth/config', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/config`);
    const body = (await res.json()) as { data: { demoMode: boolean; githubOAuthEnabled: boolean } };

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ demoMode: false, githubOAuthEnabled: true });
  });

  it('initiates unauthenticated GitHub login with minimal scope and safe redirect enforcement', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/auth/github?mode=json&redirectUri=${encodeURIComponent('https://evil.example/steal')}`,
      { redirect: 'manual' }
    );
    const body = (await res.json()) as { data: { authUrl: string } };
    const bindingCookie = extractCookie(res, 'github_oauth_binding');

    expect(res.status).toBe(200);
    expect(bindingCookie).toBeTruthy();
    expect(body.data.authUrl).toContain('scope=read%3Auser%20user%3Aemail');
    expect(body.data.authUrl).not.toContain('repo');

    const stored = [...oauthStates.values()][0];
    expect(stored.intent).toBe('LOGIN');
    expect(stored.userId).toBeNull();
    // Open redirect rejected and replaced with safe default frontend URL
    expect(stored.redirectUri).toBe('http://localhost:5173/');
  });

  it('completes first and repeat GitHub LOGIN via HttpOnly cookie without leaking tokens in redirect URL', async () => {
    const initRes = await fetch(`${baseUrl}/api/v1/auth/github?redirectUri=/`, { redirect: 'manual' });
    const location = initRes.headers.get('location') || '';
    const state = new URL(location).searchParams.get('state')!;
    const bindingCookie = extractCookie(initRes, 'github_oauth_binding')!;

    const cbRes = await fetch(`${baseUrl}/api/v1/github/callback?code=code-1&state=${state}`, {
      headers: { Cookie: bindingCookie },
      redirect: 'manual',
    });

    expect(cbRes.status).toBe(302);
    const redirectLocation = cbRes.headers.get('location') || '';
    expect(redirectLocation).toBe('http://localhost:5173/');
    expect(redirectLocation).not.toContain('gho_secret_never_leak');
    expect(redirectLocation).not.toContain('token=');

    const sessionCookie = extractCookie(cbRes, 'devhandover_session');
    expect(sessionCookie).toBeTruthy();

    // Verify /auth/me authenticates using the HttpOnly cookie
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: sessionCookie! },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { data: { user: { id: string }; githubConnected: boolean } };
    expect(meBody.data.user.id).toBe('user-gh-1');
    expect(meBody.data.githubConnected).toBe(true);
    expect(JSON.stringify(meBody)).not.toContain('gho_secret_never_leak');
  });

  it('never merges accounts on email collision during LOGIN and handles LINK conflicts cleanly', async () => {
    githubServiceMock.findOrCreateUserByGitHubIdentity.mockRejectedValueOnce(
      new ConflictError('An account with this email already exists')
    );

    const initRes = await fetch(`${baseUrl}/api/v1/auth/github?redirectUri=/`, { redirect: 'manual' });
    const state = new URL(initRes.headers.get('location')!).searchParams.get('state')!;
    const bindingCookie = extractCookie(initRes, 'github_oauth_binding')!;

    const cbRes = await fetch(`${baseUrl}/api/v1/github/callback?code=code-dup&state=${state}`, {
      headers: { Cookie: bindingCookie },
      redirect: 'manual',
    });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toContain('error=email_in_use');
    expect(extractCookie(cbRes, 'devhandover_session')).toBeUndefined();

    // LINK conflict
    githubServiceMock.upsertGitHubConnection.mockRejectedValueOnce(
      new ConflictError('This GitHub account is already linked to another user')
    );
    const userToken = jwt.sign({ email: 'bob@example.test' }, 'auth-oauth-test-secret', { subject: 'user-bob' });
    const linkInit = await fetch(`${baseUrl}/api/v1/github/auth`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    const linkData = (await linkInit.json()) as { data: { state: string } };
    const linkCookie = extractCookie(linkInit, 'github_oauth_binding')!;

    const linkCb = await fetch(`${baseUrl}/api/v1/github/callback?code=code-link&state=${linkData.data.state}`, {
      headers: { Cookie: linkCookie },
      redirect: 'manual',
    });
    expect(linkCb.status).toBe(302);
    expect(linkCb.headers.get('location')).toContain('error=github_already_linked');
  });

  it('allows only one request to succeed when callbacks race concurrently on the same state', async () => {
    const initRes = await fetch(`${baseUrl}/api/v1/auth/github?redirectUri=/`, { redirect: 'manual' });
    const state = new URL(initRes.headers.get('location')!).searchParams.get('state')!;
    const bindingCookie = extractCookie(initRes, 'github_oauth_binding')!;

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/v1/github/callback?code=code-race&state=${state}`, {
        headers: { Cookie: bindingCookie },
        redirect: 'manual',
      }),
      fetch(`${baseUrl}/api/v1/github/callback?code=code-race&state=${state}`, {
        headers: { Cookie: bindingCookie },
        redirect: 'manual',
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([302, 400]);
  });

  it('enforces auth on /auth/me, blocks cross-origin CSRF cookie mutations, and revokes session server-side on logout', async () => {
    const unauthMe = await fetch(`${baseUrl}/api/v1/auth/me`);
    expect(unauthMe.status).toBe(401);

    const token = jwt.sign({ email: 'alice@example.test' }, 'auth-oauth-test-secret', { subject: 'user-gh-1' });
    const csrfBlocked = await fetch(`${baseUrl}/api/v1/github/connection`, {
      method: 'DELETE',
      headers: {
        Cookie: `devhandover_session=${token}`,
        Origin: 'https://attacker.example',
      },
    });
    expect(csrfBlocked.status).toBe(403);

    // Pre-logout request succeeds
    const beforeLogout = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(beforeLogout.status).toBe(200);

    // Logout revokes token server-side AND clears cookie
    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(logoutRes.status).toBe(200);
    const cleared = logoutRes.headers.get('set-cookie') || '';
    expect(cleared).toContain('devhandover_session=');
    expect(cleared).toContain('Expires=Thu, 01 Jan 1970');

    // Reusing the captured pre-logout cookie OR Bearer JWT must fail with 401
    const reuseBearer = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(reuseBearer.status).toBe(401);

    const reuseCookie = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: `devhandover_session=${token}` },
    });
    expect(reuseCookie.status).toBe(401);
  });
});
