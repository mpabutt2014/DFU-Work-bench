import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Search,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { SERIAL_FILTER_TAGS, formatTimestampShort } from '../data/dfuPorts';
import type { SerialCaptureMode, SerialLogFrame } from '../types';

interface SerialConsolePanelProps {
  frames: SerialLogFrame[];
  serialActive: boolean;
  serialPort: string | null;
  availablePorts: string[];
  activeLogFile: string | null;
  bridgeConnected: boolean;
  onStartSerial: (mode: SerialCaptureMode, port?: string) => void;
  onStopSerial: () => void;
  onClearBuffer: () => void;
  onDownloadServerLog: (filename: string) => void;
}

export function SerialConsolePanel({
  frames,
  serialActive,
  serialPort,
  availablePorts,
  activeLogFile,
  bridgeConnected,
  onStartSerial,
  onStopSerial,
  onClearBuffer,
  onDownloadServerLog,
}: SerialConsolePanelProps) {
  const [captureMode, setCaptureMode] = useState<SerialCaptureMode>('attach');
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [copiedPanic, setCopiedPanic] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pausedSnapshotRef = useRef<SerialLogFrame[] | null>(null);

  // When paused, freeze visible lines so user can inspect without dropping background frames
  const visibleSourceFrames = useMemo(() => {
    if (paused) {
      if (!pausedSnapshotRef.current) {
        pausedSnapshotRef.current = frames;
      }
      return pausedSnapshotRef.current;
    }
    pausedSnapshotRef.current = null;
    return frames;
  }, [frames, paused]);

  const filteredFrames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visibleSourceFrames.filter((f) => {
      if (activeTags.length > 0) {
        const hasTag = activeTags.some((tag) =>
          f.matchedTags.some((mt) => mt.toLowerCase() === tag.toLowerCase()) ||
          f.line.toLowerCase().includes(tag.toLowerCase())
        );
        if (!hasTag) return false;
      }
      if (q && !f.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [visibleSourceFrames, activeTags, searchQuery]);

  useEffect(() => {
    if (autoScroll && !paused && viewportRef.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    }
  }, [filteredFrames, autoScroll, paused]);

  const toggleTag = (tag: string) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleSaveLocalLog = () => {
    if (activeLogFile && bridgeConnected) {
      onDownloadServerLog(activeLogFile);
      return;
    }
    const content = frames
      .map((f) => `[${f.timestamp}] [${f.source}] ${f.line}`)
      .join('\n');
    const blob = new Blob([content || 'No serial log lines captured.\n'], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `appledfu_serial_${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyPanicStack = async () => {
    const panicLines = frames.filter(
      (f) =>
        f.severity === 'panic' ||
        f.severity === 'error' ||
        f.matchedTags.includes('panic') ||
        f.line.toLowerCase().includes('panic') ||
        f.line.toLowerCase().includes('backtrace')
    );
    const payload =
      panicLines.length > 0
        ? panicLines.map((f) => `[${formatTimestampShort(f.timestamp)}] ${f.line}`).join('\n')
        : frames
            .slice(-30)
            .map((f) => `[${formatTimestampShort(f.timestamp)}] ${f.line}`)
            .join('\n');
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedPanic(true);
      setTimeout(() => setCopiedPanic(false), 1800);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const panicCount = useMemo(
    () => frames.filter((f) => f.severity === 'panic' || f.severity === 'error').length,
    [frames]
  );

  return (
    <section
      className={`bg-[#131922] border border-[#1E293B] rounded-lg flex flex-col ${
        expanded ? 'min-h-[640px]' : 'min-h-[380px]'
      }`}
    >
      {/* Top Control Header */}
      <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold text-[#F1F5F9] tracking-tight flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#3B82F6]" />
            USB-C UART &amp; Boot Serial Log Console
          </h2>
          <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
            {serialActive ? (
              <span className="text-[#10B981]">
                ● STREAMING 115200 8N1 · {serialPort || '/dev/cu.debug-console'}
              </span>
            ) : (
              '○ IDLE · 115200 BAUD'
            )}
          </span>
          {activeLogFile && (
            <span className="text-xs font-mono text-[#64748B] truncate max-w-[220px]">
              · ./serial_logs/{activeLogFile}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Capture Mode Segmented Selector */}
          <div className="flex items-center p-0.5 bg-[#0A0E14] border border-[#1E293B] rounded-md">
            {(
              [
                { id: 'attach', label: 'Live Serial Attach' },
                { id: 'reboot_serial', label: 'Reboot & Capture Boot Log' },
                { id: 'idevicesyslog', label: 'iOS Syslog' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCaptureMode(opt.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  captureMode === opt.id
                    ? 'bg-[#1E293B] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {availablePorts.length > 0 && captureMode !== 'idevicesyslog' && (
            <select
              aria-label="Serial port override"
              value={selectedPort}
              onChange={(e) => setSelectedPort(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
            >
              <option value="">Auto-detect (/dev/cu.debug-console)</option>
              {availablePorts.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}

          {/* Primary One-Click Trigger */}
          {serialActive ? (
            <button
              type="button"
              onClick={onStopSerial}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#FCA5A5] bg-[#EF4444]/20 hover:bg-[#EF4444]/30 border border-[#EF4444]/40 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Capture
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onStartSerial(captureMode, selectedPort || undefined)}
              disabled={!bridgeConnected}
              className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Terminal className="w-3.5 h-3.5" />
              One-Click Read USB-C Terminal Logs
            </button>
          )}
        </div>
      </div>

      {/* Filter & Utility Toolbar */}
      <div className="px-5 py-2.5 bg-[#0F141C] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        {/* Search + Keyword Filter Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter boot logs..."
              className="w-44 pl-8 pr-2.5 py-1 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {SERIAL_FILTER_TAGS.map((tag) => {
              const active = activeTags.includes(tag);
              const isCritical = tag === 'panic' || tag === 'error';
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={`px-2 py-1 text-[11px] font-mono rounded border transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? isCritical
                        ? 'bg-[#EF4444]/20 border-[#EF4444]/60 text-[#FCA5A5]'
                        : 'bg-[#3B82F6]/20 border-[#3B82F6]/60 text-[#93C5FD]'
                      : 'bg-[#0A0E14] border-[#1E293B] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#334155]'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
            {activeTags.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTags([])}
                className="px-2 py-1 text-[11px] text-[#94A3B8] hover:text-white"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Buffer & Export Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors whitespace-nowrap shrink-0 ${
              autoScroll
                ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#34D399]'
                : 'bg-[#0A0E14] border-[#1E293B] text-[#94A3B8]'
            }`}
          >
            Auto-Scroll: {autoScroll ? 'ON' : 'OFF'}
          </button>

          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-[#CBD5E1] bg-[#0A0E14] border border-[#1E293B] hover:border-[#334155] rounded transition-colors whitespace-nowrap shrink-0"
          >
            {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
            {paused ? 'Resume' : 'Pause'}
          </button>

          <button
            type="button"
            onClick={onClearBuffer}
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-[#CBD5E1] bg-[#0A0E14] border border-[#1E293B] hover:border-[#334155] rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>

          <button
            type="button"
            onClick={handleCopyPanicStack}
            disabled={frames.length === 0}
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-[#FCA5A5] bg-[#EF4444]/10 hover:bg-[#EF4444]/20 border border-[#EF4444]/30 disabled:opacity-40 rounded transition-colors whitespace-nowrap shrink-0"
          >
            {copiedPanic ? <Check className="w-3 h-3 text-[#10B981]" /> : <Copy className="w-3 h-3" />}
            {copiedPanic ? 'Copied' : `Copy Panic Stack${panicCount > 0 ? ` (${panicCount})` : ''}`}
          </button>

          <button
            type="button"
            onClick={handleSaveLocalLog}
            disabled={frames.length === 0 && !activeLogFile}
            className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-40 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3 h-3" />
            Save .LOG File
          </button>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="p-1.5 text-[#94A3B8] hover:text-white bg-[#0A0E14] border border-[#1E293B] rounded transition-colors"
            aria-label={expanded ? 'Collapse terminal height' : 'Expand terminal height'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Monospace Terminal Stream Viewport */}
      <div
        ref={viewportRef}
        className={`flex-1 bg-[#070A0F] font-mono text-xs leading-relaxed overflow-y-auto px-4 py-3 ${
          expanded ? 'max-h-[560px]' : 'max-h-[290px]'
        }`}
      >
        {filteredFrames.length === 0 ? (
          <div className="h-full min-h-[210px] flex flex-col items-center justify-center text-center text-[#64748B] space-y-1.5">
            <p className="text-[#94A3B8]">
              {frames.length === 0
                ? 'Serial console buffer empty.'
                : 'No lines match the active keyword filter.'}
            </p>
            <p className="text-[11px] max-w-md">
              {frames.length === 0
                ? 'Click "One-Click Read USB-C Terminal Logs" to switch the target port into 1.2V UART debug mode via macvdmtool and capture live 115200-baud iBoot, SEP, NAND, and Darwin kernel logs.'
                : 'Clear search text or reset keyword toggles to display all captured lines.'}
            </p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {filteredFrames.map((frame) => {
              const rowColor =
                frame.severity === 'panic'
                  ? 'text-[#FCA5A5] bg-[#EF4444]/12'
                  : frame.severity === 'error'
                  ? 'text-[#F87171]'
                  : frame.severity === 'warn'
                  ? 'text-[#FBBF24]'
                  : frame.source === 'system'
                  ? 'text-[#60A5FA]'
                  : 'text-[#CBD5E1]';

              return (
                <div
                  key={frame.id}
                  className={`flex items-start gap-3 px-1.5 py-0.5 rounded-xs ${rowColor}`}
                >
                  <span className="text-[#475569] shrink-0 select-none tabular-nums">
                    {formatTimestampShort(frame.timestamp)}
                  </span>
                  <span className="text-[#64748B] shrink-0 w-12 uppercase text-[10px] pt-0.5 select-none">
                    {frame.source}
                  </span>
                  <span className="break-all whitespace-pre-wrap flex-1">{frame.line}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
