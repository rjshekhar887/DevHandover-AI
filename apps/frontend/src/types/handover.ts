export interface SessionUser {
  id?: string;
  email: string;
  name?: string | null;
}

export interface Session {
  token: string;
  user: SessionUser;
}

export interface Project {
  id: string;
  name: string;
  description?: string | null;
  status: string;
  repositoryUrl?: string | null;
  language?: string | null;
  framework?: string | null;
  _count?: {
    repositories: number;
    analyses: number;
    knowledgeGaps: number;
    risks: number;
  };
}

export interface KnowledgeGap {
  id: string;
  projectId: string;
  title: string;
  description: string;
  category: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | string;
  module?: string | null;
  filePaths?: string | null;
  status: string;
  createdAt?: string;
}

export interface InterviewQuestion {
  id: string;
  interviewId: string;
  question: string;
  answer: string | null;
  category: string;
  order: number;
  isAnswered: boolean;
}

export interface Interview {
  id: string;
  projectId: string;
  status: string;
  type: string;
  summary?: string | null;
  transcript?: string | null;
  questions: InterviewQuestion[];
}

export interface TranscriptEntry {
  questionId: string;
  order: number;
  category: string;
  question: string;
  answer: string | null;
  isAnswered: boolean;
}

export interface HandoverDocument {
  id: string;
  projectId: string;
  title: string;
  status: string;
  generatedBy: string;
  markdown?: string | null;
  content?: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewFeedback?: string | null;
  approver?: { id: string; name?: string | null; email: string } | null;
  reviewer?: { id: string; name?: string | null; email: string } | null;
  updatedAt?: string;
}

export interface StartHandoverResponse {
  projectId: string;
  context: {
    source: 'GITHUB_OAUTH' | 'GITHUB_PAT' | 'GITHUB_PUBLIC' | 'DATABASE' | 'MOCK';
    repository: {
      fullName: string;
      defaultBranch: string;
      description: string | null;
      language: string | null;
    };
    fileCount: number;
    totalPaths: number;
    ingestedAt: string;
  };
  gapDetectionMode: 'LLM' | 'HEURISTIC';
  knowledgeGaps: KnowledgeGap[];
  interview: Interview;
}

export interface SubmitAnswerResponse {
  question: InterviewQuestion;
  interview: Interview;
  transcript: TranscriptEntry[];
  progress: {
    answered: number;
    total: number;
    percent: number;
  };
  handoverDocument: HandoverDocument | null;
}

export interface HandoverSummaryResponse {
  project: Project;
  currentUserRole?: 'OWNER' | 'MEMBER' | 'VIEWER';
  knowledgeGaps: KnowledgeGap[];
  interview: Interview | null;
  transcript: TranscriptEntry[];
  handoverDocument: HandoverDocument | null;
  markdownPreview: string;
}

export function parseFilePaths(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}
