import express from 'express';
import { createServer, Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenError } from '../utils/errors';

const { prismaMock, authzMock } = vi.hoisted(() => ({
  prismaMock: {
    handoverDocument: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
    },
    revokedSession: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  authzMock: {
    requireProjectAccess: vi.fn(),
  },
}));

const SECRET = 'handover-review-test-secret';
const PROJECT_ID = 'cmh7x9pqa0001x1l8zj5v4r2a';
const DOC_ID = 'doc-review-1';
const UPDATED_AT = new Date('2026-12-31T10:00:00.000Z');

vi.mock('../config', () => ({
  config: { JWT_SECRET: 'handover-review-test-secret' },
  isDevelopment: false,
  isProduction: false,
  isTest: true,
}));
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../services/projectAuthorization', () => authzMock);
vi.mock('../services/ai', () => ({
  buildMockContext: vi.fn(),
  getDemoContext: vi.fn(),
  loadProjectContext: vi.fn(),
  detectKnowledgeGaps: vi.fn(),
  generateInitialInterview: vi.fn(),
  getInterviewWithQuestions: vi.fn(),
  answerInterviewQuestion: vi.fn(),
}));
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}));

import aiRoutes from '../routes/aiRoutes';
import { errorHandler } from '../middleware/errorHandler';

const tokenFor = (userId: string) =>
  jwt.sign({ email: `${userId}@example.test` }, SECRET, { subject: userId, expiresIn: '1h' });

describe('Handover document manager approval workflow', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/ai', aiRoutes);
    app.use(errorHandler);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to start server');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.revokedSession.findUnique.mockResolvedValue(null);
    prismaMock.$transaction.mockImplementation(
      async (cb: (tx: typeof prismaMock) => Promise<unknown>) => cb(prismaMock)
    );
    authzMock.requireProjectAccess.mockResolvedValue({
      id: PROJECT_ID,
      ownerId: 'manager-1',
      workspaceId: 'ws-1',
      role: 'OWNER',
    });
  });

  it('submits a DRAFT document for review and rejects invalid transitions with 409', async () => {
    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'DRAFT',
      updatedAt: UPDATED_AT,
    });
    prismaMock.handoverDocument.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.handoverDocument.findUniqueOrThrow.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: new Date('2026-12-31T10:01:00.000Z'),
    });

    const okRes = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/submit-review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('member-1')}`,
      },
      body: JSON.stringify({ expectedUpdatedAt: UPDATED_AT.toISOString() }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { data: { handoverDocument: { status: string } } };
    expect(okBody.data.handoverDocument.status).toBe('IN_REVIEW');

    // Already IN_REVIEW -> 409 conflict
    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: UPDATED_AT,
    });
    const conflictRes = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/submit-review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('member-1')}`,
      },
      body: JSON.stringify({}),
    });
    expect(conflictRes.status).toBe(409);
  });

  it('allows OWNER to approve an IN_REVIEW document and records reviewer metadata', async () => {
    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: UPDATED_AT,
    });
    prismaMock.handoverDocument.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.handoverDocument.findUniqueOrThrow.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'APPROVED',
      approvedBy: 'manager-1',
      reviewedBy: 'manager-1',
      reviewFeedback: 'LGTM',
    });

    const res = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('manager-1')}`,
      },
      body: JSON.stringify({
        decision: 'APPROVE',
        feedback: 'LGTM',
        expectedUpdatedAt: UPDATED_AT.toISOString(),
      }),
    });

    expect(res.status).toBe(200);
    expect(authzMock.requireProjectAccess).toHaveBeenCalledWith(
      PROJECT_ID,
      'manager-1',
      ['OWNER'],
      prismaMock
    );
    expect(prismaMock.handoverDocument.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: DOC_ID,
        status: 'IN_REVIEW',
        updatedAt: UPDATED_AT,
      },
      data: expect.objectContaining({
        status: 'APPROVED',
        approvedBy: 'manager-1',
        reviewedBy: 'manager-1',
        reviewFeedback: 'LGTM',
      }),
    }));
  });

  it('returns 400 when requesting changes without feedback and 200 when feedback is provided', async () => {
    const missingFeedback = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('manager-1')}`,
      },
      body: JSON.stringify({ decision: 'REQUEST_CHANGES' }),
    });
    expect(missingFeedback.status).toBe(400);

    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: UPDATED_AT,
    });
    prismaMock.handoverDocument.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.handoverDocument.findUniqueOrThrow.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'DRAFT',
      approvedBy: null,
      reviewedBy: 'manager-1',
      reviewFeedback: 'Add rollback instructions.',
    });

    const res = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('manager-1')}`,
      },
      body: JSON.stringify({
        decision: 'REQUEST_CHANGES',
        feedback: 'Add rollback instructions.',
      }),
    });
    expect(res.status).toBe(200);
    expect(prismaMock.handoverDocument.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'DRAFT',
        approvedBy: null,
        approvedAt: null,
        reviewedBy: 'manager-1',
        reviewFeedback: 'Add rollback instructions.',
      }),
    }));
  });

  it('forbids MEMBER/VIEWER/cross-workspace approval with 403 and rejects stale concurrent updates with 409', async () => {
    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: UPDATED_AT,
    });
    authzMock.requireProjectAccess.mockRejectedValueOnce(
      new ForbiddenError('You do not have permission to access this project')
    );

    const forbiddenRes = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('member-1')}`,
      },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(forbiddenRes.status).toBe(403);
    expect(prismaMock.handoverDocument.updateMany).not.toHaveBeenCalled();

    // Concurrent race: updateMany returns count 0 -> 409 Conflict
    prismaMock.handoverDocument.findUnique.mockResolvedValueOnce({
      id: DOC_ID,
      projectId: PROJECT_ID,
      status: 'IN_REVIEW',
      updatedAt: UPDATED_AT,
    });
    prismaMock.handoverDocument.updateMany.mockResolvedValueOnce({ count: 0 });

    const raceRes = await fetch(`${baseUrl}/api/v1/ai/documents/${DOC_ID}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenFor('manager-1')}`,
      },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    expect(raceRes.status).toBe(409);
  });
});
