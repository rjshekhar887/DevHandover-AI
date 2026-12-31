# PostgreSQL Migration & OAuth Token Security Guide

## Fresh Production Setup

1. Generate required secrets:
   ```bash
   node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
   node -e "console.log('OAUTH_TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Configure `.env` with `DATABASE_URL` pointing to PostgreSQL, `JWT_SECRET`, `OAUTH_TOKEN_ENCRYPTION_KEY`, and `OAUTH_TOKEN_ENCRYPTION_KEY_ID=v1`.
3. Apply version-controlled migrations (never use `db push` in production):
   ```bash
   npm run db:migrate:deploy --workspace=apps/backend
   ```

## Migrating Existing SQLite Data Safely

The source SQLite file is **never modified or deleted**.

1. Back up the SQLite database file:
   ```bash
   cp apps/backend/prisma/dev.db apps/backend/prisma/dev.db.backup
   ```
2. Export tables from SQLite into a JSON file (e.g. `sqlite-export.json`) containing top-level arrays matching table names: `users`, `workspaces`, `workspace_members`, `projects`, `github_connections`, `repositories`, `repository_files`, `repository_ingestions`, `project_analyses`, `knowledge_gaps`, `project_risks`, `interviews`, `interview_questions`, `handover_documents`, `evidence`.
3. Run PostgreSQL migrations on the target database:
   ```bash
   DATABASE_URL="postgresql://..." npm run db:migrate:deploy --workspace=apps/backend
   ```
4. Import rows idempotently (plaintext OAuth tokens are encrypted automatically with AES-256-GCM during import):
   ```bash
   SQLITE_EXPORT_PATH=./sqlite-export.json \
   DATABASE_URL="postgresql://..." \
   OAUTH_TOKEN_ENCRYPTION_KEY="<64-hex-key>" \
   npm run db:migrate:sqlite --workspace=apps/backend
   ```
5. Verify row counts and application health (`/ready`) before switching traffic. Keep `dev.db.backup` until the rollback window closes.

## OAuth Token Encryption Key Rotation

1. Generate a new 32-byte key (`v2`):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Deploy with:
   - `OAUTH_TOKEN_ENCRYPTION_KEY=<new-v2-key>`
   - `OAUTH_TOKEN_ENCRYPTION_KEY_ID=v2`
   - `OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS=v1:<old-v1-key>`
3. Run the rotation job:
   ```bash
   npm run db:rotate-tokens --workspace=apps/backend
   ```
4. Confirm all tokens are re-encrypted under `v2`, then remove `v1` from `OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS`.
