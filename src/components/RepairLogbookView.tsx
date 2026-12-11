import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FilePlus2,
  FileText,
  Loader2,
  RefreshCw,
  Save,
  Search,
  WrapText,
  X,
  XCircle,
} from './Icons';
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
  onSaveNotes?: (ecid: string, notes: string) => Promise<void>;
  authToken?: string | null;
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
  onSaveNotes,
  authToken = null,
}) => {
  const [search, setSearch] = useState('');
  const [selectedEcid, setSelectedEcid] = useState<string | null>(
    activeEcid ?? records[0]?.ecid ?? null
  );
  const [refreshing, setRefreshing] = useState(false);
  const [changingMode, setChangingMode] = useState(false);
  const [creatingLog, setCreatingLog] = useState(false);
  const [viewingFile, setViewingFile] = useState<string | null>(null);
  const [viewingContent, setViewingContent] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [wrapLogLines, setWrapLogLines] = useState(true);
  const [copiedLog, setCopiedLog] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [openingReport, setOpeningReport] = useState(false);

  // Inline editable repair notes state
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesFeedback, setNotesFeedback] = useState<string | null>(null);

  const logAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      logAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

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
        (r.ecid ?? '').toLowerCase().includes(q) ||
        (r.serialNumber ?? '').toLowerCase().includes(q) ||
        (r.modelName ?? '').toLowerCase().includes(q) ||
        (r.productType ?? '').toLowerCase().includes(q) ||
        (r.repairNotes ?? '').toLowerCase().includes(q)
    );
  }, [records, search]);

  // Keep right detail pane strictly synced with filtered search results
  const selectedRecord = useMemo(
    () =>
      filteredRecords.find((r) => r.ecid === selectedEcid) ??
      filteredRecords[0] ??
      null,
    [filteredRecords, selectedEcid]
  );

  // Sync notesDraft whenever the selected ECID or its stored notes change
  useEffect(() => {
    setNotesDraft(selectedRecord?.repairNotes ?? '');
    setNotesFeedback(null);
  }, [selectedRecord?.ecid, selectedRecord?.repairNotes]);

  const notesDirty =
    selectedRecord !== null && notesDraft !== (selectedRecord.repairNotes ?? '');

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleChangeLogMode = async (mode: EcidLogMode) => {
    if (changingMode || mode === ecidLogMode) return;
    setChangingMode(true);
    try {
      await onChangeEcidLogMode(mode);
    } finally {
      setChangingMode(false);
    }
  };

  const handleCreateNewLog = async (ecid: string) => {
    if (creatingLog) return;
    setCreatingLog(true);
    try {
      await onCreateNewEcidLog(ecid);
    } finally {
      setCreatingLog(false);
    }
  };

  const handleOpenLog = async (ecid: string, filename: string) => {
    logAbortRef.current?.abort();
    const controller = new AbortController();
    logAbortRef.current = controller;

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
      const headers: Record<string, string> = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(
        `${apiBaseUrl}/api/devices/${encodeURIComponent(ecid)}/logs/${encodeURIComponent(filename)}`,
        { headers, signal: controller.signal }
      );
      setViewingContent(res.ok ? await res.text() : `HTTP ${res.status} loading ${filename}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setViewingContent('Unable to read log file from local bridge.');
    } finally {
      if (logAbortRef.current === controller) {
        setLoadingFile(false);
      }
    }
  };

  const handleCopyLog = async () => {
    if (!viewingContent) return;
    try {
      await navigator.clipboard.writeText(viewingContent);
      setCopiedLog(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedLog(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard blocked
    }
  };

  const handleDownloadViewingLog = () => {
    if (!viewingFile) return;
    const blob = new Blob([viewingContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = viewingFile;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleSaveNotes = async () => {
    if (!selectedRecord || savingNotes || !notesDirty) return;
    setSavingNotes(true);
    setNotesFeedback(null);
    try {
      if (onSaveNotes) {
        await onSaveNotes(selectedRecord.ecid, notesDraft);
      } else if (!previewMode) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (authToken) headers.Authorization = `Bearer ${authToken}`;
        const res = await fetch(
          `${apiBaseUrl}/api/devices/${encodeURIComponent(selectedRecord.ecid)}/notes`,
          {
            method: 'PUT',
            headers,
            body: JSON.stringify({ repairNotes: notesDraft }),
          }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await onRefresh();
      }
      setNotesFeedback('Saved');
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = window.setTimeout(() => {
        setNotesFeedback(null);
        feedbackTimerRef.current = null;
      }, 1800);
    } catch {
      setNotesFeedback('Failed to save');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleExportBundle = async (ecid: string) => {
    if (previewMode || exportingBundle) return;
    setExportingBundle(true);
    try {
      const url = `${apiBaseUrl}/api/devices/${encodeURIComponent(ecid)}/bundle`;
      const headers: Record<string, string> = {};
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = `AppleDFU_Diagnostics_${ecid.replace(/^0x/i, '')}.zip`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
    } catch {
      // Fallback: open direct link if fetch failed
    } finally {
      setExportingBundle(false);
    }
  };

  const handlePrintServiceReport = async (rec: DeviceDbRecord) => {
    if (openingReport) return;
    setOpeningReport(true);
    try {
      let htmlContent = '';
      if (!previewMode) {
        const url = `${apiBaseUrl}/api/devices/${encodeURIComponent(rec.ecid)}/service-report`;
        const headers: Record<string, string> = {};
        if (authToken) {
          headers.Authorization = `Bearer ${authToken}`;
          headers['X-Workbench-Token'] = authToken;
        }
        const res = await fetch(url, { headers });
        if (res.ok) {
          htmlContent = await res.text();
        }
      }
      if (!htmlContent) {
        const esc = (s: string) =>
          String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        const rows = rec.history
          .slice(0, 12)
          .map(
            (h) =>
              `<tr><td>${esc(h.timestamp)}</td><td>${esc(h.action.toUpperCase())}</td><td>${esc(h.outcome ?? h.status)}</td><td>${esc(h.summary)}</td></tr>`
          )
          .join('');
        htmlContent = `<!doctype html><html><head><meta charset="utf-8"/><title>AppleDFU Service Bench Report - ${esc(rec.ecid)}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:32px;color:#0f172a;max-width:860px;margin:0 auto;}h1{font-size:20px;margin:0 0 6px;}table{width:100%;border-collapse:collapse;margin-top:16px;font-size:12px;}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;}th{background:#f1f5f9;}.meta{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:16px;font-family:ui-monospace,monospace;font-size:12px;background:#f8fafc;padding:12px;border:1px solid #e2e8f0;border-radius:8px;}</style></head><body><h1>AppleDFU Workbench — Apple Service Bench Certificate</h1><div>Generated: ${esc(new Date().toISOString())}</div><div class="meta"><div><strong>Model:</strong> ${esc(rec.modelName)} (${esc(rec.productType)})</div><div><strong>ECID:</strong> ${esc(rec.ecid)}</div><div><strong>Serial:</strong> ${esc(rec.serialNumber || 'Uncached')}</div><div><strong>Chip / Board:</strong> ${esc(rec.chipId)} / ${esc(rec.boardId)}</div><div><strong>Sessions:</strong> ${rec.sessionCount} Total (${rec.passedCount} Passed / ${rec.failedCount} Failed)</div><div><strong>Notes:</strong> ${esc(rec.repairNotes || '—')}</div></div><table><thead><tr><th>Timestamp</th><th>Action</th><th>Outcome</th><th>Summary</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No session history recorded yet.</td></tr>'}</tbody></table></body></html>`;
      }
      const win = window.open('', '_blank', 'width=940,height=760');
      if (win) {
        win.document.open();
        win.document.write(htmlContent);
        win.document.close();
        win.focus();
        window.setTimeout(() => {
          try {
            win.print();
          } catch {
            // Print dialog dismissed or blocked
          }
        }, 250);
      }
    } finally {
      setOpeningReport(false);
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
              Persistent ECID-to-Serial database with individual timestamped attempt logs, editable technician notes, and ZIP diagnostic bundles.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-0.5 text-xs">
            <button
              type="button"
              disabled={changingMode}
              onClick={() => void handleChangeLogMode('new_file')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                ecidLogMode === 'new_file'
                  ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                  : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
              }`}
            >
              New File / Attempt
            </button>
            <button
              type="button"
              disabled={changingMode}
              onClick={() => void handleChangeLogMode('append')}
              className={`rounded px-2.5 py-1 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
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
                placeholder="Search ECID, Serial, Model, Notes..."
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-[var(--wb-border)] max-h-[600px] overflow-auto">
            {filteredRecords.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--wb-text-muted)] space-y-2">
                {search.trim() ? (
                  <>
                    <div>No ECID records match &quot;{search.trim()}&quot;.</div>
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="text-blue-400 underline underline-offset-2"
                    >
                      Clear search
                    </button>
                  </>
                ) : (
                  <div>No ECID records cached yet.</div>
                )}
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
                        ? 'bg-blue-500/12'
                        : 'hover:bg-[var(--wb-surface-alt)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--wb-text)] truncate">
                        {rec.modelName || 'Unknown Apple Hardware'}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums shrink-0">
                        <span className="text-emerald-400">{rec.passedCount}P</span>
                        <span className="text-[var(--wb-border-strong)]">/</span>
                        <span className="text-red-400">{rec.failedCount}F</span>
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-[var(--wb-text-secondary)] truncate">
                      {rec.ecid}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-[var(--wb-text-muted)]">
                      <span>S/N: {rec.serialNumber || 'Uncached'}</span>
                      <span>{rec.productType || '—'}</span>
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
              {search.trim()
                ? `No matching ECID records for "${search.trim()}". Clear the search filter to inspect saved targets.`
                : 'Select an ECID record to inspect its session history and saved .log files.'}
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--wb-border)] pb-4">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--wb-text)]">
                      {selectedRecord.modelName || 'Unknown Apple Hardware'}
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

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={openingReport}
                      onClick={() => void handlePrintServiceReport(selectedRecord)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                      title="Open printable Apple Service Bench Certificate (Save as PDF)"
                    >
                      {openingReport ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      <span>{openingReport ? 'Opening...' : 'Print / PDF Bench Report'}</span>
                    </button>

                    {!previewMode && (
                      <button
                        type="button"
                        disabled={exportingBundle}
                        onClick={() => void handleExportBundle(selectedRecord.ecid)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                      >
                        {exportingBundle ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                        <span>{exportingBundle ? 'Bundling...' : 'Export Diagnostics ZIP'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={creatingLog}
                      onClick={() => void handleCreateNewLog(selectedRecord.ecid)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <FilePlus2 className="h-3.5 w-3.5 text-blue-400" />
                      <span>{creatingLog ? 'Creating...' : 'New Log File'}</span>
                    </button>
                  </div>
                </div>

                {/* Inline Editable Repair Notes */}
                <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[var(--wb-text-muted)] uppercase text-[10px] tracking-wider">
                        Technician Repair Notes
                      </span>
                      {notesDirty && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          Unsaved
                        </span>
                      )}
                      {notesFeedback && (
                        <span
                          className={`font-mono text-[10px] ${
                            notesFeedback === 'Saved'
                              ? 'text-emerald-400'
                              : 'text-red-400'
                          }`}
                        >
                          {notesFeedback}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={!notesDirty || savingNotes}
                      onClick={() => void handleSaveNotes()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-40 whitespace-nowrap"
                    >
                      <Save className="h-3 w-3" />
                      <span>{savingNotes ? 'Saving...' : 'Save Notes'}</span>
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && notesDirty) {
                        e.preventDefault();
                        void handleSaveNotes();
                      }
                    }}
                    placeholder="Record board measurements, liquid damage notes, replaced ICs, or ticket ID... (Cmd/Ctrl+Enter to save)"
                    className="w-full rounded border border-[var(--wb-border)] bg-[var(--wb-canvas)] px-2.5 py-1.5 text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
                  />
                </div>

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
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                                ) : failed ? (
                                  <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                                ) : (
                                  <FileText className="h-4 w-4 text-blue-400 shrink-0" />
                                )}
                                <span
                                  className={`font-mono font-semibold uppercase ${
                                    passed
                                      ? 'text-emerald-400'
                                      : failed
                                        ? 'text-red-400'
                                        : 'text-blue-400'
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
                                    disabled={loadingFile && viewingFile === logFile}
                                    onClick={() => void handleOpenLog(selectedRecord.ecid, logFile)}
                                    className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap"
                                  >
                                    {loadingFile && viewingFile === logFile ? 'Loading...' : 'Read Log'}
                                  </button>
                                  {!previewMode && (
                                    <a
                                      href={`${apiBaseUrl}/api/devices/${encodeURIComponent(selectedRecord.ecid)}/logs/${encodeURIComponent(logFile)}`}
                                      download={logFile}
                                      aria-label={`Download ${logFile}`}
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
                              <div className="rounded border border-red-500/35 bg-red-500/12 px-3 py-1.5 font-mono text-[11px] text-red-300">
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
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--wb-text-muted)]">
                      Disk Log Files ({selectedRecord.sessionLogFiles.length})
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {selectedRecord.sessionLogFiles.map((lf) => (
                        <button
                          key={lf.filename}
                          type="button"
                          disabled={loadingFile && viewingFile === lf.filename}
                          onClick={() => void handleOpenLog(selectedRecord.ecid, lf.filename)}
                          className={`rounded-md border px-2.5 py-1.5 font-mono text-[11px] transition-colors disabled:opacity-50 ${
                            viewingFile === lf.filename
                              ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200 font-medium'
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

              {/* Raw Log Viewer */}
              {viewingFile && (
                <div className="rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden animate-modal-enter">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2.5">
                    <span className="font-mono text-xs text-slate-100 truncate">{viewingFile}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setWrapLogLines((w) => !w)}
                        className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                          wrapLogLines
                            ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
                            : 'border-slate-700 bg-slate-800 text-slate-300 hover:text-white'
                        }`}
                        title="Toggle line wrapping"
                      >
                        <WrapText className="h-3 w-3" />
                        <span>Wrap</span>
                      </button>
                      <button
                        type="button"
                        disabled={loadingFile || !viewingContent}
                        onClick={() => void handleCopyLog()}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40"
                      >
                        {copiedLog ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={loadingFile || !viewingContent}
                        onClick={handleDownloadViewingLog}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          logAbortRef.current?.abort();
                          setViewingFile(null);
                        }}
                        aria-label="Close raw log viewer"
                        className="ml-1 text-slate-400 hover:text-slate-200"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <pre
                    className={`max-h-72 overflow-auto p-4 font-mono text-[11px] leading-relaxed text-slate-200 ${
                      wrapLogLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                    }`}
                  >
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
