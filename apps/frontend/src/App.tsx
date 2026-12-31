import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import {
  ApiError,
  createProject,
  demoLogin,
  getAuthConfig,
  getCurrentUser,
  getGitHubLoginUrl,
  getHandoverSummary,
  listProjects,
  logout,
  reviewHandoverDocument,
  startHandover,
  submitDocumentForReview,
  submitInterviewAnswer,
  type AuthConfig,
} from './lib/api';
import type {
  HandoverDocument,
  Interview,
  KnowledgeGap,
  Project,
  SessionUser,
  TranscriptEntry,
} from './types/handover';
import { TopControlBar } from './components/TopControlBar';
import { InterviewPanel } from './components/InterviewPanel';
import { PlaybookPanel } from './components/PlaybookPanel';
import { AuthGate } from './components/AuthGate';

const TOKEN_KEY = 'devhandover-session-token';

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'GitHub sign-in was cancelled.',
  email_in_use: 'An account with this email already exists. Sign in to that account first and link GitHub instead.',
  github_already_linked: 'That GitHub account is already linked to another user.',
  callback_failed: 'GitHub sign-in could not be completed. Please try again.',
};

function extractOwnerRepo(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/, '');
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/github\.com\/([^/\s]+)\/([^/\s]+)/i);
  if (urlMatch) return { owner: urlMatch[1], repo: urlMatch[2] };
  const slashMatch = trimmed.match(/^([^/\s]+)\/([^/\s]+)$/);
  if (slashMatch) return { owner: slashMatch[1], repo: slashMatch[2] };
  return null;
}

