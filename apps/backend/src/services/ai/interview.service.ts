/**
 * Interview Generation Service
 *
 * Turns detected KnowledgeGap records into an Interview with a first batch of
 * InterviewQuestion records for the departing developer. Uses the Vercel AI
 * SDK when an LLM is configured, with template-based fallback questions.
 */

import { generateObject } from 'ai';
import { z } from 'zod';
import type { Interview, InterviewQuestion, KnowledgeGap } from '@prisma/client';
import { prisma } from '../../prisma/client';
import { logger } from '../../utils/logger';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { requireProjectAccess } from '../projectAuthorization';
import { listOpenKnowledgeGaps } from './gapDetection.service';
import { getChatModel, isLlmConfigured } from './llm';

// ---------------------------------------------------------------------------
// Schema (mirrors InterviewQuestion.category in prisma/schema.prisma)
// ---------------------------------------------------------------------------

export const QUESTION_CATEGORIES = [
  'ARCHITECTURE',
  'MODULES',
  'DEPENDENCIES',
  'DEPLOYMENT',
  'TESTING',
  'SECURITY',
  'BUSINESS_LOGIC',
  'TEAM_PROCESS',
  'TRIBAL_KNOWLEDGE',
  'GOTCHAS',
  'OTHER',
] as const;

type QuestionCategory = (typeof QUESTION_CATEGORIES)[number];

export const generatedQuestionSchema = z.object({
  gapId: z.string(),
  question: z.string().min(10),
  category: z.enum(QUESTION_CATEGORIES),
});

export const questionBatchSchema = z.object({
  questions: z.array(generatedQuestionSchema).min(1).max(20),
});

export type GeneratedQuestion = z.infer<typeof generatedQuestionSchema>;

export interface GenerateInitialInterviewInput {
  projectId: string;
  /** User who requested the interview (authorization). */
  requestedById: string;
  /** Departing developer being interviewed; defaults to the requester. */
  intervieweeId?: string;
  maxQuestions?: number;
  type?: 'KNOWLEDGE_TRANSFER' | 'ARCHITECTURE_WALKTHROUGH' | 'CODE_REVIEW' | 'ONBOARDING' | 'EXIT_INTERVIEW';
}

export type InterviewWithQuestions = Interview & { questions: InterviewQuestion[] };

// ---------------------------------------------------------------------------
// Gap -> question mapping
// ---------------------------------------------------------------------------

const GAP_TO_QUESTION_CATEGORY: Record<string, QuestionCategory> = {
  ARCHITECTURE: 'ARCHITECTURE',
  DOCUMENTATION: 'TRIBAL_KNOWLEDGE',
  TESTING: 'TESTING',
  DEPLOYMENT: 'DEPLOYMENT',
  SECURITY: 'SECURITY',
  PERFORMANCE: 'GOTCHAS',
  BUSINESS_LOGIC: 'BUSINESS_LOGIC',
  INTEGRATION: 'DEPENDENCIES',
  OTHER: 'OTHER',
};

const parseFilePaths = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
};

/** Deterministic fallback questions (no LLM required). */
export function buildTemplateQuestions(gaps: KnowledgeGap[]): GeneratedQuestion[] {
  return gaps.map((gap) => {
    const files = parseFilePaths(gap.filePaths);
    const fileHint = files.length ? ` (see ${files.slice(0, 3).join(', ')})` : '';
    return {
      gapId: gap.id,
      category: GAP_TO_QUESTION_CATEGORY[gap.category] ?? 'OTHER',
      question: `Regarding "${gap.title}"${fileHint}: ${gap.description} What context, decisions or gotchas should your successor know here?`,
    };
  });
}

