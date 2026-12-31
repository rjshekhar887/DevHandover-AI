-- Allow persistent OAuth states for unauthenticated LOGIN flow as well as
-- authenticated LINK flow, binding every state explicitly to its intent.
ALTER TABLE "oauth_states"
  ADD COLUMN "intent" TEXT NOT NULL DEFAULT 'LINK';

ALTER TABLE "oauth_states"
  ALTER COLUMN "userId" DROP NOT NULL;

CREATE INDEX "oauth_states_intent_idx" ON "oauth_states"("intent");
