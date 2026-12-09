import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  RefreshCw,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { PermissionCheckItem, PermissionDiagnosticReport } from '../types';
import { GlassWorkbenchIcon } from './GlassIcons';
import { ModalShell } from './ModalShell';

interface PermissionGateModalProps {
  open: boolean;
  blocking: boolean;
  report: PermissionDiagnosticReport | null;
  isChecking: boolean;
  isGranting: boolean;
  grantLogs: string[];
  errorMessage: string | null;
  onGrantAll: () => Promise<void>;
  onRecheck: () => Promise<void>;
  onOpenSettings: (pane: 'full_disk_access' | 'usb_accessories' | 'privacy_root') => Promise<void>;
  onClose: () => void;
}

function statusMeta(item: PermissionCheckItem): {
  label: string;
  tone: string;
} {
  switch (item.status) {
    case 'granted':
      return {
        label: 'GRANTED',
        tone: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'not_applicable':
      return {
        label: 'N/A',
        tone: 'text-[var(--wb-text-muted)]',
      };
    case 'needs_settings_toggle':
      return {
        label: '1-TIME TOGGLE',
        tone: 'text-blue-700 dark:text-blue-400',
      };
    case 'missing_tool':
      return {
        label: 'AUTO-INSTALL',
        tone: 'text-amber-700 dark:text-amber-400',
      };
    case 'needs_approval':
    default:
      return {
        label: 'NEEDS APPROVAL',
        tone: 'text-amber-700 dark:text-amber-400',
      };
  }
}

export const PermissionGateModal: React.FC<PermissionGateModalProps> = ({
  open,
  blocking,
  report,
  isChecking,
  isGranting,
  grantLogs,
  errorMessage,
  onGrantAll,
  onRecheck,
  onOpenSettings,
  onClose,
}) => {
  const [openingPane, setOpeningPane] = useState<string | null>(null);
  const paneTimerRef = useRef<number | null>(null);
  const lastFocusRecheckRef = useRef<number>(0);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (paneTimerRef.current !== null) {
        window.clearTimeout(paneTimerRef.current);
      }
    };
  }, []);

  // Auto-recheck permissions when returning from macOS System Settings
  useEffect(() => {
    if (!open) return;
    const handleFocus = () => {
      if (isChecking || isGranting) return;
      const now = Date.now();
      if (now - lastFocusRecheckRef.current < 1500) return;
      lastFocusRecheckRef.current = now;
      void onRecheck();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [open, isChecking, isGranting, onRecheck]);

  // Auto-scroll live grantLogs container
  useEffect(() => {
    const el = logBoxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [grantLogs]);

  if (!open) return null;

  const items = report?.items ?? [];
  const requiredReady = Boolean(report?.requiredReady);
  const allReady = Boolean(report?.allReady);
  const needsAutoGrant = items.some(
    (item) => item.canAutoGrant && item.status !== 'granted' && item.status !== 'not_applicable'
  );

  const handleOpenPane = async (
    pane: 'full_disk_access' | 'usb_accessories' | 'privacy_root'
  ) => {
    if (openingPane !== null) return;
    setOpeningPane(pane);
    try {
      await onOpenSettings(pane);
    } finally {
      if (paneTimerRef.current !== null) window.clearTimeout(paneTimerRef.current);
      paneTimerRef.current = window.setTimeout(() => {
        setOpeningPane(null);
        paneTimerRef.current = null;
      }, 900);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      titleId="permission-gate-title"
      blocking={blocking && !requiredReady}
      maxWidthClass="max-w-2xl"
    >
      <div className="max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-4 shrink-0">
          <div className="flex items-center gap-3">
            <GlassWorkbenchIcon name="permissions" active={requiredReady} size="md" />
            <div>
              <h2
                id="permission-gate-title"
                className="text-sm font-semibold text-[var(--wb-text)]"
              >
                {requiredReady
                  ? 'All Hardware Permissions Verified'
                  : 'One-Time macOS Hardware Permission Setup'}
              </h2>
              <p className="text-xs text-[var(--wb-text-muted)]">
                {requiredReady
                  ? 'Permanent DFU, Recovery, and Serial permissions are active — you will not be asked again on reopen.'
                  : 'Approve all DFU, Recovery, Serial, and USB permissions once right now so the app never prompts again.'}
              </p>
            </div>
          </div>

          {(!blocking || requiredReady) && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[var(--wb-text-muted)] hover:bg-[var(--wb-elevated)] hover:text-[var(--wb-text)]"
              aria-label="Close permissions dialog"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"
            >
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Diagnosed Permission Matrix */}
          <div className="divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
            {items.length === 0 ? (
              isChecking ? (
                <div className="flex items-center gap-2.5 px-4 py-5 text-xs text-[var(--wb-text-muted)]">
                  <RefreshCw className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-400" />
                  <span>Diagnosing macOS USB, DFU, Recovery, and Serial permissions...</span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-[var(--wb-text-secondary)]">
                  <div className="flex items-center gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      Could not load permission diagnostics from the local bridge. Click Re-Check to retry.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onRecheck()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Retry Check</span>
                  </button>
                </div>
              )
            ) : (
              items.map((item) => {
                const meta = statusMeta(item);
                const isOk = item.status === 'granted' || item.status === 'not_applicable';
                return (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 px-4 py-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {isOk ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-[var(--wb-text)]">
                          {item.title}
                        </span>
                        {!item.required && (
                          <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                            Optional
                          </span>
                        )}
                      </div>
                      <div className="pl-5 text-[11px] font-medium text-[var(--wb-text-secondary)]">
                        {item.scope}
                      </div>
                      <div className="pl-5 text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
                        {item.detail}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pl-5 sm:pl-0 shrink-0">
                      <span className={`font-mono text-[10px] font-semibold ${meta.tone}`}>
                        {meta.label}
                      </span>
                      {item.settingsPane && !isOk && (
                        <button
                          type="button"
                          disabled={openingPane !== null}
                          onClick={() => void handleOpenPane(item.settingsPane!)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Settings
                            className={`h-3 w-3 ${openingPane === item.settingsPane ? 'animate-spin' : ''}`}
                          />
                          <span>Open Toggle</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Live Authorization Log Output */}
          {grantLogs.length > 0 && (
            <div
              ref={logBoxRef}
              className="max-h-32 overflow-y-auto rounded-md border border-[var(--wb-border)] bg-[var(--wb-terminal)] p-3 font-mono text-[11px] text-slate-200 space-y-1"
            >
              {grantLogs.map((line, i) => (
                <div key={i} className="leading-relaxed">
                  {line}
                </div>
              ))}
            </div>
          )}

          {/* Security & Zero-Popup Storage Note */}
          <div className="flex items-start gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3.5 py-2.5 text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              One-time setup installs a root-owned <code className="font-mono text-[var(--wb-text-secondary)]">macvdmtool</code> binary locked strictly to 4 hardware signals (<code className="font-mono">dfu</code>, <code className="font-mono">reboot</code>, <code className="font-mono">serial</code>, <code className="font-mono">reboot serial</code>). All firmware caches, logs, and updates stay inside <code className="font-mono text-[var(--wb-text-secondary)]">Application Support</code> so macOS never nags with repeated Downloads, Desktop, or Documents popups.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-5 py-3.5 shrink-0">
          <button
            type="button"
            disabled={isChecking || isGranting}
            onClick={() => void onRecheck()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isChecking ? 'animate-spin' : ''}`} />
            <span>{isChecking ? 'Checking...' : 'Re-Check Permissions'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {needsAutoGrant && (
              <button
                type="button"
                disabled={isGranting}
                onClick={() => void onGrantAll()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
              >
                {isGranting ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                <span>
                  {isGranting
                    ? 'Authorizing & Installing...'
                    : 'Grant All Permissions Once'}
                </span>
              </button>
            )}

            {(requiredReady || !blocking) && (
              <button
                type="button"
                onClick={onClose}
                className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-semibold whitespace-nowrap ${
                  allReady || requiredReady
                    ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                    : 'border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]'
                }`}
              >
                <span>{requiredReady ? 'Enter Workbench' : 'Skip for Now'}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
