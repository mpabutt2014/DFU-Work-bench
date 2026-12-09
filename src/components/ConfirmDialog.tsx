import React, { useEffect, useId, useState } from 'react';
import { AlertCircle, AlertTriangle, Loader2 } from 'lucide-react';
import { ModalShell } from './ModalShell';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  onCancel,
}) => {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirming(false);
      setError(null);
    }
  }, [open]);

  const handleConfirm = async () => {
    setConfirming(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed. Please try again.');
    } finally {
      setConfirming(false);
    }
  };

  const isDanger = tone === 'danger';

  return (
    <ModalShell
      open={open}
      onClose={onCancel}
      titleId={titleId}
      blocking={confirming}
      maxWidthClass="max-w-md"
    >
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
              isDanger
                ? 'border-red-500/30 bg-red-500/12 text-red-600 dark:text-red-400'
                : 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-400'
            }`}
          >
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2
              id={titleId}
              className="text-base font-semibold tracking-tight text-[var(--wb-text)]"
            >
              {title}
            </h2>
            <p className="text-xs leading-relaxed text-[var(--wb-text-secondary)]">
              {description}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--wb-border)]">
          <button
            type="button"
            disabled={confirming}
            onClick={onCancel}
            className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirming}
            onClick={() => void handleConfirm()}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs disabled:opacity-60 ${
              isDanger
                ? 'bg-red-600 hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500'
                : 'bg-amber-600 hover:bg-amber-700 dark:bg-amber-600 dark:hover:bg-amber-500'
            }`}
          >
            {confirming && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

export default ConfirmDialog;
