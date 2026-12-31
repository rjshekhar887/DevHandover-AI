import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  getAuthConfig,
  getCurrentUser,
  getGitHubLoginUrl,
  logout,
} from './api';

describe('Frontend auth API client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a safe GitHub login URL pointing to /api/v1/auth/github', () => {
    vi.stubGlobal('window', { location: { origin: 'https://app.vercel.app' } });
    const url = getGitHubLoginUrl('/');
    expect(url).toBe(
      '/api/v1/auth/github?redirectUri=https%3A%2F%2Fapp.vercel.app%2F'
    );
  });

  it('sends credentials: include on auth/config, auth/me, and logout', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { demoMode: false, githubOAuthEnabled: true } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { user: { id: 'u1', email: 'a@example.test' }, githubConnected: true } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, data: { loggedOut: true } }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const cfg = await getAuthConfig();
    expect(cfg).toEqual({ demoMode: false, githubOAuthEnabled: true });

    const me = await getCurrentUser();
    expect(me.user.id).toBe('u1');

    const out = await logout();
    expect(out.loggedOut).toBe(true);

    for (const call of fetchMock.mock.calls) {
      expect(call[1].credentials).toBe('include');
    }
  });

  it('throws ApiError with status 401 when session has expired', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or expired authentication token' } }),
    }));

    await expect(getCurrentUser()).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    });
    expect(new ApiError('expired', 401).status).toBe(401);
  });
});
