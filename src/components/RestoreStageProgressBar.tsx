import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  HardDrive,
  Layers,
  Loader2,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { RestoreJobState } from '../types';
import { formatTimestampShort } from '../data/dfuPorts';

export type RestoreStageKey = 'ibss' | 'ibec' | 'sep' | 'filesystem';

interface StageDefinition {
  key: RestoreStageKey;
  index: string;
  label: string;
  subtitle: string;
  rangeStart: number;
  rangeEnd: number;
  logPattern: RegExp;
  stagePattern: RegExp;
  icon: React.ComponentType<{ className?: string }>;
}

// Anchored stage patterns avoid premature jumps from generic words like "verify", "restoring", "flashing", "complete", "firmware"
const RESTORE_STAGES: StageDefinition[] = [
  {
    key: 'ibss',
    index: '01',
    label: 'iBSS',
    subtitle: 'Stage 1 Bootloader & DRAM Init',
    rangeStart: 5,
    rangeEnd: 30,
    logPattern:
      /(sending\s+ibss|loading\s+ibss|\bibss\b|securerom|dfu\s+boot|dram\s+init|stage\s*1\s+boot|loading\s+ipsw|loaded\s+local)/i,
    stagePattern: /\b(ibss|loading ipsw|securerom|dfu)\b/i,
    icon: Cpu,
  },
  {
    key: 'ibec',
    index: '02',
    label: 'iBEC',
    subtitle: 'APTicket / TSS & RestoreOS Handoff',
    rangeStart: 30,
    rangeEnd: 55,
    logPattern:
      /(sending\s+ibec|loading\s+ibec|\bibec\b|apticket|tss\s+(request|response|ticket)|personaliz(ing|ation)|waiting\s+for\s+restoreos|restoreos|sending\s+ramdisk|devicetree)/i,
    stagePattern: /\b(ibec|recovery|tss|handoff|restoreos)\b/i,
    icon: Layers,
  },
  {
    key: 'sep',
    index: '03',
    label: 'SEP',
    subtitle: 'Secure Enclave, LLB & SPI NOR',
    rangeStart: 55,
    rangeEnd: 78,
    logPattern:
      /(updating\s+sep|sending\s+sep|\bsep\b|\bsepos\b|\bllb\b|spi\s*nor|flashing\s+nor|secure\s+enclave|keybag|baseband|savage|yonkers)/i,
    stagePattern: /\b(sep|llb|soc|enclave|nor)\b/i,
    icon: ShieldCheck,
  },
  {
    key: 'filesystem',
    index: '04',
    label: 'Filesystem',
    subtitle: 'APFS System Volume, NAND & Seal',
    rangeStart: 78,
    rangeEnd: 100,
    logPattern:
      /(restoring\s+filesystem|sending\s+filesystem|sealing\s+system\s+volume|system\s+volume\s+seal|updating\s+nand|formatting\s+apfs|\bapfs\b|\bnand\b|\bans2\b|bridgeos\s+(restore|system|volume)|restore\s+succeeded|restore\s+completed)/i,
    stagePattern: /\b(filesystem|apfs|nand|seal|sealing|bridgeos\s+system)\b/i,
    icon: HardDrive,
  },
];

const STAGE_KEY_TO_INDEX: Record<string, number> = {
  ibss: 0,
  ibec: 1,
  sep: 2,
  filesystem: 3,
  seal: 3,
};

interface ParsedStageState {
  def: StageDefinition;
  status: 'idle' | 'active' | 'completed' | 'failed';
  percent: number;
  matchedLogs: Array<{ timestamp: string; text: string }>;
  lastMessage: string | null;
}

function extractLogTimestampAndBody(rawLine: string): { timestamp: string; text: string } {
  const match = rawLine.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (match) {
    return { timestamp: match[1], text: match[2] };
  }
  return { timestamp: '', text: rawLine };
}

