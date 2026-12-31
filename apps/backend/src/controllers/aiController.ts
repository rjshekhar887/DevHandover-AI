/**
 * AI Handover Controller
 * Exposes the AI handover pipeline (ingestion -> gap detection -> interview -> handover draft)
 */

import { Request, Response } from 'express';
import type { HandoverDocument, KnowledgeGap } from '@prisma/client';
import { prisma } from '../prisma/client';
import { asyncHandler } from '../middleware/errorHandler';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { withConcurrencyLock } from '../utils/concurrency';
import { requireProjectAccess } from '../services/projectAuthorization';
import {
  answerInterviewQuestion,
  buildMockContext,
  detectKnowledgeGaps,
  generateInitialInterview,
  getDemoContext,
  getInterviewWithQuestions,
  loadProjectContext,
  type InterviewWithQuestions,
  type RepositoryContext,
} from '../services/ai';
import type {
  ReviewDocumentInput,
  StartHandoverInput,
  SubmitAnswerInput,
  SubmitDocumentReviewInput,
} from '../validators/aiValidator';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TranscriptEntry {
  questionId: string;
  order: number;
  category: string;
  question: string;
  answer: string | null;
  isAnswered: boolean;
}

function buildTranscript(interview: InterviewWithQuestions | null): TranscriptEntry[] {
  if (!interview) return [];
  return interview.questions.map((q) => ({
    questionId: q.id,
    order: q.order,
    category: q.category,
    question: q.question,
    answer: q.answer,
    isAnswered: q.isAnswered,
  }));
}

function renderHandoverMarkdown(
  projectName: string,
  projectDescription: string | null,
  gaps: KnowledgeGap[],
  interview: InterviewWithQuestions | null
): string {
  const lines: string[] = [
    `# ${projectName} — Handover Document`,
    '',
    projectDescription ? `> ${projectDescription}` : '> AI-assisted developer knowledge handover draft.',
    '',
    '## Detected Knowledge Gaps',
    '',
  ];

  if (gaps.length === 0) {
    lines.push('_No knowledge gaps detected yet._', '');
  } else {
    for (const gap of gaps) {
      lines.push(`- **[${gap.severity}] (${gap.category}) ${gap.title}** — ${gap.description} _(${gap.status})_`);
    }
    lines.push('');
  }

  lines.push('## Handover Interview Q&A', '');

  const questions = interview?.questions ?? [];
  if (questions.length === 0) {
    lines.push('_No interview questions generated yet._', '');
  } else {
    for (const q of questions) {
      lines.push(`### Q${q.order}. [${q.category}] ${q.question}`, '');
      lines.push(q.isAnswered && q.answer ? q.answer : '_Awaiting developer response._', '');
    }
  }

  return lines.join('\n').trim();
}

async function upsertHandoverDraft(
  projectId: string,
  authorId: string,
  interview: InterviewWithQuestions
): Promise<HandoverDocument> {
  const [project, gaps, existingDoc] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, description: true },
    }),
    prisma.knowledgeGap.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.handoverDocument.findFirst({
      where: { projectId },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);

  const projectName = project?.name ?? 'Project';
  const transcript = buildTranscript(interview);
  const markdown = renderHandoverMarkdown(projectName, project?.description ?? null, gaps, interview);
  const content = JSON.stringify({
    projectName,
    interviewId: interview.id,
    interviewStatus: interview.status,
    knowledgeGaps: gaps.map((g) => ({
      id: g.id,
      title: g.title,
      category: g.category,
      severity: g.severity,
      status: g.status,
    })),
    transcript,
    updatedAt: new Date().toISOString(),
  });

  if (existingDoc) {
    // Atomically reset approval/review metadata whenever handover content changes
    // so edited or regenerated content can never stay marked APPROVED or IN_REVIEW.
    return prisma.handoverDocument.update({
      where: { id: existingDoc.id },
      data: {
        content,
        markdown,
        generatedBy: 'AI_ASSISTED',
        status: 'DRAFT',
        approvedBy: null,
        approvedAt: null,
        reviewedBy: null,
        reviewedAt: null,
        reviewFeedback: null,
      },
    });
  }

  return prisma.handoverDocument.create({
    data: {
      projectId,
      authorId,
      title: `${projectName} Handover Guide`,
      status: 'DRAFT',
      generatedBy: 'AI_ASSISTED',
      content,
      markdown,
    },
  });
}

// ---------------------------------------------------------------------------
// Controllers
// ---------------------------------------------------------------------------

/**
 * POST /api/v1/ai/handover/start
 * Runs context ingestion -> gap detection -> initial interview generation sequentially.
 */
