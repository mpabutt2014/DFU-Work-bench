import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Cable,
  Check,
  Copy,
  Cpu,
  FileText,
  HardDrive,
  History,
  Info,
  Laptop,
  OctagonX,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Terminal,
  Usb,
  Wrench,
  X,
  Zap,
} from './Icons';
import type { ConnectedDevice, DeviceDbRecord, WorkbenchPage } from '../types';
import {
  APPLE_CHECKPOINT_CATALOG,
  DFU_ERROR_CATALOG,
  DFU_PORT_SPECS,
  decodeCheckpointLocally,
  decodeDfuErrorLocally,
  type AppleCheckpointSpec,
  type DfuPortSpec,
} from '../data/dfuPorts';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  devices: ConnectedDevice[];
  dbRecords: DeviceDbRecord[];
  activeDevice: ConnectedDevice | null;
  isJobRunning: boolean;
  onSelectDevice: (ecid: string) => void;
  onNavigate: (page: WorkbenchPage) => void;
  onRefreshUsb: () => void;
  onRunPreflight: () => void;
  onOpenServiceReport: (ecid: string) => void;
  onOpenUpdates: () => void;
  onOpenPermissions?: () => void;
  onRequestAbortJob: () => void;
  onSelectPortSpec?: (spec: DfuPortSpec) => void;
}

interface PaletteItem {
  id: string;
  section: 'decoder' | 'devices' | 'ports' | 'actions';
  title: string;
  subtitle: string;
  badge?: string;
  badgeTone?: 'amber' | 'cyan' | 'emerald' | 'red' | 'slate';
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

const BOARD_CONFIG_TO_SPEC_ID: Record<string, string[]> = {
  'mba-m1': ['j313', 'j313ap'],
  'mba-m2-m3': ['j413', 'j415', 'j613', 'j615'],
  'mba-m4-m5': ['j713', 'j715'],
  'mba-t2': ['j140k', 'j140a', 'j140aap', 'j230k', 'j230kap'],
  'mbp-13-as': ['j293', 'j493'],
  'mbp-14-16-as': ['j314', 'j316', 'j414', 'j416', 'j514', 'j516', 'j614', 'j616', 'j616cap'],
  'mbp-14-m4-m5-base': ['j604', 'j604ap'],
  'mbp-t2': ['j132', 'j152', 'j152f', 'j213', 'j214', 'j223', 'j680'],
  'mac-mini-m1-m2': ['j274', 'j473', 'j474'],
  'mac-mini-m4': ['j773g', 'j773s'],
  'mac-mini-t2': ['j174'],
  'mac-studio': ['j375', 'j475', 'j575'],
  'imac-24-as': ['j456', 'j457', 'j433', 'j434', 'j623', 'j624'],
  'imac-t2': ['j137', 'j185', 'j185f'],
  'mac-pro-tower': ['j160', 'j704'],
  'mac-pro-rack': ['j160', 'j704'],
};

const TAB_ACTIONS: Array<{
  page: WorkbenchPage;
  label: string;
  subtitle: string;
  shortcut: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    page: 'active-target',
    label: 'Active USB Target',
    subtitle: 'Connected Apple Silicon & Intel T2 target overview',
    shortcut: '⌘1',
    icon: Usb,
  },
  {
    page: 'info-puller',
    label: 'Info Puller & Panic Diagnostics',
    subtitle: '4-stage USB/BootROM/UART hardware interrogation & crash analysis',
    shortcut: '⌘2',
    icon: Info,
  },
  {
    page: 'dfu-restore',
    label: 'DFU & Firmware Restore',
    subtitle: 'Adaptive Intel T2 / M-Series Revive & Erase Restore workspace',
    shortcut: '⌘3',
    icon: Zap,
  },
  {
    page: 'ipsw-manager',
    label: 'Local IPSW Manager',
    subtitle: 'Signed UniversalMac & iBridgeOS cache, SHA verification, downloads',
    shortcut: '⌘4',
    icon: HardDrive,
  },
  {
    page: 'serial-console',
    label: 'USB-C Serial Console (1.2V UART)',
    subtitle: 'Live SecureROM / iBoot / kernel panic console stream',
    shortcut: '⌘5',
    icon: Terminal,
  },
  {
    page: 'ecid-sessions',
    label: 'ECID Sessions & Repair Logbook',
    subtitle: 'Persistent ECID database, attempt logs, ZIP bundles & reports',
    shortcut: '⌘6',
    icon: History,
  },
  {
    page: 'ai-brain',
    label: 'Offline AI Brain & Schematics',
    subtitle: 'Local board-level fault analyzer, schematic PDF/BRD vault & rail guide',
    shortcut: '⌘8',
    icon: Cpu,
  },
  {
    page: 'dfu-guide',
    label: 'DFU Port & Cable Guide',
    subtitle: 'Model-specific DFU port locator, A-numbers & cable wiring',
    shortcut: '⌘7',
    icon: Cable,
  },
];

