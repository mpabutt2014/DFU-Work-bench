import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Download,
  FileText,
  Lock,
  Menu,
  RefreshCw,
  Search,
  Square,
  Upload,
  Usb,
  X,
} from './components/Icons';
import type {
  AiBoardAnalysis,
  BridgeHealth,
  PostRestoreVerification,
  ConnectedDevice,
  DeviceDbRecord,
  DeviceInfoPullReport,
  DfuErrorDiagnosis,
  EcidLogMode,
  FirmwareAutoState,
  InfoPullLiveState,
  InfoPullProbeKey,
  InfoPullStageResult,
  IpswStatusResponse,
  PanicAnalysisReport,
  PermissionDiagnosticReport,
  RestoreJobState,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
  SerialPortMeta,
  SystemIpswScanResponse,
  WorkbenchPage,
} from './types';
import {
  buildFallbackWorkflowProfile,
  createPreviewData,
  decodeDfuErrorLocally,
  inferFirmwareKind,
} from './data/dfuPorts';
import { BridgeSetupOverlay } from './components/BridgeSetupOverlay';
import { ActiveUsbTargetPage } from './components/ActiveUsbTargetPage';
import { DfuRestorePage } from './components/DfuRestorePage';
const InfoPullerPage = lazy(() =>
  import('./components/InfoPullerPage').then((m) => ({ default: m.InfoPullerPage }))
);
const IpswManagerPage = lazy(() =>
  import('./components/IpswManagerPage').then((m) => ({ default: m.IpswManagerPage }))
);
const SerialConsolePanel = lazy(() =>
  import('./components/SerialConsolePanel').then((m) => ({ default: m.SerialConsolePanel }))
);
const RepairLogbookView = lazy(() =>
  import('./components/RepairLogbookView').then((m) => ({ default: m.RepairLogbookView }))
);
const DfuPortGuideView = lazy(() =>
  import('./components/DfuPortGuideView').then((m) => ({ default: m.DfuPortGuideView }))
);
const OfflineAiBrainPage = lazy(() =>
  import('./components/OfflineAiBrainPage').then((m) => ({ default: m.OfflineAiBrainPage }))
);
import { EraseConfirmModal } from './components/EraseConfirmModal';
import { APP_VERSION, AppUpdateModal } from './components/AppUpdateModal';
import { PermissionGateModal } from './components/PermissionGateModal';
import { CommandPalette } from './components/CommandPalette';
import { ConfirmDialog } from './components/ConfirmDialog';
import { AppGlassLogo, GlassWorkbenchIcon, type GlassIconName } from './components/GlassIcons';

