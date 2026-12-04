import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Cpu,
  Download,
  Edit3,
  FilePlus2,
  FileText,
  Laptop,
  Plus,
  Radio,
  Save,
  Terminal,
  Usb,
  Zap,
} from 'lucide-react';
import { formatDateShort, formatTimestampShort } from '../data/dfuPorts';
import type {
  BridgeHealth,
  ConnectedDevice,
  EcidLogMode,
  WorkbenchPage,
} from '../types';

interface ActiveUsbTargetPageProps {
  bridgeConnected: boolean;
  bridgeHealth: BridgeHealth | null;
  devices: ConnectedDevice[];
  activeDevice: ConnectedDevice | null;
  ecidLogMode: EcidLogMode;
  ecidLogContent: string;
  isLoadingLog: boolean;
  onSelectDevice: (ecid: string) => void;
  onNavigatePage: (page: WorkbenchPage) => void;
  onUpdateLogMode: (mode: EcidLogMode) => void;
  onCreateNewSessionFile: (ecid: string) => Promise<void>;
  onDownloadEcidLog: (ecid: string, filename?: string) => void;
  onRefreshEcidLog: (ecid: string, filename?: string) => void;
  onSaveDeviceDetails: (
    ecid: string,
    payload: { serialNumber?: string; repairNotes?: string }
  ) => Promise<void>;
  onAddHistoryNote: (ecid: string, summary: string) => Promise<void>;
}

