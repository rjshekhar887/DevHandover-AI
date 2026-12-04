import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Loader2, Sparkles, X } from 'lucide-react';
import {
  createProject,
  demoLogin,
  getHandoverSummary,
  listProjects,
  startHandover,
  submitInterviewAnswer,
} from './lib/api';
import type {
  HandoverDocument,
  Interview,
  KnowledgeGap,
  Project,
  Session,
  TranscriptEntry,
} from './types/handover';
import { TopControlBar } from './components/TopControlBar';
import { InterviewPanel } from './components/InterviewPanel';
import { PlaybookPanel } from './components/PlaybookPanel';

const SESSION_KEY = 'devhandover-demo-session';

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
  const [session, setSession] = useState<Session | null>(() => {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? (JSON.parse(raw) as Session) : null;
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
  const [markdownPreview, setMarkdownPreview] = useState<string>('');
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);

  const [isRunningPipeline, setIsRunningPipeline] = useState(false);
  const [pipelineMode, setPipelineMode] = useState<'ANALYZE' | 'DEMO' | null>(null);
  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  );

  const loadSummary = useCallback(
    async (token: string, projectId: string) => {
      try {
        setError(null);
        const summary = await getHandoverSummary(token, projectId);
        setKnowledgeGaps(summary.knowledgeGaps);
        setInterview(summary.interview);
        setTranscript(summary.transcript);
        setHandoverDocument(summary.handoverDocument);
        setMarkdownPreview(summary.markdownPreview);
        const firstUnanswered = summary.interview?.questions.find((q) => !q.isAnswered) ?? null;
        setActiveQuestionId(firstUnanswered?.id ?? null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load handover summary.');
      }
    },
    []
  );

  const loadProjectsAndSummary = useCallback(
    async (token: string) => {
      try {
        setError(null);
        const list = await listProjects(token);
        setProjects(list);
        if (list.length > 0) {
          const initial = list[0];
          setSelectedProjectId(initial.id);
          const parsed = initial.repositoryUrl ? extractOwnerRepo(initial.repositoryUrl) : null;
          setRepoInput(parsed ? `${parsed.owner}/${parsed.repo}` : '');
          await loadSummary(token, initial.id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load projects.');
      }
    },
    [loadSummary]
  );

  useEffect(() => {
    if (!session?.token) return;
    void loadProjectsAndSummary(session.token);
  }, [session?.token, loadProjectsAndSummary]);

  const handleDemoLogin = async () => {
    try {
      setAuthLoading(true);
      setError(null);
      const next = await demoLogin();
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
      setSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = () => {
    sessionStorage.removeItem(SESSION_KEY);
    setSession(null);
    setProjects([]);
    setSelectedProjectId('');
    setKnowledgeGaps([]);
    setInterview(null);
    setTranscript([]);
    setHandoverDocument(null);
    setMarkdownPreview('');
    setNotice(null);
    setError(null);
  };

  const handleSelectProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    const proj = projects.find((p) => p.id === projectId);
    const parsed = proj?.repositoryUrl ? extractOwnerRepo(proj.repositoryUrl) : null;
    setRepoInput(parsed ? `${parsed.owner}/${parsed.repo}` : '');
    if (session?.token && projectId) {
      void loadSummary(session.token, projectId);
    }
  };

  const handleCreateProject = async (name: string) => {
    if (!session?.token) return;
    try {
      setError(null);
      const parsed = extractOwnerRepo(repoInput);
      const created = await createProject(session.token, {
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
      setError(err instanceof Error ? err.message : 'Unable to create project.');
    }
  };

  const runPipeline = async (useMock: boolean) => {
    if (!session?.token || !selectedProjectId) return;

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

      const result = await startHandover(session.token, {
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

      await loadSummary(session.token, selectedProjectId);

      setNotice(
        useMock
          ? `Instant demo ready: ${result.knowledgeGaps.length} gaps detected and ${result.interview.questions.length} interview questions generated.`
          : `Analyzed ${result.context.repository.fullName} (${result.context.fileCount} files) using ${result.gapDetectionMode} mode.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Handover pipeline failed.');
    } finally {
      setIsRunningPipeline(false);
      setPipelineMode(null);
    }
  };

  const handleSubmitAnswer = async (questionId: string, answerText: string) => {
    if (!session?.token || !interview) return;
    try {
      setIsSubmittingAnswer(true);
      setError(null);

      const result = await submitInterviewAnswer(session.token, interview.id, {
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
      setError(err instanceof Error ? err.message : 'Failed to save interview answer.');
    } finally {
      setIsSubmittingAnswer(false);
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

  // Auth Gate (Demo Sign-in)
  if (!session) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-2xl shadow-black/50 backdrop-blur">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 font-mono text-sm font-bold text-white shadow-lg shadow-indigo-500/25">
              DH
            </div>
            <div>
              <p className="font-mono text-[11px] font-semibold uppercase tracking-widest text-indigo-400">
                DevHandover AI
              </p>
              <h1 className="text-lg font-bold tracking-tight text-slate-50">
                Knowledge Handover Studio
              </h1>
            </div>
          </div>

          <p className="mb-6 text-sm leading-relaxed text-slate-400">
            Turn tribal codebase knowledge into a verified successor playbook. Detect undocumented risks, run an AI-led exit interview, and watch your Markdown handover brief write itself live.
          </p>

          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleDemoLogin()}
            disabled={authLoading}
            className="flex w-full items-center justify-between rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-60"
          >
            <span className="inline-flex items-center gap-2">
              <Sparkles className="h-4 w-4" />
              {authLoading ? 'Signing in to demo workspace…' : 'Enter Demo Studio'}
            </span>
            {authLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
          </button>

          <p className="mt-4 text-center text-[11px] text-slate-500">
            Connects to your local Express API via <code className="font-mono text-slate-400">/api/v1/auth/demo-login</code>
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <TopControlBar
        user={session.user}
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
        onSignOut={handleSignOut}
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
          />
        </div>
      </main>
    </div>
  );
}

export default App;
