import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clipboard,
  Copy,
  Cpu,
  Download,
  FileJson,
  History,
  Lock,
  MinusCircle,
  Pencil,
  Play,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
  XCircle,
  Zap,
} from './Icons';
import type {
  BridgeHealth,
  ConnectedDevice,
  InfoPullLiveState,
  InfoPullProbeKey,
  InfoPullSerialSource,
  InfoPullStageResult,
  WorkbenchPage,
} from '../types';
import { buildFallbackWorkflowProfile, formatDateShort } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';

interface InfoPullerPageProps {
  health: BridgeHealth | null;
  activeDevice: ConnectedDevice | null;
  devices: ConnectedDevice[];
  availablePorts: string[];
  onSelectDevice: (ecid: string) => void;
  pullState: InfoPullLiveState;
  onRunInfoPull?: (options: {
    ecid?: string;
    probes: Record<InfoPullProbeKey, boolean>;
    serialPort?: string;
    allowActiveSerialTx?: boolean;
  }) => Promise<void>;
  onRunPull?: (
    probes: InfoPullProbeKey[],
    serialPort?: string,
    allowActiveSerialTx?: boolean
  ) => Promise<void>;
  onRefreshSerialPorts?: () => void | Promise<void>;
  onClearPullConsole: () => void;
  onSaveSerial: (ecid: string, serial: string) => Promise<void>;
  onNavigate: (page: WorkbenchPage) => void;
  previewMode?: boolean;
}

interface ProbeToggleDef {
  id: InfoPullProbeKey;
  label: string;
  tools: string;
  description: string;
}

const PROBE_DEFS: ProbeToggleDef[] = [
  {
    id: 'dfu_recovery',
    label: 'USB DFU & Recovery',
    tools: 'irecovery · cfgutil',
    description: 'Reads SecureROM ECID, CPID, BDID, BootROM registers, and Recovery serial tags.',
  },
  {
    id: 'normal_usb',
    label: 'Normal Mode & USB Bus',
    tools: 'ideviceinfo · system_profiler · ioreg',
    description: 'Pulls live serial number, OS/BridgeOS build, activation state, and USB descriptors.',
  },
  {
    id: 'serial_uart',
    label: 'USB-C Serial Console',
    tools: 'UART buffer · /dev/cu.*',
    description: 'Scans active UART frames or attached debug console for SrNm and board telemetry.',
  },
  {
    id: 'ecid_cache',
    label: 'ECID Cache & Archive',
    tools: 'device_db · session log',
    description: 'Auto-fills previously cached serial numbers by ECID and saves this pull snapshot.',
  },
];

function formatSerialSourceLabel(source: InfoPullSerialSource): {
  label: string;
  tone: 'emerald' | 'blue' | 'amber' | 'muted';
} {
  switch (source) {
    case 'live_normal':
      return { label: 'Live Normal (ideviceinfo)', tone: 'emerald' };
    case 'live_recovery':
      return { label: 'Live Recovery (cfgutil / irecovery)', tone: 'emerald' };
    case 'live_serial':
      return { label: 'Live Serial UART (syscfg)', tone: 'blue' };
    case 'manual':
      return { label: 'Manually Entered by Technician', tone: 'blue' };
    case 'cached':
      return { label: 'Auto-Filled from ECID Database', tone: 'amber' };
    default:
      return { label: 'Not Exposed in DFU Mode', tone: 'muted' };
  }
}

function getStageStatusMeta(status: InfoPullStageResult['status']): {
  label: string;
  textClass: string;
  borderClass: string;
} {
  switch (status) {
    case 'running':
      return {
        label: 'Running',
        textClass: 'text-blue-400',
        borderClass: 'border-cyan-500/55 bg-cyan-500/10',
      };
    case 'completed':
      return {
        label: 'Complete',
        textClass: 'text-emerald-400',
        borderClass: 'border-emerald-500/40 bg-emerald-500/10',
      };
    case 'skipped':
      return {
        label: 'Skipped',
        textClass: 'text-[var(--wb-text-muted)]',
        borderClass: 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)]',
      };
    case 'error':
      return {
        label: 'Error',
        textClass: 'text-red-400',
        borderClass: 'border-red-500/45 bg-red-500/10',
      };
    default:
      return {
        label: 'Ready',
        textClass: 'text-[var(--wb-text-muted)]',
        borderClass: 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)]',
      };
  }
}

function getUsbPidDescriptor(mode: string): string {
  if (mode === 'DFU') return '05AC:1227 (Apple Mobile Device DFU)';
  if (mode === 'Recovery') return '05AC:1281 (Apple Recovery / iBoot)';
  if (mode === 'RestoreOS') return '05AC:1881 (Apple RestoreOS)';
  if (mode === 'Normal') return '05AC:NORM (Normal Mode / usbmuxd)';
  return '—';
}

