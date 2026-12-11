import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  HardDrive,
  Layers,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  Terminal,
  Usb,
  XCircle,
  Zap,
} from './Icons';
import type {
  DeviceWorkflowProfile,
  RestoreJobState,
  WorkflowBootStage,
} from '../types';
import {
  buildFallbackWorkflowProfile,
  decodeCheckpointLocally,
  formatTimestampShort,
} from '../data/dfuPorts';

export type RestoreStageKey =
  | 'securerom'
  | 'ibss'
  | 'ibec'
  | 'sep'
  | 'filesystem'
  | 'cryptex'
  | 'recoveryos'
  | 'seal';

interface AdaptiveStageDef {
  id: string;
  key: RestoreStageKey;
  index: string;
  label: string;
  subtitle: string;
  rangeStart: number;
  rangeEnd: number;
  checkpointIds: string[];
  hardwareComponents: string[];
  failureHints: string[];
  logPattern: RegExp;
  stagePattern: RegExp;
  icon: React.ComponentType<{ className?: string }>;
}

interface ParsedStageState {
  def: AdaptiveStageDef;
  status: 'idle' | 'active' | 'completed' | 'failed';
  percent: number;
  matchedLogs: Array<{ timestamp: string; text: string }>;
  lastMessage: string | null;
}

function getStageIcon(
  stage: WorkflowBootStage
): React.ComponentType<{ className?: string }> {
  if (stage.id === 'se_macefi_fw') return Zap;
  switch (stage.key) {
    case 'securerom':
    case 'ibss':
      return Cpu;
    case 'ibec':
      return Layers;
    case 'sep':
      return ShieldCheck;
    case 'filesystem':
      return HardDrive;
    case 'cryptex':
      return Lock;
    case 'recoveryos':
      return Sparkles;
    case 'seal':
    default:
      return CheckCircle2;
  }
}

function getStageLogPatterns(stage: WorkflowBootStage): {
  logPattern: RegExp;
  stagePattern: RegExp;
} {
  if (stage.id === 'dfu_tss' || stage.id === 'dfu_dual_tss' || stage.key === 'securerom') {
    return {
      logPattern:
        /(0x1318|0x1319|securerom|dfu\s+mode|sending\s+ibss|loading\s+ibss|\bibss\b|dual[\s-]?tss|tss\s+(request|response|ticket)|loading\s+ipsw|loaded\s+local|05ac:1227)/i,
      stagePattern: /(dfu|tss|securerom|ibss|loading ipsw)/i,
    };
  }
  if (stage.id === 'recovery_iboot' || stage.id === 'mboot_ibec_chain' || stage.key === 'ibec') {
    return {
      logPattern:
        /(0x131a|0x131b|sending\s+ibec|loading\s+ibec|\bibec\b|\bmboot\b|recovery\s+iboot|waiting\s+for\s+restoreos|restoreos|sending\s+ramdisk|devicetree|0x1281|12\s+fw)/i,
      stagePattern: /(ibec|mboot|recovery|handoff|restoreos)/i,
    };
  }
  if (stage.id === 'se_macefi_fw') {
    return {
      logPattern:
        /(0x132f|0x667|0x670|0x644|stockholm|macefi\s+(fw|firmware|flash|spi)|update_stockholm|await_update_se|update_macefi_firmware|t2\s+iboot|se\s+firmware|flashing\s+stockholm)/i,
      stagePattern: /(stockholm|macefi\s+(fw|spi)|se\s+&\s+macefi|iboot,\s*se)/i,
    };
  }
  if (stage.id === 'nand_sep_macefi' || stage.id === 'nand_sep_coproc' || stage.key === 'sep') {
    return {
      logPattern:
        /(0x60e|0x666|0x643|update_nand_firmware|update_sep_firmware|updating\s+sep|sending\s+sep|\bsep\b|\bsepos\b|\bllb\b|\btcon\b|retimer|spi\s*nor|flashing\s+nor|secure\s+enclave|keybag|ans2|macefi)/i,
      stagePattern: /(nand|sep|tcon|retimer|coproc|enclave|llb|nor)/i,
    };
  }
  if (
    stage.id === 'bridgeos_asr' ||
    stage.id === 'macos_apfs_asr' ||
    stage.key === 'filesystem'
  ) {
    return {
      logPattern:
        /(0x65b|0x6b4|0x603|0x608|usb-ncm|mb\s+transferred|asr_stream|restoring\s+filesystem|sending\s+filesystem|streaming\s+bridgeos|streaming\s+macos|bridgeos\s+asr|macos\s+apfs\s+asr|\basr\b|formatting\s+apfs|\bapfs\b|179\s*mb|180\s*mb|11\.?3?\s*gb|system\s+image)/i,
      stagePattern: /(filesystem|apfs|asr|bridgeos)/i,
    };
  }
  if (stage.id === 'cryptex_localpolicy' || stage.key === 'cryptex') {
    return {
      logPattern:
        /(0x6a6|0x6a5|install_splat|update_local_policy|cryptex1?|localpolicy|splat|preboot)/i,
      stagePattern: /(cryptex|localpolicy|splat)/i,
    };
  }
  if (stage.id === 'recoveryos_attest' || stage.key === 'recoveryos') {
    return {
      logPattern:
        /(0x69e|install_recoveryos|recoveryos|\bsfr\b|attestation|level\s*6|l6\s+attest)/i,
      stagePattern: /(recoveryos|sfr|attest)/i,
    };
  }
  return {
    logPattern:
      /(0x699|verify_dfu_attestation|sealing\s+system\s+volume|system\s+volume\s+seal|\bssv\b|setup\s+assistant|restore\s+succeeded|restore\s+completed|verdict:\s*passed)/i,
    stagePattern: /(seal|complete|passed|ready|setup)/i,
  };
}

