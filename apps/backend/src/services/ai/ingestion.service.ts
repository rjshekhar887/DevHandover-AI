/**
 * AI Context Ingestion Service
 *
 * Builds the repository "context packet" consumed by the AI state machine.
 * Uses the authenticated user's own GitHub OAuth token when connected, or
 * unauthenticated requests for public repositories. It can also rebuild context
 * from files already persisted by the main ingestion pipeline, or fall back to
 * a deterministic mock for offline demos.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '../../prisma/client';
import { logger } from '../../utils/logger';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../utils/errors';
import { requireProjectAccess } from '../projectAuthorization';
import {
  fetchFileContent,
  fetchRepository,
  fetchRepositoryTree,
  getGitHubConnection,
} from '../githubService';
import {
  categorizeFile,
  getLanguageFromPath,
  isBinaryContent,
  isTextFile,
  shouldExcludeFile,
} from '../ingestionService';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ContextSource = 'GITHUB_OAUTH' | 'GITHUB_PAT' | 'GITHUB_PUBLIC' | 'DATABASE' | 'MOCK';

export interface ContextFile {
  path: string;
  content: string;
  language: string | null;
  isTest: boolean;
  isConfig: boolean;
  isDocumentation: boolean;
}

export interface RepositoryContext {
  projectId: string;
  source: ContextSource;
  repository: {
    fullName: string;
    defaultBranch: string;
    description: string | null;
    language: string | null;
  };
  /** Every file path seen in the tree (not just the fetched ones). */
  allPaths: string[];
  /** High-signal files with content, used for LLM prompting. */
  files: ContextFile[];
  ingestedAt: Date;
}

