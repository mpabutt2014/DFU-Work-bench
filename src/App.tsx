import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Cpu,
  Database,
  HardDrive,
  Menu,
  RefreshCw,
  Terminal,
  Usb,
  X,
  Zap,
} from 'lucide-react';
import { ActiveUsbTargetPage } from './components/ActiveUsbTargetPage';
import { BridgeSetupOverlay } from './components/BridgeSetupOverlay';
import { DfuPortGuideView } from './components/DfuPortGuideView';
import { DfuRestorePage } from './components/DfuRestorePage';
import { EraseConfirmModal } from './components/EraseConfirmModal';
import { IpswManagerPage } from './components/IpswManagerPage';
import { RepairLogbookView } from './components/RepairLogbookView';
import { SerialConsolePanel } from './components/SerialConsolePanel';
import type {
  BridgeHealth,
  ConnectedDevice,
  DeviceDbRecord,
  EcidLogMode,
  IpswStatusResponse,
  RestoreJobState,
  SavedSerialLogFile,
  SerialCaptureMode,
  SerialLogFrame,
  SystemIpswScanResponse,
  WorkbenchPage,
  WorkbenchSettings,
} from './types';

const IS_LOCAL_VITE_DEV =
  typeof window !== 'undefined' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
  window.location.port === '5173';

