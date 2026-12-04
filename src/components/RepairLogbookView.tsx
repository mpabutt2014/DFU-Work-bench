import { useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Database,
  Download,
  Eye,
  FilePlus2,
  FileText,
  Save,
  Search,
} from 'lucide-react';
import { formatDateShort } from '../data/dfuPorts';
import type { DeviceDbRecord, RepairHistoryEntry, SavedSerialLogFile } from '../types';

interface RepairLogbookViewProps {
  records: DeviceDbRecord[];
  savedLogs: SavedSerialLogFile[];
  bridgeConnected: boolean;
  onUpdateRecord: (
    ecid: string,
    payload: { serialNumber?: string; repairNotes?: string }
  ) => Promise<void>;
  onCreateNewSessionFile: (ecid: string) => Promise<void>;
  onDownloadEcidLog: (ecid: string, filename?: string) => void;
  onReadEcidLog: (ecid: string, filename?: string) => Promise<string>;
  onDownloadSerialLog: (filename: string) => void;
}

type DetailTab = 'session-history' | 'overview';
type VerdictFilter = 'all' | 'passed' | 'failed';

function resolveVerdict(entry: RepairHistoryEntry): 'passed' | 'failed' | 'info' {
  if (entry.outcome === 'passed' || entry.status === 'success') return 'passed';
  if (entry.outcome === 'failed' || entry.status === 'error') return 'failed';
  return 'info';
}

