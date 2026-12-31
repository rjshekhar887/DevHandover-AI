import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewPanel } from './ReviewPanel';
import type { HandoverDocument } from '../types/handover';

const baseDoc: HandoverDocument = {
  id: 'doc-1',
  projectId: 'proj-1',
  title: 'Atlas Handover',
  status: 'IN_REVIEW',
  generatedBy: 'AI_ASSISTED',
  updatedAt: '2026-12-31T10:00:00.000Z',
};

describe('ReviewPanel interactive DOM behavior', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows empty state when no handover document exists', () => {
    render(
      <ReviewPanel
        handoverDocument={null}
        currentUserRole="OWNER"
        isSubmitting={false}
        error={null}
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.getByText(/no handover document draft yet/i)).toBeInTheDocument();
  });

  it('lets a manager approve an IN_REVIEW document with optional feedback', async () => {
    const onApprove = vi.fn().mockResolvedValue(undefined);
    render(
      <ReviewPanel
        handoverDocument={baseDoc}
        currentUserRole="OWNER"
        isSubmitting={false}
        error={null}
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={onApprove}
        onRequestChanges={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText(/review feedback/i), {
      target: { value: 'Looks thorough and ready.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /approve handover/i }));

    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith('Looks thorough and ready.');
    });
  });

  it('requires feedback before requesting changes and calls callback when provided', async () => {
    const onRequestChanges = vi.fn().mockResolvedValue(undefined);
    render(
      <ReviewPanel
        handoverDocument={baseDoc}
        currentUserRole="OWNER"
        isSubmitting={false}
        error={null}
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={onRequestChanges}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /request changes/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/feedback is required/i);
    expect(onRequestChanges).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/review feedback/i), {
      target: { value: 'Document database rollback steps.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /request changes/i }));

    await waitFor(() => {
      expect(onRequestChanges).toHaveBeenCalledWith('Document database rollback steps.');
    });
  });

  it('hides approval buttons for non-manager MEMBER/VIEWER roles', () => {
    render(
      <ReviewPanel
        handoverDocument={baseDoc}
        currentUserRole="MEMBER"
        isSubmitting={false}
        error={null}
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: /approve handover/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
    expect(screen.getByText(/awaiting manager approval/i)).toBeInTheDocument();
  });

  it('disables buttons during submission to prevent duplicate requests', () => {
    render(
      <ReviewPanel
        handoverDocument={baseDoc}
        currentUserRole="OWNER"
        isSubmitting={true}
        error={null}
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /approve handover/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /request changes/i })).toBeDisabled();
    expect(screen.getByLabelText(/review feedback/i)).toBeDisabled();
  });

  it('renders error alert on failed request and refreshed APPROVED metadata on success', () => {
    const { rerender } = render(
      <ReviewPanel
        handoverDocument={baseDoc}
        currentUserRole="OWNER"
        isSubmitting={false}
        error="Only IN_REVIEW documents can be reviewed"
        successMessage={null}
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/only in_review documents/i);
    expect(screen.getByTestId('document-review-status')).toHaveTextContent('IN_REVIEW');

    rerender(
      <ReviewPanel
        handoverDocument={{
          ...baseDoc,
          status: 'APPROVED',
          approvedAt: '2026-12-31T12:00:00.000Z',
          reviewer: { id: 'mgr-1', name: 'Jordan Lee', email: 'jordan@example.test' },
          reviewFeedback: 'Approved for handover.',
        }}
        currentUserRole="OWNER"
        isSubmitting={false}
        error={null}
        successMessage="Handover document approved."
        onSubmitForReview={vi.fn()}
        onApprove={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.getByTestId('document-review-status')).toHaveTextContent('APPROVED');
    expect(screen.getByText(/jordan lee/i)).toBeInTheDocument();
    expect(screen.getByText(/approved for handover/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/handover document approved/i);
  });
});
