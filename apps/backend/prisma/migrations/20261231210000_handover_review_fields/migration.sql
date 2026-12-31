-- Add reviewer metadata and feedback fields for the manager approval workflow
ALTER TABLE "handover_documents"
  ADD COLUMN "reviewedBy" TEXT,
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewFeedback" TEXT;

ALTER TABLE "handover_documents"
  ADD CONSTRAINT "handover_documents_reviewedBy_fkey"
  FOREIGN KEY ("reviewedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "handover_documents_reviewedBy_idx" ON "handover_documents"("reviewedBy");