function parseInlinePercent(text: string): number | null {
  const m = text.match(/\b(\d{1,3})\s*%/);
  if (!m) return null;
  const val = Number(m[1]);
  if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
  return null;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

interface RestoreStageProgressBarProps {
  activeJob: RestoreJobState | null;
  apiBaseUrl: string;
  previewMode?: boolean;
}

export const RestoreStageProgressBar: React.FC<RestoreStageProgressBarProps> = ({
  activeJob,
  apiBaseUrl,
  previewMode = false,
}) => {
  const [selectedStageKey, setSelectedStageKey] = useState<RestoreStageKey | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isRestoreTrackable =
    activeJob !== null && (activeJob.mode === 'revive' || activeJob.mode === 'restore');

  // Reset selected stage inspection drawer whenever a new job starts
  useEffect(() => {
    setSelectedStageKey(null);
  }, [activeJob?.jobId]);

  // Tick elapsed timer every second while job is running
  useEffect(() => {
    if (!isRestoreTrackable || activeJob?.status !== 'running' || !activeJob?.startedAt) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isRestoreTrackable, activeJob?.status, activeJob?.startedAt]);

  const elapsedLabel = useMemo(() => {
    if (!isRestoreTrackable || !activeJob?.startedAt) return null;
    const startMs = Date.parse(activeJob.startedAt);
    if (!Number.isFinite(startMs)) return null;
    const endMs =
      activeJob.status === 'running'
        ? nowMs
        : Number.isFinite(Date.parse(activeJob.updatedAt))
          ? Date.parse(activeJob.updatedAt)
          : nowMs;
    return formatDurationMs(endMs - startMs);
  }, [isRestoreTrackable, activeJob?.startedAt, activeJob?.updatedAt, activeJob?.status, nowMs]);

  const stageTelemetry = useMemo<ParsedStageState[]>(() => {
    if (!isRestoreTrackable || !activeJob) {
      return RESTORE_STAGES.map((def) => ({
        def,
        status: 'idle',
        percent: 0,
        matchedLogs: [],
        lastMessage: null,
      }));
    }

    // 1. Bucket incoming WebSocket job logs into each restore stage
    const buckets: Record<RestoreStageKey, Array<{ timestamp: string; text: string }>> = {
      ibss: [],
      ibec: [],
      sep: [],
      filesystem: [],
    };
    const inlinePctByStage: Partial<Record<RestoreStageKey, number>> = {};

    let highestMatchedIndex = -1;

    const safeLogs = Array.isArray(activeJob.logs) ? activeJob.logs : [];
    for (const rawLine of safeLogs) {
      const parsed = extractLogTimestampAndBody(String(rawLine ?? ''));
      let matchedAny = false;
      for (let i = RESTORE_STAGES.length - 1; i >= 0; i -= 1) {
        const st = RESTORE_STAGES[i];
        if (st.logPattern.test(parsed.text)) {
          buckets[st.key].push(parsed);
          const pct = parseInlinePercent(parsed.text);
          if (pct !== null) {
            inlinePctByStage[st.key] = Math.max(inlinePctByStage[st.key] ?? 0, pct);
          }
          if (i > highestMatchedIndex) highestMatchedIndex = i;
          matchedAny = true;
          if (st.key === 'ibec' && /\bibss\b/i.test(parsed.text)) {
            buckets.ibss.push(parsed);
          }
          break;
        }
      }
      if (!matchedAny && highestMatchedIndex >= 0) {
        const currentKey = RESTORE_STAGES[highestMatchedIndex].key;
        const pct = parseInlinePercent(parsed.text);
        if (pct !== null) {
          inlinePctByStage[currentKey] = Math.max(inlinePctByStage[currentKey] ?? 0, pct);
          buckets[currentKey].push(parsed);
        }
      }
    }

    // 2. Prefer explicit backend stageKey when provided; otherwise derive from stage name/logs/percent
    const explicitKeyIdx =
      activeJob.stageKey && activeJob.stageKey in STAGE_KEY_TO_INDEX
        ? STAGE_KEY_TO_INDEX[activeJob.stageKey]
        : -1;

    let activeIdx = explicitKeyIdx;
    if (activeIdx < 0) {
      const stageStr = String(activeJob.stage ?? '');
      let stageIndexFromName = -1;
      for (let i = RESTORE_STAGES.length - 1; i >= 0; i -= 1) {
        if (RESTORE_STAGES[i].stagePattern.test(stageStr)) {
          stageIndexFromName = i;
          break;
        }
      }

      let stageIndexFromPct = -1;
      for (let i = 0; i < RESTORE_STAGES.length; i += 1) {
        if (activeJob.progressPercent >= RESTORE_STAGES[i].rangeStart) {
          stageIndexFromPct = i;
        }
      }

      activeIdx = Math.max(highestMatchedIndex, stageIndexFromName, stageIndexFromPct);
    }

    // Pinpoint failing stage from diagnosis when failed
    let failedStageIdx = activeIdx >= 0 ? activeIdx : 0;
    if (activeJob.status === 'failed' && activeJob.diagnosis?.stage) {
      const diagLow = activeJob.diagnosis.stage.toLowerCase();
      if (diagLow.includes('filesystem') || diagLow.includes('apfs') || diagLow.includes('nand')) {
        failedStageIdx = 3;
      } else if (/\bsep\b/.test(diagLow) || diagLow.includes('enclave') || diagLow.includes('llb')) {
        failedStageIdx = 2;
      } else if (diagLow.includes('ibec') || diagLow.includes('tss') || diagLow.includes('recovery')) {
        failedStageIdx = 1;
      } else if (diagLow.includes('ibss') || diagLow.includes('securerom')) {
        failedStageIdx = 0;
      }
    }

    return RESTORE_STAGES.map((def, idx) => {
      const logs = buckets[def.key];
      const lastMessage = logs.length > 0 ? logs[logs.length - 1].text : null;

      if (activeJob.status === 'completed') {
        return {
          def,
          status: 'completed',
          percent: 100,
          matchedLogs: logs,
          lastMessage,
        };
      }

      if (activeJob.status === 'failed') {
        if (idx < failedStageIdx) {
          return {
            def,
            status: 'completed',
            percent: 100,
            matchedLogs: logs,
            lastMessage,
          };
        }
        if (idx === failedStageIdx) {
          const pct =
            inlinePctByStage[def.key] ??
            Math.max(
              20,
              Math.min(
                95,
                Math.round(
                  ((activeJob.progressPercent - def.rangeStart) /
                    Math.max(1, def.rangeEnd - def.rangeStart)) *
                    100
                )
              )
            );
          return {
            def,
            status: 'failed',
            percent: pct,
            matchedLogs: logs,
            lastMessage: activeJob.failureReason || lastMessage,
          };
        }
        return {
          def,
          status: 'idle',
          percent: 0,
          matchedLogs: logs,
          lastMessage,
        };
      }

      // Running state
      if (idx < activeIdx) {
        return {
          def,
          status: 'completed',
          percent: 100,
          matchedLogs: logs,
          lastMessage,
        };
      }

      if (idx === activeIdx) {
        const interpolated = Math.round(
          ((activeJob.progressPercent - def.rangeStart) /
            Math.max(1, def.rangeEnd - def.rangeStart)) *
            100
        );
        const stagePct = Math.max(
          12,
          Math.min(96, inlinePctByStage[def.key] ?? interpolated)
        );
        return {
          def,
          status: 'active',
          percent: stagePct,
          matchedLogs: logs,
          lastMessage,
        };
      }

      return {
        def,
        status: 'idle',
        percent: 0,
        matchedLogs: logs,
        lastMessage,
      };
    });
  }, [activeJob, isRestoreTrackable]);

  const overallPercent = useMemo(() => {
    if (!isRestoreTrackable || !activeJob) return 0;
    if (activeJob.status === 'completed') return 100;
    const sum = stageTelemetry.reduce((acc, s) => acc + s.percent, 0);
    return Math.max(activeJob.progressPercent, Math.round(sum / RESTORE_STAGES.length));
  }, [activeJob, isRestoreTrackable, stageTelemetry]);

  const activeStage = stageTelemetry.find((s) => s.status === 'active' || s.status === 'failed');
  const inspectedStage =
    selectedStageKey !== null
      ? stageTelemetry.find((s) => s.def.key === selectedStageKey) ?? null
      : null;

  const progressValueText = !isRestoreTrackable
    ? 'Standby'
    : activeJob?.status === 'completed'
      ? 'Completed 100%'
      : activeJob?.status === 'failed'
        ? `Failed at ${activeStage?.def.label ?? activeJob.stage} (${overallPercent}%)`
        : `${activeStage?.def.label ?? activeJob?.stage ?? 'Running'} — ${overallPercent}%`;

  return (
    <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Activity
            className={`h-4 w-4 shrink-0 ${
              !isRestoreTrackable
                ? 'text-[var(--wb-text-muted)]'
                : activeJob?.status === 'completed'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : activeJob?.status === 'failed'
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-blue-600 dark:text-blue-400'
            }`}
          />
          <h2 className="text-sm font-semibold text-[var(--wb-text)]">
            Live Restore Stage Tracker
          </h2>
          <span className="text-[var(--wb-border-strong)]">·</span>
          <span className="font-mono text-[var(--wb-text-secondary)]">
            iBSS → iBEC → SEP → Filesystem
          </span>
          {isRestoreTrackable && activeJob && (
            <>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span
                className={`font-mono font-semibold uppercase ${
                  activeJob.status === 'completed'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : activeJob.status === 'failed'
                      ? 'text-red-700 dark:text-red-400'
                      : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {activeJob.status === 'running'
                  ? `${activeJob.mode} · ${activeStage?.def.label ?? activeJob.stage}`
                  : `${activeJob.mode} · ${activeJob.verdict ?? activeJob.status}`}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3">
          {elapsedLabel && (
            <span
              className="inline-flex items-center gap-1 font-mono text-xs text-[var(--wb-text-muted)] tabular-nums"
              title="Elapsed restore duration"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{elapsedLabel}</span>
            </span>
          )}
          <span className="font-mono text-xs font-semibold tabular-nums text-[var(--wb-text)]">
            {isRestoreTrackable ? `${overallPercent}%` : 'STANDBY'}
          </span>
          {isRestoreTrackable && activeJob?.attemptLogFile && !previewMode && (
            <a
              href={`${apiBaseUrl}/api/devices/${encodeURIComponent(activeJob.ecid)}/logs/${encodeURIComponent(activeJob.attemptLogFile)}`}
              download={activeJob.attemptLogFile}
              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span>Attempt .log</span>
            </a>
          )}
        </div>
      </div>

      {/* Visual Segmented Master Progress Bar (4 Proportional Tracks) */}
      <div className="px-5 pt-4 pb-2 space-y-4">
        <div
          className="grid grid-cols-4 gap-1.5"
          role="progressbar"
          aria-valuenow={overallPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={progressValueText}
          aria-label="DFU firmware restore stage progress"
        >
          {stageTelemetry.map(({ def, status, percent }) => {
            const fillColor =
              status === 'completed'
                ? 'bg-emerald-600 dark:bg-emerald-500'
                : status === 'failed'
                  ? 'bg-red-600 dark:bg-red-500'
                  : status === 'active'
                    ? 'bg-blue-600 dark:bg-blue-500 animate-bar-sheen'
                    : 'bg-[var(--wb-border)]';
            return (
              <div key={def.key} className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-sm bg-[var(--wb-surface-alt)] border border-[var(--wb-border)]">
                  <div
                    className={`h-full transition-all duration-500 ease-out ${fillColor}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[10px]">
                  <span
                    className={
                      status === 'completed'
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : status === 'failed'
                          ? 'text-red-700 dark:text-red-400 font-semibold'
                          : status === 'active'
                            ? 'text-blue-700 dark:text-blue-400 font-semibold'
                            : 'text-[var(--wb-text-muted)]'
                    }
                  >
                    {def.index} {def.label}
                  </span>
                  <span className="text-[var(--wb-text-muted)] tabular-nums">{percent}%</span>
                </div>
              </div>
            );
          })}
        </div>

        {/* 4 Interactive Stage Cards */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 pb-3">
          {stageTelemetry.map(({ def, status, percent, matchedLogs, lastMessage }) => {
            const Icon = def.icon;
            const isSelected = selectedStageKey === def.key;

            const borderClass =
              status === 'failed'
                ? 'border-red-600/55 bg-red-500/8 dark:border-red-500/70'
                : status === 'active'
                  ? 'border-blue-600/60 bg-blue-500/8 dark:border-blue-500/70'
                  : status === 'completed'
                    ? 'border-emerald-600/40 bg-emerald-500/6 dark:border-emerald-500/40'
                    : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] hover:border-[var(--wb-border-strong)]';

            const selectionRing = isSelected
              ? 'ring-2 ring-blue-500/75 ring-offset-1 ring-offset-[var(--wb-surface)]'
              : '';

            return (
              <button
                key={def.key}
                type="button"
                aria-expanded={isSelected}
                onClick={() =>
                  setSelectedStageKey((prev) => (prev === def.key ? null : def.key))
                }
                className={`rounded-md border p-3.5 text-left transition-all flex flex-col justify-between gap-2.5 ${borderClass} ${selectionRing}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        status === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : status === 'failed'
                            ? 'text-red-600 dark:text-red-400'
                            : status === 'active'
                              ? 'text-blue-600 dark:text-blue-400'
                              : 'text-[var(--wb-text-muted)]'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--wb-text)] truncate">
                        {def.label}
                      </div>
                      <div className="text-[11px] text-[var(--wb-text-muted)] truncate">
                        {def.subtitle}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {status === 'completed' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    ) : status === 'failed' ? (
                      <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />
                    ) : status === 'active' ? (
                      <Loader2 className="h-4 w-4 text-blue-600 dark:text-blue-400 animate-spin" />
                    ) : (
                      <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">WAIT</span>
                    )}
                  </div>
                </div>

                {/* Stage-specific WebSocket log readout */}
                <div className="space-y-1.5">
                  <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--wb-border)]">
                    <div
                      className={`h-full transition-all duration-500 ${
                        status === 'completed'
                          ? 'bg-emerald-600 dark:bg-emerald-500'
                          : status === 'failed'
                            ? 'bg-red-600 dark:bg-red-500'
                            : status === 'active'
                              ? 'bg-blue-600 dark:bg-blue-500 animate-bar-sheen'
                              : 'bg-transparent'
                      }`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--wb-text-muted)]">
                    <span className="truncate">
                      {lastMessage
                        ? lastMessage
                        : status === 'idle'
                          ? 'Awaiting WebSocket log...'
                          : `${def.label} stage active`}
                    </span>
                    {matchedLogs.length > 0 && (
                      <span className="text-[var(--wb-text-secondary)] shrink-0 tabular-nums">
                        {matchedLogs.length}L
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Expandable Stage-Filtered WebSocket Log Drawer */}
      {inspectedStage && (
        <div className="border-t border-[var(--wb-border)] bg-[var(--wb-terminal)] px-5 py-3.5 space-y-2 animate-modal-enter">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono">
              <Terminal className="h-3.5 w-3.5 text-blue-400" />
              <span className="font-semibold text-slate-100">
                Stage {inspectedStage.def.index} · {inspectedStage.def.label} WebSocket Logs
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-400">
                {inspectedStage.matchedLogs.length} matched frame(s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedStageKey(null)}
              className="text-[11px] text-slate-400 hover:text-slate-200"
            >
              Close
            </button>
          </div>

          {inspectedStage.matchedLogs.length === 0 ? (
            <div className="font-mono text-[11px] text-slate-400 py-1">
              No WebSocket log frames received for {inspectedStage.def.label} yet. Start Revive or Erase &amp; Restore to stream live telemetry.
            </div>
          ) : (
            <div className="max-h-40 overflow-auto space-y-1 font-mono text-[11px]">
              {inspectedStage.matchedLogs.map((entry, idx) => (
                <div key={`${inspectedStage.def.key}-${idx}`} className="flex items-start gap-2.5">
                  {entry.timestamp && (
                    <span className="text-slate-500 shrink-0 tabular-nums">
                      {formatTimestampShort(entry.timestamp)}
                    </span>
                  )}
                  <span className="text-slate-200 break-all">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
