# Production Authentication Setup (Vercel + Render)

Requires **Node.js 24 LTS (`>=24.15.0 <25`)** across local development, CI, and Docker build/runtime images.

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

- **Third-party cookie blocking (IMPORTANT for Vercel + Render):** Modern browsers (Safari ITP, Firefox ETP, Chrome third-party cookie controls) can block `SameSite=None` cookies across different eTLD+1 domains such as `*.vercel.app` → `*.onrender.com`. For reliable production auth, use **one** of these two first-party setups:
  1. **Recommended — Same-origin Vercel rewrite proxy:** Keep `VITE_API_BASE_URL` empty on Vercel and add a `vercel.json` rewrite proxying `/api/:path*` to `https://<your-render-backend>/api/:path*`. Set `COOKIE_SAME_SITE=lax` on Render. Cookies remain strictly first-party (`HttpOnly`, `Secure`, `SameSite=Lax`).
  2. **Same-site custom domain:** Serve frontend at `https://app.yourdomain.com` and backend at `https://api.yourdomain.com`. Set `COOKIE_SAME_SITE=lax` and `COOKIE_DOMAIN=.yourdomain.com` on Render.
- **Fallback cross-site cookies:** When neither option above is used (`COOKIE_SAME_SITE` unset in production), cookies default to `HttpOnly`, `Secure`, and `SameSite=None`, which may be blocked when third-party cookies are disabled in the user's browser.
- **Server-side session revocation on logout:** `POST /api/v1/auth/logout` stores a SHA-256 hash of the active JWT in the PostgreSQL `revoked_sessions` table and clears the browser cookie. `requireAuth` rejects any revoked cookie or Bearer token with `401` across all backend instances.
- **CSRF defense:** OAuth callbacks validate a persistent, expiring, single-use SHA-256-hashed `OAuthState` bound to its `intent` (`LOGIN` vs `LINK`) and the HttpOnly browser-binding cookie. Cookie-authenticated state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) verify the `Origin`/`Referer` header against `CORS_ORIGIN`.
- **Account identity & scope preservation:** Sign-in uses minimal identity scope (`read:user user:email`) and identifies users strictly by stable GitHub user ID (`githubId`). Existing accounts are never auto-merged by matching email; linking (`GET /api/v1/github/auth`) requires an active session and rejects GitHub IDs already linked to another user. Re-signing in with minimal identity scopes **never** overwrites an existing higher-permission (e.g. `repo`-scoped) token.
- **No tokens in URLs or logs:** Neither GitHub OAuth access tokens nor application JWTs are placed in redirect URLs or logs. Stored GitHub tokens are encrypted with AES-256-GCM.

## Reliability, Proxy & Multi-Instance Configuration

- **`TRUST_PROXY`** (do **not** assume `1` is universally safe, and do **not** allow clients to bypass the edge proxy directly when using hop counts > 0):
  - `0` — local development / direct traffic (no reverse proxy); spoofed `X-Forwarded-For` headers are ignored.
  - `1` — single edge proxy **only** when direct origin access is blocked (e.g. direct browser → Render edge).
  - `2` — two proxies **only** when the Render service is not called directly in parallel (e.g. all browser traffic routed strictly through Vercel rewrite proxy → Render).
  - **Warning:** If Render is simultaneously reachable both directly and through Vercel, a numeric hop count lets direct callers spoof one forwarding hop. Use a single ingress path (either all traffic via custom domain `api.yourdomain.com` with `TRUST_PROXY=1`, or all traffic via Vercel proxy).
- **`RATE_LIMIT_STORE=postgres`** (default): shared atomic rate-limit buckets stored in PostgreSQL (`rate_limit_buckets`). `apiRateLimiter` runs after `attachUserIfPresent` so authenticated traffic is keyed by `userId` while unauthenticated traffic falls back to IP.
- **`OPERATION_LOCK_TTL_MS=300000`**: lease duration for PostgreSQL distributed locks (`operation_locks`) preventing overlapping analysis/handover jobs across instances, with safe owner-token release and expired-lease recovery.
- **Database-enforced ingestion uniqueness:** `repository_ingestions_active_unique_idx` guarantees at most one `PENDING`/`PROCESSING` ingestion per repository across all backend instances.
- **Timeouts & retries:** `GITHUB_REQUEST_TIMEOUT_MS=15000` (bounded retries on idempotent GETs only) and `LLM_REQUEST_TIMEOUT_MS=45000` (`retries: 0` so billable LLM POSTs are never blindly repeated). Timeouts remain active through response-body consumption.