export const startHandoverPipeline = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const {
    projectId,
    repoOwner,
    repoName,
    branch,
    useMock = false,
    heuristicsOnly = false,
    replaceExistingGaps = true,
    maxFiles,
    maxQuestions,
    interviewType,
  } = req.body as StartHandoverInput;

  const payload = await withConcurrencyLock(
    `handover:${projectId}`,
    'A handover pipeline is already running for this project. Please wait for it to finish.',
    async (lock) => {
      // 1. Context ingestion
      let context: RepositoryContext;
      if (useMock) {
        await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER']);
        context = buildMockContext(projectId);
      } else if (repoOwner && repoName) {
        context = await getDemoContext({
          projectId,
          userId,
          owner: repoOwner,
          repo: repoName,
          branch,
          maxFiles,
          persist: true,
        });
      } else {
        try {
          context = await loadProjectContext(projectId, userId);
        } catch (error) {
          if (error instanceof NotFoundError || error instanceof BadRequestError) {
            throw new BadRequestError(
              'No ingested repository context found for this project. Provide repoOwner and repoName, ingest a repository first, or set useMock: true.'
            );
          }
          throw error;
        }
      }

      // Fencing check before mutating gaps/interviews
      await lock.assertStillOwned();

      // 2. Knowledge gap detection
      const gapResult = await detectKnowledgeGaps(context, userId, {
        replaceExisting: replaceExistingGaps,
        heuristicsOnly,
      });

      // Fencing check before creating interview questions
      await lock.assertStillOwned();

      // 3. Initial interview question generation
      const interview = await generateInitialInterview({
        projectId,
        requestedById: userId,
        maxQuestions,
        type: interviewType,
      });

      return {
        projectId,
        context: {
          source: context.source,
          repository: context.repository,
          fileCount: context.files.length,
          totalPaths: context.allPaths.length,
          ingestedAt: context.ingestedAt,
        },
        gapDetectionMode: gapResult.mode,
        knowledgeGaps: gapResult.gaps,
        interview,
      };
    }
  );

  res.status(201).json({
    success: true,
    data: payload,
  });
});

/**
 * POST /api/v1/ai/interviews/:interviewId/answer
 * Saves the developer's answer, updates the interview transcript, and refreshes the HandoverDocument draft.
 */
export const submitInterviewAnswer = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const { interviewId } = req.params;
  const {
    questionId,
    answerText,
    updateHandoverDraft = true,
  } = req.body as SubmitAnswerInput;

  const existingInterview = await getInterviewWithQuestions(interviewId, userId);
  const belongsToInterview = existingInterview.questions.some((q) => q.id === questionId);
  if (!belongsToInterview) {
    throw new NotFoundError('InterviewQuestion', questionId);
  }

  const updatedQuestion = await answerInterviewQuestion(questionId, answerText, userId);
  const refreshedInterview = await getInterviewWithQuestions(interviewId, userId);

  const transcript = buildTranscript(refreshedInterview);
  await prisma.interview.update({
    where: { id: interviewId },
    data: { transcript: JSON.stringify(transcript) },
  });

  let handoverDocument: HandoverDocument | null = null;
  if (updateHandoverDraft) {
    handoverDocument = await upsertHandoverDraft(refreshedInterview.projectId, userId, refreshedInterview);
  }

  const answered = refreshedInterview.questions.filter((q) => q.isAnswered).length;
  const total = refreshedInterview.questions.length;

  res.json({
    success: true,
    data: {
      question: updatedQuestion,
      interview: {
        ...refreshedInterview,
        transcript: JSON.stringify(transcript),
      },
      transcript,
      progress: {
        answered,
        total,
        percent: total > 0 ? Math.round((answered / total) * 100) : 0,
      },
      handoverDocument,
    },
  });
});

/**
 * GET /api/v1/ai/projects/:projectId/summary
 * Fetches the project's gaps, latest interview transcript, and HandoverDocument for live Markdown preview.
 */
export const getHandoverSummary = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const { projectId } = req.params;

  const access = await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER', 'VIEWER']);

  const [project, knowledgeGaps, latestInterview, handoverDocument] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        repositoryUrl: true,
        language: true,
        framework: true,
      },
    }),
    prisma.knowledgeGap.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.interview.findFirst({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      include: { questions: { orderBy: { order: 'asc' } } },
    }),
    prisma.handoverDocument.findFirst({
      where: { projectId },
      orderBy: { updatedAt: 'desc' },
      include: {
        evidence: true,
        approver: { select: { id: true, name: true, email: true } },
        reviewer: { select: { id: true, name: true, email: true } },
      },
    }),
  ]);

  if (!project) {
    throw new NotFoundError('Project', projectId);
  }

  const transcript = buildTranscript(latestInterview);
  const markdownPreview =
    handoverDocument?.markdown ||
    renderHandoverMarkdown(project.name, project.description, knowledgeGaps, latestInterview);

  res.json({
    success: true,
    data: {
      project,
      currentUserRole: access.role,
      knowledgeGaps,
      interview: latestInterview,
      transcript,
      handoverDocument,
      markdownPreview,
    },
  });
});

