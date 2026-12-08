import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Menu,
  Moon,
  RefreshCw,
  Sun,
  X,
} from 'lucide-react';
import type {
  BridgeHealth,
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
  PermissionDiagnosticReport,
  RestoreJobState,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
  SystemIpswScanResponse,
  WorkbenchPage,
  WorkbenchTheme,
} from './types';
import {
  PREVIEW_DEVICES,
  PREVIEW_IPSW_STATUS,
  PREVIEW_SERIAL_FRAMES,
  PREVIEW_SYSTEM_SCAN,
  decodeDfuErrorLocally,
} from './data/dfuPorts';
import { BridgeSetupOverlay } from './components/BridgeSetupOverlay';
import { ActiveUsbTargetPage } from './components/ActiveUsbTargetPage';
import { InfoPullerPage } from './components/InfoPullerPage';
import { DfuRestorePage } from './components/DfuRestorePage';
import { IpswManagerPage } from './components/IpswManagerPage';
import { SerialConsolePanel } from './components/SerialConsolePanel';
import { RepairLogbookView } from './components/RepairLogbookView';
import { DfuPortGuideView } from './components/DfuPortGuideView';
import { EraseConfirmModal } from './components/EraseConfirmModal';
import { APP_VERSION, AppUpdateModal } from './components/AppUpdateModal';
import { PermissionGateModal } from './components/PermissionGateModal';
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

const MAX_SERIAL_FRAMES = 2500;

interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'error';
  text: string;
}

function getPreferredIpswForDevice(
  status: IpswStatusResponse | null,
  device: ConnectedDevice | null
): string {
  if (!status || status.files.length === 0) return '';
  if (!device) return status.files[0]?.filename ?? '';

  if (
    device.recommendedIpsw &&
    status.files.some((f) => f.filename === device.recommendedIpsw)
  ) {
    return device.recommendedIpsw;
  }

  const reqKind = device.requiredFirmwareKind;
  if (reqKind === 'ibridge' || reqKind === 'universal_mac') {
    const strictMatch = status.files.find((f) => {
      const low = f.filename.toLowerCase();
      const k =
        f.firmwareKind ??
        (low.includes('ibridge')
          ? 'ibridge'
          : low.includes('universalmac')
            ? 'universal_mac'
            : 'other');
      return k === reqKind;
    });
    // NEVER silently fall back to an incompatible architecture's IPSW!
    return strictMatch?.filename ?? '';
  }

  return status.matchingFiles[0]?.filename ?? '';
}

