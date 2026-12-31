import { AlertCircle, ArrowRight, Loader2, LogIn, Sparkles } from 'lucide-react';
import type { AuthConfig } from '../lib/api';

interface AuthGateProps {
  checkingSession: boolean;
  authConfig: AuthConfig | null;
  error: string | null;
  authLoading: boolean;
  onGitHubSignIn: () => void;
  onDemoLogin: () => void;
}

export function AuthGate({
  checkingSession,
  authConfig,
  error,
  authLoading,
  onGitHubSignIn,
  onDemoLogin,
}: AuthGateProps) {
  if (checkingSession) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-300">
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
          <span>Checking session…</span>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 shadow-2xl shadow-black/50 backdrop-blur">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 font-mono text-sm font-bold text-white shadow-lg shadow-indigo-500/25">
            DH
          </div>
          <div>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-widest text-indigo-400">
              DevHandover AI
            </p>
            <h1 className="text-lg font-bold tracking-tight text-slate-50">
              Knowledge Handover Studio
            </h1>
          </div>
        </div>

        <p className="mb-6 text-sm leading-relaxed text-slate-400">
          Turn tribal codebase knowledge into a verified successor playbook. Detect undocumented risks, run an AI-led exit interview, and watch your Markdown handover brief write itself live.
        </p>

        {error && (
          <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-col gap-3">
          {authConfig?.githubOAuthEnabled !== false && (
            <button
              type="button"
              onClick={onGitHubSignIn}
              className="flex w-full items-center justify-between rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-500/25 transition hover:from-indigo-500 hover:to-violet-500"
            >
              <span className="inline-flex items-center gap-2">
                <LogIn className="h-4 w-4" />
                Sign in with GitHub
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>
          )}

          {authConfig?.demoMode && (
            <button
              type="button"
              onClick={onDemoLogin}
              disabled={authLoading}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700 bg-slate-800/80 px-5 py-3 text-sm font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
            >
              <span className="inline-flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                {authLoading ? 'Signing in to demo workspace…' : 'Enter Demo Studio'}
              </span>
              {authLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
            </button>
          )}
        </div>

        <p className="mt-4 text-center text-[11px] text-slate-500">
          Secure session cookies via <code className="font-mono text-slate-400">/api/v1/auth/github</code>
        </p>
      </div>
    </main>
  );
}
