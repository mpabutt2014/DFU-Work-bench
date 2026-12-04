import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  History,
  Plus,
  RefreshCw,
  Save,
  Usb,
  Zap,
} from 'lucide-react';
import { formatDateShort, formatTimestampShort } from '../data/dfuPorts';
import type { ConnectedDevice, IpswCacheEntry } from '../types';

interface DeviceTelemetryCardProps {
  devices: ConnectedDevice[];
  activeDevice: ConnectedDevice | null;
  onSelectDevice: (ecid: string) => void;
  bridgeConnected: boolean;
  selectedIpsw: IpswCacheEntry | null;
  isDfuBusy: boolean;
  isRestoreBusy: boolean;
  onEnterDfu: () => void;
  onRevive: () => void;
  onOpenEraseModal: () => void;
  onSaveDeviceDetails: (
    ecid: string,
    payload: { serialNumber?: string; repairNotes?: string }
  ) => Promise<void>;
  onAddHistoryNote: (ecid: string, summary: string) => Promise<void>;
}

export function DeviceTelemetryCard({
  devices,
  activeDevice,
  onSelectDevice,
  bridgeConnected,
  selectedIpsw,
  isDfuBusy,
  isRestoreBusy,
  onEnterDfu,
  onRevive,
  onOpenEraseModal,
  onSaveDeviceDetails,
  onAddHistoryNote,
}: DeviceTelemetryCardProps) {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [editingSerial, setEditingSerial] = useState(false);
  const [serialDraft, setSerialDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [notesSavedToast, setNotesSavedToast] = useState(false);
  const [showLogbookDrawer, setShowLogbookDrawer] = useState(true);
  const [newLogNote, setNewLogNote] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setSerialDraft(activeDevice?.serialNumber ?? '');
    setNotesDraft(activeDevice?.repairNotes ?? '');
    setEditingSerial(false);
  }, [activeDevice?.ecid, activeDevice?.serialNumber, activeDevice?.repairNotes]);

  const handleCopy = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // Clipboard API unavailable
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
      setNotesSavedToast(true);
      setTimeout(() => setNotesSavedToast(false), 1800);
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddNoteEntry = async (e: React.FormEvent) => {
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

  const modeMeta = (mode: ConnectedDevice['mode']) => {
    if (mode === 'DFU') {
      return { label: '● DFU MODE', color: 'text-[#F59E0B]' };
    }
    if (mode === 'Recovery') {
      return { label: '● RECOVERY', color: 'text-[#3B82F6]' };
    }
    return { label: '● NORMAL', color: 'text-[#10B981]' };
  };

  return (
    <section className="bg-[#131922] border border-[#1E293B] rounded-lg flex flex-col">
      {/* Header & Quick Device Switcher */}
      <div className="px-5 py-4 border-b border-[#1E293B] space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#F1F5F9] tracking-tight">
            Active USB Target
          </h2>
          {activeDevice ? (
            <span className={`text-xs font-mono font-semibold whitespace-nowrap shrink-0 ${modeMeta(activeDevice.mode).color}`}>
              {modeMeta(activeDevice.mode).label}
            </span>
          ) : (
            <span className="text-xs font-mono text-[#64748B] whitespace-nowrap shrink-0">
              ○ NO TARGET
            </span>
          )}
        </div>

        {/* Quick Device Switcher when 2+ devices detected */}
        {devices.length > 1 && (
          <div className="space-y-1.5">
            <label htmlFor="device-switcher" className="block text-xs text-[#94A3B8]">
              Switch Bench Target ({devices.length} connected)
            </label>
            <select
              id="device-switcher"
              value={activeDevice?.ecid ?? ''}
              onChange={(e) => onSelectDevice(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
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

      {/* Empty State */}
      {!activeDevice ? (
        <div className="px-5 py-10 flex flex-col items-center text-center space-y-3">
          <div className="w-10 h-10 rounded-md bg-[#0A0E14] border border-[#1E293B] flex items-center justify-center text-[#64748B]">
            <Usb className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-xs">
            <p className="text-sm font-medium text-[#E2E8F0]">
              {bridgeConnected ? 'Waiting for Apple USB Device' : 'Bridge Offline'}
            </p>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              {bridgeConnected
                ? 'Connect a MacBook, iPhone, or iPad via SuperSpeed USB-C to auto-sync ECID, Serial Number, and BootROM state.'
                : 'Start the local macOS bridge with ./setup_and_run.sh to stream live USB telemetry from connected devices.'}
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Primary Identity Block */}
          <div className="px-5 py-4 border-b border-[#1E293B] space-y-3">
            <div>
              <h3 className="text-base font-semibold text-[#F1F5F9] leading-snug">
                {activeDevice.modelName}
              </h3>
              <p className="text-xs font-mono text-[#94A3B8] mt-1">
                {activeDevice.productType}
                <span className="mx-1.5 text-[#475569]">·</span>
                Synced {formatTimestampShort(activeDevice.lastSyncedAt)}
              </p>
            </div>

            {/* Hardware Serial Number with Copy & Manual Override */}
            <div className="pt-2 border-t border-[#1E293B]/80 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#94A3B8]">Hardware Serial Number</span>
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  {activeDevice.serialSource === 'live'
                    ? 'Live USB'
                    : activeDevice.serialSource === 'cached'
                    ? 'Cached via ECID DB'
                    : activeDevice.serialSource === 'manual'
                    ? 'Manual Entry'
                    : 'Not Cached'}
                </span>
              </div>

              {editingSerial ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={serialDraft}
                    onChange={(e) => setSerialDraft(e.target.value.toUpperCase())}
                    placeholder="Enter or scan Serial (e.g. C02...)"
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#3B82F6] rounded focus:outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={handleSaveSerial}
                    disabled={isSaving}
                    className="px-2.5 py-1.5 text-xs font-medium text-white bg-[#3B82F6] hover:bg-[#2563EB] rounded whitespace-nowrap shrink-0"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSerialDraft(activeDevice.serialNumber);
                      setEditingSerial(false);
                    }}
                    className="px-2 py-1.5 text-xs text-[#94A3B8] hover:text-white whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-mono font-semibold text-[#F1F5F9] tracking-wide truncate">
                    {activeDevice.serialNumber || 'Unassigned — Click Edit to Tag'}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {activeDevice.serialNumber && (
                      <button
                        type="button"
                        onClick={() => handleCopy('serial', activeDevice.serialNumber)}
                        className="p-1.5 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B] rounded transition-colors"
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
                      className="p-1.5 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B] rounded transition-colors"
                      title="Edit or scan Serial Number override"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Structured Tabular Telemetry Specs */}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-2.5 border-t border-[#1E293B]/80 text-xs">
              <div className="col-span-2 flex items-center justify-between gap-2">
                <dt className="text-[#94A3B8]">ECID (Hex)</dt>
                <dd className="flex items-center gap-1.5 font-mono text-[#F1F5F9] tabular-nums">
                  <span>{activeDevice.ecid}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('ecid', activeDevice.ecid)}
                    className="p-1 text-[#64748B] hover:text-[#F1F5F9] transition-colors"
                    title="Copy Hex ECID"
                  >
                    {copiedField === 'ecid' ? (
                      <Check className="w-3 h-3 text-[#10B981]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                  </button>
                </dd>
              </div>
              <div className="col-span-2 flex items-center justify-between gap-2">
                <dt className="text-[#94A3B8]">ECID (Dec)</dt>
                <dd className="font-mono text-[#CBD5E1] tabular-nums truncate">
                  {activeDevice.ecidDecimal || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[#94A3B8]">Chip ID</dt>
                <dd className="font-mono text-[#F1F5F9] mt-0.5 tabular-nums">
                  {activeDevice.chipId || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[#94A3B8]">Board ID</dt>
                <dd className="font-mono text-[#F1F5F9] mt-0.5 tabular-nums">
                  {activeDevice.boardId || '—'}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[#94A3B8]">USB Port / Location</dt>
                <dd className="font-mono text-[#CBD5E1] mt-0.5 truncate">
                  {activeDevice.usbLocation || 'USB-C'}
                </dd>
              </div>
            </dl>
          </div>

          {/* One-Click Hardware Action Deck */}
          <div className="px-5 py-4 border-b border-[#1E293B] space-y-2.5">
            <div className="flex items-center justify-between text-xs text-[#94A3B8]">
              <span className="font-medium text-[#E2E8F0]">One-Click Action Deck</span>
              <span className="font-mono truncate max-w-[170px]" title={selectedIpsw?.filename || 'No IPSW selected'}>
                {selectedIpsw ? selectedIpsw.buildId : 'Select IPSW'}
              </span>
            </div>

            <button
              type="button"
              onClick={onEnterDfu}
              disabled={!bridgeConnected || isDfuBusy || isRestoreBusy}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5 shrink-0" />
              {isDfuBusy ? 'Sending USB-PD VDM...' : 'Enter DFU Mode (USB-C VDM)'}
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onRevive}
                disabled={!bridgeConnected || !selectedIpsw || isRestoreBusy}
                className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
                title={selectedIpsw ? `Revive using ${selectedIpsw.filename}` : 'Cache or select an IPSW first'}
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isRestoreBusy ? 'animate-spin' : ''}`} />
                Revive Firmware
              </button>

              <button
                type="button"
                onClick={onOpenEraseModal}
                disabled={!bridgeConnected || !selectedIpsw || isRestoreBusy}
                className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-[#FCA5A5] bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 disabled:opacity-45 rounded-md transition-colors whitespace-nowrap"
                title={selectedIpsw ? `Erase & Restore using ${selectedIpsw.filename}` : 'Cache or select an IPSW first'}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Restore &amp; Erase
              </button>
            </div>
          </div>

          {/* Repair Notes & ECID Session History Drawer */}
          <div className="px-5 py-3.5">
            <button
              type="button"
              onClick={() => setShowLogbookDrawer((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-semibold text-[#E2E8F0] hover:text-white transition-colors"
            >
              <span className="flex items-center gap-2">
                <History className="w-3.5 h-3.5 text-[#94A3B8]" />
                Repair Notes &amp; ECID History
                <span className="font-mono font-normal text-[#94A3B8]">
                  · {activeDevice.history.length} events
                </span>
              </span>
              {showLogbookDrawer ? (
                <ChevronUp className="w-4 h-4 text-[#94A3B8]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[#94A3B8]" />
              )}
            </button>

            {showLogbookDrawer && (
              <div className="mt-3 space-y-3">
                {/* Technician Repair Notes */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="repair-notes" className="text-[#94A3B8]">
                      Bench Notes (saved per ECID)
                    </label>
                    <button
                      type="button"
                      onClick={handleSaveNotes}
                      disabled={isSaving || !bridgeConnected}
                      className="flex items-center gap-1 text-xs font-medium text-[#3B82F6] hover:text-[#60A5FA] disabled:opacity-50"
                    >
                      {notesSavedToast ? (
                        <>
                          <Check className="w-3 h-3 text-[#10B981]" />
                          <span className="text-[#10B981]">Saved</span>
                        </>
                      ) : (
                        <>
                          <Save className="w-3 h-3" />
                          Save Notes
                        </>
                      )}
                    </button>
                  </div>
                  <textarea
                    id="repair-notes"
                    rows={3}
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    placeholder="Record board fault symptoms, CD3217/ACE2 current draw, liquid damage zone, or customer ticket #..."
                    className="w-full px-3 py-2 text-xs text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6] resize-y"
                  />
                </div>

                {/* Quick Log Entry */}
                <form onSubmit={handleAddNoteEntry} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newLogNote}
                    onChange={(e) => setNewLogNote(e.target.value)}
                    placeholder="Append timestamped repair event..."
                    className="flex-1 px-2.5 py-1.5 text-xs text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded focus:outline-none focus:border-[#3B82F6]"
                  />
                  <button
                    type="submit"
                    disabled={!newLogNote.trim() || !bridgeConnected || isSaving}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Log
                  </button>
                </form>

                {/* Recent History List */}
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {activeDevice.history.length === 0 ? (
                    <p className="text-xs text-[#64748B] py-2">
                      No restore, DFU, or serial sessions recorded yet for this ECID.
                    </p>
                  ) : (
                    activeDevice.history.slice(0, 8).map((entry) => (
                      <div
                        key={entry.id}
                        className="py-2 border-t border-[#1E293B]/60 first:border-t-0 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[#94A3B8]">
                          <span
                            className={
                              entry.status === 'success'
                                ? 'text-[#10B981]'
                                : entry.status === 'error'
                                ? 'text-[#EF4444]'
                                : entry.status === 'warning'
                                ? 'text-[#F59E0B]'
                                : 'text-[#3B82F6]'
                            }
                          >
                            {entry.action.toUpperCase()}
                          </span>
                          <span className="tabular-nums">{formatDateShort(entry.timestamp)}</span>
                        </div>
                        <p className="text-[#CBD5E1] mt-0.5 leading-snug">{entry.summary}</p>
                        {(entry.ipswFilename || entry.logFile) && (
                          <p className="font-mono text-[11px] text-[#64748B] truncate mt-0.5">
                            {entry.ipswFilename || entry.logFile}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
