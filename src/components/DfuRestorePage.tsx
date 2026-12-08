import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clipboard,
  Cpu,
  Download,
  HardDrive,
  OctagonX,
  Pencil,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { GlassWorkbenchIcon } from './GlassIcons';
import type {
  BridgeHealth,
  ConnectedDevice,
  DfuErrorDiagnosis,
  FirmwareAutoState,
  IpswCacheEntry,
  IpswStatusResponse,
  RestoreJobState,
  WorkbenchPage,
} from '../types';
import { formatBytes, formatDateShort } from '../data/dfuPorts';
import { DfuErrorDiagnosticsPanel } from './DfuErrorDiagnosticsPanel';
import { RestoreStageProgressBar } from './RestoreStageProgressBar';

interface DfuRestorePageProps {
  health: BridgeHealth | null;
  activeDevice: ConnectedDevice | null;
  devices: ConnectedDevice[];
  onSelectDevice: (ecid: string) => void;
  ipswStatus: IpswStatusResponse | null;
  firmwareAuto?: FirmwareAutoState | null;
  selectedIpsw: string;
  onSelectIpsw: (filename: string) => void;
  useElevation: boolean;
  onToggleElevation: (val: boolean) => void;
  onTriggerDfu: () => Promise<void>;
  onRestartDevice: () => Promise<void>;
  onEnterRecovery: () => Promise<void>;
  onStartRevive: () => Promise<void>;
  onRequestEraseRestore: () => void;
  onAbortJob: () => Promise<void>;
  onAutoResolveIpsw: () => Promise<void>;
  onSaveSerial: (ecid: string, serial: string) => Promise<void>;
  onRefreshDevices: () => Promise<void>;
  onDecodeDfuError: (query: string) => Promise<DfuErrorDiagnosis | null>;
  isAutoResolving: boolean;
  activeJob: RestoreJobState | null;
  apiBaseUrl: string;
  previewMode?: boolean;
  onNavigate: (page: WorkbenchPage) => void;
}

interface BootStageDef {
  id: string;
  label: string;
  shortDesc: string;
  detail: string;
  typicalErrors: string;
  thresholdPct: number;
}

const BOOT_CHAIN_STAGES: BootStageDef[] = [
  {
    id: 'securerom',
    label: 'SecureROM',
    shortDesc: 'USB 0x1227',
    detail: 'Immutable silicon BootROM initializes USB-C DFU interface and awaits host-uploaded iBSS.',
    typicalErrors: '4042, 2009, VDM-HPM',
    thresholdPct: 5,
  },
  {
    id: 'ibss',
    label: 'iBSS',
    shortDesc: 'Stage 1 DRAM',
    detail: 'Signed iBoot Single Stage initializes SoC LPDDR memory and prepares the secure transfer buffer.',
    typicalErrors: '4014, 21, 14',
    thresholdPct: 20,
  },
  {
    id: 'ibec',
    label: 'iBEC',
    shortDesc: 'Recovery / TSS',
    detail: 'iBoot Environment Controller verifies Apple TSS APTicket personalization and boots RestoreOS.',
    typicalErrors: '3194, 4013, 100',
    thresholdPct: 40,
  },
  {
    id: 'llb',
    label: 'LLB & NOR',
    shortDesc: 'Low-Level Boot',
    detail: 'Flashes Low-Level Bootloader, DeviceTree, and SPI NOR firmware partitions for the SoC/T2.',
    typicalErrors: '4005, 4013',
    thresholdPct: 60,
  },
  {
    id: 'sep',
    label: 'SEP & RestoreOS',
    shortDesc: 'NAND / BridgeOS',
    detail: 'Updates Secure Enclave Processor (SEPOS), BridgeOS / macOS system image, and ANS2 NVMe controller.',
    typicalErrors: '9, 53, 4013',
    thresholdPct: 78,
  },
  {
    id: 'seal',
    label: 'APFS Seal',
    shortDesc: 'Verified Boot',
    detail: 'Seals APFS Preboot / System Snapshot cryptographic hash and reboots target into Normal Mode.',
    typicalErrors: '75',
    thresholdPct: 95,
  },
];

function inferIpswKind(entry: IpswCacheEntry): 'ibridge' | 'universal_mac' | 'ios' | 'other' {
  if (entry.firmwareKind) return entry.firmwareKind;
  const low = entry.filename.toLowerCase();
  if (low.includes('ibridge')) return 'ibridge';
  if (low.includes('universalmac')) return 'universal_mac';
  return 'other';
}

