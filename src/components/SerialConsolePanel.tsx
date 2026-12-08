import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { GlassWorkbenchIcon } from './GlassIcons';
import type {
  ConnectedDevice,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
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
}

const BAUD_OPTIONS: SerialBaudRate[] = [115200, 230400, 460800, 921600];
const QUICK_UART_CMDS = ['help', 'printenv', 'devicetree', 'reset'];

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
}) => {
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [txInput, setTxInput] = useState('');
  const [sendingTx, setSendingTx] = useState(false);
  const [startingMode, setStartingMode] = useState<SerialCaptureMode | null>(null);

  const terminalEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!paused && terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: 'auto' });
    }
  }, [frames.length, paused]);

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

  const toggleTag = (tag: string) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleStart = async (mode: SerialCaptureMode) => {
    setStartingMode(mode);
    try {
      await onStartSerial(mode, selectedPort || undefined);
    } finally {
      setStartingMode(null);
    }
  };

  const handleTxSubmit = async (cmd: string) => {
    const clean = cmd.trim();
    if (!clean) return;
    setSendingTx(true);
    try {
      await onSendSerial(clean);
      setTxInput('');
    } finally {
      setSendingTx(false);
    }
  };

  const exportLocalTranscript = () => {
    const text = frames
      .map((f) => `[${f.timestamp}] [${f.source}] ${f.line}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeLogFile || `serial_${activeDevice?.serialNumber || 'capture'}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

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
              Trigger 1.2V SBU1/SBU2 debug UART via macvdmtool, stream iBoot/BridgeOS/XNU logs, and send live UART commands.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <span className={serialActive ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-[var(--wb-text-muted)]'}>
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
            {/* Port Picker */}
            <select
              value={selectedPort}
              onChange={(e) => setSelectedPort(e.target.value)}
              aria-label="Serial Port"
              className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none"
            >
              <option value="">Auto-detect /dev/cu.*</option>
              {availablePorts.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            {/* Baud Rate Picker */}
            <select
              value={baudrate}
              onChange={(e) => onChangeBaudrate(Number(e.target.value) as SerialBaudRate)}
              aria-label="UART Baud Rate"
              className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2.5 py-2 font-mono text-xs text-[var(--wb-text)] focus:border-blue-500 focus:outline-none"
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
            <div className="relative min-w-[200px]">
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
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs whitespace-nowrap shrink-0 transition-colors ${
                paused
                  ? 'border-amber-600/45 bg-amber-500/15 text-amber-800 dark:border-amber-500/50 dark:text-amber-300'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
              }`}
            >
              {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              onClick={exportLocalTranscript}
              disabled={frames.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2.5 py-1.5 text-xs text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={onClearConsole}
              className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
              title="Clear console buffer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Terminal Output Viewport + Live UART TX Bar (intentionally dark log well) */}
      <section className="rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-4 py-2 font-mono text-[11px] text-slate-400">
          <span className="tabular-nums">
            Showing {filteredFrames.length} / {frames.length} lines
            {activeLogFile ? ` · Recording -> ./serial_logs/${activeLogFile}` : ''}
          </span>
          <span>1.2V SBU1/SBU2 · UTF-8</span>
        </div>

        <div className="h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed space-y-1">
          {filteredFrames.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-slate-500">
              <Terminal className="h-7 w-7 text-slate-600 mb-2" />
              <div className="text-xs font-medium text-slate-400">
                {frames.length === 0
                  ? 'Console ready — click "Attach 1.2V UART" or "Reboot + Boot Serial" to stream iBoot logs.'
                  : 'No log lines match the active filter.'}
              </div>
            </div>
          ) : (
            filteredFrames.map((f) => {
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
          <div ref={terminalEndRef} />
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
            onChange={(e) => setTxInput(e.target.value)}
            disabled={!serialActive}
            placeholder={
              serialActive
                ? 'Send interactive iBoot / serial shell command (e.g. help, printenv, reset)...'
                : 'Attach UART console to enable interactive TX commands...'
            }
            className="flex-1 min-w-[200px] bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
          />
          <div className="flex items-center gap-1.5">
            {QUICK_UART_CMDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={!serialActive || sendingTx}
                onClick={() => void handleTxSubmit(cmd)}
                className="rounded border border-slate-700 bg-slate-800/80 px-2 py-1 font-mono text-[11px] text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-35 whitespace-nowrap shrink-0"
              >
                {cmd}
              </button>
            ))}
            <button
              type="submit"
              disabled={!serialActive || sendingTx || !txInput.trim()}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Send className="h-3 w-3" />
              <span>Send</span>
            </button>
          </div>
        </form>
      </section>

      {/* Saved Serial Log Files */}
      {savedLogs.length > 0 && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--wb-text)]">
            Saved Serial Captures (./serial_logs)
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {savedLogs.slice(0, 9).map((log) => (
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
    </div>
  );
};
