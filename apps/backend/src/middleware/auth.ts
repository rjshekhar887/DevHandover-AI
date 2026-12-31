import { NextFunction, Request, Response } from 'express';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { config } from '../config';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';
import {
  getAllowedCorsOrigins,
  readCookieValue,
  SESSION_COOKIE_NAME,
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

export const requireAuth = (req: Request, _res: Response, next: NextFunction): void => {
  const authorization = req.header('authorization');
  let token: string | undefined;
  let viaCookie = false;

  if (authorization?.startsWith('Bearer ')) {
    token = authorization.slice(7).trim();
  } else {
    const cookieToken = readCookieValue(req, SESSION_COOKIE_NAME);
    if (cookieToken) {
      token = cookieToken;
      viaCookie = true;
    }
  }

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