export function App() {
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [token, setToken] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  });

  const [authLoading, setAuthLoading] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [repoInput, setRepoInput] = useState<string>('');

  const [knowledgeGaps, setKnowledgeGaps] = useState<KnowledgeGap[]>([]);
  const [interview, setInterview] = useState<Interview | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [handoverDocument, setHandoverDocument] = useState<HandoverDocument | null>(null);
  const [currentUserRole, setCurrentUserRole] = useState<'OWNER' | 'MEMBER' | 'VIEWER' | undefined>(undefined);
  const [markdownPreview, setMarkdownPreview] = useState<string>('');
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSuccess, setReviewSuccess] = useState<string | null>(null);

  const [isRunningPipeline, setIsRunningPipeline] = useState(false);
  const [pipelineMode, setPipelineMode] = useState<'ANALYZE' | 'DEMO' | null>(null);
  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  const clearLocalSession = useCallback((message?: string) => {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // Ignore storage access errors
    }
    setToken(null);
    setUser(null);
    setProjects([]);
    setSelectedProjectId('');
    setKnowledgeGaps([]);
    setInterview(null);
    setTranscript([]);
    setHandoverDocument(null);
    setMarkdownPreview('');
    setNotice(null);
    if (message) {
      setError(message);
    }
  }, []);

  const handleApiError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.status === 401) {
        clearLocalSession('Your session has expired. Please sign in again.');
        return;
      }
      setError(err instanceof Error ? err.message : fallback);
    },
    [clearLocalSession]
  );

  const loadSummary = useCallback(
    async (authToken: string | null, projectId: string) => {
      try {
        setError(null);
        const summary = await getHandoverSummary(authToken, projectId);
        setCurrentUserRole(summary.currentUserRole);
        setKnowledgeGaps(summary.knowledgeGaps);
        setInterview(summary.interview);
        setTranscript(summary.transcript);
        setHandoverDocument(summary.handoverDocument);
        setMarkdownPreview(summary.markdownPreview);
        setReviewError(null);
        setReviewSuccess(null);
        const firstUnanswered = summary.interview?.questions.find((q) => !q.isAnswered) ?? null;
        setActiveQuestionId(firstUnanswered?.id ?? null);
      } catch (err) {
        handleApiError(err, 'Unable to load handover summary.');
      }
    },
    [handleApiError]
  );

  const loadProjectsAndSummary = useCallback(
    async (authToken: string | null) => {
      try {
        setError(null);
        const list = await listProjects(authToken);
        setProjects(list);
        if (list.length > 0) {
          const initial = list[0];
          setSelectedProjectId(initial.id);
          const parsed = initial.repositoryUrl ? extractOwnerRepo(initial.repositoryUrl) : null;
          setRepoInput(parsed ? `${parsed.owner}/${parsed.repo}` : '');
          await loadSummary(authToken, initial.id);
        }
      } catch (err) {
        handleApiError(err, 'Unable to load projects.');
      }
    },
    [handleApiError, loadSummary]
  );

  // Bootstrap auth config, OAuth error feedback, and existing session (cookie or bearer token).
  useEffect(() => {
    let active = true;

    const params = new URLSearchParams(window.location.search);
    const oauthError = params.get('error');
    if (oauthError) {
      setError(OAUTH_ERROR_MESSAGES[oauthError] || 'GitHub sign-in failed. Please try again.');
      params.delete('error');
      params.delete('error_description');
      const cleaned = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${cleaned ? `?${cleaned}` : ''}`);
    }

    const bootstrap = async () => {
      try {
        const cfg = await getAuthConfig().catch(() => ({
          demoMode: false,
          githubOAuthEnabled: true,
        }));
        if (!active) return;
        setAuthConfig(cfg);

        const me = await getCurrentUser(token);
        if (!active) return;
        setUser(me.user);
        await loadProjectsAndSummary(token);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401 && token) {
          clearLocalSession('Your session has expired. Please sign in again.');
        } else {
          setUser(null);
        }
      } finally {
        if (active) setCheckingSession(false);
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGitHubSignIn = () => {
    setError(null);
    window.location.assign(getGitHubLoginUrl('/'));
  };

  const handleDemoLogin = async () => {
    try {
      setAuthLoading(true);
      setError(null);
      const next = await demoLogin();
      try {
        sessionStorage.setItem(TOKEN_KEY, next.token);
      } catch {
        // Ignore storage errors; cookie session is still active
      }
      setToken(next.token);
      setUser(next.user);
      await loadProjectsAndSummary(next.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await logout(token);
    } catch {
      // Proceed with local sign-out even if server logout call fails
    }
    setError(null);
    clearLocalSession();
  };

  const handleSelectProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    const proj = projects.find((p) => p.id === projectId);
    const parsed = proj?.repositoryUrl ? extractOwnerRepo(proj.repositoryUrl) : null;
    setRepoInput(parsed ? `${parsed.owner}/${parsed.repo}` : '');
    if (user && projectId) {
      void loadSummary(token, projectId);
    }
  };

  const handleCreateProject = async (name: string) => {
    if (!user) return;
    try {
      setError(null);
      const parsed = extractOwnerRepo(repoInput);
      const created = await createProject(token, {
        name,
        repositoryUrl: parsed ? `https://github.com/${parsed.owner}/${parsed.repo}` : undefined,
      });
      setProjects((prev) => [created, ...prev]);
      setSelectedProjectId(created.id);
      setKnowledgeGaps([]);
      setInterview(null);
      setTranscript([]);
      setHandoverDocument(null);
      setMarkdownPreview('');
      setActiveQuestionId(null);
      setNotice(`Project "${created.name}" created. Run Instant Demo or Analyze Repo to begin.`);
    } catch (err) {
      handleApiError(err, 'Unable to create project.');
    }
  };

  const runPipeline = async (useMock: boolean) => {
    if (!user || !selectedProjectId) return;

    let repoOwner: string | undefined;
    let repoName: string | undefined;

    if (!useMock && repoInput.trim()) {
      const parsed = extractOwnerRepo(repoInput);
      if (!parsed) {
        setError('Enter a valid GitHub repository in owner/repo format (e.g. rjshekhar887/DevHandover-AI).');
        return;
      }
      repoOwner = parsed.owner;
      repoName = parsed.repo;
    }

    try {
      setIsRunningPipeline(true);
      setPipelineMode(useMock ? 'DEMO' : 'ANALYZE');
      setError(null);
      setNotice(null);

      const result = await startHandover(token, {
        projectId: selectedProjectId,
        repoOwner,
        repoName,
        useMock,
        heuristicsOnly: useMock,
      });

      setKnowledgeGaps(result.knowledgeGaps);
      setInterview(result.interview);
      const firstUnanswered = result.interview.questions.find((q) => !q.isAnswered) ?? null;
      setActiveQuestionId(firstUnanswered?.id ?? null);

      await loadSummary(token, selectedProjectId);

      setNotice(
        useMock
          ? `Instant demo ready: ${result.knowledgeGaps.length} gaps detected and ${result.interview.questions.length} interview questions generated.`
          : `Analyzed ${result.context.repository.fullName} (${result.context.fileCount} files) using ${result.gapDetectionMode} mode.`
      );
    } catch (err) {
      handleApiError(err, 'Handover pipeline failed.');
    } finally {
      setIsRunningPipeline(false);
      setPipelineMode(null);
    }
  };

  const handleSubmitAnswer = async (questionId: string, answerText: string) => {
    if (!user || !interview) return;
    try {
      setIsSubmittingAnswer(true);
      setError(null);

      const result = await submitInterviewAnswer(token, interview.id, {
        questionId,
        answerText,
        updateHandoverDraft: true,
      });

      setInterview(result.interview);
      setTranscript(result.transcript);
      if (result.handoverDocument) {
        setHandoverDocument(result.handoverDocument);
        if (result.handoverDocument.markdown) {
          setMarkdownPreview(result.handoverDocument.markdown);
        }
      }

      const nextUnanswered = result.interview.questions.find((q) => !q.isAnswered) ?? null;
      setActiveQuestionId(nextUnanswered?.id ?? null);
    } catch (err) {
      handleApiError(err, 'Failed to save interview answer.');
    } finally {
      setIsSubmittingAnswer(false);
    }
  };

  const handleSubmitForReview = async () => {
    if (!user || !handoverDocument || isReviewSubmitting) return;
    try {
      setIsReviewSubmitting(true);
      setReviewError(null);
      setReviewSuccess(null);
      const res = await submitDocumentForReview(token, handoverDocument.id, handoverDocument.updatedAt);
      setHandoverDocument(res.handoverDocument);
      setReviewSuccess('Handover document submitted for manager review.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearLocalSession('Your session has expired. Please sign in again.');
        return;
      }
      setReviewError(err instanceof Error ? err.message : 'Failed to submit document for review.');
    } finally {
      setIsReviewSubmitting(false);
    }
  };

  const handleReviewDecision = async (decision: 'APPROVE' | 'REQUEST_CHANGES', feedback?: string) => {
    if (!user || !handoverDocument || isReviewSubmitting) return;
    try {
      setIsReviewSubmitting(true);
      setReviewError(null);
      setReviewSuccess(null);
      const res = await reviewHandoverDocument(token, handoverDocument.id, {
        decision,
        feedback,
        expectedUpdatedAt: handoverDocument.updatedAt,
      });
      setHandoverDocument(res.handoverDocument);
      setReviewSuccess(
        decision === 'APPROVE'
          ? 'Handover document approved.'
          : 'Changes requested; document returned to draft.'
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearLocalSession('Your session has expired. Please sign in again.');
        return;
      }
      setReviewError(err instanceof Error ? err.message : 'Failed to submit review decision.');
    } finally {
      setIsReviewSubmitting(false);
    }
  };

  // Metrics
  const totalQuestions = interview?.questions.length ?? 0;
  const answeredQuestions = interview?.questions.filter((q) => q.isAnswered).length ?? 0;
  const interviewProgress =
    totalQuestions > 0 ? Math.round((answeredQuestions / totalQuestions) * 100) : 0;

  const readinessScore = useMemo(() => {
    let score = 0;
    if (knowledgeGaps.length > 0) score += 20;
    if (totalQuestions > 0) {
      score += Math.round((answeredQuestions / totalQuestions) * 60);
    }
    if (handoverDocument?.markdown || answeredQuestions > 0) {
      score += 20;
    }
    return Math.min(100, score);
  }, [knowledgeGaps.length, totalQuestions, answeredQuestions, handoverDocument?.markdown]);

  if (checkingSession || !user) {
    return (
      <AuthGate
        checkingSession={checkingSession}
        authConfig={authConfig}
        error={error}
        authLoading={authLoading}
        onGitHubSignIn={handleGitHubSignIn}
        onDemoLogin={() => void handleDemoLogin()}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <TopControlBar
        user={user}
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        repoInput={repoInput}
        onRepoInputChange={setRepoInput}
        onAnalyzeRepo={() => void runPipeline(false)}
        onRunInstantDemo={() => void runPipeline(true)}
        isRunningPipeline={isRunningPipeline}
        pipelineMode={pipelineMode}
        gapsCount={knowledgeGaps.length}
        interviewProgress={interviewProgress}
        readinessScore={readinessScore}
        onSignOut={() => void handleSignOut()}
      />

      {/* Toast / Status Banners */}
      {(error || notice) && (
        <div className="mx-auto w-full max-w-[1680px] px-4 pt-3 lg:px-6">
          {error && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-rose-300 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {notice && !error && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-2 text-xs text-indigo-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-indigo-400" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-indigo-300 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Split-Screen Studio */}
      <main className="mx-auto grid w-full max-w-[1680px] flex-1 grid-cols-1 gap-4 p-4 lg:h-[calc(100vh-124px)] lg:grid-cols-12 lg:px-6 lg:py-4">
        <div className="min-h-0 lg:col-span-5">
          <InterviewPanel
            knowledgeGaps={knowledgeGaps}
            interview={interview}
            activeQuestionId={activeQuestionId}
            onSelectQuestion={setActiveQuestionId}
            onSubmitAnswer={handleSubmitAnswer}
            isSubmittingAnswer={isSubmittingAnswer}
            isRunningPipeline={isRunningPipeline}
          />
        </div>

        <div className="min-h-0 lg:col-span-7">
          <PlaybookPanel
            projectName={selectedProject?.name || 'DevHandover'}
            markdownPreview={markdownPreview}
            transcript={transcript}
            knowledgeGaps={knowledgeGaps}
            documentStatus={handoverDocument?.status}
            handoverDocument={handoverDocument}
            currentUserRole={currentUserRole}
            isReviewSubmitting={isReviewSubmitting}
            reviewError={reviewError}
            reviewSuccess={reviewSuccess}
            onSubmitForReview={handleSubmitForReview}
            onApproveDocument={(feedback) => handleReviewDecision('APPROVE', feedback)}
            onRequestChanges={(feedback) => handleReviewDecision('REQUEST_CHANGES', feedback)}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
