import React, { useState } from 'react';
import {
  Cable,
  Cpu,
  HardDrive,
  Info,
  Keyboard,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { DFU_PORT_SPECS, type DfuPortSpec } from '../data/dfuPorts';

export const DfuPortGuideView: React.FC = () => {
  const [selectedId, setSelectedId] = useState<string>(DFU_PORT_SPECS[0].id);

  const selected: DfuPortSpec =
    DFU_PORT_SPECS.find((s) => s.id === selectedId) ?? DFU_PORT_SPECS[0];

  const isT2 = selected.architecture === 'Intel T2';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-800/80 pb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
          Interactive Mac DFU Port Locator &amp; Cable Reference
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Select any Apple Silicon or Intel T2 Mac model to locate its exact BootROM DFU USB-C receptacle, required IPSW architecture, and manual key fallback.
        </p>
      </div>

      {/* Interactive Model Selector + Chassis Schematic */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Model Picker */}
        <section className="lg:col-span-4 rounded-lg border border-slate-800 bg-[#0D121A] p-3 space-y-1">
          <div className="px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Select Target Mac Hardware
          </div>
          {DFU_PORT_SPECS.map((spec) => {
            const active = spec.id === selected.id;
            const specT2 = spec.architecture === 'Intel T2';
            return (
              <button
                key={spec.id}
                type="button"
                onClick={() => setSelectedId(spec.id)}
                className={`w-full rounded-md border px-3 py-2.5 text-left transition-colors ${
                  active
                    ? 'border-blue-500 bg-[#111827] text-slate-100'
                    : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-900/70 hover:text-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{spec.family}</span>
                  <span
                    className={`font-mono text-[10px] shrink-0 ${
                      specT2 ? 'text-amber-400' : 'text-blue-400'
                    }`}
                  >
                    {specT2 ? 'T2' : 'M-Series'}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 truncate">{spec.models}</div>
              </button>
            );
          })}
        </section>

        {/* Right: Interactive SVG Chassis Port Schematic */}
        <section className="lg:col-span-8 rounded-lg border border-slate-800 bg-[#0D121A] overflow-hidden flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3.5">
            <div>
              <h2 className="text-base font-semibold text-slate-100">{selected.family}</h2>
              <div className="font-mono text-xs text-slate-400">{selected.models}</div>
            </div>
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className={isT2 ? 'text-amber-400 font-semibold' : 'text-blue-400 font-semibold'}>
                {selected.firmwareRequired}
              </span>
              <span className="text-slate-700">·</span>
              <span className="text-emerald-400">
                {selected.vdmSupported ? 'VDM Supported' : 'Manual Key Combo'}
              </span>
            </div>
          </div>

          {/* Schematic Canvas */}
          <div className="schematic-grid border-b border-slate-800 px-6 py-8">
            <div className="mx-auto max-w-xl">
              <div className="mb-3 flex items-center justify-between font-mono text-[11px] uppercase tracking-wider text-slate-500">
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

              {/* Machined Aluminum Chassis Edge SVG */}
              <div className="rounded-xl border border-slate-700 bg-[#131B26] px-6 py-7 shadow-inner">
                <div className="flex flex-wrap items-center justify-around gap-4">
                  {selected.ports.map((port) => {
                    const portWidth =
                      port.kind === 'magsafe'
                        ? 'w-20'
                        : port.kind === 'ethernet' || port.kind === 'hdmi'
                          ? 'w-16'
                          : port.kind === 'audio'
                            ? 'w-9'
                            : 'w-14';
                    return (
                      <div key={port.id} className="flex flex-col items-center gap-2.5">
                        <div
                          className={`relative flex items-center justify-center h-6 ${portWidth} ${
                            port.kind === 'audio' ? 'rounded-full' : 'rounded-full'
                          } border-2 transition-all ${
                            port.isDfu
                              ? 'border-amber-400 bg-amber-500/20 shadow-[0_0_16px_rgba(245,158,11,0.35)]'
                              : 'border-slate-600 bg-[#070A0F]'
                          }`}
                        >
                          {port.kind === 'usb-c' && (
                            <div
                              className={`h-1 w-8 rounded-full ${
                                port.isDfu ? 'bg-amber-300' : 'bg-slate-600'
                              }`}
                            />
                          )}
                          {port.kind === 'magsafe' && (
                            <div className="flex items-center gap-1">
                              {[1, 2, 3, 4, 5].map((p) => (
                                <span key={p} className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                              ))}
                            </div>
                          )}
                          {port.kind === 'audio' && (
                            <div className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                          )}
                        </div>
                        <div className="text-center">
                          <div
                            className={`font-mono text-xs font-semibold ${
                              port.isDfu ? 'text-amber-400' : 'text-slate-400'
                            }`}
                          >
                            {port.label}
                          </div>
                          {port.isDfu && (
                            <div className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                              ▲ DFU / 1.2V UART
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Port Details & Key Fallback */}
          <div className="p-5 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <Zap className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Exact DFU Receptacle
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-slate-200">
                    {selected.dfuPortLocation}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Cable className="mt-0.5 h-4 w-4 text-blue-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Cable Requirement
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-slate-300">
                    {selected.cableNote}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <Keyboard className="mt-0.5 h-4 w-4 text-slate-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Manual Hardware Key Fallback
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] leading-relaxed text-slate-300">
                    {selected.keyCombo}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <Cpu className="mt-0.5 h-4 w-4 text-emerald-400 shrink-0" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Auto-Matched Firmware Class
                  </div>
                  <div className="mt-0.5 text-xs text-slate-300">
                    Workbench automatically routes this hardware to{' '}
                    <span className="font-mono text-slate-100">{selected.firmwareRequired}</span>.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Cable Verification & macOS Disk Permissions Reference */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-800 bg-[#0D121A] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              USB-C Cable &amp; VDM Hardware Requirements
            </h3>
          </div>
          <ul className="space-y-2 text-xs leading-relaxed text-slate-300">
            <li>
              <strong className="text-slate-100">Required:</strong> USB 3.1/3.2 SuperSpeed (5–10 Gbps) or passive Thunderbolt 3/4 USB-C cable (under 1m recommended).
            </li>
            <li>
              <strong className="text-red-400">Avoid:</strong> Apple’s white 2m USB-C charging cable (USB 2.0 only — lacks SBU1/SBU2 lines needed for 1.2V UART and fails VDM), active optical cables, or USB-C hubs.
            </li>
            <li>
              <strong className="text-amber-300">Host Tip:</strong> Use an Apple Silicon host Mac for one-click <span className="font-mono">macvdmtool</span> VDM triggers; Intel host Macs still perform full DFU Revive/Restore via <span className="font-mono">cfgutil</span>.
            </li>
          </ul>
        </section>

        <section className="rounded-lg border border-slate-800 bg-[#0D121A] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              macOS Hard-Drive Access for Auto-IPSW Discovery
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            To automatically detect and pull firmware already downloaded by Apple Configurator or Finder into <span className="font-mono text-slate-300">./ipsw_cache</span>, grant your Terminal app Full Disk Access:
          </p>
          <div className="flex items-start gap-2 rounded-md border border-slate-800 bg-[#090D14] px-3.5 py-2.5 text-xs text-slate-300">
            <Info className="mt-0.5 h-4 w-4 text-blue-400 shrink-0" />
            <span>
              <strong>System Settings → Privacy &amp; Security → Full Disk Access</strong> → enable <strong>Terminal</strong> (or iTerm2), then restart <span className="font-mono text-slate-200">./setup_and_run.sh</span>.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
