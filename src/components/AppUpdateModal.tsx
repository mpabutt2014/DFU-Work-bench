import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clipboard,
  Download,
  ExternalLink,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { AppUpdateStatus } from '../types';
import { APP_VERSION } from '../version';
import { compareSemver } from '../data/dfuPorts';
import { AppGlassLogo } from './GlassIcons';
import { ModalShell } from './ModalShell';

export { APP_VERSION };
const REPO_STORAGE_KEY = 'appledfu_github_repo';
const DEFAULT_REPO_SLUG = 'mpabutt2014/DFU-Work-bench';
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface AppUpdateModalProps {
  open: boolean;
  onClose: () => void;
  apiBase?: string;
  authToken?: string | null;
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

function selectPreferredDmgAsset(
  assets: Array<{ name?: string; browser_download_url?: string }>
): { name?: string; browser_download_url?: string } | undefined {
  const dmgs = assets.filter((a) => (a.name || '').toLowerCase().endsWith('.dmg'));
  if (dmgs.length === 0) return undefined;

  const universal = dmgs.find((a) => (a.name || '').toLowerCase().includes('universal'));
  if (universal) return universal;

  // Prefer arm64/aarch64 on Apple Silicon Macs when detectable, otherwise x64/x86_64
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || '').toLowerCase() : '';
  const likelyIntel = ua.includes('x86_64') || ua.includes('x64') || platform.includes('x86');
  const preferredTokens = likelyIntel ? ['x64', 'x86_64', 'intel'] : ['arm64', 'aarch64', 'apple'];
  const archMatch = dmgs.find((a) => {
    const lower = (a.name || '').toLowerCase();
    return preferredTokens.some((tok) => lower.includes(tok));
  });
  return archMatch ?? dmgs[0];
}