function buildAdaptiveStages(
  profile: DeviceWorkflowProfile | null | undefined
): AdaptiveStageDef[] {
  const effectiveProfile =
    profile && Array.isArray(profile.stages) && profile.stages.length > 0
      ? profile
      : buildFallbackWorkflowProfile(null, true);

  const stages = effectiveProfile.stages;
  return stages.map((st, idx) => {
    const prevPct = idx === 0 ? 0 : stages[idx - 1].thresholdPct;
    const rangeStart = idx === 0 ? 0 : prevPct;
    const rangeEnd = st.thresholdPct;
    const { logPattern, stagePattern } = getStageLogPatterns(st);
    return {
      id: st.id,
      key: st.key,
      index: String(idx + 1).padStart(2, '0'),
      label: st.label,
      subtitle: st.subtitle,
      rangeStart,
      rangeEnd,
      checkpointIds: Array.isArray(st.checkpointIds) ? st.checkpointIds : [],
      hardwareComponents: Array.isArray(st.hardwareComponents) ? st.hardwareComponents : [],
      failureHints: Array.isArray(st.failureHints) ? st.failureHints : [],
      logPattern,
      stagePattern,
      icon: getStageIcon(st),
    };
  });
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
  workflowProfile?: DeviceWorkflowProfile | null;
  apiBaseUrl: string;
  previewMode?: boolean;
  sleepAssertionActive?: boolean;
}