const BRIDGE_HTTP =
  (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.replace(/\/$/, '') ||
  (IS_LOCAL_VITE_DEV ? '' : 'http://127.0.0.1:8765');

const BRIDGE_WS =
  (import.meta.env.VITE_BRIDGE_URL as string | undefined)
    ?.replace(/\/$/, '')
    .replace(/^http/, 'ws') ||
  (IS_LOCAL_VITE_DEV && typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`
    : 'ws://127.0.0.1:8765');

const BRIDGE_DISPLAY_URL = BRIDGE_HTTP || 'http://127.0.0.1:8765';

const DEFAULT_SETTINGS: WorkbenchSettings = {
  customFolders: [],
  autoPullSystemIpsw: true,
  autoDownloadMissingIpsw: true,
  ecidLogMode: 'append',
};

const NAV_ITEMS: {
  id: WorkbenchPage;
  label: string;
  subtitle: string;
  icon: typeof Usb;
}[] = [
  {
    id: 'active-target',
    label: 'Active USB Target',
    subtitle: 'Host · Central · DFU · Target',
    icon: Usb,
  },
  {
    id: 'dfu-restore',
    label: 'DFU & Firmware Restore',
    subtitle: 'VDM DFU · Revive · Erase',
    icon: Zap,
  },
  {
    id: 'ipsw-manager',
    label: 'Local IPSW Manager',
    subtitle: 'Mac Drive Scan · Apple API',
    icon: HardDrive,
  },
  {
    id: 'serial-console',
    label: 'USB-C Serial Console',
    subtitle: '115200 UART · Boot Logs',
    icon: Terminal,
  },
  {
    id: 'ecid-sessions',
    label: 'ECID Sessions & Logs',
    subtitle: 'Pass/Fail History · .LOG',
    icon: Database,
  },
  {
    id: 'dfu-guide',
    label: 'DFU Port & Cable Guide',
    subtitle: 'Ports · Cables · Disk Access',
    icon: BookOpen,
  },
];

export default function App() {
  const [activePage, setActivePage] = useState<WorkbenchPage>('active-target');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealth | null>(null);
  const [isProbingBridge, setIsProbingBridge] = useState(true);
  const [bridgeProbeError, setBridgeProbeError] = useState<string | null>(null);
  const [overlayDismissed, setOverlayDismissed] = useState(false);
  const [settings, setSettings] = useState<WorkbenchSettings>(DEFAULT_SETTINGS);

  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [selectedEcid, setSelectedEcid] = useState<string | null>(null);
  const [dbRecords, setDbRecords] = useState<DeviceDbRecord[]>([]);
  const [ecidLogContent, setEcidLogContent] = useState('');
  const [isLoadingEcidLog, setIsLoadingEcidLog] = useState(false);

  const [ipswStatus, setIpswStatus] = useState<IpswStatusResponse | null>(null);
  const [systemScan, setSystemScan] = useState<SystemIpswScanResponse | null>(null);
  const [selectedIpswFilename, setSelectedIpswFilename] = useState<string | null>(null);
  const [autoSelectedForEcid, setAutoSelectedForEcid] = useState<string | null>(null);
  const [isCheckingApple, setIsCheckingApple] = useState(false);
  const [isScanningMac, setIsScanningMac] = useState(false);
  const [isAnalyzingMac, setIsAnalyzingMac] = useState(false);
  const [isPullingSystem, setIsPullingSystem] = useState(false);
  const [isAutoResolving, setIsAutoResolving] = useState(false);
  const [isUploadingIpsw, setIsUploadingIpsw] = useState(false);
  const lastAutoAnalyzedKeyRef = useRef<string | null>(null);
  const lastNotifiedSelectionRef = useRef<string | null>(null);

  const [activeJob, setActiveJob] = useState<RestoreJobState | null>(null);
  const [isDfuBusy, setIsDfuBusy] = useState(false);
  const [showEraseModal, setShowEraseModal] = useState(false);

  const [serialFrames, setSerialFrames] = useState<SerialLogFrame[]>([]);
  const [serialActive, setSerialActive] = useState(false);
  const [serialPort, setSerialPort] = useState<string | null>(null);
  const [availablePorts, setAvailablePorts] = useState<string[]>([]);
  const [activeLogFile, setActiveLogFile] = useState<string | null>(null);
  const [savedLogs, setSavedLogs] = useState<SavedSerialLogFile[]>([]);

  const [toast, setToast] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );

  const wsRefs = useRef<{
    telemetry: WebSocket | null;
    logs: WebSocket | null;
    serial: WebSocket | null;
  }>({ telemetry: null, logs: null, serial: null });

  const showToast = useCallback((kind: 'info' | 'error' | 'success', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const activeDevice = useMemo(() => {
    if (devices.length === 0) return null;
    return devices.find((d) => d.ecid === selectedEcid) ?? devices[0];
  }, [devices, selectedEcid]);

  const selectedIpsw = useMemo(() => {
    const files = ipswStatus?.files ?? [];
    if (files.length === 0) return null;
    return files.find((f) => f.filename === selectedIpswFilename) ?? files[0];
  }, [ipswStatus, selectedIpswFilename]);

  // API Fetchers
  const fetchIpswStatus = useCallback(
    async (identifier?: string, checkOnline = false, firmwareKind?: string) => {
      if (checkOnline) setIsCheckingApple(true);
      try {
        const params = new URLSearchParams();
        if (identifier && identifier !== 'Unknown') params.set('identifier', identifier);
        if (firmwareKind && ['ibridge', 'universal_mac', 'ios'].includes(firmwareKind)) {
          params.set('firmware_kind', firmwareKind);
        }
        if (checkOnline) params.set('check_online', 'true');
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/status${qs}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: IpswStatusResponse = await res.json();
        setIpswStatus(data);
        if (data.files.length > 0) {
          setSelectedIpswFilename((prev) => {
            if (prev && data.files.some((f) => f.filename === prev)) return prev;
            return data.matchingFiles[0]?.filename ?? data.files[0].filename;
          });
        } else {
          setSelectedIpswFilename(null);
        }
        if (checkOnline && !data.onlineError) {
          showToast(
            'success',
            data.updateStatus === 'up_to_date'
              ? 'Local cache already matches Apple’s latest signed IPSW.'
              : data.remoteLatest
              ? `Signed build v${data.remoteLatest.version} (${data.remoteLatest.buildId}) available from Apple.`
              : 'Checked Apple firmware catalog.'
          );
        }
      } catch (err) {
        if (checkOnline) {
          showToast(
            'error',
            `Could not reach Apple IPSW catalog: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      } finally {
        if (checkOnline) setIsCheckingApple(false);
      }
    },
    [showToast]
  );

  const fetchSystemScan = useCallback(async () => {
    setIsScanningMac(true);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/system-scan`);
      if (!res.ok) return;
      const data: SystemIpswScanResponse = await res.json();
      setSystemScan(data);
      if (data.settings) setSettings(data.settings);
    } catch {
      // Offline
    } finally {
      setIsScanningMac(false);
    }
  }, []);

  const fetchDeviceDb = useCallback(async () => {
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/device-db`);
      if (!res.ok) return;
      const data = await res.json();
      setDbRecords(data.records ?? []);
    } catch {
      // Offline
    }
  }, []);

  const fetchEcidLog = useCallback(async (ecid: string, filename?: string) => {
    setIsLoadingEcidLog(true);
    try {
      const qs = filename ? `?filename=${encodeURIComponent(filename)}` : '';
      const res = await fetch(`${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}/log${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      setEcidLogContent(data.content ?? '');
    } catch {
      // Offline
    } finally {
      setIsLoadingEcidLog(false);
    }
  }, []);

  const fetchEcidLogText = useCallback(async (ecid: string, filename?: string): Promise<string> => {
    const qs = filename ? `?filename=${encodeURIComponent(filename)}` : '';
    const res = await fetch(`${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}/log${qs}`);
    if (!res.ok) {
      throw new Error(`Could not load log file (HTTP ${res.status})`);
    }
    const data = await res.json();
    return data.content ?? '';
  }, []);

  const fetchSerialMetadata = useCallback(async () => {
    try {
      const [portsRes, logsRes] = await Promise.all([
        fetch(`${BRIDGE_HTTP}/api/serial/ports`),
        fetch(`${BRIDGE_HTTP}/api/serial/logs`),
      ]);
      if (portsRes.ok) {
        const pData = await portsRes.json();
        setAvailablePorts(pData.ports ?? []);
        setSerialActive(Boolean(pData.active));
        setSerialPort(pData.activePort ?? null);
        setActiveLogFile(pData.activeLogFile ?? null);
      }
      if (logsRes.ok) {
        const lData = await logsRes.json();
        setSavedLogs(lData.logs ?? []);
      }
    } catch {
      // Offline
    }
  }, []);

  // Probe local FastAPI Hardware Bridge (:8765)
  const probeBridge = useCallback(async () => {
    setIsProbingBridge(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 2200);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/health`, { signal: controller.signal });
      window.clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const health: BridgeHealth = await res.json();
      setBridgeHealth(health);
      setBridgeConnected(true);
      setBridgeProbeError(null);
      if (health.settings) setSettings(health.settings);
      setSerialActive(health.serialActive);
      setSerialPort(health.serialPort);

      await Promise.all([
        fetchIpswStatus(),
        fetchSystemScan(),
        fetchDeviceDb(),
        fetchSerialMetadata(),
      ]);
    } catch (err) {
      window.clearTimeout(timer);
      setBridgeConnected(false);
      setBridgeHealth(null);
      setBridgeProbeError(
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'Connection timed out on 127.0.0.1:8765'
            : err.message
          : 'Bridge unreachable'
      );
    } finally {
      setIsProbingBridge(false);
    }
  }, [fetchDeviceDb, fetchIpswStatus, fetchSerialMetadata, fetchSystemScan]);

  useEffect(() => {
    probeBridge();
  }, [probeBridge]);

  // Auto-retry connection every 4 seconds while bridge is offline
  useEffect(() => {
    if (bridgeConnected) return;
    const id = window.setInterval(() => {
      probeBridge();
    }, 4000);
    return () => window.clearInterval(id);
  }, [bridgeConnected, probeBridge]);

  // Connect WebSockets when bridge is online
  useEffect(() => {
    if (!bridgeConnected) return;

    const closeAll = () => {
      wsRefs.current.telemetry?.close();
      wsRefs.current.logs?.close();
      wsRefs.current.serial?.close();
      wsRefs.current = { telemetry: null, logs: null, serial: null };
    };

    try {
      const telemetryWs = new WebSocket(`${BRIDGE_WS}/ws/telemetry`);
      telemetryWs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'telemetry_snapshot') {
            const list: ConnectedDevice[] = msg.devices ?? [];
            setDevices(list);
            setSerialActive(Boolean(msg.serialActive));
            setSerialPort(msg.serialPort ?? null);
            if (msg.serialLogFile) setActiveLogFile(msg.serialLogFile);
            if (list.length > 0) {
              setSelectedEcid((prev) =>
                prev && list.some((d) => d.ecid === prev) ? prev : list[0].ecid
              );
            }
          }
        } catch {
          // Ignore
        }
      };
      telemetryWs.onclose = () => setBridgeConnected(false);
      wsRefs.current.telemetry = telemetryWs;

      const logsWs = new WebSocket(`${BRIDGE_WS}/ws/logs`);
      logsWs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'job_snapshot' && msg.job) {
            setActiveJob({ ...msg.job, updatedAt: new Date().toISOString() });
          } else if (msg.type === 'job_log') {
            setActiveJob((prev) => {
              const sameJob = prev && prev.jobId === msg.jobId;
              const logs = sameJob ? [...prev.logs, msg.message] : [msg.message];
              return {
                jobId: msg.jobId,
                ecid: msg.ecid ?? prev?.ecid ?? '',
                mode: msg.mode ?? prev?.mode ?? 'revive',
                stage: msg.stage,
                progressPercent: msg.progressPercent,
                toolUsed: msg.toolUsed ?? prev?.toolUsed ?? 'bridge',
                status: msg.status,
                verdict: msg.verdict ?? (sameJob ? prev.verdict : null) ?? null,
                attemptLogFile: msg.attemptLogFile ?? (sameJob ? prev.attemptLogFile : null) ?? null,
                failureReason: msg.failureReason ?? (sameJob ? prev.failureReason : null) ?? null,
                logs: logs.slice(-200),
                updatedAt: msg.timestamp,
              };
            });
            if (msg.status === 'completed' || msg.status === 'failed') {
              fetchIpswStatus(activeDevice?.productType, false);
              fetchDeviceDb();
              const targetEcid = msg.ecid || activeDevice?.ecid;
              if (targetEcid && targetEcid.startsWith('0x')) {
                fetchEcidLog(targetEcid, msg.attemptLogFile || undefined);
              }
              if (msg.mode === 'revive' || msg.mode === 'restore') {
                if (msg.verdict === 'passed' || msg.status === 'completed') {
                  showToast(
                    'success',
                    `${msg.mode.toUpperCase()} PASSED — Saved attempt log ${msg.attemptLogFile ?? ''}`
                  );
                } else {
                  showToast(
                    'error',
                    `${msg.mode.toUpperCase()} FAILED — ${msg.failureReason || msg.message}`
                  );
                }
              }
            }
          }
        } catch {
          // Ignore
        }
      };
      wsRefs.current.logs = logsWs;

      const serialWs = new WebSocket(`${BRIDGE_WS}/ws/serial`);
      serialWs.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'serial_frame') {
            const frame: SerialLogFrame = {
              id: msg.id,
              timestamp: msg.timestamp,
              source: msg.source,
              line: msg.line,
              severity: msg.severity,
              matchedTags: msg.matchedTags ?? [],
              activeLogFile: msg.activeLogFile,
            };
            if (msg.activeLogFile) setActiveLogFile(msg.activeLogFile);
            setSerialFrames((prev) => [...prev.slice(-1499), frame]);
          }
        } catch {
          // Ignore
        }
      };
      wsRefs.current.serial = serialWs;
    } catch {
      // Handled by probe retry
    }

    return closeAll;
  }, [bridgeConnected, activeDevice?.ecid, activeDevice?.productType, fetchDeviceDb, fetchEcidLog, fetchIpswStatus, showToast]);

  // Action Handlers
  const handleUpdateSettings = async (patch: Partial<WorkbenchSettings>) => {
    const res = await fetch(`${BRIDGE_HTTP}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast('error', err.detail || 'Could not update settings');
      return;
    }
    const data = await res.json();
    if (data.settings) setSettings(data.settings);
    showToast('success', 'Workbench settings updated.');
  };

  const handleUpdateLogMode = (mode: EcidLogMode) => {
    handleUpdateSettings({ ecidLogMode: mode });
  };

  const handleCreateNewSessionFile = async (ecid: string) => {
    try {
      const res = await fetch(
        `${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}/new-session-file`,
        { method: 'POST' }
      );
      if (!res.ok) throw new Error('Could not create new ECID session file');
      showToast('success', `Created new session log file for ${ecid}.`);
      await fetchDeviceDb();
      await fetchEcidLog(ecid);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create log file');
    }
  };

  const handleDownloadEcidLog = (ecid: string, filename?: string) => {
    const qs = filename ? `?filename=${encodeURIComponent(filename)}` : '';
    const a = document.createElement('a');
    a.href = `${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}/log/download${qs}`;
    a.download = filename || `ECID_${ecid.replace('0x', '')}.log`;
    a.click();
  };

  const handleEnterDfu = async () => {
    if (!bridgeConnected) return;
    setIsDfuBusy(true);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/device/enter-dfu`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ecid: activeDevice?.ecid ?? null, useElevation: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'DFU VDM trigger failed');
      showToast(
        data.verifiedDfu ? 'success' : 'error',
        data.verifiedDfu
          ? `DFU PASSED (0x1227) — Logged to ${data.attemptLogFile || 'ECID session'}.`
          : `DFU FAILED — ${data.failureReason || '0x1227 not detected within 10s.'}`
      );
      await fetchDeviceDb();
      if (activeDevice?.ecid) {
        await fetchEcidLog(activeDevice.ecid, data.attemptLogFile || undefined);
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to enter DFU mode');
    } finally {
      setIsDfuBusy(false);
    }
  };

  const handleAnalyzeWholeMac = useCallback(
    async (silent = false) => {
      if (!bridgeConnected) return;
      setIsAnalyzingMac(true);
      try {
        const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/analyze-mac`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Whole-MacBook Firmware Analyzer failed');
        if (data.scan) setSystemScan(data.scan);
        await fetchIpswStatus(
          activeDevice?.fallbackApiIdentifier || activeDevice?.productType,
          false,
          activeDevice?.requiredFirmwareKind
        );
        if (!silent) {
          showToast(
            'success',
            `MacBook Analyzer cached ${data.ibridgeCount ?? 0} iBridgeOS & ${data.universalMacCount ?? 0} UniversalMac IPSW(s) (${data.pulledCount ?? 0} newly added).`
          );
        }
      } catch (err) {
        if (!silent) {
          showToast('error', err instanceof Error ? err.message : 'MacBook Firmware Analyzer failed');
        }
      } finally {
        setIsAnalyzingMac(false);
      }
    },
    [
      bridgeConnected,
      activeDevice?.fallbackApiIdentifier,
      activeDevice?.productType,
      activeDevice?.requiredFirmwareKind,
      fetchIpswStatus,
      showToast,
    ]
  );

  // Automatic DFU Hardware -> IPSW Selection:
  // Every time a T2 (iBridgeOS) or Apple Silicon (M1/M2/M3/M4 UniversalMac) device connects or is selected,
  // automatically pick its matching cached IPSW (and scan MacBook once if missing).
  useEffect(() => {
    if (!bridgeConnected || !activeDevice) return;

    const cachedFiles = ipswStatus?.files ?? [];
    const reqKind = activeDevice.requiredFirmwareKind;
    let matchedFilename: string | null = activeDevice.recommendedIpsw ?? null;

    if (!matchedFilename && cachedFiles.length > 0) {
      if (reqKind === 'ibridge') {
        matchedFilename =
          cachedFiles.find(
            (f) => f.firmwareKind === 'ibridge' || f.filename.toLowerCase().includes('ibridge')
          )?.filename ?? null;
      } else if (reqKind === 'universal_mac') {
        matchedFilename =
          cachedFiles.find(
            (f) =>
              f.firmwareKind === 'universal_mac' ||
              f.filename.toLowerCase().includes('universalmac')
          )?.filename ?? null;
      } else if (activeDevice.productType && activeDevice.productType !== 'Unknown') {
        matchedFilename =
          cachedFiles.find(
            (f) =>
              f.identifier === activeDevice.productType ||
              (f.supportedDevices ?? []).includes(activeDevice.productType)
          )?.filename ?? null;
      }
    }

    if (matchedFilename) {
      // Refresh ipswStatus if backend already pulled a newer file not yet in frontend state
      if (!cachedFiles.some((f) => f.filename === matchedFilename)) {
        fetchIpswStatus(
          activeDevice.fallbackApiIdentifier || activeDevice.productType,
          false,
          reqKind
        );
      }
      setSelectedIpswFilename(matchedFilename);
      setAutoSelectedForEcid(activeDevice.ecid);

      const notifyKey = `${activeDevice.ecid}:${matchedFilename}`;
      if (lastNotifiedSelectionRef.current !== notifyKey) {
        lastNotifiedSelectionRef.current = notifyKey;
        const chipLabel =
          activeDevice.chipFamily ||
          (reqKind === 'ibridge' ? 'Apple T2 (iBridgeOS)' : 'Apple Silicon');
        showToast('info', `${chipLabel} detected · Auto-selected ${matchedFilename}`);
      }
      return;
    }

    // No matching iBridgeOS or UniversalMac IPSW in cache yet — run whole-MacBook analyzer once automatically
    const analyzeKey = `${activeDevice.ecid}:${reqKind ?? 'unknown'}`;
    if (lastAutoAnalyzedKeyRef.current !== analyzeKey && settings.autoPullSystemIpsw) {
      lastAutoAnalyzedKeyRef.current = analyzeKey;
      handleAnalyzeWholeMac(true);
    }
  }, [
    bridgeConnected,
    activeDevice?.ecid,
    activeDevice?.requiredFirmwareKind,
    activeDevice?.recommendedIpsw,
    activeDevice?.productType,
    activeDevice?.fallbackApiIdentifier,
    activeDevice?.chipFamily,
    ipswStatus?.files,
    settings.autoPullSystemIpsw,
    fetchIpswStatus,
    handleAnalyzeWholeMac,
    showToast,
  ]);

  const handleTriggerRestore = async (mode: 'revive' | 'restore', confirmErase?: string) => {
    if (!activeDevice) return;
    const chosenFilename = selectedIpsw?.filename || activeDevice.recommendedIpsw || 'AUTO';
    setShowEraseModal(false);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice.ecid,
          ipswFilename: chosenFilename,
          mode,
          confirmErase,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `${mode} failed to start`);
      showToast(
        'info',
        `${mode === 'revive' ? 'Revive' : 'Erase & Restore'} started via ${data.toolUsed} using ${data.ipswFilename || chosenFilename}`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Restore request failed');
    }
  };

  const handlePullSystemIpsws = async (sourcePaths?: string[], mode: 'link' | 'copy' = 'link') => {
    setIsPullingSystem(true);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/pull-system`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePaths: sourcePaths ?? null, mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Pull failed');
      showToast(
        'success',
        data.pulledCount > 0
          ? `Pulled ${data.pulledCount} firmware archive(s) from macOS folders into ./ipsw_cache/.`
          : 'All discovered macOS firmware files are already cached.'
      );
      await Promise.all([
        fetchIpswStatus(
          activeDevice?.fallbackApiIdentifier || activeDevice?.productType,
          false,
          activeDevice?.requiredFirmwareKind
        ),
        fetchSystemScan(),
      ]);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to pull system firmware');
    } finally {
      setIsPullingSystem(false);
    }
  };

  const handleAutoResolveIpsw = async (identifierOverride?: string) => {
    const id =
      identifierOverride ||
      activeDevice?.fallbackApiIdentifier ||
      activeDevice?.productType;
    if (!id || id === 'Unknown') {
      showToast('error', 'Select or type an Apple ProductType (e.g. iBridge2,1 or MacBookAir10,1) to resolve firmware.');
      return;
    }
    const fwKind =
      !identifierOverride &&
      activeDevice?.requiredFirmwareKind &&
      ['ibridge', 'universal_mac', 'ios'].includes(activeDevice.requiredFirmwareKind)
        ? activeDevice.requiredFirmwareKind
        : undefined;
    setIsAutoResolving(true);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/auto-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: id,
          firmwareKind: fwKind,
          autoDownload: settings.autoDownloadMissingIpsw,
          purgeOldBuilds: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Auto-resolve failed');
      showToast('success', data.message);
      await Promise.all([fetchIpswStatus(id, false, fwKind), fetchSystemScan()]);
      if (data.entry?.filename) {
        setSelectedIpswFilename(data.entry.filename);
        if (activeDevice?.ecid) setAutoSelectedForEcid(activeDevice.ecid);
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Firmware auto-resolve failed');
    } finally {
      setIsAutoResolving(false);
    }
  };

  const handleDownloadLatestIpsw = async (purgeOldBuilds: boolean) => {
    const remote = ipswStatus?.remoteLatest;
    if (!remote) return;
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: remote.identifier,
          url: remote.url,
          version: remote.version,
          buildId: remote.buildId,
          sha1: remote.sha1,
          purgeOldBuilds,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Download failed');
      showToast('info', `Downloading ${data.filename} into ./ipsw_cache/...`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'IPSW download failed');
    }
  };

  const handleUploadIpsw = async (file: File) => {
    setIsUploadingIpsw(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/upload`, {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Import failed');
      showToast('success', `Imported ${file.name} into local offline IPSW cache.`);
      await fetchIpswStatus(activeDevice?.productType, false);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not import IPSW');
    } finally {
      setIsUploadingIpsw(false);
    }
  };

  const handleDeleteIpsw = async (filename: string) => {
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/${encodeURIComponent(filename)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Delete failed');
      showToast('info', `Removed ${filename} from local cache.`);
      await Promise.all([fetchIpswStatus(activeDevice?.productType, false), fetchSystemScan()]);
    } catch {
      showToast('error', `Could not delete ${filename}`);
    }
  };

  const handleSaveDeviceDetails = async (
    ecid: string,
    payload: { serialNumber?: string; repairNotes?: string }
  ) => {
    const res = await fetch(`${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast('error', data.detail || 'Failed to save device details');
      throw new Error(data.detail || 'Save failed');
    }
    showToast('success', 'Saved ECID metadata to ./device_db/devices.json');
    await fetchDeviceDb();
  };

  const handleAddHistoryNote = async (ecid: string, summary: string) => {
    const res = await fetch(`${BRIDGE_HTTP}/api/device-db/${encodeURIComponent(ecid)}/history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'note', status: 'info', summary }),
    });
    if (!res.ok) {
      showToast('error', 'Could not append ECID session log entry');
      return;
    }
    showToast('success', 'Appended entry to ECID session log.');
    await fetchDeviceDb();
    await fetchEcidLog(ecid);
  };

  const handleStartSerial = async (mode: SerialCaptureMode, port?: string) => {
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/serial/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          port: port || null,
          baudrate: 115200,
          ecid: activeDevice?.ecid ?? null,
          serialNumber: activeDevice?.serialNumber ?? null,
          useElevation: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to start serial stream');
      setSerialActive(true);
      setActiveLogFile(data.logFile ?? null);
      showToast('success', `Serial capture active → ./serial_logs/${data.logFile}`);
      await fetchSerialMetadata();
      await fetchDeviceDb();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Serial capture failed');
    }
  };

  const handleStopSerial = async () => {
    try {
      await fetch(`${BRIDGE_HTTP}/api/serial/stop`, { method: 'POST' });
      setSerialActive(false);
      await fetchSerialMetadata();
    } catch {
      setSerialActive(false);
    }
  };

  const handleDownloadServerLog = (filename: string) => {
    const a = document.createElement('a');
    a.href = `${BRIDGE_HTTP}/api/serial/logs/${encodeURIComponent(filename)}`;
    a.download = filename;
    a.click();
  };

  const handleToggleDemoOnBridge = async () => {
    if (!bridgeConnected || !bridgeHealth) return;
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/demo/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !bridgeHealth.demoMode }),
      });
      if (!res.ok) return;
      const data = await res.json();
      setBridgeHealth((prev) => (prev ? { ...prev, demoMode: data.demoMode } : prev));
      setDevices(data.devices ?? []);
      showToast(
        'info',
        data.demoMode
          ? 'Switched local bridge to Simulated Lab Demo Mode.'
          : 'Switched local bridge to Live macOS Hardware Polling.'
      );
    } catch {
      // Ignore
    }
  };

  const navigateTo = (page: WorkbenchPage) => {
    setActivePage(page);
    setMobileNavOpen(false);
    if (page === 'ipsw-manager' && bridgeConnected) {
      fetchSystemScan();
      fetchIpswStatus(activeDevice?.productType, false);
    }
    if (page === 'ecid-sessions' && bridgeConnected) {
      fetchDeviceDb();
      fetchSerialMetadata();
    }
  };

  const currentNavMeta = NAV_ITEMS.find((n) => n.id === activePage) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#0A0E14] text-[#F1F5F9] flex">
      {/* Desktop Left Sidebar — Dedicated Section Router */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-[#0F141C] border-r border-[#1E293B] shrink-0">
        {/* Brand */}
        <div className="h-14 px-5 border-b border-[#1E293B] flex items-center gap-2.5">
          <Cpu className="w-4 h-4 text-[#3B82F6] shrink-0" />
          <span className="text-sm font-bold tracking-tight text-[#F1F5F9] whitespace-nowrap truncate">
            AppleDFU Workbench
          </span>
        </div>

        {/* Dedicated Page Navigation */}
        <nav className="flex-1 p-3 space-y-1" aria-label="Workbench sections">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className={`w-full text-left px-3 py-2.5 rounded-md flex items-start gap-3 transition-colors ${
                  isActive
                    ? 'bg-[#131922] border border-[#1E293B] text-[#F1F5F9]'
                    : 'border border-transparent text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#131922]/50'
                }`}
              >
                <Icon
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    isActive ? 'text-[#3B82F6]' : 'text-[#64748B]'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{item.label}</div>
                  <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                    {item.subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>

        {/* Bottom Active Target Mini-Readout & Bridge Controls */}
        <div className="p-4 border-t border-[#1E293B] space-y-2.5 text-xs">
          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span className="text-[#64748B]">ACTIVE TARGET</span>
              <span
                className={
                  activeDevice?.mode === 'DFU'
                    ? 'text-[#F59E0B]'
                    : activeDevice
                    ? 'text-[#10B981]'
                    : 'text-[#64748B]'
                }
              >
                {activeDevice ? activeDevice.mode.toUpperCase() : 'NONE'}
              </span>
            </div>
            <p className="font-mono text-[#E2E8F0] truncate">
              {activeDevice ? activeDevice.modelName : 'No USB Device'}
            </p>
            {activeDevice && (
              <p className="font-mono text-[11px] text-[#64748B] truncate tabular-nums">
                {activeDevice.ecid}
              </p>
            )}
          </div>

          {bridgeConnected && bridgeHealth && (
            <button
              type="button"
              onClick={handleToggleDemoOnBridge}
              className="w-full py-1.5 px-2.5 text-[11px] font-mono text-[#94A3B8] hover:text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded transition-colors"
            >
              {bridgeHealth.demoMode ? 'Switch to Live USB' : 'Enable Demo Devices'}
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer Navigation */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 bg-[#0F141C] border-r border-[#1E293B] flex flex-col">
            <div className="h-14 px-4 border-b border-[#1E293B] flex items-center justify-between">
              <span className="text-sm font-bold text-[#F1F5F9]">AppleDFU Workbench</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-[#94A3B8] hover:text-white"
                aria-label="Close navigation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTo(item.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-md flex items-center gap-3 text-xs font-medium ${
                      isActive
                        ? 'bg-[#131922] border border-[#1E293B] text-[#F1F5F9]'
                        : 'text-[#94A3B8]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div
            className="flex-1 bg-black/60"
            onClick={() => setMobileNavOpen(false)}
          />
        </div>
      )}

      {/* Right Main Column: Clean Top Bar + Dedicated Full-Page View */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar */}
        <header className="sticky top-0 z-30 h-14 bg-[#0A0E14]/95 backdrop-blur-xs border-b border-[#1E293B] px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#94A3B8] hover:text-white rounded"
              aria-label="Open section menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs font-mono text-[#94A3B8] truncate">
              <span className="hidden sm:inline text-[#64748B]">Workbench</span>
              <span className="hidden sm:inline text-[#475569]">/</span>
              <span className="text-[#F1F5F9] font-sans font-semibold text-sm truncate">
                {currentNavMeta.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (!bridgeConnected) setOverlayDismissed(false);
                probeBridge();
              }}
              className={`flex items-center gap-2 px-3 py-1.5 text-xs font-mono font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                bridgeConnected
                  ? 'bg-[#10B981]/12 border-[#10B981]/40 text-[#34D399] hover:bg-[#10B981]/20'
                  : 'bg-[#F59E0B]/12 border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#F59E0B]/20'
              }`}
            >
              <RefreshCw className={`w-3 h-3 ${isProbingBridge ? 'animate-spin' : ''}`} />
              <span>
                {bridgeConnected
                  ? '● macOS Bridge :8765'
                  : '○ Setup Local Bridge'}
              </span>
            </button>
          </div>
        </header>

        {/* Toast Banner */}
        {toast && (
          <div className="px-6 pt-4 max-w-[1280px] w-full mx-auto">
            <div
              className={`px-4 py-2.5 rounded-md border text-xs font-mono flex items-center justify-between gap-3 ${
                toast.kind === 'error'
                  ? 'bg-[#EF4444]/12 border-[#EF4444]/40 text-[#FCA5A5]'
                  : toast.kind === 'success'
                  ? 'bg-[#10B981]/12 border-[#10B981]/40 text-[#34D399]'
                  : 'bg-[#3B82F6]/12 border-[#3B82F6]/40 text-[#93C5FD]'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-current opacity-75 hover:opacity-100 shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Dedicated Single-Page Content Area */}
        <main className="flex-1 max-w-[1280px] w-full mx-auto px-6 py-6">
          {activePage === 'active-target' && (
            <ActiveUsbTargetPage
              bridgeConnected={bridgeConnected}
              bridgeHealth={bridgeHealth}
              devices={devices}
              activeDevice={activeDevice}
              ecidLogMode={settings.ecidLogMode}
              ecidLogContent={ecidLogContent}
              isLoadingLog={isLoadingEcidLog}
              onSelectDevice={setSelectedEcid}
              onNavigatePage={navigateTo}
              onUpdateLogMode={handleUpdateLogMode}
              onCreateNewSessionFile={handleCreateNewSessionFile}
              onDownloadEcidLog={handleDownloadEcidLog}
              onRefreshEcidLog={fetchEcidLog}
              onSaveDeviceDetails={handleSaveDeviceDetails}
              onAddHistoryNote={handleAddHistoryNote}
            />
          )}

          {activePage === 'dfu-restore' && (
            <DfuRestorePage
              bridgeConnected={bridgeConnected}
              devices={devices}
              activeDevice={activeDevice}
              ipswFiles={ipswStatus?.files ?? []}
              selectedIpsw={selectedIpsw}
              isAutoSelected={Boolean(activeDevice && autoSelectedForEcid === activeDevice.ecid && selectedIpsw)}
              activeJob={activeJob}
              isDfuBusy={isDfuBusy}
              isAutoResolving={isAutoResolving}
              isAnalyzingMac={isAnalyzingMac}
              onSelectDevice={setSelectedEcid}
              onSelectIpsw={(fn) => {
                setSelectedIpswFilename(fn);
                setAutoSelectedForEcid(null);
              }}
              onEnterDfu={handleEnterDfu}
              onRevive={() => handleTriggerRestore('revive')}
              onOpenEraseModal={() => setShowEraseModal(true)}
              onAutoResolveIpsw={() => handleAutoResolveIpsw()}
              onAnalyzeWholeMac={() => handleAnalyzeWholeMac(false)}
              onDownloadEcidLog={handleDownloadEcidLog}
              onNavigatePage={navigateTo}
            />
          )}

          {activePage === 'ipsw-manager' && (
            <IpswManagerPage
              bridgeConnected={bridgeConnected}
              activeDevice={activeDevice}
              ipswStatus={ipswStatus}
              systemScan={systemScan}
              settings={settings}
              selectedIpswFilename={selectedIpsw?.filename ?? null}
              isCheckingOnline={isCheckingApple}
              isScanningMac={isScanningMac}
              isAnalyzingMac={isAnalyzingMac}
              isPullingSystem={isPullingSystem}
              isAutoResolving={isAutoResolving}
              isUploading={isUploadingIpsw}
              activeJob={activeJob}
              onSelectIpsw={(fn) => {
                setSelectedIpswFilename(fn);
                setAutoSelectedForEcid(null);
              }}
              onCheckAppleServers={(id) => fetchIpswStatus(id, true, activeDevice?.requiredFirmwareKind)}
              onAutoResolveIpsw={(id) => handleAutoResolveIpsw(id)}
              onAnalyzeWholeMac={() => handleAnalyzeWholeMac(false)}
              onDownloadLatest={handleDownloadLatestIpsw}
              onUploadIpsw={handleUploadIpsw}
              onDeleteIpsw={handleDeleteIpsw}
              onScanMacDrive={fetchSystemScan}
              onPullSystemIpsws={handlePullSystemIpsws}
              onUpdateScanSettings={handleUpdateSettings}
            />
          )}

          {activePage === 'serial-console' && (
            <SerialConsolePanel
              activeDevice={activeDevice}
              frames={serialFrames}
              serialActive={serialActive}
              serialPort={serialPort}
              availablePorts={availablePorts}
              activeLogFile={activeLogFile}
              bridgeConnected={bridgeConnected}
              onStartSerial={handleStartSerial}
              onStopSerial={handleStopSerial}
              onClearBuffer={() => setSerialFrames([])}
              onDownloadServerLog={handleDownloadServerLog}
            />
          )}

          {activePage === 'ecid-sessions' && (
            <RepairLogbookView
              records={dbRecords}
              savedLogs={savedLogs}
              bridgeConnected={bridgeConnected}
              onUpdateRecord={handleSaveDeviceDetails}
              onCreateNewSessionFile={handleCreateNewSessionFile}
              onDownloadEcidLog={handleDownloadEcidLog}
              onReadEcidLog={fetchEcidLogText}
              onDownloadSerialLog={handleDownloadServerLog}
            />
          )}

          {activePage === 'dfu-guide' && <DfuPortGuideView />}
        </main>
      </div>

      {/* Local Bridge Setup Overlay when unreachable */}
      {!bridgeConnected && !overlayDismissed && (
        <BridgeSetupOverlay
          bridgeUrl={BRIDGE_DISPLAY_URL}
          isProbing={isProbingBridge}
          lastError={bridgeProbeError}
          onRetryConnection={probeBridge}
          onDismiss={() => setOverlayDismissed(true)}
        />
      )}

      {/* Destructive Erase Confirmation Modal */}
      {showEraseModal && activeDevice && selectedIpsw && (
        <EraseConfirmModal
          device={activeDevice}
          ipsw={selectedIpsw}
          onConfirm={() => handleTriggerRestore('restore', 'RESTORE')}
          onCancel={() => setShowEraseModal(false)}
        />
      )}
    </div>
  );
}