const documentReviewInclude = {
  evidence: true,
  approver: { select: { id: true, name: true, email: true } },
  reviewer: { select: { id: true, name: true, email: true } },
};

/**
 * POST /api/v1/ai/documents/:documentId/submit-review
 * Moves a DRAFT handover document to IN_REVIEW (allowed for project OWNER or MEMBER).
 */
export const submitDocumentForReview = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const { documentId } = req.params;
  const { expectedUpdatedAt } = (req.body || {}) as NonNullable<SubmitDocumentReviewInput>;

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.handoverDocument.findUnique({
      where: { id: documentId },
      select: { id: true, projectId: true, status: true, updatedAt: true },
    });
    if (!existing) {
      throw new NotFoundError('HandoverDocument', documentId);
    }

    await requireProjectAccess(existing.projectId, userId, ['OWNER', 'MEMBER'], tx);

    if (existing.status !== 'DRAFT') {
      throw new ConflictError(`Only DRAFT documents can be submitted for review (current status: ${existing.status})`);
    }
    if (expectedUpdatedAt && existing.updatedAt.toISOString() !== new Date(expectedUpdatedAt).toISOString()) {
      throw new ConflictError('Document was updated by someone else; refresh and try again');
    }

    const result = await tx.handoverDocument.updateMany({
      where: {
        id: documentId,
        status: 'DRAFT',
        updatedAt: existing.updatedAt,
      },
      data: {
        status: 'IN_REVIEW',
      },
    });
    if (result.count !== 1) {
      throw new ConflictError('Document status changed concurrently; refresh and try again');
    }

    return tx.handoverDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: documentReviewInclude,
    });
  });

  res.json({
    success: true,
    data: { handoverDocument: updated },
  });
});

/**
 * POST /api/v1/ai/documents/:documentId/review
 * Manager approval decision (OWNER role only: project owner or workspace OWNER/ADMIN).
 * Valid transitions:
 *   - IN_REVIEW -> APPROVED (decision: 'APPROVE')
 *   - IN_REVIEW -> DRAFT    (decision: 'REQUEST_CHANGES', requires feedback)
 */
export const reviewHandoverDocument = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.id;
  const { documentId } = req.params;
  const { decision, feedback, expectedUpdatedAt } = req.body as ReviewDocumentInput;

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.handoverDocument.findUnique({
      where: { id: documentId },
      select: { id: true, projectId: true, status: true, updatedAt: true },
    });
    if (!existing) {
      throw new NotFoundError('HandoverDocument', documentId);
    }

    // Only managers (project OWNER or workspace OWNER/ADMIN) may approve or request changes.
    await requireProjectAccess(existing.projectId, userId, ['OWNER'], tx);

    if (existing.status !== 'IN_REVIEW') {
      throw new ConflictError(`Only IN_REVIEW documents can be reviewed (current status: ${existing.status})`);
    }
    if (expectedUpdatedAt && existing.updatedAt.toISOString() !== new Date(expectedUpdatedAt).toISOString()) {
      throw new ConflictError('Document was updated by someone else; refresh and try again');
    }

    const now = new Date();
    const trimmedFeedback = feedback?.trim() || null;
    const isApprove = decision === 'APPROVE';

    const result = await tx.handoverDocument.updateMany({
      where: {
        id: documentId,
        status: 'IN_REVIEW',
        updatedAt: existing.updatedAt,
      },
      data: isApprove
        ? {
            status: 'APPROVED',
            approvedBy: userId,
            approvedAt: now,
            reviewedBy: userId,
            reviewedAt: now,
            reviewFeedback: trimmedFeedback,
          }
        : {
            status: 'DRAFT',
            approvedBy: null,
            approvedAt: null,
            reviewedBy: userId,
            reviewedAt: now,
            reviewFeedback: trimmedFeedback,
          },
    });
    if (result.count !== 1) {
      throw new ConflictError('Document status changed concurrently; refresh and try again');
    }

    return tx.handoverDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: documentReviewInclude,
    });
  });

  res.json({
    success: true,
    data: { handoverDocument: updated },
  });
});
