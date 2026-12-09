import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  Cpu,
  HardDrive,
  Info,
  Keyboard,
  Search,
  ShieldCheck,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import type { ConnectedDevice } from '../types';
import { DFU_PORT_SPECS, type ChassisPortDef, type DfuPortSpec } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';

interface DfuPortGuideViewProps {
  activeDevice?: ConnectedDevice | null;
  isDesktopApp?: boolean;
}

type ExtendedPortSpec = DfuPortSpec & {
  aNumbers?: string[];
  dfuCableNote?: string;
  uartCableNote?: string;
  warningNote?: string;
};

function findSpecForDevice(device: ConnectedDevice | null | undefined): string | null {
  if (!device) return null;
  const prod = (device.productType || '').trim().toLowerCase();
  const model = (device.modelName || '').trim().toLowerCase();
  const specs = DFU_PORT_SPECS as ExtendedPortSpec[];

  if (prod && prod !== 'unknown') {
    const exactProd = specs.find(
      (s) =>
        s.models.toLowerCase().includes(prod) ||
        (s.aNumbers ?? []).some((a) => a.toLowerCase() === prod)
    );
    if (exactProd) return exactProd.id;
  }

  if (device.architecture === 'ibridge_t2' || prod.startsWith('ibridge')) {
    const t2 = specs.find((s) => s.architecture === 'Intel T2');
    if (t2) return t2.id;
  }

  if (model) {
    const tokens = ['mac studio', 'mac mini', 'imac', 'macbook air', 'macbook pro 13', 'macbook pro'];
    for (const tok of tokens) {
      if (model.includes(tok)) {
        const match = specs.find(
          (s) =>
            s.family.toLowerCase().includes(tok) &&
            (model.includes('m4') ? s.models.toLowerCase().includes('m4') || s.family.toLowerCase().includes('m4') : true)
        );
        if (match) return match.id;
      }
    }
  }
  return null;
}

const PortConnectorSvg: React.FC<{ port: ChassisPortDef }> = ({ port }) => {
  const stroke = port.isDfu ? 'currentColor' : '#64748b';
  const fill = port.isDfu ? 'rgba(245, 158, 11, 0.2)' : '#0f172a';
  const accent = port.isDfu ? '#f59e0b' : '#94a3b8';

  switch (port.kind) {
    case 'usb-c':
      return (
        <svg viewBox="0 0 64 28" className="h-7 w-16" aria-hidden="true">
          <rect
            x="3"
            y="4"
            width="58"
            height="20"
            rx="10"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.2"
          />
          <rect x="13" y="12.2" width="38" height="3.6" rx="1.8" fill={accent} />
          {port.isDfu && (
            <path
              d="M34 5.5 L29.5 13.5 H33 L30.5 22.5 L36.5 13 H33 Z"
              fill="#fbbf24"
              opacity="0.95"
            />
          )}
        </svg>
      );

    case 'magsafe':
      return (
        <svg viewBox="0 0 84 28" className="h-7 w-20" aria-hidden="true">
          <rect
            x="3"
            y="4"
            width="78"
            height="20"
            rx="7"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.2"
          />
          {[18, 30, 42, 54, 66].map((cx) => (
            <circle key={cx} cx={cx} cy="14" r="2.6" fill={accent} />
          ))}
        </svg>
      );

    case 'ethernet':
      return (
        <svg viewBox="0 0 56 34" className="h-8 w-14" aria-hidden="true">
          <path
            d="M8 6 H20 V3 H36 V6 H48 V30 H8 Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          {[15, 20, 25, 30, 35, 40].map((x) => (
            <line
              key={x}
              x1={x}
              y1="9"
              x2={x}
              y2="16"
              stroke={accent}
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          ))}
        </svg>
      );

    case 'hdmi':
      return (
        <svg viewBox="0 0 68 28" className="h-7 w-16" aria-hidden="true">
          <path
            d="M6 6 H62 V16 L55 23 H13 L6 16 Z"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <rect x="15" y="12.5" width="38" height="3" rx="1" fill={accent} />
        </svg>
      );

    case 'power':
      return (
        <svg viewBox="0 0 54 32" className="h-8 w-14" aria-hidden="true">
          <rect
            x="4"
            y="5"
            width="46"
            height="22"
            rx="11"
            fill={fill}
            stroke={stroke}
            strokeWidth="2.2"
          />
          <circle cx="19" cy="16" r="3.4" fill={accent} />
          <circle cx="35" cy="16" r="3.4" fill={accent} />
        </svg>
      );

    case 'audio':
    default:
      return (
        <svg viewBox="0 0 32 32" className="h-7 w-8" aria-hidden="true">
          <circle cx="16" cy="16" r="11" fill={fill} stroke={stroke} strokeWidth="2.2" />
          <circle cx="16" cy="16" r="5" fill={accent} />
        </svg>
      );
  }
};

