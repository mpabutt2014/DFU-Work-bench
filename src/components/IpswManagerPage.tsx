import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Copy,
  Cpu,
  FolderPlus,
  FolderSearch,
  HardDrive,
  Link2,
  Loader2,
  Lock,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  Sparkles,
  Trash2,
  Upload,
  X,
} from './Icons';
import type {
  ConnectedDevice,
  FirmwareAutoState,
  FirmwareKind,
  IpswCacheEntry,
  IpswSigningStatus,
  IpswStatusResponse,
  RestoreJobState,
  SystemIpswScanResponse,
  WorkbenchPage,
  WorkbenchSettings,
} from '../types';
import { buildFallbackWorkflowProfile, formatBytes, formatDateShort, inferFirmwareKind } from '../data/dfuPorts';
import { GlassWorkbenchIcon } from './GlassIcons';
import { ConfirmDialog } from './ConfirmDialog';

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
  onPinIpsw?: (filename: string, pinned: boolean) => Promise<void>;
  onScanSystem: () => Promise<void>;
  onPullSystemIpsw: (sourcePaths?: string[], mode?: 'link' | 'copy') => Promise<void>;
  onAddCustomFolder: (folderPath: string) => Promise<void>;
  onRemoveCustomFolder?: (folderPath: string) => Promise<void>;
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
  apiBaseUrl?: string;
  authToken?: string | null;
  onNavigate: (page: WorkbenchPage) => void;
}

type KindFilter = 'all' | 'ibridge' | 'universal_mac' | 'ios';

function getKind(entry: IpswCacheEntry): FirmwareKind {
  return entry.firmwareKind ?? inferFirmwareKind(entry.filename, entry.identifier);
}

function formatTargetFirmwareLabel(kind: FirmwareKind | undefined): string {
  if (kind === 'ibridge') return 'iBridgeOS';
  if (kind === 'ios') return 'iOS / iPadOS';
  return 'UniversalMac';
}