function getUsbPidLabel(mode: ConnectedDevice['mode'] | undefined): string {
  if (mode === 'DFU') return '05AC:1227 (Apple Mobile Device DFU)';
  if (mode === 'Recovery') return '05AC:1281 (Apple Recovery / iBoot)';
  if (mode === 'RestoreOS') return '05AC:1881 (Apple RestoreOS)';
  if (mode === 'Normal') return '05AC:NORM (Normal Boot / usbmuxd)';
  return '—';
}

export const DfuRestorePage: React.FC<DfuRestorePageProps> = ({
  health,
  activeDevice,
  devices,
  onSelectDevice,
  ipswStatus,
  firmwareAuto,
  selectedIpsw,
  onSelectIpsw,
  useElevation,
  onToggleElevation,
  onTriggerDfu,
  onRestartDevice,
  onEnterRecovery,
  onStartRevive,
  onRequestEraseRestore,
  onAbortJob,
  onAutoResolveIpsw,
  onSaveSerial,
  onRefreshDevices,
  onDecodeDfuError,
  isAutoResolving,
  activeJob,
  apiBaseUrl,
  previewMode = false,
  onNavigate,
}) => {
  const [focusedStageId, setFocusedStageId] = useState<string>('securerom');
  const [pendingControl, setPendingControl] = useState<'dfu' | 'recovery' | 'restart' | null>(null);
  const [startingRevive, setStartingRevive] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [refreshingTelemetry, setRefreshingTelemetry] = useState(false);

  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [savingSerial, setSavingSerial] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setSerialDraft(activeDevice?.serialNumber ?? '');
    setEditingSerial(false);
  }, [activeDevice?.ecid, activeDevice?.serialNumber]);

  const isT2 =
    activeDevice?.requiredFirmwareKind === 'ibridge' ||
    activeDevice?.architecture === 'ibridge_t2';

  const requiredKind = isT2 ? 'ibridge' : 'universal_mac';
  const allFiles = ipswStatus?.files ?? [];
  const autoState = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;

  const compatibleFiles = useMemo(() => {
    if (!activeDevice) return allFiles;
    return allFiles.filter((f) => {
      const k = inferIpswKind(f);
      if (requiredKind === 'ibridge') return k === 'ibridge';
      if (requiredKind === 'universal_mac') return k === 'universal_mac';
      return true;
    });
  }, [allFiles, activeDevice, requiredKind]);

  const selectedEntry = useMemo(
    () => allFiles.find((f) => f.filename === selectedIpsw) ?? null,
    [allFiles, selectedIpsw]
  );

  const isArchitectureMismatch = useMemo(() => {
    if (!activeDevice || !selectedEntry) return false;
    const selKind = inferIpswKind(selectedEntry);
    if (selKind !== 'ibridge' && selKind !== 'universal_mac') return false;
    return selKind !== requiredKind;
  }, [activeDevice, selectedEntry, requiredKind]);

  const isJobRunning =
    activeJob !== null &&
    activeJob.status === 'running' &&
    (activeJob.mode === 'dfu' || activeJob.mode === 'revive' || activeJob.mode === 'restore');

  // Allow 1-click Revive/Restore whenever a device is connected:
  // if no IPSW is manually selected (or mismatched), the backend automatically picks/pulls/downloads the exact latest signed firmware for the target architecture.
  const canFlash = Boolean(activeDevice) && !isJobRunning;

  const focusedStage =
    BOOT_CHAIN_STAGES.find((s) => s.id === focusedStageId) ?? BOOT_CHAIN_STAGES[0];

  const handleControl = async (action: 'dfu' | 'recovery' | 'restart') => {
    setPendingControl(action);
    try {
      if (action === 'dfu') await onTriggerDfu();
      else if (action === 'recovery') await onEnterRecovery();
      else await onRestartDevice();
    } finally {
      setPendingControl(null);
    }
  };

  const handleReviveClick = async () => {
    setStartingRevive(true);
    try {
      await onStartRevive();
    } finally {
      setStartingRevive(false);
    }
  };

  const handleAbortClick = async () => {
    setAborting(true);
    try {
      await onAbortJob();
    } finally {
      setAborting(false);
    }
  };

  const handleRefreshTelemetry = async () => {
    setRefreshingTelemetry(true);
    try {
      await onRefreshDevices();
    } finally {
      setRefreshingTelemetry(false);
    }
  };

  const handleSaveSerialInline = async () => {
    if (!activeDevice || !serialDraft.trim()) return;
    setSavingSerial(true);
    try {
      await onSaveSerial(activeDevice.ecid, serialDraft.trim().toUpperCase());
      setEditingSerial(false);
    } finally {
      setSavingSerial(false);
    }
  };

  const copyText = async (key: string, value: string) => {
    if (!value || value === '—') return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const regs = activeDevice?.bootromRegisters;

  const telemetryRows = useMemo(() => {
    if (!activeDevice) return [];
    const fwLabel = isT2 ? 'iBridgeOS (Apple T2)' : 'UniversalMac (Apple Silicon)';
    const rows: Array<{
      key: string;
      label: string;
      value: string;
      secondary?: string;
      source: string;
      copyable?: boolean;
      editableSerial?: boolean;
      accent?: 'amber' | 'blue' | 'emerald' | 'default';
    }> = [
      {
        key: 'model',
        label: 'Mac Model',
        value: activeDevice.modelName,
        secondary: `Identifier: ${activeDevice.productType}`,
        source: 'ProductType / Apple Model Map',
        copyable: true,
      },
      {
        key: 'chipset',
        label: 'Chipset / Silicon Version',
        value: activeDevice.chipFamily ?? activeDevice.chipId,
        secondary: `Chip ID (CPID): ${activeDevice.chipId}${regs?.cprv ? ` · Chip Rev (CPRV): ${regs.cprv}` : ''}`,
        source: 'SecureROM CPID / CPRV',
        copyable: true,
        accent: isT2 ? 'amber' : 'blue',
      },
      {
        key: 'serial',
        label: 'Hardware Serial Number',
        value: activeDevice.serialNumber || 'Not read in DFU yet — click Edit to cache',
        secondary: `Origin: ${String(activeDevice.serialSource || 'unknown').toUpperCase()} (persisted by ECID)`,
        source: 'ideviceinfo / ECID Local DB',
        copyable: Boolean(activeDevice.serialNumber),
        editableSerial: true,
        accent: activeDevice.serialNumber ? 'emerald' : 'amber',
      },
      {
        key: 'ecid',
        label: 'ECID (Exclusive Chip ID)',
        value: activeDevice.ecid,
        secondary: `Decimal: ${activeDevice.ecidDecimal}`,
        source: 'SecureROM ECID',
        copyable: true,
        accent: 'amber',
      },
      {
        key: 'udid',
        label: 'Hardware UDID',
        value: activeDevice.udid || '—',
        source: 'USB Serial / cfgutil',
        copyable: Boolean(activeDevice.udid),
      },
      {
        key: 'board',
        label: 'Board ID (BDID)',
        value: activeDevice.boardId || '—',
        secondary: activeDevice.usbLocation ? `USB Path: ${activeDevice.usbLocation}` : undefined,
        source: 'SecureROM BDID / IORegistry',
        copyable: Boolean(activeDevice.boardId),
      },
      {
        key: 'mode',
        label: 'Current Boot Mode & USB PID',
        value: `${activeDevice.mode} Mode`,
        secondary: getUsbPidLabel(activeDevice.mode),
        source: 'USB Bus Enumeration',
        accent:
          activeDevice.mode === 'DFU'
            ? 'amber'
            : activeDevice.mode === 'Recovery' || activeDevice.mode === 'RestoreOS'
              ? 'blue'
              : 'emerald',
      },
      {
        key: 'firmware',
        label: 'Required Firmware & Auto-Match',
        value: fwLabel,
        secondary: activeDevice.recommendedIpsw
          ? `${activeDevice.recommendedIpsw} (v${activeDevice.recommendedIpswVersion ?? '?'} · ${activeDevice.recommendedIpswBuild ?? '?'})`
          : 'No compatible IPSW in local cache yet',
        source: 'Auto-Architecture Router',
        accent: activeDevice.recommendedIpsw ? 'emerald' : 'amber',
      },
      {
        key: 'srtg',
        label: 'SecureROM / BootROM Tag (SRTG)',
        value: regs?.srtg ?? '—',
        secondary: regs?.ibfl ? `iBoot Flags (IBFL): ${regs.ibfl}` : undefined,
        source: 'irecovery -q (SRTG / IBFL)',
        copyable: Boolean(regs?.srtg),
      },
      {
        key: 'fuses',
        label: 'Silicon Fuses & Security Domain',
        value: regs?.cpfm ? `CPFM ${regs.cpfm}` : regs?.prod ?? '—',
        secondary:
          regs?.scep || regs?.sdom
            ? `Security Epoch (SCEP): ${regs?.scep ?? '—'} · Domain (SDOM): ${regs?.sdom ?? '—'}`
            : undefined,
        source: 'BootROM CPFM / SCEP / SDOM',
      },
      {
        key: 'session',
        label: 'ECID Repair Session Tally',
        value: `${activeDevice.sessionCount} Total · ${activeDevice.passedCount} Passed · ${activeDevice.failedCount} Failed`,
        secondary: `Last Synced: ${formatDateShort(activeDevice.lastSyncedAt)} · Log: ${activeDevice.activeSessionLogFile}`,
        source: 'Local Device DB',
      },
    ];

    if (regs?.nonc || regs?.pwnd) {
      rows.push({
        key: 'nonce',
        label: 'APNonce / Exploit State',
        value: regs.nonc || regs.pwnd || '—',
        secondary: regs.pwnd && regs.nonc ? `PWND: ${regs.pwnd}` : undefined,
        source: 'irecovery -q (NONC / PWND)',
        copyable: true,
      });
    }

    return rows;
  }, [activeDevice, isT2, regs]);

  const handleCopyFullSpec = async () => {
    if (!activeDevice) return;
    const text = telemetryRows
      .map((r) => `${r.label}: ${r.value}${r.secondary ? ` (${r.secondary})` : ''}`)
      .join('\n');
    await copyText('full-spec', text);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="dfu-restore" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              DFU, Recovery &amp; Firmware Restore
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Switch target boot states (DFU, Recovery, Restart), inspect live MacBook DFU hardware telemetry, and execute Revive or Erase &amp; Restore.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {devices.length > 1 && (
            <div className="flex items-center gap-1 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1">
              {devices.map((dev) => (
                <button
                  key={dev.ecid}
                  type="button"
                  onClick={() => onSelectDevice(dev.ecid)}
                  className={`rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    dev.ecid === activeDevice?.ecid
                      ? 'bg-blue-600 text-white'
                      : 'text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-text)]'
                  }`}
                >
                  {dev.requiredFirmwareKind === 'ibridge' ? 'T2' : 'M-Series'} · {dev.productType}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => onNavigate('ipsw-manager')}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
          >
            <HardDrive className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>Manage IPSW Cache</span>
          </button>
        </div>
      </div>

      {/* Top Split: 1. Target Boot-State Controls (DFU / Recovery / Restart) & 2. Firmware Flash Engine */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Step 1: Boot-State Controls */}
        <section className="lg:col-span-5 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Power className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <h2 className="text-sm font-semibold text-[var(--wb-text)]">
                  1. Target Boot-State Control
                </h2>
              </div>
              <span
                className={`font-mono text-xs font-semibold ${
                  activeDevice?.mode === 'DFU'
                    ? 'text-amber-700 dark:text-amber-400'
                    : activeDevice?.mode === 'Recovery' || activeDevice?.mode === 'RestoreOS'
                      ? 'text-blue-700 dark:text-blue-400'
                      : activeDevice
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-[var(--wb-text-muted)]'
                }`}
              >
                {activeDevice ? `${String(activeDevice.mode || 'DFU').toUpperCase()} MODE` : 'NO TARGET'}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-[var(--wb-text-secondary)]">
              Command the connected MacBook into <span className="text-amber-700 dark:text-amber-300 font-medium">DFU (0x1227)</span> via USB-PD VDM, enter{' '}
              <span className="text-blue-700 dark:text-blue-300 font-medium">Recovery (0x1281)</span>, or perform a clean hardware{' '}
              <span className="text-[var(--wb-text)] font-medium">Restart</span> directly from the bench.
            </p>

            {/* 3 Primary Boot-State Action Buttons */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => void handleControl('dfu')}
                disabled={pendingControl !== null || isJobRunning}
                className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-amber-600/45 bg-amber-500/12 px-3 py-3 text-center transition-colors hover:bg-amber-500/20 dark:border-amber-500/60 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 disabled:opacity-40"
              >
                <Zap className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <span className="text-xs font-semibold text-amber-900 dark:text-amber-200 whitespace-nowrap">
                  {pendingControl === 'dfu' ? 'Triggering...' : 'Enter DFU'}
                </span>
                <span className="font-mono text-[10px] text-amber-700 dark:text-amber-400/80">VDM · 0x1227</span>
              </button>

              <button
                type="button"
                onClick={() => void handleControl('recovery')}
                disabled={pendingControl !== null || isJobRunning}
                className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-blue-600/45 bg-blue-500/10 px-3 py-3 text-center transition-colors hover:bg-blue-500/18 dark:border-blue-500/50 dark:bg-blue-500/12 dark:hover:bg-blue-500/22 disabled:opacity-40"
              >
                <Wrench className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-semibold text-blue-900 dark:text-blue-200 whitespace-nowrap">
                  {pendingControl === 'recovery' ? 'Switching...' : 'Recovery'}
                </span>
                <span className="font-mono text-[10px] text-blue-700 dark:text-blue-400/80">iBoot · 0x1281</span>
              </button>

              <button
                type="button"
                onClick={() => void handleControl('restart')}
                disabled={pendingControl !== null || isJobRunning}
                className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-3 text-center transition-colors hover:bg-[var(--wb-elevated)] disabled:opacity-40"
              >
                <RotateCcw className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span className="text-xs font-semibold text-[var(--wb-text)] whitespace-nowrap">
                  {pendingControl === 'restart' ? 'Restarting...' : 'Restart'}
                </span>
                <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">Reset · Reboot</span>
              </button>
            </div>

            <label className="flex items-start gap-2.5 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={useElevation}
                onChange={(e) => onToggleElevation(e.target.checked)}
                className="mt-0.5 rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-blue-600"
              />
              <div>
                <div className="font-medium text-[var(--wb-text)]">
                  macOS Admin Elevation (AppleHPM VDM)
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--wb-text-muted)]">
                  Authorizes <span className="font-mono">macvdmtool</span> USB-PD controller writes on Apple Silicon hosts.
                </div>
              </div>
            </label>
          </div>

          <div className="flex items-center justify-between border-t border-[var(--wb-border)] pt-3 font-mono text-[11px] text-[var(--wb-text-muted)]">
            <span>Host: {health ? `${health.arch}` : 'arm64 (Preview)'}</span>
            <span>
              {health?.tools.macvdmtool || previewMode ? 'macvdmtool ready' : 'Manual key fallback'}
            </span>
          </div>
        </section>

        {/* Step 2: Architecture-Shielded Revive & Restore */}
        <section className="lg:col-span-7 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <h2 className="text-sm font-semibold text-[var(--wb-text)]">
                  2. Firmware Selection &amp; Flash Execution
                </h2>
              </div>
              <span className="font-mono text-xs text-[var(--wb-text-muted)]">
                Engine: {health?.tools.cfgutil ? 'cfgutil -v' : health?.tools.idevicerestore ? 'idevicerestore' : 'cfgutil -v'}
              </span>
            </div>

            {/* Architecture Compatibility Shield & Autonomous Firmware Status */}
            {activeDevice && (
              <div
                className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs ${
                  isArchitectureMismatch
                    ? 'border-amber-600/45 bg-amber-500/10 text-amber-900 dark:border-amber-500/60 dark:text-amber-200'
                    : autoState?.phase === 'downloading'
                      ? 'border-blue-600/40 bg-blue-500/10 text-blue-900 dark:border-blue-500/50 dark:text-blue-200'
                      : selectedEntry
                        ? 'border-emerald-600/35 bg-emerald-500/8 text-emerald-900 dark:border-emerald-500/40 dark:text-emerald-200'
                        : 'border-blue-600/35 bg-blue-500/8 text-blue-900 dark:border-blue-500/40 dark:text-blue-200'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isArchitectureMismatch ? (
                    <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  ) : autoState?.phase === 'downloading' ? (
                    <RefreshCw className="h-4 w-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
                  ) : selectedEntry ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    {isArchitectureMismatch ? (
                      <span>
                        <strong>Auto-Switch Armed:</strong> Target is{' '}
                        <span className="font-mono">{isT2 ? 'Intel T2 (0x8012)' : activeDevice.chipFamily ?? 'Apple Silicon'}</span> — Revive/Restore will automatically switch to the latest signed{' '}
                        <span className="font-mono">{isT2 ? 'iBridgeOS' : 'UniversalMac'}</span> IPSW.
                      </span>
                    ) : autoState?.phase === 'downloading' ? (
                      <span>
                        <strong>Background Download Active ({autoState.downloadProgress}%):</strong>{' '}
                        {autoState.message} Clicking Revive/Restore will start automatically once verified.
                      </span>
                    ) : selectedEntry ? (
                      <span>
                        <strong>Auto-Matched Latest:</strong>{' '}
                        <span className="font-mono">{activeDevice.chipFamily ?? activeDevice.chipId}</span> paired with{' '}
                        <span className="font-mono">{isT2 ? 'iBridgeOS' : 'UniversalMac'}</span> v{selectedEntry.version} ({selectedEntry.buildId}).
                      </span>
                    ) : (
                      <span>
                        <strong>Autonomous Firmware Ready:</strong> Clicking Revive or Restore will automatically pull from Finder/Configurator or download the latest signed{' '}
                        <span className="font-mono">{isT2 ? 'iBridgeOS' : 'UniversalMac'}</span> build from Apple.
                      </span>
                    )}
                  </div>
                </div>

                {!selectedEntry && autoState?.phase !== 'downloading' && (
                  <button
                    type="button"
                    disabled={isAutoResolving}
                    onClick={() => void onAutoResolveIpsw()}
                    className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>{isAutoResolving ? 'Fetching...' : 'Pre-Fetch Now'}</span>
                  </button>
                )}
              </div>
            )}

            {/* IPSW Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="ipsw-selector" className="font-medium text-[var(--wb-text-secondary)]">
                  Target Firmware Archive ({compatibleFiles.length} compatible / {allFiles.length} cached)
                </label>
                <button
                  type="button"
                  disabled={isAutoResolving}
                  onClick={() => void onAutoResolveIpsw()}
                  className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-500 dark:text-blue-400 dark:hover:text-blue-300 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${isAutoResolving ? 'animate-spin' : ''}`} />
                  <span>Auto-Select Latest</span>
                </button>
              </div>
              <select
                id="ipsw-selector"
                value={selectedIpsw}
                onChange={(e) => onSelectIpsw(e.target.value)}
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-3 py-2.5 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none"
              >
                <option value="">
                  AUTO — Automatically select &amp; download latest signed {isT2 ? 'iBridgeOS (T2)' : 'UniversalMac'} firmware
                </option>
                {allFiles.map((file) => {
                  const kind = inferIpswKind(file);
                  const compat =
                    !activeDevice ||
                    kind === requiredKind ||
                    (kind !== 'ibridge' && kind !== 'universal_mac');
                  return (
                    <option key={file.filename} value={file.filename}>
                      {compat ? '[MATCH] ' : '[INCOMPATIBLE] '}
                      {file.filename} · v{file.version} ({file.buildId}) · {formatBytes(file.sizeBytes)}
                    </option>
                  );
                })}
              </select>
              {selectedEntry && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--wb-text-muted)]">
                  <span>Build: {selectedEntry.buildId}</span>
                  <span>·</span>
                  <span className="tabular-nums">Size: {formatBytes(selectedEntry.sizeBytes)}</span>
                  <span>·</span>
                  <span>Source: {selectedEntry.source ?? 'Local Cache'}</span>
                  {selectedEntry.verified && (
                    <>
                      <span>·</span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">SHA-1 &amp; Manifest Verified</span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Revive / Erase & Restore / Abort Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              disabled={!canFlash || startingRevive}
              onClick={() => void handleReviveClick()}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap transition-colors"
            >
              <RotateCcw className="h-4 w-4" />
              <span>{startingRevive ? 'Starting Revive...' : 'Revive (Preserve Data)'}</span>
            </button>

            <button
              type="button"
              disabled={!canFlash}
              onClick={onRequestEraseRestore}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-md border border-red-600/50 bg-red-500/12 px-4 py-2.5 text-xs font-semibold text-red-700 hover:bg-red-500/20 dark:border-red-500/60 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/25 disabled:opacity-40 whitespace-nowrap transition-colors"
            >
              <Trash2 className="h-4 w-4" />
              <span>Erase &amp; Restore (Factory)</span>
            </button>

            {isJobRunning && (
              <button
                type="button"
                disabled={aborting}
                onClick={() => void handleAbortClick()}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-red-600 bg-red-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <OctagonX className="h-4 w-4" />
                <span>{aborting ? 'Aborting...' : 'Abort'}</span>
              </button>
            )}
          </div>
        </section>
      </div>

      {/* Visual Stage-by-Stage Restore Progress Bar (iBSS -> iBEC -> SEP -> Filesystem) */}
      <RestoreStageProgressBar
        activeJob={activeJob}
        apiBaseUrl={apiBaseUrl}
        previewMode={previewMode}
      />

      {/* SECTION BELOW CONTROLS: Complete DFU MacBook Hardware & SecureROM Telemetry Specification Table */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-[var(--wb-text)]">
              MacBook DFU Hardware &amp; SecureROM Telemetry Table
            </h2>
            {activeDevice && (
              <span className="font-mono text-xs text-[var(--wb-text-secondary)]">
                · {activeDevice.modelName} ({activeDevice.chipId})
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeDevice && (
              <button
                type="button"
                onClick={() => void handleCopyFullSpec()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
              >
                {copiedKey === 'full-spec' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-emerald-700 dark:text-emerald-400">Copied Spec</span>
                  </>
                ) : (
                  <>
                    <Clipboard className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                    <span>Copy Full Spec</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              disabled={refreshingTelemetry}
              onClick={() => void handleRefreshTelemetry()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingTelemetry ? 'animate-spin' : ''}`} />
              <span>Read DFU Registers</span>
            </button>
          </div>
        </div>

        {!activeDevice ? (
          <div className="p-8 text-center space-y-2">
            <Cpu className="mx-auto h-7 w-7 text-[var(--wb-text-muted)]" />
            <div className="text-sm font-medium text-[var(--wb-text)]">
              No MacBook Connected in DFU / Recovery / Normal Mode
            </div>
            <p className="text-xs text-[var(--wb-text-secondary)] max-w-lg mx-auto">
              Connect the target MacBook’s designated DFU USB-C port to this host Mac, or click <strong>Enter DFU</strong> above. Model, chipset version, serial number, ECID, Board ID, and SecureROM registers will populate here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                <tr>
                  <th className="px-5 py-2.5 font-medium w-[240px]">Hardware Parameter</th>
                  <th className="px-4 py-2.5 font-medium">Extracted DFU Telemetry Value</th>
                  <th className="px-4 py-2.5 font-medium hidden md:table-cell">Register / Source</th>
                  <th className="px-5 py-2.5 text-right font-medium w-[120px]">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--wb-border)]">
                {telemetryRows.map((row) => {
                  const valColor =
                    row.accent === 'amber'
                      ? 'text-amber-700 dark:text-amber-300'
                      : row.accent === 'blue'
                        ? 'text-blue-700 dark:text-blue-300'
                        : row.accent === 'emerald'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-[var(--wb-text)]';

                  return (
                    <tr key={row.key} className="hover:bg-[var(--wb-surface-alt)] transition-colors">
                      <td className="px-5 py-3 font-medium text-[var(--wb-text-secondary)] align-top whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="px-4 py-3 align-top">
                        {row.editableSerial && editingSerial ? (
                          <div className="flex flex-wrap items-center gap-2 max-w-md">
                            <input
                              type="text"
                              value={serialDraft}
                              onChange={(e) => setSerialDraft(e.target.value)}
                              placeholder="Enter 10–12 char Apple Serial (e.g. C02...)"
                              className="flex-1 min-w-[180px] rounded border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--wb-text)] uppercase focus:border-blue-500 focus:outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={savingSerial}
                              onClick={() => void handleSaveSerialInline()}
                              className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                            >
                              {savingSerial ? 'Saving...' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSerial(false);
                                setSerialDraft(activeDevice.serialNumber);
                              }}
                              className="rounded border border-[var(--wb-border-strong)] p-1 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                              aria-label="Cancel serial edit"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className={`font-mono text-xs font-semibold tabular-nums ${valColor} break-all`}>
                              {row.value}
                            </div>
                            {row.secondary && (
                              <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums break-all">
                                {row.secondary}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[var(--wb-text-muted)] align-top hidden md:table-cell whitespace-nowrap">
                        {row.source}
                      </td>
                      <td className="px-5 py-3 text-right align-top whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {row.editableSerial && !editingSerial && (
                            <button
                              type="button"
                              onClick={() => setEditingSerial(true)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]"
                              title="Edit & cache Serial Number for this ECID"
                            >
                              <Pencil className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                              <span>Edit</span>
                            </button>
                          )}
                          {row.copyable && (
                            <button
                              type="button"
                              onClick={() => void copyText(row.key, row.value)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
                              title={`Copy ${row.label}`}
                            >
                              {copiedKey === row.key ? (
                                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Clipboard className="h-3 w-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Live Restore / Revive / Boot-State Execution Console & Pass/Fail Verdict */}
      {activeJob && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {activeJob.status === 'completed' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : activeJob.status === 'failed' ? (
                <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
              ) : (
                <RefreshCw className="h-4 w-4 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
              )}
              <span className="font-semibold text-[var(--wb-text)] uppercase">
                {activeJob.mode} Job · {activeJob.stage}
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono text-[var(--wb-text-secondary)]">{activeJob.ecid}</span>
              {activeJob.verdict && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span
                    className={`font-mono font-semibold uppercase ${
                      activeJob.verdict === 'passed'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    VERDICT: {activeJob.verdict}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-3">
              <span className="font-mono text-xs font-semibold tabular-nums text-[var(--wb-text)]">
                {activeJob.progressPercent}%
              </span>
              {activeJob.attemptLogFile && !previewMode && (
                <a
                  href={`${apiBaseUrl}/api/devices/${encodeURIComponent(activeJob.ecid)}/logs/${encodeURIComponent(activeJob.attemptLogFile)}`}
                  download={activeJob.attemptLogFile}
                  className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                >
                  <Download className="h-3 w-3" />
                  <span>Download Attempt Log</span>
                </a>
              )}
            </div>
          </div>

          <div className="h-1.5 w-full bg-[var(--wb-surface-alt)]">
            <div
              className={`h-full transition-all duration-300 ${
                activeJob.status === 'failed'
                  ? 'bg-red-600 dark:bg-red-500'
                  : activeJob.status === 'completed'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-blue-600 dark:bg-blue-500 animate-bar-sheen'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, activeJob.progressPercent))}%` }}
            />
          </div>

          {activeJob.failureReason && (
            <div className="border-b border-red-600/30 bg-red-500/10 px-5 py-2.5 font-mono text-xs text-red-900 dark:text-red-300">
              Failure Detected: {activeJob.failureReason}
            </div>
          )}

          <div className="max-h-56 overflow-auto bg-[var(--wb-terminal)] p-4 font-mono text-[11px] leading-relaxed text-slate-200 space-y-1">
            {(Array.isArray(activeJob.logs) ? activeJob.logs : []).map((rawLine, i) => {
              const line = String(rawLine ?? '');
              const isErr = /error|fail|panic|amrestore/i.test(line) && !/0 errors|err=0/i.test(line);
              const isPass = /verdict:\s*passed|completed cleanly|restarted cleanly/i.test(line);
              return (
                <div
                  key={`${activeJob.jobId}-${i}`}
                  className={isErr ? 'text-red-400' : isPass ? 'text-emerald-400 font-semibold' : 'text-slate-200'}
                >
                  {line}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Interactive 6-Stage Apple Boot Chain Pipeline */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-border)] px-5 py-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-[var(--wb-text)]">
              Apple Secure Boot Chain Pipeline
            </h2>
            <span className="text-xs text-[var(--wb-text-muted)]">
              · Click any stage to inspect verification scope &amp; fault signatures
            </span>
          </div>
          {activeJob && (
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                activeJob.status === 'completed'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : activeJob.status === 'failed'
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {activeJob.stage} · {activeJob.progressPercent}%
            </span>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            {BOOT_CHAIN_STAGES.map((st, idx) => {
              const pct = activeJob?.progressPercent ?? 0;
              const isCompleted =
                activeJob &&
                ((activeJob.status === 'completed' && pct >= 100) ||
                  (activeJob.status === 'running' && pct >= st.thresholdPct + 15));
              const isFailedHere =
                activeJob?.status === 'failed' &&
                String(activeJob.diagnosis?.stage ?? '').toLowerCase().includes(st.id.slice(0, 3));
              const isActive =
                activeJob?.status === 'running' &&
                pct >= st.thresholdPct &&
                pct < st.thresholdPct + 20;
              const isFocused = focusedStageId === st.id;

              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setFocusedStageId(st.id)}
                  className={`rounded-md border p-3 text-left transition-colors ${
                    isFailedHere
                      ? 'border-red-600 bg-red-500/10'
                      : isActive
                        ? 'border-amber-600 dark:border-amber-500 bg-amber-500/10'
                        : isCompleted
                          ? 'border-emerald-600/45 bg-emerald-500/6'
                          : isFocused
                            ? 'border-blue-600 dark:border-blue-500 bg-blue-600/8 dark:bg-blue-500/12'
                            : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] hover:border-[var(--wb-border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-[var(--wb-text-muted)]">
                    <span>0{idx + 1}</span>
                    {isCompleted && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
                    {isFailedHere && <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />}
                  </div>
                  <div className="mt-1.5 text-xs font-semibold text-[var(--wb-text)]">{st.label}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-secondary)]">{st.shortDesc}</div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-4 py-3 text-xs">
            <div className="space-y-0.5">
              <span className="font-semibold text-[var(--wb-text)]">{focusedStage.label}:</span>{' '}
              <span className="text-[var(--wb-text-secondary)]">{focusedStage.detail}</span>
            </div>
            <div className="font-mono text-[11px] font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap shrink-0">
              Common Errors: {focusedStage.typicalErrors}
            </div>
          </div>
        </div>
      </section>

      {/* Integrated Apple DFU Error Diagnostics & Triage Decoder */}
      <DfuErrorDiagnosticsPanel
        activeDiagnosis={activeJob?.diagnosis ?? null}
        onDecodeRemote={onDecodeDfuError}
      />
    </div>
  );
};
