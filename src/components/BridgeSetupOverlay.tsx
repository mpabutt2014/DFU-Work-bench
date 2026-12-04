import { useState } from 'react';
import {
  Cable,
  Check,
  Copy,
  RefreshCw,
  Terminal,
  Usb,
  X,
} from 'lucide-react';

interface BridgeSetupOverlayProps {
  bridgeUrl: string;
  isProbing: boolean;
  lastError: string | null;
  onRetryConnection: () => void;
  onDismiss: () => void;
}

const BOOTSTRAP_CMD = 'chmod +x setup_and_run.sh && ./setup_and_run.sh';

export function BridgeSetupOverlay({
  bridgeUrl,
  isProbing,
  lastError,
  onRetryConnection,
  onDismiss,
}: BridgeSetupOverlayProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(BOOTSTRAP_CMD);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored if blocked by sandbox
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#06090E]/85 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bridge-setup-title"
    >
      <div className="w-full max-w-2xl bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-[#1E293B]">
          <div>
            <p className="text-xs font-mono text-[#F59E0B] mb-1">
              ● Local macOS Bridge Unreachable · {bridgeUrl}
            </p>
            <h2
              id="bridge-setup-title"
              className="text-xl font-semibold text-[#F1F5F9] tracking-tight"
            >
              Connect Local macOS Hardware Bridge
            </h2>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            className="p-2 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B]/60 rounded-md transition-colors shrink-0"
            aria-label="Dismiss setup overlay"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-5">
          <p className="text-sm text-[#CBD5E1] leading-relaxed">
            This workbench communicates directly with your Mac&apos;s USB-C ports,{' '}
            <span className="font-mono text-[#F1F5F9]">macvdmtool</span>,{' '}
            <span className="font-mono text-[#F1F5F9]">cfgutil</span>,{' '}
            <span className="font-mono text-[#F1F5F9]">idevicerestore</span>, and{' '}
            <span className="font-mono text-[#F1F5F9]">/dev/cu.debug-console</span>{' '}
            through a local Python FastAPI daemon running on port{' '}
            <span className="font-mono text-[#F1F5F9]">8765</span>.
          </p>

          {/* Step 1: One-click command */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[#94A3B8]">
              <span className="font-medium text-[#E2E8F0]">
                1. Export project to macOS and run the zero-touch bootstrapper
              </span>
              <span className="font-mono">macOS arm64 / x86_64</span>
            </div>
            <div className="flex items-center justify-between gap-3 px-4 py-3 bg-[#0A0E14] border border-[#1E293B] rounded-md">
              <div className="flex items-center gap-2.5 min-w-0">
                <Terminal className="w-4 h-4 text-[#3B82F6] shrink-0" />
                <code className="text-sm font-mono text-[#F1F5F9] truncate">
                  {BOOTSTRAP_CMD}
                </code>
              </div>
              <button
                type="button"
                onClick={handleCopyCommand}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] rounded transition-colors whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
            <p className="text-xs text-[#94A3B8]">
              Installs Homebrew, libimobiledevice, libirecovery, idevicerestore, compiles{' '}
              <span className="font-mono text-[#CBD5E1]">AsahiLinux/macvdmtool</span>, sets up{' '}
              <span className="font-mono text-[#CBD5E1]">./ipsw_cache</span> and{' '}
              <span className="font-mono text-[#CBD5E1]">./device_db</span>, and launches both services.
            </p>
          </div>

          {/* Step 2: Physical bench checklist */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-[#1E293B]">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#E2E8F0]">
                <Cable className="w-3.5 h-3.5 text-[#3B82F6]" />
                SuperSpeed USB-C Data Cable
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Use a USB 3.x (5–10 Gbps) or passive Thunderbolt 3/4 cable. Apple&apos;s white USB-C charging cable lacks SBU/SuperSpeed lines for VDM and 1.2V UART serial.
              </p>
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#E2E8F0]">
                <Usb className="w-3.5 h-3.5 text-[#10B981]" />
                Designated Target DFU Port
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Connect directly to the target Mac&apos;s DFU port (left rear port next to hinge/MagSafe on Apple Silicon MacBooks; left front on Intel T2).
              </p>
            </div>
          </div>

          {lastError && (
            <p className="text-xs font-mono text-[#94A3B8] pt-2 border-t border-[#1E293B]">
              Last probe: {lastError}
            </p>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 bg-[#0F141C] border-t border-[#1E293B]">
          <button
            type="button"
            onClick={onDismiss}
            className="px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white border border-[#1E293B] hover:border-[#334155] rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            Dismiss &amp; Inspect Workbench UI
          </button>
          <button
            type="button"
            onClick={onRetryConnection}
            disabled={isProbing}
            className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isProbing ? 'animate-spin' : ''}`} />
            {isProbing ? 'Probing 127.0.0.1:8765...' : 'Retry Bridge Connection'}
          </button>
        </div>
      </div>
    </div>
  );
}
