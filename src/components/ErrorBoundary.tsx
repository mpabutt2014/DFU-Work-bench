import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      errorStack: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected UI rendering error.',
      errorStack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppleDFU Workbench] Caught UI render error:', error, info.componentStack);
  }

  private handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '', errorStack: '' });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen w-full bg-[var(--wb-canvas)] text-[var(--wb-text)] flex items-center justify-center p-6">
        <div className="w-full max-w-xl rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] p-6 shadow-xl space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-[var(--wb-text)]">
                Workbench Display Recovered From an Error
              </h1>
              <p className="mt-1 text-xs text-[var(--wb-text-secondary)] leading-relaxed">
                Your background USB/DFU hardware engine continues running safely — any active Revive or Restore is NOT interrupted. Click below to resume live progress.
              </p>
            </div>
          </div>

          <div className="rounded-md border border-red-600/30 bg-red-500/10 p-3 font-mono text-xs text-red-900 dark:text-red-300 break-words">
            {this.state.errorMessage}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)]"
            >
              <span>Resume View</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Reconnect &amp; Resume Live Restore</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