export const InfoPullerPage: React.FC<InfoPullerPageProps> = ({
  health,
  activeDevice,
  devices,
  availablePorts,
  onSelectDevice,
  pullState,
  onRunInfoPull,
  onRunPull,
  onRefreshSerialPorts,
  onClearPullConsole,
  onSaveSerial,
  onNavigate,
  previewMode = false,
}) => {
  const [probes, setProbes] = useState<Record<InfoPullProbeKey, boolean>>({
    dfu_recovery: true,
    normal_usb: true,
    serial_uart: true,
    ecid_cache: true,
  });
  const [allowActiveSerialTx, setAllowActiveSerialTx] = useState(false);
  const [probesDirtySincePull, setProbesDirtySincePull] = useState(false);
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [refreshingPorts, setRefreshingPorts] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [savingSerial, setSavingSerial] = useState(false);

  const consoleScrollRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const hostIsAppleSilicon = health ? health.arch === 'arm64' : undefined;
  const workflow = useMemo(
    () => activeDevice?.workflowProfile ?? buildFallbackWorkflowProfile(activeDevice, hostIsAppleSilicon),
    [activeDevice, hostIsAppleSilicon]
  );

  const isMacDfuTarget = Boolean(
    activeDevice &&
      (workflow.profileId === 'intel_t2' || workflow.profileId === 'apple_silicon') &&
      activeDevice.mode === 'DFU'
  );
  const normalUsbBlocked = isMacDfuTarget;
  const serialUartBlocked = Boolean(
    activeDevice &&
      (workflow.profileId === 'intel_t2' || !workflow.supportedCommands.uart1v2Serial)
  );

  const isProbeBlocked = (id: InfoPullProbeKey): boolean => {
    if (id === 'normal_usb') return normalUsbBlocked;
    if (id === 'serial_uart') return serialUartBlocked;
    return false;
  };

  const getProbeBlockedBadge = (id: InfoPullProbeKey): string | null => {
    if (id === 'normal_usb' && normalUsbBlocked) {
      return workflow.profileId === 'intel_t2'
        ? 'Blocked in T2 DFU — prevents unsupported lockdownd signals'
        : 'Blocked in Mac DFU — prevents unsupported lockdownd signals';
    }
    if (id === 'serial_uart' && serialUartBlocked) {
      return workflow.profileId === 'intel_t2'
        ? 'Blocked for Intel T2 — prevents unsupported signals'
        : 'Blocked on this host — VDM UART unavailable';
    }
    return null;
  };

  // Automatically uncheck blocked probes whenever connected target/mode changes
  useEffect(() => {
    setProbes((prev) => {
      const nextNormal = normalUsbBlocked ? false : prev.normal_usb;
      const nextSerial = serialUartBlocked ? false : prev.serial_uart;
      if (nextNormal === prev.normal_usb && nextSerial === prev.serial_uart) {
        return prev;
      }
      return {
        ...prev,
        normal_usb: nextNormal,
        serial_uart: nextSerial,
      };
    });
    if (serialUartBlocked) {
      setAllowActiveSerialTx(false);
    }
  }, [activeDevice?.ecid, normalUsbBlocked, serialUartBlocked]);

  const report = pullState.report;
  const enabledProbeCount = Object.values(probes).filter(Boolean).length;
  const lastLogLine = pullState.logs.length > 0 ? pullState.logs[pullState.logs.length - 1] : '';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Container-local auto-scroll keyed on last log entry (works even after hitting 251-line ring cap)
  useEffect(() => {
    const el = consoleScrollRef.current;
    if (!el || pullState.logs.length === 0) return;
    el.scrollTop = el.scrollHeight;
  }, [lastLogLine, pullState.logs.length]);

  useEffect(() => {
    if (pullState.running) {
      setProbesDirtySincePull(false);
    }
  }, [pullState.running, pullState.pullId]);

  useEffect(() => {
    const currentSn = report?.serialNumber || activeDevice?.serialNumber || '';
    setSerialDraft(currentSn);
    setEditingSerial(false);
  }, [report?.ecid, report?.serialNumber, activeDevice?.ecid, activeDevice?.serialNumber]);

  const toggleProbe = (id: InfoPullProbeKey) => {
    if (isProbeBlocked(id)) return;
    setProbes((prev) => ({ ...prev, [id]: !prev[id] }));
    setProbesDirtySincePull(true);
  };

  const handleRunPull = async () => {
    const safeProbes: Record<InfoPullProbeKey, boolean> = {
      dfu_recovery: probes.dfu_recovery,
      normal_usb: normalUsbBlocked ? false : probes.normal_usb,
      serial_uart: serialUartBlocked ? false : probes.serial_uart,
      ecid_cache: probes.ecid_cache,
    };
    const activeProbeKeys = (Object.keys(safeProbes) as InfoPullProbeKey[]).filter(
      (k) => safeProbes[k]
    );
    if (activeProbeKeys.length === 0 || pullState.running) return;
    setProbesDirtySincePull(false);
    const txAllowed = safeProbes.serial_uart && allowActiveSerialTx;
    if (onRunPull) {
      await onRunPull(activeProbeKeys, selectedPort || undefined, txAllowed);
    } else if (onRunInfoPull) {
      await onRunInfoPull({
        ecid: activeDevice?.ecid,
        probes: safeProbes,
        serialPort: selectedPort || undefined,
        allowActiveSerialTx: txAllowed,
      });
    }
  };

  const handleRefreshPorts = async () => {
    if (!onRefreshSerialPorts || refreshingPorts) return;
    setRefreshingPorts(true);
    try {
      await onRefreshSerialPorts();
    } finally {
      setRefreshingPorts(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    if (!value || value === '—') return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard blocked in iframe
    }
  };

  const handleSaveSerialInline = async () => {
    const targetEcid = report?.ecid || activeDevice?.ecid;
    if (!targetEcid || !serialDraft.trim() || savingSerial) return;
    setSavingSerial(true);
    try {
      await onSaveSerial(targetEcid, serialDraft.trim().toUpperCase());
      setEditingSerial(false);
    } finally {
      setSavingSerial(false);
    }
  };

  const reportMismatch = Boolean(
    report?.detected &&
      report.ecid &&
      activeDevice?.ecid &&
      report.ecid.toLowerCase() !== activeDevice.ecid.toLowerCase()
  );

  const telemetrySections = useMemo(() => {
    if (!report || !report.detected) return [];
    const snMeta = formatSerialSourceLabel(report.serialSource);
    const regs = report.bootromRegisters || {};
    const isT2 = report.requiredFirmwareKind === 'ibridge' || report.architecture === 'ibridge_t2';
    const isIos = report.requiredFirmwareKind === 'ios' || report.architecture === 'ios';

    interface TelemetryRow {
      key: string;
      label: string;
      value: string;
      secondary?: string;
      source: string;
      copyable?: boolean;
      editableSerial?: boolean;
      accent?: 'emerald' | 'blue' | 'amber' | 'default';
    }

    const identityRows: TelemetryRow[] = [
      {
        key: 'serial',
        label: 'Hardware Serial Number',
        value: report.serialNumber || 'Not exposed in DFU — click Edit to cache',
        secondary: `Source: ${snMeta.label}`,
        source: report.serialSource,
        copyable: Boolean(report.serialNumber),
        editableSerial: true,
        accent:
          snMeta.tone === 'emerald'
            ? 'emerald'
            : snMeta.tone === 'blue'
              ? 'blue'
              : snMeta.tone === 'amber'
                ? 'amber'
                : 'default',
      },
      {
        key: 'model',
        label: isIos ? 'iOS Device Model & Identifier' : 'Mac Model & Identifier',
        value: report.modelName || (isIos ? 'Apple iOS Device' : 'Apple MacBook'),
        secondary: `ProductType: ${report.productType || 'Unknown'}${report.modelNumber ? ` · Model #: ${report.modelNumber}${report.regionInfo ? ` (${report.regionInfo})` : ''}` : ''}`,
        source: 'ProductType / Apple Model Map',
        copyable: true,
      },
      {
        key: 'ecid',
        label: 'ECID (Exclusive Chip ID)',
        value: report.ecid,
        secondary: `Decimal: ${report.ecidDecimal}`,
        source: 'SecureROM ECID',
        copyable: true,
        accent: 'amber',
      },
      {
        key: 'udid',
        label: 'Hardware UDID',
        value: report.udid || '—',
        secondary: report.deviceName ? `Device Name: ${report.deviceName}` : undefined,
        source: 'usbmuxd / cfgutil',
        copyable: Boolean(report.udid),
      },
    ];

    const siliconRows: TelemetryRow[] = [
      {
        key: 'chipset',
        label: 'Chipset / Silicon Version',
        value: report.chipFamily || report.chipId || '—',
        secondary: `Chip ID (CPID): ${report.chipId || '—'}${regs.cprv ? ` · Chip Rev (CPRV): ${regs.cprv}` : ''}${report.cpuArchitecture ? ` · CPU: ${report.cpuArchitecture}` : ''}`,
        source: 'SecureROM CPID / CPRV',
        copyable: Boolean(report.chipFamily || report.chipId),
        accent: isT2 ? 'amber' : 'blue',
      },
      {
        key: 'board',
        label: 'Board ID (BDID) & Platform',
        value: report.boardId || '—',
        secondary:
          [
            report.hardwarePlatform ? `Platform: ${report.hardwarePlatform}` : null,
            report.hardwareModel ? `Model: ${report.hardwareModel}` : null,
            report.usbLocation ? `USB Path: ${report.usbLocation}` : null,
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
        source: 'SecureROM BDID / IORegistry',
        copyable: Boolean(report.boardId),
      },
      {
        key: 'mode',
        label: 'Detected Boot Mode & USB PID',
        value: `${report.mode} Mode`,
        secondary: getUsbPidDescriptor(report.mode),
        source: 'USB Bus Enumeration',
        accent:
          report.mode === 'DFU'
            ? 'amber'
            : report.mode === 'Normal'
              ? 'emerald'
              : 'blue',
      },
      {
        key: 'fw_class',
        label: 'Required Firmware Architecture',
        value: isT2
          ? 'iBridgeOS (Intel T2 Security Chip)'
          : isIos
            ? 'iOS / iPadOS IPSW'
            : 'UniversalMac (Apple Silicon)',
        secondary:
          report.rawSources.length > 0 ? `Probes matched: ${report.rawSources.join(', ')}` : undefined,
        source: 'Architecture Classifier',
      },
    ];

    const osRows: TelemetryRow[] = [
      {
        key: 'os_version',
        label: isIos ? 'iOS / iPadOS Version' : 'macOS / Firmware Version',
        value: report.osVersion || '—',
        secondary: report.buildVersion ? `Build ID: ${report.buildVersion}` : 'Available in Normal or Recovery mode',
        source: 'ideviceinfo / cfgutil',
        copyable: Boolean(report.osVersion),
      },
      {
        key: 'bridge_os',
        label: 'BridgeOS Version',
        value: report.bridgeOsVersion || '—',
        secondary: isT2
          ? 'T2 iBridge firmware version (ioreg / UART)'
          : isIos
            ? 'Not applicable on iOS / iPadOS'
            : 'Not applicable on Apple Silicon',
        source: 'ioreg / UART',
        copyable: Boolean(report.bridgeOsVersion),
      },
      {
        key: 'activation',
        label: 'Activation State',
        value: report.activationState || '—',
        secondary: report.activationState ? 'Reported by lockdownd / cfgutil' : 'Only readable when booted into Normal OS',
        source: 'ideviceinfo / cfgutil',
      },
    ];

    const bootromRows: TelemetryRow[] = [
      {
        key: 'srtg',
        label: 'SecureROM Tag (SRTG)',
        value: regs.srtg || '—',
        secondary: regs.ibfl ? `iBoot Flags (IBFL): ${regs.ibfl}` : undefined,
        source: 'irecovery -q / USB Serial',
        copyable: Boolean(regs.srtg),
      },
      {
        key: 'fuses',
        label: 'Silicon Fuses (CPFM / SCEP / SDOM)',
        value: regs.cpfm ? `CPFM ${regs.cpfm}` : regs.prod || '—',
        secondary:
          regs.scep || regs.sdom
            ? `Security Epoch (SCEP): ${regs.scep || '—'} · Security Domain (SDOM): ${regs.sdom || '—'}`
            : undefined,
        source: 'SecureROM Fuse Registers',
      },
      ...(regs.nonc || regs.pwnd
        ? [
            {
              key: 'nonce',
              label: 'APNonce / BootROM Status',
              value: regs.nonc || regs.pwnd || '—',
              secondary: regs.nonc && regs.pwnd ? `PWND: ${regs.pwnd}` : undefined,
              source: 'irecovery -q (NONC)',
              copyable: true,
            },
          ]
        : []),
    ];

    return [
      { id: 'identity', title: 'Device Identity & Serial', rows: identityRows },
      { id: 'silicon', title: 'Silicon, Board & USB Bus', rows: siliconRows },
      { id: 'os', title: 'Operating System & Firmware', rows: osRows },
      { id: 'bootrom', title: 'SecureROM & BootROM Registers', rows: bootromRows },
    ];
  }, [report]);

  const handleCopyFullReport = async () => {
    if (!report || !report.detected) return;
    const lines: string[] = [
      `AppleDFU Workbench — Hardware Info Pull Report`,
      `Pull ID: ${report.pullId}`,
      `Timestamp: ${report.timestamp}`,
      ``,
    ];
    for (const sec of telemetrySections) {
      lines.push(`[${sec.title}]`);
      for (const row of sec.rows) {
        lines.push(`  ${row.label}: ${row.value}${row.secondary ? ` (${row.secondary})` : ''}`);
      }
      lines.push(``);
    }
    await copyValue('full-report', lines.join('\n'));
  };

  const handleCopyIntakeCard = async () => {
    if (!report || !report.detected) return;
    const snMeta = formatSerialSourceLabel(report.serialSource);
    const card = [
      '=== BENCH INTAKE CARD (AppleDFU Workbench) ===',
      `Model        : ${report.modelName} (${report.productType || 'Unknown'})`,
      `Chip / Board : ${report.chipFamily || report.chipId || '—'} (CPID ${report.chipId || '—'} · BDID ${report.boardId || '—'})`,
      `ECID         : ${report.ecid} (Dec: ${report.ecidDecimal})`,
      `Serial       : ${report.serialNumber || 'Not Exposed'} [${snMeta.label}]`,
      `UDID         : ${report.udid || '—'}`,
      `Boot Mode    : ${report.mode}`,
      report.osVersion ? `OS / Build   : ${report.osVersion}${report.buildVersion ? ` (${report.buildVersion})` : ''}` : '',
      report.bridgeOsVersion ? `BridgeOS     : ${report.bridgeOsVersion}` : '',
      `Pulled At    : ${report.timestamp}`,
    ]
      .filter(Boolean)
      .join('\n');
    await copyValue('intake-card', card);
  };

  const handleDownloadJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeEcid = (report.ecid || 'no-device').replace(/[^A-Za-z0-9_-]/g, '');
    a.download = `info-pull_${safeEcid}_${report.pullId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleCopyConsole = async () => {
    if (pullState.logs.length === 0) return;
    await copyValue('console', pullState.logs.join('\n'));
  };

  // Reset stage preview cards whenever user toggles checkboxes before re-running
  const displayStages: InfoPullStageResult[] = useMemo(() => {
    if (pullState.stages.length > 0 && !probesDirtySincePull) {
      return pullState.stages;
    }
    return PROBE_DEFS.map((def) => ({
      id: def.id,
      label: def.label,
      status: probes[def.id] ? 'pending' : 'skipped',
      durationMs: 0,
      toolsChecked: def.tools.split(' · '),
      fieldsFoundCount: 0,
      summary: probes[def.id] ? 'Ready to run' : 'Disabled',
    }));
  }, [pullState.stages, probes, probesDirtySincePull]);

  const snSourceMeta = report ? formatSerialSourceLabel(report.serialSource) : null;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3 max-w-2xl">
          <GlassWorkbenchIcon name="info-puller" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              Hardware Info Puller
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Run a one-click 4-stage diagnostic sequence across DFU/Recovery, Normal mode, USB-C Serial UART, and your local ECID cache to extract serial numbers and SecureROM telemetry.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {devices.length > 1 && (
            <div className="flex items-center gap-1 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1">
              {devices.map((dev) => {
                const badge =
                  dev.requiredFirmwareKind === 'ibridge' || dev.architecture === 'ibridge_t2'
                    ? 'T2'
                    : dev.requiredFirmwareKind === 'ios' || dev.architecture === 'ios'
                      ? 'iOS'
                      : 'M-Series';
                return (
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
                    {badge} · {dev.productType}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            disabled={pullState.running || enabledProbeCount === 0}
            onClick={() => void handleRunPull()}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            {pullState.running ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
            <span>{pullState.running ? 'Running Diagnostic Pull...' : 'Pull Device Info'}</span>
          </button>
        </div>
      </div>

      {/* ECID Mismatch Warning */}
      {reportMismatch && report && activeDevice && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              The report shown below belongs to ECID <code className="font-mono font-semibold">{report.ecid}</code>, but the currently selected USB target is{' '}
              <code className="font-mono font-semibold">{activeDevice.ecid}</code> ({activeDevice.modelName}). Re-run Info Pull to inspect the active target.
            </span>
          </div>
          <button
            type="button"
            disabled={pullState.running || enabledProbeCount === 0}
            onClick={() => void handleRunPull()}
            className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 whitespace-nowrap"
          >
            Pull Active Target
          </button>
        </div>
      )}

      {/* Probe Configuration & Target Bar */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <SearchCheck className="h-4 w-4 text-blue-400 shrink-0" />
            <span className="font-semibold text-[var(--wb-text)]">Diagnostic Probe Sequence</span>
            <span className="text-[var(--wb-border-strong)]">·</span>
            <span className="font-mono tabular-nums text-[var(--wb-text-secondary)]">
              {enabledProbeCount} / 4 stages active
            </span>
            {activeDevice && (
              <>
                <span className="text-white/20">·</span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    workflow.profileId === 'intel_t2'
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                      : workflow.profileId === 'apple_silicon'
                        ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                        : 'border-white/15 bg-white/8 text-slate-200'
                  }`}
                >
                  {workflow.shortBadge}
                </span>
                <span className="font-mono text-[var(--wb-text-secondary)]">
                  Target: {activeDevice.modelName} ({activeDevice.ecid})
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <label className="flex items-center gap-1.5 text-[var(--wb-text-secondary)]">
              <span className="whitespace-nowrap">Serial Port:</span>
              <select
                value={selectedPort}
                onChange={(e) => setSelectedPort(e.target.value)}
                disabled={pullState.running || !probes.serial_uart}
                className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none disabled:opacity-40"
              >
                <option value="">
                  {availablePorts.length > 0 ? `Auto-detect (${availablePorts[0]})` : 'Auto-detect /dev/cu.*'}
                </option>
                {availablePorts.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            {onRefreshSerialPorts && (
              <button
                type="button"
                disabled={refreshingPorts || pullState.running}
                onClick={() => void handleRefreshPorts()}
                title="Refresh serial ports"
                className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-40"
              >
                <RefreshCw className={`h-3 w-3 ${refreshingPorts ? 'animate-spin' : ''}`} />
                <span>Rescan</span>
              </button>
            )}
            <span className="font-mono text-[11px] text-[var(--wb-text-muted)]">
              {previewMode
                ? 'Lab Preview Simulator'
                : health
                  ? `Bridge v${health.version} · ${health.arch}`
                  : 'Local Bridge'}
            </span>
          </div>
        </div>

        {/* 4 Toggleable Probe Stage Controls */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PROBE_DEFS.map((def, idx) => {
            const blocked = isProbeBlocked(def.id);
            const blockedLabel = getProbeBlockedBadge(def.id);
            const checked = blocked ? false : probes[def.id];
            const stage = displayStages.find((s) => s.id === def.id);
            const meta = blocked
              ? {
                  label: 'Blocked',
                  textClass: 'text-amber-300',
                  borderClass: 'border-amber-500/35 bg-amber-500/8 opacity-85',
                }
              : getStageStatusMeta(stage?.status ?? (checked ? 'pending' : 'skipped'));

            return (
              <div
                key={def.id}
                className={`rounded-lg border p-3.5 transition-colors flex flex-col justify-between gap-2.5 ${meta.borderClass}`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      className={`inline-flex items-center gap-2 min-w-0 ${
                        blocked ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={pullState.running || blocked}
                        onChange={() => toggleProbe(def.id)}
                        className="rounded border-white/20 bg-[var(--wb-canvas)] text-cyan-500 focus:ring-cyan-500 disabled:opacity-40"
                      />
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        0{idx + 1}. {def.label}
                      </span>
                    </label>

                    <span className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium whitespace-nowrap shrink-0 ${meta.textClass}`}>
                      {stage?.status === 'running' && <RefreshCw className="h-3 w-3 animate-spin" />}
                      {stage?.status === 'completed' && <CheckCircle2 className="h-3 w-3" />}
                      {stage?.status === 'skipped' && <MinusCircle className="h-3 w-3" />}
                      {stage?.status === 'error' && <XCircle className="h-3 w-3" />}
                      <span>{meta.label}</span>
                    </span>
                  </div>

                  {blockedLabel && (
                    <div className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                      <Lock className="h-2.5 w-2.5 shrink-0" />
                      <span>{blockedLabel}</span>
                    </div>
                  )}
                  <p className="text-[11px] leading-relaxed text-[var(--wb-text-secondary)]">
                    {blocked
                      ? def.id === 'serial_uart'
                        ? workflow.blockedCommandReasons.uart1v2Serial ||
                          'Hardware guard disabled UART probe to avoid sending unsupported VDM serial signals.'
                        : 'Target is in DFU mode — Normal/lockdownd USB probe auto-disabled so only DFU-safe queries execute.'
                      : stage && stage.status !== 'pending' && stage.summary
                        ? stage.summary
                        : def.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--wb-border)] pt-2 font-mono text-[10px] text-[var(--wb-text-muted)] tabular-nums">
                  <span className="truncate">{def.tools}</span>
                  <span className="whitespace-nowrap shrink-0">
                    {stage && stage.durationMs > 0 ? `${stage.durationMs} ms` : '—'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Bench Safety Toggle: Explicit Opt-In for Active UART TX */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3.5 py-2.5 text-xs">
          <label
            className={`inline-flex items-start gap-2.5 ${
              probes.serial_uart && !pullState.running ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              checked={allowActiveSerialTx}
              disabled={!probes.serial_uart || pullState.running}
              onChange={(e) => setAllowActiveSerialTx(e.target.checked)}
              className="mt-0.5 rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-amber-400 focus:ring-amber-400"
            />
            <span className="space-y-0.5">
              <span className="flex items-center gap-1.5 font-medium text-[var(--wb-text)]">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                <span>
                  Active UART TX Probe (<code className="font-mono">printenv</code> /{' '}
                  <code className="font-mono">syscfg</code>)
                </span>
              </span>
              <span className="block text-[11px] text-[var(--wb-text-muted)]">
                OFF by default for bench hardware safety (passive UART read-only). Enable only when the target is safely at an interactive iBoot/serial shell.
              </span>
            </span>
          </label>
          <span
            className={`font-mono text-[10px] font-semibold uppercase whitespace-nowrap ${
              allowActiveSerialTx && probes.serial_uart
                ? 'text-amber-300'
                : 'text-emerald-400'
            }`}
          >
            {allowActiveSerialTx && probes.serial_uart ? 'ACTIVE TX ENABLED' : 'PASSIVE SAFE MODE'}
          </span>
        </div>

        {pullState.error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-md border border-red-500/40 bg-red-500/12 px-3.5 py-2.5 text-xs text-red-200"
          >
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <span>{pullState.error}</span>
          </div>
        )}
      </section>

      {/* Live Probe Execution Console */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Terminal className="h-4 w-4 text-blue-400 shrink-0" />
            <h2 className="font-semibold text-[var(--wb-text)]">Live Probe Execution Console</h2>
            <span className="text-[var(--wb-border-strong)]">·</span>
            <span className="font-mono tabular-nums text-[var(--wb-text-secondary)]">
              {pullState.logs.length} lines
            </span>
            {pullState.pullId && (
              <>
                <span className="text-[var(--wb-border-strong)]">·</span>
                <span className="font-mono text-[var(--wb-text-muted)]">{pullState.pullId}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pullState.logs.length === 0}
              onClick={() => void handleCopyConsole()}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'console' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-400">Copied</span>
                </>
              ) : (
                <>
                  <Clipboard className="h-3 w-3 text-[var(--wb-text-muted)]" />
                  <span>Copy Log</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={pullState.logs.length === 0 || pullState.running}
              onClick={onClearPullConsole}
              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        <div
          ref={consoleScrollRef}
          className="max-h-52 min-h-[120px] overflow-auto bg-[var(--wb-terminal)] p-4 font-mono text-[11px] leading-relaxed space-y-1"
        >
          {pullState.logs.length === 0 ? (
            <div className="text-slate-400">
              Ready. Connect a MacBook or iOS device in DFU, Recovery, Normal, or Serial Debug mode and click{' '}
              <span className="text-slate-100 font-semibold">Pull Device Info</span> to execute the diagnostic probe script.
            </div>
          ) : (
            pullState.logs.map((line, idx) => {
              // Check errors/warnings BEFORE success so messages like "Failed to match" or "Skipped complete" highlight accurately
              const isError = /\b(error|failed|exception|denied)\b/i.test(line);
              const isWarn = /warning|skipped|no dfu|no target|not found|unavailable/i.test(line);
              const isSuccess = /matched|extracted|auto-filled|complete|read serial/i.test(line);
              return (
                <div
                  key={`${pullState.pullId ?? 'log'}-${idx}`}
                  className={
                    isError
                      ? 'text-red-400'
                      : isWarn
                        ? 'text-amber-300'
                        : isSuccess
                          ? 'text-emerald-300'
                          : 'text-slate-200'
                  }
                >
                  {line}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Hardware Identity Summary Strip & Full Telemetry Table */}
      {report && report.detected ? (
        <>
          {/* Compact 5-Column Identity Summary Strip */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-1">
              <div className="text-[11px] font-medium text-[var(--wb-text-muted)]">Serial Number</div>
              <div
                className={`font-mono text-base font-semibold tabular-nums truncate ${
                  report.serialNumber
                    ? 'text-emerald-300'
                    : 'text-amber-300'
                }`}
              >
                {report.serialNumber || 'Not Exposed'}
              </div>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                {snSourceMeta?.label}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-1">
              <div className="text-[11px] font-medium text-[var(--wb-text-muted)]">Target Model</div>
              <div className="text-sm font-semibold text-[var(--wb-text)] truncate">
                {report.modelName}
              </div>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                {report.productType || 'Unknown'}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-1">
              <div className="text-[11px] font-medium text-[var(--wb-text-muted)]">Chipset / Silicon</div>
              <div className="text-sm font-semibold text-blue-300 truncate">
                {report.chipFamily || report.chipId || '—'}
              </div>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums truncate">
                CPID {report.chipId || '—'} · BDID {report.boardId || '—'}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-1">
              <div className="text-[11px] font-medium text-[var(--wb-text-muted)]">ECID (Hex)</div>
              <div className="font-mono text-sm font-semibold text-amber-300 tabular-nums truncate">
                {report.ecid}
              </div>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums truncate">
                Dec {report.ecidDecimal}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-1">
              <div className="text-[11px] font-medium text-[var(--wb-text-muted)]">Boot Mode &amp; Archive</div>
              <div className="text-sm font-semibold text-[var(--wb-text)] truncate">
                {report.mode} Mode
              </div>
              <div className="font-mono text-[11px] text-emerald-400 truncate">
                {report.savedLogFile ? `Saved · ${report.savedLogFile}` : `Synced · ${formatDateShort(report.timestamp)}`}
              </div>
            </div>
          </section>

          {/* Extracted Hardware Telemetry Table */}
          <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <Cpu className="h-4 w-4 text-blue-400 shrink-0" />
                <h2 className="text-sm font-semibold text-[var(--wb-text)]">
                  Extracted Hardware Telemetry Report
                </h2>
                <span className="font-mono text-xs text-[var(--wb-text-muted)] tabular-nums">
                  · {formatDateShort(report.timestamp)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyIntakeCard()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-500/20 whitespace-nowrap shrink-0 transition-colors"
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

                <button
                  type="button"
                  onClick={() => void handleCopyFullReport()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                >
                  {copiedKey === 'full-report' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span className="text-emerald-400">Copied Report</span>
                    </>
                  ) : (
                    <>
                      <Clipboard className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                      <span>Copy Full Report</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <FileJson className="h-3.5 w-3.5 text-blue-400" />
                  <span>Export JSON</span>
                </button>

                <button
                  type="button"
                  onClick={() => onNavigate('dfu-restore')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  <span>DFU Restore</span>
                  <ArrowRight className="h-3 w-3 text-[var(--wb-text-muted)]" />
                </button>

                <button
                  type="button"
                  onClick={() => onNavigate('ecid-sessions')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] whitespace-nowrap shrink-0 transition-colors"
                >
                  <History className="h-3.5 w-3.5 text-emerald-400" />
                  <span>ECID Sessions</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[11px] font-medium text-[var(--wb-text-muted)]">
                  <tr>
                    <th className="px-5 py-2.5 w-[250px]">Hardware Parameter</th>
                    <th className="px-4 py-2.5">Extracted Value</th>
                    <th className="px-4 py-2.5 hidden md:table-cell">Probe Source</th>
                    <th className="px-5 py-2.5 text-right w-[130px]">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--wb-border)]">
                  {telemetrySections.map((section) => (
                    <React.Fragment key={section.id}>
                      <tr className="bg-[var(--wb-surface-alt)]">
                        <td
                          colSpan={4}
                          className="px-5 py-2 text-[11px] font-semibold tracking-wide text-[var(--wb-text-secondary)]"
                        >
                          {section.title}
                        </td>
                      </tr>
                      {section.rows.map((row) => {
                        const valColor =
                          row.accent === 'emerald'
                            ? 'text-emerald-300'
                            : row.accent === 'amber'
                              ? 'text-amber-300'
                              : row.accent === 'blue'
                                ? 'text-blue-300'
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
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void handleSaveSerialInline();
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        setEditingSerial(false);
                                        setSerialDraft(report.serialNumber);
                                      }
                                    }}
                                    placeholder="Enter 10–12 char Apple Serial"
                                    className="flex-1 min-w-[180px] rounded border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--wb-text)] uppercase focus:border-blue-500 focus:outline-none"
                                    autoFocus
                                  />
                                  <button
                                    type="button"
                                    disabled={savingSerial}
                                    onClick={() => void handleSaveSerialInline()}
                                    className="rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
                                  >
                                    {savingSerial ? 'Saving...' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingSerial(false);
                                      setSerialDraft(report.serialNumber);
                                    }}
                                    className="rounded border border-[var(--wb-border-strong)] p-1 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                                    aria-label="Cancel serial edit"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <div className={`font-mono text-xs font-semibold tabular-nums break-all ${valColor}`}>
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
                                    className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap"
                                    title="Edit and cache Serial Number for this ECID"
                                  >
                                    <Pencil className="h-3 w-3 text-blue-400" />
                                    <span>Edit</span>
                                  </button>
                                )}
                                {row.copyable && (
                                  <button
                                    type="button"
                                    onClick={() => void copyValue(row.key, row.value)}
                                    className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
                                    title={`Copy ${row.label}`}
                                  >
                                    {copiedKey === row.key ? (
                                      <Check className="h-3 w-3 text-emerald-400" />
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
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-8 text-center space-y-3">
          <Cpu className="mx-auto h-7 w-7 text-[var(--wb-text-muted)]" />
          <div className="text-sm font-semibold text-[var(--wb-text)]">
            {report && !report.detected
              ? 'No Apple Target Detected During Last Pull'
              : 'No Hardware Info Pull Run Yet'}
          </div>
          <p className="text-xs text-[var(--wb-text-secondary)] max-w-xl mx-auto leading-relaxed">
            {report && !report.detected
              ? 'None of the enabled probes detected a connected MacBook or iOS device on USB-C or Serial UART. Verify the target is plugged into its designated DFU port with a USB-C data cable, then click Pull Device Info again.'
              : 'Click Pull Device Info above to run the 4-stage diagnostic probe sequence. Serial numbers are pulled live in Normal, Recovery, or Serial UART mode—and automatically filled from your local ECID cache when the target is in DFU mode.'}
          </p>
          {!pullState.running && (
            <div className="pt-1 flex items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={enabledProbeCount === 0}
                onClick={() => void handleRunPull()}
                className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Pull Device Info Now</span>
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
