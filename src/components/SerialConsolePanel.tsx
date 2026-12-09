import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { GlassWorkbenchIcon } from './GlassIcons';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  ConnectedDevice,
  PanicAnalysisReport,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
  SerialPortMeta,
} from '../types';
import {
  SERIAL_FILTER_TAGS,
  formatBytes,
  formatTimestampShort,
} from '../data/dfuPorts';

interface SerialConsolePanelProps {
  frames: SerialLogFrame[];
  serialActive: boolean;
  serialPort: string | null;
  availablePorts: string[];
  activeLogFile: string | null;
  savedLogs: SavedSerialLogFile[];
  activeDevice: ConnectedDevice | null;
  useElevation: boolean;
  baudrate: SerialBaudRate;
  onChangeBaudrate: (b: SerialBaudRate) => void;
  onStartSerial: (mode: SerialCaptureMode, port?: string) => Promise<void>;
  onStopSerial: () => Promise<void>;
  onSendSerial: (command: string) => Promise<void>;
  onRefreshPorts: () => Promise<void>;
  onClearConsole: () => void;
  apiBaseUrl: string;
  previewMode?: boolean;
  authToken?: string | null;
  portDetails?: SerialPortMeta[];
}

const BAUD_OPTIONS: SerialBaudRate[] = [115200, 230400, 460800, 921600];
const QUICK_UART_CMDS = ['help', 'printenv', 'devicetree', 'reset'];
const RENDER_WINDOW_SIZE = 400;

