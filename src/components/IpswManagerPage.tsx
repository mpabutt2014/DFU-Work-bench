import { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Cpu,
  FolderArchive,
  FolderPlus,
  FolderSearch,
  HardDrive,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatBytes, formatDateShort } from '../data/dfuPorts';
import type {
  ConnectedDevice,
  FirmwareKind,
  IpswStatusResponse,
  RestoreJobState,
  SystemIpswScanResponse,
  WorkbenchSettings,
} from '../types';

interface IpswManagerPageProps {
  bridgeConnected: boolean;
  activeDevice: ConnectedDevice | null;
  ipswStatus: IpswStatusResponse | null;
  systemScan: SystemIpswScanResponse | null;
  settings: WorkbenchSettings;
  selectedIpswFilename: string | null;
  isCheckingOnline: boolean;
  isScanningMac: boolean;
  isAnalyzingMac: boolean;
  isPullingSystem: boolean;
  isAutoResolving: boolean;
  isUploading: boolean;
  activeJob: RestoreJobState | null;
  onSelectIpsw: (filename: string) => void;
  onCheckAppleServers: (identifier?: string) => void;
  onAutoResolveIpsw: (identifier?: string) => void;
  onAnalyzeWholeMac: () => void;
  onDownloadLatest: (purgeOld: boolean) => void;
  onUploadIpsw: (file: File) => void;
  onDeleteIpsw: (filename: string) => void;
  onScanMacDrive: () => void;
  onPullSystemIpsws: (sourcePaths?: string[], mode?: 'link' | 'copy') => void;
  onUpdateScanSettings: (patch: Partial<WorkbenchSettings>) => Promise<void>;
}

function renderFirmwareKindLabel(kind?: FirmwareKind) {
  if (kind === 'ibridge') {
    return { label: 'iBridgeOS (T2)', cls: 'text-[#F59E0B] font-semibold' };
  }
  if (kind === 'universal_mac') {
    return { label: 'UniversalMac (M1–M4)', cls: 'text-[#60A5FA] font-semibold' };
  }
  if (kind === 'ios') {
    return { label: 'iOS / iPadOS', cls: 'text-[#94A3B8]' };
  }
  return { label: 'Apple IPSW', cls: 'text-[#94A3B8]' };
}