export function App() {
  const [activePage, setActivePage] = useState<WorkbenchPage>('active-target');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<WorkbenchTheme>(() => {
    if (typeof window === 'undefined') return 'glass-light';
    try {
      const saved = window.localStorage.getItem('appledfu_theme');
      if (saved === 'glass-light' || saved === 'glass-dark' || saved === 'light' || saved === 'dark') {
        return saved;
      }
      return 'glass-light';
    } catch {
      return 'glass-light';
    }
  });
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const isDarkTheme = theme === 'dark' || theme === 'glass-dark';
  const isGlassTheme = theme === 'glass-light' || theme === 'glass-dark';

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', isDarkTheme);
    document.documentElement.classList.toggle('wb-glass', isGlassTheme);
    try {
      window.localStorage.setItem('appledfu_theme', theme);
    } catch {
      // Ignore storage errors in sandboxed iframes
    }
  }, [theme, isDarkTheme, isGlassTheme]);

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
  const [activeLogFile, setActiveLogFile] = useState<string | null>(null);
  const [savedSerialLogs, setSavedSerialLogs] = useState<SavedSerialLogFile[]>([]);

  const [infoPullState, setInfoPullState] = useState<InfoPullLiveState>({
    pullId: null,
    running: false,
    stages: [],
    logs: [],
    report: null,
    error: null,
  });
  const infoPullTimersRef = useRef<number[]>([]);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoScanTriggeredRef = useRef(false);

  useEffect(() => {
    return () => {
      infoPullTimersRef.current.forEach((id) => window.clearTimeout(id));
      infoPullTimersRef.current = [];
    };
  }, []);

  const showToast = useCallback(
    (tone: ToastMessage['tone'], text: string) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ id: String(Date.now()), tone, text });
      toastTimerRef.current = window.setTimeout(() => setToast(null), 5000);
    },
    []
  );

  const activeDevice = useMemo(() => {
    if (devices.length === 0) return null;
    if (selectedEcid) {
      const found = devices.find((d) => d.ecid === selectedEcid);
      if (found) return found;
    }
    return devices[0];
  }, [devices, selectedEcid]);

  // Enter Interactive Lab Preview Mode when user clicks it while local bridge is offline
  const enterPreviewMode = useCallback(() => {
    setPreviewMode(true);
    setOverlayDismissed(true);
    setDevices(PREVIEW_DEVICES);
    setSelectedEcid(PREVIEW_DEVICES[0].ecid);
    setIpswStatus(PREVIEW_IPSW_STATUS);
    setSystemScan(PREVIEW_SYSTEM_SCAN);
    setSelectedIpsw(PREVIEW_DEVICES[0].recommendedIpsw ?? '');
    setSerialFrames(PREVIEW_SERIAL_FRAMES);
    setAvailablePorts(['/dev/cu.debug-console (Lab Preview)']);
    setDbRecords(
      PREVIEW_DEVICES.map((d) => ({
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
  }, [showToast]);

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
        return await fetch(`${API_BASE}${path}`, init);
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

  const fetchDevices = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    const res = await safeBridgeFetch('/api/devices', undefined, {
      silent: !bridgeOnline,
      actionLabel: 'USB device poll',
    });
    if (!res || !res.ok) return;
    const data = (await res.json()) as { devices: ConnectedDevice[] };
    setDevices(data.devices ?? []);
    if (data.devices?.length && !selectedEcid) {
      setSelectedEcid(data.devices[0].ecid);
    }
  }, [selectedEcid, previewMode, bridgeOnline, safeBridgeFetch]);

  const fetchDbRecords = useCallback(async () => {
    if (previewMode && !bridgeOnline) return;
    const res = await safeBridgeFetch('/api/devices/db', undefined, { silent: true });
    if (!res || !res.ok) return;
    const data = (await res.json()) as { records: DeviceDbRecord[] };
    setDbRecords(data.records ?? []);
  }, [previewMode, bridgeOnline, safeBridgeFetch]);

  const fetchIpswStatus = useCallback(
    async (
      identifier?: string,
      checkOnline = false,
      firmwareKind?: string
    ) => {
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
        if (prev && data.files.some((f) => f.filename === prev)) {
          const preferred = getPreferredIpswForDevice(data, activeDevice);
          if (activeDevice?.requiredFirmwareKind) {
            const prevFile = data.files.find((f) => f.filename === prev);
            const prevKind = prevFile?.firmwareKind;
            if (
              prevKind &&
              (prevKind === 'ibridge' || prevKind === 'universal_mac') &&
              prevKind !== activeDevice.requiredFirmwareKind
            ) {
              return preferred;
            }
          }
          return prev;
        }
        return getPreferredIpswForDevice(data, activeDevice);
      });
    },
    [activeDevice, previewMode, bridgeOnline, safeBridgeFetch]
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
        active: boolean;
        activePort: string | null;
        activeLogFile: string | null;
      };
      setAvailablePorts(pData.ports ?? []);
      setSerialActive(Boolean(pData.active));
      setSerialPort(pData.activePort ?? null);
      setActiveLogFile(pData.activeLogFile ?? null);
    }
    if (logsRes?.ok) {
      const lData = (await logsRes.json()) as { logs: SavedSerialLogFile[] };
      setSavedSerialLogs(lData.logs ?? []);
    }
  }, [previewMode, bridgeOnline, safeBridgeFetch]);

  const probeBridge = useCallback(async () => {
    setIsProbing(true);
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${API_BASE}/api/health`, { signal: controller.signal });
      window.clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as BridgeHealth;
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
  }, []);

  // Initial bridge probe & periodic reconnect check
  useEffect(() => {
    void probeBridge();
  }, [probeBridge]);

  useEffect(() => {
    if (bridgeOnline) return;
    const interval = window.setInterval(() => {
      void probeBridge();
    }, IS_DESKTOP_APP ? 1200 : 6000);
    return () => window.clearInterval(interval);
  }, [bridgeOnline, probeBridge]);

  const fetchPermissions = useCallback(
    async (autoGateIfNeeded = false) => {
      if (!bridgeOnline) return;
      setPermChecking(true);
      try {
        const res = await fetch(`${API_BASE}/api/permissions/diagnose`);
        if (!res.ok) return;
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
    [bridgeOnline]
  );

  const handleGrantAllPermissions = useCallback(async () => {
    setPermGranting(true);
    setPermError(null);
    setPermGrantLogs(['Starting one-time consolidated macOS permission setup...']);
    try {
      const res = await fetch(`${API_BASE}/api/permissions/grant-all`, {
        method: 'POST',
      });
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
  }, [probeBridge, showToast]);

  const handleOpenPermissionSettings = useCallback(
    async (pane: 'full_disk_access' | 'usb_accessories' | 'privacy_root') => {
      try {
        await fetch(`${API_BASE}/api/permissions/open-settings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pane }),
        });
      } catch {
        // Ignore
      }
    },
    []
  );

  // Initial live data load once bridge connects
  useEffect(() => {
    if (!bridgeOnline) return;
    void fetchDevices();
    void fetchDbRecords();
    void fetchIpswStatus(undefined, false);
    void fetchSerialPortsAndLogs();
    if (!permCheckedOnBootRef.current) {
      permCheckedOnBootRef.current = true;
      void fetchPermissions(true);
    }

    if (!autoScanTriggeredRef.current) {
      autoScanTriggeredRef.current = true;
      void (async () => {
        setIsScanningSystem(true);
        try {
          const scanRes = await fetch(`${API_BASE}/api/ipsw/system-scan?deep=true`);
          if (scanRes.ok) {
            const scanData = (await scanRes.json()) as SystemIpswScanResponse;
            setSystemScan(scanData);
            const uncached = scanData.discovered.filter((d) => !d.alreadyInCache);
            if (uncached.length > 0 && scanData.settings?.autoPullSystemIpsw !== false) {
              const pullRes = await fetch(`${API_BASE}/api/ipsw/pull-system`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode: 'link', deepMacScan: true }),
              });
              if (pullRes.ok) {
                const pullData = (await pullRes.json()) as {
                  pulledCount: number;
                  scan: SystemIpswScanResponse;
                };
                setSystemScan(pullData.scan);
                if (pullData.pulledCount > 0) {
                  showToast(
                    'success',
                    `Auto-linked ${pullData.pulledCount} macOS/iBridge IPSW archive(s) from your MacBook into ./ipsw_cache.`
                  );
                  void fetchIpswStatus(undefined, false);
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
  }, [bridgeOnline, fetchDevices, fetchDbRecords, fetchIpswStatus, fetchSerialPortsAndLogs, showToast]);

  // Auto-select compatible IPSW whenever activeDevice switches (e.g. M1 <-> T2)
  useEffect(() => {
    if (!activeDevice) return;
    const preferred = getPreferredIpswForDevice(ipswStatus, activeDevice);
    setSelectedIpsw(preferred);
  }, [activeDevice?.ecid, activeDevice?.recommendedIpsw, activeDevice?.requiredFirmwareKind, ipswStatus]);

  // Re-query IPSW status when switching live devices
  useEffect(() => {
    if (!bridgeOnline || !activeDevice?.productType) return;
    const apiId =
      activeDevice.productType !== 'Unknown' &&
      activeDevice.productType !== 'Apple Silicon / T2 Target'
        ? activeDevice.productType
        : activeDevice.fallbackApiIdentifier;
    void fetchIpswStatus(apiId, false, activeDevice.requiredFirmwareKind);
  }, [
    bridgeOnline,
    activeDevice?.ecid,
    activeDevice?.productType,
    activeDevice?.requiredFirmwareKind,
    activeDevice?.fallbackApiIdentifier,
    fetchIpswStatus,
  ]);

  // WebSocket Subscriptions (Telemetry, Job Logs, Serial Stream)
  useEffect(() => {
    if (!bridgeOnline) return;
    let alive = true;
    const sockets: WebSocket[] = [];

    const openSocket = (path: string, onMessage: (data: Record<string, unknown>) => void) => {
      const ws = new WebSocket(`${WS_BASE}${path}`);
      sockets.push(ws);
      ws.onmessage = (event) => {
        try {
          onMessage(JSON.parse(event.data as string) as Record<string, unknown>);
        } catch {
          // ignore malformed frame
        }
      };
      ws.onclose = () => {
        if (alive) {
          window.setTimeout(() => {
            if (alive) void probeBridge();
          }, 2500);
        }
      };
    };

    openSocket('/ws/telemetry', (msg) => {
      if (msg.type === 'firmware_auto_update' && msg.firmwareAuto) {
        const fa = msg.firmwareAuto as FirmwareAutoState;
        setFirmwareAuto(fa);
        if (fa.phase === 'ready' && fa.selectedFilename) {
          void fetchIpswStatus(fa.targetIdentifier ?? undefined, false, fa.firmwareKind ?? undefined);
        }
        return;
      }
      if (msg.type === 'telemetry_snapshot' || msg.type === 'telemetry_update') {
        const list = (msg.devices as ConnectedDevice[]) ?? [];
        setDevices(list);
        if (msg.firmwareAuto) {
          setFirmwareAuto(msg.firmwareAuto as FirmwareAutoState);
        }
        if (typeof msg.serialActive === 'boolean') setSerialActive(msg.serialActive);
        if ('serialPort' in msg) setSerialPort((msg.serialPort as string | null) ?? null);
        if ('serialLogFile' in msg) setActiveLogFile((msg.serialLogFile as string | null) ?? null);
        if (list.length > 0) {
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
      progressPercent?: number;
      toolUsed?: string;
      status: RestoreJobState['status'];
      verdict?: RestoreJobState['verdict'];
      attemptLogFile?: string;
      failureReason?: string;
      diagnosis?: DfuErrorDiagnosis | null;
      updatedAt: string;
      lines: string[];
    } | null = null;
    let jobFlushTimer: number | null = null;

    const flushPendingJobUpdate = () => {
      jobFlushTimer = null;
      const batch = pendingJobUpdate;
      pendingJobUpdate = null;
      if (!batch || !alive) return;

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
          progressPercent: safePct,
          toolUsed: batch.toolUsed ?? prev?.toolUsed ?? 'cfgutil',
          status: batch.status,
          verdict: batch.verdict ?? (sameJob ? prev?.verdict ?? null : null),
          attemptLogFile: batch.attemptLogFile ?? (sameJob ? prev?.attemptLogFile ?? null : null),
          failureReason: batch.failureReason ?? (sameJob ? prev?.failureReason ?? null : null),
          diagnosis: batch.diagnosis !== undefined ? batch.diagnosis : sameJob ? prev?.diagnosis ?? null : null,
          logs: mergedLogs,
          updatedAt: batch.updatedAt,
        };
      });
    };

    let pendingSerialBatch: SerialLogFrame[] = [];
    let serialFlushTimer: number | null = null;

    const flushPendingSerial = () => {
      serialFlushTimer = null;
      if (!alive || pendingSerialBatch.length === 0) return;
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
        setActiveJob({
          jobId: String(rawJob.jobId ?? 'job'),
          ecid: String(rawJob.ecid ?? ''),
          mode: (rawJob.mode as RestoreJobState['mode']) ?? 'revive',
          stage: String(rawJob.stage ?? 'Running'),
          progressPercent: Number.isFinite(rawPct) ? Math.min(100, Math.max(0, Math.round(rawPct))) : 0,
          toolUsed: String(rawJob.toolUsed ?? 'cfgutil'),
          status: (rawJob.status as RestoreJobState['status']) ?? 'running',
          verdict: rawJob.verdict ?? null,
          attemptLogFile: rawJob.attemptLogFile ?? null,
          failureReason: rawJob.failureReason ?? null,
          diagnosis: rawJob.diagnosis ?? null,
          logs: Array.isArray(rawJob.logs) ? rawJob.logs.map((l) => String(l)).slice(-300) : [],
          updatedAt: new Date().toISOString(),
        });
        return;
      }
      if (msg.type === 'job_log') {
        const jobId = String(msg.jobId ?? 'job');
        const ts = String(msg.timestamp ?? new Date().toISOString());
        const status = (msg.status as RestoreJobState['status']) ?? 'running';
        const line = `[${ts}] ${String(msg.message ?? '')}`;
        const verdict = (msg.verdict as RestoreJobState['verdict']) ?? undefined;
        const attemptLogFile =
          typeof msg.attemptLogFile === 'string' ? msg.attemptLogFile : undefined;
        const failureReason =
          typeof msg.failureReason === 'string' ? msg.failureReason : undefined;
        const diagnosis = (msg.diagnosis as DfuErrorDiagnosis | null | undefined) ?? undefined;

        if (!pendingJobUpdate || pendingJobUpdate.jobId !== jobId) {
          pendingJobUpdate = {
            jobId,
            ecid: msg.ecid ? String(msg.ecid) : undefined,
            mode: (msg.mode as RestoreJobState['mode']) ?? undefined,
            stage: msg.stage ? String(msg.stage) : undefined,
            progressPercent: msg.progressPercent !== undefined ? Number(msg.progressPercent) : undefined,
            toolUsed: msg.toolUsed ? String(msg.toolUsed) : undefined,
            status,
            verdict,
            attemptLogFile,
            failureReason,
            diagnosis,
            updatedAt: ts,
            lines: [line],
          };
        } else {
          if (msg.ecid) pendingJobUpdate.ecid = String(msg.ecid);
          if (msg.mode) pendingJobUpdate.mode = msg.mode as RestoreJobState['mode'];
          if (msg.stage) pendingJobUpdate.stage = String(msg.stage);
          if (msg.progressPercent !== undefined) pendingJobUpdate.progressPercent = Number(msg.progressPercent);
          if (msg.toolUsed) pendingJobUpdate.toolUsed = String(msg.toolUsed);
          pendingJobUpdate.status = status;
          if (verdict !== undefined) pendingJobUpdate.verdict = verdict;
          if (attemptLogFile !== undefined) pendingJobUpdate.attemptLogFile = attemptLogFile;
          if (failureReason !== undefined) pendingJobUpdate.failureReason = failureReason;
          if (diagnosis !== undefined) pendingJobUpdate.diagnosis = diagnosis;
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
          void fetchDbRecords();
          void fetchDevices();
          void fetchIpswStatus(undefined, false);
          if (verdict === 'passed') {
            showToast('success', `VERDICT: PASSED — ${String(msg.message ?? 'Operation succeeded.')}`);
          } else if (verdict === 'failed') {
            showToast('error', `VERDICT: FAILED — ${failureReason || String(msg.message ?? 'Operation failed.')}`);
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
      alive = false;
      if (jobFlushTimer !== null) window.clearTimeout(jobFlushTimer);
      if (serialFlushTimer !== null) window.clearTimeout(serialFlushTimer);
      sockets.forEach((s) => s.close());
    };
  }, [bridgeOnline, probeBridge, fetchDbRecords, fetchDevices, fetchIpswStatus, showToast]);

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
                serialSource: 'cached',
              },
            }
          : prev
      );
      showToast('success', `Serial ${serialNumber} cached (Lab Preview).`);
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
              serialSource: 'cached',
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
  }) => {
    infoPullTimersRef.current.forEach((id) => window.clearTimeout(id));
    infoPullTimersRef.current = [];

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
        devices.find((d) => options.ecid && d.ecid === options.ecid) ?? activeDevice ?? PREVIEW_DEVICES[0];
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
    setInfoPullState((prev) => ({
      pullId: null,
      running: true,
      stages: initialStages,
      logs: [`[${new Date().toISOString()}] [system] Dispatching 4-stage Hardware Info Pull to local macOS bridge...`],
      report: prev.report,
      error: null,
    }));

    const res = await safeBridgeFetch(
      '/api/device/pull-info',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: options.ecid || null,
          probes: options.probes,
          serialPort: options.serialPort || null,
        }),
      },
      { actionLabel: 'Pull Device Info' }
    );

    if (!res) {
      setInfoPullState((prev) => ({
        ...prev,
        running: false,
        error: 'Local macOS bridge is unreachable. Launch ./setup_and_run.sh or enter Interactive Lab Preview.',
      }));
      return;
    }

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { detail?: string };
      const msg = err.detail ?? `Hardware Info Pull failed (HTTP ${res.status}).`;
      setInfoPullState((prev) => ({ ...prev, running: false, error: msg }));
      showToast('error', msg);
      return;
    }

    const report = (await res.json()) as DeviceInfoPullReport;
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
  };

  const handleClearPullConsole = () => {
    setInfoPullState((prev) => ({ ...prev, logs: [], error: null }));
  };

  const handleSaveNotes = async (ecid: string, repairNotes: string) => {
    if (previewMode && !bridgeOnline) {
      setDevices((prev) =>
        prev.map((d) => (d.ecid === ecid ? { ...d, repairNotes } : d))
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
    if (previewMode && !bridgeOnline) {
      const target = activeDevice ?? PREVIEW_DEVICES[0];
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
          `[${new Date().toISOString()}] [macvdmtool] Sent USB-PD VDM 'dfu' packet via AppleHPM`,
          `[${new Date().toISOString()}] [irecovery] Target ${target.ecid} enumerated at USB 05AC:1227 (SecureROM DFU)`,
          `[${new Date().toISOString()}] VERDICT: PASSED — Target confirmed in DFU Mode.`,
        ],
        updatedAt: new Date().toISOString(),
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
      setSelectedIpsw(data.detectedDevice.recommendedIpsw);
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
      const target = activeDevice ?? PREVIEW_DEVICES[0];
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
          `[${new Date().toISOString()}] [macvdmtool] Sent USB-PD reset command to ${target.ecid}`,
          `[${new Date().toISOString()}] [usb-enum] Target Mac restarted cleanly into Normal boot mode.`,
        ],
        updatedAt: new Date().toISOString(),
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
    if (previewMode && !bridgeOnline) {
      const target = activeDevice ?? PREVIEW_DEVICES[0];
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
          `[${new Date().toISOString()}] [ideviceenterrecovery] Sent Recovery Mode request to ${target.ecid}`,
          `[${new Date().toISOString()}] [usb-enum] Target enumerated as Apple Recovery Mode (05AC:1281).`,
        ],
        updatedAt: new Date().toISOString(),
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
    const effectiveIpsw = selectedIpsw || activeDevice.recommendedIpsw || 'AUTO';
    if (previewMode && !bridgeOnline) {
      const previewIpsw =
        effectiveIpsw !== 'AUTO'
          ? effectiveIpsw
          : activeDevice.requiredFirmwareKind === 'ibridge'
            ? 'iBridge2,1_8.5_21P5072_Restore.ipsw'
            : 'UniversalMac_15.1.1_24B91_Restore.ipsw';
      const label = mode === 'revive' ? 'Revive (Preserve Data)' : 'Erase & Restore';
      const jobId = `${mode}-${Date.now().toString().slice(-4)}`;
      const logFile = `ECID_${activeDevice.ecid.slice(-8)}_${mode}_preview.log`;
      const targetEcid = activeDevice.ecid;
      const chipLabel = activeDevice.chipFamily ?? activeDevice.chipId;
      const steps: Array<{ stage: string; pct: number; line: string }> = [
        {
          stage: 'Sending iBSS',
          pct: 22,
          line: `[device-uart] [iBSS] Uploaded signed iBSS stage 1 to SecureROM (100%) — DRAM calibrated`,
        },
        {
          stage: 'Sending iBEC',
          pct: 46,
          line: `[device-uart] [iBEC] Verified Apple TSS APTicket & booted signed iBEC into RestoreOS (100%)`,
        },
        {
          stage: 'Flashing SEP',
          pct: 70,
          line: `[device-uart] [SEP] Flashed SEPOS enclave, LLB, and SPI NOR for ${chipLabel} (100%)`,
        },
        {
          stage: 'Restoring Filesystem',
          pct: 92,
          line: `[device-uart] [APFS] Restoring filesystem system volume (${label}) & verifying APFS seal (94%)`,
        },
      ];

      setEraseModalOpen(false);
      setActiveJob({
        jobId,
        ecid: targetEcid,
        mode,
        stage: 'Loading IPSW',
        progressPercent: 10,
        toolUsed: 'cfgutil -v (Preview)',
        status: 'running',
        verdict: null,
        attemptLogFile: logFile,
        logs: [`[${new Date().toISOString()}] [cfgutil] Auto-matched & loaded ./ipsw_cache/${previewIpsw}`],
        updatedAt: new Date().toISOString(),
      });

      steps.forEach((step, idx) => {
        window.setTimeout(() => {
          setActiveJob((prev) => {
            if (!prev || prev.jobId !== jobId || prev.status === 'failed') return prev;
            return {
              ...prev,
              stage: step.stage,
              progressPercent: step.pct,
              logs: [...prev.logs, `[${new Date().toISOString()}] ${step.line}`],
              updatedAt: new Date().toISOString(),
            };
          });
        }, (idx + 1) * 700);
      });

      window.setTimeout(() => {
        setActiveJob((prev) => {
          if (!prev || prev.jobId !== jobId || prev.status === 'failed') return prev;
          return {
            ...prev,
            stage: 'Complete',
            progressPercent: 100,
            status: 'completed',
            verdict: 'passed',
            logs: [
              ...prev.logs,
              `[${new Date().toISOString()}] [APFS] Verified APFS seal and BootROM secure boot chain (0 errors)`,
              `[${new Date().toISOString()}] VERDICT: PASSED — ${label} completed cleanly.`,
            ],
            updatedAt: new Date().toISOString(),
          };
        });
        setDevices((prev) =>
          prev.map((d) => (d.ecid === targetEcid ? { ...d, mode: 'Normal' } : d))
        );
        showToast('success', `${label} completed cleanly (Lab Preview).`);
      }, (steps.length + 1) * 700);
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
      setActiveJob((prev) =>
        prev
          ? {
              ...prev,
              status: 'failed',
              stage: 'Aborted',
              verdict: 'failed',
              failureReason: 'Aborted by technician.',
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
      await fetchIpswStatus(targetId, true, activeDevice?.requiredFirmwareKind);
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
    if (previewMode && !bridgeOnline) {
      setIpswStatus((prev) =>
        prev ? { ...prev, files: prev.files.filter((f) => f.filename !== filename) } : prev
      );
      if (selectedIpsw === filename) setSelectedIpsw('');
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
    showToast('info', `Removed ${filename} from local IPSW cache.`);
    await fetchIpswStatus(undefined, false);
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
      showToast('info', 'Custom folder scanning requires the local macOS bridge.');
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

  const handleUpdateAutoSetting = async (
    key: 'autoPullSystemIpsw' | 'autoDownloadMissingIpsw' | 'autoUpdateFirmware',
    value: boolean
  ) => {
    if (previewMode && !bridgeOnline) {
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
    showToast('success', `Firmware automation preference saved.`);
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
    if (previewMode && !bridgeOnline) {
      setSerialActive(true);
      setSerialPort(port || '/dev/cu.debug-console (Lab Preview)');
      setSerialFrames((prev) => [
        ...prev,
        {
          id: `sys-${Date.now()}`,
          timestamp: new Date().toISOString(),
          source: 'system',
          line: `Attached ${mode} stream at ${serialBaudrate} baud (Lab Preview)`,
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
      id: 'dfu-guide',
      label: 'DFU Port & Cable Guide',
      glassIcon: 'dfu-guide',
    },
  ];

  const showSetupOverlay = !bridgeOnline && !overlayDismissed && !previewMode;

  return (
    <div
      className={`min-h-screen text-[var(--wb-text)] flex transition-colors duration-200 ${
        isGlassTheme ? 'bg-transparent' : 'bg-[var(--wb-canvas)]'
      }`}
    >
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
                        ? 'text-amber-700 dark:text-amber-400'
                        : item.meta === 'LIVE' || item.meta === 'OK'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : item.meta === 'PULL'
                            ? 'text-blue-600 dark:text-blue-400'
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

        {/* Bottom Theme Switcher, App Updates & Bridge Summary */}
        <div className="border-t border-[var(--wb-border)] p-3.5 space-y-2.5">
          {/* 4-Mode Cross-OS Theme Switcher (Liquid Glass + Classic Solid) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
              <span>Workbench Theme</span>
              <span className="font-mono text-[9px] tracking-normal normal-case opacity-80">
                {isGlassTheme ? 'Liquid Glass' : 'Classic Solid'}
              </span>
            </div>
            <div
              className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1"
              role="group"
              aria-label="Theme switcher"
            >
              <button
                type="button"
                aria-pressed={theme === 'glass-light'}
                onClick={() => setTheme('glass-light')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  theme === 'glass-light'
                    ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] shadow-xs border border-[var(--wb-border-strong)]'
                    : 'border border-transparent text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                <GlassWorkbenchIcon name="theme-glass-light" active={theme === 'glass-light'} size="xs" />
                <span>Glass Light</span>
              </button>
              <button
                type="button"
                aria-pressed={theme === 'glass-dark'}
                onClick={() => setTheme('glass-dark')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  theme === 'glass-dark'
                    ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] shadow-xs border border-[var(--wb-border-strong)]'
                    : 'border border-transparent text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                <GlassWorkbenchIcon name="theme-glass-dark" active={theme === 'glass-dark'} size="xs" />
                <span>Glass Dark</span>
              </button>
              <button
                type="button"
                aria-pressed={theme === 'light'}
                onClick={() => setTheme('light')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  theme === 'light'
                    ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] shadow-xs border border-[var(--wb-border)]'
                    : 'border border-transparent text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                <Sun className="h-3 w-3 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Light Lab</span>
              </button>
              <button
                type="button"
                aria-pressed={theme === 'dark'}
                onClick={() => setTheme('dark')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  theme === 'dark'
                    ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] shadow-xs border border-[var(--wb-border)]'
                    : 'border border-transparent text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
                }`}
              >
                <Moon className="h-3 w-3 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Titanium</span>
              </button>
            </div>
          </div>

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
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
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
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : previewMode
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-amber-700 dark:text-amber-400'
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

      {/* Mobile Nav Drawer */}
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
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                      active
                        ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border-strong)]'
                        : 'border border-transparent text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]'
                    }`}
                  >
                    <GlassWorkbenchIcon name={item.glassIcon} active={active} size="sm" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-[var(--wb-border)] p-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1">
                <button
                  type="button"
                  onClick={() => setTheme('glass-light')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                    theme === 'glass-light'
                      ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border-strong)]'
                      : 'border border-transparent text-[var(--wb-text-muted)]'
                  }`}
                >
                  <GlassWorkbenchIcon name="theme-glass-light" active={theme === 'glass-light'} size="xs" />
                  <span>Glass Light</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('glass-dark')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                    theme === 'glass-dark'
                      ? 'wb-glass-nav-active bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border-strong)]'
                      : 'border border-transparent text-[var(--wb-text-muted)]'
                  }`}
                >
                  <GlassWorkbenchIcon name="theme-glass-dark" active={theme === 'glass-dark'} size="xs" />
                  <span>Glass Dark</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                    theme === 'light'
                      ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border)]'
                      : 'border border-transparent text-[var(--wb-text-muted)]'
                  }`}
                >
                  <Sun className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                  <span>Light Lab</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                    theme === 'dark'
                      ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] border border-[var(--wb-border)]'
                      : 'border border-transparent text-[var(--wb-text-muted)]'
                  }`}
                >
                  <Moon className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                  <span>Titanium</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  setUpdateModalOpen(true);
                }}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2.5 py-2 text-xs font-medium text-[var(--wb-text-secondary)]"
              >
                <span className="inline-flex items-center gap-2">
                  <GlassWorkbenchIcon name="updates" size="xs" />
                  <span>Updates &amp; macOS App</span>
                </span>
                <span className="font-mono text-[10px]">v{APP_VERSION}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Context Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-[var(--wb-border)] bg-[var(--wb-surface)]/95 backdrop-blur px-4 sm:px-6 h-14 transition-colors duration-200">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded-md border border-[var(--wb-border)] p-1.5 text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface-alt)]"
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
              {activeDevice && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span
                    className={
                      activeDevice.mode === 'DFU'
                        ? 'text-amber-700 dark:text-amber-400 font-semibold'
                        : 'text-emerald-700 dark:text-emerald-400 font-semibold'
                    }
                  >
                    {activeDevice.mode}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {previewMode && !bridgeOnline && (
              <button
                type="button"
                onClick={() => {
                  setPreviewMode(false);
                  setOverlayDismissed(false);
                  void probeBridge();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-600/35 bg-blue-600/10 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-600/15 dark:border-blue-400/40 dark:bg-blue-500/12 dark:text-blue-300 dark:hover:bg-blue-500/20 whitespace-nowrap"
              >
                <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                <span>Lab Preview · Connect Local Bridge</span>
              </button>
            )}
            {bridgeOnline && health && (
              <span className="hidden md:inline font-mono text-xs text-[var(--wb-text-muted)]">
                {health.platform} ({health.arch}) · {health.demoMode ? 'Simulated Bridge' : 'Native USB'}
              </span>
            )}
            <button
              type="button"
              onClick={() =>
                setTheme((prev) =>
                  prev === 'glass-light'
                    ? 'glass-dark'
                    : prev === 'glass-dark'
                      ? 'glass-light'
                      : prev === 'light'
                        ? 'dark'
                        : 'light'
                )
              }
              className="lg:hidden rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]"
              title={`Switch to ${isDarkTheme ? 'Light' : 'Dark'} ${isGlassTheme ? 'Glass' : 'Solid'} theme`}
              aria-label="Toggle theme"
            >
              {isDarkTheme ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        </header>

        {/* Inline Notification Banner */}
        {toast && (
          <div className="px-4 sm:px-8 pt-4">
            <div
              className={`animate-modal-enter flex items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-xs ${
                toast.tone === 'success'
                  ? 'border-emerald-600/35 bg-emerald-500/10 text-emerald-900 dark:border-emerald-500/40 dark:text-emerald-200'
                  : toast.tone === 'error'
                    ? 'border-red-600/35 bg-red-500/10 text-red-900 dark:border-red-500/40 dark:text-red-200'
                    : 'border-blue-600/35 bg-blue-500/10 text-blue-900 dark:border-blue-500/40 dark:text-blue-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {toast.tone === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{toast.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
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
              devices={devices}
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
            />
          )}

          {activePage === 'info-puller' && (
            <InfoPullerPage
              health={health}
              activeDevice={activeDevice}
              devices={devices}
              availablePorts={availablePorts}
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
              devices={devices}
              onSelectDevice={setSelectedEcid}
              ipswStatus={ipswStatus}
              firmwareAuto={firmwareAuto}
              selectedIpsw={selectedIpsw}
              onSelectIpsw={setSelectedIpsw}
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
              apiBaseUrl={API_BASE}
              previewMode={previewMode}
              onNavigate={setActivePage}
            />
          )}

          {activePage === 'ipsw-manager' && (
            <IpswManagerPage
              activeDevice={activeDevice}
              ipswStatus={ipswStatus}
              firmwareAuto={firmwareAuto}
              systemScan={systemScan}
              selectedIpsw={selectedIpsw}
              onSelectIpsw={setSelectedIpsw}
              onCheckUpdates={handleCheckUpdates}
              onDownloadLatest={handleDownloadLatest}
              onUploadIpsw={handleUploadIpsw}
              onDeleteIpsw={handleDeleteIpsw}
              onScanSystem={fetchSystemScan}
              onPullSystemIpsw={handlePullSystemIpsw}
              onAddCustomFolder={handleAddCustomFolder}
              onAutoResolve={handleAutoResolveIpsw}
              onUpdateAutoSetting={handleUpdateAutoSetting}
              isCheckingUpdates={isCheckingUpdates}
              isScanningSystem={isScanningSystem}
              isPullingSystem={isPullingSystem}
              isAutoResolving={isAutoResolving}
              activeJob={activeJob}
              onNavigate={setActivePage}
            />
          )}

          {activePage === 'serial-console' && (
            <SerialConsolePanel
              frames={serialFrames}
              serialActive={serialActive}
              serialPort={serialPort}
              availablePorts={availablePorts}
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
              previewMode={previewMode}
            />
          )}

          {activePage === 'ecid-sessions' && (
            <RepairLogbookView
              records={dbRecords}
              activeEcid={activeDevice?.ecid ?? null}
              onRefresh={fetchDbRecords}
              ecidLogMode={ecidLogMode}
              onChangeEcidLogMode={handleChangeEcidLogMode}
              onCreateNewEcidLog={handleCreateNewEcidLog}
              apiBaseUrl={API_BASE}
              previewMode={previewMode}
            />
          )}

          {activePage === 'dfu-guide' && <DfuPortGuideView />}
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
    </div>
  );
}

export default App;
