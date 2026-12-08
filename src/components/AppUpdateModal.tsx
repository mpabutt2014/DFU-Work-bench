import React, { useCallback, useEffect, useState } from 'react';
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
  Wrench,
  X,
} from 'lucide-react';
import type { AppUpdateStatus } from '../types';
import { APP_VERSION } from '../version';

export { APP_VERSION };
const REPO_STORAGE_KEY = 'appledfu_github_repo';
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface AppUpdateModalProps {
  open: boolean;
  onClose: () => void;
  apiBase?: string;
  bridgeOnline?: boolean;
  isDesktopApp?: boolean;
  onToolsUpdated?: () => void;
}

interface RuntimeToolsStatus {
  running: boolean;
  finished: boolean;
  ok: boolean | null;
  step: string;
  logs: string[];
  tools: Record<string, boolean>;
  dataDir?: string;
}

const TOOL_LABELS: Array<{ key: string; label: string }> = [
  { key: 'macvdmtool', label: 'macvdmtool' },
  { key: 'cfgutil', label: 'cfgutil' },
  { key: 'irecovery', label: 'irecovery' },
  { key: 'ideviceinfo', label: 'ideviceinfo' },
  { key: 'idevicesyslog', label: 'idevicesyslog' },
  { key: 'idevicerestore', label: 'idevicerestore' },
  { key: 'pyserial', label: 'pyserial' },
];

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

function detectDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    '__APPLEDFU_DESKTOP__' in window ||
    '__TAURI_INTERNALS__' in window ||
    '__TAURI__' in window
  );
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  open,
  onClose,
  apiBase = '',
  bridgeOnline = false,
  isDesktopApp,
  onToolsUpdated,
}) => {
  const desktopRuntime = isDesktopApp ?? detectDesktopRuntime();

  const [repoInput, setRepoInput] = useState<string>(() => {
    try {
      return localStorage.getItem(REPO_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedBuildCmd, setCopiedBuildCmd] = useState(false);
  const [downloadingDmg, setDownloadingDmg] = useState(false);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const [toolsStatus, setToolsStatus] = useState<RuntimeToolsStatus | null>(null);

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
    isTauriRuntime: desktopRuntime,
  }));

  const fetchToolsStatus = useCallback(async () => {
    if (!bridgeOnline) return;
    try {
      const res = await fetch(`${apiBase}/api/runtime/install-status`);
      if (!res.ok) return;
      const data = (await res.json()) as RuntimeToolsStatus;
      setToolsStatus(data);
      if (!data.running && data.finished && onToolsUpdated) {
        onToolsUpdated();
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [apiBase, bridgeOnline, onToolsUpdated]);

  useEffect(() => {
    if (!open || !bridgeOnline) return;
    void fetchToolsStatus();
  }, [open, bridgeOnline, fetchToolsStatus]);

  useEffect(() => {
    if (!open || !bridgeOnline || !toolsStatus?.running) return;
    const timer = window.setInterval(() => {
      void fetchToolsStatus();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [open, bridgeOnline, toolsStatus?.running, fetchToolsStatus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleInstallToolsInApp = async () => {
    if (!bridgeOnline) return;
    try {
      const res = await fetch(`${apiBase}/api/runtime/install-tools`, { method: 'POST' });
      if (res.ok) {
        setToolsStatus((prev) => ({
          running: true,
          finished: false,
          ok: null,
          step: 'Installing & verifying macOS helper tools inside app...',
          logs: prev?.logs ?? ['Starting in-app helper tool installer...'],
          tools: prev?.tools ?? {},
        }));
        void fetchToolsStatus();
      }
    } catch {
      // ignore
    }
  };

  const handleDownloadDmgInApp = async (dmgUrl: string) => {
    setDownloadingDmg(true);
    setDownloadNote(null);
    try {
      const res = await fetch(`${apiBase}/api/updates/download-dmg`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: dmgUrl, openInstaller: true }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        filename?: string;
        savedPath?: string;
        detail?: string;
      };
      if (!res.ok) {
        setDownloadNote(data.detail || `Download failed (HTTP ${res.status}).`);
      } else {
        setDownloadNote(`Downloaded ${data.filename || 'installer'} inside app updates folder and opened installer.`);
      }
    } catch (err) {
      setDownloadNote(err instanceof Error ? err.message : 'Failed to download update inside app.');
    } finally {
      setDownloadingDmg(false);
    }
  };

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
          errorMessage: `No published GitHub Releases found for ${trimmed} yet. Push a change to main to auto-build the first macOS release.`,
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
    const cmd = 'git add -A && git commit -m "Update workbench" && git push origin main';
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
      <div className="animate-modal-enter w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] shadow-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-blue-600/30 bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <Package className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="app-updates-modal-title"
                className="text-sm font-semibold text-[var(--wb-text)]"
              >
                {desktopRuntime
                  ? 'Built-In Helper Tools & App Updates'
                  : 'macOS Desktop App, Tools & GitHub Updates'}
              </h2>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                Current v{updateState.currentVersion} ·{' '}
                {desktopRuntime ? 'Standalone macOS Desktop App' : 'Web Preview Mode'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-[var(--wb-text-muted)] hover:bg-[var(--wb-elevated)] hover:text-[var(--wb-text)]"
            aria-label="Close tools and updates dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Built-In Helper Tools Installer (Runs 100% Inside the App) */}
          <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
                <Wrench className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span>Built-In macOS Helper Tools &amp; Extensions</span>
              </div>
              <button
                type="button"
                disabled={!bridgeOnline || Boolean(toolsStatus?.running)}
                onClick={() => void handleInstallToolsInApp()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${toolsStatus?.running ? 'animate-spin' : ''}`} />
                <span>
                  {toolsStatus?.running
                    ? 'Installing Inside App...'
                    : 'Install / Verify All Tools'}
                </span>
              </button>
            </div>

            <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
              The app automatically installs and manages all USB-C DFU, Recovery, and Serial utilities inside{' '}
              <code className="font-mono text-[var(--wb-text-secondary)]">
                ~/Library/Application Support/AppleDFU Workbench
              </code>{' '}
              — no browser or manual terminal required.
            </p>

            {bridgeOnline && toolsStatus && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {TOOL_LABELS.map((item) => {
                  const installed = Boolean(toolsStatus.tools?.[item.key]);
                  return (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-2 rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <span className="truncate text-[var(--wb-text)]">{item.label}</span>
                      <span
                        className={
                          installed
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {installed ? 'OK' : '—'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {toolsStatus && (toolsStatus.running || toolsStatus.logs.length > 0) && (
              <div className="max-h-28 overflow-y-auto rounded border border-[var(--wb-border)] bg-[var(--wb-terminal)] p-2.5 font-mono text-[11px] text-slate-200 space-y-0.5">
                {toolsStatus.logs.slice(-12).map((ln, idx) => (
                  <div key={idx} className="truncate">
                    {ln}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* GitHub Releases Auto-Update Check */}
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
                {!desktopRuntime && updateState.releaseUrl && (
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
                  bridgeOnline ? (
                    <button
                      type="button"
                      disabled={downloadingDmg}
                      onClick={() => void handleDownloadDmgInApp(updateState.dmgDownloadUrl!)}
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
                    >
                      {downloadingDmg ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {downloadingDmg ? 'Downloading Inside App...' : 'Download & Install macOS .dmg'}
                      </span>
                    </button>
                  ) : (
                    <a
                      href={updateState.dmgDownloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download macOS .dmg</span>
                    </a>
                  )
                )}
                {!desktopRuntime && updateState.releaseUrl && (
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

              {downloadNote && (
                <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-300">
                  {downloadNote}
                </div>
              )}
            </div>
          )}

          {/* Developer Build & Auto-Version Reference (shown in Web Preview, hidden in standalone Desktop App) */}
          {!desktopRuntime && (
            <>
              <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
                    <GitBranch className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Auto-Version &amp; Ship Release on GitHub Push</span>
                  </div>
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                    <ShieldCheck className="h-3 w-3" />
                    <span>Auto SemVer</span>
                  </span>
                </div>

                <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
                  Push any change to `main` and GitHub Actions automatically assigns the next unique version number (e.g. `2.0.0` → `2.1.0` → `2.2.0`), builds the macOS `.app` &amp; `.dmg`, and publishes the GitHub Release:
                </p>

                <div className="flex items-center justify-between gap-2 rounded border border-[var(--wb-border)] bg-[var(--wb-terminal)] px-3 py-2 font-mono text-[11px] text-slate-200">
                  <code className="truncate">
                    git add -A &amp;&amp; git commit -m &quot;Update workbench&quot; &amp;&amp; git push origin main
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
            </>
          )}
        </div>
      </div>
    </div>
  );
};
