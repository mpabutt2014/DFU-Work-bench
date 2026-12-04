import { Cable, ShieldAlert, Usb } from 'lucide-react';
import { DFU_PORT_SPECS } from '../data/dfuPorts';

export function DfuPortGuideView() {
  return (
    <div className="space-y-5">
      {/* Cable & Host Requirements */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Cable className="w-4 h-4 text-[#3B82F6]" />
            SuperSpeed USB-C / Thunderbolt Cable
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Use a USB 3.x (5Gbps / 10Gbps) or passive Thunderbolt 3/4 cable with SBU1/SBU2 and SuperSpeed lanes wired. Standard Apple USB-C charging cables are USB 2.0 only and cannot carry 1.2V UART serial debug lines.
          </p>
        </div>

        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <Usb className="w-4 h-4 text-[#10B981]" />
            Direct Host-to-Target Connection
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Plug directly from an Apple Silicon host Mac into the target Mac&apos;s designated DFU port. Intermediate USB-C docks or unpowered hubs intercept USB-PD Vendor Defined Messages (<span className="font-mono text-[#CBD5E1]">macvdmtool</span>).
          </p>
        </div>

        <div className="p-5 bg-[#131922] border border-[#1E293B] rounded-lg space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
            BootROM Serial Privacy in DFU
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            In DFU Mode (<span className="font-mono text-[#CBD5E1]">0x1227</span>), Apple BootROM hides the hardware serial string and exposes only ECID, CPID, and BDID. Connect once in Normal/Recovery or tag manually to cache the Serial in <span className="font-mono text-[#CBD5E1]">./device_db/devices.json</span>.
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
