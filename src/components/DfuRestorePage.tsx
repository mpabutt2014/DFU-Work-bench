import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clipboard,
  ClipboardList,
  Cpu,
  Download,
  HardDrive,
  OctagonX,
  Pencil,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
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
  FirmwareKind,
  IpswCacheEntry,
  IpswStatusResponse,
  PreflightReport,
  RestoreJobState,
  SerialLogFrame,
  WorkbenchPage,
} from '../types';
import { formatBytes, formatDateShort, inferFirmwareKind } from '../data/dfuPorts';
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
  onSaveNotes?: (ecid: string, notes: string) => Promise<void>;
  onRefreshDevices: () => Promise<void>;
  onDecodeDfuError: (query: string) => Promise<DfuErrorDiagnosis | null>;
  isAutoResolving: boolean;
  activeJob: RestoreJobState | null;
  serialFrames?: SerialLogFrame[];
  serialActive?: boolean;
  apiBaseUrl: string;
  authToken?: string | null;
  previewMode?: boolean;
  onNavigate: (page: WorkbenchPage) => void;
}

type BootStageId = 'securerom' | 'ibss' | 'ibec' | 'llb' | 'sep' | 'seal';

interface BootStageDef {
  id: BootStageId;
  label: string;
  shortDesc: string;
  detail: string;
  typicalErrors: string;
  startPct: number;
  endPct: number;
  failurePattern: RegExp;
}

const BOOT_CHAIN_STAGES: BootStageDef[] = [
  {
    id: 'securerom',
    label: 'SecureROM',
    shortDesc: 'USB 0x1227',
    detail: 'Immutable silicon BootROM initializes USB-C DFU interface and awaits host-uploaded iBSS.',
    typicalErrors: '4042, 2009, VDM-HPM',
    startPct: 0,
    endPct: 20,
    failurePattern: /\bsecurerom\b|\bbootrom\b|\b0x1227\b|\bvdm\b|\busb\s*enum/i,
  },
  {
    id: 'ibss',
    label: 'iBSS',
    shortDesc: 'Stage 1 DRAM',
    detail: 'Signed iBoot Single Stage initializes SoC LPDDR memory and prepares the secure transfer buffer.',
    typicalErrors: '4014, 21, 14',
    startPct: 20,
    endPct: 40,
    failurePattern: /\bibss\b|\bdram\b|\bstage\s*1\b/i,
  },
  {
    id: 'ibec',
    label: 'iBEC',
    shortDesc: 'Recovery / TSS',
    detail: 'iBoot Environment Controller verifies Apple TSS APTicket personalization and boots RestoreOS.',
    typicalErrors: '3194, 4013, 100',
    startPct: 40,
    endPct: 60,
    failurePattern: /\bibec\b|\btss\b|\bapticket\b|\bgs\.apple\.com\b/i,
  },
  {
    id: 'llb',
    label: 'LLB & NOR',
    shortDesc: 'Low-Level Boot',
    detail: 'Flashes Low-Level Bootloader, DeviceTree, and SPI NOR firmware partitions for the SoC/T2.',
    typicalErrors: '4005, 4013',
    startPct: 60,
    endPct: 78,
    failurePattern: /\bllb\b|\bspi\s*nor\b|\bdevicetree\b|\blow[- ]level\b/i,
  },
  {
    id: 'sep',
    label: 'SEP & RestoreOS',
    shortDesc: 'NAND / BridgeOS',
    detail: 'Updates Secure Enclave Processor (SEPOS), BridgeOS / macOS system image, and ANS2 NVMe controller.',
    typicalErrors: '9, 53, 4013',
    startPct: 78,
    endPct: 95,
    failurePattern: /\bsep\b|\bsepos\b|\bsecure\s*enclave\b|\bnand\b|\bans2\b|\brestoreos\b/i,
  },
  {
    id: 'seal',
    label: 'APFS Seal',
    shortDesc: 'Verified Boot',
    detail: 'Seals APFS Preboot / System Snapshot cryptographic hash and reboots target into Normal Mode.',
    typicalErrors: '75, 78, 4047',
    startPct: 95,
    endPct: 100,
    failurePattern: /\bseal\b|\bapfs\b|\bpreboot\b|\bfilesystem\b|\bsnapshot\b/i,
  },
];

type MetronomeProfileId = 'apple_silicon' | 'intel_t2' | 'mac_desktop';

interface MetronomePhase {
  label: string;
  instruction: string;
  startSec: number;
  endSec: number;
}

const METRONOME_PROFILES: Record<
  MetronomeProfileId,
  { title: string; totalSec: number; phases: MetronomePhase[] }