function getSafeAppleSiliconApiId(activeDevice: ConnectedDevice | null): string {
  if (activeDevice?.requiredFirmwareKind === 'universal_mac') {
    const pt = (activeDevice.productType || '').trim();
    if (
      pt &&
      pt.toLowerCase() !== 'unknown' &&
      pt !== 'Apple Silicon / T2 Target' &&
      !pt.includes(' ')
    ) {
      return pt;
    }
    if (activeDevice.fallbackApiIdentifier) {
      return activeDevice.fallbackApiIdentifier;
    }
  }
  return 'MacBookAir10,1';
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
  onPinIpsw,
  onScanSystem,
  onPullSystemIpsw,
  onAddCustomFolder,
  onRemoveCustomFolder,
  onAutoResolve,
  onUpdateAutoSetting,
  isCheckingUpdates,
  isScanningSystem,
  isPullingSystem,
  isAutoResolving,
  activeJob,
  apiBaseUrl,
  authToken,
  onNavigate,
}) => {
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [customFolderDraft, setCustomFolderDraft] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [removingFolderPath, setRemovingFolderPath] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Upload progress & validation state
  const [uploading, setUploading] = useState(false);
  const [uploadFilename, setUploadFilename] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadSpeedMbps, setUploadSpeedMbps] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [recentlyUploaded, setRecentlyUploaded] = useState<IpswCacheEntry[]>([]);

  // Delete confirmation dialog
  const [pendingDeleteFile, setPendingDeleteFile] = useState<IpswCacheEntry | null>(null);

  // Pinning & Apple Signing Status
  const [pinningFile, setPinningFile] = useState<string | null>(null);
  const [localPinOverrides, setLocalPinOverrides] = useState<Record<string, boolean>>({});
  const [signingByFile, setSigningByFile] = useState<Record<string, IpswSigningStatus>>({});
  const [checkingSignFile, setCheckingSignFile] = useState<string | null>(null);

  const [lookupIdentifier, setLookupIdentifier] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const signAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      xhrRef.current?.abort();
      signAbortRef.current?.abort();
    };
  }, []);

  // Prune recentlyUploaded entries once parent ipswStatus reflects them
  useEffect(() => {
    const known = new Set((ipswStatus?.files ?? []).map((f) => f.filename));
    if (known.size === 0) return;
    setRecentlyUploaded((prev) => {
      const next = prev.filter((item) => !known.has(item.filename));
      return next.length === prev.length ? prev : next;
    });
  }, [ipswStatus?.files]);

  const workflow = useMemo(
    () => activeDevice?.workflowProfile ?? buildFallbackWorkflowProfile(activeDevice),
    [activeDevice]
  );

  const connectedTargetShortName =
    workflow.profileId === 'intel_t2'
      ? 'T2'
      : workflow.profileId === 'apple_silicon'
        ? 'Apple Silicon'
        : workflow.profileId === 'ios'
          ? 'iOS'
          : 'Target';

  const cachedFiles = useMemo(() => {
    const base = ipswStatus?.files ?? [];
    if (recentlyUploaded.length === 0) return base;
    const seen = new Set(base.map((f) => f.filename));
    const extras = recentlyUploaded.filter((f) => !seen.has(f.filename));
    return [...extras, ...base];
  }, [ipswStatus?.files, recentlyUploaded]);

  const discoveredFiles = systemScan?.discovered ?? [];
  const autoState = firmwareAuto ?? ipswStatus?.firmwareAuto ?? null;
  const effectiveSettings: WorkbenchSettings = ipswStatus?.settings ?? systemScan?.settings ?? {
    customFolders: [],
    autoPullSystemIpsw: true,
    autoDownloadMissingIpsw: true,
    autoUpdateFirmware: true,
    ecidLogMode: 'append',
    pinnedIpswFiles: [],
  };

  const isFilePinned = (file: IpswCacheEntry): boolean => {
    if (file.filename in localPinOverrides) {
      return localPinOverrides[file.filename];
    }
    return Boolean(
      file.pinned || (effectiveSettings.pinnedIpswFiles ?? []).includes(file.filename)
    );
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

  const activeDownloadEntries = useMemo(() => {
    const raw = ipswStatus?.activeDownloads ?? {};
    return Object.entries(raw).map(([key, val]) => {
      const rec = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
      const filename =
        typeof rec.filename === 'string' && rec.filename
          ? rec.filename
          : typeof rec.target === 'string' && rec.target
            ? rec.target
            : key;
      const pctRaw =
        typeof rec.progressPercent === 'number'
          ? rec.progressPercent
          : typeof rec.percent === 'number'
            ? rec.percent
            : typeof rec.progress === 'number'
              ? rec.progress
              : 0;
      const stage =
        typeof rec.stage === 'string'
          ? rec.stage
          : typeof rec.status === 'string'
            ? rec.status
            : 'Downloading from Apple CDN';
      const bytesDownloaded =
        typeof rec.bytesDownloaded === 'number' ? rec.bytesDownloaded : null;
      const totalBytes = typeof rec.totalBytes === 'number' ? rec.totalBytes : null;
      return {
        key,
        filename,
        percent: Number.isFinite(pctRaw) ? Math.min(100, Math.max(0, Math.round(pctRaw))) : 0,
        stage,
        bytesDownloaded,
        totalBytes,
      };
    });
  }, [ipswStatus?.activeDownloads]);

  const isDownloadJobRunning =
    activeJob?.mode === 'download' && activeJob.status === 'running';

  const isDownloading =
    isDownloadJobRunning ||
    autoState?.phase === 'downloading' ||
    activeDownloadEntries.length > 0;

  const downloadDisplayPercent = isDownloadJobRunning
    ? activeJob.progressPercent
    : autoState?.phase === 'downloading'
      ? Math.round(autoState.downloadProgress ?? 0)
      : activeDownloadEntries[0]?.percent ?? 0;

  const buildAuthHeaders = (extra?: Record<string, string>): Record<string, string> => {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  };

  const handleCancelUpload = () => {
    xhrRef.current?.abort();
  };

  const handleFileUpload = async (file: File) => {
    if (uploading) return;
    setUploadError(null);
    setUploadNotice(null);

    if (!file.name.toLowerCase().endsWith('.ipsw')) {
      setUploadError(
        `Rejected "${file.name}" — only Apple .ipsw firmware archives can be imported into ./ipsw_cache.`
      );
      return;
    }

    // Fallback to parent callback if no apiBaseUrl is provided
    if (apiBaseUrl === undefined) {
      setUploading(true);
      setUploadFilename(file.name);
      setUploadProgress(0);
      setUploadSpeedMbps(null);
      try {
        await onUploadIpsw(file);
        setUploadNotice(`Imported ${file.name} into ./ipsw_cache.`);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : `Failed to import ${file.name}.`);
      } finally {
        setUploading(false);
        setUploadProgress(0);
        setUploadSpeedMbps(null);
      }
      return;
    }

    setUploading(true);
    setUploadFilename(file.name);
    setUploadProgress(0);
    setUploadSpeedMbps(null);

    const startTime = performance.now();
    let lastLoaded = 0;
    let lastTime = startTime;

    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;

      xhr.open('POST', `${apiBaseUrl}/api/ipsw/upload`, true);
      if (authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
      }

      xhr.upload.onprogress = (ev) => {
        const now = performance.now();
        if (ev.lengthComputable && ev.total > 0) {
          setUploadProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
        }
        const dtSec = (now - lastTime) / 1000;
        if (dtSec >= 0.25) {
          const deltaBytes = ev.loaded - lastLoaded;
          if (deltaBytes >= 0) {
            setUploadSpeedMbps(deltaBytes / (1024 * 1024) / dtSec);
          }
          lastLoaded = ev.loaded;
          lastTime = now;
        }
      };

      xhr.onload = () => {
        xhrRef.current = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          setUploadProgress(100);
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as {
              entry?: IpswCacheEntry;
            };
            if (parsed.entry && parsed.entry.filename) {
              setRecentlyUploaded((prev) => [
                parsed.entry!,
                ...prev.filter((item) => item.filename !== parsed.entry!.filename),
              ]);
            }
          } catch {
            // ignore JSON parse issues
          }
          setUploadNotice(`Imported ${file.name} into ./ipsw_cache (SHA-1 & SHA-256 verified).`);
          void onScanSystem();
        } else {
          let detail = `Upload failed (HTTP ${xhr.status}).`;
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as { detail?: string };
            if (parsed.detail) detail = parsed.detail;
          } catch {
            // ignore
          }
          setUploadError(detail);
        }
        setUploading(false);
        setUploadSpeedMbps(null);
        resolve();
      };

      xhr.onerror = () => {
        xhrRef.current = null;
        setUploadError(
          `Could not upload "${file.name}" — check that the local macOS bridge is online.`
        );
        setUploading(false);
        setUploadSpeedMbps(null);
        resolve();
      };

      xhr.onabort = () => {
        xhrRef.current = null;
        setUploadError(`Upload of "${file.name}" was canceled.`);
        setUploading(false);
        setUploadProgress(0);
        setUploadSpeedMbps(null);
        resolve();
      };

      const form = new FormData();
      form.append('file', file);
      xhr.send(form);
    });
  };

  const handleTogglePin = async (file: IpswCacheEntry) => {
    const nextPinned = !isFilePinned(file);
    setPinningFile(file.filename);
    try {
      if (onPinIpsw) {
        await onPinIpsw(file.filename, nextPinned);
        setLocalPinOverrides((prev) => ({ ...prev, [file.filename]: nextPinned }));
      } else if (apiBaseUrl !== undefined) {
        const res = await fetch(`${apiBaseUrl}/api/ipsw/pin`, {
          method: 'POST',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ filename: file.filename, pinned: nextPinned }),
        });
        if (res.ok) {
          setLocalPinOverrides((prev) => ({ ...prev, [file.filename]: nextPinned }));
        }
      }
    } finally {
      setPinningFile(null);
    }
  };

  const handleCheckSigning = async (file: IpswCacheEntry) => {
    if (apiBaseUrl === undefined) return;
    signAbortRef.current?.abort();
    const controller = new AbortController();
    signAbortRef.current = controller;
    setCheckingSignFile(file.filename);
    try {
      const qs = new URLSearchParams({ filename: file.filename });
      if (file.identifier && file.identifier !== 'Unknown') {
        qs.set('identifier', file.identifier);
      }
      const res = await fetch(`${apiBaseUrl}/api/ipsw/signing-status?${qs.toString()}`, {
        headers: buildAuthHeaders(),
        signal: controller.signal,
      });
      if (!res.ok) {
        setSigningByFile((prev) => ({
          ...prev,
          [file.filename]: {
            filename: file.filename,
            identifier: file.identifier,
            buildId: file.buildId,
            signed: null,
            status: 'unknown',
            checkedAt: new Date().toISOString(),
            detail: `Apple signing check failed (HTTP ${res.status}).`,
          },
        }));
        return;
      }
      const data = (await res.json()) as IpswSigningStatus;
      setSigningByFile((prev) => ({ ...prev, [file.filename]: data }));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setSigningByFile((prev) => ({
        ...prev,
        [file.filename]: {
          filename: file.filename,
          identifier: file.identifier,
          buildId: file.buildId,
          signed: null,
          status: 'unknown',
          checkedAt: new Date().toISOString(),
          detail: 'Unable to reach local bridge or Apple signing catalog.',
        },
      }));
    } finally {
      if (signAbortRef.current === controller) {
        setCheckingSignFile(null);
      }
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

  const handleRemoveFolder = async (folderPath: string) => {
    if (!onRemoveCustomFolder) return;
    setRemovingFolderPath(folderPath);
    try {
      await onRemoveCustomFolder(folderPath);
    } finally {
      setRemovingFolderPath(null);
    }
  };

  const customFolderSet = useMemo(
    () => new Set(effectiveSettings.customFolders ?? []),
    [effectiveSettings.customFolders]
  );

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
            <FolderSearch className={`h-3.5 w-3.5 text-blue-400 ${isScanningSystem ? 'animate-pulse' : ''}`} />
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
                    ? 'text-blue-400 animate-pulse'
                    : autoState?.phase === 'error'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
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
                    ? 'text-blue-400'
                    : autoState?.phase === 'error'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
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
                    Target: {activeDevice.chipFamily ?? activeDevice.productType} (
                    {formatTargetFirmwareLabel(activeDevice.requiredFirmwareKind)})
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
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-cyan-400"
                />
                <span>Auto-Pull Local</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]">
                <input
                  type="checkbox"
                  checked={effectiveSettings.autoDownloadMissingIpsw !== false}
                  onChange={(e) => void onUpdateAutoSetting('autoDownloadMissingIpsw', e.target.checked)}
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-cyan-400"
                />
                <span>Auto-Download Missing</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]">
                <input
                  type="checkbox"
                  checked={effectiveSettings.autoUpdateFirmware !== false}
                  onChange={(e) => void onUpdateAutoSetting('autoUpdateFirmware', e.target.checked)}
                  className="rounded border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] text-cyan-400"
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
                className="h-full bg-blue-500 animate-bar-sheen transition-all duration-300"
                style={{ width: `${Math.max(4, autoState.downloadProgress)}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Online Catalog Error Banner */}
      {ipswStatus?.onlineError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <span className="font-semibold">Apple Signed Catalog Check Notice: </span>
              <span className="font-mono text-[11px] break-words">{ipswStatus.onlineError}</span>
            </div>
          </div>
          <button
            type="button"
            disabled={isCheckingUpdates}
            onClick={() => void onCheckUpdates(getSafeAppleSiliconApiId(activeDevice))}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-600/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium hover:bg-amber-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3 w-3 ${isCheckingUpdates ? 'animate-spin' : ''}`} />
            <span>Retry Catalog</span>
          </button>
        </div>
      )}

      {/* Dual Architecture Readiness Strip: T2 iBridgeOS vs Apple Silicon UniversalMac */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs">
              <Cpu className="h-4 w-4 text-amber-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">Apple T2 / iBridgeOS (0x8012)</span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className={latestIbridge ? 'font-mono font-semibold text-emerald-400' : 'font-mono font-semibold text-amber-400'}>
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
              <Cpu className="h-4 w-4 text-blue-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">Apple Silicon UniversalMac (M1–M4)</span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className={latestUniversal ? 'font-mono font-semibold text-emerald-400' : 'font-mono font-semibold text-amber-400'}>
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
            onClick={() => void onCheckUpdates(getSafeAppleSiliconApiId(activeDevice))}
            className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            Check Apple API
          </button>
        </div>
      </div>

      {/* Apple API Update Banner (when remote latest was checked) */}
      {ipswStatus?.remoteLatest && (
        <section className="rounded-lg border border-cyan-500/35 bg-cyan-500/10 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <CloudDownload className="h-4 w-4 text-blue-400 shrink-0" />
              <span className="font-semibold text-[var(--wb-text)]">
                Latest Signed Apple Firmware ({ipswStatus.remoteLatest.identifier})
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono font-medium text-blue-300">
                v{ipswStatus.remoteLatest.version} ({ipswStatus.remoteLatest.buildId})
              </span>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <span className="font-mono text-[var(--wb-text-secondary)] tabular-nums">
                {formatBytes(ipswStatus.remoteLatest.sizeBytes)}
              </span>
            </div>
            <div className="font-mono text-[11px] text-[var(--wb-text-secondary)]">
              Status:{' '}
              <span className={ipswStatus.updateStatus === 'up_to_date' ? 'text-emerald-400 font-semibold' : 'text-amber-300 font-semibold'}>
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
                ? `Downloading (${downloadDisplayPercent}%)...`
                : 'Download & Cache Offline'}
            </span>
          </button>
        </section>
      )}

      {/* Active Download Progress Bar (strictly for download jobs, never revive/restore) */}
      {isDownloadJobRunning && activeJob && (
        <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[var(--wb-text)]">{activeJob.stage}</span>
            <span className="font-mono text-blue-400 tabular-nums">{activeJob.progressPercent}%</span>
          </div>
          <div className="h-1.5 w-full rounded bg-[var(--wb-surface-alt)] overflow-hidden">
            <div
              className="h-full bg-blue-500 animate-bar-sheen transition-all duration-300"
              style={{ width: `${Math.max(2, activeJob.progressPercent)}%` }}
            />
          </div>
          {activeJob.logs.length > 0 && (
            <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
              {activeJob.logs[activeJob.logs.length - 1]}
            </div>
          )}
        </div>
      )}

      {/* Concurrent / Background Active Downloads reported by backend */}
      {activeDownloadEntries.length > 0 && !isDownloadJobRunning && (
        <section className="rounded-lg border border-blue-500/35 bg-[var(--wb-surface)] p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
            <CloudDownload className="h-4 w-4 text-blue-400 animate-pulse" />
            <span>Active Apple CDN Downloads ({activeDownloadEntries.length})</span>
          </div>
          <div className="space-y-2.5">
            {activeDownloadEntries.map((dl) => (
              <div key={dl.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-[var(--wb-text)] truncate">{dl.filename}</span>
                  <span className="font-mono text-[11px] text-blue-400 tabular-nums shrink-0">
                    {dl.percent}%
                    {dl.bytesDownloaded !== null && dl.totalBytes !== null
                      ? ` · ${formatBytes(dl.bytesDownloaded)} / ${formatBytes(dl.totalBytes)}`
                      : ''}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded bg-[var(--wb-surface-alt)] overflow-hidden">
                  <div
                    className="h-full bg-blue-500 animate-bar-sheen transition-all duration-300"
                    style={{ width: `${Math.max(4, dl.percent)}%` }}
                  />
                </div>
                <div className="font-mono text-[10px] text-[var(--wb-text-muted)] truncate">
                  {dl.stage}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Cached IPSW Repository Table */}
      <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wb-border)] px-5 py-3.5">
          {activeDevice && workflow.profileId !== 'unknown' && (
            <div
              className={`w-full mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs ${
                workflow.profileId === 'intel_t2'
                  ? 'border-amber-400/40 bg-amber-500/12 text-amber-200'
                  : workflow.profileId === 'apple_silicon'
                    ? 'border-cyan-400/40 bg-cyan-500/12 text-cyan-200'
                    : 'border-violet-400/40 bg-violet-500/12 text-violet-200'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span className="font-semibold">
                  Active Target Firmware Lock:
                </span>
                <span className="rounded border border-white/15 bg-black/25 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                  {workflow.shortBadge}
                </span>
                <span className="text-[var(--wb-text-secondary)]">
                  Requires <strong className="text-slate-100">{workflow.firmwareClassLabel}</strong> — incompatible IPSW architectures cannot be armed for DFU.
                </span>
              </div>
            </div>
          )}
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
                aria-label="Clear filter"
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
                  <th className="px-4 py-2.5 font-medium">Signing</th>
                  <th className="px-4 py-2.5 font-medium">Size</th>
                  <th className="px-4 py-2.5 font-medium">Source</th>
                  <th className="px-5 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--wb-border)]">
                {filteredCached.map((file) => {
                  const kind = getKind(file);
                  const isSelected = selectedIpsw === file.filename;
                  const pinned = isFilePinned(file);
                  const signRecord = signingByFile[file.filename];
                  const signState = signRecord?.status ?? file.signingStatus ?? null;
                  const isCheckingSign = checkingSignFile === file.filename;
                  const isIncompatibleWithConnected = Boolean(
                    activeDevice &&
                      workflow.profileId !== 'unknown' &&
                      kind !== 'other' &&
                      kind !== workflow.requiredFirmwareKind
                  );

                  return (
                    <tr
                      key={file.filename}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-blue-500/10'
                          : 'hover:bg-[var(--wb-surface-alt)]'
                      }`}
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs font-medium text-[var(--wb-text)] break-all">
                            {file.filename}
                          </span>
                          {pinned && (
                            <span
                              title="Pinned — protected from automatic cache purge"
                              className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/12 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300"
                            >
                              <Pin className="h-2.5 w-2.5" />
                              PINNED
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[var(--wb-text-muted)]">
                          {file.verified
                            ? file.sha256
                              ? 'SHA-256 Verified'
                              : 'SHA-1 Verified'
                            : 'Local Archive'}{' '}
                          · {formatDateShort(file.downloadedAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono whitespace-nowrap">
                        <span
                          className={
                            kind === 'ibridge'
                              ? 'text-amber-400 font-medium'
                              : kind === 'universal_mac'
                                ? 'text-blue-400 font-medium'
                                : kind === 'ios'
                                  ? 'text-purple-400 font-medium'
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
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {signState === 'signed' ? (
                            <span
                              title={signRecord?.detail ?? 'Currently signed by Apple TSS'}
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              Signed
                            </span>
                          ) : signState === 'unsigned' ? (
                            <span
                              title={signRecord?.detail ?? 'No longer signed by Apple TSS (will fail with Error 3194)'}
                              className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-300"
                            >
                              <ShieldAlert className="h-3 w-3" />
                              Unsigned
                            </span>
                          ) : signState === 'unknown' ? (
                            <span
                              title={signRecord?.detail ?? 'Signing status could not be confirmed'}
                              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--wb-text-muted)]"
                            >
                              <ShieldQuestion className="h-3 w-3" />
                              Unknown
                            </span>
                          ) : null}
                          {apiBaseUrl !== undefined && (
                            <button
                              type="button"
                              disabled={isCheckingSign}
                              onClick={() => void handleCheckSigning(file)}
                              title="Verify live Apple TSS signing window via api.ipsw.me"
                              className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2 py-0.5 text-[10px] font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-50"
                            >
                              {isCheckingSign ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              ) : (
                                <RefreshCw className="h-2.5 w-2.5" />
                              )}
                              <span>{signState ? 'Recheck' : 'Check Sign'}</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[var(--wb-text-secondary)] whitespace-nowrap tabular-nums">
                        {formatBytes(file.sizeBytes)}
                      </td>
                      <td className="px-4 py-3 text-[var(--wb-text-secondary)] max-w-[180px] truncate" title={file.source ?? 'Local Cache'}>
                        {file.source ?? 'Local Cache'}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isIncompatibleWithConnected}
                            title={
                              isIncompatibleWithConnected
                                ? `Blocked by architecture guard — connected target requires ${workflow.firmwareClassLabel}`
                                : `Arm ${file.filename} for DFU Revive / Restore`
                            }
                            onClick={() => {
                              if (isIncompatibleWithConnected) return;
                              onSelectIpsw(file.filename);
                              onNavigate('dfu-restore');
                            }}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                              isIncompatibleWithConnected
                                ? 'border border-amber-500/35 bg-amber-500/10 text-amber-300/80 cursor-not-allowed opacity-75'
                                : isSelected
                                  ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                                  : 'bg-cyan-600 border border-cyan-400/30 text-white hover:bg-cyan-500'
                            }`}
                          >
                            {isIncompatibleWithConnected ? (
                              <>
                                <Lock className="h-3 w-3 shrink-0" />
                                <span>Incompatible with connected {connectedTargetShortName}</span>
                              </>
                            ) : isSelected ? (
                              'Selected'
                            ) : (
                              'Use for DFU'
                            )}
                          </button>
                          {(onPinIpsw || apiBaseUrl !== undefined) && (
                            <button
                              type="button"
                              disabled={pinningFile === file.filename}
                              onClick={() => void handleTogglePin(file)}
                              className={`rounded border p-1.5 transition-colors disabled:opacity-50 ${
                                pinned
                                  ? 'border-amber-500/50 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20'
                                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                              }`}
                              title={pinned ? 'Unpin IPSW (allow auto-purge)' : 'Pin IPSW (protect from auto-purge)'}
                              aria-label={pinned ? `Unpin ${file.filename}` : `Pin ${file.filename}`}
                            >
                              {pinned ? (
                                <PinOff className="h-3.5 w-3.5" />
                              ) : (
                                <Pin className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPendingDeleteFile(file)}
                            className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-muted)] hover:border-red-500/50 hover:text-red-400"
                            title="Remove from local cache"
                            aria-label={`Delete ${file.filename}`}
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
            {(systemScan?.folders ?? []).map((folder) => {
              const isCustomFolder =
                folder.id.startsWith('custom') || customFolderSet.has(folder.path);
              return (
                <div
                  key={folder.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-[var(--wb-text)]">{folder.label}</span>
                      {isCustomFolder && (
                        <span className="rounded bg-blue-500/12 px-1.5 py-0.5 font-mono text-[10px] text-blue-300">
                          Custom
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">{folder.path}</div>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-xs whitespace-nowrap shrink-0 tabular-nums">
                    {folder.error ? (
                      <span
                        title={folder.error}
                        className={
                          folder.error.startsWith('Skipped')
                            ? 'text-[var(--wb-text-muted)]'
                            : 'text-amber-400'
                        }
                      >
                        {folder.error.startsWith('Skipped') ? 'Optional (FDA)' : 'No Access'}
                      </span>
                    ) : !folder.exists ? (
                      <span className="text-[var(--wb-text-muted)]">Not Present</span>
                    ) : (
                      <span className={folder.foundCount > 0 ? 'text-emerald-400 font-semibold' : 'text-[var(--wb-text-muted)]'}>
                        {folder.foundCount} IPSW
                      </span>
                    )}
                    {isCustomFolder && onRemoveCustomFolder && (
                      <button
                        type="button"
                        disabled={removingFolderPath === folder.path}
                        onClick={() => void handleRemoveFolder(folder.path)}
                        title={`Remove custom folder ${folder.path}`}
                        aria-label={`Remove custom folder ${folder.path}`}
                        className="rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] p-1 text-[var(--wb-text-muted)] hover:border-red-500/50 hover:text-red-400 disabled:opacity-40"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Discovered Files List */}
          {discoveredFiles.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--wb-text-muted)]">
                Discovered on Disk ({discoveredFiles.length})
              </div>
              <div className="max-h-48 overflow-auto divide-y divide-[var(--wb-border)] rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)]">
                {discoveredFiles.map((item) => (
                  <div key={item.sourcePath} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--wb-text)] truncate">{item.filename}</div>
                      <div className="font-mono text-[11px] text-[var(--wb-text-muted)] truncate">
                        {item.source} · {formatBytes(item.sizeBytes)}
                      </div>
                    </div>
                    {item.alreadyInCache ? (
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400 whitespace-nowrap shrink-0">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Cached</span>
                      </span>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isPullingSystem}
                          onClick={() => void onPullSystemIpsw([item.sourcePath], 'link')}
                          title="Create instant zero-disk-space symlink in ./ipsw_cache"
                          className="inline-flex items-center gap-1 rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Link2 className="h-3 w-3 text-emerald-400" />
                          <span>Symlink</span>
                        </button>
                        <button
                          type="button"
                          disabled={isPullingSystem}
                          onClick={() => void onPullSystemIpsw([item.sourcePath], 'copy')}
                          title="Copy full archive into ./ipsw_cache (stays intact if external drive is ejected)"
                          className="inline-flex items-center gap-1 rounded border border-[var(--wb-border)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] font-medium text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-50 whitespace-nowrap"
                        >
                          <Copy className="h-3 w-3 text-blue-400" />
                          <span>Copy</span>
                        </button>
                      </div>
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
              <FolderPlus className="h-3.5 w-3.5 text-blue-400" />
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
                placeholder={
                  activeDevice?.productType &&
                  activeDevice.productType !== 'Unknown' &&
                  activeDevice.productType !== 'Apple Silicon / T2 Target'
                    ? activeDevice.productType
                    : 'MacBookAir10,1 or iBridge2,14'
                }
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

          {/* Drag-and-Drop IPSW Importer with XHR Progress & Cancel */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (uploading) return;
              const f = e.dataTransfer.files?.[0];
              if (f) {
                void handleFileUpload(f);
              }
            }}
            className={`rounded-lg border border-dashed p-6 text-center transition-colors ${
              isDragging
                ? 'border-blue-500 bg-blue-600/10'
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
              {uploading
                ? `Importing ${uploadFilename || 'IPSW'}...`
                : 'Drop Offline .ipsw Archive Here'}
            </div>
            <p className="mt-1 text-[11px] text-[var(--wb-text-secondary)]">
              Computes SHA-1 &amp; SHA-256 hashes and parses BuildManifest.plist automatically.
            </p>

            {uploading ? (
              <div className="mt-4 space-y-2 text-left">
                <div className="flex items-center justify-between font-mono text-[11px] text-[var(--wb-text-secondary)] tabular-nums">
                  <span>{uploadProgress}%</span>
                  <span>
                    {uploadSpeedMbps !== null ? `${uploadSpeedMbps.toFixed(1)} MB/s` : 'Streaming...'}
                  </span>
                </div>
                <div className="h-2 w-full rounded bg-[var(--wb-surface-alt)] overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all duration-200"
                    style={{ width: `${Math.max(2, uploadProgress)}%` }}
                  />
                </div>
                {apiBaseUrl !== undefined && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={handleCancelUpload}
                      className="inline-flex items-center gap-1 rounded-md border border-red-500/45 bg-red-500/10 px-3 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/20"
                    >
                      <X className="h-3 w-3" />
                      <span>Cancel Upload</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="mt-3 rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface-alt)] px-3.5 py-1.5 text-xs font-medium text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] disabled:opacity-50 transition-colors"
              >
                Browse Local .ipsw File
              </button>
            )}

            {uploadError && (
              <div
                role="alert"
                className="mt-3 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-left text-[11px] text-red-300"
              >
                {uploadError}
              </div>
            )}
            {uploadNotice && !uploadError && (
              <div
                role="status"
                className="mt-3 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-left text-[11px] text-emerald-300"
              >
                {uploadNotice}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Delete IPSW Confirmation Dialog */}
      <ConfirmDialog
        open={pendingDeleteFile !== null}
        title="Delete Cached IPSW Archive?"
        description={
          pendingDeleteFile
            ? `Remove "${pendingDeleteFile.filename}" (${formatBytes(pendingDeleteFile.sizeBytes)}) from ./ipsw_cache?${
                isFilePinned(pendingDeleteFile)
                  ? ' This archive is currently PINNED.'
                  : ''
              }${
                selectedIpsw === pendingDeleteFile.filename
                  ? ' It is also currently selected for DFU Restore.'
                  : ''
              } Symlinked files only remove the local link; copied/downloaded archives are permanently deleted.`
            : ''
        }
        confirmLabel="Delete Archive"
        cancelLabel="Keep Archive"
        tone="danger"
        onCancel={() => setPendingDeleteFile(null)}
        onConfirm={async () => {
          if (!pendingDeleteFile) return;
          const targetName = pendingDeleteFile.filename;
          await onDeleteIpsw(targetName);
          setRecentlyUploaded((prev) => prev.filter((item) => item.filename !== targetName));
          setPendingDeleteFile(null);
        }}
      />
    </div>
  );
};
