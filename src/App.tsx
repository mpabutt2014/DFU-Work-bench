import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Cpu, RefreshCw, Terminal } from 'lucide-react';
import { BridgeSetupOverlay } from './components/BridgeSetupOverlay';
import { DeviceTelemetryCard } from './components/DeviceTelemetryCard';
import { DfuPortGuideView } from './components/DfuPortGuideView';
import { EraseConfirmModal } from './components/EraseConfirmModal';
import { IpswCachePanel } from './components/IpswCachePanel';
import { RepairLogbookView } from './components/RepairLogbookView';
import { SerialConsolePanel } from './components/SerialConsolePanel';
import type {
  BridgeHealth,
  ConnectedDevice,
  DeviceDbRecord,
  IpswStatusResponse,
  RestoreJobState,
  SavedSerialLogFile,
  SerialCaptureMode,
  SerialLogFrame,
  WorkbenchTab,
} from './types';

const BRIDGE_HTTP =
  (import.meta.env.VITE_BRIDGE_URL as string | undefined)?.replace(/\/$/, '') ||
  'http://127.0.0.1:8765';

const BRIDGE_WS = BRIDGE_HTTP.replace(/^http/, 'ws');

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('workbench');
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [bridgeHealth, setBridgeHealth] = useState<BridgeHealth | null>(null);
  const [isProbingBridge, setIsProbingBridge] = useState(true);
  const [bridgeProbeError, setBridgeProbeError] = useState<string | null>(null);
  const [overlayDismissed, setOverlayDismissed] = useState(false);

  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [selectedEcid, setSelectedEcid] = useState<string | null>(null);
  const [dbRecords, setDbRecords] = useState<DeviceDbRecord[]>([]);
  const [ipswStatus, setIpswStatus] = useState<IpswStatusResponse | null>(null);
  const [selectedIpswFilename, setSelectedIpswFilename] = useState<string | null>(null);
  const [isCheckingApple, setIsCheckingApple] = useState(false);
  const [isUploadingIpsw, setIsUploadingIpsw] = useState(false);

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
  const [showCableHelper, setShowCableHelper] = useState(false);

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

  // Fetch local IPSW cache & optional Apple online check
  const fetchIpswStatus = useCallback(
    async (identifier?: string, checkOnline = false) => {
      if (checkOnline) setIsCheckingApple(true);
      try {
        const params = new URLSearchParams();
        if (identifier && identifier !== 'Unknown') {
          params.set('identifier', identifier);
        }
        if (checkOnline) {
          params.set('check_online', 'true');
        }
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
              ? 'Local IPSW cache matches Apple’s latest signed build.'
              : data.remoteLatest
              ? `New signed build v${data.remoteLatest.version} (${data.remoteLatest.buildId}) available.`
              : 'Checked Apple firmware catalog.'
          );
        }
      } catch (err) {
        if (checkOnline) {
          showToast('error', `Could not check IPSW catalog: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        if (checkOnline) setIsCheckingApple(false);
      }
    },
    [showToast]
  );

  const fetchDeviceDb = useCallback(async () => {
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/device-db`);
      if (!res.ok) return;
      const data = await res.json();
      setDbRecords(data.records ?? []);
    } catch {
      // Ignored when bridge offline
    }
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
      // Ignored when bridge offline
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
      setSerialActive(health.serialActive);
      setSerialPort(health.serialPort);

      await Promise.all([fetchIpswStatus(), fetchDeviceDb(), fetchSerialMetadata()]);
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
  }, [fetchDeviceDb, fetchIpswStatus, fetchSerialMetadata]);

  useEffect(() => {
    probeBridge();
  }, [probeBridge]);

  // Connect live WebSockets (/ws/telemetry, /ws/logs, /ws/serial) once bridge is reachable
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
          // Ignore malformed frame
        }
      };
      telemetryWs.onclose = () => {
        setBridgeConnected(false);
      };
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
                toolUsed: prev?.toolUsed ?? 'bridge',
                status: msg.status,
                logs: logs.slice(-80),
                updatedAt: msg.timestamp,
              };
            });
            if (msg.status === 'completed' || msg.status === 'failed') {
              fetchIpswStatus(activeDevice?.productType, false);
              fetchDeviceDb();
            }
          }
        } catch {
          // Ignore malformed frame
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
          // Ignore malformed frame
        }
      };
      wsRefs.current.serial = serialWs;
    } catch {
      // WebSocket init error handled by retry
    }

    return closeAll;
  }, [bridgeConnected, activeDevice?.productType, fetchDeviceDb, fetchIpswStatus]);

  // Action Handlers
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
        'success',
        data.verifiedDfu
          ? 'Target verified in DFU Mode (0x1227).'
          : 'USB-PD VDM command sent. Confirm DFU port connection.'
      );
      await fetchDeviceDb();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to enter DFU mode');
    } finally {
      setIsDfuBusy(false);
    }
  };

  const handleTriggerRestore = async (mode: 'revive' | 'restore', confirmErase?: string) => {
    if (!activeDevice || !selectedIpsw) return;
    setShowEraseModal(false);
    try {
      const res = await fetch(`${BRIDGE_HTTP}/api/ipsw/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ecid: activeDevice.ecid,
          ipswFilename: selectedIpsw.filename,
          mode,
          confirmErase,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `${mode} failed to start`);
      showToast(
        'info',
        `${mode === 'revive' ? 'Revive' : 'Erase & Restore'} started via ${data.toolUsed}.`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Restore request failed');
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
      showToast('error', 'Could not append repair note');
      return;
    }
    showToast('success', 'Repair log entry saved.');
    await fetchDeviceDb();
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
      showToast('info', `Caching ${data.filename} to ./ipsw_cache/...`);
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
      showToast('error', err instanceof Error ? err.message : 'Could not import IPSW file');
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
      await fetchIpswStatus(activeDevice?.productType, false);
    } catch {
      showToast('error', `Could not delete ${filename}`);
    }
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

  const isRestoreBusy =
    activeJob?.status === 'running' &&
    (activeJob.mode === 'revive' || activeJob.mode === 'restore');

  return (
    <div className="min-h-screen bg-[#0A0E14] text-[#F1F5F9] flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0A0E14]/95 backdrop-blur-xs border-b border-[#1E293B]">
        <div className="max-w-[1440px] mx-auto px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('workbench')}
            className="text-base font-bold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0 flex items-center gap-2.5"
          >
            <Cpu className="w-4 h-4 text-[#3B82F6] shrink-0" />
            AppleDFU &amp; Serial Workbench
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'workbench', label: 'Workbench' },
                { id: 'logbook', label: 'Repair Logbook' },
                { id: 'dfu-guide', label: 'DFU Port Guide' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === item.id
                    ? 'text-[#F1F5F9] border-[#3B82F6]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9] border-transparent'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Primary Bridge Connection Action */}
          <button
            type="button"
            onClick={() => {
              if (bridgeConnected) {
                probeBridge();
              } else {
                setOverlayDismissed(false);
                probeBridge();
              }
            }}
            className={`flex items-center gap-2 px-3.5 py-1.5 text-xs font-mono font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              bridgeConnected
                ? 'bg-[#10B981]/12 border-[#10B981]/40 text-[#34D399] hover:bg-[#10B981]/20'
                : 'bg-[#F59E0B]/12 border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#F59E0B]/20'
            }`}
          >
            <span>
              {bridgeConnected
                ? '● Connected to macOS Bridge :8765'
                : '○ Preview Mode — Run setup_and_run.sh'}
            </span>
          </button>
        </div>
      </header>

      {/* Sub-header Utility Ribbon (Mobile nav + Cable/DFU Port Helper + Bridge Tooling Status) */}
      <div className="border-b border-[#1E293B] bg-[#0F141C]">
        <div className="max-w-[1440px] mx-auto px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#94A3B8] font-mono">
            {bridgeConnected && bridgeHealth ? (
              <>
                <span className="text-[#CBD5E1]">
                  Host: {bridgeHealth.platform} ({bridgeHealth.arch})
                </span>
                <span className="text-[#475569]">·</span>
                <span>
                  macvdmtool: {bridgeHealth.tools.macvdmtool ? 'OK' : 'N/A'} / cfgutil:{' '}
                  {bridgeHealth.tools.cfgutil ? 'OK' : 'Fallback: idevicerestore'}
                </span>
                {bridgeHealth.demoMode && (
                  <>
                    <span className="text-[#475569]">·</span>
                    <span className="text-[#F59E0B]">Simulated Lab Mode</span>
                  </>
                )}
              </>
            ) : (
              <span>
                Offline UI inspection · Export project and run{' '}
                <span className="text-[#E2E8F0]">./setup_and_run.sh</span> on macOS to unlock USB-C VDM, IPSW Revive, and 115200 UART serial.
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            {bridgeConnected && bridgeHealth && (
              <button
                type="button"
                onClick={handleToggleDemoOnBridge}
                className="text-xs font-mono text-[#94A3B8] hover:text-[#F1F5F9] transition-colors whitespace-nowrap shrink-0"
              >
                {bridgeHealth.demoMode ? 'Switch to Live USB' : 'Enable Demo Devices'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowCableHelper((v) => !v)}
              className="flex items-center gap-1.5 text-xs text-[#94A3B8] hover:text-[#F1F5F9] transition-colors whitespace-nowrap shrink-0"
            >
              <Cable className="w-3.5 h-3.5 text-[#3B82F6]" />
              USB-C Cable &amp; DFU Port Tip
            </button>

            {!bridgeConnected && (
              <button
                type="button"
                onClick={() => setOverlayDismissed(false)}
                className="flex items-center gap-1.5 text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA] whitespace-nowrap shrink-0"
              >
                <Terminal className="w-3.5 h-3.5" />
                Open Setup Guide
              </button>
            )}
          </div>
        </div>

        {/* Inline Cable & DFU Port Helper Drawer */}
        {showCableHelper && (
          <div className="max-w-[1440px] mx-auto px-6 pb-3 pt-1 text-xs text-[#CBD5E1] flex flex-wrap items-center justify-between gap-3 border-t border-[#1E293B]/60">
            <p className="leading-relaxed">
              <strong className="text-[#F1F5F9]">Cable &amp; Port Check:</strong> Use a SuperSpeed USB 3.x or passive Thunderbolt 3/4 data cable (never a USB 2.0 charge cable) plugged directly into the target Mac&apos;s designated DFU port (left rear port near hinge/MagSafe on Apple Silicon MacBooks; left front port on Intel T2).
            </p>
            <button
              type="button"
              onClick={() => {
                setShowCableHelper(false);
                setActiveTab('dfu-guide');
              }}
              className="text-[#3B82F6] hover:text-[#60A5FA] font-medium whitespace-nowrap shrink-0"
            >
              View Full Mac DFU Port Table →
            </button>
          </div>
        )}
      </div>

      {/* Mobile Tab Switcher */}
      <div className="md:hidden border-b border-[#1E293B] bg-[#0A0E14] px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {(
          [
            { id: 'workbench', label: 'Workbench' },
            { id: 'logbook', label: 'Repair Logbook' },
            { id: 'dfu-guide', label: 'DFU Port Guide' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeTab === item.id
                ? 'bg-[#1E293B] text-[#F1F5F9]'
                : 'text-[#94A3B8]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Toast Notification Bar */}
      {toast && (
        <div className="max-w-[1440px] w-full mx-auto px-6 pt-4">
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
              className="text-current opacity-75 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Content Stage */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-5">
        {activeTab === 'workbench' && (
          <div className="space-y-5">
            {/* Upper 12-Column Asymmetric Workbench Split */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Column (4 cols): Active Device Telemetry, Switcher, Action Deck & Repair Notes */}
              <div className="lg:col-span-4">
                <DeviceTelemetryCard
                  devices={devices}
                  activeDevice={activeDevice}
                  onSelectDevice={setSelectedEcid}
                  bridgeConnected={bridgeConnected}
                  selectedIpsw={selectedIpsw}
                  isDfuBusy={isDfuBusy}
                  isRestoreBusy={Boolean(isRestoreBusy)}
                  onEnterDfu={handleEnterDfu}
                  onRevive={() => handleTriggerRestore('revive')}
                  onOpenEraseModal={() => setShowEraseModal(true)}
                  onSaveDeviceDetails={handleSaveDeviceDetails}
                  onAddHistoryNote={handleAddHistoryNote}
                />
              </div>

              {/* Right/Middle Column (8 cols): Local IPSW Cache & Firmware Manager */}
              <div className="lg:col-span-8">
                <IpswCachePanel
                  activeDevice={activeDevice}
                  ipswStatus={ipswStatus}
                  selectedIpswFilename={selectedIpsw?.filename ?? null}
                  onSelectIpsw={setSelectedIpswFilename}
                  bridgeConnected={bridgeConnected}
                  isCheckingOnline={isCheckingApple}
                  isUploading={isUploadingIpsw}
                  activeJob={activeJob}
                  onCheckAppleServers={() =>
                    fetchIpswStatus(activeDevice?.productType, true)
                  }
                  onDownloadLatest={handleDownloadLatestIpsw}
                  onUploadIpsw={handleUploadIpsw}
                  onDeleteIpsw={handleDeleteIpsw}
                />
              </div>
            </div>

            {/* Bottom Expandable Full-Width Panel: USB-C Serial & Boot Log Console */}
            <SerialConsolePanel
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
          </div>
        )}

        {activeTab === 'logbook' && (
          <RepairLogbookView
            records={dbRecords}
            savedLogs={savedLogs}
            bridgeConnected={bridgeConnected}
            onUpdateRecord={handleSaveDeviceDetails}
            onDownloadSerialLog={handleDownloadServerLog}
          />
        )}

        {activeTab === 'dfu-guide' && <DfuPortGuideView />}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-[#1E293B] bg-[#0A0E14]">
        <div className="max-w-[1440px] mx-auto px-6 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#64748B]">
          <span>AppleDFU &amp; Serial Workbench · Localhost macOS Hardware Lab</span>
          <button
            type="button"
            onClick={probeBridge}
            className="flex items-center gap-1.5 hover:text-[#CBD5E1] transition-colors font-mono"
          >
            <RefreshCw className={`w-3 h-3 ${isProbingBridge ? 'animate-spin' : ''}`} />
            {BRIDGE_HTTP}
          </button>
        </div>
      </footer>

      {/* Setup Guide Overlay when Local Bridge is Unreachable */}
      {!bridgeConnected && !overlayDismissed && (
        <BridgeSetupOverlay
          bridgeUrl={BRIDGE_HTTP}
          isProbing={isProbingBridge}
          lastError={bridgeProbeError}
          onRetryConnection={probeBridge}
          onDismiss={() => setOverlayDismissed(true)}
        />
      )}

      {/* Destructive Erase & Restore Confirmation Modal */}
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
