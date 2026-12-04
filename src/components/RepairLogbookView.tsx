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
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            ECID Sessions &amp; Repair Log Archive
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Persistent ECID-to-Serial database with individual timestamped attempt logs, pass/fail verdicts, and decoded DFU faults.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-slate-800 bg-[#0D121A] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => void onChangeEcidLogMode('new_file')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 ${
                ecidLogMode === 'new_file'
                  ? 'bg-slate-800 text-slate-100 font-medium'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              New File / Attempt
            </button>
            <button
              type="button"
              onClick={() => void onChangeEcidLogMode('append')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 ${
                ecidLogMode === 'append'
                  ? 'bg-slate-800 text-slate-100 font-medium'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              Append ECID Log
            </button>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0D121A] px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-600 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Reload DB</span>
          </button>
        </div>
      </div>

      {/* Master-Detail Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Searchable ECID List */}
        <section className="lg:col-span-4 rounded-lg border border-slate-800 bg-[#0D121A] flex flex-col overflow-hidden">
          <div className="border-b border-slate-800 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ECID, Serial, Model..."
                className="w-full rounded-md border border-slate-800 bg-[#070A0F] py-1.5 pl-8 pr-7 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-blue-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-slate-800/70 max-h-[600px] overflow-auto">
            {filteredRecords.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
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
                      active ? 'bg-[#111827]' : 'hover:bg-slate-900/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {rec.modelName}
                      </span>
                      <span className="font-mono text-[11px] shrink-0">
                        <span className="text-emerald-400">{rec.passedCount}P</span>
                        <span className="text-slate-600">/</span>
                        <span className="text-red-400">{rec.failedCount}F</span>
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400 truncate">
                      {rec.ecid}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-slate-500">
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
            <div className="rounded-lg border border-slate-800 bg-[#0D121A] p-10 text-center text-xs text-slate-500">
              Select an ECID record to inspect its session history and saved .log files.
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-slate-800 bg-[#0D121A] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-100">
                      {selectedRecord.modelName}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-slate-400">
                      <span>ECID {selectedRecord.ecid}</span>
                      <span className="text-slate-700">·</span>
                      <span>S/N {selectedRecord.serialNumber || 'Uncached'}</span>
                      <span className="text-slate-700">·</span>
                      <span>CPID {selectedRecord.chipId || '—'}</span>
                      <span className="text-slate-700">·</span>
                      <span>BDID {selectedRecord.boardId || '—'}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void onCreateNewEcidLog(selectedRecord.ecid)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#111822] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 whitespace-nowrap shrink-0"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-blue-400" />
                    <span>New Log File</span>
                  </button>
                </div>

                {selectedRecord.repairNotes && (
                  <div className="rounded-md border border-slate-800 bg-[#090D14] px-3.5 py-2.5 text-xs text-slate-300">
                    <span className="font-semibold text-slate-400 uppercase text-[10px] tracking-wider block mb-1">
                      Technician Notes
                    </span>
                    {selectedRecord.repairNotes}
                  </div>
                )}

                {/* Attempt History */}
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Session &amp; Restore Attempts ({selectedRecord.history.length})
                  </div>
                  {selectedRecord.history.length === 0 ? (
                    <div className="rounded-md border border-slate-800 bg-[#090D14] p-4 text-xs text-slate-500">
                      No attempts logged for this ECID yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-800/70 rounded-md border border-slate-800 bg-[#090D14]">
                      {selectedRecord.history.map((entry) => {
                        const passed = entry.outcome === 'passed' || entry.status === 'success';
                        const failed = entry.outcome === 'failed' || entry.status === 'error';
                        const logFile = entry.attemptLogFile || entry.sessionLogFile || entry.logFile;
                        return (
                          <div key={entry.id} className="p-3.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                {passed ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                                ) : failed ? (
                                  <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                                ) : (
                                  <FileText className="h-4 w-4 text-blue-400 shrink-0" />
                                )}
                                <span
                                  className={`font-mono font-semibold uppercase ${
                                    passed ? 'text-emerald-400' : failed ? 'text-red-400' : 'text-blue-400'
                                  }`}
                                >
                                  {passed ? 'PASSED' : failed ? 'FAILED' : entry.action.toUpperCase()}
                                </span>
                                <span className="text-slate-700">·</span>
                                <span className="font-mono text-slate-200 uppercase">
                                  {entry.action} {entry.attemptNumber ? `#${entry.attemptNumber}` : ''}
                                </span>
                                <span className="text-slate-700">·</span>
                                <span className="font-mono text-slate-400">
                                  {formatDateShort(entry.timestamp)}
                                </span>
                              </div>

                              {logFile && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenLog(selectedRecord.ecid, logFile)}
                                    className="rounded border border-slate-700 bg-[#111822] px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-600 whitespace-nowrap"
                                  >
                                    Read Log
                                  </button>
                                  {!previewMode && (
                                    <a
                                      href={`${apiBaseUrl}/api/devices/${encodeURIComponent(selectedRecord.ecid)}/logs/${encodeURIComponent(logFile)}`}
                                      download={logFile}
                                      className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-700"
                                    >
                                      <Download className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="text-xs text-slate-300">{entry.summary}</div>

                            {entry.failureReason && (
                              <div className="rounded border border-red-500/25 bg-red-500/5 px-3 py-1.5 font-mono text-[11px] text-red-300">
                                {entry.failureReason}
                                {entry.diagnosis && (
                                  <span className="ml-2 text-amber-300">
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
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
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
                              ? 'border-blue-500 bg-blue-500/15 text-blue-200'
                              : 'border-slate-800 bg-[#090D14] text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          {lf.filename} ({formatBytes(lf.sizeBytes)})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Raw Log Viewer */}
              {viewingFile && (
                <div className="rounded-lg border border-slate-700 bg-[#070A0F] overflow-hidden">
                  <div className="flex items-center justify-between border-b border-slate-800 bg-[#0D121A] px-4 py-2.5">
                    <span className="font-mono text-xs text-slate-200">{viewingFile}</span>
                    <button
                      type="button"
                      onClick={() => setViewingFile(null)}
                      className="text-slate-400 hover:text-slate-200"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  <pre className="max-h-72 overflow-auto p-4 font-mono text-[11px] leading-relaxed text-slate-300">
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
