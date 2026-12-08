import React, { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  RefreshCw,
  Terminal,
  Usb,
  Wrench,
  X,
} from 'lucide-react';
import { AppGlassLogo } from './GlassIcons';

interface BridgeSetupOverlayProps {
  apiBaseUrl: string;
  lastError: string | null;
  isProbing: boolean;
  isDesktopApp?: boolean;
  onRetry: () => void;
  onEnterPreview: () => void;
  onDismiss: () => void;
}

const SETUP_COMMAND = 'chmod +x setup_and_run.sh && ./setup_and_run.sh';

export const BridgeSetupOverlay: React.FC<BridgeSetupOverlayProps> = ({
  apiBaseUrl,
  lastError,
  isProbing,
  isDesktopApp = false,
  onRetry,
  onEnterPreview,
  onDismiss,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(SETUP_COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be restricted
    }
  };

  if (isDesktopApp) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
        role="dialog"
        aria-modal="true"
      >
        <div className="animate-modal-enter w-full max-w-md rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] shadow-2xl overflow-hidden">
          <div className="flex items-start justify-between border-b border-[var(--wb-border)] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <AppGlassLogo size="md" />
              <div>
                <h2 className="text-sm font-semibold text-[var(--wb-text)]">
                  Starting Built-In Hardware Engine
                </h2>
                <div className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                  Standalone macOS Desktop Runtime
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-md p-1 text-[var(--wb-text-muted)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]"
              aria-label="Close engine status"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="px-5 py-5 space-y-4">
            <div className="flex items-center gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3.5">
              <RefreshCw className="h-4 w-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
              <p className="text-xs leading-relaxed text-[var(--wb-text-secondary)]">
                Initializing the embedded USB-C DFU, Recovery, and Serial runtime inside the app. On first launch, helper dependencies install automatically in the background.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-5 py-3.5">
            <button
              type="button"
              onClick={onEnterPreview}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]"
            >
              <Eye className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Preview UI</span>
            </button>
            <button
              type="button"
              onClick={onRetry}
              disabled={isProbing}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
              <span>{isProbing ? 'Starting...' : 'Retry Now'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="animate-modal-enter w-full max-w-2xl rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[var(--wb-border)] px-6 py-4">
          <div className="flex items-start gap-3">
            <AppGlassLogo size="md" className="mt-0.5" />
            <div>
              <div className="flex items-center gap-2 text-xs font-mono text-amber-700 dark:text-amber-400">
                <span>Local macOS Bridge Unreachable</span>
                <span className="text-[var(--wb-border-strong)]">·</span>
                <span className="text-[var(--wb-text-muted)]">{apiBaseUrl}</span>
              </div>
              <h2 className="mt-1 text-lg font-semibold text-[var(--wb-text)]">
                Connect Local macOS Hardware Bridge
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md p-1.5 text-[var(--wb-text-muted)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)] transition-colors"
            aria-label="Close setup overlay"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-5">
          <p className="text-sm leading-relaxed text-[var(--wb-text-secondary)]">
            This workbench talks directly to your Mac’s USB-C ports,{' '}
            <code className="font-mono text-[var(--wb-text)]">macvdmtool</code>,{' '}
            <code className="font-mono text-[var(--wb-text)]">cfgutil -v</code>,{' '}
            <code className="font-mono text-[var(--wb-text)]">irecovery</code>, and{' '}
            <code className="font-mono text-[var(--wb-text)]">/dev/cu.debug-console</code> via the local FastAPI daemon on port{' '}
            <code className="font-mono text-[var(--wb-text)]">8765</code>.
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--wb-text)]">
                1. Export project to macOS and run the automated bootstrapper
              </span>
              <span className="font-mono text-[var(--wb-text-muted)]">macOS arm64 / x86_64</span>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-terminal)] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 overflow-x-auto">
                <Terminal className="h-4 w-4 shrink-0 text-blue-400" />
                <code className="font-mono text-xs text-slate-100 whitespace-nowrap">
                  {SETUP_COMMAND}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800/90 px-2.5 py-1 text-xs font-medium text-slate-100 hover:border-slate-500 whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
            <p className="text-xs text-[var(--wb-text-muted)]">
              Installs Homebrew, libimobiledevice, libirecovery, compiles AsahiLinux/macvdmtool, creates{' '}
              <code className="text-[var(--wb-text-secondary)]">./ipsw_cache</code> &amp;{' '}
              <code className="text-[var(--wb-text-secondary)]">./device_db</code>, and launches both services on localhost.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--wb-text)]">
                <Usb className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>SuperSpeed USB-C Data Cable</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--wb-text-secondary)]">
                Use a USB 3.x (5–10 Gbps) or passive Thunderbolt 3/4 cable. Apple’s white 2.0 charging cable lacks SBU1/SBU2 UART lines.
              </p>
            </div>
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--wb-text)]">
                <Wrench className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Designated DFU Receptacle</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--wb-text-secondary)]">
                Left-rear port beside MagSafe on Apple Silicon MacBooks; left-front port closest to trackpad on Intel T2 MacBooks.
              </p>
            </div>
          </div>

          {lastError && (
            <div className="border-t border-[var(--wb-border)] pt-3 font-mono text-xs text-[var(--wb-text-muted)]">
              Last probe: {lastError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-6 py-4 rounded-b-lg">
          <button
            type="button"
            onClick={onEnterPreview}
            className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
          >
            <Eye className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>Explore Interactive Lab Preview</span>
          </button>

          <button
            type="button"
            onClick={onRetry}
            disabled={isProbing}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            <span>{isProbing ? 'Probing Localhost:8765...' : 'Retry Bridge Connection'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
