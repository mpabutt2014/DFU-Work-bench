import React, { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckSquare,
  Copy,
  Cpu,
  FileText,
  Loader2,
  Search,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type { DfuErrorDiagnosis, PanicAnalysisReport } from '../types';
import { DFU_ERROR_CATALOG, decodeDfuErrorLocally } from '../data/dfuPorts';

interface DfuErrorDiagnosticsPanelProps {
  activeDiagnosis?: DfuErrorDiagnosis | null;
  onDecodeRemote?: (query: string) => Promise<DfuErrorDiagnosis | null>;
  apiBaseUrl?: string;
  authToken?: string | null;
}

const SEVERITY_LABEL: Record<
  DfuErrorDiagnosis['severity'],
  { label: string; color: string }
> = {
  hardware: { label: 'Hardware / Board Rail', color: 'text-red-700 dark:text-red-400' },
  firmware: { label: 'Firmware / Boot Chain', color: 'text-amber-700 dark:text-amber-400' },
  cable: { label: 'USB-C Bus / Cable', color: 'text-blue-700 dark:text-blue-400' },
  network: { label: 'Apple TSS / Network', color: 'text-sky-700 dark:text-sky-400' },
};

const PANIC_SEVERITY_STYLE: Record<
  'critical' | 'high' | 'medium' | 'info',
  { badge: string; border: string }
> = {
  critical: {
    badge: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/40',
    border: 'border-red-500/40 bg-red-500/5',
  },
  high: {
    badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
    border: 'border-amber-500/35 bg-amber-500/5',
  },
  medium: {
    badge: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40',
    border: 'border-blue-500/30 bg-blue-500/5',
  },
  info: {
    badge: 'bg-[var(--wb-surface)] text-[var(--wb-text-secondary)] border-[var(--wb-border)]',
    border: 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)]',
  },
};

