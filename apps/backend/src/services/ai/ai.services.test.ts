import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config', () => ({
  config: { LLM_MODEL: 'gpt-4o', LLM_API_KEY: undefined, GITHUB_PAT: undefined },
}));
vi.mock('../../prisma/client', () => ({ prisma: {} }));
vi.mock('../../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { buildMockContext, buildPromptPacket } from './ingestion.service';
import { detectWithHeuristics } from './gapDetection.service';
import { buildTemplateQuestions } from './interview.service';
import type { KnowledgeGap } from '@prisma/client';

describe('AI orchestration fallbacks', () => {
  const context = buildMockContext('project-1');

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
});
