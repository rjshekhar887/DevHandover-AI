import express from 'express';
import { createServer, Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  config: {
    LOG_LEVEL: 'error',
    RATE_LIMIT_ENABLED: true,
    RATE_LIMIT_STORE: 'memory',
    AUTH_RATE_LIMIT_MAX: 20,
    API_RATE_LIMIT_MAX: 200,
    EXPENSIVE_RATE_LIMIT_MAX: 15,
  },
  isDevelopment: false,
  isProduction: false,
  isTest: true,
}));
vi.mock('../prisma/client', () => ({ prisma: {} }));

import { createRateLimiter, InMemoryRateLimitStore } from './rateLimit';
import { errorHandler } from './errorHandler';

describe('Rate limiting middleware', () => {
  let server: Server;
  let baseUrl: string;
  const store = new InMemoryRateLimitStore(60_000);

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      const uid = req.header('x-test-user');
      if (uid) req.user = { id: uid, email: `${uid}@example.test` };
      next();
    });
    app.get(
      '/limited',
      createRateLimiter({
        name: 'test-limited',
        windowMs: 60_000,
        max: 2,
        store,
      }),
      (_req, res) => res.json({ success: true })
    );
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
    store.clear();
  });

  it('returns 429 with Retry-After header when limit is exceeded and isolates limits per user', async () => {
    const a1 = await fetch(`${baseUrl}/limited`, { headers: { 'x-test-user': 'user-a' } });
    const a2 = await fetch(`${baseUrl}/limited`, { headers: { 'x-test-user': 'user-a' } });
    const a3 = await fetch(`${baseUrl}/limited`, { headers: { 'x-test-user': 'user-a' } });
    const b1 = await fetch(`${baseUrl}/limited`, { headers: { 'x-test-user': 'user-b' } });

    expect(a1.status).toBe(200);
    expect(a1.headers.get('x-ratelimit-remaining')).toBe('1');
    expect(a2.status).toBe(200);
    expect(a2.headers.get('x-ratelimit-remaining')).toBe('0');

    expect(a3.status).toBe(429);
    expect(Number(a3.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Tenant isolation: user-b is unaffected by user-a hitting the limit
    expect(b1.status).toBe(200);
  });

  it('ignores spoofed X-Forwarded-For headers when trust proxy is 0', async () => {
    const r1 = await fetch(`${baseUrl}/limited`, {
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    const r2 = await fetch(`${baseUrl}/limited`, {
      headers: { 'x-forwarded-for': '203.0.113.2' },
    });
    const r3 = await fetch(`${baseUrl}/limited`, {
      headers: { 'x-forwarded-for': '203.0.113.3' },
    });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });
});
