import React, { useEffect, useId, useState } from 'react';
import { AlertCircle, AlertTriangle, Loader2 } from './Icons';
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
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border shadow-[inset_0_1px_0_rgba(255,255,255,0.14)] ${
              isDanger
                ? 'border-red-500/35 bg-red-500/15 text-red-400'
                : 'border-amber-500/35 bg-amber-500/15 text-amber-300'
            }`}
          >
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2
              id={titleId}
              className="text-base font-semibold tracking-tight text-slate-100"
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
            className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/12 px-3 py-2 text-xs text-red-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/10">
          <button
            type="button"
            disabled={confirming}
            onClick={onCancel}
            className="rounded-lg border border-white/12 bg-[var(--wb-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--wb-text-secondary)] hover:bg-white/8 hover:text-slate-100 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirming}
            onClick={() => void handleConfirm()}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] disabled:opacity-60 ${
              isDanger
                ? 'bg-red-600/90 hover:bg-red-500 border border-red-400/30'
                : 'bg-amber-600/90 hover:bg-amber-500 border border-amber-400/30'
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
