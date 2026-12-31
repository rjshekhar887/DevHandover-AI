import { createHash, randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import jwt, { JwtPayload, SignOptions } from 'jsonwebtoken';
import { config, isDemoMode, isProduction } from '../config';
import { prisma } from '../prisma/client';
import { asyncHandler } from '../middleware/errorHandler';
import { ForbiddenError, InternalServerError, NotFoundError } from '../utils/errors';
import {
  clearSessionCookie,
  extractRequestToken,
  hashSessionToken,
  resolveSafeRedirectUri,
  setSessionCookie,
} from '../utils/cookies';
import { buildOAuthUrl, generateOAuthState } from '../services/githubService';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_BINDING_COOKIE = 'github_oauth_binding';
const OAUTH_CALLBACK_PATH = `${config.API_PREFIX}/github/callback`;
const LOGIN_OAUTH_SCOPE = 'read:user user:email';

function hashOAuthState(state: string): string {
  return createHash('sha256').update(state, 'utf8').digest('hex');
}

function getOAuthBindingCookieOptions() {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
    path: OAUTH_CALLBACK_PATH,
  };
}

export function signSessionToken(user: { id: string; email: string; name?: string | null }): string {
  if (!config.JWT_SECRET) {
    throw new InternalServerError('JWT_SECRET must be configured');
  }
  const options: SignOptions = {
    subject: user.id,
    expiresIn: config.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(
    { email: user.email, name: user.name ?? undefined },
    config.JWT_SECRET,
    options
  );
}

/**
 * GET /api/v1/auth/config
 * Public capabilities endpoint so the frontend hides demo login in production.
 */
export const getAuthConfig = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  res.json({
    success: true,
    data: {
      demoMode: isDemoMode,
      githubOAuthEnabled: Boolean(config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET),
    },
  });
});

/**
 * GET /api/v1/auth/github
 * Public unauthenticated GitHub OAuth sign-in initiation (minimal read:user user:email scope).
 */
export const initiateGitHubLogin = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  if (!config.GITHUB_CLIENT_ID || !config.GITHUB_CLIENT_SECRET) {
    throw new InternalServerError('GitHub OAuth is not configured. Please set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.');
  }

  const rawRedirect = typeof req.query.redirectUri === 'string' ? req.query.redirectUri : undefined;
  const safeRedirectUri = resolveSafeRedirectUri(rawRedirect, '/');
  const state = generateOAuthState();
  const browserBinding = generateOAuthState();
  const now = new Date(Date.now());
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_MS);

  await prisma.oAuthState.create({
    data: {
      stateHash: hashOAuthState(state),
      intent: 'LOGIN',
      userId: null,
      browserBinding,
      redirectUri: safeRedirectUri,
      expiresAt,
    },
  });

  // Best-effort cleanup of expired OAuth states.
  void prisma.oAuthState.deleteMany({
    where: { expiresAt: { lt: now } },
  }).catch(() => undefined);

  const authUrl = buildOAuthUrl(state, LOGIN_OAUTH_SCOPE);

  res.cookie(OAUTH_BINDING_COOKIE, browserBinding, {
    ...getOAuthBindingCookieOptions(),
    maxAge: OAUTH_STATE_TTL_MS,
  });

  if (req.query.mode === 'json') {
    res.json({
      success: true,
      data: { authUrl },
    });
    return;
  }

  res.redirect(authUrl);
});

/**
 * GET /api/v1/auth/me
 * Returns the currently authenticated user (never exposes OAuth tokens or secrets).
 */
export const getCurrentUser = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      avatarUrl: true,
      githubLogin: true,
      createdAt: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User', userId);
  }

  res.json({
    success: true,
    data: {
      user,
      githubConnected: Boolean(user.githubLogin),
    },
  });
});

/**
 * POST /api/v1/auth/logout
 * Revokes the active session server-side in PostgreSQL and clears the HttpOnly cookie.
 */
export const logout = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { token } = extractRequestToken(req);

  if (token && config.JWT_SECRET) {
    try {
      const payload = jwt.verify(token, config.JWT_SECRET) as JwtPayload;
      const expiresAt = typeof payload.exp === 'number'
        ? new Date(payload.exp * 1000)
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const userId = typeof payload.sub === 'string' ? payload.sub : null;

      await prisma.revokedSession.upsert({
        where: { tokenHash: hashSessionToken(token) },
        update: { revokedAt: new Date() },
        create: {
          tokenHash: hashSessionToken(token),
          userId,
          expiresAt,
        },
      });

      // Best-effort cleanup of already-expired revocations.
      void prisma.revokedSession.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      }).catch(() => undefined);
    } catch {
      // Token invalid or already expired; still clear the cookie.
    }
  }

  clearSessionCookie(res);
  res.json({
    success: true,
    data: { loggedOut: true },
  });
});

/**
 * POST /api/v1/auth/demo-login
 * Development/test only — strictly disabled when DEMO_MODE=false or NODE_ENV=production.
 */
export const demoLogin = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  if (isProduction || !isDemoMode) {
    throw new ForbiddenError('Demo login is disabled');
  }
  if (!config.JWT_SECRET) {
    throw new InternalServerError('JWT_SECRET must be configured for demo login');
  }

  // Provision an isolated demo identity per login to prevent cross-user data leakage.
  const isolatedEmail = `demo-${randomUUID()}@demo.devhandover.local`;
  const user = await prisma.user.create({
    data: {
      email: isolatedEmail,
      name: 'Demo User',
    },
    select: { id: true, email: true, name: true, avatarUrl: true },
  });

  const token = signSessionToken(user);
  setSessionCookie(res, token);

  res.json({ success: true, data: { token, user } });
});
