import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Cpu,
  FolderPlus,
  FolderSearch,
  HardDrive,
  Link2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ConnectedDevice,
  FirmwareAutoState,
  FirmwareKind,
  IpswCacheEntry,
  IpswStatusResponse,
  RestoreJobState,
  SystemIpswScanResponse,
  WorkbenchPage,
  WorkbenchSettings,
} from '../types';
import { formatBytes, formatDateShort } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';

interface IpswManagerPageProps {
  activeDevice: ConnectedDevice | null;
  ipswStatus: IpswStatusResponse | null;
  firmwareAuto?: FirmwareAutoState | null;
  systemScan: SystemIpswScanResponse | null;
  selectedIpsw: string;
  onSelectIpsw: (filename: string) => void;
  onCheckUpdates: (identifier?: string) => Promise<void>;
  onDownloadLatest: () => Promise<void>;
  onUploadIpsw: (file: File) => Promise<void>;
  onDeleteIpsw: (filename: string) => Promise<void>;
  onScanSystem: () => Promise<void>;
  onPullSystemIpsw: (sourcePaths?: string[], mode?: 'link' | 'copy') => Promise<void>;
  onAddCustomFolder: (folderPath: string) => Promise<void>;
  onAutoResolve: () => Promise<void>;
  onUpdateAutoSetting?: (
    key: 'autoPullSystemIpsw' | 'autoDownloadMissingIpsw' | 'autoUpdateFirmware',
    value: boolean
  ) => Promise<void>;
  isCheckingUpdates: boolean;
  isScanningSystem: boolean;
  isPullingSystem: boolean;
  isAutoResolving: boolean;
  activeJob: RestoreJobState | null;
  onNavigate: (page: WorkbenchPage) => void;
}

type KindFilter = 'all' | 'ibridge' | 'universal_mac' | 'ios';

function getKind(entry: IpswCacheEntry): FirmwareKind {
  if (entry.firmwareKind) return entry.firmwareKind;
  const low = entry.filename.toLowerCase();
  if (low.includes('ibridge')) return 'ibridge';
  if (low.includes('universalmac')) return 'universal_mac';
  return 'other';
}

