import { useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  FolderArchive,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatBytes, formatDateShort } from '../data/dfuPorts';
import type {
  ConnectedDevice,
  IpswCacheEntry,
  IpswStatusResponse,
  RestoreJobState,
} from '../types';

interface IpswCachePanelProps {
  activeDevice: ConnectedDevice | null;
  ipswStatus: IpswStatusResponse | null;
  selectedIpswFilename: string | null;
  onSelectIpsw: (filename: string) => void;
  bridgeConnected: boolean;
  isCheckingOnline: boolean;
  isUploading: boolean;
  activeJob: RestoreJobState | null;
  onCheckAppleServers: () => void;
  onDownloadLatest: (purgeOld: boolean) => void;
  onUploadIpsw: (file: File) => void;
  onDeleteIpsw: (filename: string) => void;
}

const RESTORE_STAGES = [
  'Loading IPSW',
  'Sending iBSS/iBEC',
  'Updating SoC/BridgeOS',
  'Verifying',
  'Complete',
];

export function IpswCachePanel({
  activeDevice,
  ipswStatus,
  selectedIpswFilename,
  onSelectIpsw,
  bridgeConnected,
  isCheckingOnline,
  isUploading,
  activeJob,
  onCheckAppleServers,
  onDownloadLatest,
  onUploadIpsw,
  onDeleteIpsw,
}: IpswCachePanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [purgeOldBuilds, setPurgeOldBuilds] = useState(true);

  const files: IpswCacheEntry[] = ipswStatus?.files ?? [];
  const remoteLatest = ipswStatus?.remoteLatest ?? null;
  const updateStatus = ipswStatus?.updateStatus ?? 'no_local_cache';

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped && dropped.name.toLowerCase().endsWith('.ipsw')) {
      onUploadIpsw(dropped);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (picked) {
      onUploadIpsw(picked);
      e.target.value = '';
    }
  };

  const renderStatusText = () => {
    if (updateStatus === 'up_to_date') {
      return <span className="text-xs font-mono text-[#10B981]">● Up to Date (Cached)</span>;
    }
    if (updateStatus === 'update_available' && remoteLatest) {
      return (
        <span className="text-xs font-mono text-[#F59E0B]">
          ▲ New Build Available (v{remoteLatest.version} · {remoteLatest.buildId})
        </span>
      );
    }
    if (updateStatus === 'offline_cached') {
      return (
        <span className="text-xs font-mono text-[#10B981]">
          ● Cached &amp; Ready (Offline Local Storage)
        </span>
      );
    }
    return <span className="text-xs font-mono text-[#94A3B8]">○ No Local IPSW Cached</span>;
  };

  return (
    <section className="bg-[#131922] border border-[#1E293B] rounded-lg flex flex-col">
      {/* Header */}
      <div className="px-5 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9] tracking-tight">
            Local IPSW Cache &amp; Firmware Manager
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {renderStatusText()}
            {activeDevice && (
              <span className="text-xs font-mono text-[#64748B]">
                · Target {activeDevice.productType}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onCheckAppleServers}
          disabled={!bridgeConnected || !activeDevice || isCheckingOnline}
          className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingOnline ? 'animate-spin' : ''}`} />
          {isCheckingOnline ? 'Checking Apple Catalog...' : 'Check Apple Servers for Newer IPSW'}
        </button>
      </div>

      {/* Live Restore / Download Stage Progress Banner */}
      {activeJob && (
        <div className="px-5 py-4 bg-[#0F141C] border-b border-[#1E293B] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#F1F5F9]">
              <span
                className={
                  activeJob.status === 'completed'
                    ? 'text-[#10B981]'
                    : activeJob.status === 'failed'
                    ? 'text-[#EF4444]'
                    : 'text-[#3B82F6]'
                }
              >
                {activeJob.status === 'completed'
                  ? '● COMPLETE'
                  : activeJob.status === 'failed'
                  ? '✖ FAILED'
                  : '● RUNNING'}
              </span>
              <span className="text-[#475569]">/</span>
              <span>
                {activeJob.mode.toUpperCase()} — {activeJob.stage}
              </span>
            </div>
            <span className="font-mono text-[#CBD5E1] tabular-nums">
              {activeJob.progressPercent}% · {activeJob.toolUsed}
            </span>
          </div>

          <div className="w-full h-1.5 bg-[#1E293B] rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                activeJob.status === 'failed'
                  ? 'bg-[#EF4444]'
                  : activeJob.status === 'completed'
                  ? 'bg-[#10B981]'
                  : 'bg-[#3B82F6]'
              }`}
              style={{ width: `${Math.max(3, Math.min(100, activeJob.progressPercent))}%` }}
            />
          </div>

          {(activeJob.mode === 'revive' || activeJob.mode === 'restore') && (
            <div className="grid grid-cols-5 gap-1 text-[11px] font-mono">
              {RESTORE_STAGES.map((stageName, idx) => {
                const activeIdx = RESTORE_STAGES.findIndex((s) =>
                  activeJob.stage.toLowerCase().includes(s.toLowerCase().split(' ')[0])
                );
                const done = activeJob.status === 'completed' || idx < activeIdx;
                const current = idx === activeIdx && activeJob.status === 'running';
                return (
                  <div
                    key={stageName}
                    className={`truncate ${
                      done
                        ? 'text-[#10B981]'
                        : current
                        ? 'text-[#3B82F6] font-semibold'
                        : 'text-[#64748B]'
                    }`}
                  >
                    {idx + 1}. {stageName}
                  </div>
                );
              })}
            </div>
          )}

          {activeJob.logs.length > 0 && (
            <div className="max-h-24 overflow-y-auto px-3 py-2 bg-[#0A0E14] border border-[#1E293B] rounded font-mono text-[11px] text-[#94A3B8] space-y-0.5">
              {activeJob.logs.slice(-6).map((line, i) => (
                <div key={i} className="truncate">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Remote Update Available Action Strip */}
      {remoteLatest && updateStatus === 'update_available' && (
        <div className="px-5 py-3.5 bg-[#F59E0B]/8 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-[#F1F5F9]">
              Signed Apple Release Ready: v{remoteLatest.version} (Build {remoteLatest.buildId})
            </p>
            <p className="text-xs font-mono text-[#94A3B8] tabular-nums">
              {remoteLatest.identifier} · {formatBytes(remoteLatest.sizeBytes)} · SHA1{' '}
              {remoteLatest.sha1.slice(0, 12)}...
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-[#CBD5E1] cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={purgeOldBuilds}
                onChange={(e) => setPurgeOldBuilds(e.target.checked)}
                className="accent-[#3B82F6]"
              />
              Purge older build
            </label>
            <button
              type="button"
              onClick={() => onDownloadLatest(purgeOldBuilds)}
              disabled={!bridgeConnected}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <CloudDownload className="w-3.5 h-3.5" />
              Download &amp; Cache Offline
            </button>
          </div>
        </div>
      )}

      {ipswStatus?.onlineError && (
        <div className="px-5 py-2.5 border-b border-[#1E293B] text-xs font-mono text-[#F59E0B]">
          Catalog notice: {ipswStatus.onlineError}
        </div>
      )}

      {/* Local Cached IPSW Table / List */}
      <div className="flex-1 divide-y divide-[#1E293B]/80">
        {files.length === 0 ? (
          <div className="px-5 py-8 text-center space-y-2">
            <FolderArchive className="w-6 h-6 text-[#64748B] mx-auto" />
            <p className="text-xs font-medium text-[#CBD5E1]">
              No `.ipsw` firmware archives in <span className="font-mono">./ipsw_cache/</span>
            </p>
            <p className="text-xs text-[#94A3B8]">
              Check Apple servers when online or drop an existing `.ipsw` file below for instant offline Revive &amp; Restore.
            </p>
          </div>
        ) : (
          files.map((item) => {
            const isSelected = selectedIpswFilename === item.filename;
            return (
              <div
                key={item.filename}
                onClick={() => onSelectIpsw(item.filename)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectIpsw(item.filename);
                  }
                }}
                className={`px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                  isSelected ? 'bg-[#3B82F6]/10' : 'hover:bg-[#0F141C]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        isSelected ? 'text-[#3B82F6]' : 'text-[#475569]'
                      }`}
                    />
                    <span className="text-xs font-mono font-semibold text-[#F1F5F9] truncate">
                      {item.filename}
                    </span>
                  </div>
                  <div className="pl-6 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#94A3B8] font-mono tabular-nums">
                    <span className="text-[#CBD5E1]">
                      v{item.version} ({item.buildId})
                    </span>
                    <span className="text-[#475569]">·</span>
                    <span>{formatBytes(item.sizeBytes)}</span>
                    <span className="text-[#475569]">·</span>
                    <span>{item.identifier}</span>
                    <span className="text-[#475569]">·</span>
                    <span className={item.verified ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                      {item.verified ? (
                        <span className="inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" />
                          Verified Checksum
                        </span>
                      ) : (
                        'Local Archive'
                      )}
                    </span>
                    <span className="text-[#475569]">·</span>
                    <span>{formatDateShort(item.downloadedAt)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteIpsw(item.filename);
                  }}
                  className="p-2 text-[#64748B] hover:text-[#EF4444] hover:bg-[#EF4444]/10 rounded transition-colors shrink-0"
                  title="Remove cached IPSW from disk"
                  aria-label={`Delete ${item.filename}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Drag & Drop Local IPSW Importer */}
      <div className="px-5 py-4 border-t border-[#1E293B]">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`px-4 py-3.5 border border-dashed rounded-md flex flex-wrap items-center justify-between gap-3 transition-colors ${
            dragActive
              ? 'border-[#3B82F6] bg-[#3B82F6]/10'
              : 'border-[#334155] bg-[#0A0E14]/60'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <HardDrive className="w-4 h-4 text-[#94A3B8] shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#E2E8F0]">
                Import local <span className="font-mono">.ipsw</span> into offline cache
              </p>
              <p className="text-[11px] font-mono text-[#64748B] truncate">
                {ipswStatus?.cacheDir || './ipsw_cache/'}
              </p>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".ipsw"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={!bridgeConnected || isUploading}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            {isUploading ? 'Importing IPSW...' : 'Select .IPSW File'}
          </button>
        </div>
      </div>
    </section>
  );
}
