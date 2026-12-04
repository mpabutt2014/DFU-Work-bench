import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Cpu,
  Download,
  FolderSearch,
  HardDrive,
  RefreshCw,
  Usb,
  XCircle,
  Zap,
} from 'lucide-react';
import { formatBytes } from '../data/dfuPorts';
import type {
  ConnectedDevice,
  FirmwareKind,
  IpswCacheEntry,
  RestoreJobState,
  WorkbenchPage,
} from '../types';

interface DfuRestorePageProps {
  bridgeConnected: boolean;
  devices: ConnectedDevice[];
  activeDevice: ConnectedDevice | null;
  ipswFiles: IpswCacheEntry[];
  selectedIpsw: IpswCacheEntry | null;
  isAutoSelected: boolean;
  activeJob: RestoreJobState | null;
  isDfuBusy: boolean;
  isAutoResolving: boolean;
  isAnalyzingMac: boolean;
  onSelectDevice: (ecid: string) => void;
  onSelectIpsw: (filename: string) => void;
  onEnterDfu: () => void;
  onRevive: () => void;
  onOpenEraseModal: () => void;
  onAutoResolveIpsw: () => void;
  onAnalyzeWholeMac: () => void;
  onDownloadEcidLog: (ecid: string, filename?: string) => void;
  onNavigatePage: (page: WorkbenchPage) => void;
}

const RESTORE_STAGES = [
  'Loading IPSW',
  'Sending iBSS/iBEC',
  'Updating SoC/BridgeOS',
  'Verifying',
  'Complete',
];

function firmwareKindTag(kind?: FirmwareKind): string {
  if (kind === 'ibridge') return '[iBridgeOS]';
  if (kind === 'universal_mac') return '[UniversalMac]';
  if (kind === 'ios') return '[iOS]';
  return '[IPSW]';
}

