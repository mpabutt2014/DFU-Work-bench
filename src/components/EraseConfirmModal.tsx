import React, { useEffect, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { ConnectedDevice } from '../types';
import { ModalShell } from './ModalShell';

interface EraseConfirmModalProps {
  open: boolean;
  device: ConnectedDevice | null;
  ipswFilename: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export const EraseConfirmModal: React.FC<EraseConfirmModalProps> = ({
  open,
  device,
  ipswFilename,
  onCancel,
  onConfirm,
}) => {
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setConfirmText('');
      setSubmitting(false);
      setErrorMsg(null);
    }
  }, [open]);

  if (!open || !device) return null;

  const trimmed = confirmText.trim();
  const isMatched = trimmed === 'RESTORE';
  const caseMismatch = !isMatched && trimmed.toUpperCase() === 'RESTORE';

  const handleConfirm = async () => {
    if (!isMatched || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onConfirm();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start Erase & Restore job.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleConfirm();
  };

  return (
    <ModalShell
      open={open}
      onClose={submitting ? () => {} : onCancel}
      titleId="erase-confirm-modal-title"
      blocking={submitting}
      maxWidthClass="max-w-lg"
    >
      <div className="rounded-lg border border-red-600/40 dark:border-red-500/40 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex items-start justify-between border-b border-[var(--wb-border)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0" />
            <div>
              <h2
                id="erase-confirm-modal-title"
                className="text-base font-semibold text-[var(--wb-text)]"
              >
                Confirm Destructive Erase &amp; Restore
              </h2>
              <p className="text-xs text-[var(--wb-text-secondary)]">
                All user APFS volumes and SEP keybags on this target will be permanently wiped.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded p-1 text-[var(--wb-text-muted)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)] disabled:opacity-40"
            aria-label="Cancel erase restore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="px-6 py-5 space-y-4">
            <div className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3.5 space-y-1.5 font-mono text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">Target</span>
                <span className="text-[var(--wb-text)]">{device.modelName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">ECID</span>
                <span className="text-amber-700 dark:text-amber-400 tabular-nums">{device.ecid}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">Serial</span>
                <span className="text-[var(--wb-text)]">{device.serialNumber || 'Uncached'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">IPSW</span>
                <span className="text-blue-700 dark:text-blue-300 truncate max-w-[280px]" title={ipswFilename}>
                  {ipswFilename}
                </span>
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="erase-confirm-input" className="block text-xs text-[var(--wb-text-secondary)]">
                Type <span className="font-mono font-semibold text-red-700 dark:text-red-400">RESTORE</span> (all uppercase) to authorize factory erase:
              </label>
              <input
                id="erase-confirm-input"
                type="text"
                value={confirmText}
                disabled={submitting}
                onChange={(e) => {
                  setConfirmText(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder="RESTORE"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-3 py-2 font-mono text-sm text-[var(--wb-text)] focus:border-red-500 focus:outline-none disabled:opacity-60"
              />
              {caseMismatch && (
                <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  Confirmation is case-sensitive — type uppercase <code className="font-mono font-semibold">RESTORE</code>.
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-6 py-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onCancel}
              className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-4 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-40 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isMatched || submitting}
              className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{submitting ? 'Starting Erase...' : 'Execute Erase & Restore'}</span>
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
