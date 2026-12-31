import express from 'express';
import { createServer, Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock, aiServiceMock, authzMock } = vi.hoisted(() => ({
  prismaMock: {
    project: {
      findUnique: vi.fn(),
    },
    knowledgeGap: {
      findMany: vi.fn(),
    },
    interview: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    handoverDocument: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    operationLock: {
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
  },
  aiServiceMock: {
    buildMockContext: vi.fn(),
    getDemoContext: vi.fn(),
    loadProjectContext: vi.fn(),
    detectKnowledgeGaps: vi.fn(),
    generateInitialInterview: vi.fn(),
    getInterviewWithQuestions: vi.fn(),
    answerInterviewQuestion: vi.fn(),
  },
  authzMock: {
    requireProjectAccess: vi.fn(),
  },
}));

vi.mock('../config', () => ({
  config: { JWT_SECRET: 'ai-route-test-secret', RATE_LIMIT_ENABLED: false, OPERATION_LOCK_TTL_MS: 60_000 },
  isDevelopment: false,
  isProduction: false,
  isTest: true,
}));
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));
vi.mock('../services/ai', () => aiServiceMock);
vi.mock('../services/projectAuthorization', () => authzMock);
vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import aiRoutes from '../routes/aiRoutes';
import { errorHandler } from '../middleware/errorHandler';

const PROJECT_ID = 'cmh7x9pqa0001x1l8zj5v4r2a';
const USER_ID = 'user-demo-1';

