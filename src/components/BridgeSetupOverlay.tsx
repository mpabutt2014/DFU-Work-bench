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

interface BridgeSetupOverlayProps {
  apiBaseUrl: string;
  lastError: string | null;
  isProbing: boolean;
  onRetry: () => void;
  onEnterPreview: () => void;
  onDismiss: () => void;
}

const SETUP_COMMAND = 'chmod +x setup_and_run.sh && ./setup_and_run.sh';

export const BridgeSetupOverlay: React.FC<BridgeSetupOverlayProps> = ({
  apiBaseUrl,
  lastError,
  isProbing,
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#070A0F]/85 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-lg border border-slate-800 bg-[#0D121A] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-mono text-amber-400">
              <span>Local macOS Bridge Unreachable</span>
              <span className="text-slate-700">·</span>
              <span className="text-slate-400">{apiBaseUrl}</span>
            </div>
            <h2 className="mt-1 text-lg font-semibold text-slate-100">
              Connect Local macOS Hardware Bridge
            </h2>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
            aria-label="Close setup overlay"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-5">
          <p className="text-sm leading-relaxed text-slate-300">
            This workbench talks directly to your Mac’s USB-C ports,{' '}
            <code className="text-slate-100">macvdmtool</code>,{' '}
            <code className="text-slate-100">cfgutil -v</code>,{' '}
            <code className="text-slate-100">irecovery</code>, and{' '}
            <code className="text-slate-100">/dev/cu.debug-console</code> via the local FastAPI daemon on port{' '}
            <code className="text-slate-100">8765</code>.
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">
                1. Export project to macOS and run the automated bootstrapper
              </span>
              <span className="font-mono text-slate-500">macOS arm64 / x86_64</span>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-md border border-slate-800 bg-[#070A0F] px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 overflow-x-auto">
                <Terminal className="h-4 w-4 shrink-0 text-blue-400" />
                <code className="font-mono text-xs text-slate-100 whitespace-nowrap">
                  {SETUP_COMMAND}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#111822] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-slate-600 whitespace-nowrap shrink-0"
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
            <p className="text-xs text-slate-500">
              Installs Homebrew, libimobiledevice, libirecovery, compiles AsahiLinux/macvdmtool, creates{' '}
              <code className="text-slate-400">./ipsw_cache</code> &amp;{' '}
              <code className="text-slate-400">./device_db</code>, and launches both services on localhost.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-md border border-slate-800 bg-[#090D14] p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <Usb className="h-4 w-4 text-blue-400 shrink-0" />
                <span>SuperSpeed USB-C Data Cable</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Use a USB 3.x (5–10 Gbps) or passive Thunderbolt 3/4 cable. Apple’s white 2.0 charging cable lacks SBU1/SBU2 UART lines.
              </p>
            </div>
            <div className="rounded-md border border-slate-800 bg-[#090D14] p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <Wrench className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Designated DFU Receptacle</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Left-rear port beside MagSafe on Apple Silicon MacBooks; left-front port closest to trackpad on Intel T2 MacBooks.
              </p>
            </div>
          </div>

          {lastError && (
            <div className="border-t border-slate-800/80 pt-3 font-mono text-xs text-slate-500">
              Last probe: {lastError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#090D14] px-6 py-4 rounded-b-lg">
          <button
            type="button"
            onClick={onEnterPreview}
            className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-[#111822] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-slate-600 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Eye className="h-3.5 w-3.5 text-blue-400" />
            <span>Explore Interactive Lab Preview</span>
          </button>

          <button
            type="button"
            onClick={onRetry}
            disabled={isProbing}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            <span>{isProbing ? 'Probing Localhost:8765...' : 'Retry Bridge Connection'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
