-- Persistent server-side session revocation list (multi-instance safe)
-- Stores SHA-256 hashes of logged-out JWTs until their natural expiration.
CREATE TABLE "revoked_sessions" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revoked_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "revoked_sessions_tokenHash_key" ON "revoked_sessions"("tokenHash");
CREATE INDEX "revoked_sessions_userId_idx" ON "revoked_sessions"("userId");
CREATE INDEX "revoked_sessions_expiresAt_idx" ON "revoked_sessions"("expiresAt");

ALTER TABLE "revoked_sessions"
  ADD CONSTRAINT "revoked_sessions_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
