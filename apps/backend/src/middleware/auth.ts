import { NextFunction, Request, Response } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { config } from '../config';
import { prisma } from '../prisma/client';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';
import {
  extractRequestToken,
  getAllowedCorsOrigins,
  hashSessionToken,
} from '../utils/cookies';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const getJwtSecret = (): string => {
  if (!config.JWT_SECRET) {
    throw new UnauthorizedError('Authentication is not configured');
  }
  return config.JWT_SECRET;
};

const isAllowedCsrfOrigin = (req: Request): boolean => {
  const allowed = getAllowedCorsOrigins();
  if (allowed.length === 0) return false;

  const origin = req.header('origin');
  if (origin) {
    return allowed.includes(origin);
  }

  const referer = req.header('referer');
  if (referer) {
    try {
      return allowed.includes(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return false;
};

/**
 * Best-effort user extraction so API rate limiting can key by authenticated
 * userId when a valid token is present. Never rejects requests; requireAuth
 * remains responsible for enforcing authentication and revocation.
 */
export const attachUserIfPresent = (req: Request, _res: Response, next: NextFunction): void => {
  const { token } = extractRequestToken(req);
  if (!token || !config.JWT_SECRET) {
    next();
    return;
  }

  try {
    const payload = jwt.verify(token, config.JWT_SECRET) as JwtPayload;
    if (typeof payload.sub === 'string' && typeof payload.email === 'string') {
      req.user = {
        id: payload.sub,
        email: payload.email,
        name: typeof payload.name === 'string' ? payload.name : undefined,
      };
    }
  } catch {
    // Ignore invalid/expired tokens here; requireAuth handles rejection.
  }

  next();
};

export const requireAuth = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  const { token, viaCookie } = extractRequestToken(req);

  if (!token) {
    next(new UnauthorizedError('Authentication is required'));
    return;
  }

  // CSRF defense for cookie-authenticated state-changing requests.
  if (viaCookie && !SAFE_METHODS.has(req.method.toUpperCase()) && !isAllowedCsrfOrigin(req)) {
    next(new ForbiddenError('Invalid request origin'));
    return;
  }

  try {
    const payload = jwt.verify(token, getJwtSecret()) as JwtPayload;
    if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
      throw new UnauthorizedError('Invalid authentication token');
    }

    // Check persistent server-side revocation list (multi-instance safe).
    if (prisma.revokedSession?.findUnique) {
      const revoked = await prisma.revokedSession.findUnique({
        where: { tokenHash: hashSessionToken(token) },
        select: { id: true },
      });
      if (revoked) {
        throw new UnauthorizedError('Session has been revoked');
      }
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      name: typeof payload.name === 'string' ? payload.name : undefined,
    };
    next();
  } catch (error) {
    next(error instanceof UnauthorizedError ? error : new UnauthorizedError('Invalid or expired authentication token'));
  }
};