function readStoredRepoSlug(): string {
  try {
    return localStorage.getItem(REPO_STORAGE_KEY) || DEFAULT_REPO_SLUG;
  } catch {
    return DEFAULT_REPO_SLUG;
  }
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  open,
  onClose,
  apiBase = '',
  authToken = null,
  bridgeOnline = false,
  isDesktopApp,
  onToolsUpdated,
}) => {
  const desktopRuntime = isDesktopApp ?? detectDesktopRuntime();

  const [repoInput, setRepoInput] = useState<string>(() => readStoredRepoSlug());
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedBuildCmd, setCopiedBuildCmd] = useState(false);
  const [downloadingDmg, setDownloadingDmg] = useState(false);
  const [downloadFeedback, setDownloadFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [toolsStatus, setToolsStatus] = useState<RuntimeToolsStatus | null>(null);
  const [toolsError, setToolsError] = useState<string | null>(null);

  const prevRunningRef = useRef<boolean>(false);
  const abortRef = useRef<AbortController | null>(null);
  const cmdTimerRef = useRef<number | null>(null);
  const buildTimerRef = useRef<number | null>(null);

  const [updateState, setUpdateState] = useState<AppUpdateStatus>(() => ({
    currentVersion: APP_VERSION,
    repoSlug: readStoredRepoSlug(),
    status: 'idle',
    latestVersion: null,
    releaseNotes: null,
    releaseUrl: null,
    dmgDownloadUrl: null,
    publishedAt: null,
    errorMessage: null,
    isTauriRuntime: desktopRuntime,
  }));

  const buildHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => {
      const headers: Record<string, string> = { ...(extra ?? {}) };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      return headers;
    },
    [authToken]
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (cmdTimerRef.current !== null) window.clearTimeout(cmdTimerRef.current);
      if (buildTimerRef.current !== null) window.clearTimeout(buildTimerRef.current);
    };
  }, []);

  const fetchToolsStatus = useCallback(async () => {
    if (!bridgeOnline) return;
    try {
      const res = await fetch(`${apiBase}/api/runtime/install-status`, {
        headers: buildHeaders(),
      });
      if (!res.ok) return;
      const data = (await res.json()) as RuntimeToolsStatus;
      setToolsStatus(data);
      const wasRunning = prevRunningRef.current;
      prevRunningRef.current = Boolean(data.running);
      if (wasRunning && !data.running && data.finished && onToolsUpdated) {
        onToolsUpdated();
      }
    } catch {
      // Ignore transient poll errors
    }
  }, [apiBase, bridgeOnline, buildHeaders, onToolsUpdated]);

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

  if (!open) return null;

  const handleInstallToolsInApp = async () => {
    if (!bridgeOnline) return;
    setToolsError(null);
    try {
      const res = await fetch(`${apiBase}/api/runtime/install-tools`, {
        method: 'POST',
        headers: buildHeaders(),
      });
      if (!res.ok) {
        let detail = `Helper tool installer returned HTTP ${res.status}.`;
        try {
          const payload = (await res.json()) as { detail?: string };
          if (payload?.detail) detail = payload.detail;
        } catch {
          // ignore JSON parse failure
        }
        setToolsError(detail);
        return;
      }
      prevRunningRef.current = true;
      setToolsStatus((prev) => ({
        running: true,
        finished: false,
        ok: null,
        step: 'Installing & verifying macOS helper tools inside app...',
        logs: prev?.logs ?? ['Starting in-app helper tool installer...'],
        tools: prev?.tools ?? {},
      }));
      void fetchToolsStatus();
    } catch (err) {
      setToolsError(
        err instanceof Error
          ? `Could not start helper tool installer: ${err.message}`
          : 'Network error while starting helper tool installer.'
      );
    }
  };

  const handleDownloadDmgInApp = async (dmgUrl: string) => {
    setDownloadingDmg(true);
    setDownloadFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/updates/download-dmg`, {
        method: 'POST',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: dmgUrl, openInstaller: true }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        filename?: string;
        savedPath?: string;
        detail?: string;
      };
      if (!res.ok) {
        setDownloadFeedback({
          kind: 'error',
          text: data.detail || `Download failed (HTTP ${res.status}).`,
        });
      } else {
        setDownloadFeedback({
          kind: 'success',
          text: `Downloaded ${data.filename || 'installer'} inside app updates folder and opened installer.`,
        });
      }
    } catch (err) {
      setDownloadFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to download update inside app.',
      });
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
        errorMessage: 'Enter a valid GitHub repository in owner/repo format (e.g. mpabutt2014/DFU-Work-bench).',
      }));
      return;
    }

    try {
      localStorage.setItem(REPO_STORAGE_KEY, trimmed);
    } catch {
      // ignore storage failure
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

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
        signal: controller.signal,
      });

      if (res.status === 404) {
        setUpdateState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage: `No published GitHub Releases found for ${trimmed} yet. Push a change to main to auto-build the first macOS release.`,
        }));
        return;
      }

      if (res.status === 403) {
        const remaining = res.headers.get('X-RateLimit-Remaining');
        const resetEpoch = Number(res.headers.get('X-RateLimit-Reset') || '0');
        const resetTime =
          resetEpoch > 0 ? new Date(resetEpoch * 1000).toLocaleTimeString() : null;
        const rateLimitMsg =
          remaining === '0'
            ? `GitHub API rate limit reached for unauthenticated requests.${resetTime ? ` Try again after ${resetTime}.` : ' Try again in a few minutes.'}`
            : 'GitHub API returned HTTP 403 (forbidden or rate-limited). Try again shortly.';
        setUpdateState((prev) => ({
          ...prev,
          status: 'error',
          errorMessage: rateLimitMsg,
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
      const dmgAsset = selectPreferredDmgAsset(data.assets || []);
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
      if (err instanceof DOMException && err.name === 'AbortError') return;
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
      if (cmdTimerRef.current !== null) window.clearTimeout(cmdTimerRef.current);
      cmdTimerRef.current = window.setTimeout(() => {
        setCopiedCmd(false);
        cmdTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleCopyLocalBuildCmd = async () => {
    const cmd = 'chmod +x build_macos_apps.sh Build_MacOS_Apps.command && ./build_macos_apps.sh';
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedBuildCmd(true);
      if (buildTimerRef.current !== null) window.clearTimeout(buildTimerRef.current);
      buildTimerRef.current = window.setTimeout(() => {
        setCopiedBuildCmd(false);
        buildTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      titleId="app-updates-modal-title"
      maxWidthClass="max-w-2xl"
    >
      <div className="max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <AppGlassLogo size="md" />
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

            {toolsError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{toolsError}</span>
              </div>
            )}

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
              GitHub Releases Repository (
              <code className="font-mono text-[var(--wb-text)]">owner/repo</code>)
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
                placeholder={DEFAULT_REPO_SLUG}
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
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"
            >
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

              {downloadFeedback && (
                <div
                  role={downloadFeedback.kind === 'error' ? 'alert' : undefined}
                  className={`rounded border px-2.5 py-1.5 text-[11px] font-mono ${
                    downloadFeedback.kind === 'error'
                      ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                      : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {downloadFeedback.text}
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
                  Push any change to <code className="font-mono text-[var(--wb-text-secondary)]">main</code> and GitHub Actions automatically assigns the next unique version number (e.g.{' '}
                  <code className="font-mono text-[var(--wb-text-secondary)]">2.0.0</code> →{' '}
                  <code className="font-mono text-[var(--wb-text-secondary)]">2.1.0</code> →{' '}
                  <code className="font-mono text-[var(--wb-text-secondary)]">2.2.0</code>), builds the macOS{' '}
                  <code className="font-mono text-[var(--wb-text-secondary)]">.app</code> &amp;{' '}
                  <code className="font-mono text-[var(--wb-text-secondary)]">.dmg</code>, and publishes the GitHub Release:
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
    </ModalShell>
  );
};