> = {
  apple_silicon: {
    title: 'Apple Silicon MacBook (M1–M5)',
    totalSec: 18,
    phases: [
      {
        label: '1. Tap Power (1s)',
        instruction: 'Press and release Power once (or hold 1s if fully powered off).',
        startSec: 0,
        endSec: 1,
      },
      {
        label: '2. Hold 4-Key Combo (10s)',
        instruction: 'Hold Power + Left Control + Left Option + Right Shift together.',
        startSec: 1,
        endSec: 11,
      },
      {
        label: '3. Release 3 Keys, Keep Power',
        instruction: 'Release Ctrl + Opt + R-Shift — keep holding Power until DFU appears.',
        startSec: 11,
        endSec: 18,
      },
    ],
  },
  intel_t2: {
    title: 'Intel T2 MacBook (2018–2020)',
    totalSec: 6,
    phases: [
      {
        label: '1. Press Power',
        instruction: 'Press Power button briefly to initiate T2 wake.',
        startSec: 0,
        endSec: 1,
      },
      {
        label: '2. Hold 4-Key Combo (3s)',
        instruction: 'Immediately hold Right Shift + Left Option + Left Control + Power.',
        startSec: 1,
        endSec: 4,
      },
      {
        label: '3. Release All Keys',
        instruction: 'Release all 4 keys simultaneously — screen stays black in DFU (0x1227).',
        startSec: 4,
        endSec: 6,
      },
    ],
  },
  mac_desktop: {
    title: 'Mac mini / Studio / iMac / Mac Pro',
    totalSec: 8,
    phases: [
      {
        label: '1. Hold Power While Unplugged',
        instruction: 'With AC cord unplugged, press and hold the Power button.',
        startSec: 0,
        endSec: 2,
      },
      {
        label: '2. Reconnect AC Power (3s)',
        instruction: 'Keep holding Power while plugging AC cord back in for 3 seconds.',
        startSec: 2,
        endSec: 5,
      },
      {
        label: '3. Release Power Button',
        instruction: 'Release Power — status LED turns amber/orange and DFU (0x1227) enumerates.',
        startSec: 5,
        endSec: 8,
      },
    ],
  },
};

function getIpswKind(entry: IpswCacheEntry): FirmwareKind {
  return entry.firmwareKind ?? inferFirmwareKind(entry.filename, entry.identifier);
}

function getFirmwareDisplayLabel(kind: FirmwareKind): string {
  if (kind === 'ibridge') return 'iBridgeOS (Apple T2)';
  if (kind === 'ios') return 'iOS / iPadOS';
  return 'UniversalMac (Apple Silicon)';
}

function getFirmwareShortLabel(kind: FirmwareKind): string {
  if (kind === 'ibridge') return 'iBridgeOS';
  if (kind === 'ios') return 'iOS';
  return 'UniversalMac';
}

function getDeviceChipPill(dev: ConnectedDevice): string {
  if (dev.requiredFirmwareKind === 'ibridge' || dev.architecture === 'ibridge_t2') return 'T2';
  if (dev.requiredFirmwareKind === 'ios' || dev.architecture === 'ios') return 'iOS';
  return 'M-Series';
}

function getUsbPidLabel(mode: ConnectedDevice['mode'] | undefined): string {
  if (mode === 'DFU') return '05AC:1227 (Apple Mobile Device DFU)';
  if (mode === 'Recovery') return '05AC:1281 (Apple Recovery / iBoot)';
  if (mode === 'RestoreOS') return '05AC:1881 (Apple RestoreOS)';
  if (mode === 'Normal') return '05AC:NORM (Normal Boot / usbmuxd)';
  return '—';
}

