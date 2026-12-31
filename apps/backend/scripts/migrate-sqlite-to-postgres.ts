/**
 * Non-destructive SQLite -> PostgreSQL migration helper.
 *
 * Reads exported JSON data (generated from SQLite without modifying or deleting
 * the source database) and upserts rows into PostgreSQL in foreign-key order.
 * Legacy plaintext GitHub OAuth tokens are encrypted with AES-256-GCM during
 * import when OAUTH_TOKEN_ENCRYPTION_KEY is configured.
 *
 * Usage:
 *   SQLITE_EXPORT_PATH=./sqlite-export.json DATABASE_URL=postgresql://... \
 *     OAUTH_TOKEN_ENCRYPTION_KEY=... npm run db:migrate:sqlite --workspace=apps/backend
 */

import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { encryptOAuthToken, isEncryptedToken } from '../src/utils/tokenEncryption';

interface ExportPayload {
  users?: Array<Record<string, unknown>>;
  workspaces?: Array<Record<string, unknown>>;
  workspace_members?: Array<Record<string, unknown>>;
  projects?: Array<Record<string, unknown>>;
  github_connections?: Array<Record<string, unknown>>;
  repositories?: Array<Record<string, unknown>>;
  repository_files?: Array<Record<string, unknown>>;
  repository_ingestions?: Array<Record<string, unknown>>;
  project_analyses?: Array<Record<string, unknown>>;
  knowledge_gaps?: Array<Record<string, unknown>>;
  project_risks?: Array<Record<string, unknown>>;
  interviews?: Array<Record<string, unknown>>;
  interview_questions?: Array<Record<string, unknown>>;
  handover_documents?: Array<Record<string, unknown>>;
  evidence?: Array<Record<string, unknown>>;
}

const toDate = (value: unknown): Date | undefined => {
  if (!value) return undefined;
  if (value instanceof Date) return value;
  return new Date(value as string | number);
};