export function DfuRestorePage({
  bridgeConnected,
  devices,
  activeDevice,
  ipswFiles,
  selectedIpsw,
  isAutoSelected,
  activeJob,
  isDfuBusy,
  isAutoResolving,
  isAnalyzingMac,
  onSelectDevice,
  onSelectIpsw,
  onEnterDfu,
  onRevive,
  onOpenEraseModal,
  onAutoResolveIpsw,
  onAnalyzeWholeMac,
  onDownloadEcidLog,
  onNavigatePage,
}: DfuRestorePageProps) {
  const isRestoreRunning =
    activeJob?.status === 'running' &&
    (activeJob.mode === 'revive' || activeJob.mode === 'restore');

  const isT2 =
    activeDevice?.requiredFirmwareKind === 'ibridge' ||
    activeDevice?.architecture === 'ibridge_t2';
  const isAppleSilicon =
    activeDevice?.requiredFirmwareKind === 'universal_mac' ||
    activeDevice?.architecture === 'apple_silicon';
  const hasReadyFirmware = Boolean(selectedIpsw || activeDevice?.recommendedIpsw);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
            DFU &amp; Firmware Restore
          </h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Dedicated workspace for USB-C VDM DFU triggering, non-destructive Revive, and factory Erase &amp; Restore.
          </p>
        </div>

        {devices.length > 1 && (
          <select
            aria-label="Select target device"
            value={activeDevice?.ecid ?? ''}
            onChange={(e) => onSelectDevice(e.target.value)}
            className="px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#131922] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
          >
            {devices.map((d) => (
              <option key={d.ecid} value={d.ecid}>
                {d.modelName} · {d.mode.toUpperCase()} · {d.serialNumber || d.ecid.slice(-8)}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Target & Firmware Pairing Bar */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
        {/* Target Summary */}
        <div className="lg:col-span-5 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="text-[#94A3B8]">TARGET</span>
            <span className="text-[#475569]">·</span>
            <span
              className={
                activeDevice?.mode === 'DFU'
                  ? 'text-[#F59E0B] font-semibold'
                  : activeDevice?.mode === 'Recovery'
                  ? 'text-[#3B82F6] font-semibold'
                  : activeDevice
                  ? 'text-[#10B981] font-semibold'
                  : 'text-[#64748B]'
              }
            >
              {activeDevice ? `● ${activeDevice.mode.toUpperCase()} MODE` : '○ NO DEVICE'}
            </span>
          </div>
          {activeDevice ? (
            <>
              <p className="text-base font-semibold text-[#F1F5F9]">{activeDevice.modelName}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono">
                <span className="inline-flex items-center gap-1 font-semibold text-[#F1F5F9]">
                  <Cpu
                    className={`w-3.5 h-3.5 ${
                      isT2 ? 'text-[#F59E0B]' : isAppleSilicon ? 'text-[#3B82F6]' : 'text-[#94A3B8]'
                    }`}
                  />
                  <span
                    className={
                      isT2
                        ? 'text-[#F59E0B]'
                        : isAppleSilicon
                        ? 'text-[#60A5FA]'
                        : 'text-[#CBD5E1]'
                    }
                  >
                    {activeDevice.chipFamily || 'Apple Device'}
                  </span>
                </span>
                <span className="text-[#475569]">→</span>
                <span
                  className={
                    isT2
                      ? 'text-[#FBBF24]'
                      : isAppleSilicon
                      ? 'text-[#93C5FD]'
                      : 'text-[#94A3B8]'
                  }
                >
                  {isT2
                    ? 'iBridgeOS Restore IPSW'
                    : isAppleSilicon
                    ? 'UniversalMac Restore IPSW'
                    : 'Device-Matched IPSW'}
                </span>
              </div>
              <p className="text-xs font-mono text-[#94A3B8] tabular-nums">
                {activeDevice.productType} · CPID {activeDevice.chipId} · Serial{' '}
                {activeDevice.serialNumber || 'Uncached'} · ECID {activeDevice.ecid}
              </p>
              <p className="text-[11px] font-mono text-[#64748B] tabular-nums">
                ECID Session: {activeDevice.sessionCount} tries ({activeDevice.passedCount} passed ·{' '}
                {activeDevice.failedCount} failed) → {activeDevice.activeSessionLogFile}
              </p>
            </>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#94A3B8] pt-1">
              <Usb className="w-4 h-4 text-[#64748B]" />
              Connect an Apple T2 or Apple Silicon Mac over USB-C to auto-detect chip &amp; IPSW.
            </div>
          )}
        </div>

        {/* Firmware Selector + Whole-MacBook Analyzer + Auto-Resolve */}
        <div className="lg:col-span-7 lg:pl-5 lg:border-l border-[#1E293B] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-[#E2E8F0] flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-[#3B82F6]" />
                Selected Local IPSW Firmware
              </span>
              {activeDevice && isAutoSelected && selectedIpsw && (
                <>
                  <span className="text-[#475569]">·</span>
                  <span className="font-mono text-[#10B981] font-medium">
                    ● Auto-Selected for {activeDevice.chipFamily || activeDevice.productType}
                  </span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigatePage('ipsw-manager')}
              className="text-[#3B82F6] hover:text-[#60A5FA] font-medium whitespace-nowrap"
            >
              Firmware Analyzer &amp; Cache →
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ipswFiles.length > 0 ? (
              <select
                aria-label="Select local IPSW firmware"
                value={selectedIpsw?.filename ?? ''}
                onChange={(e) => onSelectIpsw(e.target.value)}
                className="flex-1 min-w-[240px] px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
              >
                {ipswFiles.map((f) => (
                  <option key={f.filename} value={f.filename}>
                    {firmwareKindTag(f.firmwareKind)} {f.filename} — v{f.version} ({f.buildId}) ·{' '}
                    {formatBytes(f.sizeBytes)}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex-1 min-w-[240px] px-3 py-2 text-xs font-mono text-[#94A3B8] bg-[#0A0E14] border border-[#1E293B] rounded-md">
                {isAnalyzingMac
                  ? 'Searching whole MacBook for iBridgeOS & UniversalMac IPSWs...'
                  : 'No cached .ipsw yet — click Analyze MacBook or Auto-Fetch IPSW'}
              </div>
            )}

            <button
              type="button"
              onClick={onAnalyzeWholeMac}
              disabled={!bridgeConnected || isAnalyzingMac}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
              title="Search the entire MacBook for iBridgeOS and UniversalMac IPSWs and cache them"
            >
              <FolderSearch className={`w-3.5 h-3.5 text-[#10B981] ${isAnalyzingMac ? 'animate-pulse' : ''}`} />
              {isAnalyzingMac ? 'Analyzing Mac...' : 'Analyze MacBook'}
            </button>

            <button
              type="button"
              onClick={onAutoResolveIpsw}
              disabled={!bridgeConnected || !activeDevice || isAutoResolving}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <CloudDownload className={`w-3.5 h-3.5 ${isAutoResolving ? 'animate-pulse' : ''}`} />
              {isAutoResolving ? 'Fetching...' : 'Auto-Fetch IPSW'}
            </button>
          </div>

          {activeDevice && !selectedIpsw && (
            <p className="text-[11px] font-mono text-[#F59E0B]">
              No matching {isT2 ? 'iBridgeOS' : isAppleSilicon ? 'UniversalMac' : 'target'} IPSW cached yet. Click Analyze MacBook to pull from disk or Auto-Fetch IPSW to download from Apple.
            </p>
          )}
        </div>
      </section>

      {/* Dedicated 3-Operation Deck */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* Operation 1: Enter DFU */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono text-[#3B82F6]">STEP 01 · USB-C VDM</span>
              <Zap className="w-4 h-4 text-[#3B82F6]" />
            </div>
            <h2 className="text-base font-semibold text-[#F1F5F9]">Enter DFU Mode</h2>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Dispatches Apple Vendor Defined Messages via <span className="font-mono text-[#CBD5E1]">macvdmtool dfu</span> over a SuperSpeed USB-C cable and verifies USB re-enumeration into BootROM DFU (<span className="font-mono text-[#CBD5E1]">0x1227</span>).
            </p>
          </div>
          <button
            type="button"
            onClick={onEnterDfu}
            disabled={!bridgeConnected || isDfuBusy || isRestoreRunning}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
          >
            <Zap className="w-3.5 h-3.5" />
            {isDfuBusy ? 'Sending USB-PD VDM...' : 'Enter DFU Mode (USB-C VDM)'}
          </button>
        </div>

        {/* Operation 2: Revive Firmware */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono text-[#10B981]">STEP 02 · PRESERVE DATA</span>
              <RefreshCw className="w-4 h-4 text-[#10B981]" />
            </div>
            <h2 className="text-base font-semibold text-[#F1F5F9]">Revive Firmware</h2>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Reflashes iBoot, LLB, SEP, and BridgeOS/SoC firmware via <span className="font-mono text-[#CBD5E1]">cfgutil revive</span> (or <span className="font-mono text-[#CBD5E1]">idevicerestore</span>) from the local cached IPSW while preserving all user data.
            </p>
          </div>
          <button
            type="button"
            onClick={onRevive}
            disabled={!bridgeConnected || !activeDevice || !hasReadyFirmware || isRestoreRunning}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRestoreRunning ? 'animate-spin' : ''}`} />
            Revive Firmware
          </button>
        </div>

        {/* Operation 3: Erase & Restore */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono text-[#EF4444]">STEP 03 · FACTORY WIPE</span>
              <AlertTriangle className="w-4 h-4 text-[#EF4444]" />
            </div>
            <h2 className="text-base font-semibold text-[#F1F5F9]">Erase &amp; Restore</h2>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Completely wipes internal storage, recreates APFS containers, and flashes a clean OS and firmware image. Requires explicit typed <span className="font-mono text-[#FCA5A5]">RESTORE</span> confirmation.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenEraseModal}
            disabled={!bridgeConnected || !activeDevice || !hasReadyFirmware || isRestoreRunning}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-[#FCA5A5] bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            Erase &amp; Restore Target
          </button>
        </div>
      </section>

      {/* Live 5-Stage Progress & Device/Restore Console Stream */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {activeJob?.status === 'failed' ? (
              <XCircle className="w-4 h-4 text-[#EF4444]" />
            ) : (
              <CheckCircle2
                className={`w-4 h-4 ${
                  activeJob?.status === 'completed'
                    ? 'text-[#10B981]'
                    : activeJob?.status === 'running'
                    ? 'text-[#3B82F6]'
                    : 'text-[#64748B]'
                }`}
              />
            )}
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Live Execution Pipeline &amp; Device Console Output
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
            <span className="text-[#94A3B8] tabular-nums">
              {activeJob
                ? `${activeJob.mode.toUpperCase()} · ${activeJob.stage} · ${activeJob.progressPercent}% (${activeJob.toolUsed})`
                : 'Idle — Every attempt writes a new unique .log file per ECID'}
            </span>
            {activeJob?.attemptLogFile && activeJob.ecid.startsWith('0x') && (
              <button
                type="button"
                onClick={() => onDownloadEcidLog(activeJob.ecid, activeJob.attemptLogFile || undefined)}
                className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] rounded whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                Download Attempt .LOG
              </button>
            )}
          </div>
        </div>

        <div className="p-6 space-y-5">
          {/* Explicit Console-Evaluated Verdict Banner */}
          {activeJob && (activeJob.status === 'completed' || activeJob.status === 'failed') && (
            <div
              className={`px-4 py-3 rounded-md border flex flex-wrap items-center justify-between gap-3 text-xs font-mono ${
                activeJob.status === 'completed' && activeJob.verdict !== 'failed'
                  ? 'bg-[#10B981]/10 border-[#10B981]/40 text-[#34D399]'
                  : 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#FCA5A5]'
              }`}
            >
              <div className="space-y-0.5 min-w-0">
                <p className="font-semibold">
                  {activeJob.status === 'completed' && activeJob.verdict !== 'failed'
                    ? `● ${activeJob.mode.toUpperCase()} PASSED — Device console & exit status verified clean`
                    : `✖ ${activeJob.mode.toUpperCase()} FAILED — Marked failed from device/console log analysis`}
                </p>
                {activeJob.failureReason && (
                  <p className="text-[11px] opacity-90 break-words">
                    Cause: {activeJob.failureReason}
                  </p>
                )}
                {activeJob.attemptLogFile && (
                  <p className="text-[11px] opacity-80 truncate">
                    Saved Log: ./device_db/sessions/{activeJob.attemptLogFile}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onNavigatePage('ecid-sessions')}
                className="text-[11px] underline underline-offset-2 hover:opacity-100 opacity-90 whitespace-nowrap shrink-0"
              >
                Open ECID Session History →
              </button>
            </div>
          )}

          {/* 5-Stage Progress Bar */}
          <div className="space-y-3">
            <div className="w-full h-2 bg-[#0A0E14] border border-[#1E293B] rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  activeJob?.status === 'failed'
                    ? 'bg-[#EF4444]'
                    : activeJob?.status === 'completed'
                    ? 'bg-[#10B981]'
                    : 'bg-[#3B82F6]'
                }`}
                style={{ width: `${activeJob ? Math.max(3, activeJob.progressPercent) : 0}%` }}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
              {RESTORE_STAGES.map((stageName, idx) => {
                const activeIdx = activeJob
                  ? RESTORE_STAGES.findIndex((s) =>
                      activeJob.stage.toLowerCase().includes(s.toLowerCase().split(' ')[0])
                    )
                  : -1;
                const done = activeJob?.status === 'completed' || (activeIdx >= 0 && idx < activeIdx);
                const current = activeJob?.status === 'running' && idx === activeIdx;
                return (
                  <div
                    key={stageName}
                    className={`px-3 py-2 rounded border ${
                      done
                        ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#34D399]'
                        : current
                        ? 'border-[#3B82F6]/50 bg-[#3B82F6]/12 text-[#93C5FD]'
                        : 'border-[#1E293B] bg-[#0A0E14] text-[#64748B]'
                    }`}
                  >
                    {idx + 1}. {stageName}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Output Log */}
          <div className="bg-[#070A0F] border border-[#1E293B] rounded-md p-4 font-mono text-xs min-h-[220px] max-h-[340px] overflow-y-auto space-y-1">
            {!activeJob || activeJob.logs.length === 0 ? (
              <p className="text-[#64748B]">
                Start Enter DFU, Revive Firmware, or Erase &amp; Restore above to stream real-time tool and device console output here. Each attempt automatically creates a unique timestamped .log file and is marked PASSED or FAILED based on device console analysis.
              </p>
            ) : (
              activeJob.logs.map((line, idx) => {
                const low = line.toLowerCase();
                const isErr =
                  low.includes('failed') ||
                  low.includes('error') ||
                  low.includes('panic') ||
                  low.includes('unable to');
                const isPass = low.includes('verdict: passed') || low.includes('completed cleanly');
                return (
                  <div
                    key={idx}
                    className={`break-words ${
                      isErr ? 'text-[#FCA5A5]' : isPass ? 'text-[#34D399]' : 'text-[#CBD5E1]'
                    }`}
                  >
                    {line}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