describe('AI Handover Routes', () => {
  let server: Server;
  let baseUrl: string;
  let token: string;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/ai', aiRoutes);
    app.use(errorHandler);

    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to start test server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    token = jwt.sign({ sub: USER_ID, email: 'demo@devhandover.ai' }, 'ai-route-test-secret');
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$queryRaw.mockImplementation(async (_strings: unknown, _key: string, ownerToken: string) => [{ ownerToken, fencingToken: 1n }]);
    prismaMock.operationLock.findFirst.mockResolvedValue({ key: 'mock-lock' });
    prismaMock.operationLock.deleteMany.mockResolvedValue({ count: 1 });
    authzMock.requireProjectAccess.mockResolvedValue({
      id: PROJECT_ID,
      ownerId: USER_ID,
      workspaceId: null,
      role: 'OWNER',
    });
  });

  it('requires authentication on AI routes', async () => {
    const res = await fetch(`${baseUrl}/api/v1/ai/projects/${PROJECT_ID}/summary`);
    expect(res.status).toBe(401);
  });

  it('validates that repoOwner and repoName are provided together', async () => {
    const res = await fetch(`${baseUrl}/api/v1/ai/handover/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ projectId: PROJECT_ID, repoOwner: 'octocat' }),
    });

    expect(res.status).toBe(400);
  });

  it('runs the full handover pipeline with useMock=true', async () => {
    const mockContext = {
      projectId: PROJECT_ID,
      source: 'MOCK' as const,
      repository: {
        fullName: 'demo-org/payments-service',
        defaultBranch: 'main',
        description: 'Mock repo',
        language: 'TypeScript',
      },
      allPaths: ['README.md', 'src/index.ts'],
      files: [{ path: 'README.md', content: '# Demo', language: 'Markdown', isTest: false, isConfig: false, isDocumentation: true }],
      ingestedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const mockGaps = [
      { id: 'gap-1', projectId: PROJECT_ID, title: 'Missing tests', description: 'No tests', category: 'TESTING', severity: 'HIGH', status: 'IDENTIFIED' },
    ];
    const mockInterview = {
      id: 'int-1',
      projectId: PROJECT_ID,
      status: 'SCHEDULED',
      type: 'KNOWLEDGE_TRANSFER',
      questions: [
        { id: 'q-1', interviewId: 'int-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: null, isAnswered: false },
      ],
    };

    aiServiceMock.buildMockContext.mockReturnValue(mockContext);
    aiServiceMock.detectKnowledgeGaps.mockResolvedValue({ mode: 'HEURISTIC', gaps: mockGaps });
    aiServiceMock.generateInitialInterview.mockResolvedValue(mockInterview);

    const res = await fetch(`${baseUrl}/api/v1/ai/handover/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ projectId: PROJECT_ID, useMock: true }),
    });
    const body = (await res.json()) as { success: boolean; data: { knowledgeGaps: unknown[]; interview: { id: string } } };

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.knowledgeGaps).toHaveLength(1);
    expect(body.data.interview.id).toBe('int-1');
    expect(aiServiceMock.buildMockContext).toHaveBeenCalledWith(PROJECT_ID);
    expect(aiServiceMock.detectKnowledgeGaps).toHaveBeenCalledTimes(1);
    expect(aiServiceMock.generateInitialInterview).toHaveBeenCalledTimes(1);
  });

  it('submits an interview answer and creates a handover draft', async () => {
    const initialInterview = {
      id: 'int-1',
      projectId: PROJECT_ID,
      status: 'SCHEDULED',
      questions: [
        { id: 'q-1', interviewId: 'int-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: null, isAnswered: false },
      ],
    };
    const updatedInterview = {
      ...initialInterview,
      status: 'COMPLETED',
      questions: [
        { id: 'q-1', interviewId: 'int-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: 'Using Vitest mocks.', isAnswered: true },
      ],
    };

    aiServiceMock.getInterviewWithQuestions
      .mockResolvedValueOnce(initialInterview)
      .mockResolvedValueOnce(updatedInterview);
    aiServiceMock.answerInterviewQuestion.mockResolvedValue(updatedInterview.questions[0]);
    prismaMock.interview.update.mockResolvedValue({});
    prismaMock.project.findUnique.mockResolvedValue({ name: 'Atlas Checkout', description: 'Checkout service' });
    prismaMock.knowledgeGap.findMany.mockResolvedValue([]);
    prismaMock.handoverDocument.findFirst.mockResolvedValue(null);
    prismaMock.handoverDocument.create.mockResolvedValue({
      id: 'doc-1',
      projectId: PROJECT_ID,
      title: 'Atlas Checkout Handover Guide',
      status: 'DRAFT',
      markdown: '# Atlas Checkout — Handover Document',
    });

    const res = await fetch(`${baseUrl}/api/v1/ai/interviews/int-1/answer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ questionId: 'q-1', answerText: 'Using Vitest mocks.' }),
    });
    const body = (await res.json()) as {
      success: boolean;
      data: { progress: { answered: number; total: number; percent: number }; handoverDocument: { id: string } };
    };

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.progress).toEqual({ answered: 1, total: 1, percent: 100 });
    expect(body.data.handoverDocument.id).toBe('doc-1');
  });

  it('resets approval metadata atomically when answering a question updates an APPROVED document', async () => {
    const initialInterview = {
      id: 'int-1',
      projectId: PROJECT_ID,
      status: 'IN_PROGRESS',
      questions: [
        { id: 'q-1', interviewId: 'int-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: null, isAnswered: false },
      ],
    };
    const updatedInterview = {
      ...initialInterview,
      status: 'COMPLETED',
      questions: [
        { id: 'q-1', interviewId: 'int-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: 'Updated answer.', isAnswered: true },
      ],
    };

    aiServiceMock.getInterviewWithQuestions
      .mockResolvedValueOnce(initialInterview)
      .mockResolvedValueOnce(updatedInterview);
    aiServiceMock.answerInterviewQuestion.mockResolvedValue(updatedInterview.questions[0]);
    prismaMock.interview.update.mockResolvedValue({});
    prismaMock.project.findUnique.mockResolvedValue({ name: 'Atlas Checkout', description: 'Checkout service' });
    prismaMock.knowledgeGap.findMany.mockResolvedValue([]);
    prismaMock.handoverDocument.findFirst.mockResolvedValue({
      id: 'doc-approved',
      projectId: PROJECT_ID,
      status: 'APPROVED',
      approvedBy: 'mgr-1',
      approvedAt: new Date('2026-12-30T00:00:00Z'),
    });
    prismaMock.handoverDocument.update.mockResolvedValue({
      id: 'doc-approved',
      projectId: PROJECT_ID,
      status: 'DRAFT',
      approvedBy: null,
      approvedAt: null,
    });

    const res = await fetch(`${baseUrl}/api/v1/ai/interviews/int-1/answer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ questionId: 'q-1', answerText: 'Updated answer.' }),
    });

    expect(res.status).toBe(200);
    expect(prismaMock.handoverDocument.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'doc-approved' },
      data: expect.objectContaining({
        status: 'DRAFT',
        approvedBy: null,
        approvedAt: null,
        reviewedBy: null,
        reviewedAt: null,
        reviewFeedback: null,
      }),
    }));
  });

  it('returns the handover summary with live markdown preview', async () => {
    prismaMock.project.findUnique.mockResolvedValue({
      id: PROJECT_ID,
      name: 'Atlas Checkout',
      description: 'Checkout service',
      status: 'ACTIVE',
      repositoryUrl: null,
      language: 'TypeScript',
      framework: 'Express',
    });
    prismaMock.knowledgeGap.findMany.mockResolvedValue([
      { id: 'gap-1', title: 'Missing tests', description: 'No tests', category: 'TESTING', severity: 'HIGH', status: 'IN_PROGRESS' },
    ]);
    prismaMock.interview.findFirst.mockResolvedValue({
      id: 'int-1',
      projectId: PROJECT_ID,
      status: 'IN_PROGRESS',
      questions: [
        { id: 'q-1', order: 1, category: 'TESTING', question: 'How are retries tested?', answer: 'With Vitest.', isAnswered: true },
      ],
    });
    prismaMock.handoverDocument.findFirst.mockResolvedValue(null);

    const res = await fetch(`${baseUrl}/api/v1/ai/projects/${PROJECT_ID}/summary`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as {
      success: boolean;
      data: { markdownPreview: string; transcript: unknown[]; knowledgeGaps: unknown[] };
    };

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.knowledgeGaps).toHaveLength(1);
    expect(body.data.transcript).toHaveLength(1);
    expect(body.data.markdownPreview).toContain('Atlas Checkout — Handover Document');
    expect(body.data.markdownPreview).toContain('With Vitest.');
  });
});
