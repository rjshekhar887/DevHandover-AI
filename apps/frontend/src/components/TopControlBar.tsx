import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  Loader2,
  LogOut,
  Plus,
  Sparkles,
  Zap,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { Project, SessionUser } from '../types/handover';

interface TopControlBarProps {
  user: SessionUser;
  projects: Project[];
  selectedProjectId: string;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  repoInput: string;
  onRepoInputChange: (value: string) => void;
  onAnalyzeRepo: () => void;
  onRunInstantDemo: () => void;
  isRunningPipeline: boolean;
  pipelineMode: 'ANALYZE' | 'DEMO' | null;
  gapsCount: number;
  interviewProgress: number;
  readinessScore: number;
  onSignOut: () => void;
}

export function TopControlBar({
  user,
  projects,
  selectedProjectId,
  onSelectProject,
  onCreateProject,
  repoInput,
  onRepoInputChange,
  onAnalyzeRepo,
  onRunInstantDemo,
  isRunningPipeline,
  pipelineMode,
  gapsCount,
  interviewProgress,
  readinessScore,
  onSignOut,
}: TopControlBarProps) {
  const [creating, setCreating] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [savingProject, setSavingProject] = useState(false);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    try {
      setSavingProject(true);
      await onCreateProject(trimmed);
      setNewProjectName('');
      setCreating(false);
    } finally {
      setSavingProject(false);
    }
  };

  const readinessTone =
    readinessScore >= 80
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : readinessScore >= 40
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : 'border-slate-700 bg-slate-800/70 text-slate-300';

  return (
    <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1680px] flex-col gap-3 px-4 py-3 lg:px-6">
        {/* Top Row: Brand + Metrics + User */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 font-mono text-xs font-bold tracking-tighter text-white shadow-lg shadow-indigo-500/20">
              DH
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-semibold tracking-tight text-slate-50">
                  DevHandover AI
                </h1>
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-indigo-300">
                  Knowledge Handover Studio
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Proactive exit interviews &amp; live successor playbooks
              </p>
            </div>
          </div>

          {/* Status Badges */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              <span className="text-slate-400">Gaps</span>
              <span className="font-mono font-semibold text-amber-200">{gapsCount}</span>
            </div>

            <div className="flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-xs font-medium text-indigo-200">
              <CheckCircle2 className="h-3.5 w-3.5 text-indigo-400" />
              <span className="text-slate-400">Interview</span>
              <span className="font-mono font-semibold text-indigo-200">{interviewProgress}%</span>
            </div>

            <div className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${readinessTone}`}>
              <ShieldCheck className="h-3.5 w-3.5" />
              <span className="text-slate-400">Readiness</span>
              <span className="font-mono font-semibold">{readinessScore}/100</span>
            </div>

            <div className="ml-2 hidden items-center gap-2 border-l border-slate-800 pl-3 sm:flex">
              <span className="text-xs text-slate-400">{user.name || user.email}</span>
              <button
                type="button"
                onClick={onSignOut}
                title="Sign out"
                className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Row: Project Selector + Repo Input + Action Triggers */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          {/* Project selector / quick create */}
          <div className="flex items-center gap-2 lg:min-w-[270px]">
            {creating ? (
              <form onSubmit={(e) => void handleCreateSubmit(e)} className="flex flex-1 items-center gap-1.5">
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="New project name..."
                  autoFocus
                  className="h-9 flex-1 rounded-lg border border-indigo-500/50 bg-slate-900 px-3 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <button
                  type="submit"
                  disabled={savingProject || !newProjectName.trim()}
                  className="inline-flex h-9 items-center rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
                >
                  {savingProject ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            ) : (
              <>
                <select
                  aria-label="Select project"
                  value={selectedProjectId}
                  onChange={(e) => onSelectProject(e.target.value)}
                  className="h-9 flex-1 rounded-lg border border-slate-800 bg-slate-900 px-3 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  {projects.length === 0 && <option value="">No projects yet</option>}
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  title="Quick-create project"
                  className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">New</span>
                </button>
              </>
            )}
          </div>

          {/* GitHub owner/repo input */}
          <div className="relative flex-1">
            <FolderGit2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={repoInput}
              onChange={(e) => onRepoInputChange(e.target.value)}
              placeholder="GitHub repo (owner/repo) — e.g. rjshekhar887/DevHandover-AI"
              className="h-9 w-full rounded-lg border border-slate-800 bg-slate-900 pl-9 pr-3 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          {/* Action Triggers */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onAnalyzeRepo}
              disabled={isRunningPipeline || !selectedProjectId}
              className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/90 px-3.5 text-xs font-semibold text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 lg:flex-none"
            >
              {isRunningPipeline && pipelineMode === 'ANALYZE' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              )}
              <span>Analyze Repo</span>
            </button>

            <button
              type="button"
              onClick={onRunInstantDemo}
              disabled={isRunningPipeline || !selectedProjectId}
              className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-4 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:from-indigo-500 hover:to-violet-500 disabled:cursor-not-allowed disabled:opacity-50 lg:flex-none"
            >
              {isRunningPipeline && pipelineMode === 'DEMO' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              <span>Run Instant Demo</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
