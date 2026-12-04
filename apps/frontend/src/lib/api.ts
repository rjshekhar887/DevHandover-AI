import type {
  HandoverSummaryResponse,
  Project,
  Session,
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

  const response = await fetch(path, { ...init, headers });
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;

  if (!response.ok || !payload.success || payload.data === undefined) {
    throw new Error(payload.error?.message || `Request failed (${response.status})`);
  }

  return payload.data;
}

export function demoLogin(): Promise<Session> {
  return request<Session>('/api/v1/auth/demo-login', null, { method: 'POST' });
}

export function listProjects(token: string): Promise<Project[]> {
  return request<Project[]>('/api/v1/projects?limit=50', token);
}

export function createProject(
  token: string,
  input: { name: string; description?: string; repositoryUrl?: string }
): Promise<Project> {
  return request<Project>('/api/v1/projects', token, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function startHandover(
  token: string,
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
  token: string,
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
  token: string,
  projectId: string
): Promise<HandoverSummaryResponse> {
  return request<HandoverSummaryResponse>(
    `/api/v1/ai/projects/${encodeURIComponent(projectId)}/summary`,
    token
  );
}