export function ActiveUsbTargetPage({
  bridgeConnected,
  bridgeHealth,
  devices,
  activeDevice,
  ecidLogMode,
  ecidLogContent,
  isLoadingLog,
  onSelectDevice,
  onNavigatePage,
  onUpdateLogMode,
  onCreateNewSessionFile,
  onDownloadEcidLog,
  onRefreshEcidLog,
  onSaveDeviceDetails,
  onAddHistoryNote,
}: ActiveUsbTargetPageProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [newLogNote, setNewLogNote] = useState('');
  const [notesSaved, setNotesSaved] = useState(false);
  const [logSubTab, setLogSubTab] = useState<'timeline' | 'raw-file'>('timeline');
  const [selectedLogFile, setSelectedLogFile] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setSerialDraft(activeDevice?.serialNumber ?? '');
    setNotesDraft(activeDevice?.repairNotes ?? '');
    setSelectedLogFile(activeDevice?.activeSessionLogFile ?? '');
    setEditingSerial(false);
  }, [
    activeDevice?.ecid,
    activeDevice?.serialNumber,
    activeDevice?.repairNotes,
    activeDevice?.activeSessionLogFile,
  ]);

  const handleCopy = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSaveSerial = async () => {
    if (!activeDevice) return;
    setIsSaving(true);
    try {
      await onSaveDeviceDetails(activeDevice.ecid, { serialNumber: serialDraft.trim() });
      setEditingSerial(false);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!activeDevice) return;
    setIsSaving(true);
    try {
      await onSaveDeviceDetails(activeDevice.ecid, { repairNotes: notesDraft });
      setNotesSaved(true);
      setTimeout(() => setNotesSaved(false), 1800);
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDevice || !newLogNote.trim()) return;
    setIsSaving(true);
    try {
      await onAddHistoryNote(activeDevice.ecid, newLogNote.trim());
      setNewLogNote('');
    } finally {
      setIsSaving(false);
    }
  };

  const sessionOutcomeLabel = (status: ConnectedDevice['lastSessionStatus']) => {
    if (status === 'passed') return { text: '● LAST SESSION PASSED', cls: 'text-[#10B981]' };
    if (status === 'failed') return { text: '✖ LAST SESSION FAILED', cls: 'text-[#EF4444]' };
    if (status === 'active') return { text: '● SESSION ACTIVE', cls: 'text-[#3B82F6]' };
    return { text: '○ READY FOR SESSION', cls: 'text-[#94A3B8]' };
  };

  const dfuStageColor =
    activeDevice?.mode === 'DFU'
      ? 'text-[#F59E0B]'
      : activeDevice?.mode === 'Recovery'
      ? 'text-[#3B82F6]'
      : activeDevice?.mode === 'Normal'
      ? 'text-[#10B981]'
      : 'text-[#64748B]';

  return (
    <div className="space-y-6">
      {/* Page Title & Quick Device Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
            Active USB Target &amp; ECID Session
          </h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Live four-stage hardware link from Host Mac to Target Mac with automatic per-ECID session logging.
          </p>
        </div>

        {devices.length > 1 && (
          <div className="flex items-center gap-2.5">
            <label htmlFor="target-switcher" className="text-xs text-[#94A3B8] whitespace-nowrap">
              Active Target ({devices.length}):
            </label>
            <select
              id="target-switcher"
              value={activeDevice?.ecid ?? ''}
              onChange={(e) => onSelectDevice(e.target.value)}
              className="px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#131922] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
            >
              {devices.map((d) => (
                <option key={d.ecid} value={d.ecid}>
                  {d.modelName} · {d.mode.toUpperCase()} · {d.serialNumber || d.ecid.slice(-8)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* TOP ECID SESSION BAR — Dedicated per ECID (Passed / Failed / Cumulative Log File) */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-[#F1F5F9]">
                ECID Session
              </span>
              <span className="text-xs font-mono text-[#3B82F6] tabular-nums">
                {activeDevice ? activeDevice.ecid : 'No ECID Connected'}
              </span>
              {activeDevice && (
                <>
                  <span className="text-[#475569]">·</span>
                  <span className={`text-xs font-mono font-semibold ${sessionOutcomeLabel(activeDevice.lastSessionStatus).cls}`}>
                    {sessionOutcomeLabel(activeDevice.lastSessionStatus).text}
                  </span>
                </>
              )}
            </div>

            {activeDevice ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-[#94A3B8] tabular-nums">
                <span>Attempts: {activeDevice.sessionCount}</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#10B981]">Passed: {activeDevice.passedCount}</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#EF4444]">Failed: {activeDevice.failedCount}</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#CBD5E1]">
                  Log File: ./device_db/sessions/{activeDevice.activeSessionLogFile}
                </span>
              </div>
            ) : (
              <p className="text-xs text-[#94A3B8]">
                Connect a Target Mac, iPhone, or iPad to open or resume its persistent ECID session automatically.
              </p>
            )}
          </div>

          {/* Per-ECID Log Mode Selector + New File / Download Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-0.5 bg-[#0A0E14] border border-[#1E293B] rounded-md">
              <button
                type="button"
                onClick={() => onUpdateLogMode('append')}
                disabled={!bridgeConnected}
                className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  ecidLogMode === 'append'
                    ? 'bg-[#1E293B] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Append Under ECID
              </button>
              <button
                type="button"
                onClick={() => onUpdateLogMode('new_file')}
                disabled={!bridgeConnected}
                className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  ecidLogMode === 'new_file'
                    ? 'bg-[#1E293B] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                New File Per Attempt
              </button>
            </div>

            {activeDevice && (
              <>
                <button
                  type="button"
                  onClick={() => onCreateNewSessionFile(activeDevice.ecid)}
                  disabled={!bridgeConnected}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  New ECID File
                </button>
                <button
                  type="button"
                  onClick={() => onDownloadEcidLog(activeDevice.ecid, selectedLogFile || undefined)}
                  disabled={!bridgeConnected}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export .LOG
                </button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* 4-STAGE HARDWARE TOPOLOGY: Host Mac -> Central -> DFU Mode -> Target Mac */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-stretch">
        {/* Stage 1: Host Mac */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-[#94A3B8]">01 · HOST MAC</span>
              <Laptop className="w-4 h-4 text-[#3B82F6]" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F1F5F9]">
                {bridgeHealth?.hostName || 'Local macOS Host'}
              </h2>
              <p className="text-xs font-mono text-[#94A3B8] mt-1">
                {bridgeHealth
                  ? `${bridgeHealth.platform} ${bridgeHealth.osRelease || ''} · ${bridgeHealth.arch}`
                  : 'Waiting for local bridge :8765'}
              </p>
            </div>

            <dl className="space-y-2 pt-3 border-t border-[#1E293B] text-xs font-mono">
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">macvdmtool</dt>
                <dd className={bridgeHealth?.tools.macvdmtool ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                  {bridgeHealth?.tools.macvdmtool ? 'Ready' : 'Not Built'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">cfgutil</dt>
                <dd className={bridgeHealth?.tools.cfgutil ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                  {bridgeHealth?.tools.cfgutil ? 'Apple Configurator' : 'Fallback'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">libirecovery</dt>
                <dd className={bridgeHealth?.tools.irecovery ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                  {bridgeHealth?.tools.irecovery ? 'Ready' : 'Pending'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="pt-3 border-t border-[#1E293B] flex items-center justify-between text-xs font-mono">
            <span className={bridgeConnected ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
              {bridgeConnected ? '● Bridge Online' : '○ Offline'}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[#475569] hidden xl:block" />
          </div>
        </div>

        {/* Stage 2: Central (USB-C PD Bridge & Cache Bus) */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-[#94A3B8]">02 · CENTRAL</span>
              <Radio className="w-4 h-4 text-[#10B981]" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F1F5F9]">
                USB-C PD &amp; Session Bus
              </h2>
              <p className="text-xs font-mono text-[#94A3B8] mt-1">
                SuperSpeed Data · HPM VDM · 1.2V UART
              </p>
            </div>

            <dl className="space-y-2 pt-3 border-t border-[#1E293B] text-xs font-mono">
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">Telemetry Poller</dt>
                <dd className="text-[#CBD5E1] tabular-nums">1.5s Live Sync</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">USB Port Path</dt>
                <dd className="text-[#CBD5E1] truncate max-w-[140px]">
                  {activeDevice?.usbLocation || 'Awaiting Cable'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">Serial Console</dt>
                <dd className={bridgeHealth?.serialActive ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                  {bridgeHealth?.serialActive ? '115200 Active' : 'Standby'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="pt-3 border-t border-[#1E293B] flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => onNavigatePage('ipsw-manager')}
              className="text-[#3B82F6] hover:text-[#60A5FA] font-medium whitespace-nowrap"
            >
              Open Firmware Cache →
            </button>
            <ArrowRight className="w-3.5 h-3.5 text-[#475569] hidden xl:block" />
          </div>
        </div>

        {/* Stage 3: DFU Mode */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-[#94A3B8]">03 · DFU MODE</span>
              <Zap className="w-4 h-4 text-[#F59E0B]" />
            </div>
            <div>
              <h2 className={`text-base font-semibold font-mono ${dfuStageColor}`}>
                {activeDevice
                  ? activeDevice.mode === 'DFU'
                    ? 'DFU ACTIVE (0x1227)'
                    : activeDevice.mode === 'Recovery'
                    ? 'RECOVERY (0x1281)'
                    : 'NORMAL OS BOOT'
                  : 'NO USB STATE'}
              </h2>
              <p className="text-xs text-[#94A3B8] mt-1">
                {activeDevice?.mode === 'DFU'
                  ? 'Target BootROM ready for Revive or Erase & Restore.'
                  : activeDevice
                  ? 'Use USB-C PD VDM to enter DFU without keyboard combos.'
                  : 'Connect target Mac to its designated DFU USB-C port.'}
              </p>
            </div>

            <dl className="space-y-2 pt-3 border-t border-[#1E293B] text-xs font-mono">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#94A3B8]">Detected Chip</dt>
                <dd
                  className={`font-semibold truncate ${
                    activeDevice?.requiredFirmwareKind === 'ibridge'
                      ? 'text-[#F59E0B]'
                      : activeDevice?.requiredFirmwareKind === 'universal_mac'
                      ? 'text-[#60A5FA]'
                      : 'text-[#F1F5F9]'
                  }`}
                >
                  {activeDevice?.chipFamily || '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#94A3B8]">Chip / Board</dt>
                <dd className="text-[#F1F5F9] tabular-nums">
                  {activeDevice ? `${activeDevice.chipId} · ${activeDevice.boardId}` : '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[#94A3B8] shrink-0">Auto IPSW</dt>
                <dd
                  className={`truncate max-w-[155px] ${
                    activeDevice?.recommendedIpsw ? 'text-[#10B981]' : 'text-[#94A3B8]'
                  }`}
                  title={activeDevice?.recommendedIpsw || 'Scanning MacBook cache...'}
                >
                  {activeDevice
                    ? activeDevice.recommendedIpsw || 'Scanning / Not Cached'
                    : '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#94A3B8]">Last Sync</dt>
                <dd className="text-[#CBD5E1] tabular-nums">
                  {activeDevice ? formatTimestampShort(activeDevice.lastSyncedAt) : '—'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="pt-3 border-t border-[#1E293B] flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => onNavigatePage('dfu-restore')}
              className="text-[#3B82F6] hover:text-[#60A5FA] font-semibold whitespace-nowrap"
            >
              Go to DFU &amp; Restore →
            </button>
            <ArrowRight className="w-3.5 h-3.5 text-[#475569] hidden xl:block" />
          </div>
        </div>

        {/* Stage 4: Target Mac */}
        <div className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-[#94A3B8]">04 · TARGET MAC</span>
              <Cpu className="w-4 h-4 text-[#3B82F6]" />
            </div>

            {!activeDevice ? (
              <div className="py-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#CBD5E1]">
                  <Usb className="w-4 h-4 text-[#64748B]" />
                  No Target Detected
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Plug a MacBook, Mac mini, Studio, iPhone, or iPad directly into your Host Mac using a SuperSpeed USB-C data cable.
                </p>
              </div>
            ) : (
              <>
                <div>
                  <h2 className="text-base font-semibold text-[#F1F5F9] leading-snug">
                    {activeDevice.modelName}
                  </h2>
                  <p className="text-xs font-mono text-[#94A3B8] mt-1">
                    {activeDevice.productType} ·{' '}
                    <span
                      className={
                        activeDevice.requiredFirmwareKind === 'ibridge'
                          ? 'text-[#F59E0B]'
                          : activeDevice.requiredFirmwareKind === 'universal_mac'
                          ? 'text-[#60A5FA]'
                          : 'text-[#CBD5E1]'
                      }
                    >
                      {activeDevice.requiredFirmwareKind === 'ibridge'
                        ? 'iBridgeOS Restore'
                        : activeDevice.requiredFirmwareKind === 'universal_mac'
                        ? 'UniversalMac Restore'
                        : activeDevice.chipFamily || 'Apple Device'}
                    </span>
                  </p>
                </div>

                {/* Hardware Serial Number with Edit & Copy */}
                <div className="pt-3 border-t border-[#1E293B] space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-mono text-[#94A3B8]">
                    <span>Serial Number</span>
                    <span>
                      {activeDevice.serialSource === 'live'
                        ? 'Live USB'
                        : activeDevice.serialSource === 'cached'
                        ? 'Cached (ECID DB)'
                        : 'Manual'}
                    </span>
                  </div>

                  {editingSerial ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={serialDraft}
                        onChange={(e) => setSerialDraft(e.target.value.toUpperCase())}
                        className="w-full px-2 py-1 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#3B82F6] rounded focus:outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={handleSaveSerial}
                        disabled={isSaving}
                        className="px-2 py-1 text-xs font-medium text-white bg-[#3B82F6] rounded shrink-0"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-mono font-semibold text-[#F1F5F9] truncate">
                        {activeDevice.serialNumber || 'Click Edit to Tag'}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {activeDevice.serialNumber && (
                          <button
                            type="button"
                            onClick={() => handleCopy('serial', activeDevice.serialNumber)}
                            className="p-1 text-[#94A3B8] hover:text-white rounded"
                            title="Copy Serial Number"
                          >
                            {copiedField === 'serial' ? (
                              <Check className="w-3.5 h-3.5 text-[#10B981]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditingSerial(true)}
                          className="p-1 text-[#94A3B8] hover:text-white rounded"
                          title="Edit Serial Number"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between text-xs font-mono pt-1">
                    <span className="text-[#94A3B8]">ECID</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('ecid', activeDevice.ecid)}
                      className="text-[#CBD5E1] hover:text-white flex items-center gap-1 tabular-nums"
                      title="Copy ECID"
                    >
                      <span>{activeDevice.ecid}</span>
                      {copiedField === 'ecid' ? (
                        <Check className="w-3 h-3 text-[#10B981]" />
                      ) : (
                        <Copy className="w-3 h-3 text-[#64748B]" />
                      )}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="pt-3 border-t border-[#1E293B] flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() => onNavigatePage('serial-console')}
              className="flex items-center gap-1 text-[#CBD5E1] hover:text-white font-medium whitespace-nowrap"
            >
              <Terminal className="w-3.5 h-3.5 text-[#3B82F6]" />
              Serial Console →
            </button>
          </div>
        </div>
      </section>

      {/* LOWER SECTION: Active ECID Cumulative Session Logs + Technician Notes */}
      {activeDevice && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left 7 Cols: Cumulative ECID Session Timeline & Raw Per-ECID .LOG Viewer */}
          <div className="lg:col-span-7 bg-[#131922] border border-[#1E293B] rounded-lg flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[#3B82F6]" />
                <h2 className="text-sm font-semibold text-[#F1F5F9]">
                  Session History for {activeDevice.ecid}
                </h2>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center p-0.5 bg-[#0A0E14] border border-[#1E293B] rounded-md">
                  <button
                    type="button"
                    onClick={() => setLogSubTab('timeline')}
                    className={`px-2.5 py-1 text-xs font-medium rounded ${
                      logSubTab === 'timeline'
                        ? 'bg-[#1E293B] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Session History ({activeDevice.history.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLogSubTab('raw-file');
                      onRefreshEcidLog(activeDevice.ecid, selectedLogFile || undefined);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded ${
                      logSubTab === 'raw-file'
                        ? 'bg-[#1E293B] text-[#F1F5F9]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Raw .LOG File
                  </button>
                </div>
              </div>
            </div>

            {logSubTab === 'timeline' ? (
              <div className="divide-y divide-[#1E293B]/70 max-h-[360px] overflow-y-auto">
                {activeDevice.history.length === 0 ? (
                  <p className="px-5 py-8 text-xs text-[#64748B] text-center">
                    No attempts logged yet for this ECID. Every DFU, Revive, or Restore attempt automatically generates a unique timestamped .log file here.
                  </p>
                ) : (
                  activeDevice.history.map((entry) => {
                    const isPassed = entry.outcome === 'passed' || entry.status === 'success';
                    const isFailed = entry.outcome === 'failed' || entry.status === 'error';
                    const attemptFile =
                      entry.attemptLogFile || entry.sessionLogFile || entry.logFile || null;
                    return (
                      <div
                        key={entry.id}
                        className="px-5 py-3 flex flex-wrap items-start justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            <span className="text-[#94A3B8] tabular-nums">
                              #{entry.attemptNumber ?? '—'}
                            </span>
                            <span className="text-[#E2E8F0] font-semibold">
                              {entry.action.toUpperCase()}
                            </span>
                            <span
                              className={
                                isPassed
                                  ? 'text-[#10B981] font-semibold'
                                  : isFailed
                                  ? 'text-[#EF4444] font-semibold'
                                  : 'text-[#3B82F6] font-semibold'
                              }
                            >
                              {isPassed ? '● PASSED' : isFailed ? '✖ FAILED' : '● LOGGED'}
                            </span>
                            <span className="text-[#64748B] tabular-nums">
                              {formatDateShort(entry.timestamp)}
                            </span>
                          </div>
                          <p className="text-[#E2E8F0]">{entry.summary}</p>
                          {entry.failureReason && (
                            <p className="font-mono text-[11px] text-[#FCA5A5] break-words">
                              Error: {entry.failureReason}
                            </p>
                          )}
                          {(entry.ipswFilename || attemptFile) && (
                            <p className="font-mono text-[11px] text-[#64748B] truncate">
                              {entry.ipswFilename ? `IPSW: ${entry.ipswFilename} · ` : ''}
                              {attemptFile}
                            </p>
                          )}
                        </div>

                        {attemptFile && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLogFile(attemptFile);
                                setLogSubTab('raw-file');
                                onRefreshEcidLog(activeDevice.ecid, attemptFile);
                              }}
                              className="px-2 py-1 text-[11px] font-mono text-[#CBD5E1] bg-[#0A0E14] hover:bg-[#1E293B] border border-[#1E293B] rounded whitespace-nowrap"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => onDownloadEcidLog(activeDevice.ecid, attemptFile)}
                              className="flex items-center gap-1 px-2 py-1 text-[11px] font-mono text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] rounded whitespace-nowrap"
                            >
                              <Download className="w-3 h-3" />
                              .LOG
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="p-4 space-y-3">
                {activeDevice.sessionLogFiles.length > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={selectedLogFile || activeDevice.activeSessionLogFile}
                      onChange={(e) => {
                        setSelectedLogFile(e.target.value);
                        onRefreshEcidLog(activeDevice.ecid, e.target.value);
                      }}
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded"
                    >
                      {activeDevice.sessionLogFiles.map((f) => (
                        <option key={f.filename} value={f.filename}>
                          {f.filename} ({(f.sizeBytes / 1024).toFixed(1)} KB)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => onDownloadEcidLog(activeDevice.ecid, selectedLogFile || undefined)}
                      className="text-xs font-mono text-[#3B82F6] hover:text-[#60A5FA] whitespace-nowrap shrink-0"
                    >
                      Download .LOG
                    </button>
                  </div>
                )}
                <pre className="p-3.5 bg-[#070A0F] border border-[#1E293B] rounded font-mono text-[11px] text-[#CBD5E1] max-h-[260px] overflow-auto whitespace-pre-wrap break-words">
                  {isLoadingLog
                    ? 'Loading ECID session log...'
                    : ecidLogContent || 'No log lines written to disk for this ECID yet.'}
                </pre>
              </div>
            )}
          </div>

          {/* Right 5 Cols: Bench Repair Notes & Quick Session Event Entry */}
          <div className="lg:col-span-5 bg-[#131922] border border-[#1E293B] rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                ECID Repair Notes
              </h2>
              <button
                type="button"
                onClick={handleSaveNotes}
                disabled={isSaving || !bridgeConnected}
                className="flex items-center gap-1.5 text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA] disabled:opacity-45"
              >
                {notesSaved ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    <span className="text-[#10B981]">Saved</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    Save Notes
                  </>
                )}
              </button>
            </div>

            <textarea
              rows={5}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder="Log USB-C current draw (5V/20V), board symptoms, liquid damage location, customer ticket #..."
              className="w-full px-3 py-2.5 text-xs text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6] resize-y"
            />

            <form onSubmit={handleAddNote} className="flex items-center gap-2 pt-2 border-t border-[#1E293B]">
              <input
                type="text"
                value={newLogNote}
                onChange={(e) => setNewLogNote(e.target.value)}
                placeholder="Append custom entry to ECID session log..."
                className="flex-1 px-3 py-2 text-xs text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
              />
              <button
                type="submit"
                disabled={!newLogNote.trim() || !bridgeConnected || isSaving}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Append
              </button>
            </form>
          </div>
        </section>
      )}
    </div>
  );
}