const CONFIGURED_BRIDGE_URL = (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.trim();

function isLocalhostHost(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  if (proto !== 'http:' && proto !== 'https:') return false;
  const h = window.location.hostname;
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

const API_BASE = CONFIGURED_BRIDGE_URL
  ? CONFIGURED_BRIDGE_URL.replace(/\/$/, '')
  : isLocalhostHost()
    ? ''
    : 'http://127.0.0.1:8765';

const WS_BASE = CONFIGURED_BRIDGE_URL
  ? CONFIGURED_BRIDGE_URL.replace(/\/$/, '').replace(/^http/, 'ws')
  : isLocalhostHost() && typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
    : 'ws://127.0.0.1:8765';

const DISPLAY_BRIDGE_URL = CONFIGURED_BRIDGE_URL || 'http://127.0.0.1:8765';

const IS_DESKTOP_APP =
  typeof window !== 'undefined' &&
  ('__APPLEDFU_DESKTOP__' in window || '__TAURI_INTERNALS__' in window || '__TAURI__' in window);

function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = (window as unknown as { __APPLEDFU_AUTH_TOKEN__?: unknown }).__APPLEDFU_AUTH_TOKEN__;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function buildWsUrl(path: string): string {
  const token = getAuthToken();
  if (!token) return `${WS_BASE}${path}`;
  const sep = path.includes('?') ? '&' : '?';
  return `${WS_BASE}${path}${sep}token=${encodeURIComponent(token)}`;
}

function withAuthHeaders(headersInit?: HeadersInit): Headers {
  const headers = new Headers(headersInit ?? undefined);
  const token = getAuthToken();
  if (token) {
    headers.set('X-Workbench-Token', token);
  }
  return headers;
}

const VALID_PAGES: readonly WorkbenchPage[] = [
  'active-target',
  'info-puller',
  'dfu-restore',
  'ipsw-manager',
  'serial-console',
  'ecid-sessions',
  'ai-brain',
  'dfu-guide',
];

const NAV_EVENT_MAP: Record<string, WorkbenchPage> = {
  usb: 'active-target',
  info: 'info-puller',
  dfu: 'dfu-restore',
  ipsw: 'ipsw-manager',
  serial: 'serial-console',
  logbook: 'ecid-sessions',
  ai: 'ai-brain',
  'ai-brain': 'ai-brain',
  guide: 'dfu-guide',
  'active-target': 'active-target',
  'info-puller': 'info-puller',
  'dfu-restore': 'dfu-restore',
  'ipsw-manager': 'ipsw-manager',
  'serial-console': 'serial-console',
  'ecid-sessions': 'ecid-sessions',
  'dfu-guide': 'dfu-guide',
};

function invokeTauriCommand(cmd: string, args?: Record<string, unknown>): void {
  try {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__?: {
          invoke?: (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    if (internals?.invoke) {
      void internals.invoke(cmd, args).catch(() => {});
    }
  } catch {
    // Non-Tauri browser runtime
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parsePageFromHash(): WorkbenchPage {
  if (typeof window === 'undefined') return 'active-target';
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as WorkbenchPage;
  return VALID_PAGES.includes(raw) ? raw : 'active-target';
}

const MAX_SERIAL_FRAMES = 2500;
const MAX_CONCURRENT_TOASTS = 3;
const WS_BACKOFF_SCHEDULE_MS = [1500, 3000, 6000, 12000] as const;

interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'error';
  text: string;
}

function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

function getDeviceRequiredFirmwareKind(device: ConnectedDevice | null) {
  return device?.workflowProfile?.requiredFirmwareKind ?? device?.requiredFirmwareKind;
}

function getPreferredIpswForDevice(
  status: IpswStatusResponse | null,
  device: ConnectedDevice | null
): string {
  if (!status || status.files.length === 0) return '';
  if (!device) return status.files[0]?.filename ?? '';

  const reqKind = getDeviceRequiredFirmwareKind(device);
  const strictArchRequired =
    reqKind === 'ibridge' || reqKind === 'universal_mac' || reqKind === 'ios';

  if (device.recommendedIpsw) {
    const recEntry = status.files.find((f) => f.filename === device.recommendedIpsw);
    if (recEntry) {
      const recKind =
        recEntry.firmwareKind ?? inferFirmwareKind(recEntry.filename, recEntry.identifier);
      if (!strictArchRequired || recKind === reqKind) {
        return recEntry.filename;
      }
    }
  }

  if (strictArchRequired) {
    const strictMatch = status.files.find((f) => {
      const k = f.firmwareKind ?? inferFirmwareKind(f.filename, f.identifier);
      return k === reqKind;
    });
    // NEVER silently fall back to an incompatible architecture's IPSW!
    return strictMatch?.filename ?? '';
  }

  return status.matchingFiles[0]?.filename ?? '';
}

function isIpswCompatibleWithDevice(
  filename: string,
  status: IpswStatusResponse | null,
  device: ConnectedDevice | null
): boolean {
  if (!status || !filename) return false;
  const entry = status.files.find((f) => f.filename === filename);
  if (!entry) return false;
  const reqKind = getDeviceRequiredFirmwareKind(device);
  if (!reqKind || reqKind === 'other') return true;
  const entryKind = entry.firmwareKind ?? inferFirmwareKind(entry.filename, entry.identifier);
  return entryKind === reqKind;
}

const EMPTY_INFO_PULL_STATE: InfoPullLiveState = {
  pullId: null,
  running: false,
  stages: [],
  logs: [],
  report: null,
  error: null,
};

export function App() {
  const [activePage, setActivePage] = useState<WorkbenchPage>(() => parsePageFromHash());
  const [aiBrainSeedAnalysis, setAiBrainSeedAnalysis] = useState<AiBoardAnalysis | null>(null);
  const [aiBrainSeedLog, setAiBrainSeedLog] = useState<string>('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [abortConfirmOpen, setAbortConfirmOpen] = useState(false);
  const [preflightNonce, setPreflightNonce] = useState(0);
  const [dragOverlayActive, setDragOverlayActive] = useState(false);
  const [dragFileHint, setDragFileHint] = useState<'ipsw' | 'panic' | 'mixed'>('mixed');
  const dragDepthRef = useRef(0);

  // Sync URL hash <-> activePage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const expected = `#${activePage}`;
    if (window.location.hash !== expected) {
      try {
        window.history.replaceState(null, '', expected);
      } catch {
        window.location.hash = expected;
      }
    }
  }, [activePage]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      setActivePage(parsePageFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.add('dark', 'wb-liquid-glass');
    document.documentElement.classList.remove('wb-glass');
  }, []);

  const [bridgeOnline, setBridgeOnline] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [isProbing, setIsProbing] = useState(true);
  const [lastBridgeError, setLastBridgeError] = useState<string | null>(null);
  const [overlayDismissed, setOverlayDismissed] = useState(false);
  const [health, setHealth] = useState<BridgeHealth | null>(null);

  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [selectedEcid, setSelectedEcid] = useState<string | null>(null);
  const [dbRecords, setDbRecords] = useState<DeviceDbRecord[]>([]);
  const [ecidLogMode, setEcidLogMode] = useState<EcidLogMode>('new_file');

  const [ipswStatus, setIpswStatus] = useState<IpswStatusResponse | null>(null);
  const [firmwareAuto, setFirmwareAuto] = useState<FirmwareAutoState | null>(null);
  const [systemScan, setSystemScan] = useState<SystemIpswScanResponse | null>(null);
  const [selectedIpsw, setSelectedIpsw] = useState<string>('');
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [isScanningSystem, setIsScanningSystem] = useState(false);
  const [isPullingSystem, setIsPullingSystem] = useState(false);
  const [isAutoResolving, setIsAutoResolving] = useState(false);

  const [useElevation, setUseElevation] = useState(false);
  const [activeJob, setActiveJob] = useState<RestoreJobState | null>(null);
  const [eraseModalOpen, setEraseModalOpen] = useState(false);

  const [permReport, setPermReport] = useState<PermissionDiagnosticReport | null>(null);
  const [permModalOpen, setPermModalOpen] = useState(false);
  const [permBlocking, setPermBlocking] = useState(false);
  const [permChecking, setPermChecking] = useState(false);
  const [permGranting, setPermGranting] = useState(false);
  const [permGrantLogs, setPermGrantLogs] = useState<string[]>([]);
  const [permError, setPermError] = useState<string | null>(null);
  const permCheckedOnBootRef = useRef(false);

  const [serialFrames, setSerialFrames] = useState<SerialLogFrame[]>([]);
  const [serialActive, setSerialActive] = useState(false);
  const [serialPort, setSerialPort] = useState<string | null>(null);
  const [serialBaudrate, setSerialBaudrate] = useState<SerialBaudRate>(115200);
  const [availablePorts, setAvailablePorts] = useState<string[]>([]);
  const [portDetails, setPortDetails] = useState<SerialPortMeta[]>([]);
  const [activeLogFile, setActiveLogFile] = useState<string | null>(null);
  const [savedSerialLogs, setSavedSerialLogs] = useState<SavedSerialLogFile[]>([]);

  const [infoPullState, setInfoPullState] = useState<InfoPullLiveState>(EMPTY_INFO_PULL_STATE);
  const infoPullTimersRef = useRef<number[]>([]);
  const previewRestoreTimersRef = useRef<number[]>([]);
  const infoPullInFlightRef = useRef(false);
  const settledPullIdsRef = useRef<Set<string>>(new Set());

  // Preserve manual IPSW selection per ECID across background ipswStatus refreshes
  const manualIpswByEcidRef = useRef<Record<string, string>>({});

  // Stacked toast queue (up to 3 concurrent; errors persist 12s)
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const autoScanTriggeredRef = useRef(false);

  // Elapsed timer tick for persistent global job / download banner
  const [elapsedNowMs, setElapsedNowMs] = useState(() => Date.now());
  const downloadStartedAtRef = useRef<number | null>(null);

  const clearPreviewRestoreTimers = useCallback(() => {
    previewRestoreTimersRef.current.forEach((id) => window.clearTimeout(id));
    previewRestoreTimersRef.current = [];
  }, []);

  const clearInfoPullTimers = useCallback(() => {
    infoPullTimersRef.current.forEach((id) => window.clearTimeout(id));
    infoPullTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearInfoPullTimers();
      clearPreviewRestoreTimers();
      toastTimersRef.current.forEach((tid) => window.clearTimeout(tid));
      toastTimersRef.current.clear();
    };
  }, [clearInfoPullTimers, clearPreviewRestoreTimers]);

  const dismissToast = useCallback((id: string) => {
    const tid = toastTimersRef.current.get(id);
    if (tid !== undefined) {
      window.clearTimeout(tid);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (tone: ToastMessage['tone'], text: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const durationMs = tone === 'error' ? 12000 : 5000;

      setToasts((prev) => {
        const next = [...prev, { id, tone, text }];
        if (next.length <= MAX_CONCURRENT_TOASTS) return next;
        // Prefer evicting oldest non-error toast so critical failure verdicts remain visible
        const evictIdx = next.findIndex((t) => t.tone !== 'error');
        const removeIdx = evictIdx >= 0 ? evictIdx : 0;
        const removed = next[removeIdx];
        if (removed) {
          const oldTimer = toastTimersRef.current.get(removed.id);
          if (oldTimer !== undefined) {
            window.clearTimeout(oldTimer);
            toastTimersRef.current.delete(removed.id);
          }
        }
        return next.filter((_, idx) => idx !== removeIdx);
      });

      const tid = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, tid);
    },
    []
  );

  const hostIsAppleSilicon = useMemo(
    () => (health?.arch ? /arm64|aarch64/i.test(health.arch) : true),
    [health?.arch]
  );

  const enrichedDevices = useMemo(
    () =>
      devices.map((d) =>
        d.workflowProfile
          ? d
          : { ...d, workflowProfile: buildFallbackWorkflowProfile(d, hostIsAppleSilicon) }
      ),
    [devices, hostIsAppleSilicon]
  );

  const activeDevice = useMemo(() => {
    if (enrichedDevices.length === 0) return null;
    if (selectedEcid) {
      const found = enrichedDevices.find((d) => d.ecid === selectedEcid);
      if (found) return found;
    }
    return enrichedDevices[0];
  }, [enrichedDevices, selectedEcid]);

  const autoResolvedArchKeyRef = useRef<string>('');

  const effectiveFirmwareAuto = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;
  const isJobRunning = activeJob?.status === 'running';
  const isBgDownloading = effectiveFirmwareAuto?.phase === 'downloading';
  const hostSleepLockActive = Boolean(
    health?.sleepAssertionActive || activeJob?.sleepAssertionActive
  );

  // Sticky Active-Restore Target Lock: keeps target visible & locked during DFU -> Recovery -> RestoreOS USB drops
  const activeJobRef = useRef<RestoreJobState | null>(activeJob);
  const stickyRestoreDeviceRef = useRef<ConnectedDevice | null>(null);

  useEffect(() => {
    activeJobRef.current = activeJob;
    const isActiveRestore =
      activeJob?.status === 'running' &&
      (activeJob.mode === 'revive' || activeJob.mode === 'restore');
    if (isActiveRestore) {
      const target =
        enrichedDevices.find((d) => d.ecid === activeJob.ecid) ??
        activeDevice ??
        stickyRestoreDeviceRef.current;
      if (target) {
        stickyRestoreDeviceRef.current = target;
      }
    } else {
      stickyRestoreDeviceRef.current = null;
    }
  }, [activeJob, activeDevice, enrichedDevices]);

  const mergeWithStickyRestoreDevice = useCallback((incoming: ConnectedDevice[]): ConnectedDevice[] => {
    const job = activeJobRef.current;
    const isActiveRestore =
      job?.status === 'running' && (job.mode === 'revive' || job.mode === 'restore');
    if (!isActiveRestore) {
      stickyRestoreDeviceRef.current = null;
      return incoming;
    }
    const locked = stickyRestoreDeviceRef.current;
    if (!locked) return incoming;
    const idx = incoming.findIndex((d) => d.ecid === locked.ecid);
    if (idx >= 0) {
      const mergedTarget: ConnectedDevice = {
        ...incoming[idx],
        transitioning: Boolean(job.transitionState),
        transitionState: job.transitionState ?? incoming[idx].transitionState ?? null,
      };
      stickyRestoreDeviceRef.current = mergedTarget;
      const next = [...incoming];
      next[idx] = mergedTarget;
      return next;
    }
    const preservedTarget: ConnectedDevice = {
      ...locked,
      transitioning: true,
      transitionState:
        job.transitionState ??
        locked.transitionState ??
        'DFU → Recovery → RestoreOS (Re-enumerating USB)',
    };
    return [preservedTarget, ...incoming];
  }, []);

  // Sync live status into macOS Tauri Menu Bar Tray
  useEffect(() => {
    if (!IS_DESKTOP_APP) return;
    const activeFlash = Boolean(
      isJobRunning && activeJob && (activeJob.mode === 'restore' || activeJob.mode === 'revive')
    );
    invokeTauriCommand('set_flash_in_progress', {
      active: activeFlash,
      label: activeFlash && activeJob
        ? `${activeJob.mode === 'restore' ? 'Restore' : 'Revive'} ${activeJob.progressPercent}% (${activeDevice?.modelName ?? activeJob.ecid})`
        : null,
    });
    if (isJobRunning && activeJob) {
      const opLabel = activeJob.mode === 'restore' ? 'Restore' : 'Revive';
      invokeTauriCommand('update_tray_status', {
        title: `${opLabel} ${activeJob.progressPercent}%`,
        tooltip: `${activeDevice?.modelName ?? activeJob.ecid} · ${activeJob.stage} (${activeJob.progressPercent}%)`,
      });
    } else if (enrichedDevices.length > 0) {
      const countLabel =
        enrichedDevices.length === 1
          ? `${activeDevice?.mode ?? 'USB'}`
          : `${enrichedDevices.length} Targets`;
      invokeTauriCommand('update_tray_status', {
        title: countLabel,
        tooltip: `AppleDFU Workbench · ${activeDevice?.modelName ?? 'Connected'} (${activeDevice?.ecid ?? ''})`,
      });
    } else {
      invokeTauriCommand('update_tray_status', {
        title: 'Idle',
        tooltip: 'AppleDFU & Serial Workbench · Waiting for DFU target',
      });
    }
  }, [
    isJobRunning,
    activeJob,
    enrichedDevices.length,
    activeDevice?.mode,
    activeDevice?.modelName,
    activeDevice?.ecid,
  ]);

  useEffect(() => {
    if (isBgDownloading) {
      if (downloadStartedAtRef.current === null) {
        downloadStartedAtRef.current = Date.now();
      }
    } else {
      downloadStartedAtRef.current = null;
    }
  }, [isBgDownloading]);

  useEffect(() => {
    if (!isJobRunning && !isBgDownloading) return;
    setElapsedNowMs(Date.now());
    const id = window.setInterval(() => {
      setElapsedNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isJobRunning, isBgDownloading]);

  const resetPreviewArtifacts = useCallback(() => {
    clearInfoPullTimers();
    clearPreviewRestoreTimers();
    setSerialFrames([]);
    setSerialActive(false);
    setSerialPort(null);
    setAvailablePorts([]);
    setPortDetails([]);
    setActiveLogFile(null);
    setActiveJob(null);
    setInfoPullState(EMPTY_INFO_PULL_STATE);
    setDevices([]);
    setSelectedEcid(null);
    setDbRecords([]);
    setIpswStatus(null);
    setSystemScan(null);
    setSelectedIpsw('');
    manualIpswByEcidRef.current = {};
  }, [clearInfoPullTimers, clearPreviewRestoreTimers]);

  // Enter Interactive Lab Preview Mode when user clicks it while local bridge is offline
  const enterPreviewMode = useCallback(() => {
    clearInfoPullTimers();
    clearPreviewRestoreTimers();
    const preview = createPreviewData();
    setPreviewMode(true);
    setOverlayDismissed(true);
    setDevices(preview.devices);
    setSelectedEcid(preview.devices[0].ecid);
    setIpswStatus(preview.ipswStatus);
    setSystemScan(preview.systemScan);
    setSelectedIpsw(preview.devices[0].recommendedIpsw ?? '');
    manualIpswByEcidRef.current = {};
    setSerialFrames(preview.serialFrames);
    setAvailablePorts(['/dev/cu.debug-console (Lab Preview)']);
    setPortDetails([
      {
        path: '/dev/cu.debug-console (Lab Preview)',
        description: 'Apple USB-C 1.2V UART Debug Console (Simulated)',
        manufacturer: 'Apple Inc.',
        vid: '0x05ac',
        pid: '0x1227',
        isAppleDebug: true,
      },
    ]);
    setDbRecords(
      preview.devices.map((d) => ({
        ecid: d.ecid,
        ecidDecimal: d.ecidDecimal,
        serialNumber: d.serialNumber,
        productType: d.productType,
        modelName: d.modelName,
        chipId: d.chipId,
        boardId: d.boardId,
        udid: d.udid,
        firstSeen: d.lastSyncedAt,
        lastSeen: d.lastSyncedAt,
        repairNotes: d.repairNotes,
        history: d.history,
        sessionCount: d.sessionCount,
        passedCount: d.passedCount,
        failedCount: d.failedCount,
        lastSessionStatus: d.lastSessionStatus,
        activeSessionLogFile: d.activeSessionLogFile,
        sessionLogFiles: d.sessionLogFiles,
      }))
    );
    showToast(
      'info',
      'Interactive Lab Preview active. Start ./setup_and_run.sh on macOS to connect live USB hardware.'
    );
  }, [clearInfoPullTimers, clearPreviewRestoreTimers, showToast]);

  const safeBridgeFetch = useCallback(
    async (
      path: string,
      init?: RequestInit,
      opts?: { silent?: boolean; actionLabel?: string }
    ): Promise<Response | null> => {
      if (!bridgeOnline) {
        if (!opts?.silent) {
          showToast(
            'error',
            `Local macOS bridge (${DISPLAY_BRIDGE_URL}) is offline. Run ./setup_and_run.sh on macOS or click "Connect Local Bridge" to enter Lab Preview.`
          );
        }
        return null;
      }
      try {
        const headers = withAuthHeaders(init?.headers);
        return await fetch(`${API_BASE}${path}`, { ...init, headers });
      } catch {
        setBridgeOnline(false);
        setLastBridgeError('Local bridge unreachable (Failed to fetch)');
        if (!opts?.silent) {
          showToast(
            'error',
            `${opts?.actionLabel ?? 'Bridge request'} failed — local macOS daemon at ${DISPLAY_BRIDGE_URL} is unreachable.`
          );
        }
        return null;
      }
    },
    [bridgeOnline, showToast]
  );

  const handleSelectIpsw = useCallback(
    (filename: string) => {
      if (filename && activeDevice && ipswStatus && !isIpswCompatibleWithDevice(filename, ipswStatus, activeDevice)) {
        const reqKind = getDeviceRequiredFirmwareKind(activeDevice);
        const expectedLabel =
          reqKind === 'ibridge'
            ? 'iBridgeOS IPSW (Intel T2)'
            : reqKind === 'universal_mac'
              ? 'UniversalMac IPSW (Apple Silicon)'
              : reqKind === 'ios'
                ? 'iOS IPSW'
                : 'matching architecture IPSW';
        showToast(
          'error',
          `Blocked incompatible firmware "${filename}" — ${activeDevice.modelName} strictly requires ${expectedLabel}.`
        );
        return;
      }
      setSelectedIpsw(filename);
      const key = activeDevice?.ecid ?? '__global__';
      if (filename) {
        manualIpswByEcidRef.current[key] = filename;
      } else {
        delete manualIpswByEcidRef.current[key];
      }
    },
    [activeDevice, ipswStatus, showToast]
  );

  const activeDeviceRef = useRef(activeDevice);
  activeDeviceRef.current = activeDevice;

  const fetchDevices = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    const res = await safeBridgeFetch('/api/devices', undefined, {
      silent: !bridgeOnline,
      actionLabel: 'USB device poll',
    });
    if (!res || !res.ok) return;
    const data = (await res.json()) as { devices: ConnectedDevice[] };
    const list = mergeWithStickyRestoreDevice(data.devices ?? []);
    setDevices(list);
    if (list.length === 0) {
      setSelectedEcid(null);
    } else {
      setSelectedEcid((prev) =>
        prev && list.some((d) => d.ecid === prev) ? prev : list[0].ecid
      );
    }
  }, [previewMode, bridgeOnline, safeBridgeFetch, mergeWithStickyRestoreDevice]);

  const fetchDbRecords = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    const res = await safeBridgeFetch('/api/devices/db', undefined, { silent: true });
    if (!res || !res.ok) return;
    const data = (await res.json()) as { records: DeviceDbRecord[] };
    setDbRecords(data.records ?? []);
  }, [previewMode, bridgeOnline, safeBridgeFetch]);

  const fetchIpswStatus = useCallback(
    async (identifier?: string, checkOnline = false, firmwareKind?: string) => {
      if (previewMode && !bridgeOnline) return;
      const params = new URLSearchParams();
      if (identifier && identifier !== 'Unknown') params.set('identifier', identifier);
      if (firmwareKind === 'ibridge' || firmwareKind === 'universal_mac' || firmwareKind === 'ios') {
        params.set('firmware_kind', firmwareKind);
      }
      if (checkOnline) params.set('check_online', 'true');
      const res = await safeBridgeFetch(`/api/ipsw/status?${params.toString()}`, undefined, {
        silent: !checkOnline,
        actionLabel: 'IPSW status check',
      });
      if (!res || !res.ok) return;
      const data = (await res.json()) as IpswStatusResponse;
      setIpswStatus(data);
      if (data.firmwareAuto) {
        setFirmwareAuto(data.firmwareAuto);
      }
      setSelectedIpsw((prev) => {
        const currentDev = activeDeviceRef.current;
        const key = currentDev?.ecid ?? '__global__';
        const manualPick = manualIpswByEcidRef.current[key];
        if (manualPick && isIpswCompatibleWithDevice(manualPick, data, currentDev)) {
          return manualPick;
        }
        if (manualPick && !data.files.some((f) => f.filename === manualPick)) {
          delete manualIpswByEcidRef.current[key];
        }
        if (prev && isIpswCompatibleWithDevice(prev, data, currentDev)) {
          return prev;
        }
        return getPreferredIpswForDevice(data, currentDev);
      });
    },
    [previewMode, bridgeOnline, safeBridgeFetch]
  );

  const fetchSystemScan = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    setIsScanningSystem(true);
    try {
      const res = await safeBridgeFetch('/api/ipsw/system-scan?deep=true', undefined, {
        actionLabel: 'MacBook firmware scan',
      });
      if (!res || !res.ok) return;
      const data = (await res.json()) as SystemIpswScanResponse;
      setSystemScan(data);
      if (data.settings?.ecidLogMode) {
        setEcidLogMode(data.settings.ecidLogMode);
      }
    } finally {
      setIsScanningSystem(false);
    }
  }, [previewMode, bridgeOnline, safeBridgeFetch]);

  const fetchSerialPortsAndLogs = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    const [portsRes, logsRes] = await Promise.all([
      safeBridgeFetch('/api/serial/ports', undefined, { silent: true }),
      safeBridgeFetch('/api/serial/logs', undefined, { silent: true }),
    ]);
    if (portsRes?.ok) {
      const pData = (await portsRes.json()) as {
        ports: string[];
        portDetails?: SerialPortMeta[];
        active: boolean;
        activePort: string | null;
        activeLogFile: string | null;
      };
      setAvailablePorts(pData.ports ?? []);
      setPortDetails(Array.isArray(pData.portDetails) ? pData.portDetails : []);
      setSerialActive(Boolean(pData.active));
      setSerialPort(pData.activePort ?? null);
      setActiveLogFile(pData.activeLogFile ?? null);
    }
    if (logsRes?.ok) {
      const lData = (await logsRes.json()) as { logs: SavedSerialLogFile[] };
      setSavedSerialLogs(lData.logs ?? []);
    }
  }, [previewMode, bridgeOnline, safeBridgeFetch]);

  const previewModeRef = useRef(previewMode);
  previewModeRef.current = previewMode;

  const probeBridge = useCallback(async () => {
    setIsProbing(true);
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${API_BASE}/api/health`, {
        signal: controller.signal,
        headers: withAuthHeaders(),
      });
      window.clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as BridgeHealth;
      if (previewModeRef.current) {
        resetPreviewArtifacts();
      }
      setHealth(data);
      setBridgeOnline(true);
      setPreviewMode(false);
      setLastBridgeError(null);
      setSerialActive(data.serialActive);
      setSerialPort(data.serialPort);
      if (data.settings?.ecidLogMode) {
        setEcidLogMode(data.settings.ecidLogMode);
      }
    } catch (err) {
      setBridgeOnline(false);
      setLastBridgeError(err instanceof Error ? err.message : 'Connection refused');
    } finally {
      setIsProbing(false);
    }
  }, [resetPreviewArtifacts]);

  // Initial bridge probe & periodic reconnect check (paused while intentionally in Preview Mode)
  useEffect(() => {
    void probeBridge();
  }, [probeBridge]);

  useEffect(() => {
    if (bridgeOnline || previewMode) return;
    const interval = window.setInterval(() => {
      void probeBridge();
    }, IS_DESKTOP_APP ? 1200 : 6000);
    return () => window.clearInterval(interval);
  }, [bridgeOnline, previewMode, probeBridge]);

  const fetchPermissions = useCallback(
    async (autoGateIfNeeded = false) => {
      if (!bridgeOnline) return;
      setPermChecking(true);
      try {
        const res = await safeBridgeFetch('/api/permissions/diagnose', undefined, { silent: true });
        if (!res || !res.ok) return;
        const data = (await res.json()) as PermissionDiagnosticReport;
        setPermReport(data);
        setPermError(null);
        if (autoGateIfNeeded && data.needsSetupGate) {
          setPermBlocking(true);
          setPermModalOpen(true);
        }
      } catch {
        // Ignore transient permission check error
      } finally {
        setPermChecking(false);
      }
    },
    [bridgeOnline, safeBridgeFetch]
  );

  const handleGrantAllPermissions = useCallback(async () => {
    setPermGranting(true);
    setPermError(null);
    setPermGrantLogs(['Starting one-time consolidated macOS permission setup...']);
    try {
      const res = await safeBridgeFetch(
        '/api/permissions/grant-all',
        { method: 'POST' },
        { silent: true, actionLabel: 'Grant permissions' }
      );
      if (!res) {
        setPermError('Local macOS bridge is unreachable.');
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        detail?: string;
        logs?: string[];
        report?: PermissionDiagnosticReport;
      };
      if (data.logs && data.logs.length > 0) {
        setPermGrantLogs(data.logs);
      }
      if (data.report) {
        setPermReport(data.report);
      }
      if (!res.ok || data.ok === false) {
        setPermError(data.error || data.detail || 'One or more permissions still require approval.');
      } else {
        setPermBlocking(false);
        showToast(
          'success',
          'All required macOS DFU, Recovery, and Serial permissions are permanently authorized.'
        );
        void probeBridge();
      }
    } catch (err) {
      setPermError(
        err instanceof Error ? err.message : 'Failed to run one-time permission setup.'
      );
    } finally {
      setPermGranting(false);
    }
  }, [probeBridge, safeBridgeFetch, showToast]);

  const handleOpenPermissionSettings = useCallback(
    async (pane: 'full_disk_access' | 'usb_accessories' | 'privacy_root') => {
      await safeBridgeFetch(
        '/api/permissions/open-settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pane }),
        },
        { silent: true }
      );
    },
    [safeBridgeFetch]
  );

  // Stable refs for initial load & WebSocket lifecycle (prevents polling storms on device/state updates)
  const selectedEcidRef = useRef(selectedEcid);
  selectedEcidRef.current = selectedEcid;
  const fetchDevicesRef = useRef(fetchDevices);
  fetchDevicesRef.current = fetchDevices;
  const fetchDbRecordsRef = useRef(fetchDbRecords);
  fetchDbRecordsRef.current = fetchDbRecords;
  const fetchIpswStatusRef = useRef(fetchIpswStatus);
  fetchIpswStatusRef.current = fetchIpswStatus;
  const fetchSerialPortsAndLogsRef = useRef(fetchSerialPortsAndLogs);
  fetchSerialPortsAndLogsRef.current = fetchSerialPortsAndLogs;
  const fetchPermissionsRef = useRef(fetchPermissions);
  fetchPermissionsRef.current = fetchPermissions;
  const safeBridgeFetchRef = useRef(safeBridgeFetch);
  safeBridgeFetchRef.current = safeBridgeFetch;
  const probeBridgeRef = useRef(probeBridge);
  probeBridgeRef.current = probeBridge;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  // Initial live data load once per bridge connection (depends ONLY on bridgeOnline!)
  useEffect(() => {
    if (!bridgeOnline) return;
    void fetchDevicesRef.current();
    void fetchDbRecordsRef.current();
    void fetchIpswStatusRef.current(undefined, false);
    void fetchSerialPortsAndLogsRef.current();
    if (!permCheckedOnBootRef.current) {
      permCheckedOnBootRef.current = true;
      void fetchPermissionsRef.current(true);
    }

    if (!autoScanTriggeredRef.current) {
      autoScanTriggeredRef.current = true;
      void (async () => {
        setIsScanningSystem(true);
        try {
          const scanRes = await safeBridgeFetchRef.current('/api/ipsw/system-scan?deep=true', undefined, {
            silent: true,
          });
          if (scanRes?.ok) {
            const scanData = (await scanRes.json()) as SystemIpswScanResponse;
            setSystemScan(scanData);
            const uncached = scanData.discovered.filter((d) => !d.alreadyInCache);
            if (uncached.length > 0 && scanData.settings?.autoPullSystemIpsw !== false) {
              const pullRes = await safeBridgeFetchRef.current(
                '/api/ipsw/pull-system',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ mode: 'link', deepMacScan: true }),
                },
                { silent: true }
              );
              if (pullRes?.ok) {
                const pullData = (await pullRes.json()) as {
                  pulledCount: number;
                  scan: SystemIpswScanResponse;
                };
                setSystemScan(pullData.scan);
                if (pullData.pulledCount > 0) {
                  showToastRef.current(
                    'success',
                    `Auto-linked ${pullData.pulledCount} macOS/iBridge IPSW archive(s) from your MacBook into ./ipsw_cache.`
                  );
                  void fetchIpswStatusRef.current(undefined, false);
                }
              }
            }
          }
        } catch {
          // Silent background discovery
        } finally {
          setIsScanningSystem(false);
        }
      })();
    }
  }, [bridgeOnline]);

  // Auto-select compatible IPSW whenever activeDevice or architecture switches,
  // clearing incompatible selections and triggering /api/ipsw/auto-resolve when missing.
  useEffect(() => {
    if (!activeDevice) return;
    const reqKind = getDeviceRequiredFirmwareKind(activeDevice);
    const manualPick = manualIpswByEcidRef.current[activeDevice.ecid];
    if (manualPick) {
      if (isIpswCompatibleWithDevice(manualPick, ipswStatus, activeDevice)) {
        setSelectedIpsw(manualPick);
        return;
      }
      delete manualIpswByEcidRef.current[activeDevice.ecid];
    }
    const preferred = getPreferredIpswForDevice(ipswStatus, activeDevice);
    setSelectedIpsw(preferred);

    if (
      !preferred &&
      bridgeOnline &&
      ipswStatus &&
      (reqKind === 'ibridge' || reqKind === 'universal_mac' || reqKind === 'ios')
    ) {
      const resolveKey = `${activeDevice.ecid}:${reqKind}`;
      if (autoResolvedArchKeyRef.current !== resolveKey) {
        autoResolvedArchKeyRef.current = resolveKey;
        const targetId =
          activeDevice.productType &&
          activeDevice.productType !== 'Unknown' &&
          activeDevice.productType !== 'Apple Silicon / T2 Target'
            ? activeDevice.productType
            : activeDevice.fallbackApiIdentifier ?? (reqKind === 'ibridge' ? 'iBridge2,14' : 'MacBookAir10,1');
        void safeBridgeFetch(
          '/api/ipsw/auto-resolve',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: targetId,
              firmwareKind: reqKind,
              autoDownload: true,
            }),
          },
          { silent: true }
        ).then((res) => {
          if (res?.ok) {
            void fetchIpswStatus(targetId, false, reqKind);
          }
        });
      }
    }
  }, [
    activeDevice,
    bridgeOnline,
    ipswStatus,
    safeBridgeFetch,
    fetchIpswStatus,
  ]);

  // Re-query IPSW status when switching live devices (paused during active restore jobs)
  useEffect(() => {
    if (!bridgeOnline || !activeDevice?.productType) return;
    if (activeJobRef.current?.status === 'running') return;
    const apiId =
      activeDevice.productType !== 'Unknown' &&
      activeDevice.productType !== 'Apple Silicon / T2 Target'
        ? activeDevice.productType
        : activeDevice.fallbackApiIdentifier;
    void fetchIpswStatusRef.current(apiId, false, activeDevice.requiredFirmwareKind);
  }, [
    bridgeOnline,
    activeDevice?.ecid,
    activeDevice?.productType,
    activeDevice?.requiredFirmwareKind,
    activeDevice?.fallbackApiIdentifier,
  ]);

  // WebSocket Subscriptions (Telemetry, Job Logs, Serial Stream)
  // Depends ONLY on [bridgeOnline] with per-socket exponential backoff reconnect (1.5s -> 3s -> 6s -> 12s).
  useEffect(() => {
    if (!bridgeOnline) return;
    let alive = true;
    const activeSockets = new Set<WebSocket>();
    const reconnectTimers = new Set<number>();

    const openSocket = (path: string, onMessage: (data: Record<string, unknown>) => void) => {
      let attempt = 0;

      const connect = () => {
        if (!alive) return;
        const ws = new WebSocket(buildWsUrl(path));
        activeSockets.add(ws);

        ws.onopen = () => {
          attempt = 0;
        };

        ws.onmessage = (event) => {
          try {
            onMessage(JSON.parse(event.data as string) as Record<string, unknown>);
          } catch {
            // ignore malformed frame
          }
        };

        ws.onerror = () => {
          // onclose handles reconnect backoff cleanly
        };

        ws.onclose = () => {
          activeSockets.delete(ws);
          if (!alive) return;
          const delayMs =
            WS_BACKOFF_SCHEDULE_MS[Math.min(attempt, WS_BACKOFF_SCHEDULE_MS.length - 1)];
          attempt += 1;
          const tid = window.setTimeout(() => {
            reconnectTimers.delete(tid);
            if (!alive) return;
            // Re-probe bridge health on higher backoff tiers in case daemon went down
            if (attempt >= 2) {
              void probeBridgeRef.current();
            }
            connect();
          }, delayMs);
          reconnectTimers.add(tid);
        };
      };

      connect();
    };

    openSocket('/ws/telemetry', (msg) => {
      if (msg.type === 'firmware_auto_update' && msg.firmwareAuto) {
        const fa = msg.firmwareAuto as FirmwareAutoState;
        setFirmwareAuto(fa);
        if (fa.phase === 'ready' && fa.selectedFilename) {
          void fetchIpswStatusRef.current(
            fa.targetIdentifier ?? undefined,
            false,
            fa.firmwareKind ?? undefined
          );
        }
        return;
      }
      if (msg.type === 'telemetry_snapshot' || msg.type === 'telemetry_update') {
        const list = mergeWithStickyRestoreDevice((msg.devices as ConnectedDevice[]) ?? []);
        setDevices(list);
        if (msg.firmwareAuto) {
          setFirmwareAuto(msg.firmwareAuto as FirmwareAutoState);
        }
        if (typeof msg.sleepAssertionActive === 'boolean') {
          const sleepFlag = msg.sleepAssertionActive;
          setHealth((prev) => (prev ? { ...prev, sleepAssertionActive: sleepFlag } : prev));
        }
        if (typeof msg.serialActive === 'boolean') setSerialActive(msg.serialActive);
        if ('serialPort' in msg) setSerialPort((msg.serialPort as string | null) ?? null);
        if ('serialLogFile' in msg) setActiveLogFile((msg.serialLogFile as string | null) ?? null);
        if (list.length === 0) {
          setSelectedEcid(null);
        } else {
          setSelectedEcid((prev) =>
            prev && list.some((d) => d.ecid === prev) ? prev : list[0].ecid
          );
        }
      }
    });

    // Coalesce rapid job_log and serial frames (100ms batch window) so high-throughput cfgutil/idevicerestore
    // output during RestoreOS transfer (~50-55%) never overwhelms WKWebView memory or freezes React.
    let pendingJobUpdate: {
      jobId: string;
      ecid?: string;
      mode?: RestoreJobState['mode'];
      stage?: string;
      stageKey?: RestoreJobState['stageKey'];
      checkpointId?: string | null;
      checkpointName?: string | null;
      checkpointHardware?: string | null;
      transitionState?: string | null;
      attestationLevel?: string | null;
      sleepAssertionActive?: boolean;
      progressPercent?: number;
      toolUsed?: string;
      status: RestoreJobState['status'];
      verdict?: RestoreJobState['verdict'];
      attemptLogFile?: string;
      failureReason?: string;
      diagnosis?: DfuErrorDiagnosis | null;
      postRestoreVerification?: PostRestoreVerification | null;
      aiBoardAnalysis?: AiBoardAnalysis | null;
      startedAt?: string | null;
      updatedAt: string;
      lines: string[];
    } | null = null;
    let jobFlushTimer: number | null = null;

    const flushPendingJobUpdate = () => {
      jobFlushTimer = null;
      const batch = pendingJobUpdate;
      pendingJobUpdate = null;
      if (!batch) return;

      setActiveJob((prev) => {
        const sameJob = Boolean(prev && prev.jobId === batch.jobId);
        const prevLogs = sameJob && Array.isArray(prev?.logs) ? prev.logs : [];
        const mergedLogs = [...prevLogs, ...batch.lines].slice(-300);
        const rawPct = batch.progressPercent ?? (sameJob ? prev?.progressPercent : 0) ?? 0;
        const safePct = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, Math.round(rawPct))) : 0;
        return {
          jobId: batch.jobId,
          ecid: batch.ecid ?? prev?.ecid ?? '',
          mode: batch.mode ?? prev?.mode ?? 'revive',
          stage: batch.stage ?? prev?.stage ?? 'Running',
          stageKey:
            batch.stageKey !== undefined
              ? batch.stageKey
              : sameJob
                ? (prev?.stageKey ?? null)
                : null,
          checkpointId:
            batch.checkpointId !== undefined
              ? batch.checkpointId
              : sameJob
                ? (prev?.checkpointId ?? null)
                : null,
          checkpointName:
            batch.checkpointName !== undefined
              ? batch.checkpointName
              : sameJob
                ? (prev?.checkpointName ?? null)
                : null,
          checkpointHardware:
            batch.checkpointHardware !== undefined
              ? batch.checkpointHardware
              : sameJob
                ? (prev?.checkpointHardware ?? null)
                : null,
          transitionState:
            batch.transitionState !== undefined
              ? batch.transitionState
              : sameJob
                ? (prev?.transitionState ?? null)
                : null,
          attestationLevel:
            batch.attestationLevel !== undefined
              ? batch.attestationLevel
              : sameJob
                ? (prev?.attestationLevel ?? null)
                : null,
          sleepAssertionActive:
            batch.sleepAssertionActive !== undefined
              ? batch.sleepAssertionActive
              : sameJob
                ? prev?.sleepAssertionActive
                : undefined,
          progressPercent: safePct,
          toolUsed: batch.toolUsed ?? prev?.toolUsed ?? 'cfgutil',
          status: batch.status,
          verdict: batch.verdict ?? (sameJob ? (prev?.verdict ?? null) : null),
          attemptLogFile: batch.attemptLogFile ?? (sameJob ? (prev?.attemptLogFile ?? null) : null),
          failureReason: batch.failureReason ?? (sameJob ? (prev?.failureReason ?? null) : null),
          diagnosis:
            batch.diagnosis !== undefined ? batch.diagnosis : sameJob ? (prev?.diagnosis ?? null) : null,
          postRestoreVerification:
            batch.postRestoreVerification !== undefined
              ? batch.postRestoreVerification
              : sameJob
                ? (prev?.postRestoreVerification ?? null)
                : null,
          aiBoardAnalysis:
            batch.aiBoardAnalysis !== undefined
              ? batch.aiBoardAnalysis
              : sameJob
                ? (prev?.aiBoardAnalysis ?? null)
                : null,
          logs: mergedLogs,
          startedAt: batch.startedAt ?? (sameJob ? (prev?.startedAt ?? batch.updatedAt) : batch.updatedAt),
          updatedAt: batch.updatedAt,
        };
      });
    };

    let pendingSerialBatch: SerialLogFrame[] = [];
    let serialFlushTimer: number | null = null;

    const flushPendingSerial = () => {
      serialFlushTimer = null;
      if (pendingSerialBatch.length === 0) return;
      const batch = pendingSerialBatch;
      pendingSerialBatch = [];
      setSerialFrames((prev) => {
        const next = [...prev, ...batch];
        return next.length > MAX_SERIAL_FRAMES ? next.slice(-MAX_SERIAL_FRAMES) : next;
      });
    };

    openSocket('/ws/logs', (msg) => {
      if (msg.type === 'info_pull_progress') {
        const pullId = String(msg.pullId ?? '');
        // Guard against stale trailing WS progress frames arriving after HTTP POST /api/device/pull-info settled
        if (!infoPullInFlightRef.current || (pullId && settledPullIdsRef.current.has(pullId))) {
          return;
        }
        const line = String(msg.message ?? '');
        const stages = Array.isArray(msg.stages) ? (msg.stages as InfoPullStageResult[]) : undefined;
        setInfoPullState((prev) => {
          const samePull = prev.pullId === pullId && pullId.length > 0;
          const prevLogs = samePull ? prev.logs : [];
          return {
            ...prev,
            pullId: pullId || prev.pullId,
            running: msg.done ? false : true,
            stages: stages ?? prev.stages,
            logs: line ? [...prevLogs.slice(-250), line] : prevLogs,
          };
        });
        return;
      }
      if (msg.type === 'job_snapshot' && msg.job && typeof msg.job === 'object') {
        const rawJob = msg.job as Partial<RestoreJobState>;
        const rawPct = Number(rawJob.progressPercent ?? 0);
        const nowIso = new Date().toISOString();
        setActiveJob({
          jobId: String(rawJob.jobId ?? 'job'),
          ecid: String(rawJob.ecid ?? ''),
          mode: (rawJob.mode as RestoreJobState['mode']) ?? 'revive',
          stage: String(rawJob.stage ?? 'Running'),
          stageKey: (rawJob.stageKey as RestoreJobState['stageKey']) ?? null,
          checkpointId: rawJob.checkpointId ?? null,
          checkpointName: rawJob.checkpointName ?? null,
          checkpointHardware: rawJob.checkpointHardware ?? null,
          transitionState: rawJob.transitionState ?? null,
          attestationLevel: rawJob.attestationLevel ?? null,
          sleepAssertionActive:
            typeof rawJob.sleepAssertionActive === 'boolean'
              ? rawJob.sleepAssertionActive
              : undefined,
          progressPercent: Number.isFinite(rawPct) ? Math.min(100, Math.max(0, Math.round(rawPct))) : 0,
          toolUsed: String(rawJob.toolUsed ?? 'cfgutil'),
          status: (rawJob.status as RestoreJobState['status']) ?? 'running',
          verdict: rawJob.verdict ?? null,
          attemptLogFile: rawJob.attemptLogFile ?? null,
          failureReason: rawJob.failureReason ?? null,
          diagnosis: rawJob.diagnosis ?? null,
          postRestoreVerification: rawJob.postRestoreVerification ?? null,
          aiBoardAnalysis: rawJob.aiBoardAnalysis ?? null,
          logs: Array.isArray(rawJob.logs) ? rawJob.logs.map((l) => String(l)).slice(-300) : [],
          startedAt: rawJob.startedAt ?? nowIso,
          updatedAt: rawJob.updatedAt ?? nowIso,
        });
        return;
      }
      if (msg.type === 'job_log') {
        const jobId = String(msg.jobId ?? 'job');
        const ts = String(msg.timestamp ?? new Date().toISOString());
        const status = (msg.status as RestoreJobState['status']) ?? 'running';
        const line = `[${ts}] ${String(msg.message ?? '')}`;
        const verdict = (msg.verdict as RestoreJobState['verdict']) ?? undefined;
        const stageKey =
          typeof msg.stageKey === 'string'
            ? (msg.stageKey as RestoreJobState['stageKey'])
            : undefined;
        const checkpointId =
          typeof msg.checkpointId === 'string' || msg.checkpointId === null
            ? (msg.checkpointId as string | null)
            : undefined;
        const checkpointName =
          typeof msg.checkpointName === 'string' || msg.checkpointName === null
            ? (msg.checkpointName as string | null)
            : undefined;
        const checkpointHardware =
          typeof msg.checkpointHardware === 'string' || msg.checkpointHardware === null
            ? (msg.checkpointHardware as string | null)
            : undefined;
        const transitionState =
          typeof msg.transitionState === 'string' || msg.transitionState === null
            ? (msg.transitionState as string | null)
            : undefined;
        const attestationLevel =
          typeof msg.attestationLevel === 'string' || msg.attestationLevel === null
            ? (msg.attestationLevel as string | null)
            : undefined;
        const sleepAssertionActive =
          typeof msg.sleepAssertionActive === 'boolean' ? msg.sleepAssertionActive : undefined;
        const startedAt = typeof msg.startedAt === 'string' ? msg.startedAt : undefined;
        const attemptLogFile =
          typeof msg.attemptLogFile === 'string' ? msg.attemptLogFile : undefined;
        const failureReason =
          typeof msg.failureReason === 'string' ? msg.failureReason : undefined;
        const diagnosis = (msg.diagnosis as DfuErrorDiagnosis | null | undefined) ?? undefined;
        const postRestoreVerification =
          (msg.postRestoreVerification as PostRestoreVerification | null | undefined) ?? undefined;
        const aiBoardAnalysis =
          (msg.aiBoardAnalysis as AiBoardAnalysis | null | undefined) ?? undefined;

        if (!pendingJobUpdate || pendingJobUpdate.jobId !== jobId) {
          pendingJobUpdate = {
            jobId,
            ecid: msg.ecid ? String(msg.ecid) : undefined,
            mode: (msg.mode as RestoreJobState['mode']) ?? undefined,
            stage: msg.stage ? String(msg.stage) : undefined,
            stageKey,
            checkpointId,
            checkpointName,
            checkpointHardware,
            transitionState,
            attestationLevel,
            sleepAssertionActive,
            progressPercent: msg.progressPercent !== undefined ? Number(msg.progressPercent) : undefined,
            toolUsed: msg.toolUsed ? String(msg.toolUsed) : undefined,
            status,
            verdict,
            attemptLogFile,
            failureReason,
            diagnosis,
            postRestoreVerification,
            aiBoardAnalysis,
            startedAt,
            updatedAt: ts,
            lines: [line],
          };
        } else {
          if (msg.ecid) pendingJobUpdate.ecid = String(msg.ecid);
          if (msg.mode) pendingJobUpdate.mode = msg.mode as RestoreJobState['mode'];
          if (msg.stage) pendingJobUpdate.stage = String(msg.stage);
          if (stageKey !== undefined) pendingJobUpdate.stageKey = stageKey;
          if (checkpointId !== undefined) pendingJobUpdate.checkpointId = checkpointId;
          if (checkpointName !== undefined) pendingJobUpdate.checkpointName = checkpointName;
          if (checkpointHardware !== undefined) pendingJobUpdate.checkpointHardware = checkpointHardware;
          if (transitionState !== undefined) pendingJobUpdate.transitionState = transitionState;
          if (attestationLevel !== undefined) pendingJobUpdate.attestationLevel = attestationLevel;
          if (sleepAssertionActive !== undefined) pendingJobUpdate.sleepAssertionActive = sleepAssertionActive;
          if (startedAt !== undefined) pendingJobUpdate.startedAt = startedAt;
          if (msg.progressPercent !== undefined) pendingJobUpdate.progressPercent = Number(msg.progressPercent);
          if (msg.toolUsed) pendingJobUpdate.toolUsed = String(msg.toolUsed);
          pendingJobUpdate.status = status;
          if (verdict !== undefined) pendingJobUpdate.verdict = verdict;
          if (attemptLogFile !== undefined) pendingJobUpdate.attemptLogFile = attemptLogFile;
          if (failureReason !== undefined) pendingJobUpdate.failureReason = failureReason;
          if (diagnosis !== undefined) pendingJobUpdate.diagnosis = diagnosis;
          if (postRestoreVerification !== undefined) pendingJobUpdate.postRestoreVerification = postRestoreVerification;
          if (aiBoardAnalysis !== undefined) pendingJobUpdate.aiBoardAnalysis = aiBoardAnalysis;
          pendingJobUpdate.updatedAt = ts;
          pendingJobUpdate.lines.push(line);
          if (pendingJobUpdate.lines.length > 300) {
            pendingJobUpdate.lines = pendingJobUpdate.lines.slice(-300);
          }
        }

        if (status === 'completed' || status === 'failed') {
          if (jobFlushTimer !== null) {
            window.clearTimeout(jobFlushTimer);
          }
          flushPendingJobUpdate();
          void fetchDbRecordsRef.current();
          void fetchDevicesRef.current();
          void fetchIpswStatusRef.current(undefined, false);
          const targetEcidLabel = msg.ecid ? String(msg.ecid) : 'Target Mac';
          if (verdict === 'passed') {
            showToastRef.current(
              'success',
              `VERDICT: PASSED — ${String(msg.message ?? 'Operation succeeded.')}`
            );
            invokeTauriCommand('send_native_notification', {
              title: 'DFU Restore Passed',
              body: `${targetEcidLabel} — ${String(msg.message ?? 'Operation completed cleanly.')}`,
            });
          } else if (verdict === 'failed') {
            showToastRef.current(
              'error',
              `VERDICT: FAILED — ${failureReason || String(msg.message ?? 'Operation failed.')}`
            );
            invokeTauriCommand('send_native_notification', {
              title: 'DFU Restore Failed',
              body: `${targetEcidLabel} — ${failureReason || String(msg.message ?? 'Operation failed.')}`,
            });
          }
        } else if (jobFlushTimer === null) {
          jobFlushTimer = window.setTimeout(flushPendingJobUpdate, 100);
        }
      }
    });

    openSocket('/ws/serial', (msg) => {
      if (msg.type === 'serial_line' || msg.type === 'serial_frame') {
        const frame: SerialLogFrame = {
          id: String(msg.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
          timestamp: String(msg.timestamp ?? new Date().toISOString()),
          source: (msg.source as SerialLogFrame['source']) ?? 'uart',
          line: String(msg.line ?? ''),
          severity: (msg.severity as SerialLogFrame['severity']) ?? 'info',
          matchedTags: Array.isArray(msg.matchedTags) ? (msg.matchedTags as string[]) : [],
          activeLogFile: (msg.activeLogFile as string | null) ?? null,
        };
        if (frame.activeLogFile) setActiveLogFile(frame.activeLogFile);
        pendingSerialBatch.push(frame);
        if (pendingSerialBatch.length > MAX_SERIAL_FRAMES) {
          pendingSerialBatch = pendingSerialBatch.slice(-MAX_SERIAL_FRAMES);
        }
        if (serialFlushTimer === null) {
          serialFlushTimer = window.setTimeout(flushPendingSerial, 120);
        }
      }
    });

    return () => {
      if (jobFlushTimer !== null) {
        window.clearTimeout(jobFlushTimer);
        jobFlushTimer = null;
      }
      if (serialFlushTimer !== null) {
        window.clearTimeout(serialFlushTimer);
        serialFlushTimer = null;
      }
      flushPendingJobUpdate();
      flushPendingSerial();
      alive = false;
      reconnectTimers.forEach((tid) => window.clearTimeout(tid));
      reconnectTimers.clear();
      activeSockets.forEach((s) => s.close());
      activeSockets.clear();
    };
  }, [bridgeOnline]);

  // Action Handlers
  const handleSaveSerial = async (ecid: string, serialNumber: string) => {
    if (previewMode && !bridgeOnline) {
      setDevices((prev) =>
        prev.map((d) =>
          d.ecid === ecid ? { ...d, serialNumber, serialSource: 'manual' } : d
        )
      );
      setDbRecords((prev) =>
        prev.map((r) => (r.ecid === ecid ? { ...r, serialNumber } : r))
      );
      setInfoPullState((prev) =>
        prev.report && prev.report.ecid === ecid
          ? {
              ...prev,
              report: {
                ...prev.report,
                serialNumber,
                serialSource: 'manual',
              },
            }
          : prev
      );
      showToast('success', `Serial ${serialNumber} saved manually (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      `/api/devices/${encodeURIComponent(ecid)}/serial`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialNumber }),
      },
      { actionLabel: 'Save serial number' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Failed to save hardware serial number.');
      return;
    }
    setInfoPullState((prev) =>
      prev.report && prev.report.ecid === ecid
        ? {
            ...prev,
            report: {
              ...prev.report,
              serialNumber,
              serialSource: 'manual',
            },
          }
        : prev
    );
    showToast('success', `Serial ${serialNumber} persisted for ECID ${ecid}.`);
    await Promise.all([fetchDevices(), fetchDbRecords()]);
  };

  const handleRunInfoPull = async (options: {
    ecid?: string;
    probes: Record<InfoPullProbeKey, boolean>;
    serialPort?: string;
    allowActiveSerialTx?: boolean;
  }) => {
    clearInfoPullTimers();

    const initialStages: InfoPullStageResult[] = [
      {
        id: 'dfu_recovery',
        label: 'USB DFU & Recovery',
        status: options.probes.dfu_recovery ? 'pending' : 'skipped',
        durationMs: 0,
        toolsChecked: ['irecovery', 'cfgutil'],
        fieldsFoundCount: 0,
        summary: options.probes.dfu_recovery ? 'Queued' : 'Disabled by user',
      },
      {
        id: 'normal_usb',
        label: 'Normal Mode & USB Bus',
        status: options.probes.normal_usb ? 'pending' : 'skipped',
        durationMs: 0,
        toolsChecked: ['ideviceinfo', 'system_profiler', 'ioreg'],
        fieldsFoundCount: 0,
        summary: options.probes.normal_usb ? 'Queued' : 'Disabled by user',
      },
      {
        id: 'serial_uart',
        label: 'USB-C Serial Console',
        status: options.probes.serial_uart ? 'pending' : 'skipped',
        durationMs: 0,
        toolsChecked: ['uart_buffer', 'pyserial'],
        fieldsFoundCount: 0,
        summary: options.probes.serial_uart ? 'Queued' : 'Disabled by user',
      },
      {
        id: 'ecid_cache',
        label: 'ECID Cache & Archive',
        status: options.probes.ecid_cache ? 'pending' : 'skipped',
        durationMs: 0,
        toolsChecked: ['device_db', 'session_log'],
        fieldsFoundCount: 0,
        summary: options.probes.ecid_cache ? 'Queued' : 'Disabled by user',
      },
    ];

    if (previewMode && !bridgeOnline) {
      const target =
        devices.find((d) => options.ecid && d.ecid === options.ecid) ??
        activeDevice ??
        createPreviewData().devices[0];
      const pullId = `preview-${Date.now().toString(36).slice(-6)}`;
      const startedAt = new Date().toISOString();
      const isT2 = target.requiredFirmwareKind === 'ibridge' || target.architecture === 'ibridge_t2';

      setInfoPullState({
        pullId,
        running: true,
        stages: initialStages,
        logs: [`[${startedAt}] [system] Starting 4-stage Hardware Info Pull (${pullId}) in Lab Preview...`],
        report: null,
        error: null,
      });

      const stagesWorking = initialStages.map((s) => ({ ...s }));
      const accumulatedLogs = [
        `[${startedAt}] [system] Starting 4-stage Hardware Info Pull (${pullId}) in Lab Preview...`,
      ];

      const scheduleStep = (delayMs: number, fn: () => void) => {
        const tid = window.setTimeout(fn, delayMs);
        infoPullTimersRef.current.push(tid);
      };

      scheduleStep(300, () => {
        const ts = new Date().toISOString();
        if (options.probes.dfu_recovery) {
          stagesWorking[0] = {
            ...stagesWorking[0],
            status: 'running',
            summary: 'Probing irecovery -q and cfgutil --format JSON list...',
          };
          accumulatedLogs.push(`[${ts}] [dfu_recovery] Running irecovery -q and cfgutil --format JSON list...`);
          setInfoPullState((p) => ({ ...p, stages: stagesWorking.map((s) => ({ ...s })), logs: [...accumulatedLogs] }));
        }
      });

      scheduleStep(750, () => {
        const ts = new Date().toISOString();
        if (options.probes.dfu_recovery) {
          stagesWorking[0] = {
            ...stagesWorking[0],
            status: 'completed',
            durationMs: 448,
            fieldsFoundCount: 9,
            summary: `Matched ${target.productType} (${target.chipId}) in ${target.mode} mode`,
          };
          accumulatedLogs.push(
            `[${ts}] [dfu_recovery] irecovery -q matched ECID=${target.ecid} CPID=${target.chipId} BDID=${target.boardId} MODE=${target.mode}`
          );
        }
        if (options.probes.normal_usb) {
          stagesWorking[1] = {
            ...stagesWorking[1],
            status: 'running',
            summary: 'Querying ideviceinfo, system_profiler SPUSBDataType & ioreg...',
          };
          accumulatedLogs.push(`[${ts}] [normal_usb] Querying usbmuxd (ideviceinfo) & system_profiler SPUSBDataType...`);
        }
        setInfoPullState((p) => ({ ...p, stages: stagesWorking.map((s) => ({ ...s })), logs: [...accumulatedLogs] }));
      });

      scheduleStep(1250, () => {
        const ts = new Date().toISOString();
        if (options.probes.normal_usb) {
          stagesWorking[1] = {
            ...stagesWorking[1],
            status: 'completed',
            durationMs: 492,
            fieldsFoundCount: target.mode === 'Normal' ? 6 : 3,
            summary:
              target.mode === 'Normal'
                ? 'Live Normal-mode serial & OS build extracted via ideviceinfo'
                : 'USB PID 0x1227 descriptor parsed (SecureROM omits USB serial in DFU)',
          };
          accumulatedLogs.push(
            `[${ts}] [normal_usb] system_profiler matched USB descriptor (${target.mode === 'DFU' ? '0x1227' : '0x1281'}) · location ${target.usbLocation}`
          );
        }
        if (options.probes.serial_uart) {
          stagesWorking[2] = {
            ...stagesWorking[2],
            status: 'running',
            summary: 'Scanning buffered UART frames & checking /dev/cu.debug-console...',
          };
          accumulatedLogs.push(`[${ts}] [serial_uart] Scanning buffered UART frames & checking /dev/cu.debug-console...`);
        }
        setInfoPullState((p) => ({ ...p, stages: stagesWorking.map((s) => ({ ...s })), logs: [...accumulatedLogs] }));
      });

      scheduleStep(1700, () => {
        const ts = new Date().toISOString();
        if (options.probes.serial_uart) {
          if (serialActive && target.serialNumber) {
            stagesWorking[2] = {
              ...stagesWorking[2],
              status: 'completed',
              durationMs: 412,
              fieldsFoundCount: 2,
              summary: `Extracted Serial ${target.serialNumber} from active UART stream`,
            };
            accumulatedLogs.push(`[${ts}] [serial_uart] Extracted Serial Number ${target.serialNumber} from live UART console.`);
          } else {
            stagesWorking[2] = {
              ...stagesWorking[2],
              status: 'skipped',
              durationMs: 390,
              fieldsFoundCount: 0,
              summary: 'No active USB-C serial console attached',
            };
            accumulatedLogs.push(`[${ts}] [serial_uart] No active /dev/cu.debug-console attached; skipping UART read.`);
          }
        }
        if (options.probes.ecid_cache) {
          stagesWorking[3] = {
            ...stagesWorking[3],
            status: 'running',
            summary: `Looking up cached ECID record for ${target.ecid}...`,
          };
          accumulatedLogs.push(`[${ts}] [ecid_cache] Looking up cached records for ECID ${target.ecid}...`);
        }
        setInfoPullState((p) => ({ ...p, stages: stagesWorking.map((s) => ({ ...s })), logs: [...accumulatedLogs] }));
      });

      scheduleStep(2150, () => {
        const completedAt = new Date().toISOString();
        const serialSource: DeviceInfoPullReport['serialSource'] =
          target.mode === 'Normal' && options.probes.normal_usb && target.serialNumber
            ? 'live_normal'
            : serialActive && options.probes.serial_uart && target.serialNumber
              ? 'live_serial'
              : options.probes.ecid_cache && target.serialNumber
                ? 'cached'
                : 'unavailable';
        const resolvedSerial = serialSource === 'unavailable' ? '' : target.serialNumber;

        if (options.probes.ecid_cache) {
          stagesWorking[3] = {
            ...stagesWorking[3],
            status: 'completed',
            durationMs: 380,
            fieldsFoundCount: resolvedSerial ? 1 : 0,
            summary:
              serialSource === 'cached'
                ? `Auto-filled cached serial (${resolvedSerial}) & archived snapshot`
                : 'Synced hardware snapshot to ECID session log',
          };
          accumulatedLogs.push(
            `[${completedAt}] [ecid_cache] Matched ECID record (${target.sessionCount} past sessions · SN: ${resolvedSerial || 'none'}).`
          );
        }

        const logFile = `ECID_${target.ecid.replace(/^0x/i, '')}_infopull.log`;
        accumulatedLogs.push(
          `[${completedAt}] [system] Hardware Info Pull complete for ${target.ecid} (SN: ${resolvedSerial || 'Not Exposed'} · source: ${serialSource}).`
        );

        const finalReport: DeviceInfoPullReport = {
          pullId,
          timestamp: completedAt,
          startedAt,
          detected: true,
          savedLogFile: logFile,
          ecid: target.ecid,
          ecidDecimal: target.ecidDecimal,
          udid: target.udid,
          serialNumber: resolvedSerial,
          serialSource,
          modelName: target.modelName,
          productType: target.productType,
          chipFamily: target.chipFamily ?? target.chipId,
          chipId: target.chipId,
          boardId: target.boardId,
          architecture: target.architecture ?? (isT2 ? 'ibridge_t2' : 'apple_silicon'),
          requiredFirmwareKind: target.requiredFirmwareKind ?? (isT2 ? 'ibridge' : 'universal_mac'),
          mode: target.mode,
          usbLocation: target.usbLocation,
          osVersion: target.mode === 'Normal' ? '15.3.2' : '',
          buildVersion: target.mode === 'Normal' ? '24D81' : '',
          bridgeOsVersion: isT2 ? '9.3.0 (22P3051)' : '',
          activationState: target.mode === 'Normal' ? 'Activated' : '',
          hardwarePlatform: isT2 ? 't8012' : 't6001',
          hardwareModel: isT2 ? 'J152fAP' : 'J316cAP',
          cpuArchitecture: 'arm64',
          deviceName: target.modelName,
          modelNumber: isT2 ? 'MVVK2' : 'MK1A3',
          regionInfo: 'LL/A',
          bootromRegisters: target.bootromRegisters ?? {},
          rawSources: [
            ...(options.probes.dfu_recovery ? ['irecovery -q (preview)', 'cfgutil list (preview)'] : []),
            ...(options.probes.normal_usb ? ['system_profiler SPUSBDataType (preview)'] : []),
            ...(options.probes.ecid_cache ? ['device_db'] : []),
          ],
          stages: stagesWorking.map((s) => ({ ...s })),
          logs: [...accumulatedLogs],
        };

        setInfoPullState({
          pullId,
          running: false,
          stages: finalReport.stages,
          logs: finalReport.logs,
          report: finalReport,
          error: null,
        });

        setDbRecords((prev) =>
          prev.map((rec) =>
            rec.ecid === target.ecid
              ? {
                  ...rec,
                  lastSeen: completedAt,
                  sessionCount: rec.sessionCount + 1,
                  activeSessionLogFile: logFile,
                  history: [
                    {
                      id: pullId,
                      attemptNumber: rec.history.length + 1,
                      timestamp: completedAt,
                      completedAt,
                      action: 'info_pull',
                      status: 'success',
                      outcome: 'passed',
                      summary: `Info Pull (${target.mode}): ${target.modelName} · SN: ${resolvedSerial || 'Not Exposed'} (${serialSource})`,
                      attemptLogFile: logFile,
                    },
                    ...rec.history,
                  ],
                }
              : rec
          )
        );
        showToast(
          'success',
          `Info Pull complete — ${target.modelName}${resolvedSerial ? ` · SN ${resolvedSerial}` : ''}.`
        );
      });
      return;
    }

    // Live local macOS bridge execution
    infoPullInFlightRef.current = true;
    setInfoPullState((prev) => ({
      pullId: null,
      running: true,
      stages: initialStages,
      logs: [`[${new Date().toISOString()}] [system] Dispatching 4-stage Hardware Info Pull to local macOS bridge...`],
      report: prev.report,
      error: null,
    }));

    try {
      const res = await safeBridgeFetch(
        '/api/device/pull-info',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ecid: options.ecid || null,
            probes: options.probes,
            serialPort: options.serialPort || null,
            allowActiveSerialTx: Boolean(options.allowActiveSerialTx),
          }),
        },
        { actionLabel: 'Pull Device Info' }
      );

      if (!res) {
        infoPullInFlightRef.current = false;
        setInfoPullState((prev) => ({
          ...prev,
          running: false,
          error: 'Local macOS bridge is unreachable. Launch ./setup_and_run.sh or enter Interactive Lab Preview.',
        }));
        return;
      }

      if (!res.ok) {
        infoPullInFlightRef.current = false;
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        const msg = err.detail ?? `Hardware Info Pull failed (HTTP ${res.status}).`;
        setInfoPullState((prev) => ({ ...prev, running: false, error: msg }));
        showToast('error', msg);
        return;
      }

      const report = (await res.json()) as DeviceInfoPullReport;
      infoPullInFlightRef.current = false;
      if (report.pullId) {
        settledPullIdsRef.current.add(report.pullId);
        if (settledPullIdsRef.current.size > 50) {
          const oldest = settledPullIdsRef.current.values().next().value;
          if (oldest) settledPullIdsRef.current.delete(oldest);
        }
      }
      setInfoPullState({
        pullId: report.pullId,
        running: false,
        stages: report.stages ?? [],
        logs: report.logs ?? [],
        report,
        error: null,
      });

      if (report.detected) {
        showToast(
          'success',
          `Pulled ${report.modelName} (${report.ecid})${report.serialNumber ? ` · SN ${report.serialNumber}` : ''}.`
        );
        await Promise.all([fetchDevices(), fetchDbRecords()]);
      } else {
        showToast('info', 'Diagnostic pull finished — no Apple device detected on USB-C.');
      }
    } finally {
      infoPullInFlightRef.current = false;
    }
  };

  const handleClearPullConsole = () => {
    setInfoPullState((prev) => ({ ...prev, logs: [], error: null }));
  };

  const handleSaveNotes = async (ecid: string, repairNotes: string) => {
    if (previewMode && !bridgeOnline) {
      setDevices((prev) =>
        prev.map((d) => (d.ecid === ecid ? { ...d, repairNotes } : d))
      );
      setDbRecords((prev) =>
        prev.map((r) => (r.ecid === ecid ? { ...r, repairNotes } : r))
      );
      showToast('success', 'Repair notes saved (Lab Preview).');
      return;
    }
    const res = await safeBridgeFetch(
      `/api/devices/${encodeURIComponent(ecid)}/notes`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repairNotes }),
      },
      { actionLabel: 'Save repair notes' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Failed to save repair notes.');
      return;
    }
    showToast('success', 'Technician repair notes persisted.');
    await Promise.all([fetchDevices(), fetchDbRecords()]);
  };

  const handleChangeEcidLogMode = async (mode: EcidLogMode) => {
    setEcidLogMode(mode);
    if (previewMode && !bridgeOnline) {
      showToast('info', `ECID log strategy set to ${mode === 'new_file' ? 'New File per Attempt' : 'Append'} (Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ecidLogMode: mode }),
      },
      { actionLabel: 'Update log mode' }
    );
    if (!res || !res.ok) return;
    showToast(
      'success',
      mode === 'new_file'
        ? 'Every DFU/Revive/Restore attempt will create a new timestamped .log file.'
        : 'ECID session logs set to append mode.'
    );
  };

  const handleCreateNewEcidLog = async (ecid: string) => {
    if (previewMode && !bridgeOnline) {
      showToast('success', `Rotated session log file for ${ecid} (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      `/api/devices/${encodeURIComponent(ecid)}/logs/new`,
      { method: 'POST' },
      { actionLabel: 'Rotate ECID log' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Could not rotate ECID session log.');
      return;
    }
    showToast('success', `New log file created for ${ecid}.`);
    await Promise.all([fetchDevices(), fetchDbRecords()]);
  };

  const handleTriggerDfu = async () => {
    if (activeDevice?.workflowProfile && !activeDevice.workflowProfile.supportedCommands.enterDfuVdm) {
      showToast(
        'error',
        activeDevice.workflowProfile.blockedCommandReasons.enterDfuVdm ||
          'USB-PD VDM DFU trigger is not supported for this target/host combination.'
      );
      return;
    }
    if (previewMode && !bridgeOnline) {
      const target = activeDevice ?? createPreviewData().devices[0];
      const nowIso = new Date().toISOString();
      setDevices((prev) =>
        prev.map((d) => (d.ecid === target.ecid ? { ...d, mode: 'DFU' } : d))
      );
      setActiveJob({
        jobId: `dfu-${Date.now().toString().slice(-4)}`,
        ecid: target.ecid,
        mode: 'dfu',
        stage: 'DFU Confirmed',
        progressPercent: 100,
        toolUsed: 'macvdmtool (Preview)',
        status: 'completed',
        verdict: 'passed',
        logs: [
          `[${nowIso}] [macvdmtool] Sent USB-PD VDM 'dfu' packet via AppleHPM`,
          `[${nowIso}] [irecovery] Target ${target.ecid} enumerated at USB 05AC:1227 (SecureROM DFU)`,
          `[${nowIso}] VERDICT: PASSED — Target confirmed in DFU Mode.`,
        ],
        startedAt: nowIso,
        updatedAt: nowIso,
      });
      showToast('success', `DFU Mode triggered for ${target.modelName} (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/device/enter-dfu',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice?.ecid ?? null,
          useElevation,
        }),
      },
      { actionLabel: 'Enter DFU Mode' }
    );
    if (!res) return;
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      detail?: string;
      verdict?: string;
      failureReason?: string;
      detectedDevice?: ConnectedDevice | null;
      firmwareAuto?: FirmwareAutoState | null;
    };
    if (!res.ok) {
      showToast('error', data.detail ?? 'DFU trigger failed.');
      return;
    }
    if (data.firmwareAuto) {
      setFirmwareAuto(data.firmwareAuto);
    }
    if (data.detectedDevice?.recommendedIpsw) {
      const targetKey = data.detectedDevice.ecid;
      if (!manualIpswByEcidRef.current[targetKey]) {
        setSelectedIpsw(data.detectedDevice.recommendedIpsw);
      }
    }
    if (data.verdict === 'failed') {
      showToast('error', data.failureReason ?? 'DFU Mode verification failed.');
    } else if (data.detectedDevice) {
      const chip = data.detectedDevice.chipFamily ?? data.detectedDevice.chipId;
      const fwNote = data.detectedDevice.recommendedIpsw
        ? `Auto-selected ${data.detectedDevice.recommendedIpsw}.`
        : 'Auto-searching & downloading latest signed firmware in background.';
      showToast('success', `DFU Verified (${chip}) — ${fwNote}`);
    } else {
      showToast('success', 'DFU VDM sent and target verified in DFU Mode.');
    }
    await Promise.all([
      fetchDevices(),
      fetchDbRecords(),
      fetchIpswStatus(
        data.detectedDevice?.productType ?? activeDevice?.productType,
        false,
        data.detectedDevice?.requiredFirmwareKind ?? activeDevice?.requiredFirmwareKind
      ),
    ]);
  };

  const handleRestartDevice = async () => {
    if (previewMode && !bridgeOnline) {
      const target = activeDevice ?? createPreviewData().devices[0];
      const nowIso = new Date().toISOString();
      setDevices((prev) =>
        prev.map((d) => (d.ecid === target.ecid ? { ...d, mode: 'Normal' } : d))
      );
      setActiveJob({
        jobId: `reboot-${Date.now().toString().slice(-4)}`,
        ecid: target.ecid,
        mode: 'dfu',
        stage: 'Restart Sent',
        progressPercent: 100,
        toolUsed: 'macvdmtool reboot (Preview)',
        status: 'completed',
        verdict: 'passed',
        logs: [
          `[${nowIso}] [macvdmtool] Sent USB-PD reset command to ${target.ecid}`,
          `[${nowIso}] [usb-enum] Target Mac restarted cleanly into Normal boot mode.`,
        ],
        startedAt: nowIso,
        updatedAt: nowIso,
      });
      showToast('success', `Restart command sent to ${target.modelName} (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/device/restart',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice?.ecid ?? null,
          useElevation,
        }),
      },
      { actionLabel: 'Restart target' }
    );
    if (!res) return;
    const data = (await res.json().catch(() => ({}))) as { detail?: string; message?: string };
    if (!res.ok) {
      showToast('error', data.detail ?? 'Failed to restart target device.');
      return;
    }
    showToast('success', data.message ?? 'Restart command sent to target Mac.');
    await Promise.all([fetchDevices(), fetchDbRecords()]);
  };

  const handleEnterRecovery = async () => {
    if (activeDevice?.workflowProfile && !activeDevice.workflowProfile.supportedCommands.enterRecovery) {
      showToast(
        'error',
        activeDevice.workflowProfile.blockedCommandReasons.enterRecovery ||
          'Enter Recovery Mode is not supported for this target architecture.'
      );
      return;
    }
    if (previewMode && !bridgeOnline) {
      const target = activeDevice ?? createPreviewData().devices[0];
      const nowIso = new Date().toISOString();
      setDevices((prev) =>
        prev.map((d) => (d.ecid === target.ecid ? { ...d, mode: 'Recovery' } : d))
      );
      setActiveJob({
        jobId: `rec-${Date.now().toString().slice(-4)}`,
        ecid: target.ecid,
        mode: 'dfu',
        stage: 'Recovery Mode Active (0x1281)',
        progressPercent: 100,
        toolUsed: 'ideviceenterrecovery (Preview)',
        status: 'completed',
        verdict: 'passed',
        logs: [
          `[${nowIso}] [ideviceenterrecovery] Sent Recovery Mode request to ${target.ecid}`,
          `[${nowIso}] [usb-enum] Target enumerated as Apple Recovery Mode (05AC:1281).`,
        ],
        startedAt: nowIso,
        updatedAt: nowIso,
      });
      showToast('success', `${target.modelName} switched to Recovery Mode (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/device/recovery',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice?.ecid ?? null,
          useElevation,
        }),
      },
      { actionLabel: 'Enter Recovery Mode' }
    );
    if (!res) return;
    const data = (await res.json().catch(() => ({}))) as { detail?: string; message?: string };
    if (!res.ok) {
      showToast('error', data.detail ?? 'Could not switch target into Recovery Mode.');
      return;
    }
    showToast('success', data.message ?? 'Target switched into Recovery Mode (0x1281).');
    await Promise.all([fetchDevices(), fetchDbRecords()]);
  };

  const handleExecuteRestore = async (mode: 'revive' | 'restore') => {
    if (!activeDevice) {
      showToast('error', 'Connect a target Apple device first.');
      return;
    }
    const cmdSupported =
      mode === 'revive'
        ? activeDevice.workflowProfile?.supportedCommands.revive !== false
        : activeDevice.workflowProfile?.supportedCommands.restore !== false;
    if (!cmdSupported) {
      showToast(
        'error',
        activeDevice.workflowProfile?.blockedCommandReasons[mode] ||
          `${mode === 'revive' ? 'Revive' : 'Erase & Restore'} is not supported for this device.`
      );
      return;
    }
    if (selectedIpsw && ipswStatus && !isIpswCompatibleWithDevice(selectedIpsw, ipswStatus, activeDevice)) {
      showToast(
        'error',
        `Cannot run ${mode}: "${selectedIpsw}" does not match ${activeDevice.workflowProfile?.firmwareClassLabel ?? activeDevice.requiredFirmwareKind}.`
      );
      return;
    }
    const effectiveIpsw = selectedIpsw || getPreferredIpswForDevice(ipswStatus, activeDevice) || 'AUTO';
    if (previewMode && !bridgeOnline) {
      clearPreviewRestoreTimers();
      const previewIpsw =
        effectiveIpsw !== 'AUTO'
          ? effectiveIpsw
          : activeDevice.requiredFirmwareKind === 'ibridge'
            ? 'iBridge2,1_9.3_22P3051_Restore.ipsw'
            : 'UniversalMac_15.3.2_24D81_Restore.ipsw';
      const label = mode === 'revive' ? 'Revive (Preserve Data)' : 'Erase & Restore';
      const jobId = `${mode}-${Date.now().toString().slice(-4)}`;
      const logFile = `ECID_${activeDevice.ecid.slice(-8)}_${mode}_preview.log`;
      const targetEcid = activeDevice.ecid;
      const chipLabel = activeDevice.chipFamily ?? activeDevice.chipId;
      const startedAt = new Date().toISOString();
      const isT2Target =
        activeDevice.workflowProfile?.profileId === 'intel_t2' ||
        activeDevice.requiredFirmwareKind === 'ibridge';
      const steps: Array<{
        stage: string;
        stageKey: RestoreJobState['stageKey'];
        pct: number;
        checkpointId: string;
        checkpointName: string;
        checkpointHardware: string;
        transitionState: string | null;
        attestationLevel?: string | null;
        line: string;
      }> = isT2Target
        ? [
            {
              stage: 'Recovery iBoot & Ramdisk',
              stageKey: 'ibec',
              pct: 24,
              checkpointId: '0x131A',
              checkpointName: 'SEND_IBEC',
              checkpointHardware: 'T2 USB / DRAM',
              transitionState: 'DFU (0x1227) → Recovery (0x1281)',
              line: `[AMPDevicesAgent] [0x131A] Uploaded signed iBEC & RestoreRamDisk to T2 SecureROM`,
            },
            {
              stage: 'NAND, SEP & MacEFI Prep',
              stageKey: 'sep',
              pct: 48,
              checkpointId: '0x60E',
              checkpointName: 'UPDATE_NAND_FIRMWARE',
              checkpointHardware: 'NAND / NVMe / PMU',
              transitionState: 'Recovery (0x1281) → RestoreOS',
              line: `[AMPDevicesAgent] [0x60E] Verified T2 NVMe NAND namespace & SEPOS enclave (${chipLabel})`,
            },
            {
              stage: 'bridgeOS System Volume',
              stageKey: 'filesystem',
              pct: 72,
              checkpointId: '0x666',
              checkpointName: 'FLASH_FILESYSTEM',
              checkpointHardware: 'NAND / APFS',
              transitionState: null,
              line: `[AMPDevicesAgent] [0x666] Streaming bridgeOS APFS image (${label}) to T2 system volume (100%)`,
            },
            {
              stage: 'Secure Enclave & MacEFI FW',
              stageKey: 'ibss',
              pct: 88,
              checkpointId: '0x603',
              checkpointName: 'FLASH_SE_FIRMWARE',
              checkpointHardware: 'SEP / MacEFI SPI',
              transitionState: null,
              line: `[AMPDevicesAgent] [0x603] Flashed Secure Enclave & x86 MacEFI SPI NOR firmware`,
            },
          ]
        : [
            {
              stage: 'mBoot & iBEC Chain',
              stageKey: 'ibec',
              pct: 20,
              checkpointId: '0x131A',
              checkpointName: 'SEND_IBEC',
              checkpointHardware: 'SoC / LPDDR5 / USB-PD',
              transitionState: 'DFU (0x1227) → Recovery (0x1281)',
              line: `[AMPDevicesAgent] [0x131A] Booted signed iBEC + RestoreRamDisk for ${chipLabel}`,
            },
            {
              stage: 'NAND, SEP & Coprocessors',
              stageKey: 'sep',
              pct: 40,
              checkpointId: '0x60E',
              checkpointName: 'UPDATE_NAND_FIRMWARE',
              checkpointHardware: 'NAND / SEP / ANS2 / PMU',
              transitionState: 'Recovery (0x1281) → RestoreOS',
              line: `[AMPDevicesAgent] [0x60E] Flashed ANS2 NAND, SEPOS, DCP, and USB-C PD Ace controllers`,
            },
            {
              stage: 'macOS APFS Volume (ASR)',
              stageKey: 'filesystem',
              pct: 64,
              checkpointId: '0x666',
              checkpointName: 'FLASH_FILESYSTEM',
              checkpointHardware: 'NVMe NAND / APFS',
              transitionState: null,
              line: `[AMPDevicesAgent] [0x666] Restoring macOS APFS system volume (${label}) via ASR stream`,
            },
            {
              stage: 'Cryptex & LocalPolicy',
              stageKey: 'cryptex',
              pct: 80,
              checkpointId: '0x6A6',
              checkpointName: 'INSTALL_CRYPTEX',
              checkpointHardware: 'APFS / SEP LocalPolicy',
              transitionState: null,
              line: `[AMPDevicesAgent] [0x6A6] Personalized Cryptex OS/App images & signed LocalPolicy`,
            },
            {
              stage: 'RecoveryOS & Attestation',
              stageKey: 'recoveryos',
              pct: 92,
              checkpointId: '0x6A5',
              checkpointName: 'SEAL_RECOVERYOS',
              checkpointHardware: 'Paired RecoveryOS / BootPolicy',
              transitionState: null,
              attestationLevel: 'Level 6 DFU Attestation Verified',
              line: `[AMPDevicesAgent] [0x6A5] Sealed Paired RecoveryOS & verified Level 6 DFU Attestation`,
            },
          ];

      setEraseModalOpen(false);
      setActiveJob({
        jobId,
        ecid: targetEcid,
        mode,
        stage: isT2Target ? 'DFU Handshake & TSS' : 'DFU & Dual-TSS Signing',
        stageKey: 'securerom',
        checkpointId: '0x1318',
        checkpointName: 'SEND_IBSS',
        checkpointHardware: isT2Target ? 'T2 SecureROM / USB-C' : 'SoC SecureROM / USB-C',
        transitionState: 'USB Bus Locked · DFU Handshake',
        attestationLevel: null,
        sleepAssertionActive: true,
        progressPercent: 10,
        toolUsed: 'cfgutil -v (Preview)',
        status: 'running',
        verdict: null,
        attemptLogFile: logFile,
        logs: [
          `[${startedAt}] [caffeinate] Acquired macOS PreventUserIdleSystemSleep assertion`,
          `[${startedAt}] [cfgutil] Auto-matched & loaded ./ipsw_cache/${previewIpsw}`,
        ],
        startedAt,
        updatedAt: startedAt,
      });

      steps.forEach((step, idx) => {
        const tid = window.setTimeout(() => {
          setActiveJob((prev) => {
            if (!prev || prev.jobId !== jobId || prev.status === 'failed') return prev;
            return {
              ...prev,
              stage: step.stage,
              stageKey: step.stageKey,
              checkpointId: step.checkpointId,
              checkpointName: step.checkpointName,
              checkpointHardware: step.checkpointHardware,
              transitionState: step.transitionState,
              attestationLevel: step.attestationLevel ?? prev.attestationLevel ?? null,
              sleepAssertionActive: true,
              progressPercent: step.pct,
              logs: [...prev.logs, `[${new Date().toISOString()}] ${step.line}`],
              updatedAt: new Date().toISOString(),
            };
          });
        }, (idx + 1) * 750);
        previewRestoreTimersRef.current.push(tid);
      });

      const doneTid = window.setTimeout(() => {
        setActiveJob((prev) => {
          if (!prev || prev.jobId !== jobId || prev.status === 'failed') return prev;
          return {
            ...prev,
            stage: isT2Target ? 'bridgeOS Sealed & Ready' : 'Sealed & Setup Assistant',
            stageKey: 'seal',
            checkpointId: '0x699',
            checkpointName: 'FINALIZE_SEAL',
            checkpointHardware: 'BootROM / APFS Seal',
            transitionState: null,
            attestationLevel: isT2Target ? null : 'Level 6 DFU Attestation Verified',
            sleepAssertionActive: false,
            progressPercent: 100,
            status: 'completed',
            verdict: 'passed',
            logs: [
              ...prev.logs,
              `[${new Date().toISOString()}] [0x699] Verified APFS seal and BootROM secure boot chain (0 errors)`,
              `[${new Date().toISOString()}] VERDICT: PASSED — ${label} completed cleanly.`,
            ],
            updatedAt: new Date().toISOString(),
          };
        });
        setDevices((prev) =>
          prev.map((d) =>
            d.ecid === targetEcid
              ? { ...d, mode: 'Normal', transitioning: false, transitionState: null }
              : d
          )
        );
        showToast('success', `${label} completed cleanly (Lab Preview).`);
        invokeTauriCommand('send_native_notification', {
          title: 'DFU Restore Passed (Preview)',
          body: `${activeDevice.modelName} (${targetEcid}) — ${label} completed cleanly.`,
        });
      }, (steps.length + 1) * 750);
      previewRestoreTimersRef.current.push(doneTid);
      return;
    }

    const res = await safeBridgeFetch(
      '/api/ipsw/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice.ecid,
          ipswFilename: effectiveIpsw,
          mode,
          confirmErase: mode === 'restore' ? 'RESTORE' : null,
          autoSelectLatest: true,
        }),
      },
      { actionLabel: mode === 'revive' ? 'Revive' : 'Erase & Restore' }
    );
    if (!res) return;
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      detail?: string;
      ipswFilename?: string;
      waitingForDownload?: boolean;
      autoCorrected?: string | null;
      attemptLogFile?: string;
    };
    if (!res.ok) {
      showToast('error', data.detail ?? `Failed to start ${mode}.`);
      return;
    }
    if (data.ipswFilename) {
      setSelectedIpsw(data.ipswFilename);
    }
    setEraseModalOpen(false);
    const label = mode === 'revive' ? 'Revive' : 'Erase & Restore';
    if (data.waitingForDownload) {
      showToast(
        'info',
        `${label} queued — finishing signed Apple download of ${data.ipswFilename ?? 'latest IPSW'} and flashing automatically.`
      );
    } else if (data.autoCorrected) {
      showToast('info', `${label} auto-switched to ${data.ipswFilename} for ${activeDevice.chipFamily ?? 'target'}.`);
    } else {
      showToast(
        'info',
        `Started ${label} with ${data.ipswFilename ?? effectiveIpsw} — logging to ${data.attemptLogFile ?? 'ECID session'}.`
      );
    }
  };

  const handleAbortJob = async () => {
    if (previewMode && !bridgeOnline) {
      clearPreviewRestoreTimers();
      setActiveJob((prev) =>
        prev
          ? {
              ...prev,
              status: 'failed',
              stage: 'Aborted',
              verdict: 'failed',
              failureReason: 'Aborted by technician.',
              updatedAt: new Date().toISOString(),
            }
          : null
      );
      showToast('info', 'Operation aborted (Lab Preview).');
      return;
    }
    const res = await safeBridgeFetch(
      '/api/jobs/abort',
      { method: 'POST' },
      { actionLabel: 'Abort job' }
    );
    if (res?.ok) {
      showToast('info', 'Sent abort signal to active restore process.');
    }
  };

  const handleDecodeDfuError = async (query: string): Promise<DfuErrorDiagnosis | null> => {
    const local = decodeDfuErrorLocally(query);
    if (local) return local;
    if (!bridgeOnline) return null;
    const res = await safeBridgeFetch(
      '/api/diagnostics/decode',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      },
      { silent: true }
    );
    if (!res || !res.ok) return null;
    const data = (await res.json().catch(() => ({ diagnosis: null }))) as {
      diagnosis: DfuErrorDiagnosis | null;
    };
    return data.diagnosis;
  };

  const handleCheckUpdates = async (identifier?: string) => {
    if (previewMode && !bridgeOnline) {
      showToast('info', 'Connect local macOS bridge to query Apple ipsw.me live catalog.');
      return;
    }
    if (!bridgeOnline) {
      showToast('error', `Local macOS bridge (${DISPLAY_BRIDGE_URL}) is offline. Run ./setup_and_run.sh on macOS.`);
      return;
    }
    setIsCheckingUpdates(true);
    try {
      const targetId =
        identifier ??
        (activeDevice?.productType && activeDevice.productType !== 'Unknown'
          ? activeDevice.productType
          : activeDevice?.fallbackApiIdentifier ?? 'MacBookAir10,1');
      // Derive firmwareKind from the explicitly requested identifier so checking iBridge never sends universal_mac (and vice versa)
      const inferredFromId = identifier ? inferFirmwareKind('', identifier) : 'other';
      const targetKind =
        inferredFromId !== 'other' ? inferredFromId : activeDevice?.requiredFirmwareKind;
      await fetchIpswStatus(targetId, true, targetKind);
      showToast('info', `Checked Apple signed firmware catalog for ${targetId}.`);
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleDownloadLatest = async () => {
    if (!ipswStatus?.remoteLatest) return;
    if (previewMode && !bridgeOnline) {
      showToast('info', 'Live Apple CDN downloads require the local macOS bridge.');
      return;
    }
    const r = ipswStatus.remoteLatest;
    const res = await safeBridgeFetch(
      '/api/ipsw/download',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: r.identifier,
          url: r.url,
          version: r.version,
          buildId: r.buildId,
          sha1: r.sha1,
          purgeOldBuilds: true,
        }),
      },
      { actionLabel: 'IPSW download' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Failed to start IPSW download.');
      return;
    }
    showToast('info', `Downloading ${r.identifier} v${r.version} (${r.buildId}) to ./ipsw_cache...`);
  };

  const handleUploadIpsw = async (file: File) => {
    if (previewMode && !bridgeOnline) {
      showToast('info', 'Connect local macOS bridge to import .ipsw archives to disk.');
      return;
    }
    const form = new FormData();
    form.append('file', file);
    const res = await safeBridgeFetch(
      '/api/ipsw/upload',
      { method: 'POST', body: form },
      { actionLabel: 'Import IPSW' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', `Failed to import ${file.name}.`);
      return;
    }
    showToast('success', `Imported ${file.name} into ./ipsw_cache (SHA-1 verified).`);
    await fetchIpswStatus(undefined, false);
  };

  const handleDeleteIpsw = async (filename: string) => {
    // Clear any manual selection pointing to the deleted file
    for (const [k, v] of Object.entries(manualIpswByEcidRef.current)) {
      if (v === filename) delete manualIpswByEcidRef.current[k];
    }

    if (previewMode && !bridgeOnline) {
      setIpswStatus((prev) => {
        if (!prev) return prev;
        const remaining = prev.files.filter((f) => f.filename !== filename);
        const remainingMatching = prev.matchingFiles.filter((f) => f.filename !== filename);
        const ibridges = remaining.filter(
          (f) => (f.firmwareKind ?? inferFirmwareKind(f.filename, f.identifier)) === 'ibridge'
        );
        const macs = remaining.filter(
          (f) => (f.firmwareKind ?? inferFirmwareKind(f.filename, f.identifier)) === 'universal_mac'
        );
        return {
          ...prev,
          files: remaining,
          matchingFiles: remainingMatching,
          ibridgeCount: ibridges.length,
          universalMacCount: macs.length,
          latestIbridge: ibridges[0] ?? null,
          latestUniversalMac: macs[0] ?? null,
        };
      });
      if (selectedIpsw === filename) setSelectedIpsw('');
      showToast('info', `Removed ${filename} from cache (Lab Preview).`);
      return;
    }
    const res = await safeBridgeFetch(
      `/api/ipsw/${encodeURIComponent(filename)}`,
      { method: 'DELETE' },
      { actionLabel: 'Delete IPSW' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', `Failed to delete ${filename}.`);
      return;
    }
    if (selectedIpsw === filename) setSelectedIpsw('');
    showToast('info', `Removed ${filename} from local IPSW cache.`);
    await fetchIpswStatus(undefined, false);
  };

  const handlePinIpsw = async (filename: string, pinned: boolean) => {
    if (previewMode && !bridgeOnline) {
      setIpswStatus((prev) => {
        if (!prev) return prev;
        const nextFiles = prev.files.map((f) =>
          f.filename === filename ? { ...f, pinned } : f
        );
        const nextPinned = nextFiles.filter((f) => f.pinned).map((f) => f.filename);
        return {
          ...prev,
          files: nextFiles,
          matchingFiles: prev.matchingFiles.map((f) =>
            f.filename === filename ? { ...f, pinned } : f
          ),
          settings: prev.settings
            ? { ...prev.settings, pinnedIpswFiles: nextPinned }
            : prev.settings,
        };
      });
      showToast(
        'info',
        `${pinned ? 'Pinned' : 'Unpinned'} ${filename} (Lab Preview).`
      );
      return;
    }
    const res = await safeBridgeFetch(
      '/api/ipsw/pin',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, pinned }),
      },
      { actionLabel: pinned ? 'Pin IPSW' : 'Unpin IPSW' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', `Failed to ${pinned ? 'pin' : 'unpin'} ${filename}.`);
      return;
    }
    showToast(
      'success',
      pinned
        ? `Pinned ${filename} — protected from automatic build pruning.`
        : `Unpinned ${filename}.`
    );
    await fetchIpswStatus(activeDevice?.productType, false, activeDevice?.requiredFirmwareKind);
  };

  const handlePullSystemIpsw = async (sourcePaths?: string[], mode: 'link' | 'copy' = 'link') => {
    if (previewMode && !bridgeOnline) {
      showToast('success', 'All discovered macOS/iBridge IPSWs are already linked (Lab Preview).');
      return;
    }
    setIsPullingSystem(true);
    try {
      const res = await safeBridgeFetch(
        '/api/ipsw/pull-system',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sourcePaths, mode, deepMacScan: true }),
        },
        { actionLabel: 'Pull system IPSW' }
      );
      if (!res) return;
      if (!res.ok) {
        showToast('error', 'Failed to pull system IPSW files.');
        return;
      }
      const data = (await res.json()) as {
        pulledCount: number;
        scan: SystemIpswScanResponse;
      };
      setSystemScan(data.scan);
      showToast('success', `Cached ${data.pulledCount} firmware archive(s) into ./ipsw_cache.`);
      await fetchIpswStatus(undefined, false);
    } finally {
      setIsPullingSystem(false);
    }
  };

  const handleAddCustomFolder = async (folderPath: string) => {
    if (previewMode && !bridgeOnline) {
      setSystemScan((prev) => {
        if (!prev) return prev;
        const nextFolders = Array.from(new Set([...(prev.settings.customFolders ?? []), folderPath]));
        return {
          ...prev,
          settings: { ...prev.settings, customFolders: nextFolders },
        };
      });
      showToast('info', `Added ${folderPath} (Lab Preview).`);
      return;
    }
    const existing = systemScan?.settings?.customFolders ?? [];
    const next = Array.from(new Set([...existing, folderPath]));
    const res = await safeBridgeFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customFolders: next }),
      },
      { actionLabel: 'Add custom folder' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Failed to add custom folder.');
      return;
    }
    showToast('success', `Added ${folderPath} — scanning for IPSWs...`);
    await fetchSystemScan();
  };

  const handleRemoveCustomFolder = async (folderPath: string) => {
    if (previewMode && !bridgeOnline) {
      setSystemScan((prev) => {
        if (!prev) return prev;
        const nextFolders = (prev.settings.customFolders ?? []).filter((f) => f !== folderPath);
        return {
          ...prev,
          settings: { ...prev.settings, customFolders: nextFolders },
        };
      });
      showToast('info', `Removed custom folder ${folderPath} (Lab Preview).`);
      return;
    }
    const existing = systemScan?.settings?.customFolders ?? [];
    const next = existing.filter((f) => f !== folderPath);
    const res = await safeBridgeFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customFolders: next }),
      },
      { actionLabel: 'Remove custom folder' }
    );
    if (!res) return;
    if (!res.ok) {
      showToast('error', 'Failed to remove custom folder.');
      return;
    }
    showToast('info', `Removed ${folderPath} from custom IPSW scan folders.`);
    await fetchSystemScan();
  };

  const handleUpdateAutoSetting = async (
    key: 'autoPullSystemIpsw' | 'autoDownloadMissingIpsw' | 'autoUpdateFirmware',
    value: boolean
  ) => {
    if (previewMode && !bridgeOnline) {
      setIpswStatus((prev) =>
        prev
          ? {
              ...prev,
              settings: {
                customFolders: prev.settings?.customFolders ?? [],
                autoPullSystemIpsw: prev.settings?.autoPullSystemIpsw ?? true,
                autoDownloadMissingIpsw: prev.settings?.autoDownloadMissingIpsw ?? true,
                autoUpdateFirmware: prev.settings?.autoUpdateFirmware ?? false,
                ecidLogMode: prev.settings?.ecidLogMode ?? ecidLogMode,
                pinnedIpswFiles: prev.settings?.pinnedIpswFiles ?? [],
                [key]: value,
              },
            }
          : prev
      );
      setSystemScan((prev) =>
        prev
          ? {
              ...prev,
              settings: {
                ...prev.settings,
                [key]: value,
              },
            }
          : prev
      );
      showToast('info', `Updated ${key} (${value ? 'ON' : 'OFF'}) in Lab Preview.`);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: value }),
      },
      { actionLabel: 'Update firmware automation' }
    );
    if (!res || !res.ok) return;
    showToast('success', 'Firmware automation preference saved.');
    await fetchIpswStatus(activeDevice?.productType, false, activeDevice?.requiredFirmwareKind);
  };

  const handleAutoResolveIpsw = async () => {
    if (previewMode && !bridgeOnline) {
      const best = getPreferredIpswForDevice(ipswStatus, activeDevice);
      if (best) {
        setSelectedIpsw(best);
        showToast('success', `Auto-selected ${best} for ${activeDevice?.modelName ?? 'target'}.`);
      }
      return;
    }
    setIsAutoResolving(true);
    try {
      const targetId =
        activeDevice?.productType &&
        activeDevice.productType !== 'Unknown' &&
        activeDevice.productType !== 'Apple Silicon / T2 Target'
          ? activeDevice.productType
          : activeDevice?.fallbackApiIdentifier ?? 'MacBookAir10,1';
      const res = await safeBridgeFetch(
        '/api/ipsw/auto-resolve',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: targetId,
            firmwareKind: activeDevice?.requiredFirmwareKind ?? null,
            autoDownload: true,
          }),
        },
        { actionLabel: 'Auto-resolve IPSW' }
      );
      if (!res) return;
      const data = (await res.json().catch(() => ({}))) as {
        resolution?: string;
        message?: string;
        entry?: { filename: string };
        selectedFile?: { filename: string };
        filename?: string;
      };
      const resolvedName = data.entry?.filename ?? data.selectedFile?.filename ?? data.filename;
      if (resolvedName) {
        setSelectedIpsw(resolvedName);
      }
      showToast(res.ok ? 'success' : 'error', data.message ?? 'Auto-resolve completed.');
      await Promise.all([
        fetchIpswStatus(targetId, false, activeDevice?.requiredFirmwareKind),
        fetchSystemScan(),
      ]);
    } finally {
      setIsAutoResolving(false);
    }
  };

  const handleStartSerial = async (mode: SerialCaptureMode, port?: string) => {
    const capKey = mode === 'idevicesyslog' ? 'idevicesyslog' : 'uart1v2Serial';
    if (activeDevice?.workflowProfile && !activeDevice.workflowProfile.supportedCommands[capKey]) {
      showToast(
        'error',
        activeDevice.workflowProfile.blockedCommandReasons[capKey] ||
          `${mode === 'idevicesyslog' ? 'idevicesyslog' : '1.2V USB-C UART serial'} is not supported for this target/host.`
      );
      return;
    }
    if (previewMode && !bridgeOnline) {
      setSerialActive(true);
      const previewPortMap: Record<SerialCaptureMode, string> = {
        usbc_dfu_stream: 'usb-c:dfu-log-stream (Cable Only)',
        usbc_port_watch: 'usb-c:port-ncm-watch (Cable Only)',
        ibridge_tail_stream: 'usb-c:ibridge-tail (Cable Only)',
        iboot_usb_console: 'usb-c:iboot-irecovery (Cable Only)',
        attach: port || '/dev/cu.debug-console (Lab Preview)',
        reboot_serial: port || '/dev/cu.debug-console (Lab Preview)',
        idevicesyslog: 'usbmuxd:idevicesyslog (Lab Preview)',
      };
      setSerialPort(previewPortMap[mode] || port || 'usb-c:dfu-log-stream');
      setSerialFrames((prev) => [
        ...prev,
        {
          id: `sys-${Date.now()}`,
          timestamp: new Date().toISOString(),
          source: 'system',
          line: `Started ${mode} (${previewPortMap[mode]}) — Lab Preview`,
          severity: 'info',
          matchedTags: [],
        },
      ]);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/serial/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          port: port || null,
          baudrate: serialBaudrate,
          ecid: activeDevice?.ecid ?? null,
          serialNumber: activeDevice?.serialNumber ?? null,
          useElevation,
        }),
      },
      { actionLabel: 'Start serial stream' }
    );
    if (!res) return;
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { detail?: string };
      showToast('error', err.detail ?? 'Failed to start serial stream.');
      return;
    }
    setSerialActive(true);
    await fetchSerialPortsAndLogs();
  };

  const handleStopSerial = async () => {
    if (previewMode && !bridgeOnline) {
      setSerialActive(false);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/serial/stop',
      { method: 'POST' },
      { actionLabel: 'Stop serial stream' }
    );
    if (!res) return;
    setSerialActive(false);
    await fetchSerialPortsAndLogs();
  };

  const handleSendSerial = async (command: string) => {
    if (previewMode && !bridgeOnline) {
      const now = new Date().toISOString();
      setSerialFrames((prev) => [
        ...prev,
        {
          id: `tx-${Date.now()}`,
          timestamp: now,
          source: 'system',
          line: `TX> ${command}`,
          severity: 'info',
          matchedTags: [],
        },
        {
          id: `rx-${Date.now() + 1}`,
          timestamp: now,
          source: 'uart',
          line: `[iBoot-sh] ${command}: OK (simulated loopback)`,
          severity: 'info',
          matchedTags: ['iBoot'],
        },
      ]);
      return;
    }
    const res = await safeBridgeFetch(
      '/api/serial/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, appendNewline: true }),
      },
      { actionLabel: 'Send UART command' }
    );
    if (!res) return;
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { detail?: string };
      showToast('error', err.detail ?? 'Failed to send UART command.');
    }
  };

  const navItems: Array<{
    id: WorkbenchPage;
    label: string;
    glassIcon: GlassIconName;
    meta?: string;
  }> = [
    {
      id: 'active-target',
      label: 'Active USB Target',
      glassIcon: 'usb-target',
      meta: activeDevice ? activeDevice.mode : undefined,
    },
    {
      id: 'info-puller',
      label: 'Info Puller',
      glassIcon: 'info-puller',
      meta: infoPullState.running
        ? 'PULL'
        : infoPullState.report?.detected
          ? 'OK'
          : undefined,
    },
    {
      id: 'dfu-restore',
      label: 'DFU & Firmware Restore',
      glassIcon: 'dfu-restore',
      meta: activeJob?.status === 'running' ? `${activeJob.progressPercent}%` : undefined,
    },
    {
      id: 'ipsw-manager',
      label: 'Local IPSW Manager',
      glassIcon: 'ipsw-manager',
      meta: ipswStatus ? String(ipswStatus.files.length) : undefined,
    },
    {
      id: 'serial-console',
      label: 'USB-C Serial Console',
      glassIcon: 'serial-console',
      meta: serialActive ? 'LIVE' : undefined,
    },
    {
      id: 'ecid-sessions',
      label: 'ECID Sessions & Logs',
      glassIcon: 'ecid-sessions',
      meta: dbRecords.length > 0 ? String(dbRecords.length) : undefined,
    },
    {
      id: 'ai-brain',
      label: 'Offline AI Brain',
      glassIcon: 'ai-brain',
      meta: 'LOCAL',
    },
    {
      id: 'dfu-guide',
      label: 'DFU Port & Cable Guide',
      glassIcon: 'dfu-guide',
    },
  ];

  const showSetupOverlay = !bridgeOnline && !overlayDismissed && !previewMode;
  const authToken = getAuthToken();

  const handleOpenServiceReport = useCallback(
    async (ecid: string) => {
      if (!ecid) return;
      if (previewMode && !bridgeOnline) {
        const dev =
          enrichedDevices.find((d) => d.ecid === ecid) ??
          activeDevice;
        const rec = dbRecords.find((r) => r.ecid === ecid);
        const title = escapeHtml(dev?.modelName ?? rec?.modelName ?? 'Apple Mac Target');
        const safeEcid = escapeHtml(ecid);
        const safeSerial = escapeHtml(dev?.serialNumber ?? rec?.serialNumber ?? 'Unavailable');
        const safeChip = escapeHtml(dev?.chipFamily ?? dev?.chipId ?? rec?.chipId ?? 'Unknown');
        const safeBoard = escapeHtml(dev?.boardConfig ?? dev?.boardId ?? 'Unknown');
        const safeNotes = escapeHtml(dev?.repairNotes ?? rec?.repairNotes ?? 'No technician notes recorded.');
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>Bench Service Report — ${safeEcid}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:780px;margin:32px auto;padding:0 20px;color:#0f172a}h1{font-size:20px;margin:0 0 4px}p.sub{color:#475569;font-size:12px;margin:0 0 20px}table{width:100%;border-collapse:collapse;margin-bottom:20px;font-size:13px}td{padding:8px 10px;border-bottom:1px solid #e2e8f0}td.k{font-weight:600;color:#334155;width:190px}pre{background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:6px;white-space:pre-wrap;font-size:12px}@media print{button{display:none}}</style></head><body><button onclick="window.print()" style="float:right;padding:6px 12px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer">Print / Save PDF</button><h1>AppleDFU Workbench — Service Report (Lab Preview)</h1><p class="sub">Generated ${escapeHtml(new Date().toLocaleString())}</p><table><tr><td class="k">Model</td><td>${title}</td></tr><tr><td class="k">ECID</td><td><code>${safeEcid}</code></td></tr><tr><td class="k">Serial Number</td><td><code>${safeSerial}</code></td></tr><tr><td class="k">Silicon / Chip</td><td>${safeChip}</td></tr><tr><td class="k">Board Config</td><td><code>${safeBoard}</code></td></tr><tr><td class="k">Last Restore Verdict</td><td>${escapeHtml(activeJob?.verdict ?? rec?.lastSessionStatus ?? 'Preview Ready')}</td></tr></table><h3>Technician Notes</h3><pre>${safeNotes}</pre></body></html>`;
        const win = window.open('', '_blank', 'noopener,noreferrer');
        if (win) {
          win.document.open();
          win.document.write(html);
          win.document.close();
        } else {
          showToast('error', 'Pop-up blocked — allow new windows to print the Service Report.');
        }
        return;
      }

      const res = await safeBridgeFetch(
        `/api/devices/${encodeURIComponent(ecid)}/service-report`,
        undefined,
        { actionLabel: 'Service report' }
      );
      if (!res || !res.ok) {
        showToast('error', `Unable to generate service report for ${ecid}.`);
        return;
      }
      const html = await res.text();
      const win = window.open('', '_blank', 'noopener,noreferrer');
      if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
      } else {
        showToast('error', 'Pop-up blocked — allow new windows to print the Service Report.');
      }
    },
    [previewMode, bridgeOnline, enrichedDevices, activeDevice, dbRecords, activeJob?.verdict, safeBridgeFetch, showToast]
  );

  const handleAnalyzeDroppedPanic = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        setActivePage('info-puller');
        if (previewMode && !bridgeOnline) {
          const decoded = decodeDfuErrorLocally(text);
          if (decoded) {
            showToast(
              'info',
              `${file.name}: Matched ${decoded.code} (${decoded.title}) — ${decoded.rootCause}`
            );
          } else {
            showToast(
              'info',
              `Loaded ${file.name} in Lab Preview — connect local macOS bridge for full kernel panic signature analysis.`
            );
          }
          return;
        }
        const res = await safeBridgeFetch(
          '/api/diagnostics/panic-analyze',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
          },
          { actionLabel: 'Panic log analysis' }
        );
        if (!res || !res.ok) {
          showToast('error', `Failed to analyze panic log ${file.name}.`);
          return;
        }
        const report = (await res.json()) as PanicAnalysisReport;
        if (report.matched && report.findings.length > 0) {
          const top = report.findings[0];
          showToast(
            top.severity === 'critical' || top.severity === 'high' ? 'error' : 'info',
            `Panic Analyzer (${file.name}): [${top.subsystem}] ${top.title} — ${top.likelyCause}`
          );
        } else {
          showToast(
            'info',
            report.summary || `Analyzed ${file.name} — no known Apple hardware panic signature matched.`
          );
        }
      } catch {
        showToast('error', `Could not read dropped file ${file.name}.`);
      }
    },
    [previewMode, bridgeOnline, safeBridgeFetch, showToast]
  );

  // Global macOS Keyboard Shortcuts (⌘K, ⌘1-7, ⌘R, ⌘.) + Tauri Native Menu Events
  const fetchDevicesActionRef = useRef(fetchDevices);
  useEffect(() => {
    fetchDevicesActionRef.current = fetchDevices;
  }, [fetchDevices]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      // ⌘K — Always toggle Spotlight Command Palette
      if (key === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }

      // ⌘. — Always open Abort Confirm Dialog when a restore job is running
      if (e.key === '.' && !e.shiftKey && !e.altKey) {
        if (activeJobRef.current?.status === 'running') {
          e.preventDefault();
          setAbortConfirmOpen(true);
        }
        return;
      }

      if (isEditable) return;

      // ⌘1 .. ⌘7 — Switch Workbench tabs
      if (!e.shiftKey && !e.altKey && e.key >= '1' && e.key <= '7') {
        const idx = Number(e.key) - 1;
        if (VALID_PAGES[idx]) {
          e.preventDefault();
          setActivePage(VALID_PAGES[idx]);
        }
        return;
      }

      // ⌘R — Rescan USB targets (guarded during active restore)
      if (key === 'r' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (activeJobRef.current?.status === 'running') {
          showToastRef.current(
            'info',
            'USB Bus Locked — polling paused while active DFU restore is running.'
          );
        } else {
          void fetchDevicesActionRef.current();
          showToastRef.current('info', 'Rescanning Apple USB DFU targets...');
        }
      }
    };

    const onMenuPalette = () => setCommandPaletteOpen((open) => !open);
    const onMenuRefresh = () => {
      if (activeJobRef.current?.status === 'running') {
        showToastRef.current(
          'info',
          'USB Bus Locked — polling paused while active DFU restore is running.'
        );
      } else {
        void fetchDevicesActionRef.current();
        showToastRef.current('info', 'Rescanning Apple USB DFU targets...');
      }
    };
    const onMenuAbort = () => {
      if (activeJobRef.current?.status === 'running') {
        setAbortConfirmOpen(true);
      }
    };
    const onQuitBlocked = (ev: Event) => {
      const detail = (ev as CustomEvent<{ label?: string }>).detail;
      const lbl = detail?.label ? ` (${detail.label})` : '';
      showToastRef.current(
        'error',
        `Quit blocked while firmware flash is active${lbl}. Wait for completion or click Abort Operation first.`
      );
      setActivePage('dfu-restore');
    };
    const onMenuNavigate = (ev: Event) => {
      const detail = String((ev as CustomEvent<string>).detail ?? '').trim();
      const mapped = NAV_EVENT_MAP[detail];
      if (mapped) {
        setActivePage(mapped);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('appledfu:command-palette', onMenuPalette);
    window.addEventListener('appledfu:refresh-usb', onMenuRefresh);
    window.addEventListener('appledfu:abort-job', onMenuAbort);
    window.addEventListener('appledfu:navigate', onMenuNavigate);
    window.addEventListener('appledfu:quit-blocked', onQuitBlocked);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('appledfu:command-palette', onMenuPalette);
      window.removeEventListener('appledfu:refresh-usb', onMenuRefresh);
      window.removeEventListener('appledfu:abort-job', onMenuAbort);
      window.removeEventListener('appledfu:navigate', onMenuNavigate);
      window.removeEventListener('appledfu:quit-blocked', onQuitBlocked);
    };
  }, []);

  // Global Drag-and-Drop for .ipsw archives and .ips / .panic / .log kernel panic files
  const handleUploadIpswRef = useRef(handleUploadIpsw);
  useEffect(() => {
    handleUploadIpswRef.current = handleUploadIpsw;
  });

  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const detectHint = (e: DragEvent): 'ipsw' | 'panic' | 'mixed' => {
      const items = Array.from(e.dataTransfer?.items ?? []);
      const files = Array.from(e.dataTransfer?.files ?? []);
      const names = files.map((f) => f.name.toLowerCase());
      if (names.length > 0) {
        const hasIpsw = names.some((n) => n.endsWith('.ipsw'));
        const hasPanic = names.some((n) => /\.(ips|panic|log|txt)$/.test(n));
        if (hasIpsw && !hasPanic) return 'ipsw';
        if (hasPanic && !hasIpsw) return 'panic';
      } else if (items.length > 0) {
        return 'mixed';
      }
      return 'mixed';
    };

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragFileHint(detectHint(e));
      setDragOverlayActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDragOverlayActive(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragOverlayActive(false);
      const droppedFiles = Array.from(e.dataTransfer?.files ?? []);
      if (droppedFiles.length === 0) return;

      let handledAny = false;
      for (const file of droppedFiles) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.ipsw')) {
          handledAny = true;
          setActivePage('ipsw-manager');
          void handleUploadIpswRef.current(file);
        } else if (/\.(ips|panic|log|txt)$/.test(lower)) {
          handledAny = true;
          void handleAnalyzeDroppedPanic(file);
        }
      }
      if (!handledAny) {
        showToastRef.current(
          'info',
          'Drop a .ipsw firmware archive to import, or a .ips / .panic / .log file to run the Panic Analyzer.'
        );
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleAnalyzeDroppedPanic]);

  const showActiveJobBanner = isJobRunning && activePage !== 'dfu-restore';
  const showDownloadBanner = !showActiveJobBanner && isBgDownloading && activePage !== 'ipsw-manager';

  const activeJobElapsedSec = useMemo(() => {
    if (!activeJob || activeJob.status !== 'running') return 0;
    const startMs = activeJob.startedAt ? Date.parse(activeJob.startedAt) : Date.parse(activeJob.updatedAt);
    if (!Number.isFinite(startMs)) return 0;
    return Math.max(0, Math.floor((elapsedNowMs - startMs) / 1000));
  }, [activeJob, elapsedNowMs]);

  const bgDownloadElapsedSec = useMemo(() => {
    if (!isBgDownloading || downloadStartedAtRef.current === null) return 0;
    return Math.max(0, Math.floor((elapsedNowMs - downloadStartedAtRef.current) / 1000));
  }, [isBgDownloading, elapsedNowMs]);

  return (
    <div className="min-h-screen bg-transparent text-[var(--wb-text)] flex">
      {/* Sidebar Navigation (Desktop) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-[var(--wb-border)] bg-[var(--wb-sidebar)] transition-colors duration-200">
        <div className="flex items-center gap-3 border-b border-[var(--wb-border)] px-4 py-3.5">
          <AppGlassLogo size="md" />
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-[var(--wb-text)] truncate">
              AppleDFU Workbench
            </div>
            <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
              BootROM · VDM · UART
            </div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3.5 space-y-1">
          {navItems.map((item) => {
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors duration-150 ${
                  active
                    ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border-strong)] shadow-xs'
                    : 'text-[var(--wb-text-secondary)] border border-transparent hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <GlassWorkbenchIcon name={item.glassIcon} active={active} size="sm" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.meta && (
                  <span
                    className={`font-mono text-[10px] font-semibold tabular-nums shrink-0 ${
                      item.meta === 'DFU'
                        ? 'text-amber-400'
                        : item.meta === 'LIVE' || item.meta === 'OK'
                          ? 'text-emerald-400'
                          : item.meta === 'PULL'
                            ? 'text-sky-400'
                            : 'text-[var(--wb-text-muted)]'
                    }`}
                  >
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Permissions, App Updates & Bridge Summary */}
        <div className="border-t border-[var(--wb-border)] p-3.5 space-y-2.5">
          {/* One-Time macOS Permissions Status */}
          {bridgeOnline && (
            <button
              type="button"
              onClick={() => {
                setPermBlocking(false);
                setPermModalOpen(true);
                void fetchPermissions(false);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-2 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] transition-colors"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <GlassWorkbenchIcon
                  name="permissions"
                  active={permReport?.requiredReady !== false}
                  size="xs"
                />
                <span className="truncate">macOS Permissions</span>
              </span>
              <span
                className={`font-mono text-[10px] font-semibold shrink-0 ${
                  permReport?.requiredReady !== false
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }`}
              >
                {permReport
                  ? permReport.requiredReady
                    ? 'READY'
                    : 'SETUP'
                  : '...'}
              </span>
            </button>
          )}

          {/* App Updates & Built-In Helper Tools */}
          <button
            type="button"
            onClick={() => setUpdateModalOpen(true)}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-2 text-xs font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] transition-colors"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <GlassWorkbenchIcon name="updates" size="xs" />
              <span className="truncate">
                {IS_DESKTOP_APP ? 'Helper Tools & Updates' : 'Updates & macOS App'}
              </span>
            </span>
            <span className="font-mono text-[10px] text-[var(--wb-text-muted)] tabular-nums shrink-0">
              v{APP_VERSION}
            </span>
          </button>

          {/* Engine / Bridge Connection Summary */}
          <div className="space-y-2 border-t border-[var(--wb-border)] pt-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--wb-text-muted)]">
                {IS_DESKTOP_APP ? 'Built-In Engine' : 'Hardware Bridge'}
              </span>
              <span
                className={`font-mono font-semibold ${
                  bridgeOnline
                    ? 'text-emerald-400'
                    : previewMode
                      ? 'text-sky-400'
                      : 'text-amber-400'
                }`}
              >
                {bridgeOnline
                  ? IS_DESKTOP_APP
                    ? 'READY'
                    : 'ONLINE'
                  : previewMode
                    ? 'PREVIEW'
                    : IS_DESKTOP_APP
                      ? 'STARTING'
                      : 'OFFLINE'}
              </span>
            </div>
            {!IS_DESKTOP_APP && (
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                {DISPLAY_BRIDGE_URL}
              </div>
            )}
            {!bridgeOnline && (
              <button
                type="button"
                onClick={() => {
                  setOverlayDismissed(false);
                  void probeBridge();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] transition-colors"
              >
                <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                <span>{IS_DESKTOP_APP ? 'Reconnect Engine' : 'Connect Local Bridge'}</span>
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Mobile Nav Drawer (Full Feature Parity with Desktop Sidebar) */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-72 bg-[var(--wb-sidebar)] border-r border-[var(--wb-border)] flex flex-col animate-modal-enter">
            <div className="flex items-center justify-between border-b border-[var(--wb-border)] px-4 py-3.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <AppGlassLogo size="sm" />
                <span className="text-sm font-semibold text-[var(--wb-text)] truncate">
                  AppleDFU Workbench
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                aria-label="Close navigation"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.map((item) => {
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActivePage(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                      active
                        ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border-strong)]'
                        : 'border border-transparent text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <GlassWorkbenchIcon name={item.glassIcon} active={active} size="sm" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.meta && (
                      <span
                        className={`font-mono text-[10px] font-semibold tabular-nums shrink-0 ${
                          item.meta === 'DFU'
                            ? 'text-amber-400'
                            : item.meta === 'LIVE' || item.meta === 'OK'
                              ? 'text-emerald-400'
                              : item.meta === 'PULL'
                                ? 'text-sky-400'
                                : 'text-[var(--wb-text-muted)]'
                        }`}
                      >
                        {item.meta}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-[var(--wb-border)] p-3 space-y-2.5">
              {bridgeOnline && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    setPermBlocking(false);
                    setPermModalOpen(true);
                    void fetchPermissions(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-2 text-xs font-medium text-[var(--wb-text-secondary)]"
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <GlassWorkbenchIcon
                      name="permissions"
                      active={permReport?.requiredReady !== false}
                      size="xs"
                    />
                    <span className="truncate">macOS Permissions</span>
                  </span>
                  <span
                    className={`font-mono text-[10px] font-semibold shrink-0 ${
                      permReport?.requiredReady !== false
                        ? 'text-emerald-400'
                        : 'text-amber-400'
                    }`}
                  >
                    {permReport ? (permReport.requiredReady ? 'READY' : 'SETUP') : '...'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  setUpdateModalOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-2 text-xs font-medium text-[var(--wb-text-secondary)]"
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <GlassWorkbenchIcon name="updates" size="xs" />
                  <span className="truncate">
                    {IS_DESKTOP_APP ? 'Helper Tools & Updates' : 'Updates & macOS App'}
                  </span>
                </span>
                <span className="font-mono text-[10px] shrink-0">v{APP_VERSION}</span>
              </button>

              <div className="space-y-1.5 border-t border-[var(--wb-border)] pt-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[var(--wb-text-muted)]">
                    {IS_DESKTOP_APP ? 'Built-In Engine' : 'Hardware Bridge'}
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      bridgeOnline
                        ? 'text-emerald-400'
                        : previewMode
                          ? 'text-sky-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {bridgeOnline
                      ? IS_DESKTOP_APP
                        ? 'READY'
                        : 'ONLINE'
                      : previewMode
                        ? 'PREVIEW'
                        : IS_DESKTOP_APP
                          ? 'STARTING'
                          : 'OFFLINE'}
                  </span>
                </div>
                {!bridgeOnline && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      setOverlayDismissed(false);
                      void probeBridge();
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)]"
                  >
                    <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                    <span>{IS_DESKTOP_APP ? 'Reconnect Engine' : 'Connect Local Bridge'}</span>
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Sticky Dark Liquid Glass Top Header */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-[var(--wb-border)] px-4 sm:px-6 h-14">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 font-mono text-xs truncate">
              <span className="text-[var(--wb-text-muted)] hidden sm:inline">Target:</span>
              <span className="text-[var(--wb-text)] font-medium truncate">
                {activeDevice
                  ? `${activeDevice.modelName} (${activeDevice.ecid})`
                  : 'No USB Target Connected'}
              </span>
              {activeDevice?.workflowProfile && activeDevice.workflowProfile.profileId !== 'unknown' && (
                <span
                  className={`hidden md:inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold shrink-0 ${
                    activeDevice.workflowProfile.profileId === 'intel_t2'
                      ? 'border-amber-400/35 bg-amber-500/12 text-amber-300'
                      : activeDevice.workflowProfile.profileId === 'apple_silicon'
                        ? 'border-sky-400/35 bg-sky-500/12 text-sky-300'
                        : 'border-indigo-400/35 bg-indigo-500/12 text-indigo-300'
                  }`}
                >
                  {activeDevice.workflowProfile.shortBadge}
                </span>
              )}
              {activeDevice && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span
                    className={
                      activeDevice.mode === 'DFU'
                        ? 'text-amber-400 font-semibold'
                        : 'text-emerald-400 font-semibold'
                    }
                  >
                    {activeDevice.mode}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hostSleepLockActive && (
              <span
                title="macOS caffeinate sleep assertion active — host idle sleep prevented during DFU restore"
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-300"
              >
                <Lock className="h-3 w-3 text-emerald-400" />
                <span>Sleep Lock</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              title="Open Command Palette, DFU Error & Checkpoint Decoder (⌘K)"
              className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1 text-xs text-[var(--wb-text-secondary)] hover:border-white/25 hover:bg-white/[0.08] hover:text-slate-100 transition-colors"
            >
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <span className="hidden sm:inline">Search / Decode</span>
              <kbd className="rounded border border-white/15 bg-black/35 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                ⌘K
              </kbd>
            </button>
            {previewMode && !bridgeOnline && (
              <button
                type="button"
                onClick={() => {
                  resetPreviewArtifacts();
                  setPreviewMode(false);
                  setOverlayDismissed(false);
                  void probeBridge();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/20 whitespace-nowrap"
              >
                <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                <span>Lab Preview · Connect Local Bridge</span>
              </button>
            )}
            {bridgeOnline && health && (
              <span className="hidden xl:inline font-mono text-xs text-[var(--wb-text-muted)]">
                {health.platform} ({health.arch}) · {health.demoMode ? 'Simulated Bridge' : 'Native USB'}
              </span>
            )}
          </div>
        </header>

        {/* Multi-Target Bench Strip (when 2+ Macs are connected simultaneously) */}
        {enrichedDevices.length >= 2 && (
          <div className="border-b border-white/10 bg-[#070b16]/85 backdrop-blur-md px-4 sm:px-6 py-2">
            <div className="mx-auto max-w-6xl flex items-center gap-2 overflow-x-auto no-scrollbar">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400 shrink-0 pr-1">
                <Usb className="h-3.5 w-3.5 text-sky-400" />
                <span>Bench ({enrichedDevices.length})</span>
              </span>
              {enrichedDevices.map((dev) => {
                const isSelected = activeDevice?.ecid === dev.ecid;
                const isT2 = dev.workflowProfile?.profileId === 'intel_t2';
                const isDeviceRestoring = isJobRunning && activeJob?.ecid === dev.ecid;
                const shortEcid =
                  dev.ecid.length > 10
                    ? `${dev.ecid.slice(0, 4)}…${dev.ecid.slice(-4)}`
                    : dev.ecid;
                const chipTag = isT2
                  ? 'T2'
                  : dev.chipFamily?.replace(/^Apple\s+/i, '') || 'Silicon';
                return (
                  <button
                    key={dev.ecid}
                    type="button"
                    onClick={() => setSelectedEcid(dev.ecid)}
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs transition-all shrink-0 ${
                      isSelected
                        ? isT2
                          ? 'border-amber-400/50 bg-amber-500/15 text-amber-100 shadow-[0_0_16px_rgba(245,158,11,0.16)]'
                          : 'border-sky-400/50 bg-sky-500/15 text-sky-100 shadow-[0_0_16px_rgba(56,189,248,0.16)]'
                        : 'border-white/10 bg-white/[0.03] text-slate-300 hover:border-white/25 hover:bg-white/[0.07]'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isDeviceRestoring
                          ? 'bg-emerald-400 animate-pulse'
                          : isT2
                            ? 'bg-amber-400'
                            : 'bg-sky-400'
                      }`}
                    />
                    <span className="font-semibold">{chipTag}</span>
                    <span className="text-slate-500">·</span>
                    <span
                      className={`font-mono text-[11px] font-medium ${
                        dev.mode === 'DFU'
                          ? 'text-amber-300'
                          : dev.mode === 'Recovery' || dev.transitioning
                            ? 'text-sky-300'
                            : 'text-emerald-300'
                      }`}
                    >
                      {dev.transitioning ? 'Transitioning' : dev.mode}
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-[11px] text-slate-400">{shortEcid}</span>
                    {isDeviceRestoring && activeJob && (
                      <span className="rounded-full bg-emerald-500/20 border border-emerald-400/35 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-emerald-300 tabular-nums">
                        {activeJob.progressPercent}%
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Persistent Global Active-Job / Background-Download Mini-Banner */}
        {showActiveJobBanner && activeJob && (
          <div className="border-b border-amber-400/25 bg-amber-500/10 backdrop-blur-md px-4 sm:px-6 py-2">
            <div className="mx-auto max-w-6xl flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <Activity className="h-3.5 w-3.5 text-amber-400 animate-pulse shrink-0" />
                <span className="font-semibold text-[var(--wb-text)] truncate">
                  {activeJob.mode === 'restore'
                    ? 'Erase & Restore'
                    : activeJob.mode === 'revive'
                      ? 'Revive'
                      : activeJob.mode.toUpperCase()}
                  : {activeJob.stage}
                </span>
                <span className="font-mono font-semibold tabular-nums text-amber-300 shrink-0">
                  {activeJob.progressPercent}%
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--wb-text-muted)] shrink-0">
                  {formatElapsed(activeJobElapsedSec)}
                </span>
                <div className="hidden sm:block h-1.5 w-28 overflow-hidden rounded-full bg-[var(--wb-border)] shrink-0">
                  <div
                    className="h-full bg-amber-500 transition-all duration-300"
                    style={{ width: `${activeJob.progressPercent}%` }}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActivePage('dfu-restore')}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]"
                >
                  <span>View Job</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setAbortConfirmOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/12 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>Abort</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {showDownloadBanner && effectiveFirmwareAuto && (
          <div className="border-b border-sky-400/25 bg-sky-500/10 backdrop-blur-md px-4 sm:px-6 py-2">
            <div className="mx-auto max-w-6xl flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <Download className="h-3.5 w-3.5 text-sky-400 animate-pulse shrink-0" />
                <span className="font-semibold text-[var(--wb-text)] truncate">
                  Downloading IPSW:{' '}
                  {effectiveFirmwareAuto.selectedFilename ?? effectiveFirmwareAuto.message}
                </span>
                <span className="font-mono font-semibold tabular-nums text-sky-300 shrink-0">
                  {Math.round(effectiveFirmwareAuto.downloadProgress ?? 0)}%
                </span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--wb-text-muted)] shrink-0">
                  {formatElapsed(bgDownloadElapsedSec)}
                </span>
                <div className="hidden sm:block h-1.5 w-28 overflow-hidden rounded-full bg-[var(--wb-border)] shrink-0">
                  <div
                    className="h-full bg-blue-500 transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.max(0, Math.round(effectiveFirmwareAuto.downloadProgress ?? 0)))}%`,
                    }}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActivePage('ipsw-manager')}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] shrink-0"
              >
                <span>View Job</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}

        {/* Stacked Notification Queue (up to 3 concurrent; errors stay 12s) */}
        {toasts.length > 0 && (
          <div className="px-4 sm:px-8 pt-4 space-y-2" aria-live="polite">
            {toasts.map((t) => (
              <div
                key={t.id}
                role={t.tone === 'error' ? 'alert' : 'status'}
                className={`animate-modal-enter flex items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-xs ${
                  t.tone === 'success'
                    ? 'wb-glass-surface border-emerald-400/35 bg-emerald-500/12 text-emerald-200'
                    : t.tone === 'error'
                      ? 'wb-glass-surface border-red-400/35 bg-red-500/12 text-red-200'
                      : 'wb-glass-surface border-sky-400/35 bg-sky-500/12 text-sky-200'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {t.tone === 'success' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span className="break-words">{t.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
                  className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)] shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Dedicated Single-Focus Page Viewport */}
        <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-8 py-6">
          <div key={activePage} className="animate-page-enter">
            {activePage === 'active-target' && (
              <ActiveUsbTargetPage
                health={health}
                bridgeOnline={bridgeOnline}
                previewMode={previewMode}
                devices={enrichedDevices}
                activeDevice={activeDevice}
                onSelectDevice={setSelectedEcid}
                onSaveSerial={handleSaveSerial}
                onSaveNotes={handleSaveNotes}
                ecidLogMode={ecidLogMode}
                onChangeEcidLogMode={handleChangeEcidLogMode}
                onCreateNewEcidLog={handleCreateNewEcidLog}
                onNavigate={setActivePage}
                onRefreshDevices={fetchDevices}
                activeJob={activeJob}
                apiBaseUrl={API_BASE}
                authToken={authToken}
                serialActive={serialActive}
                serialPort={serialPort}
              />
            )}

            <Suspense
              fallback={
                <div className="wb-card p-8 flex items-center justify-center gap-2 text-xs font-mono text-[var(--wb-text-muted)]">
                  <span>Loading workbench module...</span>
                </div>
              }
            >
            {activePage === 'info-puller' && (
              <InfoPullerPage
                health={health}
                activeDevice={activeDevice}
                devices={enrichedDevices}
                availablePorts={availablePorts}
                onRefreshSerialPorts={fetchSerialPortsAndLogs}
                onSelectDevice={setSelectedEcid}
                pullState={infoPullState}
                onRunInfoPull={handleRunInfoPull}
                onClearPullConsole={handleClearPullConsole}
                onSaveSerial={handleSaveSerial}
                onNavigate={setActivePage}
                previewMode={previewMode}
              />
            )}

            {activePage === 'dfu-restore' && (
              <DfuRestorePage
                health={health}
                activeDevice={activeDevice}
                devices={enrichedDevices}
                onSelectDevice={setSelectedEcid}
                ipswStatus={ipswStatus}
                firmwareAuto={effectiveFirmwareAuto}
                selectedIpsw={selectedIpsw}
                onSelectIpsw={handleSelectIpsw}
                useElevation={useElevation}
                onToggleElevation={setUseElevation}
                onTriggerDfu={handleTriggerDfu}
                onRestartDevice={handleRestartDevice}
                onEnterRecovery={handleEnterRecovery}
                onStartRevive={() => handleExecuteRestore('revive')}
                onRequestEraseRestore={() => setEraseModalOpen(true)}
                onAbortJob={handleAbortJob}
                onAutoResolveIpsw={handleAutoResolveIpsw}
                onSaveSerial={handleSaveSerial}
                onRefreshDevices={fetchDevices}
                onDecodeDfuError={handleDecodeDfuError}
                isAutoResolving={isAutoResolving}
                activeJob={activeJob}
                serialFrames={serialFrames}
                apiBaseUrl={API_BASE}
                authToken={authToken}
                previewMode={previewMode}
                onNavigate={setActivePage}
                preflightNonce={preflightNonce}
                onOpenServiceReport={handleOpenServiceReport}
                onOpenAiAnalysis={(analysis, logText) => {
                  setAiBrainSeedAnalysis(analysis);
                  if (logText) setAiBrainSeedLog(logText);
                  setActivePage('ai-brain');
                }}
              />
            )}

            {activePage === 'ipsw-manager' && (
              <IpswManagerPage
                activeDevice={activeDevice}
                ipswStatus={ipswStatus}
                firmwareAuto={effectiveFirmwareAuto}
                systemScan={systemScan}
                selectedIpsw={selectedIpsw}
                onSelectIpsw={handleSelectIpsw}
                onCheckUpdates={handleCheckUpdates}
                onDownloadLatest={handleDownloadLatest}
                onUploadIpsw={handleUploadIpsw}
                onDeleteIpsw={handleDeleteIpsw}
                onPinIpsw={handlePinIpsw}
                onScanSystem={fetchSystemScan}
                onPullSystemIpsw={handlePullSystemIpsw}
                onAddCustomFolder={handleAddCustomFolder}
                onRemoveCustomFolder={handleRemoveCustomFolder}
                onAutoResolve={handleAutoResolveIpsw}
                onUpdateAutoSetting={handleUpdateAutoSetting}
                isCheckingUpdates={isCheckingUpdates}
                isScanningSystem={isScanningSystem}
                isPullingSystem={isPullingSystem}
                isAutoResolving={isAutoResolving}
                activeJob={activeJob}
                apiBaseUrl={API_BASE}
                authToken={authToken}
                onNavigate={setActivePage}
              />
            )}

            {activePage === 'serial-console' && (
              <SerialConsolePanel
                frames={serialFrames}
                serialActive={serialActive}
                serialPort={serialPort}
                availablePorts={availablePorts}
                portDetails={portDetails}
                activeLogFile={activeLogFile}
                savedLogs={savedSerialLogs}
                activeDevice={activeDevice}
                useElevation={useElevation}
                baudrate={serialBaudrate}
                onChangeBaudrate={setSerialBaudrate}
                onStartSerial={handleStartSerial}
                onStopSerial={handleStopSerial}
                onSendSerial={handleSendSerial}
                onRefreshPorts={fetchSerialPortsAndLogs}
                onClearConsole={() => setSerialFrames([])}
                apiBaseUrl={API_BASE}
                authToken={authToken}
                previewMode={previewMode}
                onSendToAiBrain={(capturedLog) => {
                  setAiBrainSeedLog(capturedLog);
                  setAiBrainSeedAnalysis(null);
                  setActivePage('ai-brain');
                }}
              />
            )}

            {activePage === 'ecid-sessions' && (
              <RepairLogbookView
                records={dbRecords}
                activeEcid={activeDevice?.ecid ?? null}
                onRefresh={fetchDbRecords}
                onSaveNotes={handleSaveNotes}
                ecidLogMode={ecidLogMode}
                onChangeEcidLogMode={handleChangeEcidLogMode}
                onCreateNewEcidLog={handleCreateNewEcidLog}
                apiBaseUrl={API_BASE}
                authToken={authToken}
                previewMode={previewMode}
              />
            )}

            {activePage === 'ai-brain' && (
              <OfflineAiBrainPage
                apiBaseUrl={API_BASE}
                authToken={authToken}
                activeDevice={activeDevice}
                restoreJob={activeJob}
                initialAnalysis={aiBrainSeedAnalysis}
                initialLogText={aiBrainSeedLog}
                previewMode={previewMode}
                onNavigate={setActivePage}
              />
            )}

            {activePage === 'dfu-guide' && (
              <DfuPortGuideView
                activeDevice={activeDevice}
                isDesktopApp={IS_DESKTOP_APP}
              />
            )}
            </Suspense>
          </div>
        </main>
      </div>

      {/* Modals */}
      {showSetupOverlay && (
        <BridgeSetupOverlay
          apiBaseUrl={DISPLAY_BRIDGE_URL}
          lastError={lastBridgeError}
          isProbing={isProbing}
          isDesktopApp={IS_DESKTOP_APP}
          onRetry={() => void probeBridge()}
          onEnterPreview={enterPreviewMode}
          onDismiss={() => setOverlayDismissed(true)}
        />
      )}

      <EraseConfirmModal
        open={eraseModalOpen}
        device={activeDevice}
        ipswFilename={selectedIpsw || 'AUTO (Latest Signed Architecture-Matched IPSW)'}
        onCancel={() => setEraseModalOpen(false)}
        onConfirm={() => handleExecuteRestore('restore')}
      />

      <AppUpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        apiBase={API_BASE}
        authToken={authToken}
        bridgeOnline={bridgeOnline}
        isDesktopApp={IS_DESKTOP_APP}
        onToolsUpdated={() => {
          void probeBridge();
          void fetchPermissions(false);
        }}
      />

      <PermissionGateModal
        open={permModalOpen}
        blocking={permBlocking}
        report={permReport}
        isChecking={permChecking}
        isGranting={permGranting}
        grantLogs={permGrantLogs}
        errorMessage={permError}
        onGrantAll={handleGrantAllPermissions}
        onRecheck={() => fetchPermissions(false)}
        onOpenSettings={handleOpenPermissionSettings}
        onClose={() => {
          setPermBlocking(false);
          setPermModalOpen(false);
        }}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        devices={enrichedDevices}
        dbRecords={dbRecords}
        activeDevice={activeDevice}
        isJobRunning={isJobRunning}
        onSelectDevice={(ecid) => {
          setSelectedEcid(ecid);
          setActivePage('dfu-restore');
        }}
        onNavigate={(page) => setActivePage(page)}
        onRefreshUsb={() => {
          if (isJobRunning) {
            showToast('info', 'USB Bus Locked — polling paused while active DFU restore is running.');
          } else {
            void fetchDevices();
            showToast('info', 'Rescanning Apple USB DFU targets...');
          }
        }}
        onRunPreflight={() => {
          setActivePage('dfu-restore');
          setPreflightNonce((n) => n + 1);
        }}
        onOpenServiceReport={(ecid) => void handleOpenServiceReport(ecid)}
        onOpenUpdates={() => setUpdateModalOpen(true)}
        onOpenPermissions={
          bridgeOnline
            ? () => {
                setPermBlocking(false);
                setPermModalOpen(true);
                void fetchPermissions(false);
              }
            : undefined
        }
        onRequestAbortJob={() => {
          if (isJobRunning) {
            setAbortConfirmOpen(true);
          }
        }}
        onSelectPortSpec={(spec) => {
          setActivePage('dfu-guide');
          showToast(
            'info',
            `${spec.family}: DFU Port → ${spec.dfuPortLocation}${spec.warningNote ? ` (${spec.warningNote})` : ''}`
          );
        }}
      />

      <ConfirmDialog
        open={abortConfirmOpen}
        tone="danger"
        title="Abort Active DFU Restore?"
        description="Interrupting an active DFU Revive or Erase & Restore mid-stream can leave NAND, SEP, or bridgeOS firmware in an incomplete state and require a fresh DFU Erase & Restore. Are you sure you want to send SIGTERM to the restore process?"
        confirmLabel="Abort Restore"
        cancelLabel="Keep Running"
        onCancel={() => setAbortConfirmOpen(false)}
        onConfirm={async () => {
          setAbortConfirmOpen(false);
          await handleAbortJob();
        }}
      />

      {/* Global Drag-and-Drop Overlay (.ipsw Firmware Import / .ips & .panic Analyzer) */}
      {dragOverlayActive && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#050810]/85 backdrop-blur-xl p-6 pointer-events-none"
          aria-live="assertive"
        >
          <div className="max-w-lg w-full rounded-2xl border-2 border-dashed border-sky-400/60 bg-white/[0.04] p-8 text-center shadow-[0_24px_80px_rgba(0,0,0,0.65)] space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-sky-400/40 bg-sky-500/15 text-sky-300">
              {dragFileHint === 'panic' ? (
                <FileText className="h-7 w-7" />
              ) : dragFileHint === 'ipsw' ? (
                <Upload className="h-7 w-7" />
              ) : (
                <Cpu className="h-7 w-7" />
              )}
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold tracking-tight text-slate-100">
                {dragFileHint === 'ipsw'
                  ? 'Drop IPSW Archive to Import'
                  : dragFileHint === 'panic'
                    ? 'Drop macOS Kernel Panic Log to Analyze'
                    : 'Drop .ipsw Firmware or .ips / .panic Log'}
              </h2>
              <p className="text-xs leading-relaxed text-slate-300">
                <span className="font-mono text-sky-300">.ipsw</span> files import directly into{' '}
                <span className="font-mono">./ipsw_cache</span> with SHA-1 verification.{' '}
                <span className="font-mono text-amber-300">.ips / .panic / .log</span> files run through
                the Apple Silicon &amp; Intel T2 Hardware Panic Analyzer.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
