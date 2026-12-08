import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  Cpu,
  Search,
  Wrench,
  X,
} from 'lucide-react';
import type { DfuErrorDiagnosis } from '../types';
import { DFU_ERROR_CATALOG, decodeDfuErrorLocally } from '../data/dfuPorts';

interface DfuErrorDiagnosticsPanelProps {
  activeDiagnosis?: DfuErrorDiagnosis | null;
  onDecodeRemote?: (query: string) => Promise<DfuErrorDiagnosis | null>;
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

const QUICK_ERROR_CODES = ['4013', '4042', '4014', '9', '21', '75', '3194', '53', '14', '2009', '100', 'VDM-HPM'];

export const DfuErrorDiagnosticsPanel: React.FC<DfuErrorDiagnosticsPanelProps> = ({
  activeDiagnosis,
  onDecodeRemote,
}) => {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<DfuErrorDiagnosis | null>(
    activeDiagnosis ?? DFU_ERROR_CATALOG[0]
  );
  const [isSearching, setIsSearching] = useState(false);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});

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
      setNotFoundMsg(
        `No known Apple AMRestoreErrorDomain signature matched "${trimmed}". Try an error number (e.g. 4013, 4042, 75, 21) or paste a full cfgutil error line.`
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

  const toggleCheck = (key: string) => {
    setCheckedSteps((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const sev = selected ? SEVERITY_LABEL[selected.severity] : null;

  return (
    <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <Wrench className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <h3 className="text-sm font-semibold text-[var(--wb-text)]">
            Apple DFU Error Diagnostics &amp; Triage Decoder
          </h3>
          {activeDiagnosis && (
            <span className="font-mono text-xs text-red-700 dark:text-red-400">
              · Active Job Fault Detected ({activeDiagnosis.code})
            </span>
          )}
        </div>
        <span className="font-mono text-xs text-[var(--wb-text-muted)]">
          AMRestoreErrorDomain · SecureROM · SEP · ANS2 NAND
        </span>
      </div>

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
              placeholder="Enter Apple error code (4013, 4042, 75, 21) or paste raw cfgutil / AMRestoreErrorDomain log line..."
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

        {/* Interactive Code Quick-Select Bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
            Quick Lookup:
          </span>
          {QUICK_ERROR_CODES.map((code) => {
            const isActive = selected?.code === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => handleSelectCode(code)}
                className={`rounded border px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-amber-600/50 bg-amber-500/15 text-amber-800 dark:border-amber-500/70 dark:text-amber-300 font-semibold'
                    : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                }`}
              >
                {code}
              </button>
            );
          })}
        </div>

        {notFoundMsg && (
          <div className="flex items-start gap-2 rounded-md border border-amber-600/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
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
              <div className="text-right">
                <div className="text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                  Failing Boot Stage
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs text-blue-700 dark:text-blue-300">
                  <Cpu className="h-3.5 w-3.5 shrink-0" />
                  <span>{selected.stage}</span>
                </div>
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
    </section>
  );
};
