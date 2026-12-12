import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Check,
  CheckCircle2,
  Clipboard,
  Copy,
  Cpu,
  Download,
  FilePlus2,
  FileText,
  HardDrive,
  Laptop,
  Loader2,
  RefreshCw,
  Save,
  ShieldAlert,
  Terminal,
  Usb,
  X,
  XCircle,
  Zap,
} from './Icons';
import type {
  BridgeHealth,
  ConnectedDevice,
  EcidLogMode,
  RepairHistoryEntry,
  RestoreJobState,
  WorkbenchPage,
} from '../types';
import { buildFallbackWorkflowProfile, formatBytes, formatDateShort } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';

interface ActiveUsbTargetPageProps {
  health: BridgeHealth | null;
  bridgeOnline: boolean;
  previewMode?: boolean;
  devices: ConnectedDevice[];
  activeDevice: ConnectedDevice | null;
  onSelectDevice: (ecid: string) => void;
  onSaveSerial: (ecid: string, serial: string) => Promise<void>;
  onSaveNotes: (ecid: string, notes: string) => Promise<void>;
  ecidLogMode: EcidLogMode;
  onChangeEcidLogMode: (mode: EcidLogMode) => Promise<void>;
  onCreateNewEcidLog: (ecid: string) => Promise<void>;
  onNavigate: (page: WorkbenchPage) => void;
  onRefreshDevices: () => Promise<void>;
  activeJob: RestoreJobState | null;
  apiBaseUrl: string;
  serialActive?: boolean;
  serialPort?: string | null;
  authToken?: string | null;
}

type BusNodeId = 'host' | 'bus' | 'dfu' | 'target';

function formatHostEndpoint(apiBaseUrl: string): string {
  try {
    const u = new URL(apiBaseUrl);
    return u.host || apiBaseUrl;
  } catch {
    return apiBaseUrl || '127.0.0.1:8765';
  }
}

function getArchLabels(dev: ConnectedDevice): {
  shortBadge: string;
  fullLabel: string;
  ipswMatchedLabel: string;
  ipswRequiredLabel: string;
  isT2: boolean;
  isIos: boolean;
} {
  const isT2 = dev.requiredFirmwareKind === 'ibridge' || dev.architecture === 'ibridge_t2';
  const isIos = dev.requiredFirmwareKind === 'ios' || dev.architecture === 'ios';
  if (isT2) {
    return {
      shortBadge: 'T2',
      fullLabel: 'Apple T2 / iBridgeOS',
      ipswMatchedLabel: 'iBridge MATCHED',
      ipswRequiredLabel: 'iBridgeOS IPSW',
      isT2: true,
      isIos: false,
    };
  }
  if (isIos) {
    return {
      shortBadge: 'iOS',
      fullLabel: 'Apple iOS / iPadOS',
      ipswMatchedLabel: 'iOS IPSW MATCHED',
      ipswRequiredLabel: 'iOS / iPadOS IPSW',
      isT2: false,
      isIos: true,
    };
  }
  return {
    shortBadge: 'M-Series',
    fullLabel: 'Apple Silicon / UniversalMac',
    ipswMatchedLabel: 'UniversalMac MATCHED',
    ipswRequiredLabel: 'UniversalMac IPSW',
    isT2: false,
    isIos: false,
  };
}

