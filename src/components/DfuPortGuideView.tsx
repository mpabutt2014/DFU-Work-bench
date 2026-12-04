import { Cable, FolderKey, ShieldAlert, Usb } from 'lucide-react';
import { DFU_PORT_SPECS } from '../data/dfuPorts';

export function DfuPortGuideView() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
          DFU Port, Cable &amp; macOS Disk Access Guide
        </h1>
        <p className="text-xs text-[#94A3B8] mt-1">
          Bench reference for designated Apple Silicon &amp; T2 DFU ports, SuperSpeed USB-C cabling, and Finder / Apple Configurator cache permissions.
        </p>
      </div>

      {/* Key Hardware & macOS Permission Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Cable className="w-4 h-4 text-[#3B82F6]" />
            SuperSpeed USB-C Cable
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Use a USB 3.x (5–10 Gbps) or passive Thunderbolt 3/4 cable with SBU1/SBU2 lines wired. White Apple USB-C charge cables are USB 2.0 only and lack UART debug pins.
          </p>
        </div>

        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Usb className="w-4 h-4 text-[#10B981]" />
            Direct Host-to-Target Link
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Connect directly from an Apple Silicon Host Mac into the Target Mac&apos;s designated DFU port without hubs so USB-PD VDM commands reach the controller cleanly.
          </p>
        </div>

        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
            BootROM Serial Privacy
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            In DFU (<span className="font-mono text-[#CBD5E1]">0x1227</span>), BootROM hides the string serial number. Once seen in Normal/Recovery or tagged manually, this workbench restores it from the ECID database.
          </p>
        </div>

        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <FolderKey className="w-4 h-4 text-[#3B82F6]" />
            macOS Hard Drive Permission
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            To auto-pull IPSWs from Apple Configurator &amp; Finder caches, grant <strong className="text-[#E2E8F0]">Terminal</strong> Full Disk Access in <span className="font-mono text-[#CBD5E1]">System Settings → Privacy &amp; Security</span>.
          </p>
        </div>
      </div>

      {/* Designated DFU Port Matrix */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#1E293B]">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">
            Designated Mac DFU &amp; Serial Debug Port Locations
          </h2>
          <p className="text-xs text-[#94A3B8] mt-1">
            Only the dedicated DFU controller port accepts USB-PD VDM commands and exposes the 1.2V UART console.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1E293B] bg-[#0F141C] text-[#94A3B8]">
                <th className="py-3 px-6 font-medium">Mac Family</th>
                <th className="py-3 px-4 font-medium">Models / Identifiers</th>
                <th className="py-3 px-4 font-medium">Designated DFU Port</th>
                <th className="py-3 px-6 font-medium">Bench Cable Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]/70">
              {DFU_PORT_SPECS.map((spec) => (
                <tr key={spec.family} className="hover:bg-[#0F141C]/80 transition-colors">
                  <td className="py-3.5 px-6 font-semibold text-[#F1F5F9] whitespace-nowrap">
                    {spec.family}
                  </td>
                  <td className="py-3.5 px-4 font-mono text-[#94A3B8]">{spec.models}</td>
                  <td className="py-3.5 px-4 text-[#E2E8F0] font-medium">
                    {spec.dfuPortLocation}
                  </td>
                  <td className="py-3.5 px-6 text-[#94A3B8]">{spec.cableNote}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
