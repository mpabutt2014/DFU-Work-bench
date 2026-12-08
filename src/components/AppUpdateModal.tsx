import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clipboard,
  Download,
  ExternalLink,
  GitBranch,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { AppUpdateStatus } from '../types';

export const APP_VERSION = '2.1.0';
const REPO_STORAGE_KEY = 'appledfu_github_repo';
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface AppUpdateModalProps {
  open: boolean;
  onClose: () => void;
}

function compareSemver(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function isSafeGithubUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (
      u.protocol === 'https:' &&
      (u.hostname === 'github.com' ||
        u.hostname === 'objects.githubusercontent.com' ||
        u.hostname === 'release-assets.githubusercontent.com')
    ) {
      return u.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function detectTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({ open, onClose }) => {
  const [repoInput, setRepoInput] = useState<string>(() => {
    try {
      return localStorage.getItem(REPO_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedBuildCmd, setCopiedBuildCmd] = useState(false);

  const [updateState, setUpdateState] = useState<AppUpdateStatus>(() => ({
    currentVersion: APP_VERSION,
    repoSlug: (() => {
      try {
        return localStorage.getItem(REPO_STORAGE_KEY) || '';
      } catch {
        return '';
      }
    })(),
    status: 'idle',
    latestVersion: null,
    releaseNotes: null,
    releaseUrl: null,
    dmgDownloadUrl: null,
    publishedAt: null,
    errorMessage: null,
    isTauriRuntime: detectTauriRuntime(),
  }));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleCheckUpdates = async () => {
    const trimmed = repoInput.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
    if (!REPO_SLUG_RE.test(trimmed)) {
      setUpdateState((prev) => ({
        ...prev,
        status: 'error',
        errorMessage: 'Enter a valid GitHub repository in owner/repo format (e.g. yourname/appledfu-workbench).',
      }));
      return;
    }

    try {
      localStorage.setItem(REPO_STORAGE_KEY, trimmed);
    } catch {
      // ignore storage failure
    }

    setUpdateState((prev) => ({
      ...prev,
      repoSlug: trimmed,
      status: 'checking',
      errorMessage: null,
    }));

    try {
      const apiUrl = `https://api.github.com/repos/${trimmed}/releases/latest`;
      const res = await fetch(apiUrl, {
        headers: { Accept: 'application/vnd.github+json' },
      });

      if (res.status === 404) {
        setUpdateState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage: `No published GitHub Releases found for ${trimmed}. Push a version tag (e.g. v${APP_VERSION}) to trigger the macOS release workflow.`,
        }));
        return;
      }

      if (!res.ok) {
        setUpdateState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage: `GitHub Releases API returned HTTP ${res.status}. Verify the repository is public or try again shortly.`,
        }));
        return;
      }

      const data = (await res.json()) as {
        tag_name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };

      const latestTag = (data.tag_name || '').replace(/^v/i, '') || APP_VERSION;
      const dmgAsset = (data.assets || []).find((a) =>
        (a.name || '').toLowerCase().endsWith('.dmg')
      );
      const safeReleaseUrl = isSafeGithubUrl(data.html_url);
      const safeDmgUrl = isSafeGithubUrl(dmgAsset?.browser_download_url);
      const isNewer = compareSemver(latestTag, APP_VERSION) > 0;

      setUpdateState((prev) => ({
        ...prev,
        status: isNewer ? 'update_available' : 'up_to_date',
        latestVersion: latestTag,
        releaseNotes: data.body?.trim() || 'No changelog summary provided for this release.',
        releaseUrl: safeReleaseUrl,
        dmgDownloadUrl: safeDmgUrl,
        publishedAt: data.published_at || null,
        errorMessage: null,
      }));
    } catch (err) {
      setUpdateState((prev) => ({
        ...prev,
        status: 'error',
        errorMessage:
          err instanceof Error
            ? `Could not reach GitHub Releases: ${err.message}`
            : 'Network error while checking GitHub Releases.',
      }));
    }
  };

  const handleCopyReleaseCmd = async () => {
    const nextPatch = `v${APP_VERSION.split('.').slice(0, 2).join('.')}.${Number(APP_VERSION.split('.')[2] || 0) + 1}`;
    const cmd = `git tag ${nextPatch} && git push origin ${nextPatch}`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleCopyLocalBuildCmd = async () => {
    const cmd = 'chmod +x build_macos_apps.sh Build_MacOS_Apps.command && ./build_macos_apps.sh';
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedBuildCmd(true);
      window.setTimeout(() => setCopiedBuildCmd(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-updates-modal-title"
    >
      <div className="animate-modal-enter w-full max-w-xl rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] shadow-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-blue-600/30 bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <Package className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="app-updates-modal-title"
                className="text-sm font-semibold text-[var(--wb-text)]"
              >
                macOS Desktop Build &amp; GitHub Auto-Updates
              </h2>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                Current v{updateState.currentVersion} ·{' '}
                {updateState.isTauriRuntime ? 'Tauri macOS App' : 'Web Workbench + Local Bridge'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--wb-text-muted)] hover:bg-[var(--wb-elevated)] hover:text-[var(--wb-text)]"
            aria-label="Close updates dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* GitHub Repository Input */}
          <div className="space-y-2">
            <label
              htmlFor="github-repo-input"
              className="block text-xs font-medium text-[var(--wb-text-secondary)]"
            >
              GitHub Releases Repository (`owner/repo`)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="github-repo-input"
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCheckUpdates();
                }}
                placeholder="your-github-username/appledfu-workbench"
                className="flex-1 min-w-[220px] rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-2 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={updateState.status === 'checking'}
                onClick={() => void handleCheckUpdates()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${updateState.status === 'checking' ? 'animate-spin' : ''}`}
                />
                <span>{updateState.status === 'checking' ? 'Checking...' : 'Check Updates'}</span>
              </button>
            </div>
            <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
              Connected to GitHub Actions macOS release builds. Installed Tauri `.app` bundles verify Ed25519 signatures against `latest.json` before installing.
            </p>
          </div>

          {/* Update Check Result */}
          {updateState.status === 'error' && updateState.errorMessage && (
            <div className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>{updateState.errorMessage}</span>
            </div>
          )}

          {updateState.status === 'up_to_date' && (
            <div className="flex items-start gap-2.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs text-emerald-900 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">
                  Up to date — v{updateState.currentVersion} matches latest release (v{updateState.latestVersion}).
                </div>
                {updateState.releaseUrl && (
                  <a
                    href={updateState.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-700 dark:text-emerald-300 underline underline-offset-2"
                  >
                    <span>View Release on GitHub</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          )}

          {updateState.status === 'update_available' && (
            <div className="rounded-md border border-blue-500/40 bg-blue-500/5 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-700 dark:text-blue-300">
                  <Sparkles className="h-4 w-4" />
                  <span>New Release Available: v{updateState.latestVersion}</span>
                </div>
                {updateState.publishedAt && (
                  <span className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                    {new Date(updateState.publishedAt).toLocaleDateString()}
                  </span>
                )}
              </div>

              {updateState.releaseNotes && (
                <div className="max-h-32 overflow-auto rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3 font-mono text-[11px] text-[var(--wb-text-secondary)] whitespace-pre-wrap">
                  {updateState.releaseNotes}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {updateState.dmgDownloadUrl && (
                  <a
                    href={updateState.dmgDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download macOS .dmg</span>
                  </a>
                )}
                {updateState.releaseUrl && (
                  <a
                    href={updateState.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open Release Page</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Automated GitHub Actions Release Trigger Reference */}
          <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
                <GitBranch className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Ship an Automatic macOS Release from VS Code</span>
              </div>
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" />
                <span>Tauri v2 · Ed25519</span>
              </span>
            </div>

            <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
              Push a version tag to GitHub and GitHub Actions automatically compiles the macOS `.app` &amp; `.dmg`, signs the update archive, and updates `latest.json` on GitHub Releases:
            </p>

            <div className="flex items-center justify-between gap-2 rounded border border-[var(--wb-border)] bg-[var(--wb-terminal)] px-3 py-2 font-mono text-[11px] text-slate-200">
              <code className="truncate">
                git tag v2.1.1 &amp;&amp; git push origin v2.1.1
              </code>
              <button
                type="button"
                onClick={() => void handleCopyReleaseCmd()}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0"
              >
                {copiedCmd ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Clipboard className="h-3 w-3" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* One-Command Local macOS Builder (Xcode + VS Code) */}
          <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
                <Terminal className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Auto-Build .app &amp; .dmg Locally (Xcode + VS Code)</span>
              </div>
              <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                Outputs ./dist-macos/
              </span>
            </div>

            <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
              Run once in Mac Terminal (or double-click `Build_MacOS_Apps.command` in Finder) to detect your installed Xcode &amp; VS Code toolchains and automatically build `.app` and `.dmg` installers from both builders:
            </p>

            <div className="flex items-center justify-between gap-2 rounded border border-[var(--wb-border)] bg-[var(--wb-terminal)] px-3 py-2 font-mono text-[11px] text-slate-200">
              <code className="truncate">
                chmod +x build_macos_apps.sh Build_MacOS_Apps.command &amp;&amp; ./build_macos_apps.sh
              </code>
              <button
                type="button"
                onClick={() => void handleCopyLocalBuildCmd()}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700 whitespace-nowrap shrink-0"
              >
                {copiedBuildCmd ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Clipboard className="h-3 w-3" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