export const ActiveUsbTargetPage: React.FC<ActiveUsbTargetPageProps> = ({
  health,
  bridgeOnline,
  previewMode = false,
  devices,
  activeDevice,
  onSelectDevice,
  onSaveSerial,
  onSaveNotes,
  ecidLogMode,
  onChangeEcidLogMode,
  onCreateNewEcidLog,
  onNavigate,
  onRefreshDevices,
  activeJob,
  apiBaseUrl,
  serialActive,
  serialPort,
  authToken = null,
}) => {
  const [selectedNode, setSelectedNode] = useState<BusNodeId>('target');
  const hostIsAppleSilicon = health ? health.arch === 'arm64' : undefined;
  const workflow = useMemo(
    () => activeDevice?.workflowProfile ?? buildFallbackWorkflowProfile(activeDevice, hostIsAppleSilicon),
    [activeDevice, hostIsAppleSilicon]
  );
  const workflowBadgeClass =
    workflow.profileId === 'intel_t2'
      ? 'border-amber-400/45 bg-amber-500/15 text-amber-300 shadow-[inset_0_1px_0_rgba(251,191,36,0.2)]'
      : workflow.profileId === 'apple_silicon'
        ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-300 shadow-[inset_0_1px_0_rgba(56,189,248,0.2)]'
        : workflow.profileId === 'ios'
          ? 'border-violet-400/45 bg-violet-500/15 text-violet-300'
          : 'border-white/15 bg-white/8 text-slate-300';
  const [activeSubTab, setActiveSubTab] = useState<'history' | 'notes'>('history');

  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [savingSerial, setSavingSerial] = useState(false);

  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);

  const [viewingLogFile, setViewingLogFile] = useState<string | null>(null);
  const [viewingLogContent, setViewingLogContent] = useState('');
  const [loadingLogContent, setLoadingLogContent] = useState(false);

  const logAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      logAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Reset open attempt log & edit state ONLY when switching target ECID (not on serial/notes saves)
  useEffect(() => {
    logAbortRef.current?.abort();
    setEditingSerial(false);
    setViewingLogFile(null);
    setViewingLogContent('');
    setLoadingLogContent(false);
  }, [activeDevice?.ecid]);

  // Sync serial draft when ECID or stored serial updates (unless actively editing)
  useEffect(() => {
    if (!editingSerial) {
      setSerialDraft(activeDevice?.serialNumber ?? '');
    }
  }, [activeDevice?.ecid, activeDevice?.serialNumber, editingSerial]);

  // Sync notes draft when ECID or saved notes update
  useEffect(() => {
    setNotesDraft(activeDevice?.repairNotes ?? '');
  }, [activeDevice?.ecid, activeDevice?.repairNotes]);

  const copyValue = async (key: string, val: string) => {
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard blocked in sandboxed context
    }
  };

  const handleSaveSerial = async () => {
    if (!activeDevice || !serialDraft.trim() || savingSerial) return;
    setSavingSerial(true);
    try {
      await onSaveSerial(activeDevice.ecid, serialDraft.trim().toUpperCase());
      setEditingSerial(false);
    } finally {
      setSavingSerial(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!activeDevice || savingNotes) return;
    setSavingNotes(true);
    try {
      await onSaveNotes(activeDevice.ecid, notesDraft);
    } finally {
      setSavingNotes(false);
    }
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefreshDevices();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleViewAttemptLog = async (filename: string) => {
    if (!activeDevice) return;
    logAbortRef.current?.abort();
    const controller = new AbortController();
    logAbortRef.current = controller;

    if (previewMode) {
      setViewingLogFile(filename);
      setViewingLogContent(
        `================================================================\n` +
          `AppleDFU & Serial Workbench — Attempt Log (Lab Preview)\n` +
          `ECID          : ${activeDevice.ecid} (Dec: ${activeDevice.ecidDecimal})\n` +
          `Model         : ${activeDevice.modelName} (${activeDevice.productType})\n` +
          `Serial Number : ${activeDevice.serialNumber}\n` +
          `Log File      : ${filename}\n` +
          `================================================================\n` +
          `[cfgutil] Connecting to Apple Silicon/T2 SecureROM via USB PID 0x1227...\n` +
          `[device-uart] iBoot-DFU: Validated APTicket and signed iBSS/iBEC chain\n` +
          `[cfgutil] Completed firmware flash and verified APFS Preboot seal.\n`
      );
      return;
    }
    setViewingLogFile(filename);
    setLoadingLogContent(true);
    try {
      const headers: Record<string, string> = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(
        `${apiBaseUrl}/api/devices/${encodeURIComponent(activeDevice.ecid)}/logs/${encodeURIComponent(filename)}`,
        { headers, signal: controller.signal }
      );
      if (res.ok) {
        setViewingLogContent(await res.text());
      } else {
        setViewingLogContent(`Failed to load log file ${filename} (HTTP ${res.status}).`);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setViewingLogContent(`Bridge unreachable while loading ${filename}.`);
    } finally {
      if (logAbortRef.current === controller) {
        setLoadingLogContent(false);
      }
    }
  };

  const handleExportBundle = async () => {
    if (!activeDevice || previewMode || exportingBundle) return;
    setExportingBundle(true);
    try {
      const headers: Record<string, string> = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(
        `${apiBaseUrl}/api/devices/${encodeURIComponent(activeDevice.ecid)}/bundle`,
        { headers }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `AppleDFU_Diagnostics_${activeDevice.ecid.replace(/^0x/i, '')}.zip`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {
      // Failed to download bundle
    } finally {
      setExportingBundle(false);
    }
  };

  const handleCopyIntakeCard = async () => {
    if (!activeDevice) return;
    const arch = getArchLabels(activeDevice);
    const card = [
      '=== BENCH INTAKE CARD (AppleDFU Workbench) ===',
      `Model        : ${activeDevice.modelName} (${activeDevice.productType})`,
      `Architecture : ${arch.fullLabel}`,
      `Chip / Board : ${activeDevice.chipFamily ?? activeDevice.chipId} (CPID ${activeDevice.chipId} · BDID ${activeDevice.boardId})`,
      `ECID         : ${activeDevice.ecid} (Dec: ${activeDevice.ecidDecimal})`,
      `Serial       : ${activeDevice.serialNumber || 'Uncached'} [${activeDevice.serialSource}]`,
      `UDID         : ${activeDevice.udid || '—'}`,
      `Boot Mode    : ${activeDevice.mode}`,
      `USB Path     : ${activeDevice.usbLocation || '—'}`,
      `Sessions     : ${activeDevice.sessionCount} total (${activeDevice.passedCount} passed / ${activeDevice.failedCount} failed)`,
      `Auto IPSW    : ${activeDevice.recommendedIpsw ?? 'Not cached'}`,
      activeDevice.repairNotes ? `Repair Notes : ${activeDevice.repairNotes}` : '',
      `Timestamp    : ${new Date().toISOString()}`,
    ]
      .filter(Boolean)
      .join('\n');
    await copyValue('intake-card', card);
  };

  const isDfu = activeDevice?.mode === 'DFU';
  const isRecovery = activeDevice?.mode === 'Recovery' || activeDevice?.mode === 'RestoreOS';
  const archInfo = activeDevice ? getArchLabels(activeDevice) : null;
  const isT2 = archInfo?.isT2 ?? false;
  const isIos = archInfo?.isIos ?? false;

  const liveSerialActive = serialActive ?? Boolean(health?.serialActive);
  const liveSerialPort = serialPort ?? health?.serialPort ?? null;
  const notesDirty = activeDevice !== null && notesDraft !== (activeDevice.repairNotes ?? '');

  const modeColor = isDfu
    ? 'text-amber-400'
    : isRecovery
      ? 'text-blue-400'
      : activeDevice
        ? 'text-emerald-400'
        : 'text-[var(--wb-text-muted)]';

  const jobRunningOnTarget =
    activeJob &&
    activeJob.status === 'running' &&
    activeDevice &&
    activeJob.ecid === activeDevice.ecid;

  const registers = activeDevice?.bootromRegisters;

  const attemptEntries: RepairHistoryEntry[] = activeDevice
    ? activeDevice.history.filter(
        (h) => h.action === 'revive' || h.action === 'restore' || h.action === 'dfu'
      )
    : [];

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="usb-target" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              Active USB Target &amp; Bus Topology
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Real-time USB-C / SecureROM signal path, BootROM register telemetry, and per-ECID session tracking.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {devices.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 p-1.5">
              <span className="px-2 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-200">
                Multi-Mac Bench ({devices.length}) · Target Lock:
              </span>
              {devices.map((dev) => {
                const selected = dev.ecid === activeDevice?.ecid;
                const devArch = getArchLabels(dev);
                const pidTag =
                  dev.mode === 'DFU'
                    ? '0x1227'
                    : dev.mode === 'Recovery'
                      ? '0x1281'
                      : dev.mode === 'RestoreOS'
                        ? '0x1881'
                        : 'Normal';
                const portTag = dev.usbLocation && dev.usbLocation !== 'Unknown' ? dev.usbLocation : dev.ecid.slice(-6);
                return (
                  <button
                    key={dev.ecid}
                    type="button"
                    onClick={() => onSelectDevice(dev.ecid)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? 'border-cyan-400/60 bg-cyan-600/35 text-white shadow-sm'
                        : 'border-white/10 bg-black/30 text-[var(--wb-text-secondary)] hover:bg-white/10 hover:text-slate-100'
                    }`}
                    title={`ECID ${dev.ecid} · Port ${portTag} · ${dev.mode} (${pidTag})`}
                  >
                    <span className="font-mono text-[10px] font-bold">{devArch.shortBadge}</span>
                    <span className="opacity-45">·</span>
                    <span>{dev.boardConfig || dev.productType}</span>
                    <span className="rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                      {dev.mode} {pidTag}
                    </span>
                    <span className="font-mono text-[10px] text-amber-200/90">
                      @{portTag}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeDevice && (
            <>
              <button
                type="button"
                onClick={() => void handleCopyIntakeCard()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
              >
                {copiedKey === 'intake-card' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Intake Card Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Bench Intake Card</span>
                  </>
                )}
              </button>

              {!previewMode && (
                <button
                  type="button"
                  disabled={exportingBundle}
                  onClick={() => void handleExportBundle()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                >
                  {exportingBundle ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Archive className="h-3.5 w-3.5" />
                  )}
                  <span>{exportingBundle ? 'Bundling...' : 'Export Diagnostics ZIP'}</span>
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => void handleManualRefresh()}
            disabled={isRefreshing}
            className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Poll USB Bus</span>
          </button>
        </div>
      </div>

      {/* Top Per-ECID Session Strip */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                ECID Session
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono text-[var(--wb-text)]">
                {activeDevice ? activeDevice.ecid : 'No Target Connected'}
              </span>
              {activeDevice && archInfo && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span className={`font-semibold uppercase ${modeColor}`}>
                    {activeDevice.mode} Mode
                  </span>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span
                    className={
                      isT2
                        ? 'text-amber-300 font-medium'
                        : isIos
                          ? 'text-violet-300 font-medium'
                          : 'text-blue-300 font-medium'
                    }
                  >
                    {archInfo.fullLabel}
                  </span>
                </>
              )}
            </div>

            {activeDevice ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-[var(--wb-text-secondary)] tabular-nums">
                <span>
                  Attempts: <strong className="text-[var(--wb-text)]">{activeDevice.sessionCount}</strong>
                </span>
                <span>
                  Passed: <strong className="text-emerald-400">{activeDevice.passedCount}</strong>
                </span>
                <span>
                  Failed: <strong className="text-red-400">{activeDevice.failedCount}</strong>
                </span>
                <span className="truncate max-w-md">
                  Active Log: <span className="text-[var(--wb-text)]">{activeDevice.activeSessionLogFile}</span>
                </span>
              </div>
            ) : (
              <p className="text-xs text-[var(--wb-text-muted)]">
                Connect a target MacBook, Mac desktop, or iOS device to the designated DFU USB-C port to begin automatic ECID session logging.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => void onChangeEcidLogMode('new_file')}
                className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 ${
                  ecidLogMode === 'new_file'
                    ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                    : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                New File / Attempt
              </button>
              <button
                type="button"
                onClick={() => void onChangeEcidLogMode('append')}
                className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap shrink-0 ${
                  ecidLogMode === 'append'
                    ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                    : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                Append ECID Log
              </button>
            </div>

            {activeDevice && (
              <button
                type="button"
                onClick={() => void onCreateNewEcidLog(activeDevice.ecid)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-blue-400" />
                <span>Rotate Log</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Interactive SVG 4-Stage USB-C Hardware Topology */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-border)] px-5 py-3">
          <div className="flex items-center gap-2">
            <Usb className="h-4 w-4 text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-[var(--wb-text)]">
              Interactive Hardware Signal Path
            </h2>
            <span className="text-xs text-[var(--wb-text-muted)]">
              · Click any node to inspect registers &amp; transport state
            </span>
          </div>
          {jobRunningOnTarget && activeJob && (
            <span className="font-mono text-xs font-semibold text-amber-400 tabular-nums">
              ACTIVE JOB: {activeJob.mode.toUpperCase()} · {activeJob.stage} ({activeJob.progressPercent}%)
            </span>
          )}
        </div>

        {/* SVG Signal Flow Schematic */}
        <div className="schematic-grid border-b border-[var(--wb-border)] px-5 py-6">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-4 relative">
            {/* Node 1: Host Mac */}
            <button
              type="button"
              onClick={() => setSelectedNode('host')}
              className={`group text-left rounded-lg border p-4 transition-colors shadow-xs ${
                selectedNode === 'host'
                  ? 'border-blue-500 bg-[var(--wb-surface)] ring-1 ring-blue-600/20'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface)]/95 hover:border-[var(--wb-border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                  01 · Host Mac
                </span>
                <Laptop
                  className={`h-4 w-4 ${bridgeOnline || previewMode ? 'text-emerald-400' : 'text-[var(--wb-text-muted)]'}`}
                />
              </div>
              <div className="mt-2 text-sm font-semibold text-[var(--wb-text)] truncate">
                {health?.hostName ?? (previewMode ? 'MacBookPro-LabHost' : 'Local macOS Host')}
              </div>
              <div className="mt-1 font-mono text-xs text-[var(--wb-text-secondary)]">
                {health ? `${health.platform} · ${health.arch}` : previewMode ? 'Darwin · arm64 (Preview)' : 'Bridge Offline'}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[var(--wb-border)] flex items-center justify-between font-mono text-[11px]">
                <span className="text-[var(--wb-text-muted)]">AppleHPM / VDM</span>
                <span className={health?.tools.macvdmtool || previewMode ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                  {health?.tools.macvdmtool || previewMode ? 'READY' : 'FALLBACK'}
                </span>
              </div>
            </button>

            {/* Node 2: Central USB-C Bus */}
            <button
              type="button"
              onClick={() => setSelectedNode('bus')}
              className={`group text-left rounded-lg border p-4 transition-colors shadow-xs ${
                selectedNode === 'bus'
                  ? 'border-blue-500 bg-[var(--wb-surface)] ring-1 ring-blue-600/20'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface)]/95 hover:border-[var(--wb-border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                  02 · Central Bus
                </span>
                <Zap className={`h-4 w-4 ${activeDevice || liveSerialActive ? 'text-blue-400' : 'text-[var(--wb-text-muted)]'}`} />
              </div>
              <div className="mt-2 text-sm font-semibold text-[var(--wb-text)]">
                USB-C SuperSpeed &amp; SBU
              </div>
              <div className="mt-1 font-mono text-xs text-[var(--wb-text-secondary)] truncate">
                {liveSerialActive && liveSerialPort
                  ? liveSerialPort
                  : activeDevice?.usbLocation ?? 'Awaiting USB-C data link'}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[var(--wb-border)] flex items-center justify-between font-mono text-[11px]">
                <span className="text-[var(--wb-text-muted)]">CC VDM · 1.2V UART</span>
                <span className={liveSerialActive ? 'text-emerald-400 font-semibold' : activeDevice ? 'text-blue-400 font-semibold' : 'text-[var(--wb-text-muted)]'}>
                  {liveSerialActive ? 'UART LIVE' : activeDevice ? 'LINKED' : 'IDLE'}
                </span>
              </div>
            </button>

            {/* Node 3: DFU Mode / BootROM */}
            <button
              type="button"
              onClick={() => setSelectedNode('dfu')}
              className={`group text-left rounded-lg border p-4 transition-colors shadow-xs ${
                selectedNode === 'dfu'
                  ? 'border-amber-500 bg-amber-500/8 ring-1 ring-amber-600/20'
                  : isDfu
                    ? 'border-amber-500/40 bg-[var(--wb-surface)]/95 hover:border-amber-500/70'
                    : 'border-[var(--wb-border)] bg-[var(--wb-surface)]/95 hover:border-[var(--wb-border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                  03 · DFU Mode
                </span>
                <ShieldAlert className={`h-4 w-4 ${isDfu ? 'text-amber-400' : 'text-[var(--wb-text-muted)]'}`} />
              </div>
              <div className="mt-2 text-sm font-semibold text-[var(--wb-text)]">
                {isDfu ? 'SecureROM DFU (0x1227)' : activeDevice ? `${activeDevice.mode} State` : 'No DFU Endpoint'}
              </div>
              <div className="mt-1 font-mono text-xs text-[var(--wb-text-secondary)] truncate">
                {registers?.srtg ?? (isDfu ? 'BootROM Ready for iBSS' : 'Trigger VDM or Key Combo')}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[var(--wb-border)] flex items-center justify-between font-mono text-[11px]">
                <span className="text-[var(--wb-text-muted)]">USB VID:PID</span>
                <span className={isDfu ? 'text-amber-400 font-semibold' : 'text-[var(--wb-text-secondary)]'}>
                  {isDfu ? '05AC:1227' : isRecovery ? '05AC:1281' : activeDevice ? '05AC:NORM' : '----:----'}
                </span>
              </div>
            </button>

            {/* Node 4: Target SoC */}
            <button
              type="button"
              onClick={() => setSelectedNode('target')}
              className={`group text-left rounded-lg border p-4 transition-colors shadow-xs ${
                selectedNode === 'target'
                  ? 'border-blue-500 bg-[var(--wb-surface)] ring-1 ring-blue-600/20'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface)]/95 hover:border-[var(--wb-border-strong)]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                  04 · Target Hardware
                </span>
                <Cpu
                  className={`h-4 w-4 ${
                    activeDevice
                      ? isT2
                        ? 'text-amber-400'
                        : isIos
                          ? 'text-violet-400'
                          : 'text-blue-400'
                      : 'text-[var(--wb-text-muted)]'
                  }`}
                />
              </div>
              <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                <span className="text-sm font-semibold text-slate-100 truncate">
                  {activeDevice ? activeDevice.modelName : 'No Target Detected'}
                </span>
              </div>
              {activeDevice && (
                <div className="mt-1.5">
                  <span className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${workflowBadgeClass}`}>
                    {workflow.shortBadge}
                  </span>
                </div>
              )}
              <div className="mt-1 font-mono text-xs text-[var(--wb-text-secondary)] truncate">
                {activeDevice
                  ? `${activeDevice.chipFamily ?? activeDevice.chipId} · ${activeDevice.productType}`
                  : 'Connect DFU port'}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[var(--wb-border)] flex items-center justify-between font-mono text-[11px]">
                <span className="text-[var(--wb-text-muted)]">Auto IPSW Route</span>
                <span className={activeDevice?.recommendedIpsw ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                  {activeDevice && archInfo
                    ? activeDevice.recommendedIpsw
                      ? archInfo.ipswMatchedLabel
                      : 'NEEDS CACHE'
                    : 'WAITING'}
                </span>
              </div>
            </button>
          </div>

          {/* Continuous SVG Signal Bus Trace Underneath the 4 Nodes */}
          <svg
            viewBox="0 0 1000 32"
            className="mt-3 hidden w-full h-8 lg:block"
            aria-hidden="true"
          >
            <line x1="125" y1="16" x2="875" y2="16" stroke="var(--wb-border-strong)" strokeWidth="2" />
            {activeDevice && (
              <line
                x1="125"
                y1="16"
                x2="875"
                y2="16"
                stroke={isDfu ? 'var(--wb-copper)' : 'var(--wb-accent)'}
                strokeWidth="2.5"
                className="signal-flow-line"
              />
            )}
            {[125, 375, 625, 875].map((cx, idx) => {
              const ids: BusNodeId[] = ['host', 'bus', 'dfu', 'target'];
              const active = selectedNode === ids[idx];
              return (
                <circle
                  key={cx}
                  cx={cx}
                  cy="16"
                  r={active ? 6 : 4}
                  fill={active ? (ids[idx] === 'dfu' ? 'var(--wb-copper)' : 'var(--wb-accent)') : 'var(--wb-surface)'}
                  stroke={active ? 'var(--wb-text)' : 'var(--wb-border-strong)'}
                  strokeWidth="2"
                />
              );
            })}
          </svg>
        </div>

        {/* Dynamic Selected-Node Inspector */}
        <div className="p-5">
          {selectedNode === 'host' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Host Workstation &amp; Bridge
                </div>
                <div className="mt-1 font-mono text-sm text-[var(--wb-text)]">
                  {health ? `${health.hostName ?? 'macOS Host'} (${health.arch})` : 'Local Host (Preview Mode)'}
                </div>
                <div className="mt-1 text-xs text-[var(--wb-text-secondary)]">
                  Local FastAPI hardware daemon on{' '}
                  <span className="font-mono text-[var(--wb-text)]">{formatHostEndpoint(apiBaseUrl)}</span>.
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Native Firmware Tooling
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
                  {(['cfgutil', 'macvdmtool', 'irecovery', 'idevicerestore', 'pyserial'] as const).map((tool) => {
                    const ok = health ? health.tools[tool] : previewMode;
                    return (
                      <span key={tool} className={ok ? 'text-emerald-400' : 'text-[var(--wb-text-muted)]'}>
                        {ok ? '✓' : '×'} {tool}
                      </span>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center md:justify-end">
                <button
                  type="button"
                  onClick={() => onNavigate('ipsw-manager')}
                  className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <HardDrive className="h-3.5 w-3.5 text-blue-400" />
                  <span>Open IPSW Firmware Analyzer</span>
                </button>
              </div>
            </div>
          )}

          {selectedNode === 'bus' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  USB-C Physical Transport
                </div>
                <div className="mt-1 font-mono text-sm text-[var(--wb-text)]">
                  {activeDevice?.usbLocation ?? 'Not enumerated'}
                </div>
                <p className="mt-1 text-xs text-[var(--wb-text-secondary)]">
                  SuperSpeed USB 3.x / passive Thunderbolt cable required for CC-line VDM packets and 1.2V SBU1/SBU2 UART.
                </p>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Serial Debug Channel
                </div>
                <div className="mt-1 font-mono text-sm text-[var(--wb-text)]">
                  {liveSerialPort ?? '/dev/cu.debug-console (115200 8N1)'}
                </div>
                <p className="mt-1 text-xs text-[var(--wb-text-secondary)]">
                  {liveSerialActive
                    ? 'Active UART stream capturing live boot logs.'
                    : 'Idle — attach from USB-C Serial Console.'}
                </p>
              </div>
              <div className="flex items-center gap-2 md:justify-end">
                <button
                  type="button"
                  onClick={() => onNavigate('serial-console')}
                  className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <Terminal className="h-3.5 w-3.5 text-blue-400" />
                  <span>Open UART Console</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('dfu-guide')}
                  className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <span>Port Locator</span>
                </button>
              </div>
            </div>
          )}

          {selectedNode === 'dfu' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    SecureROM / BootROM Register Dump
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--wb-text-secondary)]">
                    Hardware fuses and BootROM identifiers read directly via <span className="font-mono text-[var(--wb-text)]">irecovery -q</span> / <span className="font-mono text-[var(--wb-text)]">cfgutil</span>.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('dfu-restore')}
                  className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap shrink-0 transition-colors"
                >
                  <span>Go to DFU &amp; Firmware Restore</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  { label: 'SRTG (BootROM)', val: registers?.srtg ?? '—' },
                  { label: 'CPID (Chip ID)', val: activeDevice?.chipId ?? '—' },
                  { label: 'BDID (Board ID)', val: activeDevice?.boardId ?? '—' },
                  { label: 'CPFM (Fuses)', val: registers?.cpfm ?? '—' },
                  { label: 'SDOM (Domain)', val: registers?.sdom ?? '—' },
                  { label: 'IBFL (Flags)', val: registers?.ibfl ?? '—' },
                ].map((reg) => (
                  <div
                    key={reg.label}
                    className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2.5"
                  >
                    <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                      {reg.label}
                    </div>
                    <div className="mt-1 font-mono text-xs font-medium text-[var(--wb-text)] truncate" title={reg.val}>
                      {reg.val}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {selectedNode === 'target' && (
            <div className="space-y-4">
              {!activeDevice ? (
                <div className="flex flex-wrap items-center justify-between gap-4 py-2">
                  <div>
                    <div className="text-sm font-medium text-[var(--wb-text)]">
                      Awaiting Apple Silicon, Intel T2, or iOS target on USB-C DFU port
                    </div>
                    <p className="mt-1 text-xs text-[var(--wb-text-secondary)]">
                      Plug a USB-C data cable into the target Mac’s DFU port. The workbench automatically distinguishes T2 (0x8012), M1–M4, and iOS devices and selects the matching IPSW.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('dfu-guide')}
                    className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                  >
                    <span>View Interactive DFU Port Locator</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-white/10">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        Target Inspector · {activeDevice.modelName}
                      </span>
                      <span className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${workflowBadgeClass}`}>
                        {workflow.shortBadge}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                      {workflow.firmwareClassLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
                    {/* ECID */}
                    <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3">
                      <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                        <span>ECID (Hex)</span>
                        <button
                          type="button"
                          onClick={() => void copyValue('ecid', activeDevice.ecid)}
                          className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                          title="Copy ECID"
                        >
                          {copiedKey === 'ecid' ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Clipboard className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="mt-1 font-mono text-xs font-semibold text-[var(--wb-text)] break-all tabular-nums">
                        {activeDevice.ecid}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                        Dec: {activeDevice.ecidDecimal}
                      </div>
                    </div>

                    {/* Hardware Serial Number with Copy + inline edit (Enter/Escape) */}
                    <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3">
                      <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                        <span>Hardware Serial ({activeDevice.serialSource})</span>
                        {!editingSerial && (
                          <div className="flex items-center gap-2">
                            {activeDevice.serialNumber && (
                              <button
                                type="button"
                                onClick={() => void copyValue('serial', activeDevice.serialNumber)}
                                className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                                title="Copy Serial Number"
                              >
                                {copiedKey === 'serial' ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Clipboard className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingSerial(true)}
                              className="text-cyan-400 hover:text-cyan-300 font-sans normal-case text-[11px]"
                            >
                              Edit
                            </button>
                          </div>
                        )}
                      </div>
                      {editingSerial ? (
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={serialDraft}
                            onChange={(e) => setSerialDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveSerial();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingSerial(false);
                                setSerialDraft(activeDevice.serialNumber);
                              }
                            }}
                            autoFocus
                            className="w-full rounded border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2 py-1 font-mono text-xs text-[var(--wb-text)] uppercase focus:border-blue-500 focus:outline-none"
                            placeholder="C02..."
                          />
                          <button
                            type="button"
                            disabled={savingSerial}
                            onClick={() => void handleSaveSerial()}
                            className="rounded bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSerial(false);
                              setSerialDraft(activeDevice.serialNumber);
                            }}
                            aria-label="Cancel serial edit"
                            className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="mt-1 font-mono text-xs font-semibold text-[var(--wb-text)]">
                          {activeDevice.serialNumber || 'Not cached yet'}
                        </div>
                      )}
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                        UDID: {activeDevice.udid || '—'}
                      </div>
                    </div>

                    {/* Chip & Board ID */}
                    <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3">
                      <div className="text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                        SoC &amp; Board Identity
                      </div>
                      <div className="mt-1 font-mono text-xs font-semibold text-[var(--wb-text)]">
                        {activeDevice.chipFamily ?? activeDevice.chipId}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-secondary)]">
                        CPID {activeDevice.chipId} · BDID {activeDevice.boardId}
                      </div>
                    </div>

                    {/* Auto-Matched Firmware Route */}
                    <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3">
                      <div className="text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                        Auto-Selected IPSW
                      </div>
                      <div
                        className="mt-1 font-mono text-xs font-semibold text-emerald-400 truncate"
                        title={activeDevice.recommendedIpsw ?? ''}
                      >
                        {activeDevice.recommendedIpsw ?? 'Not cached locally'}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-secondary)]">
                        {activeDevice.recommendedIpsw
                          ? `v${activeDevice.recommendedIpswVersion ?? '?'} (${activeDevice.recommendedIpswBuild ?? '?'})`
                          : `Requires ${archInfo?.ipswRequiredLabel ?? 'matching IPSW'}`}
                      </div>
                    </div>
                  </div>

                  {/* Direct Section Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="text-xs text-[var(--wb-text-secondary)]">
                      Ready for firmware operations on <span className="font-mono font-medium text-[var(--wb-text)]">{activeDevice.productType}</span>.
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onNavigate('dfu-restore')}
                        className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap shrink-0 transition-colors"
                      >
                        <Zap className="h-3.5 w-3.5" />
                        <span>DFU &amp; Firmware Restore</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('serial-console')}
                        className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                      >
                        <Terminal className="h-3.5 w-3.5 text-blue-400" />
                        <span>UART Serial Console</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('ipsw-manager')}
                        className="inline-flex items-center gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] whitespace-nowrap shrink-0 transition-colors"
                      >
                        <HardDrive className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                        <span>IPSW Cache</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Per-ECID Workspace: Session History Tab & Repair Notes Tab */}
      {activeDevice && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 pt-3">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveSubTab('history')}
                className={`border-b-2 px-3 pb-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  activeSubTab === 'history'
                    ? 'border-blue-500 text-[var(--wb-text)]'
                    : 'border-transparent text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]'
                }`}
              >
                Session History ({attemptEntries.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('notes')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 pb-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  activeSubTab === 'notes'
                    ? 'border-blue-500 text-[var(--wb-text)]'
                    : 'border-transparent text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]'
                }`}
              >
                <span>Technician Notes &amp; ECID Log Files ({activeDevice.sessionLogFiles.length})</span>
                {notesDirty && (
                  <span className="h-2 w-2 rounded-full bg-amber-500" title="Unsaved notes" />
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('ecid-sessions')}
              className="mb-2.5 text-xs font-medium text-cyan-400 hover:text-cyan-300 whitespace-nowrap shrink-0"
            >
              Open Full ECID Archive →
            </button>
          </div>

          <div className="p-5">
            {activeSubTab === 'history' ? (
              <div className="space-y-3">
                {attemptEntries.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[var(--wb-text-muted)]">
                    No DFU, Revive, or Restore attempts recorded for {activeDevice.ecid} yet. Each attempt automatically generates a unique timestamped .log file.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
                    {attemptEntries.map((entry) => {
                      const passed = entry.outcome === 'passed' || entry.status === 'success';
                      const failed = entry.outcome === 'failed' || entry.status === 'error';
                      const logFile = entry.attemptLogFile || entry.sessionLogFile || entry.logFile;
                      return (
                        <div key={entry.id} className="p-3.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              {passed ? (
                                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                              ) : failed ? (
                                <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                              ) : (
                                <FileText className="h-4 w-4 text-blue-400 shrink-0" />
                              )}
                              <span
                                className={`font-mono font-semibold uppercase ${
                                  passed
                                    ? 'text-emerald-400'
                                    : failed
                                      ? 'text-red-400'
                                      : 'text-blue-400'
                                }`}
                              >
                                {passed ? 'PASSED' : failed ? 'FAILED' : 'INFO'}
                              </span>
                              <span className="text-[var(--wb-border-strong)]">·</span>
                              <span className="font-mono uppercase text-[var(--wb-text)]">
                                {entry.action} {entry.attemptNumber ? `#${entry.attemptNumber}` : ''}
                              </span>
                              <span className="text-[var(--wb-border-strong)]">·</span>
                              <span className="font-mono text-[var(--wb-text-muted)] tabular-nums">
                                {formatDateShort(entry.timestamp)}
                              </span>
                              {entry.ipswFilename && (
                                <>
                                  <span className="text-[var(--wb-border-strong)]">·</span>
                                  <span className="font-mono text-[var(--wb-text-secondary)] truncate max-w-[260px]">
                                    {entry.ipswFilename}
                                  </span>
                                </>
                              )}
                            </div>

                            {logFile && (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleViewAttemptLog(logFile)}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                                >
                                  <FileText className="h-3 w-3 text-blue-400" />
                                  <span>Inspect Log</span>
                                </button>
                                {!previewMode && (
                                  <a
                                    href={`${apiBaseUrl}/api/devices/${encodeURIComponent(activeDevice.ecid)}/logs/${encodeURIComponent(logFile)}`}
                                    download={logFile}
                                    className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] whitespace-nowrap shrink-0"
                                  >
                                    <Download className="h-3 w-3" />
                                    <span>.log</span>
                                  </a>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="text-xs text-[var(--wb-text-secondary)]">{entry.summary}</div>

                          {entry.failureReason && (
                            <div className="rounded border border-red-500/35 bg-red-500/12 px-3 py-2 font-mono text-[11px] text-red-300">
                              {entry.failureReason}
                              {entry.diagnosis && (
                                <span className="ml-2 text-amber-300">
                                  — [{entry.diagnosis.code}] {entry.diagnosis.title}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {viewingLogFile && (
                  <div className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden animate-modal-enter">
                    <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/95 px-3.5 py-2">
                      <span className="font-mono text-xs text-slate-100">{viewingLogFile}</span>
                      <button
                        type="button"
                        onClick={() => {
                          logAbortRef.current?.abort();
                          setViewingLogFile(null);
                        }}
                        aria-label="Close attempt log"
                        className="text-slate-400 hover:text-slate-200"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <pre className="max-h-64 overflow-auto p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
                      {loadingLogContent ? 'Loading attempt log...' : viewingLogContent}
                    </pre>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium text-[var(--wb-text-secondary)]">
                      Persistent Bench Repair Notes (cached by ECID {activeDevice.ecid})
                    </label>
                    {notesDirty && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                        Unsaved changes
                      </span>
                    )}
                  </div>
                  <textarea
                    rows={5}
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && notesDirty) {
                        e.preventDefault();
                        void handleSaveNotes();
                      }
                    }}
                    placeholder="Record USB-C ammeter readings (e.g. 20V 0.08A), board rail checks, liquid damage notes, or Revive results..."
                    className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] p-3 text-xs leading-relaxed text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingNotes || !notesDirty}
                    onClick={() => void handleSaveNotes()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{savingNotes ? 'Saving...' : 'Save Repair Notes'}</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  <div className="text-xs font-medium text-[var(--wb-text-secondary)]">
                    Saved Per-ECID Log Files ({activeDevice.sessionLogFiles.length})
                  </div>
                  <div className="max-h-48 overflow-auto divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
                    {activeDevice.sessionLogFiles.length === 0 ? (
                      <div className="p-4 text-xs text-[var(--wb-text-muted)]">No log files saved for this ECID yet.</div>
                    ) : (
                      activeDevice.sessionLogFiles.map((lf) => (
                        <div key={lf.filename} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-mono text-[var(--wb-text)] truncate">{lf.filename}</div>
                            <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                              {formatBytes(lf.sizeBytes)} · {formatDateShort(lf.modifiedAt)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSubTab('history');
                              void handleViewAttemptLog(lf.filename);
                            }}
                            className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                          >
                            View
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
