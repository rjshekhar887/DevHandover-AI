-- Replace global connection-level uniqueness (which prevented the same user and
-- GitHub connection from linking the same repository to two different projects)
-- with partial unique indexes covering only unlinked (projectId IS NULL) rows.
DROP INDEX IF EXISTS "repositories_githubConnectionId_githubId_key";
DROP INDEX IF EXISTS "repositories_githubConnectionId_fullName_key";

CREATE UNIQUE INDEX "repositories_unlinked_conn_githubId_key"
  ON "repositories"("githubConnectionId", "githubId")
  WHERE "projectId" IS NULL AND "githubConnectionId" IS NOT NULL;

CREATE UNIQUE INDEX "repositories_unlinked_conn_fullName_key"
  ON "repositories"("githubConnectionId", "fullName")
  WHERE "projectId" IS NULL AND "githubConnectionId" IS NOT NULL;

-- Prevent orphaned repository rows with neither project nor connection ownership.
ALTER TABLE "repositories"
  ADD CONSTRAINT "repositories_owner_required_check"
  CHECK ("projectId" IS NOT NULL OR "githubConnectionId" IS NOT NULL);
