/**
 * AI Handover Pipeline Validation Schemas (Zod)
 */

import { z } from 'zod';

/**
 * Schema for POST /api/v1/ai/handover/start
 * Triggers context ingestion -> knowledge gap detection -> initial interview generation.
 */
export const startHandoverSchema = z.object({
  body: z
    .object({
      projectId: z.string().cuid('Invalid project ID'),
      repoOwner: z.string().trim().min(1, 'repoOwner cannot be empty').max(100).optional(),
      repoName: z.string().trim().min(1, 'repoName cannot be empty').max(100).optional(),
      branch: z.string().trim().min(1).max(255).optional(),
      useMock: z.boolean().optional().default(false),
      heuristicsOnly: z.boolean().optional().default(false),
      replaceExistingGaps: z.boolean().optional().default(true),
      maxFiles: z.coerce.number().int().positive().max(100).optional(),
      maxQuestions: z.coerce.number().int().positive().max(20).optional(),
      interviewType: z
        .enum([
          'KNOWLEDGE_TRANSFER',
          'ARCHITECTURE_WALKTHROUGH',
          'CODE_REVIEW',
          'ONBOARDING',
          'EXIT_INTERVIEW',
        ])
        .optional(),
    })
    .refine((data) => Boolean(data.repoOwner) === Boolean(data.repoName), {
      message: 'repoOwner and repoName must be provided together',
      path: ['repoOwner'],
    }),
});

/**
 * Schema for POST /api/v1/ai/interviews/:interviewId/answer
 * Submits a developer's answer to an InterviewQuestion.
 */
export const submitAnswerSchema = z.object({
  params: z.object({
    interviewId: z.string().min(1, 'Interview ID is required'),
  }),
  body: z.object({
    questionId: z.string().min(1, 'Question ID is required'),
    answerText: z.string().trim().min(1, 'Answer text is required').max(10000),
    updateHandoverDraft: z.boolean().optional().default(true),
  }),
});

/**
 * Schema for GET /api/v1/ai/projects/:projectId/summary
 * Fetches gaps, interview transcript, and generated HandoverDocument for preview.
 */
export const handoverSummarySchema = z.object({
  params: z.object({
    projectId: z.string().cuid('Invalid project ID'),
  }),
});

/**
 * Schema for POST /api/v1/ai/documents/:documentId/submit-review
 */
export const submitDocumentReviewSchema = z.object({
  params: z.object({
    documentId: z.string().min(1, 'Document ID is required'),
  }),
  body: z.object({
    expectedUpdatedAt: z.string().datetime().optional(),
  }).optional(),
});

/**
 * Schema for POST /api/v1/ai/documents/:documentId/review
 */
export const reviewDocumentSchema = z.object({
  params: z.object({
    documentId: z.string().min(1, 'Document ID is required'),
  }),
  body: z.object({
    decision: z.enum(['APPROVE', 'REQUEST_CHANGES']),
    feedback: z.string().trim().max(5000).optional(),
    expectedUpdatedAt: z.string().datetime().optional(),
  }).refine(
    (data) => data.decision !== 'REQUEST_CHANGES' || Boolean(data.feedback && data.feedback.trim().length > 0),
    {
      message: 'Feedback is required when requesting changes',
      path: ['feedback'],
    }
  ),
});

// Type inference helpers
export type StartHandoverInput = z.infer<typeof startHandoverSchema>['body'];
export type SubmitAnswerParams = z.infer<typeof submitAnswerSchema>['params'];
export type SubmitAnswerInput = z.infer<typeof submitAnswerSchema>['body'];
export type HandoverSummaryParams = z.infer<typeof handoverSummarySchema>['params'];
export type SubmitDocumentReviewInput = z.infer<typeof submitDocumentReviewSchema>['body'];
export type ReviewDocumentInput = z.infer<typeof reviewDocumentSchema>['body'];
