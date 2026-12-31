-- Shared multi-instance rate limiting buckets (PostgreSQL-backed)
CREATE TABLE "rate_limit_buckets" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "resetAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "rate_limit_buckets_resetAt_idx" ON "rate_limit_buckets"("resetAt");

-- Shared multi-instance distributed concurrency locks with owner token & lease expiry
CREATE TABLE "operation_locks" (
    "key" TEXT NOT NULL,
    "ownerToken" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "operation_locks_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "operation_locks_expiresAt_idx" ON "operation_locks"("expiresAt");

-- Database-level guarantee: at most one active (PENDING or PROCESSING) ingestion
-- per repository across all backend instances.
CREATE UNIQUE INDEX "repository_ingestions_active_unique_idx"
  ON "repository_ingestions"("repositoryId")
  WHERE "status" IN ('PENDING', 'PROCESSING');