function playBeep(frequency: number, durationMs: number, volume = 0.08): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = frequency;
    gain.gain.value = volume;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, durationMs + 80);
  } catch {
    // Web Audio unavailable or blocked
  }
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
  onSaveNotes,
  onRefreshDevices,
  onDecodeDfuError,
  isAutoResolving,
  activeJob,
  serialFrames = [],
  serialActive = false,
  apiBaseUrl,
  authToken,
  previewMode = false,
  onNavigate,
}) => {
  const [focusedStageId, setFocusedStageId] = useState<BootStageId>('securerom');
  const [pendingControl, setPendingControl] = useState<'dfu' | 'recovery' | 'restart' | null>(null);
  const [startingRevive, setStartingRevive] = useState(false);
  const [requestingErase, setRequestingErase] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [refreshingTelemetry, setRefreshingTelemetry] = useState(false);

  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [savingSerial, setSavingSerial] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [savingDiagnosisNote, setSavingDiagnosisNote] = useState(false);
  const [savedDiagnosisNote, setSavedDiagnosisNote] = useState(false);

  // Pre-flight readiness checklist state
  const [preflightOpen, setPreflightOpen] = useState(true);
  const [preflightReport, setPreflightReport] = useState<PreflightReport | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const preflightAbortRef = useRef<AbortController | null>(null);

  // Interactive DFU Key-Combo Metronome
  const [metronomeOpen, setMetronomeOpen] = useState(false);
  const [metronomeProfile, setMetronomeProfile] = useState<MetronomeProfileId>('apple_silicon');
  const [metronomeRunning, setMetronomeRunning] = useState(false);
  const [metronomeElapsed, setMetronomeElapsed] = useState(0);
  const [metronomeMuted, setMetronomeMuted] = useState(false);
  const [metronomeDfuDetected, setMetronomeDfuDetected] = useState(false);
  const lastPhaseIndexRef = useRef<number>(-1);
  const prevDeviceModeRef = useRef<string | undefined>(activeDevice?.mode);

  // Live restore console scroll control
  const consoleRef = useRef<HTMLDivElement | null>(null);
  const [consoleAutoScroll, setConsoleAutoScroll] = useState(true);

  // Collapsible Mini Live UART Drawer
  const [uartDrawerOpen, setUartDrawerOpen] = useState(false);
  const uartDrawerRef = useRef<HTMLDivElement | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const eraseDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      preflightAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (eraseDebounceRef.current !== null) window.clearTimeout(eraseDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    setSerialDraft(activeDevice?.serialNumber ?? '');
    setEditingSerial(false);
  }, [activeDevice?.ecid, activeDevice?.serialNumber]);

  const requiredKind: FirmwareKind = useMemo(() => {
    if (activeDevice?.requiredFirmwareKind) return activeDevice.requiredFirmwareKind;
    if (activeDevice?.architecture === 'ibridge_t2') return 'ibridge';
    if (activeDevice?.architecture === 'ios') return 'ios';
    return 'universal_mac';
  }, [activeDevice?.requiredFirmwareKind, activeDevice?.architecture]);

  const isT2 = requiredKind === 'ibridge';

  // Auto-align metronome profile with connected device architecture
  useEffect(() => {
    if (metronomeRunning) return;
    if (isT2) {
      setMetronomeProfile('intel_t2');
    } else if (activeDevice?.modelName && /mini|studio|imac|mac pro/i.test(activeDevice.modelName)) {
      setMetronomeProfile('mac_desktop');
    } else if (activeDevice) {
      setMetronomeProfile('apple_silicon');
    }
  }, [activeDevice, isT2, metronomeRunning]);

  // Metronome timer loop
  useEffect(() => {
    if (!metronomeRunning) return;
    const prof = METRONOME_PROFILES[metronomeProfile];
    const startTs = performance.now() - metronomeElapsed * 1000;
    const tid = window.setInterval(() => {
      const sec = (performance.now() - startTs) / 1000;
      if (sec >= prof.totalSec) {
        setMetronomeElapsed(prof.totalSec);
        setMetronomeRunning(false);
        if (!metronomeMuted) playBeep(660, 140);
        return;
      }
      setMetronomeElapsed(sec);
      const pIdx = prof.phases.findIndex((p) => sec >= p.startSec && sec < p.endSec);
      if (pIdx !== -1 && pIdx !== lastPhaseIndexRef.current) {
        lastPhaseIndexRef.current = pIdx;
        if (!metronomeMuted) playBeep(520 + pIdx * 110, 90);
      }
    }, 100);
    return () => window.clearInterval(tid);
  }, [metronomeRunning, metronomeProfile, metronomeMuted]);

  // Auto-chime & celebrate when target enters DFU mode while metronome is open/running
  useEffect(() => {
    const prevMode = prevDeviceModeRef.current;
    prevDeviceModeRef.current = activeDevice?.mode;
    if (activeDevice?.mode === 'DFU' && prevMode !== 'DFU') {
      if (metronomeRunning || metronomeOpen) {
        setMetronomeRunning(false);
        setMetronomeDfuDetected(true);
        if (!metronomeMuted) {
          playBeep(880, 110);
          window.setTimeout(() => playBeep(1174, 180), 130);
        }
      }
    } else if (activeDevice?.mode !== 'DFU') {
      setMetronomeDfuDetected(false);
    }
  }, [activeDevice?.mode, metronomeRunning, metronomeOpen, metronomeMuted]);

  const fetchPreflight = useCallback(async () => {
    preflightAbortRef.current?.abort();
    if (previewMode) {
      setPreflightError(null);
      setPreflightReport({
        ready: Boolean(activeDevice),
        ecid: activeDevice?.ecid ?? null,
        usbSpeed: activeDevice ? 'USB 2.0 High-Speed (480 Mbps DFU)' : null,
        hubDetected: false,
        usbPdInfo: 'Direct USB-C Port · 5V / 0.5A DFU',
        freeDiskBytes: 84 * 1024 * 1024 * 1024,
        freeDiskGb: 84.0,
        timestamp: new Date().toISOString(),
        checks: [
          {
            id: 'usb',
            label: 'USB Direct Topology',
            status: activeDevice ? 'pass' : 'warn',
            detail: activeDevice
              ? `Direct connection detected (${activeDevice.mode} Mode)`
              : 'Connect target Mac to verified DFU USB-C port',
          },
          {
            id: 'disk',
            label: 'Host Scratch Space',
            status: 'pass',
            detail: '84.0 GB free on host volume (>= 30 GB recommended)',
          },
          {
            id: 'tools',
            label: 'Flash Engine Ready',
            status: 'pass',
            detail: 'cfgutil & irecovery verified (Lab Preview)',
          },
          {
            id: 'ipsw',
            label: 'IPSW Architecture Match',
            status: 'pass',
            detail: selectedIpsw || 'AUTO latest signed firmware armed',
          },
          {
            id: 'tss',
            label: 'Apple TSS Reachability',
            status: 'pass',
            detail: 'gs.apple.com personalization ready (Lab Preview)',
          },
        ],
      });
      return;
    }

    const controller = new AbortController();
    preflightAbortRef.current = controller;
    setPreflightLoading(true);
    setPreflightError(null);
    try {
      const qs = new URLSearchParams();
      if (activeDevice?.ecid) qs.set('ecid', activeDevice.ecid);
      if (selectedIpsw) qs.set('ipsw', selectedIpsw);
      const headers: Record<string, string> = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(`${apiBaseUrl}/api/device/preflight?${qs.toString()}`, {
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        setPreflightError(`Pre-flight check returned HTTP ${res.status}`);
        return;
      }
      const data = (await res.json()) as PreflightReport;
      setPreflightReport(data);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setPreflightError('Unable to reach local bridge for pre-flight checks.');
    } finally {
      if (preflightAbortRef.current === controller) {
        setPreflightLoading(false);
      }
    }
  }, [activeDevice, apiBaseUrl, authToken, previewMode, selectedIpsw]);

  useEffect(() => {
    void fetchPreflight();
  }, [fetchPreflight]);

  const allFiles = ipswStatus?.files ?? [];
  const autoState = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;

  const compatibleFiles = useMemo(() => {
    if (!activeDevice) return allFiles;
    return allFiles.filter((f) => {
      const k = getIpswKind(f);
      if (requiredKind === 'ibridge') return k === 'ibridge';
      if (requiredKind === 'universal_mac') return k === 'universal_mac';
      if (requiredKind === 'ios') return k === 'ios';
      return true;
    });
  }, [allFiles, activeDevice, requiredKind]);

  const selectedEntry = useMemo(
    () => allFiles.find((f) => f.filename === selectedIpsw) ?? null,
    [allFiles, selectedIpsw]
  );

  const isArchitectureMismatch = useMemo(() => {
    if (!activeDevice || !selectedEntry) return false;
    const selKind = getIpswKind(selectedEntry);
    if (selKind === 'other') return false;
    return selKind !== requiredKind;
  }, [activeDevice, selectedEntry, requiredKind]);

  // Ignore background IPSW download jobs for flash pipeline & live console states
  const restoreJob = useMemo(() => {
    if (!activeJob) return null;
    if (activeJob.mode === 'download') return null;
    return activeJob;
  }, [activeJob]);

  const isJobRunning =
    restoreJob !== null &&
    restoreJob.status === 'running' &&
    (restoreJob.mode === 'dfu' || restoreJob.mode === 'revive' || restoreJob.mode === 'restore');

  // Auto-scroll live restore console (container-local)
  const lastRestoreLogLine =
    restoreJob && Array.isArray(restoreJob.logs) && restoreJob.logs.length > 0
      ? restoreJob.logs[restoreJob.logs.length - 1]
      : '';

  useEffect(() => {
    setSavedDiagnosisNote(false);
  }, [restoreJob?.jobId]);

  useEffect(() => {
    if (!consoleAutoScroll) return;
    const el = consoleRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastRestoreLogLine, restoreJob?.logs?.length, consoleAutoScroll]);

  // Mini live UART drawer latest 40 frames + auto-scroll
  const recentSerialFrames = useMemo(() => serialFrames.slice(-40), [serialFrames]);
  const lastSerialId = recentSerialFrames[recentSerialFrames.length - 1]?.id ?? '';

  useEffect(() => {
    if (!uartDrawerOpen) return;
    const el = uartDrawerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [uartDrawerOpen, lastSerialId]);

  const canFlash = Boolean(activeDevice) && !isJobRunning;

  const focusedStage =
    BOOT_CHAIN_STAGES.find((s) => s.id === focusedStageId) ?? BOOT_CHAIN_STAGES[0];

  const handleControl = async (action: 'dfu' | 'recovery' | 'restart') => {
    if (action !== 'dfu' && !activeDevice) return;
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
    if (startingRevive || !canFlash) return;
    setStartingRevive(true);
    try {
      await onStartRevive();
    } finally {
      setStartingRevive(false);
    }
  };

  const handleEraseClick = () => {
    if (requestingErase || !canFlash || startingRevive) return;
    setRequestingErase(true);
    onRequestEraseRestore();
    if (eraseDebounceRef.current !== null) window.clearTimeout(eraseDebounceRef.current);
    eraseDebounceRef.current = window.setTimeout(() => {
      setRequestingErase(false);
    }, 500);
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
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleCopyTicketSummary = async () => {
    if (!restoreJob) return;
    const diag = restoreJob.diagnosis;
    const tailLogs = (Array.isArray(restoreJob.logs) ? restoreJob.logs : []).slice(-10);
    const lines = [
      '=== AppleDFU Workbench — Failure Ticket Summary ===',
      `Timestamp: ${new Date().toISOString()}`,
      `Device: ${activeDevice?.modelName ?? 'Unknown'} (${activeDevice?.productType ?? 'Unknown'})`,
      `ECID: ${restoreJob.ecid || activeDevice?.ecid || 'Unknown'}`,
      `Serial: ${activeDevice?.serialNumber || 'Unknown'}`,
      `Operation: ${restoreJob.mode.toUpperCase()} (${restoreJob.toolUsed})`,
      `IPSW: ${selectedIpsw || activeDevice?.recommendedIpsw || 'AUTO'}`,
      `Stage: ${restoreJob.stage} (${restoreJob.progressPercent}%)`,
      `Failure Reason: ${restoreJob.failureReason || 'Restore failed'}`,
    ];
    if (diag) {
      lines.push(`Decoded Fault: Error ${diag.code} (${diag.domain}) — ${diag.title}`);
      lines.push(`Fault Stage: ${diag.stage}`);
      lines.push(`Root Cause: ${diag.rootCause}`);
      if (diag.actions.length > 0) {
        lines.push(`Recommended Actions:\n- ${diag.actions.join('\n- ')}`);
      }
    }
    if (tailLogs.length > 0) {
      lines.push('', '--- Last Log Lines ---', ...tailLogs);
    }
    await copyText('ticket-summary', lines.join('\n'));
  };

  const handleSaveDiagnosisToNotes = async () => {
    if (!restoreJob || savingDiagnosisNote) return;
    const targetEcid = restoreJob.ecid || activeDevice?.ecid;
    if (!targetEcid) return;
    setSavingDiagnosisNote(true);
    try {
      const diag = restoreJob.diagnosis;
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const noteEntry = [
        `[${stamp}] ${restoreJob.mode.toUpperCase()} FAILED at ${restoreJob.stage} (${restoreJob.progressPercent}%)`,
        diag
          ? `Fault: Error ${diag.code} — ${diag.title}. ${diag.rootCause}`
          : `Reason: ${restoreJob.failureReason || 'See attempt log.'}`,
      ].join(' | ');
      const existingNotes = activeDevice?.repairNotes?.trim() ?? '';
      const combined = existingNotes ? `${existingNotes}\n${noteEntry}` : noteEntry;

      if (onSaveNotes) {
        await onSaveNotes(targetEcid, combined);
      } else if (!previewMode) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (authToken) headers.Authorization = `Bearer ${authToken}`;
        await fetch(`${apiBaseUrl}/api/devices/${encodeURIComponent(targetEcid)}/notes`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ repairNotes: combined }),
        });
      }
      setSavedDiagnosisNote(true);
    } finally {
      setSavingDiagnosisNote(false);
    }
  };

  const regs = activeDevice?.bootromRegisters;

  const telemetryRows = useMemo(() => {
    if (!activeDevice) return [];
    const fwLabel = getFirmwareDisplayLabel(requiredKind);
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
        label: 'Apple Device Model',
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
  }, [activeDevice, isT2, requiredKind, regs]);

  const handleCopyFullSpec = async () => {
    if (!activeDevice) return;
    const text = telemetryRows
      .map((r) => `${r.label}: ${r.value}${r.secondary ? ` (${r.secondary})` : ''}`)
      .join('\n');
    await copyText('full-spec', text);
  };

  const preflightSummaryStatus = useMemo(() => {
    if (!preflightReport) return 'unknown';
    if (preflightReport.checks.some((c) => c.status === 'fail')) return 'fail';
    if (preflightReport.checks.some((c) => c.status === 'warn') || preflightReport.hubDetected) {
      return 'warn';
    }
    return preflightReport.ready ? 'pass' : 'warn';
  }, [preflightReport]);

  const activeMetronome = METRONOME_PROFILES[metronomeProfile];
  const currentMetronomePhase = useMemo(() => {
    return (
      activeMetronome.phases.find(
        (p) => metronomeElapsed >= p.startSec && metronomeElapsed < p.endSec
      ) ?? activeMetronome.phases[activeMetronome.phases.length - 1]
    );
  }, [activeMetronome, metronomeElapsed]);

  const isStageFailedHere = (st: BootStageDef): boolean => {
    if (!restoreJob || restoreJob.status !== 'failed') return false;
    if (restoreJob.stageKey) {
      if (restoreJob.stageKey === 'ibss' && st.id === 'ibss') return true;
      if (restoreJob.stageKey === 'ibec' && st.id === 'ibec') return true;
      if (restoreJob.stageKey === 'sep' && st.id === 'sep') return true;
      if ((restoreJob.stageKey === 'filesystem' || restoreJob.stageKey === 'seal') && st.id === 'seal') {
        return true;
      }
      return false;
    }
    const diagText = `${restoreJob.diagnosis?.stage ?? ''} ${restoreJob.stage ?? ''} ${restoreJob.failureReason ?? ''}`;
    return st.failurePattern.test(diagText);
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
              Switch target boot states (DFU, Recovery, Restart), inspect live hardware telemetry, and execute Revive or Erase &amp; Restore.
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
                  {getDeviceChipPill(dev)} · {dev.productType}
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

      {/* Pre-Flight Readiness Checklist */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[var(--wb-border)] bg-[var(--wb-surface-alt)]/50">
          <button
            type="button"
            onClick={() => setPreflightOpen((v) => !v)}
            className="inline-flex items-center gap-2 text-left text-xs font-semibold text-[var(--wb-text)]"
          >
            {preflightSummaryStatus === 'pass' ? (
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : preflightSummaryStatus === 'fail' ? (
              <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span>Pre-Flight Bench Readiness</span>
            {preflightReport && (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                  preflightSummaryStatus === 'pass'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : preflightSummaryStatus === 'fail'
                      ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                      : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                }`}
              >
                {preflightSummaryStatus === 'pass'
                  ? 'READY TO FLASH'
                  : preflightSummaryStatus === 'fail'
                    ? 'ACTION NEEDED'
                    : 'WARNINGS'}
              </span>
            )}
            {preflightReport && (
              <span className="hidden sm:inline font-mono text-[11px] font-normal text-[var(--wb-text-muted)]">
                · {preflightReport.freeDiskGb.toFixed(1)} GB free
                {preflightReport.usbSpeed ? ` · ${preflightReport.usbSpeed}` : ''}
                {preflightReport.hubDetected ? ' · USB HUB DETECTED' : ''}
              </span>
            )}
            {preflightOpen ? (
              <ChevronUp className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
            )}
          </button>

          <button
            type="button"
            disabled={preflightLoading}
            onClick={() => void fetchPreflight()}
            className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${preflightLoading ? 'animate-spin' : ''}`} />
            <span>Re-Check</span>
          </button>
        </div>

        {preflightOpen && (
          <div className="p-4 space-y-3">
            {preflightError ? (
              <div className="text-xs text-amber-700 dark:text-amber-300 font-mono">
                {preflightError}
              </div>
            ) : !preflightReport ? (
              <div className="text-xs text-[var(--wb-text-muted)]">
                Running pre-flight checks (USB topology, host disk space, tools, IPSW match)...
              </div>
            ) : (
              <>
                {preflightReport.hubDetected && (
                  <div className="flex items-center gap-2 rounded-md border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      <strong>USB Hub Detected:</strong> Connect host and target Mac directly with a passive USB-C / TB4 cable to avoid Error 2009 / 4013 mid-flash.
                    </span>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {preflightReport.checks.map((item) => (
                    <div
                      key={item.id}
                      className={`rounded-md border px-3 py-2 text-xs ${
                        item.status === 'pass'
                          ? 'border-emerald-500/30 bg-emerald-500/6'
                          : item.status === 'fail'
                            ? 'border-red-500/40 bg-red-500/8'
                            : 'border-amber-500/35 bg-amber-500/8'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="font-semibold text-[var(--wb-text)] truncate">
                          {item.label}
                        </span>
                        {item.status === 'pass' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : item.status === 'fail' ? (
                          <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        )}
                      </div>
                      <p className="mt-1 font-mono text-[10px] leading-snug text-[var(--wb-text-secondary)] break-words">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
                {preflightReport.usbPdInfo && (
                  <div className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                    USB-PD / Port Info:{' '}
                    {typeof preflightReport.usbPdInfo === 'string'
                      ? preflightReport.usbPdInfo
                      : (() => {
                          const raw = preflightReport.usbPdInfo as Record<string, unknown>;
                          const v = typeof raw.voltageMv === 'number' ? `${(raw.voltageMv / 1000).toFixed(1)}V` : '';
                          const c = typeof raw.currentMa === 'number' ? `${(raw.currentMa / 1000).toFixed(2)}A` : '';
                          const role = typeof raw.role === 'string' ? raw.role : '';
                          const power = [v, c].filter(Boolean).join(' / ');
                          if (power && role) return `AppleHPM USB-PD · ${power} (${role})`;
                          if (power) return `AppleHPM USB-PD · ${power}`;
                          return 'AppleHPM USB-PD Controller Active';
                        })()}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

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
              Command the connected Mac into <span className="text-amber-700 dark:text-amber-300 font-medium">DFU (0x1227)</span> via USB-PD VDM, enter{' '}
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
                disabled={!activeDevice || pendingControl !== null || isJobRunning}
                title={!activeDevice ? 'Connect a target device first' : 'Switch connected device into Recovery Mode (0x1281)'}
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
                disabled={!activeDevice || pendingControl !== null || isJobRunning}
                title={!activeDevice ? 'Connect a target device first' : 'Send clean hardware restart to target'}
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

            {/* Interactive DFU Key-Combo Metronome (Collapsible) */}
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] overflow-hidden">
              <button
                type="button"
                onClick={() => setMetronomeOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]/60 transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Timer className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Manual DFU Key-Combo Metronome</span>
                </span>
                {metronomeOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                )}
              </button>

              {metronomeOpen && (
                <div className="border-t border-[var(--wb-border)] p-3 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      {(
                        [
                          { id: 'apple_silicon', label: 'M1–M5 Book' },
                          { id: 'intel_t2', label: 'Intel T2' },
                          { id: 'mac_desktop', label: 'Desktop' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setMetronomeRunning(false);
                            setMetronomeElapsed(0);
                            setMetronomeDfuDetected(false);
                            lastPhaseIndexRef.current = -1;
                            setMetronomeProfile(opt.id);
                          }}
                          className={`rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                            metronomeProfile === opt.id
                              ? 'bg-blue-600 text-white'
                              : 'border border-[var(--wb-border)] bg-[var(--wb-surface)] text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setMetronomeMuted((m) => !m)}
                      title={metronomeMuted ? 'Unmute audio cues' : 'Mute audio cues'}
                      className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] p-1 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                    >
                      {metronomeMuted ? (
                        <VolumeX className="h-3.5 w-3.5" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {metronomeDfuDetected && (
                    <div className="flex items-center gap-2 rounded border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-2 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>DFU MODE DETECTED (0x1227) — Release all keys now!</span>
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="font-semibold text-[var(--wb-text)]">
                        {currentMetronomePhase.label}
                      </span>
                      <span className="tabular-nums text-amber-700 dark:text-amber-400">
                        {metronomeElapsed.toFixed(1)}s / {activeMetronome.totalSec}s
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-[var(--wb-surface)] overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all duration-100"
                        style={{
                          width: `${Math.min(100, (metronomeElapsed / activeMetronome.totalSec) * 100)}%`,
                        }}
                      />
                    </div>
                    <p className="text-[11px] text-[var(--wb-text-secondary)]">
                      {currentMetronomePhase.instruction}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setMetronomeDfuDetected(false);
                        if (!metronomeRunning && metronomeElapsed >= activeMetronome.totalSec) {
                          setMetronomeElapsed(0);
                          lastPhaseIndexRef.current = -1;
                        }
                        setMetronomeRunning((r) => !r);
                      }}
                      className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
                    >
                      <Play className="h-3 w-3" />
                      <span>{metronomeRunning ? 'Pause' : metronomeElapsed > 0 ? 'Resume' : 'Start Timer'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMetronomeRunning(false);
                        setMetronomeElapsed(0);
                        setMetronomeDfuDetected(false);
                        lastPhaseIndexRef.current = -1;
                      }}
                      className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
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
                        <span className="font-mono">
                          {isT2
                            ? 'Intel T2 (0x8012)'
                            : requiredKind === 'ios'
                              ? activeDevice.modelName
                              : activeDevice.chipFamily ?? 'Apple Silicon'}
                        </span>{' '}
                        — Revive/Restore will automatically switch to the latest signed{' '}
                        <span className="font-mono">{getFirmwareShortLabel(requiredKind)}</span> IPSW.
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
                        <span className="font-mono">{getFirmwareShortLabel(requiredKind)}</span> v{selectedEntry.version} ({selectedEntry.buildId}).
                      </span>
                    ) : (
                      <span>
                        <strong>Autonomous Firmware Ready:</strong> Clicking Revive or Restore will automatically pull from Finder/Configurator or download the latest signed{' '}
                        <span className="font-mono">{getFirmwareShortLabel(requiredKind)}</span> build from Apple.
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
                  AUTO — Automatically select &amp; download latest signed {getFirmwareDisplayLabel(requiredKind)} firmware
                </option>
                {allFiles.map((file) => {
                  const kind = getIpswKind(file);
                  const compat = !activeDevice || kind === requiredKind || kind === 'other';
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
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                        {selectedEntry.sha256 ? 'SHA-256 & Manifest Verified' : 'SHA-1 & Manifest Verified'}
                      </span>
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
              disabled={!canFlash || startingRevive || requestingErase}
              onClick={handleEraseClick}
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
        activeJob={restoreJob}
        apiBaseUrl={apiBaseUrl}
        previewMode={previewMode}
      />

      {/* SECTION BELOW CONTROLS: Complete DFU Hardware & SecureROM Telemetry Specification Table */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-[var(--wb-text)]">
              DFU Hardware &amp; SecureROM Telemetry Table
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
              No Apple Device Connected in DFU / Recovery / Normal Mode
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
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleSaveSerialInline();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingSerial(false);
                                  setSerialDraft(activeDevice.serialNumber);
                                }
                              }}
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
      {restoreJob && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {restoreJob.status === 'completed' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : restoreJob.status === 'failed' ? (
                <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
              ) : (
                <RefreshCw className="h-4 w-4 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
              )}
              <span className="font-semibold text-[var(--wb-text)] uppercase">
                {restoreJob.mode} Job · {restoreJob.stage}
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono text-[var(--wb-text-secondary)]">{restoreJob.ecid}</span>
              {restoreJob.verdict && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span
                    className={`font-mono font-semibold uppercase ${
                      restoreJob.verdict === 'passed'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    VERDICT: {restoreJob.verdict}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold tabular-nums text-[var(--wb-text)]">
                {restoreJob.progressPercent}%
              </span>
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    'job-log',
                    (Array.isArray(restoreJob.logs) ? restoreJob.logs : []).join('\n')
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
              >
                {copiedKey === 'job-log' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-emerald-700 dark:text-emerald-400">Copied Log</span>
                  </>
                ) : (
                  <>
                    <Clipboard className="h-3 w-3" />
                    <span>Copy Log</span>
                  </>
                )}
              </button>
              {restoreJob.status === 'failed' && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyTicketSummary()}
                    className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-500/20 dark:text-red-300 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'ticket-summary' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied Ticket</span>
                      </>
                    ) : (
                      <>
                        <ClipboardList className="h-3 w-3" />
                        <span>Copy Ticket Summary</span>
                      </>
                    )}
                  </button>
                  {(restoreJob.ecid || activeDevice?.ecid) && (
                    <button
                      type="button"
                      disabled={savingDiagnosisNote || savedDiagnosisNote}
                      onClick={() => void handleSaveDiagnosisToNotes()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {savedDiagnosisNote ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          <span className="text-emerald-700 dark:text-emerald-400">Saved to Notes</span>
                        </>
                      ) : (
                        <>
                          <BookmarkPlus className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                          <span>{savingDiagnosisNote ? 'Saving...' : 'Save Diagnosis to Notes'}</span>
                        </>
                      )}
                    </button>
                  )}
                </>
              )}
              {restoreJob.attemptLogFile && !previewMode && (
                <a
                  href={`${apiBaseUrl}/api/devices/${encodeURIComponent(restoreJob.ecid)}/logs/${encodeURIComponent(restoreJob.attemptLogFile)}`}
                  download={restoreJob.attemptLogFile}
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
                restoreJob.status === 'failed'
                  ? 'bg-red-600 dark:bg-red-500'
                  : restoreJob.status === 'completed'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-blue-600 dark:bg-blue-500 animate-bar-sheen'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, restoreJob.progressPercent))}%` }}
            />
          </div>

          {restoreJob.failureReason && (
            <div className="border-b border-red-600/30 bg-red-500/10 px-5 py-2.5 font-mono text-xs text-red-900 dark:text-red-300">
              Failure Detected: {restoreJob.failureReason}
            </div>
          )}

          <div className="relative">
            <div
              ref={consoleRef}
              onScroll={() => {
                const el = consoleRef.current;
                if (!el) return;
                const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                setConsoleAutoScroll(distFromBottom <= 36);
              }}
              className="max-h-56 overflow-auto bg-[var(--wb-terminal)] p-4 font-mono text-[11px] leading-relaxed text-slate-200 space-y-1"
            >
              {(Array.isArray(restoreJob.logs) ? restoreJob.logs : []).map((rawLine, i) => {
                const line = String(rawLine ?? '');
                const isErr = /error|fail|panic|amrestore/i.test(line) && !/0 errors|err=0/i.test(line);
                const isPass = /verdict:\s*passed|completed cleanly|restarted cleanly/i.test(line);
                return (
                  <div
                    key={`${restoreJob.jobId}-${i}`}
                    className={isErr ? 'text-red-400' : isPass ? 'text-emerald-400 font-semibold' : 'text-slate-200'}
                  >
                    {line}
                  </div>
                );
              })}
            </div>

            {!consoleAutoScroll && (
              <button
                type="button"
                onClick={() => {
                  setConsoleAutoScroll(true);
                  const el = consoleRef.current;
                  if (el) el.scrollTop = el.scrollHeight;
                }}
                className="absolute bottom-3 right-4 inline-flex items-center gap-1 rounded-full border border-blue-400/50 bg-slate-900/90 px-3 py-1 text-[11px] font-medium text-blue-300 shadow-md hover:bg-slate-800"
              >
                <ArrowDown className="h-3 w-3" />
                <span>Jump to bottom</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Collapsible Mini Live UART Drawer */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[var(--wb-surface-alt)]/50">
          <button
            type="button"
            onClick={() => setUartDrawerOpen((v) => !v)}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]"
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Live 1.2V UART / Serial Drawer</span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                serialActive || recentSerialFrames.length > 0
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-[var(--wb-surface-alt)] text-[var(--wb-text-muted)]'
              }`}
            >
              {serialActive ? 'LIVE' : `${recentSerialFrames.length} FRAMES`}
            </span>
            {uartDrawerOpen ? (
              <ChevronUp className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onNavigate('serial-console')}
            className="text-[11px] font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400 dark:hover:text-blue-300"
          >
            Open Full Serial Console →
          </button>
        </div>

        {uartDrawerOpen && (
          <div
            ref={uartDrawerRef}
            className="max-h-44 overflow-auto border-t border-[var(--wb-border)] bg-[var(--wb-terminal)] p-3 font-mono text-[11px] leading-relaxed text-slate-200 space-y-0.5"
          >
            {recentSerialFrames.length === 0 ? (
              <div className="text-slate-400">
                No UART frames captured yet. Attach a serial stream in USB-C Serial Console to watch live SecureROM / iBoot / panic output alongside your restore.
              </div>
            ) : (
              recentSerialFrames.map((frame) => {
                const sevClass =
                  frame.severity === 'panic' || frame.severity === 'error'
                    ? 'text-red-400'
                    : frame.severity === 'warn'
                      ? 'text-amber-300'
                      : 'text-slate-200';
                return (
                  <div key={frame.id} className={`whitespace-pre-wrap break-all ${sevClass}`}>
                    <span className="text-slate-500 mr-2">
                      {frame.timestamp.slice(11, 19)}
                    </span>
                    {frame.line}
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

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
          {restoreJob && (
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                restoreJob.status === 'completed'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : restoreJob.status === 'failed'
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {restoreJob.stage} · {restoreJob.progressPercent}%
            </span>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            {BOOT_CHAIN_STAGES.map((st, idx) => {
              const pct = restoreJob?.progressPercent ?? 0;
              const isFailedHere = isStageFailedHere(st);
              const isCompleted = Boolean(
                restoreJob &&
                  !isFailedHere &&
                  ((restoreJob.status === 'completed' && pct >= 100) ||
                    (restoreJob.status === 'running' && pct >= st.endPct))
              );
              const isActive = Boolean(
                restoreJob &&
                  restoreJob.status === 'running' &&
                  !isCompleted &&
                  pct >= st.startPct &&
                  pct < st.endPct
              );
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
                  } ${isFocused ? 'ring-2 ring-blue-500/40' : ''}`}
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
        activeDiagnosis={restoreJob?.diagnosis ?? null}
        onDecodeRemote={onDecodeDfuError}
        apiBaseUrl={apiBaseUrl}
        authToken={authToken}
      />
    </div>
  );
};
