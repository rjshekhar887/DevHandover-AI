import { createHash } from 'node:crypto';
import { CookieOptions, Request, Response } from 'express';
import { config, isProduction } from '../config';

export const SESSION_COOKIE_NAME = 'devhandover_session';

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function extractRequestToken(req: Request): { token?: string; viaCookie: boolean } {
  const authorization = req.header('authorization');
  if (authorization?.startsWith('Bearer ')) {
    const value = authorization.slice(7).trim();
    return { token: value || undefined, viaCookie: false };
  }

  const cookieToken = readCookieValue(req, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { token: cookieToken, viaCookie: true };
  }

  return { token: undefined, viaCookie: false };
}

export function getAllowedCorsOrigins(): string[] {
  return (config.CORS_ORIGIN || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/**
 * Cookie settings:
 * - Same-origin proxy (e.g. Vercel rewrite /api/* -> Render) or same-site custom domain:
 *   HttpOnly, Secure (in prod), SameSite=Lax (immune to third-party cookie blocking).
 * - Cross-site HTTPS fallback (no proxy / different eTLD+1):
 *   HttpOnly, Secure, SameSite=None.
 */
export function getSessionCookieOptions(): CookieOptions {
  const sameSiteMode = config.COOKIE_SAME_SITE || (isProduction ? 'none' : 'lax');
  return {
    httpOnly: true,
    secure: isProduction || sameSiteMode === 'none',
    sameSite: sameSiteMode,
    path: '/',
    ...(config.COOKIE_DOMAIN ? { domain: config.COOKIE_DOMAIN } : {}),
  };
}

export function readCookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.header('cookie');
  if (!cookieHeader) return undefined;

  const prefix = `${name}=`;
  const matching = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix));

  if (matching.length !== 1) return undefined;
  return decodeURIComponent(matching[0].slice(prefix.length));
}

export function setSessionCookie(res: Response, token: string, maxAgeMs = 7 * 24 * 60 * 60 * 1000): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    ...getSessionCookieOptions(),
    maxAge: maxAgeMs,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
}

/**
 * Validates that a redirect destination is strictly a safe relative path
 * or matches an allowed frontend origin in CORS_ORIGIN. Never allows
 * open redirects, protocol-relative URLs, or javascript: URLs.
 */
export function resolveSafeRedirectUri(candidate: string | undefined, fallbackPath = '/'): string {
  const origins = getAllowedCorsOrigins();
  const defaultBase = origins[0] || 'http://localhost:5173';
  const defaultTarget = `${defaultBase.replace(/\/$/, '')}${fallbackPath.startsWith('/') ? fallbackPath : `/${fallbackPath}`}`;

  if (!candidate) return defaultTarget;

  const trimmed = candidate.trim();
  if (!trimmed) return defaultTarget;

  // Safe relative path (reject protocol-relative "//evil.com" and backslashes)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return `${defaultBase.replace(/\/$/, '')}${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && origins.includes(parsed.origin)) {
      return parsed.toString();
    }
  } catch {
    // Invalid URL; fall back safely
  }

  return defaultTarget;
}

export function appendQueryParams(baseUrl: string, params: Record<string, string>): string {
  const url = new URL(baseUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
