import React from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, RefreshCw } from './Icons';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
  componentStack: string;
  retryCount: number;
  showDetails: boolean;
  copiedReport: boolean;
}

const MAX_RETRIES = 3;

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  private copyTimer: number | null = null;

  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      errorStack: '',
      componentStack: '',
      retryCount: 0,
      showDetails: false,
      copiedReport: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected UI rendering error.',
      errorStack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppleDFU Workbench] Caught UI render error:', error, info.componentStack);
    this.setState({
      componentStack: info.componentStack || '',
    });
  }

  componentWillUnmount(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  private handleRecover = () => {
    if (this.state.retryCount >= MAX_RETRIES) return;
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      errorStack: '',
      componentStack: '',
      retryCount: prev.retryCount + 1,
      showDetails: false,
    }));
  };

  private handleReload = () => {
    window.location.reload();
  };

  private handleCopyReport = async () => {
    const report = [
      'AppleDFU Workbench — UI Error Diagnostic Report',
      `Timestamp: ${new Date().toISOString()}`,
      `URL: ${typeof window !== 'undefined' ? window.location.href : 'N/A'}`,
      `UserAgent: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'N/A'}`,
      `Recovery Attempts: ${this.state.retryCount}/${MAX_RETRIES}`,
      '',
      `Error Message: ${this.state.errorMessage}`,
      '',
      '--- Error Stack ---',
      this.state.errorStack || '(no stack trace)',
      '',
      '--- Component Stack ---',
      this.state.componentStack || '(no component stack)',
    ].join('\n');

    try {
      await navigator.clipboard.writeText(report);
      this.setState({ copiedReport: true });
      if (this.copyTimer !== null) window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.setState({ copiedReport: false });
        this.copyTimer = null;
      }, 2000);
    } catch {
      // Clipboard blocked
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const retriesExhausted = this.state.retryCount >= MAX_RETRIES;
    const hasTrace = Boolean(this.state.errorStack || this.state.componentStack);

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="min-h-screen w-full bg-[var(--wb-canvas)] text-[var(--wb-text)] flex items-center justify-center p-6"
      >
        <div className="wb-glass-surface relative w-full max-w-xl rounded-2xl border border-white/15 bg-[var(--wb-surface)] p-6 shadow-2xl space-y-4 overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent"
          />
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-300">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-slate-100">
                Workbench Display Recovered From an Error
              </h1>
              <p className="mt-1 text-xs text-[var(--wb-text-secondary)] leading-relaxed">
                Your background USB/DFU hardware engine continues running safely — any active Revive or Restore is NOT interrupted. Click below to resume live progress.
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-red-500/35 bg-red-500/12 p-3 font-mono text-xs text-red-300 break-words">
            {this.state.errorMessage}
          </div>

          {hasTrace && (
            <div className="rounded-lg border border-white/10 bg-[var(--wb-surface-alt)] overflow-hidden">
              <button
                type="button"
                onClick={() => this.setState((prev) => ({ showDetails: !prev.showDetails }))}
                aria-expanded={this.state.showDetails}
                className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-[var(--wb-text-secondary)] hover:bg-white/5 transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  {this.state.showDetails ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>Error Stack &amp; Component Trace</span>
                </span>
                <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                  {this.state.showDetails ? 'Hide' : 'Expand'}
                </span>
              </button>
              {this.state.showDetails && (
                <div className="border-t border-white/10 bg-[var(--wb-terminal)] p-3 max-h-56 overflow-auto font-mono text-[11px] text-slate-200 space-y-3 whitespace-pre-wrap break-words">
                  {this.state.errorStack && (
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Error Stack
                      </div>
                      {this.state.errorStack}
                    </div>
                  )}
                  {this.state.componentStack && (
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                        Component Stack
                      </div>
                      {this.state.componentStack.trim()}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {retriesExhausted && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 py-2 text-xs text-amber-200">
              In-place recovery failed {MAX_RETRIES} times consecutively. Perform a full reconnect reload below to reset the view state.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void this.handleCopyReport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[var(--wb-surface-alt)] px-3 py-2 text-xs font-medium text-slate-100 hover:bg-white/8"
            >
              {this.state.copiedReport ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Report Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Diagnostic Report</span>
                </>
              )}
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={retriesExhausted}
                onClick={this.handleRecover}
                title={
                  retriesExhausted
                    ? 'Maximum in-place retries reached — use Reconnect & Resume instead.'
                    : `Attempt ${this.state.retryCount + 1} of ${MAX_RETRIES}`
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-white/8 disabled:opacity-40"
              >
                <span>
                  {retriesExhausted
                    ? 'Resume Disabled'
                    : `Resume View (${MAX_RETRIES - this.state.retryCount} left)`}
                </span>
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 border border-cyan-400/30"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reconnect &amp; Resume Live Restore</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
