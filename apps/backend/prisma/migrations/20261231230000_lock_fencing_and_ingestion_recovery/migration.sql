-- Add monotonically increasing fencing token to distributed operation locks
-- so stalled workers whose leases expired cannot commit stale results.
ALTER TABLE "operation_locks"
  ADD COLUMN "fencingToken" BIGINT NOT NULL DEFAULT 1;

-- Add heartbeat timestamp to repository ingestions so crashed/stalled jobs
-- can be recovered safely without interrupting live workers.
ALTER TABLE "repository_ingestions"
  ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);

CREATE INDEX "repository_ingestions_status_lastHeartbeatAt_idx"
  ON "repository_ingestions"("status", "lastHeartbeatAt");
