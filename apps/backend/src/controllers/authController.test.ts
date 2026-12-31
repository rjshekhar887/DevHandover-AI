import express from 'express';
import { createServer, Server } from 'node:http';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { configState, prismaMock } = vi.hoisted(() => ({
  configState: {
    config: {
      JWT_SECRET: 'auth-controller-test-secret',
      JWT_EXPIRES_IN: '1h',
      DEMO_USER_EMAIL: 'demo@devhandover.ai',
      RATE_LIMIT_ENABLED: false,
    },
    isDemoMode: true,
    isProduction: false,
  },
  prismaMock: {
    user: {
      create: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock('../config', () => configState);
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../services/githubService', () => ({
  buildOAuthUrl: vi.fn(),
  generateOAuthState: vi.fn(),
}));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}));

import authRoutes from '../routes/authRoutes';
import { errorHandler } from '../middleware/errorHandler';

describe('Auth Controller demo login isolation', () => {
  let server: Server;
  let baseUrl: string;
  let nextUserSeq = 0;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/auth', authRoutes);
    app.use(errorHandler);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to start test server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    nextUserSeq = 0;
    configState.isDemoMode = true;
    configState.isProduction = false;
    prismaMock.user.create.mockImplementation(({ data }: { data: { email: string; name: string } }) => {
      nextUserSeq += 1;
      return Promise.resolve({
        id: `isolated-user-${nextUserSeq}`,
        email: data.email,
        name: data.name,
        avatarUrl: null,
      });
    });
  });

  it('rejects demo login when DEMO_MODE is disabled', async () => {
    configState.isDemoMode = false;

    const res = await fetch(`${baseUrl}/api/v1/auth/demo-login`, { method: 'POST' });
    expect(res.status).toBe(403);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('rejects demo login in production even if isDemoMode is forced true', async () => {
    configState.isProduction = true;
    configState.isDemoMode = true;

    const res = await fetch(`${baseUrl}/api/v1/auth/demo-login`, { method: 'POST' });
    expect(res.status).toBe(403);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('provisions a distinct isolated user and JWT on each demo login', async () => {
    const firstRes = await fetch(`${baseUrl}/api/v1/auth/demo-login`, { method: 'POST' });
    const secondRes = await fetch(`${baseUrl}/api/v1/auth/demo-login`, { method: 'POST' });

    expect(firstRes.status).toBe(200);
    expect(secondRes.status).toBe(200);

    const first = (await firstRes.json()) as { data: { token: string; user: { id: string; email: string } } };
    const second = (await secondRes.json()) as { data: { token: string; user: { id: string; email: string } } };

    expect(prismaMock.user.upsert).not.toHaveBeenCalled();
    expect(first.data.user.id).not.toBe(second.data.user.id);
    expect(first.data.user.email).not.toBe(second.data.user.email);
    expect(first.data.user.email).not.toBe('demo@devhandover.ai');
    expect(second.data.user.email).not.toBe('demo@devhandover.ai');

    const firstPayload = jwt.verify(first.data.token, 'auth-controller-test-secret') as JwtPayload;
    const secondPayload = jwt.verify(second.data.token, 'auth-controller-test-secret') as JwtPayload;
    expect(firstPayload.sub).toBe(first.data.user.id);
    expect(secondPayload.sub).toBe(second.data.user.id);
  });
});
