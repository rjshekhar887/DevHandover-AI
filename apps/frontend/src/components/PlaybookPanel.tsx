import { useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCode2,
  FileText,
  Link2,
} from 'lucide-react';
import {
  parseFilePaths,
  type HandoverDocument,
  type KnowledgeGap,
  type TranscriptEntry,
} from '../types/handover';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ReviewPanel } from './ReviewPanel';

interface PlaybookPanelProps {
  projectName: string;
  markdownPreview: string;
  transcript: TranscriptEntry[];
  knowledgeGaps: KnowledgeGap[];
  documentStatus?: string;
  handoverDocument?: HandoverDocument | null;
  currentUserRole?: 'OWNER' | 'MEMBER' | 'VIEWER';
  isReviewSubmitting?: boolean;
  reviewError?: string | null;
  reviewSuccess?: string | null;
  onSubmitForReview?: () => Promise<void>;
  onApproveDocument?: (feedback?: string) => Promise<void>;
  onRequestChanges?: (feedback: string) => Promise<void>;
}

const QUESTION_TO_GAP_CATEGORIES: Record<string, string[]> = {
  ARCHITECTURE: ['ARCHITECTURE'],
  TRIBAL_KNOWLEDGE: ['DOCUMENTATION', 'BUSINESS_LOGIC'],
  TESTING: ['TESTING'],
  DEPLOYMENT: ['DEPLOYMENT'],
  SECURITY: ['SECURITY'],
  GOTCHAS: ['PERFORMANCE', 'BUSINESS_LOGIC'],
  BUSINESS_LOGIC: ['BUSINESS_LOGIC'],
  DEPENDENCIES: ['INTEGRATION'],
};

function matchGapForEntry(entry: TranscriptEntry, gaps: KnowledgeGap[]): KnowledgeGap | null {
  if (gaps.length === 0) return null;
  const qLower = entry.question.toLowerCase();

  // 1. Direct title mention inside the question text
  const byTitle = gaps.find((g) => qLower.includes(g.title.toLowerCase()));
  if (byTitle) return byTitle;

  // 2. Category mapping match
  const mappedCategories = QUESTION_TO_GAP_CATEGORIES[entry.category] ?? [entry.category];
  const byCategory = gaps.find((g) => mappedCategories.includes(g.category));
  if (byCategory) return byCategory;

  // 3. Fallback by order index
  return gaps[entry.order - 1] ?? null;
}

function severityBadge(severity: string): string {
  switch (severity.toUpperCase()) {
    case 'CRITICAL':
      return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
    case 'HIGH':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
    case 'MEDIUM':
      return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

export function PlaybookPanel({
  projectName,
  markdownPreview,
  transcript,
  knowledgeGaps,
  documentStatus,
  handoverDocument = null,
  currentUserRole,
  isReviewSubmitting = false,
  reviewError = null,
  reviewSuccess = null,
  onSubmitForReview,
  onApproveDocument,
  onRequestChanges,
}: PlaybookPanelProps) {
  const [activeTab, setActiveTab] = useState<'document' | 'qa'>('document');
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!markdownPreview) return;
    try {
      await navigator.clipboard.writeText(markdownPreview);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored silently
    }
  };

  const handleDownload = () => {
    if (!markdownPreview) return;
    const slug = projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'handover';
    const blob = new Blob([markdownPreview], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${slug}-handover-playbook.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="flex h-full min-h-[580px] flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-900/60 shadow-xl shadow-black/20">
      {/* Header with Tabs & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/90 px-4 py-2.5">
        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('document')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'document'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>Live Handover Document</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('qa')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'qa'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Successor Q&amp;A Preview</span>
            {transcript.length > 0 && (
              <span className="rounded bg-black/25 px-1.5 py-0.5 font-mono text-[10px]">
                {transcript.filter((t) => t.isAnswered).length}/{transcript.length}
              </span>
            )}
          </button>
        </div>

        {/* Copy & Download Actions */}
        <div className="flex items-center gap-1.5">
          {documentStatus && (
            <span className="mr-1 hidden rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-300 xl:inline-flex">
              {documentStatus}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!markdownPreview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy Markdown</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            disabled={!markdownPreview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download .md</span>
          </button>
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-5">
        {activeTab === 'document' ? (
          markdownPreview ? (
            <article className="mx-auto max-w-3xl">
              <MarkdownRenderer markdown={markdownPreview} />
            </article>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-500">
                <FileText className="h-5 w-5" />
              </div>
              <div className="max-w-sm">
                <p className="text-sm font-semibold text-slate-200">
                  Live Handover Playbook Preview
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  As soon as you run analysis and answer interview questions, your structured Markdown handover document renders here in real time.
                </p>
              </div>
            </div>
          )
        ) : transcript.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-500">
              <Link2 className="h-5 w-5" />
            </div>
            <div className="max-w-sm">
              <p className="text-sm font-semibold text-slate-200">
                No Q&amp;A evidence trail yet
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Start an interview to trace each successor Q&amp;A back to the exact codebase knowledge gap and file evidence it resolves.
              </p>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {transcript.map((entry) => {
              const linkedGap = matchGapForEntry(entry, knowledgeGaps);
              const evidenceFiles = parseFilePaths(linkedGap?.filePaths);
              return (
                <article
                  key={entry.questionId}
                  className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-4 transition hover:border-slate-700/90"
                >
                  {/* Linked Gap Header */}
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                        Q{entry.order}
                      </span>
                      <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                        {entry.category.replace(/_/g, ' ')}
                      </span>
                      {linkedGap && (
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${severityBadge(
                            linkedGap.severity
                          )}`}
                        >
                          {linkedGap.severity}
                        </span>
                      )}
                    </div>

                    {entry.isAnswered ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Resolved
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                        <Clock className="h-3 w-3" />
                        Pending
                      </span>
                    )}
                  </div>

                  {/* Question & Answer */}
                  <h3 className="text-sm font-semibold leading-snug text-slate-100">
                    {entry.question}
                  </h3>

                  <div
                    className={`mt-2.5 rounded-lg border px-3.5 py-2.5 text-sm leading-relaxed ${
                      entry.isAnswered && entry.answer
                        ? 'border-emerald-500/20 bg-emerald-500/5 text-slate-200'
                        : 'border-slate-800 bg-slate-900/50 italic text-slate-500'
                    }`}
                  >
                    {entry.isAnswered && entry.answer
                      ? entry.answer
                      : 'Awaiting departing developer response in the left panel.'}
                  </div>

                  {/* Codebase Gap Evidence Link */}
                  {linkedGap && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-400">
                      <span className="inline-flex items-center gap-1 font-medium text-slate-300">
                        <Link2 className="h-3 w-3 text-indigo-400" />
                        Gap: {linkedGap.title}
                      </span>
                      {evidenceFiles.map((filePath) => (
                        <span
                          key={filePath}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300"
                        >
                          <FileCode2 className="h-3 w-3" />
                          {filePath}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {onSubmitForReview && onApproveDocument && onRequestChanges && (
        <ReviewPanel
          handoverDocument={handoverDocument}
          currentUserRole={currentUserRole}
          isSubmitting={isReviewSubmitting}
          error={reviewError}
          successMessage={reviewSuccess}
          onSubmitForReview={onSubmitForReview}
          onApprove={onApproveDocument}
          onRequestChanges={onRequestChanges}
        />
      )}
    </section>
  );
}