export const RestoreStageProgressBar: React.FC<RestoreStageProgressBarProps> = ({
  activeJob,
  workflowProfile = null,
  apiBaseUrl,
  previewMode = false,
  sleepAssertionActive = false,
}) => {
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isT2Profile = workflowProfile?.profileId === 'intel_t2';
  const isSiliconProfile =
    workflowProfile?.profileId === 'apple_silicon' || !workflowProfile || workflowProfile.profileId === 'unknown';

  const adaptiveStages = useMemo(
    () => buildAdaptiveStages(workflowProfile),
    [workflowProfile]
  );

  const isRestoreTrackable =
    activeJob !== null && (activeJob.mode === 'revive' || activeJob.mode === 'restore');

  // Reset selected stage inspection drawer whenever a new job or architecture loads
  useEffect(() => {
    setSelectedStageId(null);
  }, [activeJob?.jobId, workflowProfile?.profileId]);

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

  // Resolve live AMPDevicesAgent checkpoint pill from activeJob fields or latest logs
  const activeCheckpointDisplay = useMemo(() => {
    if (!isRestoreTrackable || !activeJob) return null;
    const cpId = activeJob.checkpointId?.trim();
    const cpName = activeJob.checkpointName?.trim();
    const cpHw = activeJob.checkpointHardware?.trim();
    if (cpId || cpName) {
      const localSpec = cpId ? decodeCheckpointLocally(cpId) : null;
      return {
        id: cpId || localSpec?.id || 'CP',
        name: cpName || localSpec?.name || 'checkpoint',
        hardware: cpHw || localSpec?.hardwareComponent || null,
      };
    }
    const safeLogs = Array.isArray(activeJob.logs) ? activeJob.logs : [];
    for (let i = safeLogs.length - 1; i >= Math.max(0, safeLogs.length - 15); i -= 1) {
      const hex = String(safeLogs[i] ?? '').match(/\b(0x[0-9a-fA-F]{3,4})\b/);
      if (hex) {
        const spec = decodeCheckpointLocally(hex[1]);
        if (spec) {
          return {
            id: spec.id,
            name: spec.name,
            hardware: spec.hardwareComponent,
          };
        }
      }
    }
    return null;
  }, [isRestoreTrackable, activeJob]);

  const stageTelemetry = useMemo<ParsedStageState[]>(() => {
    if (!isRestoreTrackable || !activeJob) {
      return adaptiveStages.map((def) => ({
        def,
        status: 'idle',
        percent: 0,
        matchedLogs: [],
        lastMessage: null,
      }));
    }

    const buckets: Record<string, Array<{ timestamp: string; text: string }>> = {};
    for (const st of adaptiveStages) buckets[st.id] = [];
    const inlinePctByStage: Record<string, number> = {};

    let highestMatchedIndex = -1;
    const safeLogs = Array.isArray(activeJob.logs) ? activeJob.logs : [];

    for (const rawLine of safeLogs) {
      const parsed = extractLogTimestampAndBody(String(rawLine ?? ''));
      let matchedAny = false;
      for (let i = adaptiveStages.length - 1; i >= 0; i -= 1) {
        const st = adaptiveStages[i];
        if (st.logPattern.test(parsed.text)) {
          buckets[st.id].push(parsed);
          const pct = parseInlinePercent(parsed.text);
          if (pct !== null) {
            inlinePctByStage[st.id] = Math.max(inlinePctByStage[st.id] ?? 0, pct);
          }
          if (i > highestMatchedIndex) highestMatchedIndex = i;
          matchedAny = true;
          break;
        }
      }
      if (!matchedAny && highestMatchedIndex >= 0) {
        const currentId = adaptiveStages[highestMatchedIndex].id;
        const pct = parseInlinePercent(parsed.text);
        if (pct !== null) {
          inlinePctByStage[currentId] = Math.max(inlinePctByStage[currentId] ?? 0, pct);
          buckets[currentId].push(parsed);
        }
      }
    }

    // Determine active stage index:
    // Priority 1: explicit checkpointId match
    let checkpointIdx = -1;
    if (activeJob.checkpointId) {
      const normCp = activeJob.checkpointId.trim().toLowerCase();
      checkpointIdx = adaptiveStages.findIndex((st) =>
        st.checkpointIds.some((c) => c.toLowerCase() === normCp)
      );
    }

    // Priority 2: explicit backend stageKey match
    let explicitKeyIdx = -1;
    if (activeJob.stageKey) {
      if (
        isT2Profile &&
        (activeJob.stageKey === 'ibss' || activeJob.stageKey === 'sep') &&
        (activeJob.progressPercent >= 82 || /stockholm|macefi\s+spi/i.test(String(activeJob.stage ?? '')))
      ) {
        explicitKeyIdx = adaptiveStages.findIndex((s) => s.id === 'se_macefi_fw');
      } else if (activeJob.stageKey === 'ibss') {
        explicitKeyIdx = 0;
      } else {
        explicitKeyIdx = adaptiveStages.findIndex((s) => s.key === activeJob.stageKey);
      }
    }

    let activeIdx = checkpointIdx >= 0 ? checkpointIdx : explicitKeyIdx;

    if (activeIdx < 0) {
      const stageStr = String(activeJob.stage ?? '');
      let stageIndexFromName = -1;
      for (let i = adaptiveStages.length - 1; i >= 0; i -= 1) {
        if (adaptiveStages[i].stagePattern.test(stageStr)) {
          stageIndexFromName = i;
          break;
        }
      }

      let stageIndexFromPct = 0;
      for (let i = 0; i < adaptiveStages.length; i += 1) {
        if (activeJob.progressPercent >= adaptiveStages[i].rangeStart) {
          stageIndexFromPct = i;
        }
      }

      activeIdx = Math.max(highestMatchedIndex, stageIndexFromName, stageIndexFromPct);
    }

    // Pinpoint failing stage from diagnosis when failed
    let failedStageIdx = activeIdx >= 0 ? activeIdx : 0;
    if (activeJob.status === 'failed' && activeJob.diagnosis?.stage) {
      const diagLow = activeJob.diagnosis.stage.toLowerCase();
      const matchedDiagIdx = adaptiveStages.findIndex((st) => st.stagePattern.test(diagLow));
      if (matchedDiagIdx >= 0) {
        failedStageIdx = matchedDiagIdx;
      }
    }

    return adaptiveStages.map((def, idx) => {
      const logs = buckets[def.id] ?? [];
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
            inlinePctByStage[def.id] ??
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
          Math.min(96, inlinePctByStage[def.id] ?? interpolated)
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
  }, [activeJob, isRestoreTrackable, adaptiveStages, isT2Profile]);

  const overallPercent = useMemo(() => {
    if (!isRestoreTrackable || !activeJob) return 0;
    if (activeJob.status === 'completed') return 100;
    const sum = stageTelemetry.reduce((acc, s) => acc + s.percent, 0);
    return Math.max(
      activeJob.progressPercent,
      Math.round(sum / Math.max(1, adaptiveStages.length))
    );
  }, [activeJob, isRestoreTrackable, stageTelemetry, adaptiveStages.length]);

  const activeStage = stageTelemetry.find((s) => s.status === 'active' || s.status === 'failed');
  const inspectedStage =
    selectedStageId !== null
      ? stageTelemetry.find((s) => s.def.id === selectedStageId) ?? null
      : null;

  const isSleepLocked = Boolean(
    activeJob?.status === 'running' && (activeJob.sleepAssertionActive || sleepAssertionActive)
  );

  const showAttestationVerified = Boolean(
    isRestoreTrackable &&
      activeJob?.status === 'completed' &&
      (isSiliconProfile || activeJob.attestationLevel) &&
      !isT2Profile
  );

  const showT2CmdRCallout = Boolean(
    isRestoreTrackable &&
      activeJob?.status === 'completed' &&
      isT2Profile &&
      activeJob.mode === 'restore'
  );

  const progressValueText = !isRestoreTrackable
    ? 'Standby'
    : activeJob?.status === 'completed'
      ? 'Completed 100%'
      : activeJob?.status === 'failed'
        ? `Failed at ${activeStage?.def.label ?? activeJob.stage} (${overallPercent}%)`
        : `${activeStage?.def.label ?? activeJob?.stage ?? 'Running'} — ${overallPercent}%`;

  const segmentGridCols =
    adaptiveStages.length >= 7
      ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-7'
      : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6';

  const cardGridCols =
    adaptiveStages.length >= 7
      ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7'
      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6';

  const activeAccentFill = isT2Profile ? 'bg-amber-500 animate-bar-sheen' : 'bg-cyan-500 animate-bar-sheen';
  const activeAccentText = isT2Profile ? 'text-amber-300' : 'text-cyan-300';
  const activeCardBorder = isT2Profile
    ? 'border-amber-400/60 bg-amber-500/12'
    : 'border-cyan-400/60 bg-cyan-500/12';

  return (
    <section className="rounded-xl border border-white/10 bg-[var(--wb-surface)] overflow-hidden">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Activity
            className={`h-4 w-4 shrink-0 ${
              !isRestoreTrackable
                ? 'text-[var(--wb-text-muted)]'
                : activeJob?.status === 'completed'
                  ? 'text-emerald-400'
                  : activeJob?.status === 'failed'
                    ? 'text-red-400'
                    : isT2Profile
                      ? 'text-amber-400'
                      : 'text-cyan-400'
            }`}
          />
          <h2 className="text-sm font-semibold text-slate-100">
            {isT2Profile
              ? 'Live Intel T2 iBridgeOS Restore Tracker (6 Stages)'
              : 'Live Apple Silicon UniversalMac Restore Tracker (7 Stages)'}
          </h2>
          {isRestoreTrackable && activeJob && (
            <>
              <span className="text-white/25">·</span>
              <span
                className={`font-mono font-semibold uppercase ${
                  activeJob.status === 'completed'
                    ? 'text-emerald-400'
                    : activeJob.status === 'failed'
                      ? 'text-red-400'
                      : isT2Profile
                        ? 'text-amber-300'
                        : 'text-cyan-300'
                }`}
              >
                {activeJob.status === 'running'
                  ? `${activeJob.mode} · ${activeStage?.def.label ?? activeJob.stage}`
                  : `${activeJob.mode} · ${activeJob.verdict ?? activeJob.status}`}
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Active AMPDevicesAgent Checkpoint Pill */}
          {activeCheckpointDisplay && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                isT2Profile
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                  : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200'
              }`}
              title="Live AMPDevicesAgent restore checkpoint"
            >
              <Cpu className="h-3 w-3 shrink-0" />
              <span>
                {activeCheckpointDisplay.id} · {activeCheckpointDisplay.name}
                {activeCheckpointDisplay.hardware ? ` · ${activeCheckpointDisplay.hardware}` : ''}
              </span>
            </span>
          )}

          {/* Host Sleep Lock (caffeinate) Pill */}
          {isSleepLocked && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
              title="macOS caffeinate sleep assertion is holding host Mac awake"
            >
              <Lock className="h-3 w-3 shrink-0" />
              <span>Sleep Lock (caffeinate)</span>
            </span>
          )}

          {elapsedLabel && (
            <span
              className="inline-flex items-center gap-1 font-mono text-xs text-[var(--wb-text-muted)] tabular-nums"
              title="Elapsed restore duration"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{elapsedLabel}</span>
            </span>
          )}
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-100">
            {isRestoreTrackable ? `${overallPercent}%` : 'STANDBY'}
          </span>
          {isRestoreTrackable && activeJob?.attemptLogFile && !previewMode && (
            <a
              href={`${apiBaseUrl}/api/devices/${encodeURIComponent(activeJob.ecid)}/logs/${encodeURIComponent(activeJob.attemptLogFile)}`}
              download={activeJob.attemptLogFile}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[var(--wb-surface-alt)] px-2.5 py-1 text-[11px] font-medium text-slate-100 hover:bg-white/10 whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span>Attempt .log</span>
            </a>
          )}
        </div>
      </div>

      {/* Live USB Transition Banner */}
      {isRestoreTrackable && activeJob?.status === 'running' && activeJob.transitionState && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cyan-400/25 bg-cyan-500/10 px-5 py-2 text-xs">
          <div className="flex items-center gap-2 font-mono text-cyan-200">
            <Usb className="h-3.5 w-3.5 text-cyan-400 animate-pulse shrink-0" />
            <span>
              <strong>Live USB Phase:</strong>{' '}
              {activeJob.transitionState.replace(/^Transitioning:\s*/i, '')}
            </span>
          </div>
          <span className="font-mono text-[10px] text-cyan-300/80">
            USB re-enumeration expected — do not disconnect cable
          </span>
        </div>
      )}

      {/* Completion Callouts: Level 6 Attestation (Apple Silicon) or Cmd+R Reinstall (T2 Erase) */}
      {showAttestationVerified && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-400/30 bg-emerald-500/12 px-5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-emerald-200">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span className="font-semibold">
              {activeJob?.attestationLevel || 'Level 6 DFU Attestation Verified'}
            </span>
            <span className="text-emerald-300/80">
              — APFS SSV sealed, Cryptex1 &amp; RecoveryOS verified. Target boots directly into macOS Setup Assistant.
            </span>
          </div>
        </div>
      )}

      {showT2CmdRCallout && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/35 bg-amber-500/14 px-5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span className="font-semibold">
              bridgeOS Flashed — Hold ⌘R to Reinstall macOS
            </span>
            <span className="text-amber-200/85">
              (T2 Erase wiped internal SSD FileVault keys. Boot target with ⌘R or ⌘⌥R Internet Recovery / USB installer.)
            </span>
          </div>
        </div>
      )}

      {/* Visual Segmented Master Progress Bar */}
      <div className="px-5 pt-4 pb-2 space-y-4">
        <div
          className={`grid ${segmentGridCols} gap-1.5`}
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
                ? 'bg-emerald-500'
                : status === 'failed'
                  ? 'bg-red-500'
                  : status === 'active'
                    ? activeAccentFill
                    : 'bg-white/10';
            return (
              <div key={def.id} className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-sm bg-[var(--wb-surface-alt)] border border-white/10">
                  <div
                    className={`h-full transition-all duration-500 ease-out ${fillColor}`}
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                  <span
                    className={`truncate ${
                      status === 'completed'
                        ? 'text-emerald-400 font-semibold'
                        : status === 'failed'
                          ? 'text-red-400 font-semibold'
                          : status === 'active'
                            ? `${activeAccentText} font-semibold`
                            : 'text-[var(--wb-text-muted)]'
                    }`}
                  >
                    {def.index} {def.label}
                  </span>
                  <span className="text-[var(--wb-text-muted)] tabular-nums shrink-0">
                    {percent}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Interactive Architecture-Adaptive Stage Cards */}
        <div className={`grid ${cardGridCols} gap-2.5 pb-3`}>
          {stageTelemetry.map(({ def, status, percent, matchedLogs, lastMessage }) => {
            const Icon = def.icon;
            const isSelected = selectedStageId === def.id;

            const borderClass =
              status === 'failed'
                ? 'border-red-500/60 bg-red-500/12'
                : status === 'active'
                  ? activeCardBorder
                  : status === 'completed'
                    ? 'border-emerald-500/40 bg-emerald-500/10'
                    : 'border-white/10 bg-[var(--wb-surface-alt)] hover:border-white/20';

            const selectionRing = isSelected
              ? isT2Profile
                ? 'ring-2 ring-amber-400/75 ring-offset-1 ring-offset-[var(--wb-surface)]'
                : 'ring-2 ring-cyan-400/75 ring-offset-1 ring-offset-[var(--wb-surface)]'
              : '';

            return (
              <button
                key={def.id}
                type="button"
                aria-expanded={isSelected}
                onClick={() =>
                  setSelectedStageId((prev) => (prev === def.id ? null : def.id))
                }
                className={`rounded-xl border p-3 text-left transition-all flex flex-col justify-between gap-2 ${borderClass} ${selectionRing}`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        status === 'completed'
                          ? 'text-emerald-400'
                          : status === 'failed'
                            ? 'text-red-400'
                            : status === 'active'
                              ? activeAccentText
                              : 'text-[var(--wb-text-muted)]'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-slate-100 truncate">
                        {def.label}
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {status === 'completed' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : status === 'failed' ? (
                      <XCircle className="h-3.5 w-3.5 text-red-400" />
                    ) : status === 'active' ? (
                      <Loader2 className={`h-3.5 w-3.5 animate-spin ${activeAccentText}`} />
                    ) : (
                      <span className="font-mono text-[9px] text-[var(--wb-text-muted)]">
                        {def.index}
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-[10px] leading-snug text-[var(--wb-text-secondary)] line-clamp-2">
                  {def.subtitle}
                </div>

                <div className="space-y-1">
                  <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full transition-all duration-500 ${
                        status === 'completed'
                          ? 'bg-emerald-500'
                          : status === 'failed'
                            ? 'bg-red-500'
                            : status === 'active'
                              ? activeAccentFill
                              : 'bg-transparent'
                      }`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-1 font-mono text-[9px] text-[var(--wb-text-muted)]">
                    <span className="truncate">
                      {lastMessage
                        ? lastMessage
                        : def.checkpointIds.length > 0
                          ? def.checkpointIds.join(' · ')
                          : 'Click for hints'}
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

      {/* Expandable Stage-Filtered Logs + Board-Level IC Fault Hints Drawer */}
      {inspectedStage && (
        <div className="border-t border-white/10 bg-[var(--wb-terminal)] px-5 py-4 space-y-3 animate-modal-enter">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 font-mono">
              <Terminal className={`h-3.5 w-3.5 ${activeAccentText}`} />
              <span className="font-semibold text-slate-100">
                Stage {inspectedStage.def.index} · {inspectedStage.def.label}
              </span>
              {inspectedStage.def.checkpointIds.length > 0 && (
                <span className="rounded border border-white/15 bg-white/8 px-1.5 py-0.5 text-[10px] text-slate-300">
                  Checkpoints: {inspectedStage.def.checkpointIds.join(', ')}
                </span>
              )}
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">
                {inspectedStage.matchedLogs.length} log frame(s)
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedStageId(null)}
              className="text-[11px] text-slate-400 hover:text-slate-200"
            >
              Close
            </button>
          </div>

          {/* Board-Level Hardware Components & IC Fault Hints */}
          {(inspectedStage.def.hardwareComponents.length > 0 ||
            inspectedStage.def.failureHints.length > 0) && (
            <div className="rounded-lg border border-white/10 bg-slate-900/70 p-3 space-y-2">
              {inspectedStage.def.hardwareComponents.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                    Board Subsystems:
                  </span>
                  {inspectedStage.def.hardwareComponents.map((comp) => (
                    <span
                      key={comp}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        isT2Profile
                          ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                          : 'border-cyan-400/30 bg-cyan-500/10 text-cyan-200'
                      }`}
                    >
                      {comp}
                    </span>
                  ))}
                </div>
              )}
              {inspectedStage.def.failureHints.length > 0 && (
                <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-300">
                  {inspectedStage.def.failureHints.map((hint, idx) => (
                    <li key={idx}>{hint}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {inspectedStage.matchedLogs.length === 0 ? (
            <div className="font-mono text-[11px] text-slate-400 py-1">
              No WebSocket log frames matched for {inspectedStage.def.label} yet. Start Revive or Erase &amp; Restore to stream live AMPDevicesAgent telemetry.
            </div>
          ) : (
            <div className="max-h-40 overflow-auto space-y-1 font-mono text-[11px]">
              {inspectedStage.matchedLogs.map((entry, idx) => (
                <div key={`${inspectedStage.def.id}-${idx}`} className="flex items-start gap-2.5">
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
