import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Cpu,
  HardDrive,
  History,
  Menu,
  RefreshCw,
  Terminal,
  Usb,
  X,
  Zap,
} from 'lucide-react';
import type {
  BridgeHealth,
  ConnectedDevice,
  DeviceDbRecord,
  DfuErrorDiagnosis,
  EcidLogMode,
  IpswStatusResponse,
  RestoreJobState,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
  SystemIpswScanResponse,
  WorkbenchPage,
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
import { DfuRestorePage } from './components/DfuRestorePage';
import { IpswManagerPage } from './components/IpswManagerPage';
import { SerialConsolePanel } from './components/SerialConsolePanel';
import { RepairLogbookView } from './components/RepairLogbookView';
import { DfuPortGuideView } from './components/DfuPortGuideView';
import { EraseConfirmModal } from './components/EraseConfirmModal';

const CONFIGURED_BRIDGE_URL = (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.trim();

function isLocalhostHost(): boolean {
  if (typeof window === 'undefined') return false;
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
  const [systemScan, setSystemScan] = useState<SystemIpswScanResponse | null>(null);
  const [selectedIpsw, setSelectedIpsw] = useState<string>('');
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [isScanningSystem, setIsScanningSystem] = useState(false);
  const [isPullingSystem, setIsPullingSystem] = useState(false);
  const [isAutoResolving, setIsAutoResolving] = useState(false);

  const [useElevation, setUseElevation] = useState(false);
  const [activeJob, setActiveJob] = useState<RestoreJobState | null>(null);
  const [eraseModalOpen, setEraseModalOpen] = useState(false);

  const [serialFrames, setSerialFrames] = useState<SerialLogFrame[]>([]);
  const [serialActive, setSerialActive] = useState(false);
  const [serialPort, setSerialPort] = useState<string | null>(null);
  const [serialBaudrate, setSerialBaudrate] = useState<SerialBaudRate>(115200);
  const [availablePorts, setAvailablePorts] = useState<string[]>([]);
  const [activeLogFile, setActiveLogFile] = useState<string | null>(null);
  const [savedSerialLogs, setSavedSerialLogs] = useState<SavedSerialLogFile[]>([]);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoScanTriggeredRef = useRef(false);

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
      const res = await safeBridgeFetch('/api/ipsw/scan-system?deep=true', undefined, {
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
    }, 6000);
    return () => window.clearInterval(interval);
  }, [bridgeOnline, probeBridge]);

  // Initial live data load once bridge connects
  useEffect(() => {
    if (!bridgeOnline) return;
    void fetchDevices();
    void fetchDbRecords();
    void fetchIpswStatus(undefined, false);
    void fetchSerialPortsAndLogs();

    if (!autoScanTriggeredRef.current) {
      autoScanTriggeredRef.current = true;
      void (async () => {
        setIsScanningSystem(true);
        try {
          const scanRes = await fetch(`${API_BASE}/api/ipsw/scan-system?deep=true`);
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
      if (msg.type === 'telemetry_snapshot' || msg.type === 'telemetry_update') {
        const list = (msg.devices as ConnectedDevice[]) ?? [];
        setDevices(list);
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

    openSocket('/ws/logs', (msg) => {
      if (msg.type === 'job_snapshot' && msg.job) {
        const job = msg.job as RestoreJobState;
        setActiveJob({ ...job, updatedAt: new Date().toISOString() });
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

        setActiveJob((prev) => {
          const sameJob = prev && prev.jobId === jobId;
          const prevLogs = sameJob ? prev.logs : [];
          return {
            jobId,
            ecid: String(msg.ecid ?? prev?.ecid ?? ''),
            mode: (msg.mode as RestoreJobState['mode']) ?? prev?.mode ?? 'revive',
            stage: String(msg.stage ?? prev?.stage ?? 'Running'),
            progressPercent: Number(msg.progressPercent ?? prev?.progressPercent ?? 0),
            toolUsed: String(msg.toolUsed ?? prev?.toolUsed ?? 'cfgutil'),
            status,
            verdict: verdict ?? (sameJob ? prev.verdict : null),
            attemptLogFile: attemptLogFile ?? (sameJob ? prev.attemptLogFile : null),
            failureReason: failureReason ?? (sameJob ? prev.failureReason : null),
            diagnosis: diagnosis !== undefined ? diagnosis : sameJob ? prev.diagnosis : null,
            logs: [...prevLogs.slice(-300), line],
            updatedAt: ts,
          };
        });

        if (status === 'completed' || status === 'failed') {
          void fetchDbRecords();
          void fetchDevices();
          void fetchIpswStatus(undefined, false);
          if (verdict === 'passed') {
            showToast('success', `VERDICT: PASSED — ${String(msg.message ?? 'Operation succeeded.')}`);
          } else if (verdict === 'failed') {
            showToast('error', `VERDICT: FAILED — ${failureReason || String(msg.message ?? 'Operation failed.')}`);
          }
        }
      }
    });

    openSocket('/ws/serial', (msg) => {
      if (msg.type === 'serial_line') {
        const frame: SerialLogFrame = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: String(msg.timestamp ?? new Date().toISOString()),
          source: (msg.source as SerialLogFrame['source']) ?? 'uart',
          line: String(msg.line ?? ''),
          severity: (msg.severity as SerialLogFrame['severity']) ?? 'info',
          matchedTags: (msg.matchedTags as string[]) ?? [],
          activeLogFile: (msg.activeLogFile as string | null) ?? null,
        };
        if (frame.activeLogFile) setActiveLogFile(frame.activeLogFile);
        setSerialFrames((prev) => {
          const next = [...prev, frame];
          return next.length > MAX_SERIAL_FRAMES ? next.slice(-MAX_SERIAL_FRAMES) : next;
        });
      }
    });

    return () => {
      alive = false;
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
    showToast('success', `Serial ${serialNumber} persisted for ECID ${ecid}.`);
    await Promise.all([fetchDevices(), fetchDbRecords()]);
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
      '/api/device/dfu',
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
    };
    if (!res.ok) {
      showToast('error', data.detail ?? 'DFU trigger failed.');
      return;
    }
    if (data.verdict === 'failed') {
      showToast('error', data.failureReason ?? 'DFU Mode verification failed.');
    } else {
      showToast('success', 'DFU VDM sent and target verified in DFU Mode.');
    }
    await Promise.all([fetchDevices(), fetchDbRecords()]);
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
    if (!selectedIpsw) {
      showToast('error', 'Select or download a compatible local IPSW archive first.');
      return;
    }
    if (previewMode && !bridgeOnline) {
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
        logs: [`[${new Date().toISOString()}] [cfgutil] Loaded ./ipsw_cache/${selectedIpsw}`],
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
          ipswFilename: selectedIpsw,
          mode,
          confirmErase: mode === 'restore' ? 'RESTORE' : null,
        }),
      },
      { actionLabel: mode === 'revive' ? 'Revive' : 'Erase & Restore' }
    );
    if (!res) return;
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      detail?: string;
      attemptLogFile?: string;
    };
    if (!res.ok) {
      showToast('error', data.detail ?? `Failed to start ${mode}.`);
      return;
    }
    setEraseModalOpen(false);
    showToast(
      'info',
      `Started ${mode === 'revive' ? 'Revive' : 'Erase & Restore'} — logging to ${data.attemptLogFile ?? 'ECID session'}.`
    );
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
        status?: string;
        message?: string;
        selectedFile?: { filename: string };
      };
      if (data.selectedFile?.filename) {
        setSelectedIpsw(data.selectedFile.filename);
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
    icon: React.ComponentType<{ className?: string }>;
    meta?: string;
  }> = [
    {
      id: 'active-target',
      label: 'Active USB Target',
      icon: Usb,
      meta: activeDevice ? activeDevice.mode : undefined,
    },
    {
      id: 'dfu-restore',
      label: 'DFU & Firmware Restore',
      icon: Zap,
      meta: activeJob?.status === 'running' ? `${activeJob.progressPercent}%` : undefined,
    },
    {
      id: 'ipsw-manager',
      label: 'Local IPSW Manager',
      icon: HardDrive,
      meta: ipswStatus ? String(ipswStatus.files.length) : undefined,
    },
    {
      id: 'serial-console',
      label: 'USB-C Serial Console',
      icon: Terminal,
      meta: serialActive ? 'LIVE' : undefined,
    },
    {
      id: 'ecid-sessions',
      label: 'ECID Sessions & Logs',
      icon: History,
      meta: dbRecords.length > 0 ? String(dbRecords.length) : undefined,
    },
    {
      id: 'dfu-guide',
      label: 'DFU Port & Cable Guide',
      icon: BookOpen,
    },
  ];

  const showSetupOverlay = !bridgeOnline && !overlayDismissed && !previewMode;

  return (
    <div className="min-h-screen bg-[#070A0F] text-slate-100 flex">
      {/* Sidebar Navigation (Desktop) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-800/90 bg-[#0A0E15]">
        <div className="flex items-center gap-2.5 border-b border-slate-800/90 px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-md border border-blue-500/40 bg-blue-500/10 text-blue-400">
            <Cpu className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-slate-100 truncate">
              AppleDFU Workbench
            </div>
            <div className="font-mono text-[11px] text-slate-500 truncate">
              BootROM · VDM · UART
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2.5 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#131C2B] text-slate-100 border border-slate-700/80'
                    : 'text-slate-400 border border-transparent hover:bg-slate-900/70 hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? 'text-blue-400' : 'text-slate-500'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.meta && (
                  <span
                    className={`font-mono text-[10px] shrink-0 ${
                      item.meta === 'DFU'
                        ? 'text-amber-400'
                        : item.meta === 'LIVE'
                          ? 'text-emerald-400'
                          : 'text-slate-500'
                    }`}
                  >
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Bridge Connection Summary */}
        <div className="border-t border-slate-800/90 p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">Hardware Bridge</span>
            <span
              className={`font-mono font-semibold ${
                bridgeOnline
                  ? 'text-emerald-400'
                  : previewMode
                    ? 'text-blue-400'
                    : 'text-amber-400'
              }`}
            >
              {bridgeOnline ? 'ONLINE' : previewMode ? 'PREVIEW' : 'OFFLINE'}
            </span>
          </div>
          <div className="font-mono text-[11px] text-slate-500 truncate">
            {DISPLAY_BRIDGE_URL}
          </div>
          {!bridgeOnline && (
            <button
              type="button"
              onClick={() => {
                setOverlayDismissed(false);
                void probeBridge();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-[#111822] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600"
            >
              <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
              <span>Connect Local Bridge</span>
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Nav Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-64 bg-[#0A0E15] border-r border-slate-800 flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
              <span className="text-sm font-semibold text-slate-100">AppleDFU Workbench</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActivePage(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-xs font-medium ${
                      active
                        ? 'bg-[#131C2B] text-slate-100'
                        : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? 'text-blue-400' : 'text-slate-500'}`} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Context Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-slate-800/90 bg-[#070A0F]/95 backdrop-blur px-4 sm:px-6 h-14">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden rounded-md border border-slate-800 p-1.5 text-slate-300 hover:bg-slate-800"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 font-mono text-xs truncate">
              <span className="text-slate-500 hidden sm:inline">Target:</span>
              <span className="text-slate-100 font-medium truncate">
                {activeDevice
                  ? `${activeDevice.modelName} (${activeDevice.ecid})`
                  : 'No USB Target Connected'}
              </span>
              {activeDevice && (
                <>
                  <span className="text-slate-700">·</span>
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

          <div className="flex items-center gap-3 shrink-0">
            {previewMode && !bridgeOnline && (
              <button
                type="button"
                onClick={() => {
                  setPreviewMode(false);
                  setOverlayDismissed(false);
                  void probeBridge();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-300 hover:bg-blue-500/20 whitespace-nowrap"
              >
                <RefreshCw className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`} />
                <span>Lab Preview · Connect Local Bridge</span>
              </button>
            )}
            {bridgeOnline && health && (
              <span className="hidden md:inline font-mono text-xs text-slate-400">
                {health.platform} ({health.arch}) · {health.demoMode ? 'Simulated Bridge' : 'Native USB'}
              </span>
            )}
          </div>
        </header>

        {/* Inline Notification Banner */}
        {toast && (
          <div className="px-4 sm:px-8 pt-4">
            <div
              className={`flex items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-xs ${
                toast.tone === 'success'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : toast.tone === 'error'
                    ? 'border-red-500/40 bg-red-500/10 text-red-200'
                    : 'border-blue-500/40 bg-blue-500/10 text-blue-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {toast.tone === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{toast.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Dedicated Single-Focus Page Viewport */}
        <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-8 py-6">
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

          {activePage === 'dfu-restore' && (
            <DfuRestorePage
              health={health}
              activeDevice={activeDevice}
              devices={devices}
              onSelectDevice={setSelectedEcid}
              ipswStatus={ipswStatus}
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
        </main>
      </div>

      {/* Modals */}
      {showSetupOverlay && (
        <BridgeSetupOverlay
          apiBaseUrl={DISPLAY_BRIDGE_URL}
          lastError={lastBridgeError}
          isProbing={isProbing}
          onRetry={() => void probeBridge()}
          onEnterPreview={enterPreviewMode}
          onDismiss={() => setOverlayDismissed(true)}
        />
      )}

      <EraseConfirmModal
        open={eraseModalOpen}
        device={activeDevice}
        ipswFilename={selectedIpsw}
        onCancel={() => setEraseModalOpen(false)}
        onConfirm={() => handleExecuteRestore('restore')}
      />
    </div>
  );
}

export default App;
