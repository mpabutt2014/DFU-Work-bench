import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  BookmarkPlus,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clipboard,
  ClipboardList,
  Cpu,
  Download,
  FileText,
  HardDrive,
  Lock,
  OctagonX,
  Pencil,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  Usb,
  Wrench,
  X,
  XCircle,
  Zap,
} from './Icons';
import { GlassWorkbenchIcon } from './GlassIcons';
import type {
  AiBoardAnalysis,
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
  WorkflowBootStage,
} from '../types';
import {
  buildFallbackWorkflowProfile,
  formatBytes,
  formatDateShort,
  inferFirmwareKind,
} from '../data/dfuPorts';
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
  preflightNonce?: number;
  onOpenServiceReport?: (ecid: string) => void;
  onOpenAiAnalysis?: (analysis: AiBoardAnalysis | null, logText?: string) => void;
}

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
  preflightNonce = 0,
  onOpenServiceReport,
  onOpenAiAnalysis,
}) => {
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

  // Sticky target lock: keep the active restore target pinned across DFU -> Recovery -> RestoreOS re-enumerations
  const stickyTargetRef = useRef<ConnectedDevice | null>(null);
  if (activeDevice) {
    stickyTargetRef.current = activeDevice;
  } else if (!isJobRunning) {
    stickyTargetRef.current = null;
  }
  const displayDevice: ConnectedDevice | null =
    activeDevice ??
    (isJobRunning && stickyTargetRef.current
      ? {
          ...stickyTargetRef.current,
          transitioning: true,
          transitionState:
            restoreJob?.transitionState ?? 'DFU → Recovery → RestoreOS',
        }
      : null);

  const hostIsAppleSilicon = health ? health.arch === 'arm64' : undefined;
  const workflow = useMemo(
    () =>
      displayDevice?.workflowProfile ??
      buildFallbackWorkflowProfile(displayDevice, hostIsAppleSilicon),
    [displayDevice, hostIsAppleSilicon]
  );

  const isT2Profile = workflow.profileId === 'intel_t2';
  const isSiliconProfile = workflow.profileId === 'apple_silicon';
  const isIosProfile = workflow.profileId === 'ios';
  const requiredKind: FirmwareKind = workflow.requiredFirmwareKind;

  const [focusedStageId, setFocusedStageId] = useState<string>(
    () => workflow.stages[0]?.id ?? 'securerom'
  );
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

  // Keep focused pipeline stage valid when architecture switches (5-stage T2 vs 6-stage Silicon)
  useEffect(() => {
    if (!workflow.stages.some((st) => st.id === focusedStageId)) {
      setFocusedStageId(workflow.stages[0]?.id ?? 'securerom');
    }
  }, [workflow.stages, focusedStageId]);

  // Auto-align metronome profile with connected device architecture
  useEffect(() => {
    if (metronomeRunning) return;
    if (workflow.profileId === 'intel_t2') {
      setMetronomeProfile('intel_t2');
    } else if (activeDevice?.modelName && /mini|studio|imac|mac pro/i.test(activeDevice.modelName)) {
      setMetronomeProfile('mac_desktop');
    } else if (workflow.profileId === 'apple_silicon') {
      setMetronomeProfile('apple_silicon');
    }
  }, [activeDevice, workflow.profileId, metronomeRunning]);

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

  const allFiles = ipswStatus?.files ?? [];
  const autoState = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;

  // STRICT FIRMWARE FILE LOCK: ONLY compatible IPSWs are allowed in the selector
  const compatibleFiles = useMemo(() => {
    if (!activeDevice || workflow.profileId === 'unknown') return allFiles;
    return allFiles.filter(
      (f) => inferFirmwareKind(f.filename, f.identifier) === workflow.requiredFirmwareKind
    );
  }, [allFiles, activeDevice, workflow.profileId, workflow.requiredFirmwareKind]);

  const blockedOtherArchFiles = useMemo(() => {
    if (!activeDevice || workflow.profileId === 'unknown') return [];
    return allFiles.filter(
      (f) => inferFirmwareKind(f.filename, f.identifier) !== workflow.requiredFirmwareKind
    );
  }, [allFiles, activeDevice, workflow.profileId, workflow.requiredFirmwareKind]);

  const blockedOtherArchLabel = useMemo(() => {
    const kinds = new Set(
      blockedOtherArchFiles.map((f) => inferFirmwareKind(f.filename, f.identifier))
    );
    const labels: string[] = [];
    if (kinds.has('universal_mac')) labels.push('UniversalMac');
    if (kinds.has('ibridge')) labels.push('iBridgeOS');
    if (kinds.has('ios')) labels.push('iOS');
    if (labels.length === 0) return 'other-architecture';
    return labels.join(' / ');
  }, [blockedOtherArchFiles]);

  const selectedEntry = useMemo(
    () => allFiles.find((f) => f.filename === selectedIpsw) ?? null,
    [allFiles, selectedIpsw]
  );

  const selectedMatchesWorkflow = useMemo(() => {
    if (!selectedIpsw) return false;
    if (!activeDevice || workflow.profileId === 'unknown') return Boolean(selectedEntry);
    const inferred = selectedEntry
      ? inferFirmwareKind(selectedEntry.filename, selectedEntry.identifier)
      : inferFirmwareKind(selectedIpsw);
    return inferred === workflow.requiredFirmwareKind;
  }, [selectedIpsw, selectedEntry, activeDevice, workflow.profileId, workflow.requiredFirmwareKind]);

  const selectedCompatibleEntry = useMemo(() => {
    if (!selectedMatchesWorkflow) return null;
    return compatibleFiles.find((f) => f.filename === selectedIpsw) ?? null;
  }, [compatibleFiles, selectedIpsw, selectedMatchesWorkflow]);

  const isArchitectureMismatch = Boolean(
    activeDevice &&
      workflow.profileId !== 'unknown' &&
      selectedIpsw &&
      !selectedMatchesWorkflow
  );

  // Auto-correct selectedIpsw when switching architectures if a compatible IPSW exists in cache
  useEffect(() => {
    if (!activeDevice || workflow.profileId === 'unknown') return;
    if (selectedIpsw && !selectedMatchesWorkflow) {
      if (compatibleFiles.length > 0) {
        onSelectIpsw(compatibleFiles[0].filename);
      } else {
        onSelectIpsw('');
      }
    }
  }, [
    activeDevice,
    workflow.profileId,
    selectedIpsw,
    selectedMatchesWorkflow,
    compatibleFiles,
    onSelectIpsw,
  ]);

  const safeSelectorValue = selectedCompatibleEntry ? selectedCompatibleEntry.filename : '';

  const isJobRunningRef = useRef(isJobRunning);
  isJobRunningRef.current = isJobRunning;
  const displayDeviceRef = useRef(displayDevice);
  displayDeviceRef.current = displayDevice;

  // Stable primitive identity keys so 1.5s WebSocket telemetry snapshots never re-trigger preflight probes
  const deviceEcidKey = displayDevice?.ecid ?? '';
  const deviceModeKey = displayDevice?.mode ?? '';
  const deviceChipIdKey = displayDevice?.chipId ?? '';
  const deviceBoardIdKey = displayDevice?.boardId ?? '';
  const deviceBoardConfigKey = displayDevice?.boardConfig ?? '';

  const fetchPreflight = useCallback(async (forceRefresh = false) => {
    // Never issue preflight / USB polling requests while a restore/revive job is active
    if (isJobRunningRef.current) return;
    const dev = displayDeviceRef.current;
    preflightAbortRef.current?.abort();
    const requiredGb = workflow.requiredHostDiskGb ?? (isT2Profile ? 4 : 35);
    if (previewMode) {
      setPreflightError(null);
      setPreflightReport({
        ready: Boolean(dev),
        ecid: dev?.ecid ?? null,
        usbSpeed: dev ? 'USB 2.0 High-Speed (480 Mbps DFU)' : null,
        hubDetected: false,
        usbPdInfo: 'Direct Root USB-C Port · 20.0V / 0.15A (3.0W DFU)',
        usbPdVoltage: 20.0,
        usbPdCurrent: 0.15,
        usbPdWatts: 3.0,
        usbLocationId: dev?.usbLocation ?? '0x02100000',
        freeDiskBytes: 84 * 1024 * 1024 * 1024,
        freeDiskGb: 84.0,
        requiredDiskGb: requiredGb,
        sleepAssertionAvailable: true,
        manifestVerification: dev
          ? {
              matched: compatibleFiles.length > 0,
              chipIdMatched: true,
              boardIdMatched: true,
              variantMatched: true,
              matchedVariant: isT2Profile ? 'macOS iBridgeOS Erase/Revive' : 'macOS UniversalMac Restore',
              boardConfig: dev.boardConfig ?? (isT2Profile ? 'j140aap' : 'j616cap'),
              recoveryOsPresent: !isT2Profile,
              detail: isT2Profile
                ? `BuildManifest.plist verified CPID ${dev.chipId} & BDID ${dev.boardId} (${dev.boardConfig ?? 'j140aap'})`
                : `BuildManifest.plist verified CPID ${dev.chipId}, BDID ${dev.boardId} (${dev.boardConfig ?? 'j616cap'}) + Paired RecoveryOS`,
            }
          : null,
        timestamp: new Date().toISOString(),
        checks: [
          {
            id: 'usb',
            label: 'USB Direct Topology',
            status: dev ? 'pass' : 'warn',
            detail: dev
              ? `Direct root port (${dev.mode} Mode · 0 hub hops)`
              : 'Connect target Mac to verified DFU USB-C port',
          },
          {
            id: 'disk',
            label: 'Host Scratch Space',
            status: 'pass',
            detail: `84.0 GB free (>= ${requiredGb} GB required for ${isT2Profile ? 'iBridgeOS' : 'UniversalMac'})`,
          },
          {
            id: 'tools',
            label: 'Flash Engine Ready',
            status: 'pass',
            detail: 'cfgutil & irecovery verified (Lab Preview)',
          },
          {
            id: 'ipsw',
            label: 'BuildManifest Match',
            status: compatibleFiles.length > 0 ? 'pass' : 'warn',
            detail:
              selectedCompatibleEntry?.filename ||
              (compatibleFiles.length > 0
                ? `${compatibleFiles.length} compatible ${getFirmwareShortLabel(requiredKind)} cached`
                : `No compatible ${getFirmwareShortLabel(requiredKind)} IPSW cached yet`),
          },
          {
            id: 'tss',
            label: 'Apple TSS Reachability',
            status: 'pass',
            detail: `gs.apple.com ready (${workflow.tssRequestCount ?? (isT2Profile ? 2 : 6)} TSS calls)`,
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
      if (deviceEcidKey) qs.set('ecid', deviceEcidKey);
      if (safeSelectorValue) qs.set('ipsw', safeSelectorValue);
      if (forceRefresh) qs.set('force', '1');
      const headers: Record<string, string> = {};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
        headers['X-Workbench-Token'] = authToken;
      }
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
  }, [
    deviceEcidKey,
    deviceModeKey,
    deviceChipIdKey,
    deviceBoardIdKey,
    deviceBoardConfigKey,
    apiBaseUrl,
    authToken,
    previewMode,
    safeSelectorValue,
    compatibleFiles.length,
    selectedCompatibleEntry?.filename,
    requiredKind,
    workflow.requiredHostDiskGb,
    workflow.tssRequestCount,
    isT2Profile,
  ]);

  useEffect(() => {
    if (isJobRunning) {
      preflightAbortRef.current?.abort();
      setPreflightLoading(false);
      return;
    }
    void fetchPreflight(preflightNonce > 0);
  }, [fetchPreflight, isJobRunning, preflightNonce]);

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

  // STRICT EXECUTION GUARD:
  // Never allow Revive or Erase & Restore if no compatible IPSW is available or if selectedIpsw mismatches requiredFirmwareKind
  const firmwareLockedReady = useMemo(() => {
    if (!activeDevice) return false;
    if (workflow.profileId === 'unknown') return compatibleFiles.length > 0;
    if (compatibleFiles.length === 0) return false;
    if (selectedIpsw) return selectedMatchesWorkflow;
    return true;
  }, [activeDevice, workflow.profileId, compatibleFiles.length, selectedIpsw, selectedMatchesWorkflow]);

  const canRevive =
    Boolean(activeDevice) &&
    !isJobRunning &&
    workflow.supportedCommands.revive &&
    firmwareLockedReady;

  const canEraseRestore =
    Boolean(activeDevice) &&
    !isJobRunning &&
    workflow.supportedCommands.restore &&
    firmwareLockedReady;

  const enterDfuBlocked = !workflow.supportedCommands.enterDfuVdm;
  const enterRecoveryBlocked = !workflow.supportedCommands.enterRecovery;
  const restartBlocked = !workflow.supportedCommands.restart;

  const enterDfuBlockedReason =
    workflow.blockedCommandReasons.enterDfuVdm ||
    (isT2Profile
      ? 'USB-PD VDM DFU is not supported on Intel T2 targets — use the Interactive Key-Combo Metronome below.'
      : 'macvdmtool requires an Apple Silicon host Mac — use the Interactive Key-Combo Metronome below.');

  const enterRecoveryBlockedReason =
    workflow.blockedCommandReasons.enterRecovery ||
    'Enter Recovery (iOS lockdownd / irecovery) is blocked on Mac DFU workflows to prevent unsupported signals.';

  const focusedStage: WorkflowBootStage | undefined =
    workflow.stages.find((s) => s.id === focusedStageId) ?? workflow.stages[0];

  const handleControl = async (action: 'dfu' | 'recovery' | 'restart') => {
    if (action === 'dfu' && enterDfuBlocked) return;
    if (action === 'recovery' && (!activeDevice || enterRecoveryBlocked)) return;
    if (action === 'restart' && (!activeDevice || restartBlocked)) return;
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
    if (startingRevive || !canRevive) return;
    setStartingRevive(true);
    try {
      await onStartRevive();
    } finally {
      setStartingRevive(false);
    }
  };

  const handleEraseClick = () => {
    if (requestingErase || !canEraseRestore || startingRevive) return;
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
      `Architecture Profile: ${workflow.displayName} (${workflow.shortBadge})`,
      `Device: ${activeDevice?.modelName ?? 'Unknown'} (${activeDevice?.productType ?? 'Unknown'})`,
      `ECID: ${restoreJob.ecid || activeDevice?.ecid || 'Unknown'}`,
      `Serial: ${activeDevice?.serialNumber || 'Unknown'}`,
      `Operation: ${restoreJob.mode.toUpperCase()} (${restoreJob.toolUsed})`,
      `IPSW: ${safeSelectorValue || activeDevice?.recommendedIpsw || 'AUTO'}`,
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
    const fwLabel = workflow.firmwareClassLabel || getFirmwareDisplayLabel(requiredKind);
    const rows: Array<{
      key: string;
      label: string;
      value: string;
      secondary?: string;
      source: string;
      copyable?: boolean;
      editableSerial?: boolean;
      accent?: 'amber' | 'cyan' | 'emerald' | 'default';
    }> = [
      {
        key: 'model',
        label: 'Apple Device Model',
        value: activeDevice.modelName,
        secondary: `Identifier: ${activeDevice.productType} · Workflow: ${workflow.shortBadge}`,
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
        accent: isT2Profile ? 'amber' : 'cyan',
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
              ? 'cyan'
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
  }, [activeDevice, isT2Profile, requiredKind, regs, workflow]);

  const handleCopyFullSpec = async () => {
    if (!displayDevice) return;
    const text = telemetryRows
      .map((r) => `${r.label}: ${r.value}${r.secondary ? ` (${r.secondary})` : ''}`)
      .join('\n');
    await copyText('full-spec', text);
  };

  const [openingReport, setOpeningReport] = useState(false);
  const [quittingConflicts, setQuittingConflicts] = useState(false);

  const handlePrintServiceReport = async () => {
    const dev = displayDevice;
    if (!dev || openingReport) return;
    if (onOpenServiceReport) {
      onOpenServiceReport(dev.ecid);
      return;
    }
    setOpeningReport(true);
    try {
      let htmlContent = '';
      if (!previewMode) {
        const headers: Record<string, string> = {};
        if (authToken) {
          headers.Authorization = `Bearer ${authToken}`;
          headers['X-Workbench-Token'] = authToken;
        }
        const res = await fetch(
          `${apiBaseUrl}/api/devices/${encodeURIComponent(dev.ecid)}/service-report`,
          { headers }
        );
        if (res.ok) {
          htmlContent = await res.text();
        }
      }
      if (!htmlContent) {
        const esc = (s: string) =>
          String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        htmlContent = `<!doctype html><html><head><meta charset="utf-8"/><title>AppleDFU Service Report - ${esc(dev.ecid)}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:32px;color:#0f172a;max-width:860px;margin:0 auto;}h1{font-size:20px;margin:0 0 8px;}.box{background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:14px;font-family:ui-monospace,monospace;font-size:12px;line-height:1.6;}</style></head><body><h1>AppleDFU Workbench — Service Bench Report</h1><div class="box"><div><strong>Model:</strong> ${esc(dev.modelName)} (${esc(dev.productType)})</div><div><strong>Board Config:</strong> ${esc(dev.boardConfig ?? '—')} (${esc(dev.boardModelLabel ?? dev.boardId)})</div><div><strong>ECID:</strong> ${esc(dev.ecid)}</div><div><strong>Serial:</strong> ${esc(dev.serialNumber || 'Uncached')}</div><div><strong>Chipset:</strong> ${esc(dev.chipFamily ?? dev.chipId)} (${esc(dev.chipId)})</div><div><strong>Workflow:</strong> ${esc(workflow.displayName)}</div><div><strong>Generated:</strong> ${esc(new Date().toISOString())}</div></div></body></html>`;
      }
      const win = window.open('', '_blank', 'width=940,height=760');
      if (win) {
        win.document.open();
        win.document.write(htmlContent);
        win.document.close();
        win.focus();
        window.setTimeout(() => {
          try {
            win.print();
          } catch {
            // Print cancelled
          }
        }, 250);
      }
    } finally {
      setOpeningReport(false);
    }
  };

  const handleQuitConflictingApps = async () => {
    if (previewMode || quittingConflicts) return;
    setQuittingConflicts(true);
    try {
      const headers: Record<string, string> = {};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
        headers['X-Workbench-Token'] = authToken;
      }
      await fetch(`${apiBaseUrl}/api/preflight/quit-conflicts`, {
        method: 'POST',
        headers,
      });
      await fetchPreflight(true);
    } finally {
      setQuittingConflicts(false);
    }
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

  const isStageFailedHere = (st: WorkflowBootStage): boolean => {
    if (!restoreJob || restoreJob.status !== 'failed') return false;
    if (restoreJob.stageKey) {
      if (restoreJob.stageKey === st.key) return true;
      if (
        (restoreJob.stageKey === 'filesystem' || restoreJob.stageKey === 'seal') &&
        (st.key === 'seal' || st.key === 'filesystem')
      ) {
        return st.key === restoreJob.stageKey;
      }
      return false;
    }
    const diagText = `${restoreJob.diagnosis?.stage ?? ''} ${restoreJob.stage ?? ''} ${restoreJob.failureReason ?? ''}`.toLowerCase();
    return (
      diagText.includes(st.key.toLowerCase()) ||
      diagText.includes(st.label.toLowerCase()) ||
      st.failureHints.some((hint) => {
        const codeMatch = hint.match(/\b(\d{1,4})\b/);
        return codeMatch ? diagText.includes(codeMatch[1]) : false;
      })
    );
  };

  const heroHeaderLabel = isT2Profile
    ? 'INTEL T2 · bridgeOS WORKFLOW'
    : isSiliconProfile
      ? 'APPLE SILICON · UniversalMac WORKFLOW'
      : isIosProfile
        ? 'APPLE iOS / iPadOS WORKFLOW'
        : 'ADAPTIVE ARCHITECTURE STANDBY';

  const heroContainerClass = isT2Profile
    ? 'border-amber-400/35 bg-gradient-to-br from-amber-500/14 via-[var(--wb-surface)] to-amber-950/20'
    : isSiliconProfile
      ? 'border-cyan-400/35 bg-gradient-to-br from-cyan-500/14 via-[var(--wb-surface)] to-sky-950/25'
      : isIosProfile
        ? 'border-violet-400/35 bg-gradient-to-br from-violet-500/14 via-[var(--wb-surface)] to-indigo-950/20'
        : 'border-white/12 bg-[var(--wb-surface)]';

  const heroSpecularClass = isT2Profile
    ? 'via-amber-300/45'
    : isSiliconProfile
      ? 'via-cyan-300/45'
      : isIosProfile
        ? 'via-violet-300/45'
        : 'via-white/25';

  const heroAccentBadgeClass = isT2Profile
    ? 'border-amber-400/45 bg-amber-500/18 text-amber-200'
    : isSiliconProfile
      ? 'border-cyan-400/45 bg-cyan-500/18 text-cyan-200'
      : isIosProfile
        ? 'border-violet-400/45 bg-violet-500/18 text-violet-200'
        : 'border-white/15 bg-white/8 text-slate-300';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="dfu-restore" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
              DFU, Recovery &amp; Firmware Restore
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Architecture-adaptive Apple technician restore engine with strict IPSW lock, hardware command guards, and live Secure Boot telemetry.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {devices.length > 1 && (
            <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[var(--wb-surface-alt)] p-1">
              {devices.map((dev) => {
                const devIsT2 =
                  dev.requiredFirmwareKind === 'ibridge' || dev.architecture === 'ibridge_t2';
                const isActive = dev.ecid === activeDevice?.ecid;
                return (
                  <button
                    key={dev.ecid}
                    type="button"
                    onClick={() => onSelectDevice(dev.ecid)}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                      isActive
                        ? devIsT2
                          ? 'bg-amber-500/25 border border-amber-400/45 text-amber-200'
                          : 'bg-cyan-500/25 border border-cyan-400/45 text-cyan-200'
                        : 'text-[var(--wb-text-secondary)] hover:bg-white/8 hover:text-slate-100'
                    }`}
                  >
                    {getDeviceChipPill(dev)} · {dev.productType}
                  </button>
                );
              })}
            </div>
          )}

          {displayDevice && (
            <button
              type="button"
              disabled={openingReport}
              onClick={() => void handlePrintServiceReport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
              title="Open printable Apple Service Bench Certificate (Save as PDF)"
            >
              <FileText className="h-3.5 w-3.5 text-emerald-400" />
              <span>{openingReport ? 'Opening...' : 'Print / PDF Service Report'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('ipsw-manager')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-slate-100 hover:bg-white/8 whitespace-nowrap shrink-0 transition-colors"
          >
            <HardDrive className="h-3.5 w-3.5 text-cyan-400" />
            <span>Manage IPSW Cache</span>
          </button>
        </div>
      </div>

      {/* TOP HERO CARD: Adaptive Silicon Engine Mode Workspace Banner */}
      <section
        className={`relative rounded-2xl border p-5 overflow-hidden transition-colors ${heroContainerClass}`}
      >
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent ${heroSpecularClass} to-transparent`}
        />

        <div className="space-y-4">
          {/* Sticky Active-Restore Session Lock Banner (FIX FLAW #2) */}
          {isJobRunning && displayDevice && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/12 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-cyan-200">
                <Lock className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                <span className="font-semibold">
                  USB Bus Locked for Active Restore · Polling Paused
                </span>
                <span className="text-white/25">·</span>
                <span className="font-mono text-[11px] text-slate-200">
                  Target Locked: {displayDevice.modelName} ({displayDevice.ecid})
                </span>
              </div>
              {displayDevice.transitioning && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
                  <Usb className="h-3 w-3 animate-pulse" />
                  <span>{displayDevice.transitionState || 'DFU → Recovery → RestoreOS'}</span>
                </span>
              )}
            </div>
          )}

          {/* Hero Top Row */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold tracking-wider uppercase ${heroAccentBadgeClass}`}
                >
                  <Cpu className="h-3 w-3" />
                  <span>{heroHeaderLabel}</span>
                </span>
                {displayDevice?.boardConfig && (
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      isT2Profile
                        ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                        : 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                    }`}
                  >
                    Board: {displayDevice.boardConfig}
                  </span>
                )}
                <span className="rounded-md border border-white/12 bg-black/25 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-200">
                  {displayDevice?.chipId ? `CPID ${displayDevice.chipId}` : workflow.shortBadge}
                </span>
                {workflow.supportsAttestation && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3" />
                    <span>Level 6 Attestation</span>
                  </span>
                )}
              </div>

              <h2 className="text-base font-semibold text-slate-100">
                {displayDevice
                  ? `${displayDevice.boardModelLabel ?? displayDevice.modelName} (${displayDevice.productType})`
                  : workflow.displayName}
              </h2>

              {/* Silicon Architecture Spec Pills */}
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-slate-200">
                  {workflow.payloadSummary || workflow.firmwareClassLabel}
                </span>
                {workflow.tssRequestCount !== undefined && (
                  <span className="rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-[var(--wb-text-secondary)]">
                    {workflow.tssRequestCount} TSS calls
                  </span>
                )}
                {workflow.requiredHostDiskGb !== undefined && (
                  <span className="rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-[var(--wb-text-secondary)]">
                    ≥{workflow.requiredHostDiskGb} GB scratch
                  </span>
                )}
                <span className="rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-[var(--wb-text-secondary)]">
                  {workflow.stages.length}-Stage Pipeline
                </span>
              </div>

              <p className="text-xs text-[var(--wb-text-secondary)] leading-relaxed">
                {workflow.hostCompatibilityNote}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate('dfu-guide')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/25 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap"
              >
                <Shield className="h-3.5 w-3.5 text-cyan-300" />
                <span>DFU Port Locator</span>
              </button>
              <button
                type="button"
                onClick={() => setMetronomeOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25 whitespace-nowrap"
              >
                <Timer className="h-3.5 w-3.5 text-amber-300" />
                <span>
                  {isT2Profile ? 'T2 Metronome (3s)' : 'M-Series Metronome (10s)'}
                </span>
              </button>
            </div>
          </div>

          {/* Intel T2 Recovery Mode (0x1281) Reassurance & Anti-Error-4010 Bench Checklist */}
          {isT2Profile && displayDevice?.mode === 'Recovery' && !isJobRunning && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-amber-100">
                        Target Intel T2 Mac in Recovery Mode (0x1281) — NOT Bricked
                      </span>
                      <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                        BootROM &amp; iBoot Intact
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-100/85 leading-relaxed">
                      Retrying directly from a post-failure Recovery Mode (0x1281) often triggers{' '}
                      <span className="font-mono font-semibold text-amber-200">Error 4010</span> during
                      Stockholm SE / MacEFI SPI commit. Follow this Apple bench checklist before retrying:
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMetronomeOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 whitespace-nowrap shrink-0"
                >
                  <Timer className="h-3.5 w-3.5" />
                  <span>Re-Enter DFU (3s Guide)</span>
                </button>
              </div>
              <ol className="grid grid-cols-1 gap-1.5 sm:grid-cols-3 text-[11px] text-amber-100/90">
                <li className="rounded-lg border border-amber-400/20 bg-black/25 px-2.5 py-2">
                  <span className="font-mono font-bold text-amber-300">1. Power Rail Lock:</span> Plug a{' '}
                  <strong className="text-white">30W–67W Apple USB-C charger</strong> into the target&apos;s{' '}
                  <strong className="text-white">second USB-C port</strong> to stop PPBUS_G3H brownout during SPI/NAND spikes.
                </li>
                <li className="rounded-lg border border-amber-400/20 bg-black/25 px-2.5 py-2">
                  <span className="font-mono font-bold text-amber-300">2. Clean BootROM DFU:</span> Hold{' '}
                  <strong className="text-white">Power + Right Shift + Left Option + Left Control</strong> for 3s,
                  release the 3 keys, hold Power 8–10s until mode switches to <span className="font-mono text-emerald-300">DFU (0x1227)</span>.
                </li>
                <li className="rounded-lg border border-amber-400/20 bg-black/25 px-2.5 py-2">
                  <span className="font-mono font-bold text-amber-300">3. If 4010 Repeats:</span> Disconnect
                  Trackpad/IPD flex (<span className="font-mono text-amber-200">J6700</span>) to eliminate AHT/IPD
                  checkpoint <span className="font-mono text-amber-200">0x130C</span> rail pull-down, then flash again.
                </li>
              </ol>
            </div>
          )}

          {/* Side-by-Side Architecture-Tailored Action Cards: Revive vs Erase & Restore + DFU Port Hint */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div
              className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
                isT2Profile
                  ? 'border-amber-400/35 bg-amber-500/10'
                  : 'border-cyan-400/35 bg-cyan-500/10'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div
                    className={`flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                      isT2Profile ? 'text-amber-300' : 'text-cyan-300'
                    }`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>
                      {isT2Profile
                        ? 'T2 Revive · Preserves macOS & Data'
                        : 'M-Series Revive · Repairs Firmware'}
                    </span>
                  </div>
                  <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                    {workflow.estimatedReviveLabel ?? (isT2Profile ? '~1 min (61s avg)' : '~3–5 min')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-200">
                  {isT2Profile
                    ? 'Reflashes T2 bridgeOS, SEPOS & MacEFI (~179 MB ASR) while preserving the internal macOS APFS volume and user files.'
                    : 'Repairs iBoot, SEP, TCON, USB-C Retimer & RecoveryOS in place without erasing APFS Data or user files.'}
                </p>
              </div>
              <button
                type="button"
                disabled={!canRevive || startingRevive}
                onClick={() => void handleReviveClick()}
                className={`w-full inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 transition-colors ${
                  isT2Profile
                    ? 'bg-amber-600/90 hover:bg-amber-500 border border-amber-400/35'
                    : 'bg-cyan-600/90 hover:bg-cyan-500 border border-cyan-400/35'
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>
                  {startingRevive
                    ? 'Starting Revive...'
                    : isT2Profile
                      ? 'Run T2 Revive (~60s)'
                      : 'Run M-Series Revive (~3–5m)'}
                </span>
              </button>
            </div>

            <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-3.5 flex flex-col justify-between gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-red-300">
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>
                      {isT2Profile
                        ? 'T2 Erase & Restore · Wipes Keys'
                        : 'M-Series Erase & Restore · Full OS'}
                    </span>
                  </div>
                  <span className="rounded bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                    {workflow.estimatedRestoreLabel ??
                      (isT2Profile ? '~1.5 min (96s avg) + Cmd+R' : '~11–14 min (687s avg)')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-200">
                  {isT2Profile
                    ? 'Wipes T2 Keybag & internal SSD encryption keys — follow immediately with ⌘R / ⌘⌥R Internet Recovery to reinstall macOS.'
                    : 'Full 11.3 GB macOS APFS ASR + Cryptex1 + Paired RecoveryOS + Level 6 Attestation → boots directly to Setup Assistant.'}
                </p>
              </div>
              <button
                type="button"
                disabled={!canEraseRestore || startingRevive || requestingErase}
                onClick={handleEraseClick}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-500/50 bg-red-600/25 px-3 py-1.5 text-xs font-semibold text-red-100 hover:bg-red-600/40 disabled:opacity-40 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {isT2Profile ? 'Erase & Restore T2 (~95s)' : 'Erase & Restore macOS (~12m)'}
                </span>
              </button>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/25 p-3.5 space-y-1.5">
              <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                <Zap className="h-3.5 w-3.5" />
                <span>DFU Port &amp; Key-Combo Hint</span>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-200">
                <strong className="text-slate-100">Port:</strong> {workflow.dfuPortHint}
              </p>
              <p className="text-[11px] leading-relaxed text-[var(--wb-text-secondary)]">
                <strong className="text-slate-100">Combo:</strong> {workflow.keyComboHint}
              </p>
            </div>
          </div>

          {/* Technician Pre-Flash Checklist */}
          {workflow.technicianChecklist.length > 0 && (
            <div className="rounded-xl border border-white/10 bg-black/20 px-4 py-3 space-y-2">
              <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                <CheckSquare className={`h-3.5 w-3.5 ${isT2Profile ? 'text-amber-400' : 'text-cyan-400'}`} />
                <span>
                  {isT2Profile
                    ? 'Apple T2 Technician Pre-Flash Checklist'
                    : isSiliconProfile
                      ? 'Apple Silicon Technician Pre-Flash Checklist'
                      : 'Technician Readiness Checklist'}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {workflow.technicianChecklist.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 text-xs text-[var(--wb-text-secondary)] leading-snug"
                  >
                    <CheckCircle2
                      className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                        isT2Profile ? 'text-amber-400' : 'text-cyan-400'
                      }`}
                    />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Pre-Flight Readiness Checklist */}
      <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-white/10 bg-[var(--wb-surface-alt)]/60">
          <button
            type="button"
            onClick={() => setPreflightOpen((v) => !v)}
            className="inline-flex items-center gap-2 text-left text-xs font-semibold text-slate-100"
          >
            {preflightSummaryStatus === 'pass' ? (
              <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : preflightSummaryStatus === 'fail' ? (
              <XCircle className="h-4 w-4 text-red-400 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
            )}
            <span>Pre-Flight Bench Readiness</span>
            {preflightReport && (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                  preflightSummaryStatus === 'pass'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : preflightSummaryStatus === 'fail'
                      ? 'bg-red-500/15 text-red-300'
                      : 'bg-amber-500/15 text-amber-300'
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

          <div className="flex items-center gap-2">
            {(health?.sleepAssertionActive ||
              restoreJob?.sleepAssertionActive ||
              preflightReport?.sleepAssertionAvailable) && (
              <span
                className={`hidden sm:inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  health?.sleepAssertionActive || restoreJob?.sleepAssertionActive
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/12 bg-white/6 text-slate-300'
                }`}
              >
                <Lock className="h-2.5 w-2.5" />
                <span>
                  {health?.sleepAssertionActive || restoreJob?.sleepAssertionActive
                    ? 'Sleep Lock Active (caffeinate)'
                    : 'Sleep Lock Ready (caffeinate)'}
                </span>
              </span>
            )}
            {isJobRunning && (
              <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/35 bg-cyan-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                <Lock className="h-2.5 w-2.5" />
                <span>Polling Paused</span>
              </span>
            )}
            <button
              type="button"
              disabled={preflightLoading || isJobRunning}
              onClick={() => void fetchPreflight(true)}
              className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:bg-white/8 hover:text-slate-100 disabled:opacity-45"
            >
              <RefreshCw className={`h-3 w-3 ${preflightLoading ? 'animate-spin' : ''}`} />
              <span>{isJobRunning ? 'Locked' : 'Re-Check'}</span>
            </button>
          </div>
        </div>

        {preflightOpen && (
          <div className="p-4 space-y-3">
            {preflightError ? (
              <div className="text-xs text-amber-300 font-mono">{preflightError}</div>
            ) : !preflightReport ? (
              <div className="text-xs text-[var(--wb-text-muted)]">
                Running pre-flight checks (USB topology, host disk space, tools, IPSW match)...
              </div>
            ) : (
              <>
                {preflightReport.conflictingApps && preflightReport.conflictingApps.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/45 bg-rose-500/12 px-3 py-2 text-xs text-rose-100">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                      <span>
                        Conflicting Apple USB client detected:{' '}
                        <strong className="font-mono text-white">
                          {preflightReport.conflictingApps.join(', ')}
                        </strong>{' '}
                        — quit before flashing so only one restore engine owns the DFU device.
                      </span>
                    </div>
                    {!previewMode && (
                      <button
                        type="button"
                        disabled={quittingConflicts}
                        onClick={() => void handleQuitConflictingApps()}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-400/50 bg-rose-500/25 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500/40 disabled:opacity-50 shrink-0"
                      >
                        {quittingConflicts ? 'Closing...' : 'Quit Conflicting App'}
                      </button>
                    )}
                  </div>
                )}
                {preflightReport.hubDetected && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-500/12 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      <strong>USB Hub Detected:</strong> Connect host and target Mac directly with a passive USB-C / TB4 cable to avoid Error 2009 / 4013 mid-flash.
                    </span>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {preflightReport.checks.map((item) => (
                    <div
                      key={item.id}
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        item.status === 'pass'
                          ? 'border-emerald-500/30 bg-emerald-500/8'
                          : item.status === 'fail'
                            ? 'border-red-500/40 bg-red-500/10'
                            : 'border-amber-500/35 bg-amber-500/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="font-semibold text-slate-100 truncate">
                          {item.label}
                        </span>
                        {item.status === 'pass' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        ) : item.status === 'fail' ? (
                          <XCircle className="h-3.5 w-3.5 text-red-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        )}
                      </div>
                      <p className="mt-1 font-mono text-[10px] leading-snug text-[var(--wb-text-secondary)] break-words">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
                {/* BuildManifest.plist Silicon Match Badge & Live USB-PD Power / Hub-Hop Telemetry */}
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {/* BuildManifest.plist Verification Card */}
                  {preflightReport.manifestVerification && (
                    <div
                      className={`rounded-lg border px-3 py-2.5 text-xs space-y-1.5 ${
                        preflightReport.manifestVerification.matched
                          ? 'border-emerald-500/35 bg-emerald-500/10'
                          : 'border-amber-500/40 bg-amber-500/10'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-100">
                          {preflightReport.manifestVerification.matched ? (
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                          ) : (
                            <ShieldAlert className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          )}
                          <span>BuildManifest.plist Silicon Match</span>
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            preflightReport.manifestVerification.matched
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {preflightReport.manifestVerification.matched ? 'VERIFIED' : 'CHECK'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span
                          className={
                            preflightReport.manifestVerification.chipIdMatched
                              ? 'text-emerald-300'
                              : 'text-amber-300'
                          }
                        >
                          ChipID {preflightReport.manifestVerification.chipIdMatched ? '✓' : '✕'}
                        </span>
                        <span className="text-white/25">·</span>
                        <span
                          className={
                            preflightReport.manifestVerification.boardIdMatched
                              ? 'text-emerald-300'
                              : 'text-amber-300'
                          }
                        >
                          BoardID {preflightReport.manifestVerification.boardIdMatched ? '✓' : '✕'}
                        </span>
                        <span className="text-white/25">·</span>
                        <span
                          className={
                            preflightReport.manifestVerification.variantMatched
                              ? 'text-emerald-300'
                              : 'text-amber-300'
                          }
                        >
                          Variant {preflightReport.manifestVerification.variantMatched ? '✓' : '✕'}
                        </span>
                        {preflightReport.manifestVerification.boardConfig && (
                          <>
                            <span className="text-white/25">·</span>
                            <span className="text-cyan-300">
                              {preflightReport.manifestVerification.boardConfig}
                            </span>
                          </>
                        )}
                        {preflightReport.manifestVerification.recoveryOsPresent && (
                          <>
                            <span className="text-white/25">·</span>
                            <span className="text-emerald-300">RecoveryOS ✓</span>
                          </>
                        )}
                      </div>
                      <p className="font-mono text-[10px] text-[var(--wb-text-secondary)] leading-snug">
                        {preflightReport.manifestVerification.detail}
                      </p>
                    </div>
                  )}

                  {/* Live USB-PD Voltage / Wattage / Hub-Hop Card */}
                  <div className="rounded-lg border border-white/10 bg-[var(--wb-surface-alt)] px-3 py-2.5 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-100">
                        <Zap className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                        <span>Live USB-PD &amp; Bus Topology</span>
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          preflightReport.hubDetected
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/18 text-emerald-300'
                        }`}
                      >
                        {preflightReport.hubDetected ? 'HUB HOP DETECTED' : 'DIRECT ROOT PORT'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-200 tabular-nums">
                      {typeof preflightReport.usbPdVoltage === 'number' && (
                        <span>{preflightReport.usbPdVoltage.toFixed(1)}V</span>
                      )}
                      {typeof preflightReport.usbPdCurrent === 'number' && (
                        <span>{preflightReport.usbPdCurrent.toFixed(2)}A</span>
                      )}
                      {typeof preflightReport.usbPdWatts === 'number' && (
                        <span className="text-cyan-300 font-semibold">
                          {preflightReport.usbPdWatts.toFixed(1)}W
                        </span>
                      )}
                      {preflightReport.usbLocationId && (
                        <span className="text-[var(--wb-text-muted)]">
                          Loc: {preflightReport.usbLocationId}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--wb-text-muted)] truncate">
                      {typeof preflightReport.usbPdInfo === 'string'
                        ? preflightReport.usbPdInfo
                        : preflightReport.usbSpeed || 'AppleHPM USB-C Port Ready'}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* Top Split: 1. Target Boot-State Controls (Guarded) & 2. Firmware Lock & Flash Engine */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Step 1: Boot-State Controls with Strict Architecture Command Blocking */}
        <section className="lg:col-span-5 rounded-xl border border-white/10 bg-[var(--wb-surface)] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Power className="h-4 w-4 text-amber-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  1. Target Boot-State Control
                </h2>
              </div>
              <span
                className={`font-mono text-xs font-semibold ${
                  activeDevice?.mode === 'DFU'
                    ? 'text-amber-400'
                    : activeDevice?.mode === 'Recovery' || activeDevice?.mode === 'RestoreOS'
                      ? 'text-cyan-400'
                      : activeDevice
                        ? 'text-emerald-400'
                        : 'text-[var(--wb-text-muted)]'
                }`}
              >
                {activeDevice ? `${String(activeDevice.mode || 'DFU').toUpperCase()} MODE` : 'NO TARGET'}
              </span>
            </div>

            <p className="text-xs leading-relaxed text-[var(--wb-text-secondary)]">
              Hardware signals are filtered by <span className="font-mono text-slate-100">{workflow.shortBadge}</span>. Unsupported VDM or iOS Recovery commands are automatically locked out.
            </p>

            {/* Architecture-Adaptive Boot-State Controls */}
            {isT2Profile ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-3 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                    <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>Intel T2 Hardware Key-Combo Mode</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-amber-100/85">
                    Intel T2 uses 3-second hardware key combo — unsupported VDM/UART signals disabled.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setMetronomeOpen(true)}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3 py-3 text-center transition-colors hover:bg-amber-500/25"
                  >
                    <Timer className="h-4 w-4 text-amber-400" />
                    <span className="text-xs font-semibold text-amber-200 whitespace-nowrap">
                      T2 3-Sec DFU Metronome
                    </span>
                    <span className="font-mono text-[10px] text-amber-300/80">
                      Hold 4 Keys · 3s
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleControl('restart')}
                    disabled={!displayDevice || restartBlocked || pendingControl !== null || isJobRunning}
                    title={
                      !displayDevice
                        ? 'Connect a target device first'
                        : 'Send clean hardware restart via cfgutil / irecovery'
                    }
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[var(--wb-surface-alt)] px-3 py-3 text-center transition-colors hover:bg-white/10 disabled:opacity-40"
                  >
                    <RotateCcw className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-slate-100 whitespace-nowrap">
                      {pendingControl === 'restart' ? 'Restarting...' : 'Restart via cfgutil'}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                      T2 Reset · Reboot
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {/* Enter DFU (VDM) */}
                  <button
                    type="button"
                    onClick={() => void handleControl('dfu')}
                    disabled={enterDfuBlocked || pendingControl !== null || isJobRunning}
                    title={
                      enterDfuBlocked
                        ? enterDfuBlockedReason
                        : 'Send AppleHPM USB-PD VDM packet to enter SecureROM DFU (0x1227)'
                    }
                    className={`relative flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-center transition-colors ${
                      enterDfuBlocked
                        ? 'border-amber-500/30 bg-amber-500/6 text-amber-300/70 cursor-not-allowed opacity-75'
                        : 'border-cyan-500/55 bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-40'
                    }`}
                  >
                    {enterDfuBlocked ? (
                      <Lock className="h-4 w-4 text-amber-400/80" />
                    ) : (
                      <Zap className="h-4 w-4 text-cyan-400" />
                    )}
                    <span
                      className={`text-xs font-semibold whitespace-nowrap ${
                        enterDfuBlocked ? 'text-amber-200' : 'text-cyan-200'
                      }`}
                    >
                      {pendingControl === 'dfu'
                        ? 'Triggering...'
                        : enterDfuBlocked
                          ? 'VDM DFU Locked'
                          : '1-Click VDM DFU'}
                    </span>
                    <span className="font-mono text-[10px] text-cyan-300/80">
                      {enterDfuBlocked ? 'Apple Silicon Host' : 'AppleHPM · 0x1227'}
                    </span>
                  </button>

                  {/* Enter Recovery (iOS only, cleanly locked on Macs) */}
                  <button
                    type="button"
                    onClick={() => void handleControl('recovery')}
                    disabled={
                      !displayDevice || enterRecoveryBlocked || pendingControl !== null || isJobRunning
                    }
                    title={
                      enterRecoveryBlocked
                        ? enterRecoveryBlockedReason
                        : !displayDevice
                          ? 'Connect a target device first'
                          : 'Switch connected device into Recovery Mode (0x1281)'
                    }
                    className={`relative flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-center transition-colors ${
                      enterRecoveryBlocked
                        ? 'border-white/10 bg-white/5 text-slate-400 cursor-not-allowed opacity-65'
                        : 'border-cyan-500/50 bg-cyan-500/12 hover:bg-cyan-500/22 disabled:opacity-40'
                    }`}
                  >
                    {enterRecoveryBlocked ? (
                      <Lock className="h-4 w-4 text-slate-400" />
                    ) : (
                      <Wrench className="h-4 w-4 text-cyan-400" />
                    )}
                    <span
                      className={`text-xs font-semibold whitespace-nowrap ${
                        enterRecoveryBlocked ? 'text-slate-300' : 'text-cyan-200'
                      }`}
                    >
                      {pendingControl === 'recovery'
                        ? 'Switching...'
                        : enterRecoveryBlocked
                          ? 'Recovery Locked'
                          : 'Enter Recovery'}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                      {enterRecoveryBlocked ? 'iOS Only' : 'iBoot · 0x1281'}
                    </span>
                  </button>

                  {/* Restart */}
                  <button
                    type="button"
                    onClick={() => void handleControl('restart')}
                    disabled={
                      !displayDevice || restartBlocked || pendingControl !== null || isJobRunning
                    }
                    title={
                      !displayDevice
                        ? 'Connect a target device first'
                        : 'Send clean hardware restart to target'
                    }
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[var(--wb-surface-alt)] px-3 py-3 text-center transition-colors hover:bg-white/10 disabled:opacity-40"
                  >
                    <RotateCcw className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-slate-100 whitespace-nowrap">
                      {pendingControl === 'restart' ? 'Restarting...' : 'Restart Target'}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                      Reset · Reboot
                    </span>
                  </button>
                </div>

                {(enterDfuBlocked || enterRecoveryBlocked) && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 space-y-1.5 text-[11px] text-amber-200">
                    {enterDfuBlocked && (
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5 min-w-0">
                          <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            <strong className="text-amber-300">VDM DFU Blocked:</strong>{' '}
                            {enterDfuBlockedReason}
                          </span>
                        </div>
                        {!metronomeOpen && (
                          <button
                            type="button"
                            onClick={() => setMetronomeOpen(true)}
                            className="rounded border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200 hover:bg-amber-500/30 whitespace-nowrap shrink-0"
                          >
                            Open Metronome
                          </button>
                        )}
                      </div>
                    )}
                    {enterRecoveryBlocked && (
                      <div className="flex items-start gap-1.5 text-slate-300">
                        <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-slate-200">Enter Recovery Blocked:</strong>{' '}
                          {enterRecoveryBlockedReason}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <label className="flex items-start gap-2.5 rounded-lg border border-white/10 bg-[var(--wb-surface-alt)] p-3 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useElevation}
                    onChange={(e) => onToggleElevation(e.target.checked)}
                    className="mt-0.5 rounded border-white/20 bg-[var(--wb-canvas)] text-cyan-500"
                  />
                  <div>
                    <div className="font-medium text-slate-100">
                      macOS Admin Elevation (AppleHPM VDM)
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--wb-text-muted)]">
                      Authorizes <span className="font-mono">macvdmtool</span> USB-PD controller writes on Apple Silicon hosts.
                    </div>
                  </div>
                </label>
              </>
            )}

            {/* Interactive DFU Key-Combo Metronome (Collapsible) */}
            <div className="rounded-xl border border-white/10 bg-[var(--wb-surface-alt)] overflow-hidden">
              <button
                type="button"
                onClick={() => setMetronomeOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-xs font-medium text-slate-100 hover:bg-white/6 transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Timer className="h-3.5 w-3.5 text-amber-400" />
                  <span>Manual DFU Key-Combo Metronome</span>
                  <span className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    {metronomeProfile === 'intel_t2'
                      ? 'Intel T2 · 3s'
                      : metronomeProfile === 'mac_desktop'
                        ? 'Desktop'
                        : 'M1–M5 · 10s'}
                  </span>
                </span>
                {metronomeOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--wb-text-muted)]" />
                )}
              </button>

              {metronomeOpen && (
                <div className="border-t border-white/10 p-3 space-y-2.5 text-xs">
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
                          className={`rounded-md px-2 py-1 text-[10px] font-medium transition-colors ${
                            metronomeProfile === opt.id
                              ? opt.id === 'intel_t2'
                                ? 'bg-amber-500/25 border border-amber-400/45 text-amber-200'
                                : 'bg-cyan-500/25 border border-cyan-400/45 text-cyan-200'
                              : 'border border-white/10 bg-[var(--wb-surface)] text-[var(--wb-text-secondary)] hover:text-slate-100'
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
                      className="rounded-md border border-white/10 bg-[var(--wb-surface)] p-1 text-[var(--wb-text-muted)] hover:text-slate-100"
                    >
                      {metronomeMuted ? (
                        <VolumeX className="h-3.5 w-3.5" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>

                  {metronomeDfuDetected && (
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-2 text-[11px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>DFU MODE DETECTED (0x1227) — Release all keys now!</span>
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="font-semibold text-slate-100">
                        {currentMetronomePhase.label}
                      </span>
                      <span className="tabular-nums text-amber-400">
                        {metronomeElapsed.toFixed(1)}s / {activeMetronome.totalSec}s
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-[var(--wb-surface)] overflow-hidden">
                      <div
                        className="h-full bg-amber-400 transition-all duration-100"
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
                      className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
                    >
                      <Play className="h-3 w-3" />
                      <span>
                        {metronomeRunning
                          ? 'Pause'
                          : metronomeElapsed > 0
                            ? 'Resume'
                            : 'Start Timer'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMetronomeRunning(false);
                        setMetronomeElapsed(0);
                        setMetronomeDfuDetected(false);
                        lastPhaseIndexRef.current = -1;
                      }}
                      className="rounded-md border border-white/12 bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:text-slate-100"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-white/10 pt-3 font-mono text-[11px] text-[var(--wb-text-muted)]">
            <span>Host: {health ? `${health.arch}` : 'arm64 (Preview)'}</span>
            <span>
              {health?.tools.macvdmtool || previewMode ? 'macvdmtool ready' : 'Manual key fallback'}
            </span>
          </div>
        </section>

        {/* Step 2: Architecture-Locked Firmware Selection & Flash Execution */}
        <section className="lg:col-span-7 rounded-xl border border-white/10 bg-[var(--wb-surface)] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className={`h-4 w-4 ${isT2Profile ? 'text-amber-400' : 'text-cyan-400'}`} />
                <h2 className="text-sm font-semibold text-slate-100">
                  2. Architecture-Locked Firmware &amp; Flash Execution
                </h2>
              </div>
              <span className="font-mono text-xs text-[var(--wb-text-muted)]">
                Engine:{' '}
                {health?.tools.cfgutil
                  ? 'cfgutil -v'
                  : health?.tools.idevicerestore
                    ? 'idevicerestore'
                    : 'cfgutil -v'}
              </span>
            </div>

            {/* Architecture Compatibility Shield & Autonomous Firmware Status */}
            {activeDevice && (
              <div
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
                  isArchitectureMismatch
                    ? 'border-red-500/50 bg-red-500/12 text-red-200'
                    : autoState?.phase === 'downloading'
                      ? 'border-cyan-500/45 bg-cyan-500/12 text-cyan-200'
                      : selectedCompatibleEntry
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                        : compatibleFiles.length === 0
                          ? 'border-amber-500/45 bg-amber-500/12 text-amber-200'
                          : 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isArchitectureMismatch ? (
                    <Lock className="h-4 w-4 text-red-400 shrink-0" />
                  ) : autoState?.phase === 'downloading' ? (
                    <RefreshCw className="h-4 w-4 text-cyan-400 animate-spin shrink-0" />
                  ) : selectedCompatibleEntry ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
                  ) : compatibleFiles.length === 0 ? (
                    <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
                  ) : (
                    <Sparkles className="h-4 w-4 text-cyan-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    {isArchitectureMismatch ? (
                      <span>
                        <strong>Firmware Architecture Lock Triggered:</strong> Selected file does not match{' '}
                        <span className="font-mono font-semibold">{workflow.firmwareClassLabel}</span>. Execution is blocked until a compatible IPSW is selected.
                      </span>
                    ) : autoState?.phase === 'downloading' ? (
                      <span>
                        <strong>Background Download Active ({autoState.downloadProgress}%):</strong>{' '}
                        {autoState.message}
                      </span>
                    ) : selectedCompatibleEntry ? (
                      <span>
                        <strong>Architecture Verified:</strong>{' '}
                        <span className="font-mono">{activeDevice.chipFamily ?? activeDevice.chipId}</span> locked to{' '}
                        <span className="font-mono">{getFirmwareShortLabel(requiredKind)}</span> v
                        {selectedCompatibleEntry.version} ({selectedCompatibleEntry.buildId}).
                      </span>
                    ) : compatibleFiles.length === 0 ? (
                      <span>
                        <strong>No Compatible {getFirmwareShortLabel(requiredKind)} IPSW Cached:</strong>{' '}
                        Revive and Erase &amp; Restore are locked until a verified{' '}
                        <span className="font-mono">{workflow.firmwareClassLabel}</span> archive is resolved.
                      </span>
                    ) : (
                      <span>
                        <strong>{compatibleFiles.length} Compatible {getFirmwareShortLabel(requiredKind)} Archive(s) Ready:</strong>{' '}
                        Select a build below or use AUTO to arm the latest signed firmware.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Strict Firmware File Lock IPSW Selector (ONLY renders compatible IPSWs!) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="ipsw-selector"
                  className="font-medium text-[var(--wb-text-secondary)]"
                >
                  Compatible Firmware Archive ({compatibleFiles.length} compatible / {allFiles.length} cached)
                </label>
                <button
                  type="button"
                  disabled={isAutoResolving}
                  onClick={() => void onAutoResolveIpsw()}
                  className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${isAutoResolving ? 'animate-spin' : ''}`} />
                  <span>Auto-Select Latest</span>
                </button>
              </div>

              {activeDevice && compatibleFiles.length === 0 ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
                  <div className="flex items-start gap-2.5 text-xs text-amber-200">
                    <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-semibold text-amber-100">
                        No Compatible {getFirmwareShortLabel(requiredKind)} IPSW Cached Locally
                      </div>
                      <p className="text-[11px] text-amber-200/85 leading-relaxed">
                        Flash controls remain safely locked until a verified{' '}
                        <span className="font-mono font-semibold">{workflow.firmwareClassLabel}</span>{' '}
                        archive is found in local macOS folders or downloaded from Apple.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isAutoResolving}
                    onClick={() => void onAutoResolveIpsw()}
                    className={`w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-50 ${
                      isT2Profile
                        ? 'bg-amber-600 hover:bg-amber-500 border border-amber-400/35'
                        : 'bg-cyan-600 hover:bg-cyan-500 border border-cyan-400/35'
                    }`}
                  >
                    {isAutoResolving ? (
                      <RefreshCw className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span>
                      {isAutoResolving
                        ? `Scanning & Downloading Latest ${getFirmwareShortLabel(requiredKind)}...`
                        : `Auto-Scan Local Folders & Download Latest ${getFirmwareShortLabel(requiredKind)}`}
                    </span>
                  </button>
                </div>
              ) : (
                <select
                  id="ipsw-selector"
                  value={safeSelectorValue}
                  onChange={(e) => onSelectIpsw(e.target.value)}
                  className="wb-glass-input w-full rounded-lg px-3 py-2.5 font-mono text-xs text-slate-100 focus:outline-none"
                >
                  <option value="">
                    AUTO — Latest compatible {getFirmwareDisplayLabel(requiredKind)} firmware ({compatibleFiles.length} ready)
                  </option>
                  {compatibleFiles.map((file) => (
                    <option key={file.filename} value={file.filename}>
                      [VERIFIED {getFirmwareShortLabel(getIpswKind(file)).toUpperCase()}] {file.filename} · v{file.version} ({file.buildId}) · {formatBytes(file.sizeBytes)}
                    </option>
                  ))}
                </select>
              )}

              {/* Crisp Architecture Guard Shield Badge when incompatible files exist in cache */}
              {blockedOtherArchFiles.length > 0 && (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 font-mono text-[11px] text-amber-300">
                  <ShieldCheck className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                  <span>
                    {blockedOtherArchFiles.length} incompatible {blockedOtherArchLabel} file(s) automatically blocked by architecture guard
                  </span>
                </div>
              )}

              {selectedCompatibleEntry && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--wb-text-muted)]">
                  <span>Build: {selectedCompatibleEntry.buildId}</span>
                  <span>·</span>
                  <span className="tabular-nums">
                    Size: {formatBytes(selectedCompatibleEntry.sizeBytes)}
                  </span>
                  <span>·</span>
                  <span>Source: {selectedCompatibleEntry.source ?? 'Local Cache'}</span>
                  {selectedCompatibleEntry.verified && (
                    <>
                      <span>·</span>
                      <span className="text-emerald-400 font-medium">
                        {selectedCompatibleEntry.sha256
                          ? 'SHA-256 & Manifest Verified'
                          : 'SHA-1 & Manifest Verified'}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Revive / Erase & Restore / Abort Actions */}
          <div className="space-y-2 pt-2">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!canRevive || startingRevive}
                title={
                  !activeDevice
                    ? 'Connect a target device first'
                    : !firmwareLockedReady
                      ? `Resolve or select a compatible ${getFirmwareShortLabel(requiredKind)} IPSW first`
                      : workflow.reviveEffect
                }
                onClick={() => void handleReviveClick()}
                className={`flex-1 inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-40 whitespace-nowrap transition-colors ${
                  isT2Profile
                    ? 'bg-amber-600 hover:bg-amber-500 border border-amber-400/35'
                    : 'bg-cyan-600 hover:bg-cyan-500 border border-cyan-400/35'
                }`}
              >
                <RotateCcw className="h-4 w-4" />
                <span>
                  {startingRevive
                    ? 'Starting Revive...'
                    : isT2Profile
                      ? 'Revive T2 bridgeOS (Preserve Data)'
                      : 'Revive (Preserve Data)'}
                </span>
              </button>

              <button
                type="button"
                disabled={!canEraseRestore || startingRevive || requestingErase}
                title={
                  !activeDevice
                    ? 'Connect a target device first'
                    : !firmwareLockedReady
                      ? `Resolve or select a compatible ${getFirmwareShortLabel(requiredKind)} IPSW first`
                      : workflow.restoreEffect
                }
                onClick={handleEraseClick}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg border border-red-500/55 bg-red-500/15 px-4 py-2.5 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-40 whitespace-nowrap transition-colors"
              >
                <Trash2 className="h-4 w-4" />
                <span>
                  {isT2Profile ? 'Erase & Restore T2 (Wipes Keys)' : 'Erase & Restore (Factory)'}
                </span>
              </button>

              {isJobRunning && (
                <button
                  type="button"
                  disabled={aborting}
                  onClick={() => void handleAbortClick()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-400/40 bg-red-600 px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <OctagonX className="h-4 w-4" />
                  <span>{aborting ? 'Aborting...' : 'Abort'}</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Architecture-Adaptive Stage-by-Stage Restore Progress Bar (6-Stage T2 vs 7-Stage M-Series) */}
      <RestoreStageProgressBar
        activeJob={restoreJob}
        workflowProfile={workflow}
        sleepAssertionActive={Boolean(health?.sleepAssertionActive || restoreJob?.sleepAssertionActive)}
        apiBaseUrl={apiBaseUrl}
        previewMode={previewMode}
      />

      {/* Post-Restore 15s Passive ioreg Boot Verification Watchdog Result */}
      {restoreJob?.status === 'completed' && restoreJob.postRestoreVerification && (
        <section
          className={`rounded-xl border p-4 space-y-2 ${
            restoreJob.postRestoreVerification.status === 'verified_boot'
              ? 'border-emerald-400/45 bg-emerald-500/12'
              : restoreJob.postRestoreVerification.status === 'recovery_fallback' ||
                  restoreJob.postRestoreVerification.status === 'dfu_loop'
                ? 'border-rose-400/45 bg-rose-500/12'
                : 'border-cyan-400/40 bg-cyan-500/10'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {restoreJob.postRestoreVerification.status === 'verified_boot' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-300 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0" />
              )}
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                Post-Restore Boot Watchdog: {restoreJob.postRestoreVerification.label}
              </h3>
            </div>
            <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-0.5 font-mono text-[10px] text-slate-200">
              {restoreJob.postRestoreVerification.observedMode
                ? `Observed: ${restoreJob.postRestoreVerification.observedMode}`
                : 'Boot Transition Confirmed'}{' '}
              · {restoreJob.postRestoreVerification.elapsedSeconds.toFixed(1)}s
            </span>
          </div>
          <p className="text-xs text-slate-200/90 leading-relaxed">
            {restoreJob.postRestoreVerification.detail}
          </p>
        </section>
      )}

      {/* Post-Restore Next-Step Technician Card (Explains T2 Wiped-Key Boot Loop & Cmd+Opt+R Steps) */}
      {restoreJob?.status === 'completed' && isT2Profile && restoreJob.mode === 'restore' && (
        <section className="rounded-xl border border-amber-400/45 bg-amber-500/12 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-200">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0" />
              <h3 className="text-sm font-semibold text-amber-100">
                Intel T2 bridgeOS Erased &amp; Restored — Mandatory macOS Reinstall Required
              </h3>
            </div>
            <span className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase text-amber-200">
              NOT CORRUPT · SSD KEYS WIPED
            </span>
          </div>
          <p className="text-xs text-amber-100/90 leading-relaxed">
            <strong>Why the Mac shows a blank backlit screen, spinning fan, or boot loop right now:</strong>{' '}
            Intel T2 <span className="font-mono">iBridgeOS</span> firmware (~179 MB) does <em>not</em> include macOS.
            Running <strong>Erase &amp; Restore</strong> intentionally wiped the T2 hardware SSD encryption keys, so the previous macOS volume can no longer decrypt or boot.
          </p>
          <ol className="grid grid-cols-1 gap-2.5 md:grid-cols-3 text-xs text-slate-100">
            <li className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-1">
              <div className="font-mono text-[10px] font-bold uppercase text-amber-300">Step 1 · Boot Internet Recovery</div>
              <p className="text-[11px] text-slate-200 leading-relaxed">
                Unplug the DFU cable, power on the MacBook, and immediately hold <strong>⌥⌘R (Option + Command + R)</strong> until the spinning globe appears (connect to Wi-Fi).
              </p>
            </li>
            <li className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-1">
              <div className="font-mono text-[10px] font-bold uppercase text-amber-300">Step 2 · Erase Internal SSD</div>
              <p className="text-[11px] text-slate-200 leading-relaxed">
                Open <strong>Disk Utility → View → Show All Devices</strong>, select the top-level <strong>APPLE SSD</strong>, and click <strong>Erase</strong> (APFS · GUID Partition Map) to clear the boot-looping volume.
              </p>
            </li>
            <li className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-1">
              <div className="font-mono text-[10px] font-bold uppercase text-amber-300">Step 3 · Reinstall macOS</div>
              <p className="text-[11px] text-slate-200 leading-relaxed">
                Quit Disk Utility and choose <strong>Reinstall macOS</strong> (or hold <strong>⌥ Option</strong> at power-on with a bootable macOS USB installer). For future T2 boot loops where you want to keep macOS, run <strong>Revive</strong> first.
              </p>
            </li>
          </ol>
        </section>
      )}

      {/* SECTION BELOW CONTROLS: Complete DFU Hardware & SecureROM Telemetry Specification Table */}
      <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className={`h-4 w-4 shrink-0 ${isT2Profile ? 'text-amber-400' : 'text-cyan-400'}`} />
            <h2 className="text-sm font-semibold text-slate-100">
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap shrink-0 transition-colors"
              >
                {copiedKey === 'full-spec' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied Spec</span>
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
              disabled={refreshingTelemetry || isJobRunning}
              onClick={() => void handleRefreshTelemetry()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:bg-white/8 hover:text-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingTelemetry ? 'animate-spin' : ''}`} />
              <span>Read DFU Registers</span>
            </button>
          </div>
        </div>

        {!activeDevice ? (
          <div className="p-8 text-center space-y-2">
            <Cpu className="mx-auto h-7 w-7 text-[var(--wb-text-muted)]" />
            <div className="text-sm font-medium text-slate-100">
              No Apple Device Connected in DFU / Recovery / Normal Mode
            </div>
            <p className="text-xs text-[var(--wb-text-secondary)] max-w-lg mx-auto">
              Connect the target MacBook’s designated DFU USB-C port to this host Mac, or use the Key-Combo Metronome above. Model, chipset version, serial number, ECID, Board ID, and SecureROM registers will populate automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 bg-[var(--wb-surface-alt)] text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                <tr>
                  <th className="px-5 py-2.5 font-medium w-[240px]">Hardware Parameter</th>
                  <th className="px-4 py-2.5 font-medium">Extracted DFU Telemetry Value</th>
                  <th className="px-4 py-2.5 font-medium hidden md:table-cell">Register / Source</th>
                  <th className="px-5 py-2.5 text-right font-medium w-[120px]">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {telemetryRows.map((row) => {
                  const valColor =
                    row.accent === 'amber'
                      ? 'text-amber-300'
                      : row.accent === 'cyan'
                        ? 'text-cyan-300'
                        : row.accent === 'emerald'
                          ? 'text-emerald-300'
                          : 'text-slate-100';

                  return (
                    <tr key={row.key} className="hover:bg-white/4 transition-colors">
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
                              className="wb-glass-input flex-1 min-w-[180px] rounded-md px-2.5 py-1 font-mono text-xs text-slate-100 uppercase focus:outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={savingSerial}
                              onClick={() => void handleSaveSerialInline()}
                              className="rounded-md bg-cyan-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
                            >
                              {savingSerial ? 'Saving...' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSerial(false);
                                setSerialDraft(activeDevice.serialNumber);
                              }}
                              className="rounded-md border border-white/12 p-1 text-[var(--wb-text-muted)] hover:text-slate-100"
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
                              className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-slate-100 hover:bg-white/10"
                              title="Edit & cache Serial Number for this ECID"
                            >
                              <Pencil className="h-3 w-3 text-cyan-400" />
                              <span>Edit</span>
                            </button>
                          )}
                          {row.copyable && (
                            <button
                              type="button"
                              onClick={() => void copyText(row.key, row.value)}
                              className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[var(--wb-surface-alt)] px-2 py-1 text-[11px] text-[var(--wb-text-muted)] hover:bg-white/8 hover:text-slate-100"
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
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Live Restore / Revive / Boot-State Execution Console & Pass/Fail Verdict */}
      {restoreJob && (
        <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {restoreJob.status === 'completed' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              ) : restoreJob.status === 'failed' ? (
                <XCircle className="h-4 w-4 text-red-400 shrink-0" />
              ) : (
                <RefreshCw className="h-4 w-4 text-amber-400 animate-spin shrink-0" />
              )}
              <span className="font-semibold text-slate-100 uppercase">
                {restoreJob.mode} Job · {restoreJob.stage}
              </span>
              <span className="text-white/25">·</span>
              <span className="font-mono text-[var(--wb-text-secondary)]">{restoreJob.ecid}</span>
              {restoreJob.verdict && (
                <>
                  <span className="text-white/25">·</span>
                  <span
                    className={`font-mono font-semibold uppercase ${
                      restoreJob.verdict === 'passed' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    VERDICT: {restoreJob.verdict}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold tabular-nums text-slate-100">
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
                className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap shrink-0"
              >
                {copiedKey === 'job-log' ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-300">Copied Log</span>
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
                    className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/12 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'ticket-summary' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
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
                      className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:bg-white/10 disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {savedDiagnosisNote ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          <span className="text-emerald-300">Saved to Notes</span>
                        </>
                      ) : (
                        <>
                          <BookmarkPlus className="h-3 w-3 text-cyan-400" />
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
                  className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap shrink-0"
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
                  ? 'bg-red-500'
                  : restoreJob.status === 'completed'
                    ? 'bg-emerald-500'
                    : 'bg-cyan-500 animate-bar-sheen'
              }`}
              style={{ width: `${Math.min(100, Math.max(2, restoreJob.progressPercent))}%` }}
            />
          </div>

          {restoreJob.failureReason && (
            <div className="border-b border-red-500/35 bg-red-500/12 px-5 py-2.5 font-mono text-xs text-red-300">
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
                    className={
                      isErr
                        ? 'text-red-400'
                        : isPass
                          ? 'text-emerald-400 font-semibold'
                          : 'text-slate-200'
                    }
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
                className="absolute bottom-3 right-4 inline-flex items-center gap-1 rounded-full border border-cyan-400/50 bg-slate-900/90 px-3 py-1 text-[11px] font-medium text-cyan-300 shadow-md hover:bg-slate-800"
              >
                <ArrowDown className="h-3 w-3" />
                <span>Jump to bottom</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Collapsible Mini Live UART Drawer (Apple Silicon only — disabled on Intel T2) */}
      {!isT2Profile && (
      <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[var(--wb-surface-alt)]/60">
          <button
            type="button"
            onClick={() => setUartDrawerOpen((v) => !v)}
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-100"
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            <span>Live 1.2V UART / Serial Drawer</span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                serialActive || recentSerialFrames.length > 0
                  ? 'bg-emerald-500/15 text-emerald-300'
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
            className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300"
          >
            Open Full Serial Console →
          </button>
        </div>

        {uartDrawerOpen && (
          <div
            ref={uartDrawerRef}
            className="max-h-44 overflow-auto border-t border-white/10 bg-[var(--wb-terminal)] p-3 font-mono text-[11px] leading-relaxed text-slate-200 space-y-0.5"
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
                    <span className="text-slate-500 mr-2">{frame.timestamp.slice(11, 19)}</span>
                    {frame.line}
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>
      )}

      {/* ADAPTIVE SECURE BOOT CHAIN PIPELINE (5-Stage T2 BridgeOS vs 6-Stage Apple Silicon) */}
      <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className={`h-4 w-4 shrink-0 ${isT2Profile ? 'text-amber-400' : 'text-cyan-400'}`} />
            <h2 className="text-sm font-semibold text-slate-100">
              {isT2Profile
                ? `Intel T2 BridgeOS Secure Boot Pipeline (${workflow.stages.length} Stages)`
                : isSiliconProfile
                  ? `Apple Silicon Secure Boot Pipeline (${workflow.stages.length} Stages)`
                  : `Apple Secure Boot Chain Pipeline (${workflow.stages.length} Stages)`}
            </h2>
            <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${heroAccentBadgeClass}`}>
              {workflow.shortBadge}
            </span>
          </div>
          {restoreJob && (
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                restoreJob.status === 'completed'
                  ? 'text-emerald-400'
                  : restoreJob.status === 'failed'
                    ? 'text-red-400'
                    : 'text-amber-400'
              }`}
            >
              {restoreJob.stage} · {restoreJob.progressPercent}%
            </span>
          )}
        </div>

        <div className="p-5 space-y-4">
          <div
            className={`grid grid-cols-2 gap-2.5 sm:grid-cols-3 ${
              workflow.stages.length >= 7
                ? 'lg:grid-cols-7'
                : workflow.stages.length === 5
                  ? 'lg:grid-cols-5'
                  : 'lg:grid-cols-6'
            }`}
          >
            {workflow.stages.map((st, idx) => {
              const pct = restoreJob?.progressPercent ?? 0;
              const nextThreshold = workflow.stages[idx + 1]?.thresholdPct ?? 100;
              const isFailedHere = isStageFailedHere(st);
              const isCompleted = Boolean(
                restoreJob &&
                  !isFailedHere &&
                  ((restoreJob.status === 'completed' && pct >= 100) ||
                    (restoreJob.status === 'running' && pct >= nextThreshold))
              );
              const isActive = Boolean(
                restoreJob &&
                  restoreJob.status === 'running' &&
                  !isCompleted &&
                  pct >= st.thresholdPct &&
                  pct < nextThreshold
              );
              const isFocused = focusedStage?.id === st.id;

              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setFocusedStageId(st.id)}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    isFailedHere
                      ? 'border-red-500/70 bg-red-500/12'
                      : isActive
                        ? 'border-amber-500/70 bg-amber-500/12'
                        : isCompleted
                          ? 'border-emerald-500/45 bg-emerald-500/10'
                          : isFocused
                            ? isT2Profile
                              ? 'border-amber-400/60 bg-amber-500/12'
                              : 'border-cyan-400/60 bg-cyan-500/12'
                            : 'border-white/10 bg-[var(--wb-surface-alt)] hover:border-white/20'
                  } ${
                    isFocused
                      ? isT2Profile
                        ? 'ring-2 ring-amber-400/35'
                        : 'ring-2 ring-cyan-400/35'
                      : ''
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-[var(--wb-text-muted)]">
                    <span>
                      0{idx + 1} · {st.thresholdPct}%
                    </span>
                    {isCompleted && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                    {isFailedHere && <XCircle className="h-3.5 w-3.5 text-red-400" />}
                  </div>
                  <div className="mt-1.5 text-xs font-semibold text-slate-100">{st.label}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-secondary)]">
                    {st.subtitle}
                  </div>
                </button>
              );
            })}
          </div>

          {focusedStage && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-white/10 bg-[var(--wb-surface-alt)] px-4 py-3 text-xs">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-100">{focusedStage.label}</span>
                  <span className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                    ({focusedStage.subtitle} · {focusedStage.thresholdPct}% threshold)
                  </span>
                </div>
                {focusedStage.failureHints.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[var(--wb-text-secondary)]">
                    {focusedStage.failureHints.map((hint, idx) => (
                      <li key={idx}>{hint}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Automatic Offline AI Hardware Brain & Schematic Match Card (Auto-Triggered on Restore Failure) */}
      {restoreJob?.aiBoardAnalysis && (
        <section className="rounded-xl border border-fuchsia-400/45 bg-gradient-to-br from-fuchsia-950/35 via-slate-950/75 to-cyan-950/25 p-5 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/45 bg-fuchsia-500/20 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-fuchsia-200">
                  <Cpu className="h-3 w-3" />
                  <span>Offline AI Brain · {restoreJob.aiBoardAnalysis.confidence}% Confidence</span>
                </span>
                {restoreJob.aiBoardAnalysis.deviceSummary.boardNumbers.map((bn) => (
                  <span
                    key={bn}
                    className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200"
                  >
                    Board {bn}
                  </span>
                ))}
                {restoreJob.aiBoardAnalysis.schematicMatches.length > 0 && (
                  <span className="rounded-md border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                    {restoreJob.aiBoardAnalysis.schematicMatches.length} Schematic Matched
                  </span>
                )}
              </div>
              <h3 className="text-sm font-bold text-slate-100">
                {restoreJob.aiBoardAnalysis.primaryFault.title}
              </h3>
              <p className="text-xs text-slate-200/90 leading-relaxed">
                {restoreJob.aiBoardAnalysis.primaryFault.rootCause}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (onOpenAiAnalysis) {
                  onOpenAiAnalysis(
                    restoreJob.aiBoardAnalysis ?? null,
                    restoreJob.logs?.join('\n') ?? ''
                  );
                } else {
                  onNavigate('ai-brain');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-fuchsia-400/50 bg-fuchsia-500/25 px-3 py-1.5 text-xs font-semibold text-white hover:bg-fuchsia-500/35 shrink-0"
            >
              <span>Open Full AI &amp; Schematic Report</span>
            </button>
          </div>

          {restoreJob.aiBoardAnalysis.schematicMatches.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-400/30 bg-black/30 px-3 py-2 text-[11px]">
              <span className="font-mono font-bold text-amber-200">Pulled Schematic:</span>
              <span className="font-mono text-slate-100">
                {restoreJob.aiBoardAnalysis.schematicMatches[0].filename}
              </span>
              {restoreJob.aiBoardAnalysis.schematicMatches[0].pages.slice(0, 3).map((pg) => (
                <a
                  key={pg.page}
                  href={`${apiBaseUrl}/api/ai/schematics/file/${encodeURIComponent(
                    restoreJob.aiBoardAnalysis!.schematicMatches[0].filename
                  )}${authToken ? `?token=${encodeURIComponent(authToken)}` : ''}#page=${pg.page}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  Open Page {pg.page} ({pg.matchedComponents.slice(0, 2).join(', ') || pg.matchedNets.slice(0, 2).join(', ') || 'Area'})
                </a>
              ))}
            </div>
          )}

          {restoreJob.aiBoardAnalysis.railMeasurements.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {restoreJob.aiBoardAnalysis.railMeasurements.slice(0, 3).map((r) => (
                <div
                  key={r.rail}
                  className="rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-[11px]"
                >
                  <div className="font-mono font-bold text-emerald-300">{r.rail}</div>
                  <div className="font-mono text-[10px] text-slate-200">
                    {r.nominalVoltage} · Diode {r.diodeModeRef}
                  </div>
                  <div className="font-mono text-[10px] text-fuchsia-200">{r.componentRef}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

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