export function RepairLogbookView({
  records,
  savedLogs,
  bridgeConnected,
  onUpdateRecord,
  onCreateNewSessionFile,
  onDownloadEcidLog,
  onReadEcidLog,
  onDownloadSerialLog,
}: RepairLogbookViewProps) {
  const [query, setQuery] = useState('');
  const [selectedEcid, setSelectedEcid] = useState<string | null>(records[0]?.ecid ?? null);
  const [detailTab, setDetailTab] = useState<DetailTab>('session-history');
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all');
  const [notesDraft, setNotesDraft] = useState<string>('');
  const [serialDraft, setSerialDraft] = useState<string>('');
  const [savedNotice, setSavedNotice] = useState(false);

  const [expandedAttemptId, setExpandedAttemptId] = useState<string | null>(null);
  const [attemptLogText, setAttemptLogText] = useState<string>('');
  const [loadingAttemptLog, setLoadingAttemptLog] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.ecid.toLowerCase().includes(q) ||
        r.serialNumber.toLowerCase().includes(q) ||
        r.modelName.toLowerCase().includes(q) ||
        r.productType.toLowerCase().includes(q) ||
        r.repairNotes.toLowerCase().includes(q)
    );
  }, [records, query]);

  const activeRecord = useMemo(() => {
    return filtered.find((r) => r.ecid === selectedEcid) ?? filtered[0] ?? null;
  }, [filtered, selectedEcid]);

  const filteredAttempts = useMemo(() => {
    if (!activeRecord) return [];
    if (verdictFilter === 'all') return activeRecord.history;
    return activeRecord.history.filter((entry) => resolveVerdict(entry) === verdictFilter);
  }, [activeRecord, verdictFilter]);

  const handleSelect = (rec: DeviceDbRecord) => {
    setSelectedEcid(rec.ecid);
    setNotesDraft(rec.repairNotes);
    setSerialDraft(rec.serialNumber);
    setSavedNotice(false);
    setExpandedAttemptId(null);
    setAttemptLogText('');
  };

  const currentNotes =
    activeRecord && selectedEcid === activeRecord.ecid ? notesDraft : activeRecord?.repairNotes ?? '';
  const currentSerial =
    activeRecord && selectedEcid === activeRecord.ecid
      ? serialDraft
      : activeRecord?.serialNumber ?? '';

  const handleSave = async () => {
    if (!activeRecord) return;
    await onUpdateRecord(activeRecord.ecid, {
      serialNumber: currentSerial.trim(),
      repairNotes: currentNotes,
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleToggleAttemptLog = async (ecid: string, entry: RepairHistoryEntry) => {
    if (expandedAttemptId === entry.id) {
      setExpandedAttemptId(null);
      setAttemptLogText('');
      return;
    }
    const filename = entry.attemptLogFile || entry.sessionLogFile || entry.logFile || undefined;
    setExpandedAttemptId(entry.id);
    setLoadingAttemptLog(true);
    setAttemptLogText('');
    try {
      const text = await onReadEcidLog(ecid, filename);
      setAttemptLogText(text || 'No log lines recorded in this attempt file.');
    } catch (err) {
      setAttemptLogText(
        err instanceof Error ? err.message : 'Unable to read attempt log from local bridge.'
      );
    } finally {
      setLoadingAttemptLog(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
          ECID Sessions &amp; Repair Logbook
        </h1>
        <p className="text-xs text-[#94A3B8] mt-1">
          Every restore, revive, or DFU attempt generates a unique per-ECID `.log` file in{' '}
          <span className="font-mono text-[#CBD5E1]">./device_db/sessions/</span> with automatic
          device-console pass/fail verdict tracking.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: ECID Session Directory */}
        <section className="lg:col-span-5 bg-[#131922] border border-[#1E293B] rounded-lg flex flex-col">
          <div className="px-5 py-4 border-b border-[#1E293B] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F1F5F9] flex items-center gap-2">
                <Database className="w-4 h-4 text-[#3B82F6]" />
                Recorded ECID Sessions
              </h2>
              <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
                {records.length} devices
              </span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Serial, ECID, model, or repair notes..."
                className="w-full pl-8 pr-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
              />
            </div>
          </div>

          <div className="divide-y divide-[#1E293B]/80 max-h-[620px] overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-[#94A3B8]">
                {records.length === 0
                  ? 'No ECID sessions recorded yet. Connect an Apple device to initialize its session automatically.'
                  : 'No ECID records match your search query.'}
              </div>
            ) : (
              filtered.map((rec) => {
                const selected = activeRecord?.ecid === rec.ecid;
                const statusColor =
                  rec.lastSessionStatus === 'passed'
                    ? 'text-[#10B981]'
                    : rec.lastSessionStatus === 'failed'
                    ? 'text-[#EF4444]'
                    : 'text-[#94A3B8]';
                const statusSymbol =
                  rec.lastSessionStatus === 'passed'
                    ? '● PASSED'
                    : rec.lastSessionStatus === 'failed'
                    ? '✖ FAILED'
                    : rec.lastSessionStatus.toUpperCase();
                return (
                  <button
                    key={rec.ecid}
                    type="button"
                    onClick={() => handleSelect(rec)}
                    className={`w-full text-left px-5 py-3.5 transition-colors ${
                      selected ? 'bg-[#3B82F6]/10' : 'hover:bg-[#0F141C]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#F1F5F9] truncate">
                        {rec.modelName}
                      </span>
                      <span className={`text-[11px] font-mono font-semibold shrink-0 ${statusColor}`}>
                        {statusSymbol}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-[#CBD5E1] mt-1">
                      {rec.serialNumber || 'No Serial Tagged'}
                      <span className="mx-1.5 text-[#475569]">·</span>
                      <span className="text-[#94A3B8]">{rec.ecid}</span>
                    </p>
                    <p className="text-[11px] font-mono text-[#64748B] mt-1 tabular-nums">
                      {rec.sessionCount} tries ({rec.passedCount} pass / {rec.failedCount} fail) ·{' '}
                      {formatDateShort(rec.lastSeen)}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Selected ECID Detail View with 'Session History' & 'Overview & Notes' Tabs */}
        <div className="lg:col-span-7 space-y-5">
          <section className="bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
            {!activeRecord ? (
              <div className="px-6 py-12 text-center text-xs text-[#94A3B8]">
                Select an ECID record to inspect its Session History, attempt log files, and repair
                notes.
              </div>
            ) : (
              <div>
                {/* ECID Detail Header */}
                <div className="px-6 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-[#F1F5F9]">
                      {activeRecord.modelName}
                    </h3>
                    <p className="text-xs font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                      {activeRecord.productType} · {activeRecord.ecid} ·{' '}
                      <span className="text-[#10B981]">{activeRecord.passedCount} Passed</span> /{' '}
                      <span className="text-[#EF4444]">{activeRecord.failedCount} Failed</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onCreateNewSessionFile(activeRecord.ecid)}
                      disabled={!bridgeConnected}
                      className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md whitespace-nowrap shrink-0"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      New Log File
                    </button>
                    {detailTab === 'overview' && (
                      <button
                        type="button"
                        onClick={handleSave}
                        disabled={!bridgeConnected}
                        className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-45 rounded-md whitespace-nowrap shrink-0"
                      >
                        {savedNotice ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Saved
                          </>
                        ) : (
                          <>
                            <Save className="w-3.5 h-3.5" />
                            Save Changes
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* ECID Detail View Tabs: Session History | Overview & Notes */}
                <div className="px-6 border-b border-[#1E293B] bg-[#0F141C] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1" role="tablist" aria-label="ECID detail tabs">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={detailTab === 'session-history'}
                      onClick={() => setDetailTab('session-history')}
                      className={`px-3.5 py-3 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                        detailTab === 'session-history'
                          ? 'border-[#3B82F6] text-[#F1F5F9]'
                          : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      Session History ({activeRecord.history.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={detailTab === 'overview'}
                      onClick={() => setDetailTab('overview')}
                      className={`px-3.5 py-3 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                        detailTab === 'overview'
                          ? 'border-[#3B82F6] text-[#F1F5F9]'
                          : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Overview &amp; Notes
                    </button>
                  </div>

                  {detailTab === 'session-history' && (
                    <div className="flex items-center gap-1 py-1.5 font-mono text-[11px]">
                      {(['all', 'passed', 'failed'] as VerdictFilter[]).map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => setVerdictFilter(f)}
                          className={`px-2 py-1 rounded transition-colors ${
                            verdictFilter === f
                              ? 'bg-[#1E293B] text-[#F1F5F9]'
                              : 'text-[#64748B] hover:text-[#CBD5E1]'
                          }`}
                        >
                          {f === 'all'
                            ? 'All'
                            : f === 'passed'
                            ? `Passed (${activeRecord.passedCount})`
                            : `Failed (${activeRecord.failedCount})`}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* TAB 1: SESSION HISTORY */}
                {detailTab === 'session-history' && (
                  <div className="divide-y divide-[#1E293B]/70 max-h-[520px] overflow-y-auto">
                    {filteredAttempts.length === 0 ? (
                      <div className="px-6 py-10 text-center text-xs text-[#64748B]">
                        {activeRecord.history.length === 0
                          ? 'No restore, revive, or DFU attempts logged for this ECID yet. Each attempt automatically creates a unique timestamped .log file.'
                          : `No ${verdictFilter} attempts recorded for this ECID.`}
                      </div>
                    ) : (
                      filteredAttempts.map((item) => {
                        const verdict = resolveVerdict(item);
                        const logFilename =
                          item.attemptLogFile || item.sessionLogFile || item.logFile || null;
                        const isExpanded = expandedAttemptId === item.id;
                        return (
                          <div key={item.id} className="px-6 py-4 space-y-2.5 text-xs">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                                  <span className="text-[#94A3B8] tabular-nums">
                                    Attempt #{item.attemptNumber ?? '—'}
                                  </span>
                                  <span className="text-[#475569]">·</span>
                                  <span className="text-[#E2E8F0] font-semibold">
                                    {item.action.toUpperCase()}
                                  </span>
                                  <span className="text-[#475569]">·</span>
                                  <span
                                    className={
                                      verdict === 'passed'
                                        ? 'text-[#10B981] font-semibold'
                                        : verdict === 'failed'
                                        ? 'text-[#EF4444] font-semibold'
                                        : 'text-[#3B82F6] font-semibold'
                                    }
                                  >
                                    {verdict === 'passed'
                                      ? '● PASSED'
                                      : verdict === 'failed'
                                      ? '✖ FAILED'
                                      : '● LOGGED'}
                                  </span>
                                  <span className="text-[#475569]">·</span>
                                  <span className="text-[#94A3B8] tabular-nums">
                                    {formatDateShort(item.timestamp)}
                                  </span>
                                  {item.toolUsed && (
                                    <>
                                      <span className="text-[#475569]">·</span>
                                      <span className="text-[#64748B]">{item.toolUsed}</span>
                                    </>
                                  )}
                                </div>

                                <p className="text-[#E2E8F0]">{item.summary}</p>

                                {item.failureReason && (
                                  <p className="font-mono text-[11px] text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded px-2.5 py-1.5 break-words">
                                    Console Error: {item.failureReason}
                                  </p>
                                )}

                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#64748B]">
                                  {item.ipswFilename && (
                                    <span className="truncate">IPSW: {item.ipswFilename}</span>
                                  )}
                                  {item.ipswFilename && logFilename && (
                                    <span className="text-[#475569]">·</span>
                                  )}
                                  {logFilename && (
                                    <span className="truncate text-[#94A3B8]">{logFilename}</span>
                                  )}
                                </div>
                              </div>

                              {/* Per-Attempt View & Download Actions */}
                              {logFilename && (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleAttemptLog(activeRecord.ecid, item)}
                                    disabled={!bridgeConnected}
                                    className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono text-[#CBD5E1] bg-[#0A0E14] hover:bg-[#1E293B] border border-[#1E293B] disabled:opacity-45 rounded whitespace-nowrap"
                                  >
                                    <Eye className="w-3 h-3 text-[#3B82F6]" />
                                    {isExpanded ? 'Hide Log' : 'View Log'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onDownloadEcidLog(activeRecord.ecid, logFilename)
                                    }
                                    disabled={!bridgeConnected}
                                    className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded whitespace-nowrap"
                                  >
                                    <Download className="w-3 h-3" />
                                    Download .LOG
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* Inline Expanded Attempt Log Content */}
                            {isExpanded && (
                              <pre className="p-3 bg-[#070A0F] border border-[#1E293B] rounded font-mono text-[11px] text-[#CBD5E1] max-h-56 overflow-auto whitespace-pre-wrap break-words">
                                {loadingAttemptLog ? 'Loading attempt log file...' : attemptLogText}
                              </pre>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* TAB 2: OVERVIEW, NOTES & LOG ARCHIVE */}
                {detailTab === 'overview' && (
                  <div className="divide-y divide-[#1E293B]">
                    <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs text-[#94A3B8]" htmlFor="logbook-serial">
                          Cached Hardware Serial Number
                        </label>
                        <input
                          id="logbook-serial"
                          type="text"
                          value={currentSerial}
                          onChange={(e) => {
                            setSelectedEcid(activeRecord.ecid);
                            setSerialDraft(e.target.value.toUpperCase());
                            if (selectedEcid !== activeRecord.ecid) {
                              setNotesDraft(activeRecord.repairNotes);
                            }
                          }}
                          className="w-full px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <span className="text-xs text-[#94A3B8] block">First Seen → Last Seen</span>
                        <p className="px-3 py-2 text-xs font-mono text-[#CBD5E1] bg-[#0A0E14] border border-[#1E293B] rounded-md tabular-nums">
                          {formatDateShort(activeRecord.firstSeen)} →{' '}
                          {formatDateShort(activeRecord.lastSeen)}
                        </p>
                      </div>
                      <div className="sm:col-span-2 space-y-1.5">
                        <label className="text-xs text-[#94A3B8]" htmlFor="logbook-notes">
                          Technician Repair Notes
                        </label>
                        <textarea
                          id="logbook-notes"
                          rows={3}
                          value={currentNotes}
                          onChange={(e) => {
                            setSelectedEcid(activeRecord.ecid);
                            setNotesDraft(e.target.value);
                            if (selectedEcid !== activeRecord.ecid) {
                              setSerialDraft(activeRecord.serialNumber);
                            }
                          }}
                          placeholder="Document power rail measurements, NAND/SEP diagnostics, or ticket notes..."
                          className="w-full px-3 py-2 text-xs text-[#E2E8F0] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
                        />
                      </div>
                    </div>

                    {/* All Per-ECID Log Files on Disk */}
                    <div className="px-6 py-4 space-y-2.5">
                      <h4 className="text-xs font-semibold text-[#E2E8F0]">
                        Unique Per-ECID Log Files on Disk ({activeRecord.sessionLogFiles.length})
                      </h4>
                      {activeRecord.sessionLogFiles.length === 0 ? (
                        <p className="text-xs text-[#64748B]">
                          A unique log file will be created automatically on the first DFU, Revive,
                          or Restore attempt.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#1E293B]/60 max-h-60 overflow-y-auto">
                          {activeRecord.sessionLogFiles.map((lf) => (
                            <div
                              key={lf.filename}
                              className="py-2 flex items-center justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-mono text-[#E2E8F0] truncate">{lf.filename}</p>
                                <p className="font-mono text-[11px] text-[#64748B] tabular-nums">
                                  {(lf.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                                  {formatDateShort(lf.modifiedAt)}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => onDownloadEcidLog(activeRecord.ecid, lf.filename)}
                                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] rounded whitespace-nowrap shrink-0"
                              >
                                <Download className="w-3 h-3" />
                                Download .LOG
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Auto-Saved Serial Transcripts */}
          <section className="bg-[#131922] border border-[#1E293B] rounded-lg">
            <div className="px-6 py-3.5 border-b border-[#1E293B] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                Saved UART Serial Transcripts (<span className="font-mono">./serial_logs/</span>)
              </h3>
              <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
                {savedLogs.length} files
              </span>
            </div>
            {savedLogs.length === 0 ? (
              <p className="px-6 py-6 text-xs text-[#64748B]">
                UART and idevicesyslog transcripts are automatically saved here during serial
                sessions.
              </p>
            ) : (
              <div className="divide-y divide-[#1E293B]/70 max-h-48 overflow-y-auto">
                {savedLogs.map((lf) => (
                  <div
                    key={lf.filename}
                    className="px-6 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-[#E2E8F0] truncate">{lf.filename}</p>
                      <p className="font-mono text-[11px] text-[#64748B] tabular-nums">
                        {(lf.sizeBytes / 1024).toFixed(1)} KB · {formatDateShort(lf.modifiedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDownloadSerialLog(lf.filename)}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] rounded whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

