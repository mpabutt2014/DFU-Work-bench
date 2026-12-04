import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { ConnectedDevice, IpswCacheEntry } from '../types';

interface EraseConfirmModalProps {
  device: ConnectedDevice;
  ipsw: IpswCacheEntry;
  onConfirm: () => void;
  onCancel: () => void;
}

export function EraseConfirmModal({
  device,
  ipsw,
  onConfirm,
  onCancel,
}: EraseConfirmModalProps) {
  const [confirmText, setConfirmText] = useState('');
  const isConfirmed = confirmText.trim() === 'RESTORE';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isConfirmed) return;
    onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#06090E]/85 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="erase-confirm-title"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg bg-[#131922] border border-[#EF4444]/50 rounded-lg overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-[#1E293B] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[#EF4444]">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h2 id="erase-confirm-title" className="text-base font-semibold text-[#F1F5F9]">
              Confirm Destructive Factory Erase &amp; Restore
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 text-[#94A3B8] hover:text-white rounded"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4 text-xs">
          <p className="text-[#CBD5E1] leading-relaxed">
            This operation will permanently wipe all user volumes, APFS data, and cryptographic keys on the target Apple device before reflashing firmware and OS from the local IPSW archive. If you only need to recover a non-booting Mac without data loss, cancel and use{' '}
            <strong className="text-[#F1F5F9]">Revive Firmware</strong> instead.
          </p>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 p-3.5 bg-[#0A0E14] border border-[#1E293B] rounded-md font-mono">
            <div>
              <dt className="text-[#64748B]">Target Model</dt>
              <dd className="text-[#F1F5F9] mt-0.5 truncate">{device.modelName}</dd>
            </div>
            <div>
              <dt className="text-[#64748B]">Serial Number</dt>
              <dd className="text-[#F1F5F9] mt-0.5">{device.serialNumber || 'Uncached'}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[#64748B]">ECID</dt>
              <dd className="text-[#F1F5F9] mt-0.5 tabular-nums">{device.ecid}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[#64748B]">Local IPSW Archive</dt>
              <dd className="text-[#CBD5E1] mt-0.5 truncate">{ipsw.filename}</dd>
            </div>
          </dl>

          <div className="space-y-1.5">
            <label htmlFor="erase-confirm-input" className="block text-[#CBD5E1]">
              Type <span className="font-mono font-bold text-[#EF4444]">RESTORE</span> to authorize factory erase:
            </label>
            <input
              id="erase-confirm-input"
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="RESTORE"
              autoFocus
              className="w-full px-3 py-2 font-mono text-sm text-[#F1F5F9] bg-[#0A0E14] border border-[#334155] focus:border-[#EF4444] rounded-md focus:outline-none"
            />
          </div>
        </div>

        <div className="px-6 py-4 bg-[#0F141C] border-t border-[#1E293B] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white border border-[#1E293B] rounded-md transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!isConfirmed}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap"
          >
            Erase &amp; Restore Target
          </button>
        </div>
      </form>
    </div>
  );
}
