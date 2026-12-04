import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  MessageSquare,
  Send,
  ShieldAlert,
  Sparkles,
  User,
} from 'lucide-react';
import {
  parseFilePaths,
  type Interview,
  type InterviewQuestion,
  type KnowledgeGap,
} from '../types/handover';

interface InterviewPanelProps {
  knowledgeGaps: KnowledgeGap[];
  interview: Interview | null;
  activeQuestionId: string | null;
  onSelectQuestion: (questionId: string) => void;
  onSubmitAnswer: (questionId: string, answerText: string) => Promise<void>;
  isSubmittingAnswer: boolean;
  isRunningPipeline: boolean;
}

function severityPillClasses(severity: string): string {
  switch (severity.toUpperCase()) {
    case 'CRITICAL':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
    case 'HIGH':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
    case 'MEDIUM':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
    default:
      return 'border-slate-700 bg-slate-800/80 text-slate-300';
  }
}

export function InterviewPanel({
  knowledgeGaps,
  interview,
  activeQuestionId,
  onSelectQuestion,
  onSubmitAnswer,
  isSubmittingAnswer,
  isRunningPipeline,
}: InterviewPanelProps) {
  const [gapsOpen, setGapsOpen] = useState(true);
  const [expandedGapId, setExpandedGapId] = useState<string | null>(null);
  const [draftAnswer, setDraftAnswer] = useState('');
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const questions = interview?.questions ?? [];
  const activeQuestion: InterviewQuestion | null =
    questions.find((q) => q.id === activeQuestionId) ??
    questions.find((q) => !q.isAnswered) ??
    null;

  // Show all answered questions plus the currently active unanswered question (one-by-one flow)
  const visibleQuestions = questions.filter(
    (q) => q.isAnswered || (activeQuestion && q.id === activeQuestion.id)
  );
  const unansweredCount = questions.filter((q) => !q.isAnswered).length;
  const allAnswered = questions.length > 0 && unansweredCount === 0;

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [visibleQuestions.length, activeQuestion?.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeQuestion || !draftAnswer.trim() || isSubmittingAnswer) return;
    const text = draftAnswer.trim();
    await onSubmitAnswer(activeQuestion.id, text);
    setDraftAnswer('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit(e);
    }
  };

  return (
    <section className="flex h-full min-h-[580px] flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-900/60 shadow-xl shadow-black/20">
      {/* Panel Header */}
      <div className="flex items-center justify-between border-b border-slate-800/90 bg-slate-900/90 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
              Proactive AI Exit Interview
            </h2>
            <p className="text-[11px] text-slate-400">
              Targeted questions grounded in codebase knowledge gaps
            </p>
          </div>
        </div>
        {questions.length > 0 && (
          <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
            {questions.length - unansweredCount}/{questions.length} answered
          </span>
        )}
      </div>

      {/* Collapsible Knowledge Gaps Tray */}
      <div className="border-b border-slate-800/90 bg-slate-950/40">
        <button
          type="button"
          onClick={() => setGapsOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-4 py-2.5 text-left transition hover:bg-slate-800/40"
        >
          <div className="flex items-center gap-2">
            {gapsOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
            )}
            <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-xs font-semibold text-slate-200">
              Detected Knowledge Gaps ({knowledgeGaps.length})
            </span>
          </div>
          <span className="text-[11px] text-slate-500">
            {gapsOpen ? 'Collapse' : 'Expand'}
          </span>
        </button>

        {gapsOpen && (
          <div className="max-h-44 overflow-y-auto px-4 pb-3">
            {knowledgeGaps.length === 0 ? (
              <p className="text-xs text-slate-500">
                Run <span className="text-indigo-300">Instant Demo</span> or{' '}
                <span className="text-slate-300">Analyze Repo</span> to detect undocumented areas.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {knowledgeGaps.map((gap) => {
                  const files = parseFilePaths(gap.filePaths);
                  const isExpanded = expandedGapId === gap.id;
                  return (
                    <div
                      key={gap.id}
                      className={`rounded-lg border transition ${
                        isExpanded
                          ? 'w-full border-slate-700 bg-slate-900/90 p-2.5'
                          : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedGapId(isExpanded ? null : gap.id)}
                        className={`flex w-full items-center gap-2 text-left ${
                          isExpanded ? '' : 'px-2.5 py-1.5'
                        }`}
                      >
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${severityPillClasses(
                            gap.severity
                          )}`}
                        >
                          {gap.severity}
                        </span>
                        <span className="truncate text-xs font-medium text-slate-200">
                          {gap.title}
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="mt-2 space-y-2 border-t border-slate-800 pt-2">
                          <p className="text-xs leading-relaxed text-slate-400">
                            {gap.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              {gap.category}
                            </span>
                            {files.map((filePath) => (
                              <span
                                key={filePath}
                                className="inline-flex items-center gap-1 rounded border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300"
                              >
                                <FileCode2 className="h-3 w-3" />
                                {filePath}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Chat Thread */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {isRunningPipeline ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/10">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-slate-200">
                Scanning repository &amp; generating exit interview…
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Mapping undocumented modules, tribal knowledge hotspots, and targeted questions.
              </p>
            </div>
          </div>
        ) : visibleQuestions.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-500">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div className="max-w-sm">
              <p className="text-sm font-semibold text-slate-200">
                No active exit interview
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Click <strong className="text-indigo-300">Run Instant Demo</strong> in the top bar for a zero-latency handover session, or enter a GitHub <code className="font-mono text-slate-300">owner/repo</code> and click <strong className="text-slate-200">Analyze Repo</strong>.
              </p>
            </div>
          </div>
        ) : (
          <>
            {visibleQuestions.map((q) => {
              const isCurrent = activeQuestion?.id === q.id && !q.isAnswered;
              return (
                <div key={q.id} className="space-y-2.5">
                  {/* AI Interviewer Bubble */}
                  <div className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                        isCurrent
                          ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-300'
                          : 'border-slate-800 bg-slate-800/80 text-slate-400'
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <div
                      className={`flex-1 rounded-xl border p-3.5 ${
                        isCurrent
                          ? 'border-indigo-500/40 bg-slate-900 shadow-lg shadow-indigo-950/30'
                          : 'border-slate-800/90 bg-slate-900/70'
                      }`}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-indigo-400">
                          Question {q.order} · {q.category.replace(/_/g, ' ')}
                        </span>
                        {q.isAnswered ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> Captured
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-300">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-sm leading-relaxed text-slate-100">{q.question}</p>
                    </div>
                  </div>

                  {/* Developer Answer Bubble */}
                  {q.isAnswered && q.answer && (
                    <div className="flex items-start justify-end gap-3 pl-8">
                      <div className="max-w-[90%] rounded-xl border border-indigo-500/30 bg-indigo-600/15 px-3.5 py-2.5 text-sm leading-relaxed text-indigo-100">
                        {q.answer}
                      </div>
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/20 text-indigo-300">
                        <User className="h-3.5 w-3.5" />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {allAnswered && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-center">
                <div className="mx-auto mb-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />
                </div>
                <p className="text-sm font-semibold text-emerald-200">
                  Exit Interview Complete!
                </p>
                <p className="mt-1 text-xs text-emerald-300/80">
                  All {questions.length} targeted questions have been captured into the live Handover Playbook on the right.
                </p>
              </div>
            )}

            {/* Quick jump pills for remaining unanswered questions */}
            {unansweredCount > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-slate-500">Up next:</span>
                {questions
                  .filter((q) => !q.isAnswered && q.id !== activeQuestion?.id)
                  .map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => onSelectQuestion(q.id)}
                      className="rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-400 transition hover:border-indigo-500/40 hover:text-indigo-300"
                    >
                      Q{q.order} ({q.category})
                    </button>
                  ))}
              </div>
            )}

            <div ref={chatEndRef} />
          </>
        )}
      </div>

      {/* Answer Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="border-t border-slate-800/90 bg-slate-950/70 p-3"
      >
        <div className="relative flex items-end gap-2">
          <textarea
            rows={2}
            value={draftAnswer}
            onChange={(e) => setDraftAnswer(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={!activeQuestion || isSubmittingAnswer || isRunningPipeline}
            placeholder={
              activeQuestion
                ? `Answer Q${activeQuestion.order} (Enter to submit, Shift+Enter for newline)...`
                : allAnswered
                  ? 'All questions answered — review your live playbook!'
                  : 'Start a handover session to begin the AI exit interview...'
            }
            className="max-h-32 min-h-[52px] flex-1 resize-none rounded-lg border border-slate-800 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!activeQuestion || !draftAnswer.trim() || isSubmittingAnswer || isRunningPipeline}
            className="inline-flex h-[52px] items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmittingAnswer ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">Send</span>
          </button>
        </div>
      </form>
    </section>
  );
}