function badgeToneClasses(tone: PaletteItem['badgeTone']): string {
  switch (tone) {
    case 'amber':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-300';
    case 'cyan':
      return 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300';
    case 'emerald':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'red':
      return 'border-red-400/40 bg-red-500/15 text-red-300';
    default:
      return 'border-white/15 bg-white/8 text-slate-300';
  }
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  devices,
  dbRecords,
  activeDevice,
  isJobRunning,
  onSelectDevice,
  onNavigate,
  onRefreshUsb,
  onRunPreflight,
  onOpenServiceReport,
  onOpenUpdates,
  onOpenPermissions,
  onRequestAbortJob,
  onSelectPortSpec,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedInline, setCopiedInline] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    setCopiedInline(false);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const trimmed = query.trim();
  const qLower = trimmed.toLowerCase();

  // Instant inline DFU Error & Checkpoint Decoder
  const inlineDecode = useMemo<{
    kind: 'error' | 'checkpoint';
    code: string;
    title: string;
    stage: string;
    boardIc: string;
    severity: string;
    rootCause: string;
    actions: string[];
  } | null>(() => {
    if (!trimmed) return null;

    // Prioritize checkpoint match for 0x... hex strings or known checkpoint names
    const cp: AppleCheckpointSpec | null = decodeCheckpointLocally(trimmed);
    if (cp && (/^0x[0-9a-f]{3,4}$/i.test(trimmed) || qLower.startsWith('0x') || cp.name.toLowerCase().includes(qLower))) {
      return {
        kind: 'checkpoint',
        code: cp.id,
        title: `${cp.name} · ${cp.hardwareComponent}`,
        stage: `${cp.stage} (${cp.architecture})`,
        boardIc: cp.boardIc,
        severity: 'checkpoint',
        rootCause: cp.rootCause,
        actions: cp.actions,
      };
    }

    // Direct error code / Apple DFU error match
    const exactOrCloseError =
      DFU_ERROR_CATALOG.find(
        (e) =>
          e.code.toLowerCase() === qLower ||
          `error ${e.code}`.toLowerCase() === qLower
      ) ?? (trimmed.length >= 2 ? decodeDfuErrorLocally(trimmed) : null);

    if (exactOrCloseError) {
      const boardIc =
        exactOrCloseError.code === '4013' || exactOrCloseError.code === '9'
          ? 'ANS2 NAND · PP2V5_NAND / CD3217 / ACE2'
          : exactOrCloseError.code === '4014'
            ? 'SoC LPDDR / PMIC / SPI NOR'
            : exactOrCloseError.code === '4047' || exactOrCloseError.code === '4042'
              ? 'Host MobileDevice / RestoreOS / Preboot'
              : exactOrCloseError.code === '75' || exactOrCloseError.code === '78'
                ? 'APFS Preboot / SEP Keybag / NVMe'
                : exactOrCloseError.code === '53'
                  ? 'SEP / Mesa Biometric Subsystem'
                  : exactOrCloseError.stage;
      return {
        kind: 'error',
        code: `Error ${exactOrCloseError.code}`,
        title: exactOrCloseError.title,
        stage: `${exactOrCloseError.domain} · ${exactOrCloseError.stage}`,
        boardIc,
        severity: exactOrCloseError.severity,
        rootCause: exactOrCloseError.rootCause,
        actions: exactOrCloseError.actions,
      };
    }

    if (cp) {
      return {
        kind: 'checkpoint',
        code: cp.id,
        title: `${cp.name} · ${cp.hardwareComponent}`,
        stage: `${cp.stage} (${cp.architecture})`,
        boardIc: cp.boardIc,
        severity: 'checkpoint',
        rootCause: cp.rootCause,
        actions: cp.actions,
      };
    }

    return null;
  }, [trimmed, qLower]);

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];

    // 1. Connected & Logbook Devices
    const seenEcids = new Set<string>();
    const connectedMatches = devices.filter((d) => {
      if (!qLower) return true;
      return (
        d.ecid.toLowerCase().includes(qLower) ||
        (d.serialNumber ?? '').toLowerCase().includes(qLower) ||
        (d.modelName ?? '').toLowerCase().includes(qLower) ||
        (d.productType ?? '').toLowerCase().includes(qLower) ||
        (d.boardConfig ?? '').toLowerCase().includes(qLower) ||
        (d.boardModelLabel ?? '').toLowerCase().includes(qLower) ||
        (d.chipFamily ?? '').toLowerCase().includes(qLower)
      );
    });

    for (const d of connectedMatches) {
      seenEcids.add(d.ecid);
      const isT2 = d.architecture === 'ibridge_t2' || d.requiredFirmwareKind === 'ibridge';
      out.push({
        id: `dev-live-${d.ecid}`,
        section: 'devices',
        title: `${d.modelName} (${d.productType})`,
        subtitle: `${d.ecid}${d.boardConfig ? ` · ${d.boardConfig}` : ''}${d.serialNumber ? ` · S/N ${d.serialNumber}` : ''}`,
        badge: `${isT2 ? 'T2' : 'M-Series'} · ${d.mode}`,
        badgeTone: isT2 ? 'amber' : 'cyan',
        icon: Laptop,
        onSelect: () => {
          onSelectDevice(d.ecid);
          onNavigate('dfu-restore');
          onClose();
        },
      });
    }

    if (qLower || devices.length === 0) {
      const logbookMatches = dbRecords
        .filter((r) => !seenEcids.has(r.ecid))
        .filter((r) => {
          if (!qLower) return true;
          return (
            r.ecid.toLowerCase().includes(qLower) ||
            (r.serialNumber ?? '').toLowerCase().includes(qLower) ||
            (r.modelName ?? '').toLowerCase().includes(qLower) ||
            (r.productType ?? '').toLowerCase().includes(qLower) ||
            (r.repairNotes ?? '').toLowerCase().includes(qLower)
          );
        })
        .slice(0, qLower ? 6 : 3);

      for (const r of logbookMatches) {
        out.push({
          id: `dev-db-${r.ecid}`,
          section: 'devices',
          title: `${r.modelName || 'Cached Apple Target'} (${r.productType || 'Logbook'})`,
          subtitle: `${r.ecid}${r.serialNumber ? ` · S/N ${r.serialNumber}` : ''} · ${r.passedCount}P/${r.failedCount}F`,
          badge: 'Logbook',
          badgeTone: 'slate',
          icon: History,
          onSelect: () => {
            onSelectDevice(r.ecid);
            onNavigate('ecid-sessions');
            onClose();
          },
        });
      }
    }

    // 2. Mac DFU Port Catalog (DFU_PORT_SPECS)
    const portMatches = DFU_PORT_SPECS.filter((spec) => {
      if (!qLower) return false;
      const boards = BOARD_CONFIG_TO_SPEC_ID[spec.id] ?? [];
      return (
        spec.family.toLowerCase().includes(qLower) ||
        spec.models.toLowerCase().includes(qLower) ||
        spec.architecture.toLowerCase().includes(qLower) ||
        spec.dfuPortLocation.toLowerCase().includes(qLower) ||
        spec.id.toLowerCase().includes(qLower) ||
        (spec.aNumbers ?? []).some((a) => a.toLowerCase().includes(qLower)) ||
        boards.some((b) => b.includes(qLower))
      );
    }).slice(0, 6);

    for (const spec of portMatches) {
      const aNums = spec.aNumbers && spec.aNumbers.length > 0 ? ` · ${spec.aNumbers.slice(0, 3).join(', ')}` : '';
      out.push({
        id: `port-${spec.id}`,
        section: 'ports',
        title: `${spec.family}${aNums}`,
        subtitle: spec.dfuPortLocation,
        badge: spec.architecture,
        badgeTone: spec.architecture === 'Intel T2' ? 'amber' : 'cyan',
        icon: Cable,
        onSelect: () => {
          onSelectPortSpec?.(spec);
          onNavigate('dfu-guide');
          onClose();
        },
      });
    }

    // 3. Matching Checkpoints & Errors as selectable quick rows if query matches multiple
    if (qLower && qLower.length >= 2) {
      const cpRows = APPLE_CHECKPOINT_CATALOG.filter(
        (c) =>
          c.id.toLowerCase().includes(qLower) ||
          c.name.toLowerCase().includes(qLower) ||
          c.hardwareComponent.toLowerCase().includes(qLower)
      ).slice(0, 3);
      for (const cp of cpRows) {
        out.push({
          id: `cp-${cp.id}`,
          section: 'decoder',
          title: `${cp.id} · ${cp.name}`,
          subtitle: `${cp.hardwareComponent} — ${cp.boardIc}`,
          badge: cp.architecture,
          badgeTone: cp.architecture === 'Intel T2' ? 'amber' : 'cyan',
          icon: Cpu,
          onSelect: () => {
            onNavigate('dfu-restore');
            onClose();
          },
        });
      }
    }

    // 4. Quick Actions
    const quickActions: PaletteItem[] = [];

    if (isJobRunning) {
      quickActions.push({
        id: 'act-abort-job',
        section: 'actions',
        title: 'Abort Active Restore / Revive Job',
        subtitle: 'Safely terminate running cfgutil / idevicerestore process',
        badge: 'ACTIVE JOB',
        badgeTone: 'red',
        shortcut: '⌘.',
        icon: OctagonX,
        onSelect: () => {
          onClose();
          onRequestAbortJob();
        },
      });
    }

    quickActions.push({
      id: 'act-refresh-usb',
      section: 'actions',
      title: 'Rescan USB-C Targets',
      subtitle: isJobRunning
        ? 'USB polling paused while active restore is in progress'
        : 'Poll irecovery, cfgutil & usbmuxd for connected Macs',
      shortcut: '⌘R',
      icon: RefreshCw,
      onSelect: () => {
        onRefreshUsb();
        onClose();
      },
    });

    quickActions.push({
      id: 'act-preflight',
      section: 'actions',
      title: 'Run Pre-Flight Bench Check',
      subtitle: 'Verify USB-PD power, hub hops, disk scratch & BuildManifest match',
      icon: ShieldCheck,
      onSelect: () => {
        onNavigate('dfu-restore');
        onRunPreflight();
        onClose();
      },
    });

    if (activeDevice) {
      quickActions.push({
        id: 'act-service-report',
        section: 'actions',
        title: `Print / PDF Service Report (${activeDevice.productType})`,
        subtitle: `Open Apple Service Bench Certificate for ECID ${activeDevice.ecid}`,
        badge: 'PDF',
        badgeTone: 'emerald',
        icon: FileText,
        onSelect: () => {
          onOpenServiceReport(activeDevice.ecid);
          onClose();
        },
      });
    }

    quickActions.push({
      id: 'act-updates',
      section: 'actions',
      title: 'Open Helper Tools & Updates',
      subtitle: 'Inspect cfgutil, macvdmtool, irecovery versions & app updates',
      icon: Settings,
      onSelect: () => {
        onOpenUpdates();
        onClose();
      },
    });

    if (onOpenPermissions) {
      quickActions.push({
        id: 'act-permissions',
        section: 'actions',
        title: 'Open macOS Permissions Setup',
        subtitle: 'Verify Full Disk Access, USB Accessories & AppleHPM VDM grants',
        icon: Shield,
        onSelect: () => {
          onOpenPermissions();
          onClose();
        },
      });
    }

    for (const tab of TAB_ACTIONS) {
      quickActions.push({
        id: `act-tab-${tab.page}`,
        section: 'actions',
        title: `Switch to ${tab.label}`,
        subtitle: tab.subtitle,
        shortcut: tab.shortcut,
        icon: tab.icon,
        onSelect: () => {
          onNavigate(tab.page);
          onClose();
        },
      });
    }

    for (const act of quickActions) {
      if (
        !qLower ||
        act.title.toLowerCase().includes(qLower) ||
        act.subtitle.toLowerCase().includes(qLower)
      ) {
        out.push(act);
      }
    }

    return out;
  }, [
    devices,
    dbRecords,
    activeDevice,
    isJobRunning,
    qLower,
    onSelectDevice,
    onNavigate,
    onClose,
    onRefreshUsb,
    onRunPreflight,
    onOpenServiceReport,
    onOpenUpdates,
    onOpenPermissions,
    onRequestAbortJob,
    onSelectPortSpec,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, items.length]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (items.length === 0 ? 0 : (prev + 1) % items.length));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          items.length === 0 ? 0 : (prev - 1 + items.length) % items.length
        );
        return;
      }
      if (e.key === 'Enter') {
        if (items[selectedIndex]) {
          e.preventDefault();
          items[selectedIndex].onSelect();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, items, selectedIndex, onClose]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  if (!open || typeof document === 'undefined') return null;

  const sectionOrder: Array<{ key: PaletteItem['section']; label: string }> = [
    { key: 'devices', label: 'Connected & Logbook Devices' },
    { key: 'ports', label: 'Mac DFU Port Catalog (A-Numbers / Board IDs)' },
    { key: 'decoder', label: 'AMPDevicesAgent Checkpoints & Faults' },
    { key: 'actions', label: 'Workbench Actions & Navigation' },
  ];

  const handleCopyInlineDecode = async () => {
    if (!inlineDecode) return;
    const text = [
      `${inlineDecode.code} — ${inlineDecode.title}`,
      `Stage: ${inlineDecode.stage}`,
      `Board / IC: ${inlineDecode.boardIc}`,
      `Root Cause: ${inlineDecode.rootCause}`,
      ...inlineDecode.actions.map((a) => `- ${a}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInline(true);
      window.setTimeout(() => setCopiedInline(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/75 backdrop-blur-md px-4 pt-[10vh] pb-6"
      role="dialog"
      aria-modal="true"
      aria-label="AppleDFU Workbench Command Palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wb-glass-surface animate-modal-enter relative w-full max-w-2xl overflow-hidden rounded-2xl border border-white/15 bg-[var(--wb-elevated)] text-[var(--wb-text)] shadow-[0_28px_72px_-12px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.22)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/45 to-transparent"
        />

        {/* Spotlight Input Header */}
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3.5 bg-black/20">
          <Search className="h-4 w-4 text-cyan-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search ECID, A2991, M4 Air, j313, 4013, 0x60E, 0x6A6, or jump to action..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-[var(--wb-text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="rounded p-1 text-[var(--wb-text-muted)] hover:bg-white/10 hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="rounded border border-white/15 bg-white/8 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            ESC
          </kbd>
        </div>

        {/* Instant Inline DFU Error / Checkpoint Decode Card */}
        {inlineDecode && (
          <div className="border-b border-white/10 bg-gradient-to-r from-amber-500/12 via-slate-900/60 to-cyan-500/12 px-4 py-3.5 space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                {inlineDecode.kind === 'checkpoint' ? (
                  <Activity className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        inlineDecode.kind === 'checkpoint'
                          ? 'border-cyan-400/45 bg-cyan-500/18 text-cyan-200'
                          : 'border-amber-400/45 bg-amber-500/18 text-amber-200'
                      }`}
                    >
                      {inlineDecode.code}
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      {inlineDecode.title}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                    {inlineDecode.stage} · <span className="text-cyan-300">IC / Rail: {inlineDecode.boardIc}</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleCopyInlineDecode()}
                className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/30 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-white/10 shrink-0"
              >
                {copiedInline ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Decode</span>
                  </>
                )}
              </button>
            </div>

            <p className="text-xs leading-relaxed text-slate-200">{inlineDecode.rootCause}</p>

            {inlineDecode.actions.length > 0 && (
              <ul className="space-y-1 pl-4 list-disc text-[11px] text-[var(--wb-text-secondary)]">
                {inlineDecode.actions.slice(0, 3).map((act, idx) => (
                  <li key={idx}>{act}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Unified Results List */}
        <div ref={listRef} className="max-h-[54vh] overflow-y-auto p-2 space-y-3">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center space-y-1.5">
              <Wrench className="mx-auto h-5 w-5 text-[var(--wb-text-muted)]" />
              <div className="text-xs font-medium text-slate-200">
                No matching targets, ports, error codes, or actions for &quot;{trimmed}&quot;
              </div>
              <div className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                Try &quot;4013&quot;, &quot;0x60E&quot;, &quot;0x6A6&quot;, &quot;A2991&quot;, &quot;M4 Air&quot;, &quot;T2&quot;, or &quot;Preflight&quot;
              </div>
            </div>
          ) : (
            sectionOrder.map(({ key, label }) => {
              const sectionItems = items.filter((it) => it.section === key);
              if (sectionItems.length === 0) return null;
              return (
                <div key={key} className="space-y-1">
                  <div className="px-2.5 pt-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                    {label}
                  </div>
                  {sectionItems.map((item) => {
                    const globalIdx = items.indexOf(item);
                    const active = globalIdx === selectedIndex;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-active={active ? 'true' : 'false'}
                        onMouseEnter={() => setSelectedIndex(globalIdx)}
                        onClick={item.onSelect}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                          active
                            ? 'bg-cyan-500/18 border border-cyan-400/35 text-slate-100'
                            : 'border border-transparent text-[var(--wb-text-secondary)] hover:bg-white/6'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-cyan-300' : 'text-[var(--wb-text-muted)]'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-100 truncate">
                              {item.title}
                            </div>
                            <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                              {item.subtitle}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {item.badge && (
                            <span
                              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badgeToneClasses(item.badgeTone)}`}
                            >
                              {item.badge}
                            </span>
                          )}
                          {item.shortcut && (
                            <kbd className="rounded border border-white/15 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                              {item.shortcut}
                            </kbd>
                          )}
                          {active && <ArrowRight className="h-3.5 w-3.5 text-cyan-300" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-black/25 px-4 py-2 font-mono text-[10px] text-[var(--wb-text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Select</span>
            <span>ESC Close</span>
          </div>
          <div>Instant Decode: 4013 · 4047 · 75 · 0x60E · 0x666 · 0x1318 · 0x6A6</div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default CommandPalette;
