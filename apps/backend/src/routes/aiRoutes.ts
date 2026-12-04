/**
 * AI Handover Routes
 * Exposes the AI handover pipeline, interview answer submission, and live summary preview
 */

import { Router } from 'express';
import {
  startHandoverPipeline,
  submitInterviewAnswer,
  getHandoverSummary,
} from '../controllers/aiController';
import { validate } from '../middleware/validation';
import { requireAuth } from '../middleware/auth';
import {
  startHandoverSchema,
  submitAnswerSchema,
  handoverSummarySchema,
} from '../validators/aiValidator';

const router = Router();

router.use(requireAuth);

/**
 * @route POST /api/v1/ai/handover/start
 * @description Run context ingestion, knowledge gap detection, and initial interview generation
 * @access Private
 */
router.post(
  '/handover/start',
  validate(startHandoverSchema),
  startHandoverPipeline
);

/**
 * @route POST /api/v1/ai/interviews/:interviewId/answer
 * @description Submit a developer's answer to an InterviewQuestion and refresh the handover draft
 * @access Private
 */
router.post(
  '/interviews/:interviewId/answer',
  validate(submitAnswerSchema),
  submitInterviewAnswer
);

/**
 * @route GET /api/v1/ai/projects/:projectId/summary
 * @description Fetch project gaps, interview transcript, and generated HandoverDocument preview
 * @access Private
 */
router.get(
  '/projects/:projectId/summary',
  validate(handoverSummarySchema),
  getHandoverSummary
);

export default router;