export const DfuPortGuideView: React.FC<DfuPortGuideViewProps> = ({
  activeDevice = null,
  isDesktopApp = false,
}) => {
  const allSpecs = DFU_PORT_SPECS as ExtendedPortSpec[];
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(
    () => findSpecForDevice(activeDevice) ?? allSpecs[0].id
  );
  const [autoMatchedId, setAutoMatchedId] = useState<string | null>(() =>
    findSpecForDevice(activeDevice)
  );

  useEffect(() => {
    const matched = findSpecForDevice(activeDevice);
    setAutoMatchedId(matched);
    if (matched) {
      setSelectedId(matched);
    }
  }, [activeDevice?.productType, activeDevice?.modelName, activeDevice?.architecture]);

  const filteredSpecs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allSpecs;
    return allSpecs.filter((spec) => {
      const aNums = (spec.aNumbers ?? []).join(' ').toLowerCase();
      return (
        spec.family.toLowerCase().includes(q) ||
        spec.models.toLowerCase().includes(q) ||
        spec.architecture.toLowerCase().includes(q) ||
        spec.dfuPortLocation.toLowerCase().includes(q) ||
        aNums.includes(q)
      );
    });
  }, [allSpecs, search]);

  const selected: ExtendedPortSpec =
    filteredSpecs.find((s) => s.id === selectedId) ??
    allSpecs.find((s) => s.id === selectedId) ??
    filteredSpecs[0] ??
    allSpecs[0];

  const isT2 = selected.architecture === 'Intel T2';
  const dfuCableGuidance = selected.dfuCableNote || selected.cableNote;
  const uartCableGuidance =
    selected.uartCableNote ||
    'USB 3.1/3.2 SuperSpeed (5–10 Gbps) or passive Thunderbolt 3/4 data cable (<1m) with SBU1/SBU2 lines connected directly to host Mac.';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="dfu-guide" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              Interactive Mac DFU Port Locator &amp; Cable Reference
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Locate the exact BootROM DFU USB-C receptacle, A-number mapping, separated DFU vs 1.2V UART cable requirements, and manual key combos.
            </p>
          </div>
        </div>
        {activeDevice && autoMatchedId && (
          <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 font-mono text-xs text-emerald-800 dark:text-emerald-300">
            Auto-matched connected target: {activeDevice.productType || activeDevice.modelName}
          </div>
        )}
      </div>

      {/* Interactive Model Selector + Chassis Schematic */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Searchable Model Picker */}
        <section className="lg:col-span-4 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-3 space-y-2 flex flex-col">
          <div className="px-1 pt-1 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
              Select Target Mac Hardware ({filteredSpecs.length}/{allSpecs.length})
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--wb-text-muted)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search model, Mac16,10, A3240..."
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear model search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1 max-h-[540px] overflow-y-auto pr-0.5">
            {filteredSpecs.length === 0 ? (
              <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 text-center text-xs text-[var(--wb-text-muted)] space-y-2">
                <div>No Mac models match &quot;{search}&quot;.</div>
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="text-blue-600 dark:text-blue-400 underline underline-offset-2"
                >
                  Clear filter
                </button>
              </div>
            ) : (
              filteredSpecs.map((spec) => {
                const active = spec.id === selected.id;
                const specT2 = spec.architecture === 'Intel T2';
                const isConnectedMatch = spec.id === autoMatchedId;
                return (
                  <button
                    key={spec.id}
                    type="button"
                    onClick={() => setSelectedId(spec.id)}
                    className={`w-full rounded-md border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-blue-600 dark:border-blue-500 bg-blue-600/8 dark:bg-blue-500/12 text-[var(--wb-text)]'
                        : 'border-transparent bg-transparent text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{spec.family}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isConnectedMatch && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">
                            LIVE
                          </span>
                        )}
                        <span
                          className={`font-mono text-[10px] font-semibold ${
                            specT2
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-blue-700 dark:text-blue-400'
                          }`}
                        >
                          {specT2 ? 'T2' : 'M-Series'}
                        </span>
                      </div>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--wb-text-muted)] truncate">
                      {spec.models}
                    </div>
                    {spec.aNumbers && spec.aNumbers.length > 0 && (
                      <div className="mt-1 font-mono text-[10px] text-[var(--wb-text-muted)] truncate">
                        {spec.aNumbers.join(' · ')}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Interactive SVG Chassis Port Schematic */}
        <section className="lg:col-span-8 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-border)] px-5 py-3.5">
            <div>
              <h2 className="text-base font-semibold text-[var(--wb-text)]">{selected.family}</h2>
              <div className="font-mono text-xs text-[var(--wb-text-secondary)]">{selected.models}</div>
              {selected.aNumbers && selected.aNumbers.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {selected.aNumbers.map((aNum) => (
                    <span
                      key={aNum}
                      className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--wb-text-secondary)]"
                    >
                      {aNum}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 font-mono text-xs">
              <span
                className={
                  isT2
                    ? 'text-amber-700 dark:text-amber-400 font-semibold'
                    : 'text-blue-700 dark:text-blue-400 font-semibold'
                }
              >
                {selected.firmwareRequired}
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="text-emerald-700 dark:text-emerald-400">
                {selected.vdmSupported ? 'VDM Supported' : 'Manual Key Combo'}
              </span>
            </div>
          </div>

          {/* Model-Specific Warning Note (e.g. M4 base MBP false-detection port) */}
          {selected.warningNote && (
            <div className="border-b border-amber-500/35 bg-amber-500/10 px-5 py-3 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Model-Specific Hardware Caution: </span>
                <span>{selected.warningNote}</span>
              </div>
            </div>
          )}

          {/* Schematic Canvas */}
          <div className="schematic-grid border-b border-[var(--wb-border)] px-6 py-8">
            <div className="mx-auto max-w-xl">
              <div className="mb-3 flex items-center justify-between font-mono text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                <span>
                  {selected.chassisForm === 'macbook-left'
                    ? '← Display Hinge / Rear Edge'
                    : '← Rear I/O Panel (Left)'}
                </span>
                <span>
                  {selected.chassisForm === 'macbook-left'
                    ? 'Trackpad / Front Edge →'
                    : 'Rear I/O Panel (Right) →'}
                </span>
              </div>

              {/* Machined Aluminum Chassis Edge with SVG Connectors */}
              <div className="rounded-xl border border-slate-300 bg-slate-200/90 dark:border-slate-700 dark:bg-[#171B24] px-6 py-7 shadow-inner transition-colors">
                <div className="flex flex-wrap items-center justify-around gap-5">
                  {selected.ports.map((port) => (
                    <div key={port.id} className="flex flex-col items-center gap-2">
                      <div
                        className={`relative flex items-center justify-center rounded-lg px-2 py-1.5 transition-all ${
                          port.isDfu
                            ? 'text-amber-600 dark:text-amber-400 ring-2 ring-amber-500/60 bg-amber-500/12 shadow-[0_0_18px_rgba(245,158,11,0.3)]'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <PortConnectorSvg port={port} />
                      </div>
                      <div className="text-center">
                        <div
                          className={`font-mono text-xs font-semibold ${
                            port.isDfu
                              ? 'text-amber-800 dark:text-amber-400'
                              : 'text-slate-700 dark:text-slate-400'
                          }`}
                        >
                          {port.label}
                        </div>
                        {port.isDfu && (
                          <div className="font-mono text-[10px] uppercase tracking-wider text-amber-700 dark:text-amber-300 font-semibold">
                            ▲ DFU / 1.2V UART
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Port Details, Separated Cable Notes & Key Fallback */}
          <div className="p-5 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-3.5">
              <div className="flex items-start gap-2.5">
                <Zap className="mt-0.5 h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    Exact DFU Receptacle
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--wb-text)]">
                    {selected.dfuPortLocation}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Cable className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    DFU Restore Cable
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--wb-text-secondary)]">
                    {dfuCableGuidance}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Terminal className="mt-0.5 h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    1.2V UART / VDM Cable
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--wb-text-secondary)]">
                    {uartCableGuidance}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3.5">
              <div className="flex items-start gap-2.5">
                <Keyboard className="mt-0.5 h-4 w-4 text-[var(--wb-text-muted)] shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    Manual Hardware Key Fallback
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] leading-relaxed text-[var(--wb-text-secondary)]">
                    {selected.keyCombo}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Cpu className="mt-0.5 h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                    Auto-Matched Firmware Class
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--wb-text-secondary)]">
                    Workbench automatically routes this hardware to{' '}
                    <span className="font-mono font-medium text-[var(--wb-text)]">
                      {selected.firmwareRequired}
                    </span>
                    .
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Cable Verification & (Web-only) macOS Disk Permissions Reference */}
      <div className={`grid grid-cols-1 gap-6 ${isDesktopApp ? '' : 'lg:grid-cols-2'}`}>
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-sm font-semibold text-[var(--wb-text)]">
              USB-C Cable &amp; VDM Hardware Requirements
            </h3>
          </div>
          <ul className="space-y-2 text-xs leading-relaxed text-[var(--wb-text-secondary)]">
            <li>
              <strong className="text-[var(--wb-text)]">DFU Revive / Restore:</strong> Direct USB-C data cable (USB 2.0 or USB 3.x passive) plugged directly into the designated DFU port with no hubs or docks.
            </li>
            <li>
              <strong className="text-[var(--wb-text)]">1.2V UART &amp; VDM:</strong> Requires a USB 3.1/3.2 SuperSpeed (5–10 Gbps) or passive Thunderbolt 3/4 cable (&lt;1m) with SBU1/SBU2 pins wired. Apple’s white 2m charge cable lacks SBU1/SBU2 lines and cannot carry 1.2V UART.
            </li>
            <li>
              <strong className="text-amber-700 dark:text-amber-300">Host Tip:</strong> Use an Apple Silicon host Mac for one-click <span className="font-mono">macvdmtool</span> VDM triggers; Intel host Macs still perform full DFU Revive/Restore via <span className="font-mono">cfgutil</span>.
            </li>
          </ul>
        </section>

        {!isDesktopApp && (
          <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-[var(--wb-text)]">
                macOS Hard-Drive Access for Auto-IPSW Discovery
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-[var(--wb-text-secondary)]">
              To automatically detect and pull firmware already downloaded by Apple Configurator or Finder into <span className="font-mono text-[var(--wb-text)]">./ipsw_cache</span>, grant your Terminal app Full Disk Access:
            </p>
            <div className="flex items-start gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3.5 py-2.5 text-xs text-[var(--wb-text-secondary)]">
              <Info className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>
                <strong className="text-[var(--wb-text)]">System Settings → Privacy &amp; Security → Full Disk Access</strong> → enable <strong className="text-[var(--wb-text)]">Terminal</strong> (or iTerm2), then restart <span className="font-mono text-[var(--wb-text)]">./setup_and_run.sh</span>.
              </span>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
