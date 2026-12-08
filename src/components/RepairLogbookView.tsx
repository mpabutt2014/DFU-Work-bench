import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FilePlus2,
  FileText,
  RefreshCw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import type { DeviceDbRecord, EcidLogMode } from '../types';
import { formatBytes, formatDateShort } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';

interface RepairLogbookViewProps {
  records: DeviceDbRecord[];
  activeEcid: string | null;
  onRefresh: () => Promise<void>;
  ecidLogMode: EcidLogMode;
  onChangeEcidLogMode: (mode: EcidLogMode) => Promise<void>;
  onCreateNewEcidLog: (ecid: string) => Promise<void>;
  apiBaseUrl: string;
  previewMode?: boolean;
}

export const RepairLogbookView: React.FC<RepairLogbookViewProps> = ({
  records,
  activeEcid,
  onRefresh,
  ecidLogMode,
  onChangeEcidLogMode,
  onCreateNewEcidLog,
  apiBaseUrl,
  previewMode = false,
}) => {
  const [search, setSearch] = useState('');
  const [selectedEcid, setSelectedEcid] = useState<string | null>(
    activeEcid ?? records[0]?.ecid ?? null
  );
  const [refreshing, setRefreshing] = useState(false);
  const [viewingFile, setViewingFile] = useState<string | null>(null);
  const [viewingContent, setViewingContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);

  useEffect(() => {
    if (!selectedEcid && records.length > 0) {
      setSelectedEcid(activeEcid ?? records[0].ecid);
    }
  }, [records, activeEcid, selectedEcid]);

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.ecid.toLowerCase().includes(q) ||
        r.serialNumber.toLowerCase().includes(q) ||
        r.modelName.toLowerCase().includes(q) ||
        r.productType.toLowerCase().includes(q)
    );
  }, [records, search]);

  const selectedRecord = useMemo(
    () =>
      filteredRecords.find((r) => r.ecid === selectedEcid) ??
      records.find((r) => r.ecid === selectedEcid) ??
      filteredRecords[0] ??
      null,
    [filteredRecords, records, selectedEcid]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenLog = async (ecid: string, filename: string) => {
    setViewingFile(filename);
    if (previewMode) {
      setViewingContent(
        `================================================================\n` +
          `AppleDFU & Serial Workbench — ECID Session Archive (Preview)\n` +
          `ECID     : ${ecid}\n` +
          `Log File : ${filename}\n` +
          `================================================================\n` +
          `[cfgutil] Target enumerated in DFU Mode (05AC:1227)\n` +
          `[device-uart] SecureROM verified APTicket and loaded iBSS/iBEC\n`
      );
      return;
    }
    setLoadingFile(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/devices/${encodeURIComponent(ecid)}/logs/${encodeURIComponent(filename)}`
      );
      setViewingContent(res.ok ? await res.text() : `HTTP ${res.status} loading ${filename}`);
    } catch {
      setViewingContent('Unable to read log file from local bridge.');
    } finally {
      setLoadingFile(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="ecid-sessions" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              ECID Sessions &amp; Repair Log Archive
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Persistent ECID-to-Serial database with individual timestamped attempt logs, pass/fail verdicts, and decoded DFU faults.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => void onChangeEcidLogMode('new_file')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 transition-colors ${
                ecidLogMode === 'new_file'
                  ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                  : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
              }`}
            >
              New File / Attempt
            </button>
            <button
              type="button"
              onClick={() => void onChangeEcidLogMode('append')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 transition-colors ${
                ecidLogMode === 'append'
                  ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                  : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
              }`}
            >
              Append ECID Log
            </button>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Reload DB</span>
          </button>
        </div>
      </div>

      {/* Master-Detail Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Searchable ECID List */}
        <section className="lg:col-span-4 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] flex flex-col overflow-hidden">
          <div className="border-b border-[var(--wb-border)] p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--wb-text-muted)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ECID, Serial, Model..."
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-[var(--wb-border)] max-h-[600px] overflow-auto">
            {filteredRecords.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--wb-text-muted)]">
                No ECID records cached yet.
              </div>
            ) : (
              filteredRecords.map((rec) => {
                const active = rec.ecid === selectedRecord?.ecid;
                return (
                  <button
                    key={rec.ecid}
                    type="button"
                    onClick={() => {
                      setSelectedEcid(rec.ecid);
                      setViewingFile(null);
                    }}
                    className={`w-full p-3.5 text-left transition-colors ${
                      active
                        ? 'bg-blue-600/8 dark:bg-blue-500/12'
                        : 'hover:bg-[var(--wb-surface-alt)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--wb-text)] truncate">
                        {rec.modelName}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums shrink-0">
                        <span className="text-emerald-700 dark:text-emerald-400">{rec.passedCount}P</span>
                        <span className="text-[var(--wb-border-strong)]">/</span>
                        <span className="text-red-700 dark:text-red-400">{rec.failedCount}F</span>
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-[var(--wb-text-secondary)] truncate">
                      {rec.ecid}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-[var(--wb-text-muted)]">
                      <span>S/N: {rec.serialNumber || 'Uncached'}</span>
                      <span>{rec.productType}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Selected ECID Detail & Attempt Log Viewer */}
        <section className="lg:col-span-8 space-y-4">
          {!selectedRecord ? (
            <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-10 text-center text-xs text-[var(--wb-text-muted)]">
              Select an ECID record to inspect its session history and saved .log files.
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--wb-border)] pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--wb-text)]">
                      {selectedRecord.modelName}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--wb-text-secondary)]">
                      <span>ECID {selectedRecord.ecid}</span>
                      <span className="text-[var(--wb-border-strong)]">·</span>
                      <span>S/N {selectedRecord.serialNumber || 'Uncached'}</span>
                      <span className="text-[var(--wb-border-strong)]">·</span>
                      <span>CPID {selectedRecord.chipId || '—'}</span>
                      <span className="text-[var(--wb-border-strong)]">·</span>
                      <span>BDID {selectedRecord.boardId || '—'}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void onCreateNewEcidLog(selectedRecord.ecid)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0 transition-colors"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>New Log File</span>
                  </button>
                </div>

                {selectedRecord.repairNotes && (
                  <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3.5 py-2.5 text-xs text-[var(--wb-text-secondary)]">
                    <span className="font-semibold text-[var(--wb-text-muted)] uppercase text-[10px] tracking-wider block mb-1">
                      Technician Notes
                    </span>
                    {selectedRecord.repairNotes}
                  </div>
                )}

                {/* Attempt History */}
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                    Session &amp; Restore Attempts ({selectedRecord.history.length})
                  </div>
                  {selectedRecord.history.length === 0 ? (
                    <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 text-xs text-[var(--wb-text-muted)]">
                      No attempts logged for this ECID yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
                      {selectedRecord.history.map((entry) => {
                        const passed = entry.outcome === 'passed' || entry.status === 'success';
                        const failed = entry.outcome === 'failed' || entry.status === 'error';
                        const logFile = entry.attemptLogFile || entry.sessionLogFile || entry.logFile;
                        return (
                          <div key={entry.id} className="p-3.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                {passed ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                ) : failed ? (
                                  <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                                ) : (
                                  <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                                )}
                                <span
                                  className={`font-mono font-semibold uppercase ${
                                    passed
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : failed
                                        ? 'text-red-700 dark:text-red-400'
                                        : 'text-blue-700 dark:text-blue-400'
                                  }`}
                                >
                                  {passed ? 'PASSED' : failed ? 'FAILED' : entry.action.toUpperCase()}
                                </span>
                                <span className="text-[var(--wb-border-strong)]">·</span>
                                <span className="font-mono text-[var(--wb-text)] uppercase">
                                  {entry.action} {entry.attemptNumber ? `#${entry.attemptNumber}` : ''}
                                </span>
                                <span className="text-[var(--wb-border-strong)]">·</span>
                                <span className="font-mono text-[var(--wb-text-muted)] tabular-nums">
                                  {formatDateShort(entry.timestamp)}
                                </span>
                              </div>

                              {logFile && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenLog(selectedRecord.ecid, logFile)}
                                    className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap"
                                  >
                                    Read Log
                                  </button>
                                  {!previewMode && (
                                    <a
                                      href={`${apiBaseUrl}/api/devices/${encodeURIComponent(selectedRecord.ecid)}/logs/${encodeURIComponent(logFile)}`}
                                      download={logFile}
                                      className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)]"
                                    >
                                      <Download className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="text-xs text-[var(--wb-text-secondary)]">{entry.summary}</div>

                            {entry.failureReason && (
                              <div className="rounded border border-red-600/30 bg-red-500/10 px-3 py-1.5 font-mono text-[11px] text-red-900 dark:text-red-300">
                                {entry.failureReason}
                                {entry.diagnosis && (
                                  <span className="ml-2 text-amber-800 dark:text-amber-300">
                                    [{entry.diagnosis.code}] {entry.diagnosis.title}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Saved Log Files */}
                {selectedRecord.sessionLogFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                      Disk Log Files ({selectedRecord.sessionLogFiles.length})
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {selectedRecord.sessionLogFiles.map((lf) => (
                        <button
                          key={lf.filename}
                          type="button"
                          onClick={() => void handleOpenLog(selectedRecord.ecid, lf.filename)}
                          className={`rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition-colors ${
                            viewingFile === lf.filename
                              ? 'border-blue-600 bg-blue-600/10 text-blue-800 dark:border-blue-500 dark:bg-blue-500/15 dark:text-blue-200 font-medium'
                              : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                          }`}
                        >
                          {lf.filename} ({formatBytes(lf.sizeBytes)})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Raw Log Viewer (intentionally dark terminal well) */}
              {viewingFile && (
                <div className="rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden animate-modal-enter">
                  <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 py-2.5">
                    <span className="font-mono text-xs text-slate-100">{viewingFile}</span>
                    <button
                      type="button"
                      onClick={() => setViewingFile(null)}
                      className="text-slate-400 hover:text-slate-200"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <pre className="max-h-72 overflow-auto p-4 font-mono text-[11px] leading-relaxed text-slate-200">
                    {loadingFile ? 'Loading log file...' : viewingContent}
                  </pre>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
};