async function generateWithLlm(gaps: KnowledgeGap[], maxQuestions: number): Promise<GeneratedQuestion[]> {
  const gapList = gaps
    .map((gap) => `- id=${gap.id} [${gap.severity}/${gap.category}] ${gap.title}: ${gap.description} files=${parseFilePaths(gap.filePaths).join(', ') || 'n/a'}`)
    .join('\n');

  const { object } = await generateObject({
    model: getChatModel(),
    schema: questionBatchSchema,
    system:
      'You interview a departing developer to capture handover knowledge. Ask open, specific, ' +
      'non-leading questions that a successor would need answered. One or two questions per gap; ' +
      'prioritise CRITICAL and HIGH severity gaps. Use the exact gap id provided.',
    prompt: `Generate at most ${maxQuestions} interview questions for these knowledge gaps:\n${gapList}`,
    temperature: 0.3,
  });

  const validIds = new Set(gaps.map((gap) => gap.id));
  return object.questions.filter((q) => validIds.has(q.gapId)).slice(0, maxQuestions);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create an Interview and its first batch of InterviewQuestion records
 * from the project's open knowledge gaps.
 */
export async function generateInitialInterview(input: GenerateInitialInterviewInput): Promise<InterviewWithQuestions> {
  const { projectId, requestedById, maxQuestions = 8, type = 'KNOWLEDGE_TRANSFER' } = input;
  const intervieweeId = input.intervieweeId ?? requestedById;

  await requireProjectAccess(projectId, requestedById, ['OWNER', 'MEMBER']);

  const gaps = (await listOpenKnowledgeGaps(projectId, requestedById)).slice(0, maxQuestions);
  if (!gaps.length) {
    throw new BadRequestError('No open knowledge gaps found. Run gap detection first.');
  }

  let questions: GeneratedQuestion[] = [];
  if (isLlmConfigured()) {
    try {
      questions = await generateWithLlm(gaps, maxQuestions);
    } catch (error) {
      logger.error('LLM question generation failed; using templates', {
        projectId,
        errorType: error instanceof Error ? error.name : 'Unknown',
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }
  if (!questions.length) {
    questions = buildTemplateQuestions(gaps).slice(0, maxQuestions);
  }

  const interview = await prisma.$transaction(async (tx) => {
    const created = await tx.interview.create({
      data: {
        projectId,
        intervieweeId,
        interviewerId: 'AI',
        status: 'SCHEDULED',
        type,
        summary: `AI-generated handover interview covering ${gaps.length} knowledge gap(s).`,
        transcript: JSON.stringify([]),
      },
    });

    await tx.interviewQuestion.createMany({
      data: questions.map((q, index) => ({
        interviewId: created.id,
        question: q.question,
        category: q.category,
        order: index + 1,
      })),
    });

    // Gaps covered by this interview are now being worked on.
    await tx.knowledgeGap.updateMany({
      where: { id: { in: [...new Set(questions.map((q) => q.gapId))] }, status: 'IDENTIFIED' },
      data: { status: 'IN_PROGRESS' },
    });

    return tx.interview.findUniqueOrThrow({
      where: { id: created.id },
      include: { questions: { orderBy: { order: 'asc' } } },
    });
  });

  logger.info('Initial interview generated', { projectId, interviewId: interview.id, questions: interview.questions.length });
  return interview;
}

/** Fetch an interview with its ordered questions (authorized via its project). */
export async function getInterviewWithQuestions(interviewId: string, userId: string): Promise<InterviewWithQuestions> {
  const interview = await prisma.interview.findUnique({
    where: { id: interviewId },
    include: { questions: { orderBy: { order: 'asc' } } },
  });
  if (!interview) throw new NotFoundError('Interview', interviewId);
  await requireProjectAccess(interview.projectId, userId, ['OWNER', 'MEMBER', 'VIEWER']);
  return interview;
}

/** Record an answer and move the interview to IN_PROGRESS / COMPLETED. */
export async function answerInterviewQuestion(questionId: string, answer: string, userId: string): Promise<InterviewQuestion> {
  const question = await prisma.interviewQuestion.findUnique({
    where: { id: questionId },
    include: { interview: { select: { id: true, projectId: true, startedAt: true } } },
  });
  if (!question) throw new NotFoundError('InterviewQuestion', questionId);
  await requireProjectAccess(question.interview.projectId, userId, ['OWNER', 'MEMBER']);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.interviewQuestion.update({
      where: { id: questionId },
      data: { answer, isAnswered: true },
    });

    const remaining = await tx.interviewQuestion.count({
      where: { interviewId: question.interviewId, isAnswered: false },
    });

    await tx.interview.update({
      where: { id: question.interviewId },
      data: {
        status: remaining === 0 ? 'COMPLETED' : 'IN_PROGRESS',
        startedAt: question.interview.startedAt ?? new Date(),
        ...(remaining === 0 ? { completedAt: new Date() } : {}),
      },
    });

    return updated;
  });
}