export const SerialConsolePanel: React.FC<SerialConsolePanelProps> = ({
  frames,
  serialActive,
  serialPort,
  availablePorts,
  activeLogFile,
  savedLogs,
  activeDevice,
  baudrate,
  onChangeBaudrate,
  onStartSerial,
  onStopSerial,
  onSendSerial,
  onRefreshPorts,
  onClearConsole,
  apiBaseUrl,
  previewMode = false,
  authToken = null,
  portDetails = [],
}) => {
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [activeMode, setActiveMode] = useState<SerialCaptureMode | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [autoPausedByScroll, setAutoPausedByScroll] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [showAllSavedLogs, setShowAllSavedLogs] = useState(false);

  const [txInput, setTxInput] = useState('');
  const [txHistory, setTxHistory] = useState<string[]>([]);
  const [txHistoryIdx, setTxHistoryIdx] = useState<number>(-1);
  const [sendingTx, setSendingTx] = useState(false);
  const [startingMode, setStartingMode] = useState<SerialCaptureMode | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  // Inline Panic / Fault analysis
  const [analyzingPanic, setAnalyzingPanic] = useState(false);
  const [panicAnalysis, setPanicAnalysis] = useState<PanicAnalysisReport | null>(null);
  const [panicError, setPanicError] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const isSyslogMode =
    serialActive &&
    (activeMode === 'idevicesyslog' ||
      (serialPort ?? '').toLowerCase().includes('syslog'));

  const portMetaMap = useMemo(() => {
    const map = new Map<string, SerialPortMeta>();
    for (const meta of portDetails) {
      map.set(meta.path, meta);
    }
    return map;
  }, [portDetails]);

  const activePortMeta = useMemo(() => {
    const key = serialActive ? serialPort || selectedPort : selectedPort;
    if (!key) return null;
    return portMetaMap.get(key) ?? null;
  }, [serialActive, serialPort, selectedPort, portMetaMap]);

  const panicCount = useMemo(
    () => frames.filter((f) => f.severity === 'panic').length,
    [frames]
  );
  const errorCount = useMemo(
    () => frames.filter((f) => f.severity === 'error').length,
    [frames]
  );

  const filteredFrames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return frames.filter((f) => {
      if (onlyErrors && f.severity !== 'panic' && f.severity !== 'error') {
        return false;
      }
      if (activeTags.length > 0) {
        const lineLow = f.line.toLowerCase();
        const matchesTag = activeTags.some(
          (tag) =>
            f.matchedTags.includes(tag) || lineLow.includes(tag.toLowerCase())
        );
        if (!matchesTag) return false;
      }
      if (q && !f.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [frames, onlyErrors, activeTags, searchQuery]);

  const hasActiveFilter =
    onlyErrors || activeTags.length > 0 || searchQuery.trim().length > 0;

  const hiddenOlderCount = showAllFrames
    ? 0
    : Math.max(0, filteredFrames.length - RENDER_WINDOW_SIZE);

  const visibleFrames = useMemo(() => {
    if (showAllFrames || filteredFrames.length <= RENDER_WINDOW_SIZE) {
      return filteredFrames;
    }
    return filteredFrames.slice(-RENDER_WINDOW_SIZE);
  }, [filteredFrames, showAllFrames]);

  const lastFrameId = visibleFrames.length > 0 ? visibleFrames[visibleFrames.length - 1].id : '';

  // Container-local auto-scroll (never scrolls the outer page via scrollIntoView)
  useEffect(() => {
    if (paused || autoPausedByScroll) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [lastFrameId, visibleFrames.length, paused, autoPausedByScroll]);

  const handleViewportScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom > 36) {
      if (!autoPausedByScroll) setAutoPausedByScroll(true);
    } else if (autoPausedByScroll) {
      setAutoPausedByScroll(false);
    }
  };

  const jumpToBottom = () => {
    setPaused(false);
    setAutoPausedByScroll(false);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const toggleTag = (tag: string) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleStart = async (mode: SerialCaptureMode) => {
    setStartingMode(mode);
    try {
      setActiveMode(mode);
      await onStartSerial(mode, selectedPort || undefined);
    } finally {
      setStartingMode(null);
    }
  };

  const executeTx = async (rawCmd: string, recordHistory = true) => {
    if (!serialActive || isSyslogMode) return;
    setSendingTx(true);
    try {
      await onSendSerial(rawCmd);
      if (recordHistory && rawCmd.trim()) {
        setTxHistory((prev) => {
          const next = prev[prev.length - 1] === rawCmd.trim() ? prev : [...prev.slice(-49), rawCmd.trim()];
          return next;
        });
      }
      setTxHistoryIdx(-1);
      setTxInput('');
    } finally {
      setSendingTx(false);
    }
  };

  const handleTxSubmit = async (cmd: string) => {
    if (!serialActive || isSyslogMode || sendingTx) return;
    const clean = cmd.trim();
    // Intercept destructive reset command for confirmation
    if (clean.toLowerCase() === 'reset') {
      setConfirmResetOpen(true);
      return;
    }
    // Allow empty Enter to wake iBoot prompt
    await executeTx(clean, clean.length > 0);
  };

  const handleTxKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (txHistory.length === 0) return;
      e.preventDefault();
      const nextIdx =
        txHistoryIdx === -1 ? txHistory.length - 1 : Math.max(0, txHistoryIdx - 1);
      setTxHistoryIdx(nextIdx);
      setTxInput(txHistory[nextIdx] ?? '');
    } else if (e.key === 'ArrowDown') {
      if (txHistoryIdx === -1) return;
      e.preventDefault();
      if (txHistoryIdx >= txHistory.length - 1) {
        setTxHistoryIdx(-1);
        setTxInput('');
      } else {
        const nextIdx = txHistoryIdx + 1;
        setTxHistoryIdx(nextIdx);
        setTxInput(txHistory[nextIdx] ?? '');
      }
    }
  };

  const exportTranscript = (sourceFrames: SerialLogFrame[], suffix: string) => {
    const text = sourceFrames
      .map((f) => `[${f.timestamp}] [${f.source}] ${f.line}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const baseName =
      activeLogFile?.replace(/\.log$/i, '') ||
      `serial_${activeDevice?.serialNumber || 'capture'}`;
    a.download = `${baseName}${suffix}.log`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleAnalyzePanic = async () => {
    if (frames.length === 0 || analyzingPanic) return;
    setAnalyzingPanic(true);
    setPanicError(null);
    try {
      const sample = (hasActiveFilter ? filteredFrames : frames)
        .slice(-500)
        .map((f) => f.line)
        .join('\n');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(`${apiBaseUrl}/api/diagnostics/panic-analyze`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: sample }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from panic analyzer`);
      }
      const data = (await res.json()) as PanicAnalysisReport;
      setPanicAnalysis(data);
    } catch (err) {
      setPanicError(
        err instanceof Error
          ? err.message
          : 'Could not analyze terminal output for panic signatures.'
      );
    } finally {
      setAnalyzingPanic(false);
    }
  };

  const displayedSavedLogs = showAllSavedLogs ? savedLogs : savedLogs.slice(0, 9);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="serial-console" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              USB-C Boot Serial &amp; UART Console
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Trigger 1.2V SBU1/SBU2 debug UART via macvdmtool, stream iBoot/BridgeOS/XNU logs, analyze panics, and send live UART commands.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <span
            className={
              serialActive
                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                : 'text-[var(--wb-text-muted)]'
            }
          >
            {serialActive ? `LIVE · ${serialPort ?? 'UART'}` : 'CONSOLE IDLE'}
          </span>
          <span className="text-[var(--wb-border-strong)]">·</span>
          <span className="text-[var(--wb-text-secondary)] tabular-nums">{baudrate} 8N1</span>
          {(panicCount > 0 || errorCount > 0) && (
            <>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <button
                type="button"
                onClick={() => setOnlyErrors((v) => !v)}
                className="inline-flex items-center gap-1 text-red-700 hover:text-red-600 dark:text-red-400 dark:hover:text-red-300"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                <span>
                  {panicCount} Panic / {errorCount} Err
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Capture Control Bar */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={startingMode !== null}
              onClick={() => void handleStart('attach')}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{startingMode === 'attach' ? 'Attaching...' : 'Attach 1.2V UART'}</span>
            </button>

            <button
              type="button"
              disabled={startingMode !== null}
              onClick={() => void handleStart('reboot_serial')}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-600/45 bg-amber-500/12 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-500/20 dark:border-amber-500/50 dark:text-amber-300 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>Reboot + Boot Serial</span>
            </button>

            <button
              type="button"
              disabled={startingMode !== null}
              onClick={() => void handleStart('idevicesyslog')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <span>idevicesyslog</span>
            </button>

            {serialActive && (
              <button
                type="button"
                onClick={() => void onStopSerial()}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-600/50 bg-red-500/12 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-500/20 dark:border-red-500/60 dark:text-red-300 whitespace-nowrap shrink-0 transition-colors"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Port Picker (locked while streaming) */}
            <select
              value={selectedPort}
              disabled={serialActive}
              onChange={(e) => setSelectedPort(e.target.value)}
              aria-label="Serial Port"
              title={serialActive ? 'Stop serial capture to change port' : 'Select UART serial port'}
              className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none disabled:opacity-50"
            >
              <option value="">Auto-detect /dev/cu.*</option>
              {availablePorts.map((p) => {
                const meta = portMetaMap.get(p);
                const badge = meta?.isAppleDebug
                  ? ' [Apple Debug]'
                  : meta?.vid && meta?.pid
                    ? ` [${meta.vid}:${meta.pid}]`
                    : '';
                return (
                  <option key={p} value={p}>
                    {p}
                    {badge}
                  </option>
                );
              })}
            </select>

            {/* Baud Rate Picker (locked while streaming) */}
            <select
              value={baudrate}
              disabled={serialActive}
              onChange={(e) => onChangeBaudrate(Number(e.target.value) as SerialBaudRate)}
              aria-label="UART Baud Rate"
              title={serialActive ? 'Stop serial capture to change baud rate' : 'Select UART baud rate'}
              className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none disabled:opacity-50"
            >
              {BAUD_OPTIONS.map((b) => (
                <option key={b} value={b}>
                  {b} baud
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void onRefreshPorts()}
              className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-2 text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
              title="Rescan /dev/cu.* ports"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Selected Port Hardware Metadata Strip */}
        {activePortMeta && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-1.5 font-mono text-[11px] text-[var(--wb-text-secondary)]">
            <span className="font-semibold text-[var(--wb-text)]">{activePortMeta.path}</span>
            {activePortMeta.isAppleDebug && (
              <span className="rounded border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                Apple Debug UART
              </span>
            )}
            {activePortMeta.vid && activePortMeta.pid && (
              <span className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-1.5 py-0.5 text-[10px]">
                VID:PID {activePortMeta.vid}:{activePortMeta.pid}
              </span>
            )}
            {activePortMeta.manufacturer && (
              <span className="text-[var(--wb-text-muted)]">{activePortMeta.manufacturer}</span>
            )}
            {activePortMeta.description && (
              <span className="text-[var(--wb-text-muted)] truncate">
                · {activePortMeta.description}
              </span>
            )}
          </div>
        )}

        {/* Filter & Search Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--wb-border)] pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SERIAL_FILTER_TAGS.map((tag) => {
              const active = activeTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? tag === 'panic' || tag === 'error'
                        ? 'border-red-600/50 bg-red-500/12 text-red-800 dark:border-red-500/60 dark:text-red-300 font-medium'
                        : 'border-blue-600/50 bg-blue-500/12 text-blue-800 dark:border-blue-500/60 dark:text-blue-300 font-medium'
                      : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setOnlyErrors((v) => !v)}
              className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                onlyErrors
                  ? 'border-red-600/50 bg-red-500/12 text-red-800 dark:border-red-500/60 dark:text-red-300 font-medium'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
              }`}
            >
              Errors Only
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--wb-text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter terminal output..."
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={frames.length === 0 || analyzingPanic}
              onClick={() => void handleAnalyzePanic()}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/12 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-300 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
            >
              {analyzingPanic ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>{analyzingPanic ? 'Analyzing...' : 'Analyze Panic / Faults'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (paused || autoPausedByScroll) {
                  jumpToBottom();
                } else {
                  setPaused(true);
                }
              }}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs whitespace-nowrap shrink-0 transition-colors ${
                paused || autoPausedByScroll
                  ? 'border-amber-600/45 bg-amber-500/15 text-amber-800 dark:border-amber-500/50 dark:text-amber-300'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
              }`}
            >
              {paused || autoPausedByScroll ? (
                <Play className="h-3 w-3" />
              ) : (
                <Pause className="h-3 w-3" />
              )}
              <span>{paused || autoPausedByScroll ? 'Resume' : 'Pause'}</span>
            </button>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => exportTranscript(filteredFrames, '_filtered')}
                disabled={filteredFrames.length === 0}
                className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-700 hover:bg-blue-500/20 dark:text-blue-300 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Download className="h-3 w-3" />
                <span>Export Filtered</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => exportTranscript(frames, '')}
              disabled={frames.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2.5 py-1.5 text-xs text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClearConsole();
                setPanicAnalysis(null);
                setPanicError(null);
              }}
              className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
              title="Clear console buffer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Inline Panic / Fault Analysis Banner */}
      {(panicError || panicAnalysis) && (
        <section className="rounded-lg border border-amber-500/40 bg-[var(--wb-surface)] p-4 space-y-3 animate-modal-enter">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
              <Sparkles className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span>UART / Syslog Board-Level Panic &amp; Fault Analysis</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setPanicAnalysis(null);
                setPanicError(null);
              }}
              aria-label="Dismiss panic analysis"
              className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {panicError && (
            <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{panicError}</span>
            </div>
          )}

          {panicAnalysis && (
            <div className="space-y-2.5">
              <div className="text-xs text-[var(--wb-text-secondary)]">
                {panicAnalysis.summary}
                {panicAnalysis.soc && (
                  <span className="ml-2 font-mono text-[11px] text-[var(--wb-text-muted)]">
                    · SoC: {panicAnalysis.soc}
                  </span>
                )}
              </div>
              {panicAnalysis.findings.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {panicAnalysis.findings.map((finding) => (
                    <div
                      key={finding.id}
                      className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--wb-text)]">
                          {finding.title}
                        </span>
                        <span className="font-mono text-[10px] uppercase text-amber-700 dark:text-amber-300">
                          {finding.subsystem} · {finding.severity}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--wb-text-secondary)] leading-relaxed">
                        {finding.likelyCause}
                      </p>
                      {finding.actions.length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[var(--wb-text)]">
                          {finding.actions.slice(0, 3).map((act, i) => (
                            <li key={i}>{act}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Terminal Output Viewport + Live UART TX Bar */}
      <section className="relative rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-4 py-2 font-mono text-[11px] text-slate-400">
          <span className="tabular-nums">
            Showing {visibleFrames.length}
            {hiddenOlderCount > 0 ? ` (latest ${RENDER_WINDOW_SIZE} of ${filteredFrames.length})` : ''} /{' '}
            {frames.length} lines
            {activeLogFile ? ` · Recording -> ./serial_logs/${activeLogFile}` : ''}
          </span>
          <div className="flex items-center gap-3">
            {hiddenOlderCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllFrames(true)}
                className="text-blue-400 hover:text-blue-300 underline underline-offset-2"
              >
                Show older (+{hiddenOlderCount})
              </button>
            )}
            {showAllFrames && filteredFrames.length > RENDER_WINDOW_SIZE && (
              <button
                type="button"
                onClick={() => setShowAllFrames(false)}
                className="text-slate-400 hover:text-slate-200 underline underline-offset-2"
              >
                Window latest {RENDER_WINDOW_SIZE}
              </button>
            )}
            <span>1.2V SBU1/SBU2 · UTF-8</span>
          </div>
        </div>

        <div className="relative">
          <div
            ref={scrollContainerRef}
            onScroll={handleViewportScroll}
            className="h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed space-y-1"
          >
            {visibleFrames.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-slate-500">
                <Terminal className="h-7 w-7 text-slate-600 mb-2" />
                <div className="text-xs font-medium text-slate-400">
                  {frames.length === 0
                    ? 'Console ready — click "Attach 1.2V UART" or "Reboot + Boot Serial" to stream iBoot logs.'
                    : 'No log lines match the active filter.'}
                </div>
              </div>
            ) : (
              visibleFrames.map((f) => {
                const rowClass =
                  f.severity === 'panic'
                    ? 'bg-red-500/15 text-red-300 px-2 py-0.5 rounded'
                    : f.severity === 'error'
                      ? 'text-red-400'
                      : f.severity === 'warn'
                        ? 'text-amber-300'
                        : f.source === 'system'
                          ? 'text-blue-300'
                          : 'text-slate-200';
                return (
                  <div key={f.id} className={`flex items-start gap-3 ${rowClass}`}>
                    <span className="text-slate-500 select-none shrink-0 tabular-nums">
                      {formatTimestampShort(f.timestamp)}
                    </span>
                    <span className="text-slate-500 uppercase text-[10px] mt-0.5 w-12 shrink-0 select-none">
                      {f.source}
                    </span>
                    <span className="break-all flex-1">{f.line}</span>
                  </div>
                );
              })
            )}
          </div>

          {(autoPausedByScroll || paused) && visibleFrames.length > 0 && (
            <button
              type="button"
              onClick={jumpToBottom}
              className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-full border border-blue-500/50 bg-slate-900/95 px-3 py-1.5 font-mono text-[11px] font-medium text-blue-300 shadow-lg hover:bg-slate-800"
            >
              <ArrowDown className="h-3 w-3" />
              <span>Jump to bottom</span>
            </button>
          )}
        </div>

        {/* Interactive UART TX Command Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleTxSubmit(txInput);
          }}
          className="flex flex-wrap items-center gap-2 border-t border-slate-800 bg-slate-900/95 px-4 py-2.5"
        >
          <span className="font-mono text-xs font-semibold text-blue-400 select-none">
            UART TX&gt;
          </span>
          <input
            type="text"
            value={txInput}
            onChange={(e) => {
              setTxInput(e.target.value);
              setTxHistoryIdx(-1);
            }}
            onKeyDown={handleTxKeyDown}
            disabled={!serialActive || isSyslogMode}
            placeholder={
              isSyslogMode
                ? 'TX disabled during read-only idevicesyslog stream...'
                : serialActive
                  ? 'Send iBoot/UART command (Enter alone wakes prompt; Up/Down for history)...'
                  : 'Attach UART console to enable interactive TX commands...'
            }
            className="flex-1 min-w-[200px] bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!serialActive || isSyslogMode || sendingTx}
              onClick={() => void executeTx('\x03', false)}
              title="Send Ctrl+C (ETX 0x03) interrupt"
              className="rounded border border-amber-500/45 bg-amber-500/12 px-2 py-1 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20 disabled:opacity-35 whitespace-nowrap shrink-0"
            >
              Ctrl+C
            </button>
            {QUICK_UART_CMDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={!serialActive || isSyslogMode || sendingTx}
                onClick={() => void handleTxSubmit(cmd)}
                className={`rounded border px-2 py-1 font-mono text-[11px] disabled:opacity-35 whitespace-nowrap shrink-0 ${
                  cmd === 'reset'
                    ? 'border-red-500/45 bg-red-500/12 text-red-300 hover:bg-red-500/20'
                    : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                {cmd}
              </button>
            ))}
            <button
              type="submit"
              disabled={!serialActive || isSyslogMode || sendingTx}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Send className="h-3 w-3" />
              <span>{txInput.trim() ? 'Send' : 'Wake (↵)'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Saved Serial Log Files */}
      {savedLogs.length > 0 && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--wb-text)]">
              Saved Serial Captures (./serial_logs · {savedLogs.length})
            </h3>
            {savedLogs.length > 9 && (
              <button
                type="button"
                onClick={() => setShowAllSavedLogs((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400"
              >
                {showAllSavedLogs ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    <span>Show less</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span>Show all ({savedLogs.length})</span>
                  </>
                )}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {displayedSavedLogs.map((log) => (
              <div
                key={log.filename}
                className="flex items-center justify-between gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[var(--wb-text)] truncate">{log.filename}</div>
                  <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                    {formatBytes(log.sizeBytes)}
                  </div>
                </div>
                {!previewMode && (
                  <a
                    href={`${apiBaseUrl}/api/serial/logs/${encodeURIComponent(log.filename)}`}
                    download={log.filename}
                    className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                  >
                    .log
                  </a>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Confirm Destructive UART Reset */}
      <ConfirmDialog
        open={confirmResetOpen}
        title="Send Destructive UART 'reset' Command?"
        description="Sending 'reset' over 1.2V UART immediately hard-reboots the connected Apple target. This can interrupt an active boot stage or iBoot shell session."
        confirmLabel="Send reset"
        cancelLabel="Cancel"
        tone="danger"
        onCancel={() => setConfirmResetOpen(false)}
        onConfirm={async () => {
          setConfirmResetOpen(false);
          await executeTx('reset', true);
        }}
      />
    </div>
  );
};
