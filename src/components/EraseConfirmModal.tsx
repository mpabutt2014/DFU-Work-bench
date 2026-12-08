import React, { useEffect, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { ConnectedDevice } from '../types';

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

  useEffect(() => {
    if (open) {
      setConfirmText('');
      setSubmitting(false);
    }
  }, [open]);

  if (!open || !device) return null;

  const isMatched = confirmText.trim() === 'RESTORE';

  const handleConfirm = async () => {
    if (!isMatched) return;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4">
      <div className="animate-modal-enter w-full max-w-lg rounded-lg border border-red-600/40 dark:border-red-500/40 bg-[var(--wb-surface)] shadow-2xl">
        <div className="flex items-start justify-between border-b border-[var(--wb-border)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-[var(--wb-text)]">
                Confirm Destructive Erase &amp; Restore
              </h2>
              <p className="text-xs text-[var(--wb-text-secondary)]">
                All user APFS volumes and SEP keybags on this target will be permanently wiped.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded p-1 text-[var(--wb-text-muted)] hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]"
            aria-label="Cancel erase restore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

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
              <span className="text-blue-700 dark:text-blue-300 truncate max-w-[280px]">{ipswFilename}</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="erase-confirm-input" className="block text-xs text-[var(--wb-text-secondary)]">
              Type <span className="font-mono font-semibold text-red-700 dark:text-red-400">RESTORE</span> to authorize factory erase:
            </label>
            <input
              id="erase-confirm-input"
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="RESTORE"
              autoFocus
              className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-3 py-2 font-mono text-sm text-[var(--wb-text)] focus:border-red-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-6 py-4 rounded-b-lg">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-4 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!isMatched || submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40 transition-colors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{submitting ? 'Starting Erase...' : 'Execute Erase & Restore'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