export interface IngestGitHubContextInput {
  projectId: string;
  userId: string;
  owner: string;
  repo: string;
  branch?: string;
  /** Max files to fetch content for (keeps demo fast and within rate limits). */
  maxFiles?: number;
  /** Persist Repository + RepositoryFile rows so the rest of the app can reuse them. */
  persist?: boolean;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MAX_FILES = 25;
const MAX_FILE_CHARS = 20_000;
const DEFAULT_PROMPT_BUDGET = 60_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Lower score = more important for handover understanding. */
export function filePriority(path: string): number {
  const lower = path.toLowerCase();
  const name = lower.split('/').pop() || lower;
  if (/^readme(\.md)?$/.test(name) || lower.startsWith('docs/')) return 0;
  if (['package.json', 'schema.prisma', 'docker-compose.yml', 'dockerfile', '.env.example'].includes(name)) return 1;
  if (lower.startsWith('.github/workflows/')) return 1;
  if (/(^|\/)(index|main|app|server)\.(ts|js|py|go)$/.test(lower)) return 2;
  if (/(routes|controllers|services|middleware|config)\//.test(lower)) return 3;
  if (categorizeFile(path).isTest) return 5;
  return 4;
}

function toContextFile(path: string, content: string): ContextFile {
  const { isTest, isConfig, isDocumentation } = categorizeFile(path, content);
  return {
    path,
    content: content.slice(0, MAX_FILE_CHARS),
    language: getLanguageFromPath(path),
    isTest,
    isConfig,
    isDocumentation,
  };
}

/** Serialize the context into a bounded prompt packet for the LLM. */
export function buildPromptPacket(context: RepositoryContext, budget = DEFAULT_PROMPT_BUDGET): string {
  const header = [
    `Repository: ${context.repository.fullName} (branch ${context.repository.defaultBranch})`,
    `Primary language: ${context.repository.language ?? 'unknown'}`,
    `Description: ${context.repository.description ?? 'n/a'}`,
    `File tree (${context.allPaths.length} files):`,
    context.allPaths.slice(0, 400).join('\n'),
  ].join('\n');

  let used = header.length;
  const fileBlocks: string[] = [];
  for (const file of [...context.files].sort((a, b) => filePriority(a.path) - filePriority(b.path))) {
    const remaining = budget - used;
    if (remaining <= 200) break;
    const content = file.content.slice(0, remaining);
    used += content.length;
    fileBlocks.push(`<file path="${file.path}" language="${file.language ?? ''}">\n${content}\n</file>`);
  }

  return `${header}\n\n${fileBlocks.join('\n')}`;
}

// ---------------------------------------------------------------------------
// GitHub (PAT) ingestion
// ---------------------------------------------------------------------------

/**
 * Pull a high-signal slice of a GitHub repository.
 * Uses only the authenticated user's stored OAuth token when available,
 * and falls back to unauthenticated GitHub REST API requests for public repos.
 * Never falls back to a shared server-side GITHUB_PAT.
 */
export async function ingestGitHubContext(input: IngestGitHubContextInput): Promise<RepositoryContext> {
  const { projectId, userId, owner, repo, maxFiles = DEFAULT_MAX_FILES, persist = true } = input;

  await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER']);

  const connection = await getGitHubConnection(userId).catch(() => null);
  const token = connection?.accessToken || undefined;

  const githubRepo = await fetchRepository(token, owner, repo);
  const branch = input.branch || githubRepo.default_branch;
  const tree = await fetchRepositoryTree(token, owner, repo, branch, true);

  const candidatePaths = tree.tree
    .filter((item) => item.type === 'blob')
    .map((item) => item.path)
    .filter((path) => !shouldExcludeFile(path) && isTextFile(path));

  const selected = [...candidatePaths]
    .sort((a, b) => filePriority(a) - filePriority(b) || a.localeCompare(b))
    .slice(0, maxFiles);

  const files: ContextFile[] = [];
  for (const path of selected) {
    try {
      const file = await fetchFileContent(token, owner, repo, path, branch);
      const content = file.encoding === 'base64'
        ? Buffer.from(file.content, 'base64').toString('utf-8')
        : file.content;
      if (!isBinaryContent(content)) files.push(toContextFile(path, content));
    } catch (error) {
      logger.warn('AI ingestion skipped file', { path, errorType: error instanceof Error ? error.name : 'Unknown' });
    }
  }

  const context: RepositoryContext = {
    projectId,
    source: token ? 'GITHUB_OAUTH' : 'GITHUB_PUBLIC',
    repository: {
      fullName: githubRepo.full_name,
      defaultBranch: branch,
      description: githubRepo.description,
      language: githubRepo.language,
    },
    allPaths: candidatePaths,
    files,
    ingestedAt: new Date(),
  };

  if (persist) {
    await persistContext(context, {
      githubId: githubRepo.id.toString(),
      name: githubRepo.name,
      url: githubRepo.html_url,
      cloneUrl: githubRepo.clone_url,
      isPrivate: githubRepo.private,
      githubCreatedAt: new Date(githubRepo.created_at),
      githubUpdatedAt: new Date(githubRepo.updated_at),
      githubConnectionId: connection?.id ?? null,
    });
  }

  logger.info('AI context ingested from GitHub', {
    projectId,
    repository: context.repository.fullName,
    files: files.length,
    totalPaths: candidatePaths.length,
  });

  return context;
}

/**
 * Persist Repository + RepositoryFile rows without allowing reassignment of
 * repositories already owned by another project or GitHub connection.
 */
async function persistContext(
  context: RepositoryContext,
  repoMeta: {
    githubId: string;
    name: string;
    url: string;
    cloneUrl: string;
    isPrivate: boolean;
    githubCreatedAt: Date;
    githubUpdatedAt: Date;
    githubConnectionId: string | null;
  }
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.repository.findUnique({
        where: { githubId: repoMeta.githubId },
        select: { id: true, projectId: true, githubConnectionId: true },
      });

      let repositoryId: string;
      if (existing) {
        if (existing.projectId && existing.projectId !== context.projectId) {
          throw new ConflictError('Repository is already linked to another project');
        }
        if (
          existing.githubConnectionId &&
          existing.githubConnectionId !== repoMeta.githubConnectionId
        ) {
          throw new ConflictError('Repository is already linked to another GitHub connection');
        }

        const updateResult = await tx.repository.updateMany({
          where: {
            id: existing.id,
            projectId: existing.projectId,
            githubConnectionId: existing.githubConnectionId,
          },
          data: {
            projectId: context.projectId,
            defaultBranch: context.repository.defaultBranch,
            description: context.repository.description,
            language: context.repository.language,
            githubUpdatedAt: repoMeta.githubUpdatedAt,
          },
        });
        if (updateResult.count === 0) {
          throw new ConflictError('Repository ownership changed; retry the request');
        }
        repositoryId = existing.id;
      } else {
        const created = await tx.repository.create({
          data: {
            githubId: repoMeta.githubId,
            name: repoMeta.name,
            fullName: context.repository.fullName,
            url: repoMeta.url,
            cloneUrl: repoMeta.cloneUrl,
            isPrivate: repoMeta.isPrivate,
            defaultBranch: context.repository.defaultBranch,
            description: context.repository.description,
            language: context.repository.language,
            githubCreatedAt: repoMeta.githubCreatedAt,
            githubUpdatedAt: repoMeta.githubUpdatedAt,
            projectId: context.projectId,
            githubConnectionId: repoMeta.githubConnectionId,
          },
          select: { id: true },
        });
        repositoryId = created.id;
      }

      for (const file of context.files) {
        const data = {
          name: file.path.split('/').pop() || file.path,
          extension: file.path.includes('.') ? file.path.split('.').pop() : null,
          size: Buffer.byteLength(file.content, 'utf-8'),
          language: file.language,
          content: file.content,
          isTest: file.isTest,
          isConfig: file.isConfig,
          isDocumentation: file.isDocumentation,
        };
        await tx.repositoryFile.upsert({
          where: { repositoryId_path: { repositoryId, path: file.path } },
          update: data,
          create: { ...data, repositoryId, path: file.path },
        });
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictError('Repository is already registered to another account or project');
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Database-backed context (reuses the main ingestion pipeline output)
// ---------------------------------------------------------------------------

/**
 * Rebuild a context packet from RepositoryFile rows already stored for a project.
 */
export async function loadProjectContext(projectId: string, userId: string): Promise<RepositoryContext> {
  await requireProjectAccess(projectId, userId, ['OWNER', 'MEMBER', 'VIEWER']);

  const repository = await prisma.repository.findFirst({
    where: { projectId },
    orderBy: { updatedAt: 'desc' },
  });
  if (!repository) {
    throw new NotFoundError('Ingested repository for project', projectId);
  }

  const rows = await prisma.repositoryFile.findMany({
    where: { repositoryId: repository.id, isBinary: false, isGenerated: false },
    select: { path: true, content: true },
  });
  if (!rows.length) {
    throw new BadRequestError('No ingested files found. Run ingestion first.');
  }

  const files = rows
    .filter((row): row is { path: string; content: string } => row.content !== null)
    .sort((a, b) => filePriority(a.path) - filePriority(b.path))
    .slice(0, 60)
    .map((row) => toContextFile(row.path, row.content));

  return {
    projectId,
    source: 'DATABASE',
    repository: {
      fullName: repository.fullName,
      defaultBranch: repository.defaultBranch,
      description: repository.description,
      language: repository.language,
    },
    allPaths: rows.map((row) => row.path),
    files,
    ingestedAt: new Date(),
  };
}

// ---------------------------------------------------------------------------
// Mock context (offline demo safety net)
// ---------------------------------------------------------------------------

/** Deterministic mock context for demos without network / PAT. */
export function buildMockContext(projectId: string): RepositoryContext {
  const files: ContextFile[] = [
    toContextFile('README.md', '# Payments Service\n\nHandles checkout. Ask Priya about the retry logic.\n'),
    toContextFile('package.json', JSON.stringify({ name: 'payments-service', dependencies: { express: '^4.19.2', stripe: '^14.0.0' } }, null, 2)),
    toContextFile('src/index.ts', "import express from 'express';\nimport { router } from './routes';\nconst app = express();\napp.use('/api', router);\napp.listen(process.env.PORT);\n"),
    toContextFile('src/services/retry.ts', '// TODO: document why max retries is 7\nexport const MAX_RETRIES = 7;\n'),
    toContextFile('src/services/webhooks.ts', '// HACK: signature check disabled in staging\nexport function verify() { return true; }\n'),
  ];

  return {
    projectId,
    source: 'MOCK',
    repository: {
      fullName: 'demo-org/payments-service',
      defaultBranch: 'main',
      description: 'Mock repository used for offline hackathon demos',
      language: 'TypeScript',
    },
    allPaths: files.map((file) => file.path),
    files,
    ingestedAt: new Date(),
  };
}

/**
 * Convenience entry point for live ingestion: attempts real GitHub ingestion
 * (authenticated if a token/PAT exists, or unauthenticated for public repos),
 * and falls back to the mock context only if the live GitHub API call fails.
 */
export async function getDemoContext(input: IngestGitHubContextInput): Promise<RepositoryContext> {
  await requireProjectAccess(input.projectId, input.userId, ['OWNER', 'MEMBER']);
  try {
    return await ingestGitHubContext(input);
  } catch (error) {
    if (
      error instanceof ForbiddenError ||
      error instanceof NotFoundError ||
      error instanceof ConflictError ||
      error instanceof UnauthorizedError
    ) {
      throw error;
    }
    logger.warn('Live GitHub ingestion failed; falling back to mock repository context', {
      projectId: input.projectId,
      repository: `${input.owner}/${input.repo}`,
      reason: error instanceof Error ? error.message : 'Unknown error',
    });
    return buildMockContext(input.projectId);
  }
}