export function IpswManagerPage({
  bridgeConnected,
  activeDevice,
  ipswStatus,
  systemScan,
  settings,
  selectedIpswFilename,
  isCheckingOnline,
  isScanningMac,
  isAnalyzingMac,
  isPullingSystem,
  isAutoResolving,
  isUploading,
  activeJob,
  onSelectIpsw,
  onCheckAppleServers,
  onAutoResolveIpsw,
  onAnalyzeWholeMac,
  onDownloadLatest,
  onUploadIpsw,
  onDeleteIpsw,
  onScanMacDrive,
  onPullSystemIpsws,
  onUpdateScanSettings,
}: IpswManagerPageProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [lookupIdentifier, setLookupIdentifier] = useState('');
  const [customFolderInput, setCustomFolderInput] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [purgeOldBuilds, setPurgeOldBuilds] = useState(true);

  const effectiveIdentifier =
    lookupIdentifier.trim() ||
    activeDevice?.fallbackApiIdentifier ||
    activeDevice?.productType ||
    'MacBookAir10,1';

  const cachedFiles = ipswStatus?.files ?? [];
  const discoveredFiles = systemScan?.discovered ?? [];
  const folders = systemScan?.folders ?? [];
  const remoteLatest = ipswStatus?.remoteLatest ?? null;
  const updateStatus = ipswStatus?.updateStatus ?? 'no_local_cache';

  const filteredCached = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cachedFiles;
    return cachedFiles.filter(
      (f) =>
        f.filename.toLowerCase().includes(q) ||
        f.identifier.toLowerCase().includes(q) ||
        f.version.toLowerCase().includes(q) ||
        f.buildId.toLowerCase().includes(q) ||
        (f.source || '').toLowerCase().includes(q)
    );
  }, [cachedFiles, searchQuery]);

  const filteredDiscovered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return discoveredFiles;
    return discoveredFiles.filter(
      (f) =>
        f.filename.toLowerCase().includes(q) ||
        f.identifier.toLowerCase().includes(q) ||
        f.version.toLowerCase().includes(q) ||
        f.buildId.toLowerCase().includes(q) ||
        (f.source || '').toLowerCase().includes(q)
    );
  }, [discoveredFiles, searchQuery]);

  const unpulledCount = discoveredFiles.filter((f) => !f.alreadyInCache).length;

  const handleAddCustomFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customFolderInput.trim();
    if (!trimmed) return;
    const next = Array.from(new Set([...settings.customFolders, trimmed]));
    await onUpdateScanSettings({ customFolders: next });
    setCustomFolderInput('');
    onScanMacDrive();
  };

  const handleRemoveCustomFolder = async (folderPath: string) => {
    const next = settings.customFolders.filter((p) => p !== folderPath);
    await onUpdateScanSettings({ customFolders: next });
    onScanMacDrive();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped && dropped.name.toLowerCase().endsWith('.ipsw')) {
      onUploadIpsw(dropped);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header & Global Firmware Search */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-[#F1F5F9] tracking-tight">
            Local IPSW Firmware Manager
          </h1>
          <p className="text-xs text-[#94A3B8] mt-1">
            Automatically discovers existing Finder &amp; Apple Configurator firmware on your Mac hard drive, pulls them into local cache, and downloads from Apple API if missing.
          </p>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search IPSW by model, version, build, folder..."
            className="w-full pl-8 pr-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#131922] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
          />
        </div>
      </div>

      {/* Download Progress Strip (when downloading from Apple CDN) */}
      {activeJob && activeJob.mode === 'download' && (
        <section className="bg-[#131922] border border-[#3B82F6]/40 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="text-[#93C5FD] font-semibold">
              ● {activeJob.stage} ({activeJob.ecid})
            </span>
            <span className="text-[#F1F5F9] tabular-nums">{activeJob.progressPercent}%</span>
          </div>
          <div className="w-full h-1.5 bg-[#0A0E14] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#3B82F6] transition-all duration-300"
              style={{ width: `${Math.max(3, activeJob.progressPercent)}%` }}
            />
          </div>
          {activeJob.logs.length > 0 && (
            <p className="text-xs font-mono text-[#94A3B8] truncate">
              {activeJob.logs[activeJob.logs.length - 1]}
            </p>
          )}
        </section>
      )}

      {/* SECTION 1: Automatic Apple API Resolver & Online Catalog Check */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Automatic Firmware Resolution (Local Drive → Apple API)
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Checks <span className="font-mono text-[#CBD5E1]">./ipsw_cache/</span> first, then pulls from macOS Finder / Apple Configurator folders, and automatically downloads from Apple if not present locally.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={lookupIdentifier}
              onChange={(e) => setLookupIdentifier(e.target.value)}
              placeholder={
                activeDevice?.fallbackApiIdentifier ||
                activeDevice?.productType ||
                'iBridge2,1 / MacBookAir10,1'
              }
              aria-label="Target Apple ProductType identifier"
              className="w-44 px-3 py-2 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded-md focus:outline-none focus:border-[#3B82F6]"
            />
            <button
              type="button"
              onClick={() => onCheckAppleServers(effectiveIdentifier)}
              disabled={!bridgeConnected || isCheckingOnline}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isCheckingOnline ? 'animate-spin' : ''}`} />
              {isCheckingOnline ? 'Checking...' : 'Check Apple API'}
            </button>
            <button
              type="button"
              onClick={() => onAutoResolveIpsw(effectiveIdentifier)}
              disabled={!bridgeConnected || isAutoResolving}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <CloudDownload className="w-3.5 h-3.5" />
              {isAutoResolving ? 'Resolving...' : 'Auto-Resolve & Fetch'}
            </button>
          </div>
        </div>

        {/* Remote Update Banner */}
        {remoteLatest && updateStatus === 'update_available' && (
          <div className="p-4 bg-[#0A0E14] border border-[#F59E0B]/40 rounded-md flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#F1F5F9]">
                ▲ Newer Signed Apple Firmware Available: v{remoteLatest.version} (Build {remoteLatest.buildId})
              </p>
              <p className="text-xs font-mono text-[#94A3B8] tabular-nums">
                {remoteLatest.identifier} · {formatBytes(remoteLatest.sizeBytes)} · SHA1 {remoteLatest.sha1.slice(0, 12)}...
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
                Purge old build
              </label>
              <button
                type="button"
                onClick={() => onDownloadLatest(purgeOldBuilds)}
                disabled={!bridgeConnected}
                className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] rounded-md whitespace-nowrap shrink-0"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                Download to Cache
              </button>
            </div>
          </div>
        )}

        {ipswStatus?.onlineError && (
          <p className="text-xs font-mono text-[#F59E0B]">
            Apple API notice: {ipswStatus.onlineError}
          </p>
        )}
      </section>

      {/* SECTION 2: Whole-MacBook Firmware Analyzer (iBridgeOS & UniversalMac Auto-Cache) */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[#F1F5F9] flex items-center gap-2">
              <FolderSearch className="w-4 h-4 text-[#10B981]" />
              Whole-MacBook Firmware Analyzer (iBridgeOS &amp; UniversalMac)
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Searches your entire MacBook (Spotlight, Apple Configurator, Finder Software Updates, Downloads, Desktop, and custom folders) for all <span className="font-mono text-[#F59E0B]">iBridgeOS</span> and <span className="font-mono text-[#60A5FA]">UniversalMac</span> restore versions and stores them in <span className="font-mono text-[#CBD5E1]">./ipsw_cache/</span> for instant DFU auto-selection.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onAnalyzeWholeMac}
              disabled={!bridgeConnected || isAnalyzingMac}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#10B981] hover:bg-[#059669] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <FolderSearch className={`w-3.5 h-3.5 ${isAnalyzingMac ? 'animate-pulse' : ''}`} />
              {isAnalyzingMac
                ? 'Analyzing Whole MacBook...'
                : 'Analyze Whole MacBook & Cache All'}
            </button>

            <button
              type="button"
              onClick={onScanMacDrive}
              disabled={!bridgeConnected || isScanningMac || isAnalyzingMac}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isScanningMac ? 'animate-spin' : ''}`} />
              {isScanningMac ? 'Scanning...' : 'Scan Only'}
            </button>

            {unpulledCount > 0 && (
              <button
                type="button"
                onClick={() => onPullSystemIpsws(undefined, 'link')}
                disabled={!bridgeConnected || isPullingSystem}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                <HardDrive className="w-3.5 h-3.5 text-[#10B981]" />
                {isPullingSystem ? 'Pulling...' : `Cache ${unpulledCount} New`}
              </button>
            )}
          </div>
        </div>

        {/* Auto-Selection Readiness Strip: iBridgeOS (T2) vs UniversalMac (M1-M4) */}
        <div className="px-6 py-3.5 bg-[#0A0E14] border-b border-[#1E293B] grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="flex items-start justify-between gap-3 pr-2 md:border-r border-[#1E293B]">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 text-xs font-mono">
                <Cpu className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span className="font-semibold text-[#F59E0B]">Apple T2 (iBridgeOS)</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#CBD5E1] tabular-nums">
                  {ipswStatus?.ibridgeCount ?? 0} cached
                </span>
              </div>
              <p className="text-[11px] font-mono text-[#94A3B8] truncate">
                {ipswStatus?.latestIbridge
                  ? `Auto-selects: ${ipswStatus.latestIbridge.filename} (v${ipswStatus.latestIbridge.version})`
                  : 'No iBridgeOS .ipsw cached — click Analyze Whole MacBook or Auto-Resolve'}
              </p>
            </div>
            <span
              className={`text-[11px] font-mono whitespace-nowrap shrink-0 ${
                ipswStatus?.latestIbridge ? 'text-[#10B981]' : 'text-[#64748B]'
              }`}
            >
              {ipswStatus?.latestIbridge ? '● Ready' : '○ Missing'}
            </span>
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 text-xs font-mono">
                <Cpu className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                <span className="font-semibold text-[#60A5FA]">Apple Silicon M1–M4 (UniversalMac)</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#CBD5E1] tabular-nums">
                  {ipswStatus?.universalMacCount ?? 0} cached
                </span>
              </div>
              <p className="text-[11px] font-mono text-[#94A3B8] truncate">
                {ipswStatus?.latestUniversalMac
                  ? `Auto-selects: ${ipswStatus.latestUniversalMac.filename} (v${ipswStatus.latestUniversalMac.version})`
                  : 'No UniversalMac .ipsw cached — click Analyze Whole MacBook or Auto-Resolve'}
              </p>
            </div>
            <span
              className={`text-[11px] font-mono whitespace-nowrap shrink-0 ${
                ipswStatus?.latestUniversalMac ? 'text-[#10B981]' : 'text-[#64748B]'
              }`}
            >
              {ipswStatus?.latestUniversalMac ? '● Ready' : '○ Missing'}
            </span>
          </div>
        </div>

        {/* Automation Toggles + Custom Mac Folder Input */}
        <div className="px-6 py-3.5 bg-[#0F141C] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-5 text-xs text-[#CBD5E1]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoPullSystemIpsw}
                onChange={(e) => onUpdateScanSettings({ autoPullSystemIpsw: e.target.checked })}
                disabled={!bridgeConnected}
                className="accent-[#3B82F6]"
              />
              Auto-pull Finder &amp; Configurator IPSWs on launch
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoDownloadMissingIpsw}
                onChange={(e) =>
                  onUpdateScanSettings({ autoDownloadMissingIpsw: e.target.checked })
                }
                disabled={!bridgeConnected}
                className="accent-[#3B82F6]"
              />
              Auto-download from Apple API if missing locally
            </label>
          </div>

          <form onSubmit={handleAddCustomFolder} className="flex items-center gap-2 w-full md:w-auto">
            <input
              type="text"
              value={customFolderInput}
              onChange={(e) => setCustomFolderInput(e.target.value)}
              placeholder="Add custom Mac folder (e.g. ~/Desktop/IPSW or /Volumes/SSD)"
              className="flex-1 md:w-72 px-3 py-1.5 text-xs font-mono text-[#F1F5F9] bg-[#0A0E14] border border-[#1E293B] rounded focus:outline-none focus:border-[#3B82F6]"
            />
            <button
              type="submit"
              disabled={!bridgeConnected || !customFolderInput.trim()}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded whitespace-nowrap shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              Add Folder
            </button>
          </form>
        </div>

        {/* Monitored macOS Folders Grid */}
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {folders.length === 0 ? (
            <p className="col-span-full text-xs text-[#64748B]">
              Connect the local macOS bridge to scan Apple Configurator and Finder firmware directories.
            </p>
          ) : (
            folders.map((folder) => {
              const isCustom = folder.id.startsWith('custom_');
              return (
                <div
                  key={folder.id}
                  className="p-3.5 bg-[#0A0E14] border border-[#1E293B] rounded-md space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#E2E8F0] truncate">
                      {folder.label}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-[11px] font-mono tabular-nums ${
                          folder.error
                            ? 'text-[#F59E0B]'
                            : folder.foundCount > 0
                            ? 'text-[#10B981]'
                            : 'text-[#64748B]'
                        }`}
                      >
                        {folder.error
                          ? 'Permission Needed'
                          : !folder.exists
                          ? 'Not Created Yet'
                          : `${folder.foundCount} IPSW`}
                      </span>
                      {isCustom && (
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomFolder(folder.path)}
                          className="text-[#64748B] hover:text-[#EF4444]"
                          title="Remove custom folder"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] font-mono text-[#64748B] truncate" title={folder.path}>
                    {folder.path}
                  </p>
                  {folder.error && (
                    <p className="text-[11px] text-[#F59E0B] leading-snug">{folder.error}</p>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Discovered System IPSWs Ready to Pull */}
        {filteredDiscovered.length > 0 && (
          <div className="border-t border-[#1E293B] divide-y divide-[#1E293B]/70">
            <div className="px-6 py-2.5 bg-[#0F141C] flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#CBD5E1]">
              <span>Found Across MacBook ({filteredDiscovered.length})</span>
              {systemScan?.summary && (
                <span className="font-mono text-[11px] font-normal text-[#94A3B8] tabular-nums">
                  {systemScan.summary.ibridgeCount} iBridgeOS · {systemScan.summary.universalMacCount}{' '}
                  UniversalMac
                  {systemScan.summary.spotlightExtraCount > 0
                    ? ` · ${systemScan.summary.spotlightExtraCount} via Spotlight/Drive`
                    : ''}
                </span>
              )}
            </div>
            {filteredDiscovered.map((item) => {
              const kindInfo = renderFirmwareKindLabel(item.firmwareKind);
              return (
                <div
                  key={item.sourcePath}
                  className="px-6 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className={kindInfo.cls}>{kindInfo.label}</span>
                      <span className="text-[#475569]">·</span>
                      <span className="font-semibold text-[#F1F5F9] truncate">{item.filename}</span>
                    </div>
                    <p className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
                      v{item.version} ({item.buildId}) · {formatBytes(item.sizeBytes)} · {item.source}
                    </p>
                  </div>
                  {item.alreadyInCache ? (
                    <span className="text-xs font-mono text-[#10B981] whitespace-nowrap">
                      ● Cached
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPullSystemIpsws([item.sourcePath], 'link')}
                      disabled={isPullingSystem}
                      className="px-3 py-1.5 text-xs font-medium text-[#F1F5F9] bg-[#1E293B] hover:bg-[#2A374C] rounded whitespace-nowrap shrink-0"
                    >
                      Pull Into Cache
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION 3: Workbench Local Cache (./ipsw_cache/) + Drag-Drop Import */}
      <section className="bg-[#131922] border border-[#1E293B] rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Workbench Offline Firmware Cache (<span className="font-mono">./ipsw_cache/</span>)
            </h2>
            <p className="text-xs font-mono text-[#94A3B8] mt-0.5 tabular-nums">
              {filteredCached.length} cached archives · Ready for 100% offline Revive &amp; Restore
            </p>
          </div>
          <span className="text-xs font-mono text-[#10B981]">
            {filteredCached.length > 0 ? '● Offline Storage Ready' : '○ Empty Cache'}
          </span>
        </div>

        <div className="divide-y divide-[#1E293B]/80">
          {filteredCached.length === 0 ? (
            <div className="px-6 py-10 text-center space-y-2">
              <FolderArchive className="w-6 h-6 text-[#64748B] mx-auto" />
              <p className="text-xs font-medium text-[#CBD5E1]">
                {cachedFiles.length === 0
                  ? 'No .ipsw files inside ./ipsw_cache/ yet'
                  : 'No cached IPSW files match your search filter'}
              </p>
              <p className="text-xs text-[#94A3B8]">
                Pull existing files from Finder / Apple Configurator above, click Auto-Resolve to fetch from Apple, or drop an .ipsw file below.
              </p>
            </div>
          ) : (
            filteredCached.map((item) => {
              const isSelected = selectedIpswFilename === item.filename;
              const kindInfo = renderFirmwareKindLabel(item.firmwareKind);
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
                  className={`px-6 py-4 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                    isSelected ? 'bg-[#3B82F6]/10' : 'hover:bg-[#0F141C]'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CheckCircle2
                        className={`w-4 h-4 shrink-0 ${
                          isSelected ? 'text-[#3B82F6]' : 'text-[#475569]'
                        }`}
                      />
                      <span className={`text-xs font-mono ${kindInfo.cls}`}>
                        {kindInfo.label}
                      </span>
                      <span className="text-[#475569]">·</span>
                      <span className="text-xs font-mono font-semibold text-[#F1F5F9] truncate">
                        {item.filename}
                      </span>
                    </div>
                    <div className="pl-6 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono text-[#94A3B8] tabular-nums">
                      <span className="text-[#CBD5E1]">
                        v{item.version} ({item.buildId})
                      </span>
                      <span className="text-[#475569]">·</span>
                      <span>{formatBytes(item.sizeBytes)}</span>
                      <span className="text-[#475569]">·</span>
                      <span>{item.identifier}</span>
                      {item.source && (
                        <>
                          <span className="text-[#475569]">·</span>
                          <span>{item.source}</span>
                        </>
                      )}
                      <span className="text-[#475569]">·</span>
                      <span className={item.verified ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                        {item.verified ? (
                          <span className="inline-flex items-center gap-1">
                            <ShieldCheck className="w-3 h-3" />
                            Verified
                          </span>
                        ) : (
                          'Unverified'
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
                    title="Delete from local cache"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Drag-Drop Import Footer */}
        <div className="px-6 py-4 border-t border-[#1E293B]">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`px-4 py-4 border border-dashed rounded-md flex flex-wrap items-center justify-between gap-3 transition-colors ${
              dragActive
                ? 'border-[#3B82F6] bg-[#3B82F6]/10'
                : 'border-[#334155] bg-[#0A0E14]/60'
            }`}
          >
            <div>
              <p className="text-xs font-medium text-[#E2E8F0]">
                Drag &amp; drop an <span className="font-mono">.ipsw</span> file to import directly into local cache
              </p>
              <p className="text-[11px] font-mono text-[#64748B] mt-0.5">
                {ipswStatus?.cacheDir || './ipsw_cache/'}
              </p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".ipsw"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  onUploadIpsw(f);
                  e.target.value = '';
                }
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!bridgeConnected || isUploading}
              className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#E2E8F0] bg-[#1E293B] hover:bg-[#2A374C] disabled:opacity-45 rounded-md whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              {isUploading ? 'Importing IPSW...' : 'Select .IPSW File'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
