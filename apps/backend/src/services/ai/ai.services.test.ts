import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { authzMock, loggerMock } = vi.hoisted(() => ({
  authzMock: {
    requireProjectAccess: vi.fn(),
  },
  loggerMock: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../config', () => ({
  config: { LLM_MODEL: 'gpt-4o', LLM_API_KEY: undefined, GITHUB_PAT: undefined },
}));
vi.mock('../../prisma/client', () => ({
  prisma: {
    gitHubConnection: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  },
}));
vi.mock('../projectAuthorization', () => authzMock);
vi.mock('../../utils/logger', () => ({
  logger: loggerMock,
}));

import { buildMockContext, buildPromptPacket, getDemoContext } from './ingestion.service';
import { detectWithHeuristics } from './gapDetection.service';
import { buildTemplateQuestions } from './interview.service';
import type { KnowledgeGap } from '@prisma/client';

describe('AI orchestration fallbacks', () => {
  const context = buildMockContext('project-1');

  beforeEach(() => {
    vi.clearAllMocks();
    authzMock.requireProjectAccess.mockResolvedValue({
      id: 'project-1',
      ownerId: 'user-1',
      workspaceId: null,
      role: 'OWNER',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a bounded prompt packet from the mock context', () => {
    const packet = buildPromptPacket(context, 2_000);
    expect(packet).toContain('demo-org/payments-service');
    expect(packet.length).toBeLessThanOrEqual(2_500);
  });

  it('detects heuristic gaps including a critical security note', () => {
    const gaps = detectWithHeuristics(context);
    expect(gaps.some((g) => g.category === 'TESTING')).toBe(true);
    expect(gaps.some((g) => g.category === 'SECURITY' && g.severity === 'CRITICAL')).toBe(true);
  });

  it('turns gaps into ordered template questions', () => {
    const gaps = detectWithHeuristics(context).map((g, i) => ({
      id: `gap-${i}`,
      projectId: 'project-1',
      title: g.title,
      description: g.description,
      category: g.category,
      severity: g.severity,
      module: g.module,
      filePaths: JSON.stringify(g.filePaths),
      status: 'IDENTIFIED',
      assigneeId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })) satisfies KnowledgeGap[];

    const questions = buildTemplateQuestions(gaps);
    expect(questions).toHaveLength(gaps.length);
    expect(questions[0].gapId).toBe('gap-0');
  });

  it('fetches public GitHub repos unauthenticated when no token is configured', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 42,
          name: 'DevHandover-AI',
          full_name: 'rjshekhar887/DevHandover-AI',
          html_url: 'https://github.com/rjshekhar887/DevHandover-AI',
          clone_url: 'https://github.com/rjshekhar887/DevHandover-AI.git',
          default_branch: 'main',
          language: 'TypeScript',
          description: 'Public handover repo',
          private: false,
          fork: false,
          size: 120,
          stargazers_count: 5,
          forks_count: 1,
          open_issues_count: 0,
          pushed_at: '2026-01-01T00:00:00Z',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          sha: 'abc',
          truncated: false,
          tree: [{ path: 'README.md', mode: '100644', type: 'blob', sha: '1', url: '' }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: Buffer.from('# DevHandover AI').toString('base64'),
          encoding: 'base64',
          size: 16,
          sha: '1',
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getDemoContext({
      projectId: 'project-1',
      userId: 'user-1',
      owner: 'rjshekhar887',
      repo: 'DevHandover-AI',
      persist: false,
    });

    expect(result.source).toBe('GITHUB_PUBLIC');
    expect(result.repository.fullName).toBe('rjshekhar887/DevHandover-AI');
    expect(result.files).toHaveLength(1);
    const firstCallHeaders = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(firstCallHeaders.Authorization).toBeUndefined();
  });

  it('falls back to mock context with a warning when live GitHub API fails', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      headers: new Headers(),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getDemoContext({
      projectId: 'project-1',
      userId: 'user-1',
      owner: 'private-org',
      repo: 'secret-repo',
      persist: false,
    });

    expect(result.source).toBe('MOCK');
    expect(result.repository.fullName).toBe('demo-org/payments-service');
    expect(loggerMock.warn).toHaveBeenCalledWith(
      'Live GitHub ingestion failed; falling back to mock repository context',
      expect.objectContaining({
        projectId: 'project-1',
        repository: 'private-org/secret-repo',
      })
    );
  });
});
