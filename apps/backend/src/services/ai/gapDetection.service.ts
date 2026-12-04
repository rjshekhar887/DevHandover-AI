/**
 * Knowledge Gap Detection Service
 *
 * Analyzes a RepositoryContext and persists KnowledgeGap records.
 * Uses the Vercel AI SDK (`generateObject`) with a Zod schema when an LLM is
 * configured, and falls back to deterministic heuristics otherwise so the
 * demo flow never hard-fails.
 */

import { generateObject } from 'ai';
import { z } from 'zod';
import type { KnowledgeGap } from '@prisma/client';
import { prisma } from '../../prisma/client';
import { logger } from '../../utils/logger';
import { requireProjectAccess } from '../projectAuthorization';
import { buildPromptPacket, type RepositoryContext } from './ingestion.service';
import { getChatModel, isLlmConfigured } from './llm';

// ---------------------------------------------------------------------------
// Schema (mirrors KnowledgeGap columns in prisma/schema.prisma)
// ---------------------------------------------------------------------------

export const GAP_CATEGORIES = [
  'ARCHITECTURE',
  'DOCUMENTATION',
  'TESTING',
  'DEPLOYMENT',
  'SECURITY',
  'PERFORMANCE',
  'BUSINESS_LOGIC',
  'INTEGRATION',
  'OTHER',
] as const;

export const GAP_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export const detectedGapSchema = z.object({
  title: z.string().min(3).max(160),
  description: z.string().min(10),
  category: z.enum(GAP_CATEGORIES),
  severity: z.enum(GAP_SEVERITIES),
  module: z.string().nullable(),
  filePaths: z.array(z.string()),
});

export const gapDetectionResultSchema = z.object({
  gaps: z.array(detectedGapSchema).max(15),
});

export type DetectedGap = z.infer<typeof detectedGapSchema>;

export interface DetectKnowledgeGapsOptions {
  /** Remove previously IDENTIFIED gaps for the project before inserting new ones. */
  replaceExisting?: boolean;
  /** Force heuristic mode even if an LLM is configured. */
  heuristicsOnly?: boolean;
}

export interface GapDetectionResult {
  mode: 'LLM' | 'HEURISTIC';
  gaps: KnowledgeGap[];
}

// ---------------------------------------------------------------------------
// LLM detection
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = `You are a senior engineer preparing a project handover.
Identify knowledge gaps: tribal knowledge, undocumented decisions, risky or unexplained code,
missing tests/docs/deployment info that a successor would need to ask the departing developer about.
Only cite file paths that appear in the supplied context. Be specific and concise.`;

async function detectWithLlm(context: RepositoryContext): Promise<DetectedGap[]> {
  const { object } = await generateObject({
    model: getChatModel(),
    schema: gapDetectionResultSchema,
    system: SYSTEM_PROMPT,
    prompt: `Analyze this repository context and return up to 10 knowledge gaps.\n\n${buildPromptPacket(context)}`,
    temperature: 0.2,
  });
  return object.gaps;
}

// ---------------------------------------------------------------------------
// Heuristic detection (no LLM required)
// ---------------------------------------------------------------------------