export const IpswManagerPage: React.FC<IpswManagerPageProps> = ({
  activeDevice,
  ipswStatus,
  firmwareAuto,
  systemScan,
  selectedIpsw,
  onSelectIpsw,
  onCheckUpdates,
  onDownloadLatest,
  onUploadIpsw,
  onDeleteIpsw,
  onScanSystem,
  onPullSystemIpsw,
  onAddCustomFolder,
  onAutoResolve,
  onUpdateAutoSetting,
  isCheckingUpdates,
  isScanningSystem,
  isPullingSystem,
  isAutoResolving,
  activeJob,
  onNavigate,
}) => {
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [customFolderDraft, setCustomFolderDraft] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [lookupIdentifier, setLookupIdentifier] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const cachedFiles = ipswStatus?.files ?? [];
  const discoveredFiles = systemScan?.discovered ?? [];
  const autoState = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;
  const effectiveSettings: WorkbenchSettings = ipswStatus?.settings ?? systemScan?.settings ?? {
    customFolders: [],
    autoPullSystemIpsw: true,
    autoDownloadMissingIpsw: true,
    autoUpdateFirmware: true,
    ecidLogMode: 'append',
  };

  const filteredCached = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cachedFiles.filter((f) => {
      const k = getKind(f);
      if (kindFilter !== 'all' && k !== kindFilter) return false;
      if (!q) return true;
      return (
        f.filename.toLowerCase().includes(q) ||
        f.version.toLowerCase().includes(q) ||
        f.buildId.toLowerCase().includes(q) ||
        f.identifier.toLowerCase().includes(q)
      );
    });
  }, [cachedFiles, kindFilter, searchQuery]);

  const uncachedDiscovered = useMemo(
    () => discoveredFiles.filter((d) => !d.alreadyInCache),
    [discoveredFiles]
  );

  const latestIbridge =
    ipswStatus?.latestIbridge ??
    cachedFiles.find((f) => getKind(f) === 'ibridge') ??
    null;

  const latestUniversal =
    ipswStatus?.latestUniversalMac ??
    cachedFiles.find((f) => getKind(f) === 'universal_mac') ??
    null;

  const isDownloading =
    (activeJob?.mode === 'download' && activeJob.status === 'running') ||
    autoState?.phase === 'downloading';

  const handleFileUpload = async (file: File) => {
    setUploading(true);
    try {
      await onUploadIpsw(file);
    } finally {
      setUploading(false);
    }
  };

  const handleAddFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customFolderDraft.trim()) return;
    setAddingFolder(true);
    try {
      await onAddCustomFolder(customFolderDraft.trim());
      setCustomFolderDraft('');
    } finally {
      setAddingFolder(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="ipsw-manager" active size="md" className="mt-0.5" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
              Autonomous IPSW Firmware Analyzer &amp; Cache
            </h1>
            <p className="mt-1 text-sm text-[var(--wb-text-secondary)]">
              Automatically pulls local Finder &amp; Apple Configurator firmwares, checks authentic signed Apple servers, and downloads the exact latest build in the background when a device connects.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isScanningSystem || isPullingSystem}
            onClick={() => void onScanSystem()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <FolderSearch className={`h-3.5 w-3.5 text-blue-600 dark:text-blue-400 ${isScanningSystem ? 'animate-pulse' : ''}`} />
            <span>{isScanningSystem ? 'Scanning MacBook...' : 'Scan Whole MacBook'}</span>
          </button>

          <button
            type="button"
            disabled={isAutoResolving}
            onClick={() => void onAutoResolve()}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{isAutoResolving ? 'Syncing & Resolving...' : 'Sync & Auto-Select Latest'}</span>
          </button>
        </div>
      </div>

      {/* Autonomous Firmware Sync Pipeline Strip */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Sparkles
                className={`h-4 w-4 shrink-0 ${
                  autoState?.phase === 'downloading' ||
                  autoState?.phase === 'scanning_local' ||
                  autoState?.phase === 'checking_apple'
                    ? 'text-blue-600 dark:text-blue-400 animate-pulse'
                    : autoState?.phase === 'error'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                }`}
              />
              <span className="font-semibold text-[var(--wb-text)]">
                Autonomous Firmware Engine
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span
                className={`font-mono text-[11px] font-semibold uppercase ${
                  autoState?.phase === 'downloading' ||
                  autoState?.phase === 'scanning_local' ||
                  autoState?.phase === 'checking_apple'
                    ? 'text-blue-700 dark:text-blue-400'
                    : autoState?.phase === 'error'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {autoState?.phase === 'scanning_local'
                  ? 'SCANNING FINDER & CONFIGURATOR'
                  : autoState?.phase === 'checking_apple'
                    ? 'CHECKING SIGNED APPLE SERVERS'
                    : autoState?.phase === 'downloading'
                      ? `BACKGROUND DOWNLOAD (${autoState.downloadProgress}%)`
                      : autoState?.phase === 'ready'
                        ? 'AUTO-MATCHED & READY'
                        : autoState?.phase === 'error'
                          ? 'OFFLINE / RETRY AVAILABLE'
                          : 'ACTIVE MONITORING'}
              </span>
              {activeDevice && (
                <>
                  <span className="text-[var(--wb-border-strong)]">·</span>
                  <span className="font-mono text-[11px] text-[var(--wb-text-secondary)]">
                    Target: {activeDevice.chipFamily ?? activeDevice.productType} ({activeDevice.requiredFirmwareKind === 'ibridge' ? 'iBridgeOS' : 'UniversalMac'})
                  </span>
                </>
              )}
            </div>
            <p className="font-mono text-[11px] text-[var(--wb-text-secondary)] truncate">
              {autoState?.message ||
                (activeDevice?.recommendedIpsw
                  ? `Auto-selected ${activeDevice.recommendedIpsw} for ${activeDevice.modelName}.`
                  : 'Connect a MacBook or enter DFU to automatically pull local caches and fetch the latest authentic signed Apple IPSW.')}
            </p>
          </div>

          {onUpdateAutoSetting && (
            <div className="flex flex-wrap items-center gap-4 text-xs shrink-0">
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]">
                <input
                  type="checkbox"
                  checked={effectiveSettings.autoPullSystemIpsw !== false}
                  onChange={(e) => void onUpdateAutoSetting('autoPullSystemIpsw', e.target.checked)}
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-blue-600"
                />
                <span>Auto-Pull Local</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]">
                <input
                  type="checkbox"
                  checked={effectiveSettings.autoDownloadMissingIpsw !== false}
                  onChange={(e) => void onUpdateAutoSetting('autoDownloadMissingIpsw', e.target.checked)}
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-blue-600"
                />
                <span>Auto-Download Missing</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]">
                <input
                  type="checkbox"
                  checked={effectiveSettings.autoUpdateFirmware !== false}
                  onChange={(e) => void onUpdateAutoSetting('autoUpdateFirmware', e.target.checked)}
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-blue-600"
                />
                <span>Auto-Pull Newer Signed</span>
              </label>
            </div>
          )}
        </div>

        {autoState?.phase === 'downloading' && (
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded bg-[var(--wb-surface-alt)] overflow-hidden">
              <div
                className="h-full bg-blue-600 dark:bg-blue-500 animate-bar-sheen transition-all duration-300"
                style={{ width: `${Math.max(4, autoState.downloadProgress)}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Dual Architecture Readiness Strip: T2 iBridgeOS vs Apple Silicon UniversalMac */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <Cpu className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">Apple T2 / iBridgeOS (0x8012)</span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className={latestIbridge ? 'font-mono font-semibold text-emerald-700 dark:text-emerald-400' : 'font-mono font-semibold text-amber-700 dark:text-amber-400'}>
                {latestIbridge ? 'CACHED' : 'MISSING'}
              </span>
            </div>
            <div className="mt-1.5 font-mono text-xs text-[var(--wb-text-secondary)] truncate">
              {latestIbridge
                ? `${latestIbridge.filename} (v${latestIbridge.version} · ${latestIbridge.buildId})`
                : 'No iBridge IPSW cached yet — auto-fetches when a T2 Mac connects'}
            </div>
          </div>
          <button
            type="button"
            disabled={isCheckingUpdates}
            onClick={() => void onCheckUpdates('iBridge2,14')}
            className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            Check Apple API
          </button>
        </div>

        <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">Apple Silicon UniversalMac (M1–M4)</span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className={latestUniversal ? 'font-mono font-semibold text-emerald-700 dark:text-emerald-400' : 'font-mono font-semibold text-amber-700 dark:text-amber-400'}>
                {latestUniversal ? 'CACHED' : 'MISSING'}
              </span>
            </div>
            <div className="mt-1.5 font-mono text-xs text-[var(--wb-text-secondary)] truncate">
              {latestUniversal
                ? `${latestUniversal.filename} (v${latestUniversal.version} · ${latestUniversal.buildId})`
                : 'No UniversalMac IPSW cached yet — scan MacBook or fetch latest macOS'}
            </div>
          </div>
          <button
            type="button"
            disabled={isCheckingUpdates}
            onClick={() => void onCheckUpdates(activeDevice?.requiredFirmwareKind === 'universal_mac' ? activeDevice.productType : 'MacBookAir10,1')}
            className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            Check Apple API
          </button>
        </div>
      </div>

      {/* Apple API Update Banner (when remote latest was checked) */}
      {ipswStatus?.remoteLatest && (
        <section className="rounded-lg border border-blue-600/35 bg-blue-600/8 dark:border-blue-500/40 dark:bg-blue-500/10 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <CloudDownload className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">
                Latest Signed Apple Firmware ({ipswStatus.remoteLatest.identifier})
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono font-medium text-blue-700 dark:text-blue-300">
                v{ipswStatus.remoteLatest.version} ({ipswStatus.remoteLatest.buildId})
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono text-[var(--wb-text-secondary)] tabular-nums">
                {formatBytes(ipswStatus.remoteLatest.sizeBytes)}
              </span>
            </div>
            <div className="font-mono text-[11px] text-[var(--wb-text-secondary)]">
              Status:{' '}
              <span className={ipswStatus.updateStatus === 'up_to_date' ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-amber-700 dark:text-amber-300 font-semibold'}>
                {ipswStatus.updateStatus.replace(/_/g, ' ').toUpperCase()}
              </span>{' '}
              · SHA-1: {ipswStatus.remoteLatest.sha1 || 'Verified on download'}
            </div>
          </div>

          <button
            type="button"
            disabled={isDownloading}
            onClick={() => void onDownloadLatest()}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <CloudDownload className="h-4 w-4" />
            <span>
              {isDownloading
                ? `Downloading (${activeJob?.progressPercent ?? 0}%)...`
                : 'Download & Cache Offline'}
            </span>
          </button>
        </section>
      )}

      {/* Active Download Progress Bar */}
      {isDownloading && activeJob && (
        <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[var(--wb-text)]">{activeJob.stage}</span>
            <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums">{activeJob.progressPercent}%</span>
          </div>
          <div className="h-1.5 w-full rounded bg-[var(--wb-surface-alt)] overflow-hidden">
            <div
              className="h-full bg-blue-600 dark:bg-blue-500 animate-bar-sheen transition-all duration-300"
              style={{ width: `${activeJob.progressPercent}%` }}
            />
          </div>
          {activeJob.logs.length > 0 && (
            <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
              {activeJob.logs[activeJob.logs.length - 1]}
            </div>
          )}
        </div>
      )}

      {/* Cached IPSW Repository Table */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `All Cached (${cachedFiles.length})` },
                { id: 'ibridge', label: `iBridgeOS T2 (${cachedFiles.filter((f) => getKind(f) === 'ibridge').length})` },
                { id: 'universal_mac', label: `UniversalMac (${cachedFiles.filter((f) => getKind(f) === 'universal_mac').length})` },
                { id: 'ios', label: `iOS (${cachedFiles.filter((f) => getKind(f) === 'ios').length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setKindFilter(tab.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  kindFilter === tab.id
                    ? 'bg-[var(--wb-elevated)] text-[var(--wb-text)] border border-[var(--wb-border-strong)]'
                    : 'text-[var(--wb-text-secondary)] border border-transparent hover:bg-[var(--wb-surface-alt)] hover:text-[var(--wb-text)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--wb-text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter filename, build, version..."
              className="w-full rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {filteredCached.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <HardDrive className="mx-auto h-7 w-7 text-[var(--wb-text-muted)]" />
            <div className="text-sm font-medium text-[var(--wb-text)]">
              No matching IPSW archives in ./ipsw_cache
            </div>
            <p className="text-xs text-[var(--wb-text-secondary)] max-w-md mx-auto">
              Scan your MacBook to auto-pull Apple Configurator / Finder IPSW files, check Apple API above, or drop a local .ipsw archive below.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[11px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Firmware Archive</th>
                  <th className="px-4 py-2.5 font-medium">Class</th>
                  <th className="px-4 py-2.5 font-medium">Version / Build</th>
                  <th className="px-4 py-2.5 font-medium">Size</th>
                  <th className="px-4 py-2.5 font-medium">Source</th>
                  <th className="px-5 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--wb-border)]">
                {filteredCached.map((file) => {
                  const kind = getKind(file);
                  const isSelected = selectedIpsw === file.filename;
                  return (
                    <tr
                      key={file.filename}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-blue-600/8 dark:bg-blue-500/10'
                          : 'hover:bg-[var(--wb-surface-alt)]'
                      }`}
                    >
                      <td className="px-5 py-3">
                        <div className="font-mono text-xs font-medium text-[var(--wb-text)]">
                          {file.filename}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-muted)]">
                          {file.verified ? 'SHA-1 Verified' : 'Local Archive'} · {formatDateShort(file.downloadedAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <span
                          className={
                            kind === 'ibridge'
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : kind === 'universal_mac'
                                ? 'text-blue-700 dark:text-blue-400 font-medium'
                                : 'text-[var(--wb-text-secondary)]'
                          }
                        >
                          {kind === 'ibridge'
                            ? 'iBridgeOS (T2)'
                            : kind === 'universal_mac'
                              ? 'UniversalMac'
                              : kind.toUpperCase()}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[var(--wb-text)] whitespace-nowrap tabular-nums">
                        v{file.version} <span className="text-[var(--wb-text-muted)]">({file.buildId})</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[var(--wb-text-secondary)] whitespace-nowrap tabular-nums">
                        {formatBytes(file.sizeBytes)}
                      </td>
                      <td className="px-4 py-3 text-[var(--wb-text-secondary)] max-w-[200px] truncate">
                        {file.source ?? 'Local Cache'}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectIpsw(file.filename);
                              onNavigate('dfu-restore');
                            }}
                            className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                              isSelected
                                ? 'bg-emerald-500/15 border border-emerald-600/40 text-emerald-800 dark:border-emerald-500/40 dark:text-emerald-300'
                                : 'bg-blue-600 text-white hover:bg-blue-500'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'Use for DFU'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteIpsw(file.filename)}
                            className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-muted)] hover:border-red-500/50 hover:text-red-600 dark:hover:text-red-400"
                            title="Remove from local cache"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Bottom Split: Whole-MacBook Discovered System IPSWs & Manual Import / API Query */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Whole-MacBook System Firmware Discovery */}
        <section className="lg:col-span-7 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--wb-text)]">
                MacBook Hard-Drive Firmware Discovery
              </h3>
              <p className="mt-0.5 text-xs text-[var(--wb-text-secondary)]">
                Silently scans Finder Software Updates, MobileSync, and Spotlight (<span className="font-mono text-[var(--wb-text)]">mdfind</span>) with zero macOS folder popups. Apple Configurator &amp; Downloads auto-scan silently once optional Full Disk Access is enabled.
              </p>
            </div>
            {uncachedDiscovered.length > 0 && (
              <button
                type="button"
                disabled={isPullingSystem}
                onClick={() => void onPullSystemIpsw(undefined, 'link')}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>
                  {isPullingSystem ? 'Linking...' : `Auto-Link All (${uncachedDiscovered.length})`}
                </span>
              </button>
            )}
          </div>

          {/* Monitored Folders */}
          <div className="space-y-1.5">
            {(systemScan?.folders ?? []).map((folder) => (
              <div
                key={folder.id}
                className="flex items-center justify-between gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[var(--wb-text)]">{folder.label}</div>
                  <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">{folder.path}</div>
                </div>
                <div className="font-mono text-xs whitespace-nowrap shrink-0 tabular-nums">
                  {folder.error ? (
                    <span
                      title={folder.error}
                      className={
                        folder.error.startsWith('Skipped')
                          ? 'text-[var(--wb-text-muted)]'
                          : 'text-amber-700 dark:text-amber-400'
                      }
                    >
                      {folder.error.startsWith('Skipped') ? 'Optional (FDA)' : 'No Access'}
                    </span>
                  ) : !folder.exists ? (
                    <span className="text-[var(--wb-text-muted)]">Not Present</span>
                  ) : (
                    <span className={folder.foundCount > 0 ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-[var(--wb-text-muted)]'}>
                      {folder.foundCount} IPSW
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Discovered Files List */}
          {discoveredFiles.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                Discovered on Disk ({discoveredFiles.length})
              </div>
              <div className="max-h-44 overflow-auto divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
                {discoveredFiles.map((item) => (
                  <div key={item.sourcePath} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--wb-text)] truncate">{item.filename}</div>
                      <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                        {item.source} · {formatBytes(item.sizeBytes)}
                      </div>
                    </div>
                    {item.alreadyInCache ? (
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Cached</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={isPullingSystem}
                        onClick={() => void onPullSystemIpsw([item.sourcePath], 'link')}
                        className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                      >
                        Pull to Cache
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add Custom Folder */}
          <form onSubmit={(e) => void handleAddFolder(e)} className="flex items-center gap-2 pt-1">
            <input
              type="text"
              value={customFolderDraft}
              onChange={(e) => setCustomFolderDraft(e.target.value)}
              placeholder="Add custom Mac folder path (e.g. /Volumes/RepairDrive/IPSWs)"
              className="flex-1 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-3 py-2 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingFolder || !customFolderDraft.trim()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
            >
              <FolderPlus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>Add Folder</span>
            </button>
          </form>
        </section>

        {/* Right Column: Manual Apple API Lookup & Drag-and-Drop Import */}
        <section className="lg:col-span-5 space-y-4">
          <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--wb-text)]">
              Query Apple Signed Catalog (api.ipsw.me)
            </h3>
            <p className="text-xs text-[var(--wb-text-secondary)]">
              Look up any Apple identifier directly (e.g. <span className="font-mono text-[var(--wb-text)]">MacBookAir10,1</span>, <span className="font-mono text-[var(--wb-text)]">Mac15,6</span>, <span className="font-mono text-[var(--wb-text)]">iBridge2,14</span>).
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (lookupIdentifier.trim()) {
                  void onCheckUpdates(lookupIdentifier.trim());
                }
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={lookupIdentifier}
                onChange={(e) => setLookupIdentifier(e.target.value)}
                placeholder={activeDevice?.productType ?? 'MacBookAir10,1 or iBridge2,14'}
                className="flex-1 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-3 py-2 font-mono text-xs text-[var(--wb-text)] placeholder:text-[var(--wb-text-muted)] focus:border-blue-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={isCheckingUpdates || !lookupIdentifier.trim()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isCheckingUpdates ? 'animate-spin' : ''}`} />
                <span>Lookup</span>
              </button>
            </form>
          </div>

          {/* Drag-and-Drop IPSW Importer */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f && f.name.toLowerCase().endsWith('.ipsw')) {
                void handleFileUpload(f);
              }
            }}
            className={`rounded-lg border border-dashed p-6 text-center transition-colors ${
              isDragging
                ? 'border-blue-600 dark:border-blue-500 bg-blue-600/10'
                : 'border-[var(--wb-border-strong)] bg-[var(--wb-surface)] hover:border-blue-500/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".ipsw"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileUpload(f);
                e.target.value = '';
              }}
            />
            <Upload className="mx-auto h-6 w-6 text-[var(--wb-text-muted)]" />
            <div className="mt-2 text-xs font-semibold text-[var(--wb-text)]">
              {uploading ? 'Importing IPSW into ./ipsw_cache...' : 'Drop Offline .ipsw Archive Here'}
            </div>
            <p className="mt-1 text-[11px] text-[var(--wb-text-secondary)]">
              Computes SHA-1 hash and reads BuildManifest.plist automatically.
            </p>
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 transition-colors"
            >
              Browse Local .ipsw File
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