async function main(): Promise<void> {
  const exportPath = process.env.SQLITE_EXPORT_PATH;
  if (!exportPath) {
    throw new Error('Set SQLITE_EXPORT_PATH to a JSON export of your SQLite database');
  }

  const raw = readFileSync(exportPath, 'utf8');
  const payload = JSON.parse(raw) as ExportPayload;
  const prisma = new PrismaClient();

  const counts: Record<string, number> = {};

  try {
    await prisma.$transaction(async (tx) => {
      for (const row of payload.users ?? []) {
        const accessToken = typeof row.accessToken === 'string' && row.accessToken && !isEncryptedToken(row.accessToken)
          ? encryptOAuthToken(row.accessToken)
          : (row.accessToken as string | null | undefined);
        const data = {
          id: row.id as string,
          email: row.email as string,
          name: (row.name as string | null) ?? null,
          avatarUrl: (row.avatarUrl as string | null) ?? null,
          githubId: (row.githubId as string | null) ?? null,
          githubLogin: (row.githubLogin as string | null) ?? null,
          accessToken: accessToken ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.user.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.users = (payload.users ?? []).length;

      for (const row of payload.workspaces ?? []) {
        const data = {
          id: row.id as string,
          name: row.name as string,
          description: (row.description as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.workspace.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.workspaces = (payload.workspaces ?? []).length;

      for (const row of payload.workspace_members ?? []) {
        const data = {
          id: row.id as string,
          role: (row.role as string) || 'MEMBER',
          userId: row.userId as string,
          workspaceId: row.workspaceId as string,
          createdAt: toDate(row.createdAt),
        };
        await tx.workspaceMember.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.workspace_members = (payload.workspace_members ?? []).length;

      for (const row of payload.projects ?? []) {
        const data = {
          id: row.id as string,
          name: row.name as string,
          description: (row.description as string | null) ?? null,
          status: (row.status as string) || 'ACTIVE',
          repositoryUrl: (row.repositoryUrl as string | null) ?? null,
          repositoryId: (row.repositoryId as string | null) ?? null,
          defaultBranch: (row.defaultBranch as string) || 'main',
          language: (row.language as string | null) ?? null,
          framework: (row.framework as string | null) ?? null,
          ownerId: row.ownerId as string,
          workspaceId: (row.workspaceId as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.project.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.projects = (payload.projects ?? []).length;

      for (const row of payload.github_connections ?? []) {
        const rawToken = row.accessToken as string;
        const encryptedToken = isEncryptedToken(rawToken) ? rawToken : encryptOAuthToken(rawToken);
        const data = {
          id: row.id as string,
          userId: row.userId as string,
          githubId: row.githubId as string,
          login: row.login as string,
          name: (row.name as string | null) ?? null,
          email: (row.email as string | null) ?? null,
          avatarUrl: (row.avatarUrl as string | null) ?? null,
          accessToken: encryptedToken,
          scope: (row.scope as string | null) ?? null,
          tokenType: (row.tokenType as string) || 'bearer',
          connectedAt: toDate(row.connectedAt),
          disconnectedAt: toDate(row.disconnectedAt) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.gitHubConnection.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.github_connections = (payload.github_connections ?? []).length;

      for (const row of payload.repositories ?? []) {
        const data = {
          id: row.id as string,
          githubId: row.githubId as string,
          name: row.name as string,
          fullName: row.fullName as string,
          url: row.url as string,
          cloneUrl: row.cloneUrl as string,
          defaultBranch: (row.defaultBranch as string) || 'main',
          language: (row.language as string | null) ?? null,
          description: (row.description as string | null) ?? null,
          isPrivate: Boolean(row.isPrivate),
          isFork: Boolean(row.isFork),
          size: Number(row.size ?? 0),
          stargazersCount: Number(row.stargazersCount ?? 0),
          forksCount: Number(row.forksCount ?? 0),
          openIssuesCount: Number(row.openIssuesCount ?? 0),
          pushedAt: toDate(row.pushedAt) ?? null,
          githubCreatedAt: toDate(row.githubCreatedAt)!,
          githubUpdatedAt: toDate(row.githubUpdatedAt)!,
          projectId: (row.projectId as string | null) ?? null,
          githubConnectionId: (row.githubConnectionId as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.repository.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.repositories = (payload.repositories ?? []).length;

      for (const row of payload.repository_files ?? []) {
        const data = {
          id: row.id as string,
          repositoryId: row.repositoryId as string,
          path: row.path as string,
          name: row.name as string,
          extension: (row.extension as string | null) ?? null,
          size: Number(row.size ?? 0),
          language: (row.language as string | null) ?? null,
          content: (row.content as string | null) ?? null,
          contentHash: (row.contentHash as string | null) ?? null,
          isBinary: Boolean(row.isBinary),
          isGenerated: Boolean(row.isGenerated),
          isTest: Boolean(row.isTest),
          isConfig: Boolean(row.isConfig),
          isDocumentation: Boolean(row.isDocumentation),
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.repositoryFile.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.repository_files = (payload.repository_files ?? []).length;

      for (const row of payload.repository_ingestions ?? []) {
        const data = {
          id: row.id as string,
          repositoryId: row.repositoryId as string,
          status: (row.status as string) || 'PENDING',
          totalFiles: Number(row.totalFiles ?? 0),
          processedFiles: Number(row.processedFiles ?? 0),
          totalSize: Number(row.totalSize ?? 0),
          processedSize: Number(row.processedSize ?? 0),
          error: (row.error as string | null) ?? null,
          errorDetails: (row.errorDetails as string | null) ?? null,
          startedAt: toDate(row.startedAt) ?? null,
          completedAt: toDate(row.completedAt) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.repositoryIngestion.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.repository_ingestions = (payload.repository_ingestions ?? []).length;

      for (const row of payload.project_analyses ?? []) {
        const data = {
          id: row.id as string,
          projectId: row.projectId as string,
          status: (row.status as string) || 'PENDING',
          summary: (row.summary as string | null) ?? null,
          architecture: (row.architecture as string | null) ?? null,
          modules: (row.modules as string | null) ?? null,
          dependencies: (row.dependencies as string | null) ?? null,
          contributors: (row.contributors as string | null) ?? null,
          techDecisions: (row.techDecisions as string | null) ?? null,
          startedAt: toDate(row.startedAt) ?? null,
          completedAt: toDate(row.completedAt) ?? null,
          error: (row.error as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.projectAnalysis.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.project_analyses = (payload.project_analyses ?? []).length;

      for (const row of payload.knowledge_gaps ?? []) {
        const data = {
          id: row.id as string,
          projectId: row.projectId as string,
          title: row.title as string,
          description: row.description as string,
          category: row.category as string,
          severity: (row.severity as string) || 'MEDIUM',
          module: (row.module as string | null) ?? null,
          filePaths: (row.filePaths as string | null) ?? null,
          status: (row.status as string) || 'IDENTIFIED',
          assigneeId: (row.assigneeId as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.knowledgeGap.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.knowledge_gaps = (payload.knowledge_gaps ?? []).length;

      for (const row of payload.project_risks ?? []) {
        const data = {
          id: row.id as string,
          projectId: row.projectId as string,
          title: row.title as string,
          description: row.description as string,
          category: row.category as string,
          likelihood: (row.likelihood as string) || 'MEDIUM',
          impact: (row.impact as string) || 'MEDIUM',
          mitigation: (row.mitigation as string | null) ?? null,
          status: (row.status as string) || 'IDENTIFIED',
          ownerId: (row.ownerId as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.projectRisk.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.project_risks = (payload.project_risks ?? []).length;

      for (const row of payload.interviews ?? []) {
        const data = {
          id: row.id as string,
          projectId: row.projectId as string,
          intervieweeId: row.intervieweeId as string,
          interviewerId: (row.interviewerId as string | null) ?? null,
          status: (row.status as string) || 'SCHEDULED',
          type: (row.type as string) || 'KNOWLEDGE_TRANSFER',
          scheduledAt: toDate(row.scheduledAt) ?? null,
          startedAt: toDate(row.startedAt) ?? null,
          completedAt: toDate(row.completedAt) ?? null,
          summary: (row.summary as string | null) ?? null,
          transcript: (row.transcript as string | null) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.interview.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.interviews = (payload.interviews ?? []).length;

      for (const row of payload.interview_questions ?? []) {
        const data = {
          id: row.id as string,
          interviewId: row.interviewId as string,
          question: row.question as string,
          answer: (row.answer as string | null) ?? null,
          category: row.category as string,
          order: Number(row.order),
          isAnswered: Boolean(row.isAnswered),
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.interviewQuestion.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.interview_questions = (payload.interview_questions ?? []).length;

      for (const row of payload.handover_documents ?? []) {
        const data = {
          id: row.id as string,
          projectId: row.projectId as string,
          authorId: row.authorId as string,
          title: row.title as string,
          version: (row.version as string) || '1.0.0',
          status: (row.status as string) || 'DRAFT',
          content: row.content as string,
          markdown: (row.markdown as string | null) ?? null,
          generatedBy: (row.generatedBy as string) || 'MANUAL',
          approvedBy: (row.approvedBy as string | null) ?? null,
          approvedAt: toDate(row.approvedAt) ?? null,
          createdAt: toDate(row.createdAt),
          updatedAt: toDate(row.updatedAt),
        };
        await tx.handoverDocument.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.handover_documents = (payload.handover_documents ?? []).length;

      for (const row of payload.evidence ?? []) {
        const data = {
          id: row.id as string,
          documentId: row.documentId as string,
          type: row.type as string,
          source: row.source as string,
          reference: row.reference as string,
          description: row.description as string,
          confidence: Number(row.confidence ?? 1.0),
          createdAt: toDate(row.createdAt),
        };
        await tx.evidence.upsert({ where: { id: data.id }, update: data, create: data });
      }
      counts.evidence = (payload.evidence ?? []).length;
    });

    console.log('Migration completed cleanly (source SQLite file untouched):', JSON.stringify(counts, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('SQLite -> PostgreSQL migration failed:', error);
  process.exit(1);
});
