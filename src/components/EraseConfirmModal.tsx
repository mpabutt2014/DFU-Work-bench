import React, { useEffect, useState } from 'react';
import { AlertTriangle, Trash2, X } from './Icons';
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
  const isT2 =
    device.architecture === 'ibridge_t2' ||
    device.productType.toLowerCase().startsWith('ibridge') ||
    device.chipId.toLowerCase() === '0x8012';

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
      <div className="rounded-2xl border border-red-500/35 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex items-start justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 text-red-400 shrink-0" />
            <div>
              <h2
                id="erase-confirm-modal-title"
                className="text-base font-semibold text-slate-100"
              >
                Confirm Destructive Erase &amp; Restore
              </h2>
              <p className="text-xs text-[var(--wb-text-secondary)]">
                {isT2
                  ? 'Erases T2 keybag + SSD encryption keys — macOS MUST be reinstalled via Cmd+R Internet Recovery afterwards.'
                  : 'All user APFS volumes and SEP keybags on this target will be permanently wiped.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded-lg p-1 text-[var(--wb-text-muted)] hover:bg-white/8 hover:text-slate-100 disabled:opacity-40"
            aria-label="Cancel erase restore"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="px-6 py-5 space-y-4">
            <div className="rounded-xl border border-white/10 bg-[var(--wb-surface-alt)] p-3.5 space-y-1.5 font-mono text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">Target</span>
                <span className="text-slate-100">{device.modelName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">ECID</span>
                <span className="text-amber-300 tabular-nums">{device.ecid}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">Serial</span>
                <span className="text-slate-100">{device.serialNumber || 'Uncached'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--wb-text-muted)]">IPSW</span>
                <span className="text-cyan-300 truncate max-w-[280px]" title={ipswFilename}>
                  {ipswFilename}
                </span>
              </div>
            </div>

            {isT2 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 py-2 text-xs text-amber-200 leading-relaxed">
                <strong>Intel T2 Post-Restore Notice:</strong> DFU Erase wipes T2 bridgeOS &amp; internal SSD encryption keys. After completion, hold <kbd className="rounded border border-amber-400/30 bg-amber-500/15 px-1 font-mono text-[11px]">⌘ + R</kbd> at boot to reinstall macOS via Internet Recovery.
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/12 p-3 text-xs text-red-300"
              >
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="erase-confirm-input" className="block text-xs text-[var(--wb-text-secondary)]">
                Type <span className="font-mono font-semibold text-red-400">RESTORE</span> (all uppercase) to authorize factory erase:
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
                className="w-full rounded-lg border border-white/15 bg-[var(--wb-canvas)] px-3 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none disabled:opacity-60"
              />
              {caseMismatch && (
                <p className="text-[11px] font-medium text-amber-300">
                  Confirmation is case-sensitive — type uppercase <code className="font-mono font-semibold">RESTORE</code>.
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-white/10 bg-[var(--wb-surface-alt)] px-6 py-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onCancel}
              className="rounded-lg border border-white/12 bg-[var(--wb-surface)] px-4 py-2 text-xs font-medium text-slate-100 hover:bg-white/8 disabled:opacity-40 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isMatched || submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600/95 border border-red-400/30 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40 transition-colors"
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
