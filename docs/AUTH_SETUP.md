# Production Authentication Setup (Vercel + Render)

DevHandover AI uses **GitHub OAuth** with **HttpOnly signed session cookies** when `DEMO_MODE=false` (enforced in production).

## Required Credentials & Environment Variables

### Backend (Render)
- `NODE_ENV=production`
- `DEMO_MODE=false`
- `DATABASE_URL=postgresql://...`
- `JWT_SECRET=<32+ random bytes>`
- `OAUTH_TOKEN_ENCRYPTION_KEY=<64 hex chars / 32 random bytes>`
- `OAUTH_TOKEN_ENCRYPTION_KEY_ID=v1`
- `GITHUB_CLIENT_ID=<from GitHub OAuth App>`
- `GITHUB_CLIENT_SECRET=<from GitHub OAuth App>`
- `GITHUB_CALLBACK_URL=https://<your-render-backend>/api/v1/github/callback`
- `CORS_ORIGIN=https://<your-vercel-frontend>` (supports comma-separated origins)
- `CORS_CREDENTIALS=true`

### Frontend (Vercel)
- `VITE_API_BASE_URL=https://<your-render-backend>`

### GitHub OAuth App Settings
- **Homepage URL:** `https://<your-vercel-frontend>`
- **Authorization callback URL:** `https://<your-render-backend>/api/v1/github/callback`

## Security Architecture

- **Cookie attributes:** In production (`NODE_ENV=production`), `devhandover_session` and `github_oauth_binding` are set with `HttpOnly`, `Secure`, and `SameSite=None` to support cross-site Vercel → Render requests. In local development, they use `HttpOnly` and `SameSite=Lax`.
- **CSRF defense:** OAuth callbacks validate a persistent, expiring, single-use SHA-256-hashed `OAuthState` bound to its `intent` (`LOGIN` vs `LINK`) and the HttpOnly browser-binding cookie. Cookie-authenticated state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) verify the `Origin`/`Referer` header against `CORS_ORIGIN`.
- **Account identity & isolation:** Sign-in uses minimal identity scope (`read:user user:email`) and identifies users strictly by stable GitHub user ID (`githubId`). Existing accounts are never auto-merged by matching email; linking (`GET /api/v1/github/auth`) requires an active session and rejects GitHub IDs already linked to another user.
- **No tokens in URLs or logs:** Neither GitHub OAuth access tokens nor application JWTs are placed in redirect URLs or logs. Stored GitHub tokens are encrypted with AES-256-GCM.
