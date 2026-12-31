import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquareWarning,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { HandoverDocument } from '../types/handover';

interface ReviewPanelProps {
  handoverDocument: HandoverDocument | null;
  currentUserRole?: 'OWNER' | 'MEMBER' | 'VIEWER';
  isSubmitting: boolean;
  error: string | null;
  successMessage: string | null;
  onSubmitForReview: () => Promise<void>;
  onApprove: (feedback?: string) => Promise<void>;
  onRequestChanges: (feedback: string) => Promise<void>;
}

const STATUS_STYLES: Record<string, string> = {
  DRAFT: 'border-slate-700 bg-slate-800 text-slate-300',
  IN_REVIEW: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  APPROVED: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  PUBLISHED: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
};

export function ReviewPanel({
  handoverDocument,
  currentUserRole,
  isSubmitting,
  error,
  successMessage,
  onSubmitForReview,
  onApprove,
  onRequestChanges,
}: ReviewPanelProps) {
  const [feedback, setFeedback] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!handoverDocument) {
    return (
      <div className="border-t border-slate-800/90 bg-slate-950/60 px-4 py-3 text-xs text-slate-400">
        No handover document draft yet. Answer an interview question to create one before requesting manager review.
      </div>
    );
  }

  const status = handoverDocument.status.toUpperCase();
  const canSubmit = (currentUserRole === 'OWNER' || currentUserRole === 'MEMBER') && status === 'DRAFT';
  const canReview = currentUserRole === 'OWNER' && status === 'IN_REVIEW';
  const reviewerLabel =
    handoverDocument.reviewer?.name ||
    handoverDocument.reviewer?.email ||
    handoverDocument.approver?.name ||
    handoverDocument.approver?.email ||
    null;

  const handleApproveClick = async () => {
    setValidationError(null);
    await onApprove(feedback.trim() || undefined);
    setFeedback('');
  };

  const handleRequestChangesClick = async () => {
    const trimmed = feedback.trim();
    if (!trimmed) {
      setValidationError('Feedback is required when requesting changes.');
      return;
    }
    setValidationError(null);
    await onRequestChanges(trimmed);
    setFeedback('');
  };

  return (
    <div
      data-testid="handover-review-panel"
      className="border-t border-slate-800/90 bg-slate-950/70 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <ShieldCheck className="h-4 w-4 text-indigo-400" />
          <span className="font-semibold text-slate-200">Manager Review</span>
          <span
            data-testid="document-review-status"
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
              STATUS_STYLES[status] || STATUS_STYLES.DRAFT
            }`}
          >
            {status}
          </span>
        </div>

        {canSubmit && (
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => void onSubmitForReview()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            <span>Submit for Review</span>
          </button>
        )}

        {status === 'IN_REVIEW' && currentUserRole !== 'OWNER' && (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
            <Clock className="h-3.5 w-3.5" />
            Awaiting manager approval
          </span>
        )}
      </div>

      {/* Reviewer metadata & feedback from previous decision */}
      {(reviewerLabel || handoverDocument.reviewFeedback || handoverDocument.approvedAt) && (
        <div className="mt-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-300">
          {reviewerLabel && (
            <p className="text-slate-400">
              {status === 'APPROVED' ? 'Approved by ' : 'Last reviewed by '}
              <span className="font-medium text-slate-200">{reviewerLabel}</span>
              {(handoverDocument.approvedAt || handoverDocument.reviewedAt) && (
                <> on {new Date(handoverDocument.approvedAt || handoverDocument.reviewedAt!).toLocaleString()}</>
              )}
            </p>
          )}
          {handoverDocument.reviewFeedback && (
            <p className="mt-1 text-slate-200">Feedback: {handoverDocument.reviewFeedback}</p>
          )}
        </div>
      )}

      {/* Manager decision controls */}
      {canReview && (
        <div className="mt-2.5 space-y-2">
          <textarea
            aria-label="Review feedback"
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="Optional note for approval, or required feedback when requesting changes…"
            disabled={isSubmitting}
            className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleApproveClick()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>Approve Handover</span>
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handleRequestChangesClick()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <MessageSquareWarning className="h-3.5 w-3.5" />
              <span>Request Changes</span>
            </button>
          </div>
        </div>
      )}

      {(validationError || error) && (
        <div role="alert" className="mt-2 flex items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{validationError || error}</span>
        </div>
      )}

      {successMessage && !error && !validationError && (
        <div role="status" className="mt-2 flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>{successMessage}</span>
        </div>
      )}
    </div>
  );
}
