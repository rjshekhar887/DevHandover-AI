import type {
  HandoverSummaryResponse,
  Project,
  Session,
  SessionUser,
  StartHandoverResponse,
  SubmitAnswerResponse,
} from '../types/handover';

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: {
    message?: string;
    code?: string;
  };
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface AuthConfig {
  demoMode: boolean;
  githubOAuthEnabled: boolean;
}

export interface CurrentUserResponse {
  user: SessionUser;
  githubConnected: boolean;
}

const rawApiBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
export const API_BASE_URL = rawApiBaseUrl.replace(/\/$/, '');

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

async function request<T>(
  path: string,
  token?: string | null,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: 'include',
    headers,
  });
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;

  if (!response.ok || !payload.success || payload.data === undefined) {
    throw new ApiError(
      payload.error?.message || `Request failed (${response.status})`,
      response.status,
      payload.error?.code
    );
  }

  return payload.data;
}

export function getAuthConfig(): Promise<AuthConfig> {
  return request<AuthConfig>('/api/v1/auth/config');
}

export function getCurrentUser(token?: string | null): Promise<CurrentUserResponse> {
  return request<CurrentUserResponse>('/api/v1/auth/me', token);
}

export function getGitHubLoginUrl(redirectPath = '/'): string {
  const redirectUri = `${window.location.origin}${redirectPath.startsWith('/') ? redirectPath : `/${redirectPath}`}`;
  return `${apiUrl('/api/v1/auth/github')}?redirectUri=${encodeURIComponent(redirectUri)}`;
}

export function logout(token?: string | null): Promise<{ loggedOut: boolean }> {
  return request<{ loggedOut: boolean }>('/api/v1/auth/logout', token, {
    method: 'POST',
  });
}

export function demoLogin(): Promise<Session> {
  return request<Session>('/api/v1/auth/demo-login', null, { method: 'POST' });
}

export function listProjects(token?: string | null): Promise<Project[]> {
  return request<Project[]>('/api/v1/projects?limit=50', token);
}

export function createProject(
  token: string | null | undefined,
  input: { name: string; description?: string; repositoryUrl?: string }
): Promise<Project> {
  return request<Project>('/api/v1/projects', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function startHandover(
  token: string | null | undefined,
  input: {
    projectId: string;
    repoOwner?: string;
    repoName?: string;
    useMock?: boolean;
    heuristicsOnly?: boolean;
  }
): Promise<StartHandoverResponse> {
  return request<StartHandoverResponse>('/api/v1/ai/handover/start', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function submitInterviewAnswer(
  token: string | null | undefined,
  interviewId: string,
  input: {
    questionId: string;
    answerText: string;
    updateHandoverDraft?: boolean;
  }
): Promise<SubmitAnswerResponse> {
  return request<SubmitAnswerResponse>(
    `/api/v1/ai/interviews/${encodeURIComponent(interviewId)}/answer`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        updateHandoverDraft: true,
        ...input,
      }),
    }
  );
}

export function getHandoverSummary(
  token: string | null | undefined,
  projectId: string
): Promise<HandoverSummaryResponse> {
  return request<HandoverSummaryResponse>(
    `/api/v1/ai/projects/${encodeURIComponent(projectId)}/summary`,
    token
  );
}

export function submitDocumentForReview(
  token: string | null | undefined,
  documentId: string,
  expectedUpdatedAt?: string
): Promise<{ handoverDocument: NonNullable<HandoverSummaryResponse['handoverDocument']> }> {
  return request(
    `/api/v1/ai/documents/${encodeURIComponent(documentId)}/submit-review`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
    }
  );
}

export function reviewHandoverDocument(
  token: string | null | undefined,
  documentId: string,
  input: {
    decision: 'APPROVE' | 'REQUEST_CHANGES';
    feedback?: string;
    expectedUpdatedAt?: string;
  }
): Promise<{ handoverDocument: NonNullable<HandoverSummaryResponse['handoverDocument']> }> {
  return request(
    `/api/v1/ai/documents/${encodeURIComponent(documentId)}/review`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
}