export const DfuErrorDiagnosticsPanel: React.FC<DfuErrorDiagnosticsPanelProps> = ({
  activeDiagnosis,
  onDecodeRemote,
  apiBaseUrl,
  authToken = null,
}) => {
  const [mode, setMode] = useState<'error' | 'panic'>('error');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<DfuErrorDiagnosis | null>(
    activeDiagnosis ?? DFU_ERROR_CATALOG[0] ?? null
  );
  const [isSearching, setIsSearching] = useState(false);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Panic log analyzer state
  const [panicInput, setPanicInput] = useState('');
  const [panicAnalyzing, setPanicAnalyzing] = useState(false);
  const [panicError, setPanicError] = useState<string | null>(null);
  const [panicReport, setPanicReport] = useState<PanicAnalysisReport | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeDiagnosis) {
      setSelected(activeDiagnosis);
      setNotFoundMsg(null);
      setCheckedSteps({});
    }
  }, [activeDiagnosis]);

  const handleDecode = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    setIsSearching(true);
    setNotFoundMsg(null);

    let match = decodeDfuErrorLocally(trimmed);
    if (!match && onDecodeRemote) {
      try {
        match = await onDecodeRemote(trimmed);
      } catch {
        // Keep local result
      }
    }

    if (match) {
      setSelected(match);
      setCheckedSteps({});
    } else {
      setSelected(null);
      setNotFoundMsg(
        `No known Apple AMRestoreErrorDomain signature matched "${trimmed}". Try an error number (e.g. 4013, 4042, 4005, 75, 21) or paste a full cfgutil error line.`
      );
    }
    setIsSearching(false);
  };

  const handleSelectCode = (code: string) => {
    const found = DFU_ERROR_CATALOG.find((e) => e.code === code) ?? null;
    setQuery(code);
    setNotFoundMsg(null);
    setSelected(found);
    setCheckedSteps({});
  };

  const handleJumpToActiveFault = () => {
    if (!activeDiagnosis) return;
    setMode('error');
    setSelected(activeDiagnosis);
    setQuery(activeDiagnosis.code);
    setNotFoundMsg(null);
    setCheckedSteps({});
  };

  const toggleCheck = (key: string) => {
    setCheckedSteps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCopyTriageSummary = async () => {
    if (!selected) return;
    const actions = Array.isArray(selected.actions) ? selected.actions : [];
    const lines = [
      `AppleDFU Workbench — Error Triage Summary`,
      `Error Code : ${selected.code} (${selected.domain})`,
      `Title      : ${selected.title}`,
      `Stage      : ${selected.stage}`,
      `Severity   : ${SEVERITY_LABEL[selected.severity]?.label ?? selected.severity}`,
      selected.matchedLine ? `Matched Log: ${selected.matchedLine}` : '',
      ``,
      `Root Cause:`,
      selected.rootCause,
      ``,
      `Bench Triage Checklist:`,
      ...actions.map((step, idx) => {
        const key = `${selected.code}-${idx}`;
        return `${checkedSteps[key] ? '[x]' : '[ ]'} ${step}`;
      }),
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedSummary(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedSummary(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleAnalyzePanic = async () => {
    const trimmed = panicInput.trim();
    if (!trimmed) return;
    setPanicAnalyzing(true);
    setPanicError(null);
    setPanicReport(null);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const base = apiBaseUrl ?? '';
      const res = await fetch(`${base}/api/diagnostics/panic-analyze`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: trimmed }),
      });
      if (!res.ok) {
        let detail = `Panic analyzer returned HTTP ${res.status}.`;
        try {
          const payload = (await res.json()) as { detail?: string };
          if (payload?.detail) detail = payload.detail;
        } catch {
          // ignore
        }
        setPanicError(detail);
        return;
      }
      const data = (await res.json()) as PanicAnalysisReport;
      setPanicReport(data);
    } catch (err) {
      setPanicError(
        err instanceof Error
          ? `Could not reach panic analyzer: ${err.message}`
          : 'Failed to analyze panic log.'
      );
    } finally {
      setPanicAnalyzing(false);
    }
  };

  const handleLoadPanicFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setPanicInput(text.slice(0, 250000));
      setPanicError(null);
      setPanicReport(null);
    } catch {
      setPanicError(`Unable to read file ${file.name}.`);
    }
  };

  const sev = selected ? SEVERITY_LABEL[selected.severity] : null;

  return (
    <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <Wrench className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <h3 className="text-sm font-semibold text-[var(--wb-text)]">
            Apple DFU Error Diagnostics &amp; Panic Triage
          </h3>
          {activeDiagnosis && (
            <button
              type="button"
              onClick={handleJumpToActiveFault}
              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-red-700 hover:bg-red-500/20 dark:text-red-300 transition-colors"
              title="Jump back to active job fault diagnosis"
            >
              <AlertOctagon className="h-3 w-3" />
              <span>Active Job Fault ({activeDiagnosis.code})</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div
            role="tablist"
            aria-label="Diagnostic mode"
            className="flex items-center rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'error'}
              onClick={() => setMode('error')}
              className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap ${
                mode === 'error'
                  ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                  : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
              }`}
            >
              DFU Error Decoder
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'panic'}
              onClick={() => setMode('panic')}
              className={`rounded px-2.5 py-1 transition-colors whitespace-nowrap ${
                mode === 'panic'
                  ? 'bg-[var(--wb-surface)] text-[var(--wb-text)] font-medium shadow-xs'
                  : 'text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]'
              }`}
            >
              Panic Log (.ips / UART) Analyzer
            </button>
          </div>
        </div>
      </div>

      {mode === 'error' ? (
        <div className="p-5 space-y-4">
          {/* Search / Paste Raw Error Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleDecode(query);
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="relative flex-1 min-w-[240px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--wb-text-muted)]" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Enter Apple error code (4013, 4042, 4005, 75, 21) or paste raw cfgutil / AMRestoreErrorDomain log line..."
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-2 pl-9 pr-8 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setNotFoundMsg(null);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
                  aria-label="Clear error query"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={isSearching || !query.trim()}
              className="rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
            >
              {isSearching ? 'Decoding...' : 'Decode Error'}
            </button>
          </form>

          {/* Interactive Code Quick-Select Bar (dynamically derived from DFU_ERROR_CATALOG) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
              Quick Lookup ({DFU_ERROR_CATALOG.length}):
            </span>
            {DFU_ERROR_CATALOG.map((entry) => {
              const isActive = selected?.code === entry.code;
              return (
                <button
                  key={entry.code}
                  type="button"
                  onClick={() => handleSelectCode(entry.code)}
                  title={entry.title}
                  className={`rounded border px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-amber-600/50 bg-amber-500/15 text-amber-800 dark:border-amber-500/70 dark:text-amber-300 font-semibold'
                      : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                  }`}
                >
                  {entry.code}
                </button>
              );
            })}
          </div>

          {notFoundMsg && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{notFoundMsg}</span>
            </div>
          )}

          {/* Decoded Engineering Report */}
          {selected && (
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--wb-border)] pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                    <span className="font-semibold text-red-700 dark:text-red-400">
                      ERROR {selected.code}
                    </span>
                    <span className="text-[var(--wb-border-strong)]">·</span>
                    <span className="text-[var(--wb-text-secondary)]">{selected.domain}</span>
                    {sev && (
                      <>
                        <span className="text-[var(--wb-border-strong)]">·</span>
                        <span className={sev.color}>{sev.label}</span>
                      </>
                    )}
                  </div>
                  <h4 className="mt-1 text-base font-semibold text-[var(--wb-text)]">
                    {selected.title}
                  </h4>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                      Failing Boot Stage
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs text-blue-700 dark:text-blue-300">
                      <Cpu className="h-3.5 w-3.5 shrink-0" />
                      <span>{selected.stage}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyTriageSummary()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap"
                  >
                    {copiedSummary ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="text-emerald-700 dark:text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Triage Summary</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {selected.matchedLine && (
                <div className="rounded border border-red-600/30 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-900 dark:text-red-300 break-all">
                  Captured log line: {selected.matchedLine}
                </div>
              )}

              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Low-Level Root Cause Analysis
                </div>
                <p className="mt-1 text-sm leading-relaxed text-[var(--wb-text-secondary)]">
                  {selected.rootCause}
                </p>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Interactive Bench Triage Checklist
                </div>
                <ul className="space-y-2">
                  {(Array.isArray(selected.actions) ? selected.actions : []).map((step, idx) => {
                    const key = `${selected.code}-${idx}`;
                    const done = !!checkedSteps[key];
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={done}
                          onClick={() => toggleCheck(key)}
                          className={`flex w-full items-start gap-2.5 rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                            done
                              ? 'border-emerald-600/30 bg-emerald-500/10 text-[var(--wb-text-muted)] line-through'
                              : 'border-[var(--wb-border)] bg-[var(--wb-surface)] text-[var(--wb-text)] hover:border-[var(--wb-border-strong)]'
                          }`}
                        >
                          <CheckSquare
                            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                              done
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[var(--wb-text-muted)]'
                            }`}
                          />
                          <span>{step}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[var(--wb-text-secondary)]">
              Paste a macOS/iOS kernel panic (<code className="font-mono">.ips</code> / <code className="font-mono">.panic</code>) or 1.2V UART boot crash dump to pinpoint board-level rail, PMU, NAND, SEP, or sensor faults.
            </p>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".ips,.panic,.log,.txt,.json"
                onChange={(e) => void handleLoadPanicFile(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2.5 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Load .ips / .log File</span>
              </button>
            </div>
          </div>

          <textarea
            rows={6}
            value={panicInput}
            onChange={(e) => setPanicInput(e.target.value)}
            placeholder="Paste panicString, full .ips JSON, or iBoot/XNU UART panic trace here..."
            className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] p-3 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
              {panicInput.trim().length > 0 ? `${panicInput.length.toLocaleString()} chars ready` : 'Waiting for panic dump'}
            </span>
            <div className="flex items-center gap-2">
              {panicInput && (
                <button
                  type="button"
                  onClick={() => {
                    setPanicInput('');
                    setPanicReport(null);
                    setPanicError(null);
                  }}
                  className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                disabled={panicAnalyzing || !panicInput.trim()}
                onClick={() => void handleAnalyzePanic()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap"
              >
                {panicAnalyzing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileText className="h-3.5 w-3.5" />
                )}
                <span>{panicAnalyzing ? 'Analyzing...' : 'Analyze Panic Log'}</span>
              </button>
            </div>
          </div>

          {panicError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{panicError}</span>
            </div>
          )}

          {panicReport && (
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-border)] pb-2.5">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--wb-text)]">
                    {panicReport.summary}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--wb-text-muted)]">
                    {panicReport.panicType && <span>Type: {panicReport.panicType}</span>}
                    {panicReport.soc && (
                      <>
                        <span>·</span>
                        <span>SoC: {panicReport.soc}</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{panicReport.findings.length} finding(s)</span>
                  </div>
                </div>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                    panicReport.matched
                      ? 'border-red-500/40 bg-red-500/12 text-red-700 dark:text-red-300'
                      : 'border-[var(--wb-border)] bg-[var(--wb-surface)] text-[var(--wb-text-muted)]'
                  }`}
                >
                  {panicReport.matched ? 'Signature Matched' : 'No Known Fault Pattern'}
                </span>
              </div>

              {panicReport.findings.length > 0 && (
                <div className="space-y-2.5">
                  {panicReport.findings.map((finding) => {
                    const st = PANIC_SEVERITY_STYLE[finding.severity] ?? PANIC_SEVERITY_STYLE.info;
                    return (
                      <div
                        key={finding.id}
                        className={`rounded-md border p-3.5 space-y-2 ${st.border}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${st.badge}`}
                            >
                              {finding.severity}
                            </span>
                            <span className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                              {finding.subsystem}
                            </span>
                            <span className="text-xs font-semibold text-[var(--wb-text)]">
                              {finding.title}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs text-[var(--wb-text-secondary)] leading-relaxed">
                          {finding.likelyCause}
                        </p>
                        {finding.matchedLines.length > 0 && (
                          <div className="rounded border border-[var(--wb-border)] bg-[var(--wb-terminal)] px-2.5 py-1.5 font-mono text-[11px] text-amber-200 space-y-0.5 overflow-x-auto">
                            {finding.matchedLines.slice(0, 4).map((ml, i) => (
                              <div key={i} className="break-all">
                                {ml}
                              </div>
                            ))}
                          </div>
                        )}
                        {finding.actions.length > 0 && (
                          <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--wb-text)]">
                            {finding.actions.map((act, i) => (
                              <li key={i}>{act}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