export function detectWithHeuristics(context: RepositoryContext): DetectedGap[] {
  const gaps: DetectedGap[] = [];
  const paths = context.allPaths.map((p) => p.toLowerCase());
  const has = (pattern: RegExp) => paths.some((p) => pattern.test(p));

  if (!has(/(^|\/)readme(\.md)?$/)) {
    gaps.push({
      title: 'Missing project README',
      description: 'No README was found. Purpose, setup and run instructions live only in the owner\'s head.',
      category: 'DOCUMENTATION',
      severity: 'HIGH',
      module: null,
      filePaths: [],
    });
  }

  if (!has(/(\.test\.|\.spec\.|__tests__|(^|\/)tests?\/)/)) {
    gaps.push({
      title: 'No automated tests detected',
      description: 'There are no test files, so expected behaviour and edge cases are undocumented.',
      category: 'TESTING',
      severity: 'HIGH',
      module: null,
      filePaths: [],
    });
  }

  if (!has(/(^|\/)(dockerfile|docker-compose\.ya?ml)$|^\.github\/workflows\//)) {
    gaps.push({
      title: 'Deployment process is undocumented',
      description: 'No Dockerfile or CI workflow found. How this project is built and deployed must be captured.',
      category: 'DEPLOYMENT',
      severity: 'MEDIUM',
      module: null,
      filePaths: [],
    });
  }

  // Flag TODO / FIXME / HACK markers in fetched source as tribal-knowledge hotspots.
  for (const file of context.files) {
    const markers = file.content.match(/\/\/\s*(TODO|FIXME|HACK|XXX)[^\n]*/gi);
    if (!markers?.length) continue;
    const isSecurity = /auth|secret|token|signature|webhook|password/i.test(markers.join(' ') + file.path);
    gaps.push({
      title: `Unresolved notes in ${file.path}`,
      description: `Found ${markers.length} marker(s), e.g. "${markers[0].trim().slice(0, 140)}". The intent behind these needs to be explained.`,
      category: isSecurity ? 'SECURITY' : 'BUSINESS_LOGIC',
      severity: isSecurity ? 'CRITICAL' : 'MEDIUM',
      module: file.path.split('/').slice(0, -1).join('/') || null,
      filePaths: [file.path],
    });
  }

  if (has(/\.env\.example$/) || context.files.some((f) => /process\.env\./.test(f.content))) {
    gaps.push({
      title: 'Environment configuration ownership',
      description: 'The project depends on environment variables. Where production values live and who owns them is unclear.',
      category: 'INTEGRATION',
      severity: 'MEDIUM',
      module: null,
      filePaths: context.files.filter((f) => /process\.env\./.test(f.content)).map((f) => f.path).slice(0, 5),
    });
  }

  return gaps.slice(0, 10);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Detect knowledge gaps for a project and persist them as KnowledgeGap rows.
 */
export async function detectKnowledgeGaps(
  context: RepositoryContext,
  userId: string,
  options: DetectKnowledgeGapsOptions = {}
): Promise<GapDetectionResult> {
  await requireProjectAccess(context.projectId, userId, ['OWNER', 'MEMBER']);

  let mode: GapDetectionResult['mode'] = 'HEURISTIC';
  let detected: DetectedGap[];

  if (!options.heuristicsOnly && isLlmConfigured()) {
    try {
      detected = await detectWithLlm(context);
      mode = 'LLM';
    } catch (error) {
      logger.error('LLM gap detection failed; falling back to heuristics', {
        projectId: context.projectId,
        errorType: error instanceof Error ? error.name : 'Unknown',
        message: error instanceof Error ? error.message : undefined,
      });
      detected = detectWithHeuristics(context);
    }
  } else {
    detected = detectWithHeuristics(context);
  }

  // Ground file references: drop any path the model invented.
  const knownPaths = new Set(context.allPaths);
  const grounded = detected.map((gap) => ({
    ...gap,
    filePaths: gap.filePaths.filter((path) => knownPaths.has(path)),
  }));

  const gaps = await prisma.$transaction(async (tx) => {
    if (options.replaceExisting) {
      await tx.knowledgeGap.deleteMany({
        where: { projectId: context.projectId, status: 'IDENTIFIED' },
      });
    }

    const created: KnowledgeGap[] = [];
    for (const gap of grounded) {
      created.push(
        await tx.knowledgeGap.create({
          data: {
            projectId: context.projectId,
            title: gap.title,
            description: gap.description,
            category: gap.category,
            severity: gap.severity,
            module: gap.module,
            filePaths: JSON.stringify(gap.filePaths),
            status: 'IDENTIFIED',
          },
        })
      );
    }
    return created;
  });

  logger.info('Knowledge gaps detected', { projectId: context.projectId, mode, count: gaps.length });
  return { mode, gaps };
}

const SEVERITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** List a project's open gaps, most severe first. */
export async function listOpenKnowledgeGaps(projectId: string, userId: string): Promise<KnowledgeGap[]> {
  await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER', 'VIEWER']);
  const gaps = await prisma.knowledgeGap.findMany({
    where: { projectId, status: { in: ['IDENTIFIED', 'IN_PROGRESS'] } },
    orderBy: { createdAt: 'asc' },
  });
  return gaps.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9));
}
