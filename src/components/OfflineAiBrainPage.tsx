import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
  FolderPlus,
  FolderSearch,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
  Zap,
} from './Icons';
import { GlassWorkbenchIcon } from './GlassIcons';
import type {
  AiBoardAnalysis,
  AiBrainStatusResponse,
  ConnectedDevice,
  IndexedSchematicFile,
  RestoreJobState,
  WorkbenchPage,
} from '../types';
import { formatBytes } from '../data/dfuPorts';

interface OfflineAiBrainPageProps {
  apiBaseUrl: string;
  authToken?: string | null;
  activeDevice: ConnectedDevice | null;
  restoreJob: RestoreJobState | null;
  initialAnalysis?: AiBoardAnalysis | null;
  initialLogText?: string;
  previewMode?: boolean;
  onNavigate: (page: WorkbenchPage) => void;
}

interface BoardCatalogEntry {
  boardConfig: string;
  modelName: string;
  productType: string;
  boardNumbers: string[];
  modelNumbers: string[];
  architecture: string;
}

export const OfflineAiBrainPage: React.FC<OfflineAiBrainPageProps> = ({
  apiBaseUrl,
  authToken = null,
  activeDevice,
  restoreJob,
  initialAnalysis = null,
  initialLogText = '',
  previewMode = false,
  onNavigate,
}) => {
  const [status, setStatus] = useState<AiBrainStatusResponse | null>(null);
  const [schematics, setSchematics] = useState<IndexedSchematicFile[]>([]);
  const [boards, setBoards] = useState<BoardCatalogEntry[]>([]);
  const [loadingVault, setLoadingVault] = useState(false);

  const [folderInput, setFolderInput] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [schematicSearch, setSchematicSearch] = useState('');

  const [selectedBoardKey, setSelectedBoardKey] = useState<string>('auto');
  const [logText, setLogText] = useState<string>(initialLogText);
  const [panicText, setPanicText] = useState<string>('');
  const [useLocalOllama, setUseLocalOllama] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AiBoardAnalysis | null>(
    initialAnalysis ?? restoreJob?.aiBoardAnalysis ?? null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialAnalysis) {
      setAnalysis(initialAnalysis);
    } else if (restoreJob?.aiBoardAnalysis) {
      setAnalysis(restoreJob.aiBoardAnalysis);
    }
  }, [initialAnalysis, restoreJob?.aiBoardAnalysis]);

  useEffect(() => {
    if (initialLogText && initialLogText.trim()) {
      setLogText(initialLogText);
    }
  }, [initialLogText]);

  const authHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => {
      const h: Record<string, string> = { ...(extra ?? {}) };
      if (authToken) {
        h.Authorization = `Bearer ${authToken}`;
        h['X-Workbench-Token'] = authToken;
      }
      return h;
    },
    [authToken]
  );

  const loadVaultAndStatus = useCallback(async () => {
    if (previewMode) {
      setStatus({
        ready: true,
        offlineOnly: true,
        engine: 'AppleDFU Offline Hardware & Firmware AI Brain v2.15',
        vaultDir: '~/Library/Application Support/AppleDFU Workbench/schematics',
        folders: ['~/Documents/MacBook Schematics'],
        totalSchematics: 2,
        supportedBoardCount: 24,
        localOllamaAvailable: false,
      });
      setSchematics([
        {
          filename: '820-01521_A1932_J140A_Schematic.pdf',
          path: '~/Documents/MacBook Schematics/820-01521_A1932_J140A_Schematic.pdf',
          source: 'vault',
          format: 'pdf',
          sizeBytes: 12480000,
          pageCount: 94,
          boardNumbers: ['820-01521'],
          modelNumbers: ['A1932'],
          codenames: ['J140A'],
          netCount: 412,
          componentCount: 1290,
        },
        {
          filename: '820-02016_A2337_J313_Boardview.brd',
          path: '~/Documents/MacBook Schematics/820-02016_A2337_J313_Boardview.brd',
          source: 'folder',
          format: 'brd',
          sizeBytes: 4120000,
          pageCount: 1,
          boardNumbers: ['820-02016'],
          modelNumbers: ['A2337'],
          codenames: ['J313'],
          netCount: 380,
          componentCount: 1640,
        },
      ]);
      return;
    }

    setLoadingVault(true);
    try {
      const headers = authHeaders();
      const [statusRes, schRes, boardsRes] = await Promise.all([
        fetch(`${apiBaseUrl}/api/ai/status`, { headers }),
        fetch(`${apiBaseUrl}/api/ai/schematics`, { headers }),
        fetch(`${apiBaseUrl}/api/ai/boards`, { headers }),
      ]);
      if (statusRes.ok) {
        setStatus((await statusRes.json()) as AiBrainStatusResponse);
      }
      if (schRes.ok) {
        const data = (await schRes.json()) as { schematics?: IndexedSchematicFile[] };
        setSchematics(data.schematics ?? []);
      }
      if (boardsRes.ok) {
        const bData = (await boardsRes.json()) as { boards?: BoardCatalogEntry[] };
        setBoards(bData.boards ?? []);
      }
    } catch {
      setErrorMsg('Unable to reach local Offline AI Brain service.');
    } finally {
      setLoadingVault(false);
    }
  }, [apiBaseUrl, authHeaders, previewMode]);

  useEffect(() => {
    void loadVaultAndStatus();
  }, [loadVaultAndStatus]);

  const handleUploadSchematics = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (previewMode) {
      setInfoMsg('Preview mode: schematic upload is disabled outside live bridge.');
      return;
    }
    setUploadingFile(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      let uploaded = 0;
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch(`${apiBaseUrl}/api/ai/schematics/upload`, {
          method: 'POST',
          headers: authHeaders(),
          body: fd,
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(err.detail || `Failed to upload ${file.name}`);
        }
        uploaded += 1;
      }
      setInfoMsg(
        `Indexed ${uploaded} schematic/boardview file${uploaded > 1 ? 's' : ''} into local offline vault.`
      );
      await loadVaultAndStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Schematic upload failed.');
    } finally {
      setUploadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAddFolder = async () => {
    const trimmed = folderInput.trim();
    if (!trimmed) return;
    if (previewMode) {
      setInfoMsg('Preview mode: folder linking requires the local bridge.');
      return;
    }
    setAddingFolder(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/ai/schematics/folders`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'add', path: trimmed }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || 'Could not link schematic folder.');
      }
      setFolderInput('');
      setInfoMsg(`Linked & indexed schematic folder: ${trimmed}`);
      await loadVaultAndStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add folder.');
    } finally {
      setAddingFolder(false);
    }
  };

  const handleRemoveFolder = async (folderPath: string) => {
    if (previewMode) return;
    setErrorMsg(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/ai/schematics/folders`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'remove', path: folderPath }),
      });
      if (res.ok) {
        setInfoMsg(`Removed schematic folder: ${folderPath}`);
        await loadVaultAndStatus();
      }
    } catch {
      setErrorMsg('Failed to remove schematic folder.');
    }
  };

  const handleReindexVault = async () => {
    if (previewMode) {
      await loadVaultAndStatus();
      return;
    }
    setLoadingVault(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/ai/schematics/folders`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ action: 'reindex' }),
      });
      if (res.ok) {
        setInfoMsg('Re-indexed local schematic vault and linked folders.');
      }
      await loadVaultAndStatus();
    } catch {
      setErrorMsg('Failed to re-index schematic vault.');
      setLoadingVault(false);
    }
  };

  const handleDeleteVaultFile = async (filename: string) => {
    if (previewMode) return;
    setErrorMsg(null);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/ai/schematics/${encodeURIComponent(filename)}`,
        {
          method: 'DELETE',
          headers: authHeaders(),
        }
      );
      if (res.ok) {
        setInfoMsg(`Removed ${filename} from schematic vault.`);
        await loadVaultAndStatus();
      }
    } catch {
      setErrorMsg(`Failed to delete ${filename}.`);
    }
  };

  const handleRunAnalysis = async () => {
    setAnalyzing(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const effectiveLog =
        logText.trim() ||
        (restoreJob?.logs && restoreJob.logs.length > 0 ? restoreJob.logs.join('\n') : '');

      const selectedBoard =
        selectedBoardKey !== 'auto'
          ? boards.find((b) => b.boardConfig === selectedBoardKey)
          : null;

      if (previewMode) {
        setAnalysis({
          analysisId: 'ai-preview-820-01521',
          generatedAt: new Date().toISOString(),
          engine: 'AppleDFU Offline Hardware & Firmware AI Brain v2.15',
          offlineOnly: true,
          confidence: 92,
          severity: 'critical',
          deviceSummary: {
            modelName: activeDevice?.modelName ?? 'MacBook Air 13" Retina (2019, T2)',
            productType: activeDevice?.productType ?? 'iBridge2,12',
            boardConfig: activeDevice?.boardConfig ?? 'j140aap',
            chipId: activeDevice?.chipId ?? '0x8012',
            boardId: activeDevice?.boardId ?? '0x37',
            ecid: activeDevice?.ecid ?? '0x001E008C26D30026',
            architecture: activeDevice?.architecture ?? 'ibridge_t2',
            boardNumbers: ['820-01521'],
            modelNumbers: ['A1932'],
            codename: 'J140A',
          },
          primaryFault: {
            subsystem: 'Trackpad / IPD Flex (J6700) & PPBUS_G3H RestoreOS Commit',
            title: 'Mid-RestoreOS Reset (Error 4010) / IPD Checkpoint 0x130C',
            rootCause:
              'Target completed 240 MB ASR transfer and SE TSS signing, then reset out of RestoreOS (0x1881) into Recovery (0x1281). Matched against 820-01521 schematic rails PPBUS_G3H, PP3V3_S4_TPAD, and connector J6700.',
            evidence: [
              'AMRestoreErrorDomain 4010: RestoreOS device removed before restored completed',
              'Checkpoint 0x130C (update_aht / IPD trackpad flex failure 0xE00002C0)',
            ],
            errorCodes: ['4010'],
            checkpoints: ['0x130C'],
          },
          secondarySuspects: [
            {
              subsystem: 'T2 PMU / SLPS2R Power Rails (U7800)',
              confidence: 68,
              reason: 'Rail droop during high-current SPI/NAND flash write spikes.',
              targetNets: ['PPBUS_G3H', 'PP1V8_SLPS2R', 'PP0V9_SLPDDR'],
              targetComponents: ['U7800', 'U7000'],
            },
          ],
          schematicMatches: [
            {
              filename: '820-01521_A1932_J140A_Schematic.pdf',
              path: '~/Documents/MacBook Schematics/820-01521_A1932_J140A_Schematic.pdf',
              format: 'pdf',
              matchReason: 'Matched board 820-01521 (A1932 / J140A)',
              matchedBoards: ['820-01521'],
              pages: [
                {
                  page: 49,
                  matchedNets: ['PP3V3_S4_TPAD', 'PP5V_S4_TPAD', 'SPI_IPD_MOSI'],
                  matchedComponents: ['J6700', 'U6700'],
                  snippet: 'J6700 IPD / TRACKPAD CONNECTOR — PP3V3_S4_TPAD & SPI_IPD bus',
                },
              ],
              allMatchedNets: ['PP3V3_S4_TPAD', 'PP5V_S4_TPAD', 'SPI_IPD_MOSI', 'PPBUS_G3H'],
              allMatchedComponents: ['J6700', 'U7800', 'U7000'],
            },
          ],
          schematicCoverage: {
            matchedCount: 1,
            totalIndexed: 2,
            boardNumbersSearched: ['820-01521'],
            hint: 'Automatically matched 1 schematic for board 820-01521.',
          },
          railMeasurements: [
            {
              rail: 'PPBUS_G3H',
              nominalVoltage: '12.6V (with charger)',
              diodeModeRef: '0.410V – 0.460V',
              componentRef: 'F7000 / U7000',
              notes: 'Must stay rock-solid during SPI/NAND write spikes — attach 30W–67W charger on 2nd USB-C port.',
            },
            {
              rail: 'PP3V3_S4_TPAD',
              nominalVoltage: '3.3V',
              diodeModeRef: '0.420V – 0.500V',
              componentRef: 'J6700',
              notes: 'Inspect J6700 pins for liquid corrosion; disconnect IPD flex to isolate 0x130C.',
            },
          ],
          diagnosticSteps: [
            {
              stepNumber: 1,
              phase: 'Power & Entry Isolation',
              title: 'Attach 30W–67W USB-C Charger to Second Port & Re-Enter Clean DFU (0x1227)',
              action:
                'Plug Apple USB-C power adapter into the second port, re-enter DFU (0x1227) instead of retrying from Recovery (0x1281), and retry Restore.',
              expectedResult: 'PPBUS_G3H stays >= 12.3V throughout Stockholm SE & MacEFI SPI commit.',
              schematicHint: 'Check F7000 / U7000 PPBUS_G3H rail on 820-01521 schematic.',
            },
            {
              stepNumber: 2,
              phase: 'Hardware Isolation',
              title: 'Disconnect Trackpad/IPD Flex Cable (J6700)',
              action:
                'Disconnect battery, unplug J6700 IPD flex, inspect under microscope for green corrosion on PP3V3_S4_TPAD / SPI_IPD pins, reconnect battery + charger, and retry Restore.',
              expectedResult: 'Restore bypasses faulty IPD bus pull-down and reaches BootedOS.',
              schematicHint: '820-01521 Page 49 — J6700 (PP3V3_S4_TPAD, PP5V_S4_TPAD, SPI_IPD_*).',
            },
          ],
          localLlmSummary: null,
        });
        return;
      }

      const body: Record<string, unknown> = {
        ecid: selectedBoard ? undefined : activeDevice?.ecid,
        logText: effectiveLog,
        panicText: panicText.trim() || undefined,
        productType: selectedBoard?.productType ?? activeDevice?.productType,
        boardConfig: selectedBoard?.boardConfig ?? activeDevice?.boardConfig,
        chipId: selectedBoard ? undefined : activeDevice?.chipId,
        boardId: selectedBoard ? undefined : activeDevice?.boardId,
        modelName: selectedBoard?.modelName ?? activeDevice?.modelName,
        useLocalOllama,
      };

      const res = await fetch(`${apiBaseUrl}/api/ai/analyze`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `Offline AI analysis returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as AiBoardAnalysis;
      setAnalysis(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Offline AI Brain analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const openSchematicUrl = (filename: string, page?: number): string => {
    const tokenQs = authToken ? `?token=${encodeURIComponent(authToken)}` : '';
    const pageHash = page && page > 0 ? `#page=${page}` : '';
    return `${apiBaseUrl}/api/ai/schematics/file/${encodeURIComponent(filename)}${tokenQs}${pageHash}`;
  };

  const handleCopyBenchReport = async () => {
    if (!analysis) return;
    const lines = [
      `=== AppleDFU Offline AI Board-Level Diagnosis ===`,
      `Engine     : ${analysis.engine}`,
      `Device     : ${analysis.deviceSummary.modelName} (${analysis.deviceSummary.productType})`,
      `Logic Board: ${analysis.deviceSummary.boardNumbers.join(', ') || 'Unknown'} (${analysis.deviceSummary.modelNumbers.join(', ') || 'N/A'})`,
      `Confidence : ${analysis.confidence}% (${analysis.severity.toUpperCase()})`,
      `Primary    : ${analysis.primaryFault.title}`,
      `Subsystem  : ${analysis.primaryFault.subsystem}`,
      `Root Cause : ${analysis.primaryFault.rootCause}`,
      '',
      'Matched Schematics:',
      ...(analysis.schematicMatches.length > 0
        ? analysis.schematicMatches.map(
            (m) =>
              `- ${m.filename} (${m.matchReason}) | Pages: ${m.pages.map((p) => `p.${p.page}`).join(', ') || 'Full'} | Nets: ${m.allMatchedNets.slice(0, 8).join(', ')}`
          )
        : ['- None matched (upload or link your schematics folder for exact page/net hits).']),
      '',
      'Rail Measurements (Multimeter Reference):',
      ...analysis.railMeasurements.map(
        (r) => `- ${r.rail}: ${r.nominalVoltage} | Diode: ${r.diodeModeRef} | Ref: ${r.componentRef} (${r.notes})`
      ),
      '',
      'Bench Diagnostic Steps:',
      ...analysis.diagnosticSteps.map(
        (s) => `${s.stepNumber}. [${s.phase}] ${s.title} — ${s.action}`
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const filteredSchematics = useMemo(() => {
    const q = schematicSearch.trim().toLowerCase();
    if (!q) return schematics;
    return schematics.filter(
      (s) =>
        s.filename.toLowerCase().includes(q) ||
        s.boardNumbers.some((b) => b.toLowerCase().includes(q)) ||
        s.modelNumbers.some((m) => m.toLowerCase().includes(q)) ||
        s.codenames.some((c) => c.toLowerCase().includes(q))
    );
  }, [schematics, schematicSearch]);

  return (
    <div className="space-y-5">
      {/* Header Hero */}
      <div className="wb-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <GlassWorkbenchIcon name="ai-brain" active size="md" />
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-semibold text-slate-100">
                  Offline AI Hardware &amp; Schematic Brain
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  <span>100% Local · Zero Cloud</span>
                </span>
                {status?.localOllamaAvailable && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/40 bg-fuchsia-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-fuchsia-200">
                    <Sparkles className="h-3 w-3" />
                    <span>Local Ollama Ready</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--wb-text-secondary)] leading-relaxed max-w-3xl">
                Automatically analyzes failed Apple DFU / RestoreOS / iBridgeUpdater / 1.2V UART panic logs,
                resolves the exact Mac logic board (<span className="font-mono text-slate-200">820-XXXXX</span>),
                pulls the matching schematic PDF or boardview from your local library, pinpoints the exact page,
                power rails &amp; ICs, and generates step-by-step board-level diagnostic steps.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleReindexVault()}
              disabled={loadingVault}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/25 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingVault ? 'animate-spin' : ''}`} />
              <span>Re-Index Vault</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('dfu-restore')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
            >
              <Zap className="h-3.5 w-3.5" />
              <span>Back to Restore</span>
            </button>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
              Indexed Schematics
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
              {status?.totalSchematics ?? schematics.length} files
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
              Apple Board Catalog
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-cyan-200">
              {status?.supportedBoardCount ?? 24}+ T2 &amp; M1–M5 Boards
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
              Linked Schematic Folders
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-amber-200">
              {status?.folders.length ?? 0} folders
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
              Active Connected Target
            </div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-emerald-300 truncate">
              {activeDevice
                ? `${activeDevice.boardConfig ?? activeDevice.productType} (${activeDevice.mode})`
                : 'Manual / Paste Log Mode'}
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/45 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {infoMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{infoMsg}</span>
        </div>
      )}

      {/* Main Two-Column Grid: Analyzer Input + Schematic Vault */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Log & Device Input */}
        <div className="lg:col-span-7 wb-card p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-fuchsia-300" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                1. Analyze Failed Restore / Panic Log
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-[11px] text-[var(--wb-text-muted)]">Target Board:</label>
              <select
                value={selectedBoardKey}
                onChange={(e) => setSelectedBoardKey(e.target.value)}
                className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-xs font-mono text-slate-100 focus:border-fuchsia-400 focus:outline-none max-w-[230px]"
              >
                <option value="auto">
                  {activeDevice
                    ? `Auto (${activeDevice.boardConfig || activeDevice.productType})`
                    : 'Auto-Detect from Log'}
                </option>
                {boards.map((b) => (
                  <option key={b.boardConfig} value={b.boardConfig}>
                    {b.boardNumbers[0] ?? b.boardConfig} · {b.modelNumbers[0] ?? ''} ({b.modelName})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-[var(--wb-text-secondary)]">
                Restore / cfgutil / iBridgeUpdater / AMRestore Log
              </label>
              {restoreJob?.logs && restoreJob.logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLogText(restoreJob.logs.join('\n'))}
                  className="text-[11px] text-cyan-300 hover:text-cyan-200 underline"
                >
                  Load Latest Job Log ({restoreJob.logs.length} lines)
                </button>
              )}
            </div>
            <textarea
              value={logText}
              onChange={(e) => setLogText(e.target.value)}
              rows={6}
              placeholder="Paste cfgutil / AMRestore / iBridgeUpdater error output here (or leave blank to auto-pull the connected Mac's latest failed session & iBridgeUpdater logs)..."
              className="w-full rounded-xl border border-white/12 bg-black/35 p-3 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-fuchsia-400/60 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-[var(--wb-text-secondary)]">
              Optional 1.2V UART / macOS Kernel Panic Log
            </label>
            <textarea
              value={panicText}
              onChange={(e) => setPanicText(e.target.value)}
              rows={2}
              placeholder="Optional: paste panic(cpu ...) or Apple Silicon UART output for combined SoC + schematic correlation..."
              className="w-full rounded-xl border border-white/12 bg-black/35 p-2.5 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-fuchsia-400/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--wb-text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useLocalOllama}
                onChange={(e) => setUseLocalOllama(e.target.checked)}
                disabled={!status?.localOllamaAvailable && !previewMode}
                className="rounded border-white/25 bg-black/40 text-fuchsia-400"
              />
              <span>
                Enhance with Local Loopback Ollama (`127.0.0.1:11434`)
                {!status?.localOllamaAvailable && ' (not detected)'}
              </span>
            </label>

            <button
              type="button"
              onClick={() => void handleRunAnalysis()}
              disabled={analyzing}
              className="inline-flex items-center gap-2 rounded-xl border border-fuchsia-400/50 bg-gradient-to-r from-fuchsia-600/80 via-violet-600/80 to-cyan-600/80 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-fuchsia-950/40 hover:brightness-110 disabled:opacity-55"
            >
              {analyzing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cpu className="h-4 w-4" />
              )}
              <span>
                {analyzing ? 'Analyzing Board & Schematics...' : 'Run Offline AI Board Analysis'}
              </span>
            </button>
          </div>
        </div>

        {/* Right: Local Schematic & Boardview Vault */}
        <div className="lg:col-span-5 wb-card p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-amber-300" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                2. Local Schematic &amp; Boardview Library
              </h2>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.brd,.fz,.bv,.cad,.asc,.bvr,.txt,.md,.json"
              className="hidden"
              onChange={(e) => void handleUploadSchematics(e.target.files)}
            />
            <button
              type="button"
              disabled={uploadingFile}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              {uploadingFile ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>Upload PDF / .BRD</span>
            </button>
          </div>

          <p className="text-[11px] text-[var(--wb-text-muted)] leading-relaxed">
            Drop your MacBook schematic PDFs (<span className="font-mono">820-01521.pdf</span>) or
            boardviews (<span className="font-mono">.brd / .fz / .bv</span>), or link a folder on your Mac.
            Files stay 100% local and are matched automatically whenever a restore fails.
          </p>

          {/* Link Local Schematic Folder */}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              placeholder="/Users/you/Documents/MacBook Schematics"
              className="flex-1 min-w-0 rounded-lg border border-white/12 bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleAddFolder()}
              disabled={addingFolder || !folderInput.trim()}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/8 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-white/15 disabled:opacity-45 shrink-0"
            >
              <FolderPlus className="h-3.5 w-3.5 text-amber-300" />
              <span>Link Folder</span>
            </button>
          </div>

          {status && status.folders.length > 0 && (
            <div className="space-y-1">
              {status.folders.map((folder) => (
                <div
                  key={folder}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 py-1 text-[11px]"
                >
                  <span className="flex items-center gap-1.5 font-mono text-slate-300 truncate">
                    <FolderSearch className="h-3 w-3 text-amber-300 shrink-0" />
                    <span className="truncate">{folder}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRemoveFolder(folder)}
                    className="text-slate-400 hover:text-rose-300 shrink-0"
                    title="Unlink folder"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Filter + List */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={schematicSearch}
              onChange={(e) => setSchematicSearch(e.target.value)}
              placeholder="Filter by 820-XXXXX, A1932, J140A..."
              className="w-full rounded-lg border border-white/12 bg-black/30 pl-8 pr-3 py-1.5 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
            />
          </div>

          <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
            {filteredSchematics.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/15 bg-black/20 p-4 text-center text-[11px] text-[var(--wb-text-muted)]">
                No schematics indexed yet. Upload PDFs/boardviews or link your local MacBook schematics folder.
              </div>
            ) : (
              filteredSchematics.map((s) => (
                <div
                  key={`${s.source}:${s.path}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/25 px-2.5 py-2"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FileText className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                      <span className="font-mono text-[11px] font-semibold text-slate-100 truncate">
                        {s.filename}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--wb-text-muted)]">
                      {s.boardNumbers.map((bn) => (
                        <span
                          key={bn}
                          className="rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.2 text-amber-200"
                        >
                          {bn}
                        </span>
                      ))}
                      {s.modelNumbers.map((mn) => (
                        <span
                          key={mn}
                          className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.2 text-cyan-200"
                        >
                          {mn}
                        </span>
                      ))}
                      <span>
                        {s.pageCount}p · {s.netCount} nets · {formatBytes(s.sizeBytes)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!previewMode && (
                      <a
                        href={openSchematicUrl(s.filename)}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-md border border-white/12 bg-white/6 p-1 text-cyan-300 hover:bg-white/15"
                        title="Open schematic file"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {s.source === 'vault' && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteVaultFile(s.filename)}
                        className="rounded-md border border-white/12 bg-white/6 p-1 text-slate-400 hover:text-rose-300"
                        title="Delete from vault"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Analysis Output */}
      {analysis && (
        <div className="wb-card p-5 space-y-5 border-fuchsia-400/30">
          {/* Diagnosis Summary Header */}
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                    analysis.severity === 'critical'
                      ? 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                      : analysis.severity === 'warning'
                        ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                        : 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200'
                  }`}
                >
                  Confidence {analysis.confidence}% · {analysis.severity}
                </span>
                {analysis.deviceSummary.boardNumbers.map((bn) => (
                  <span
                    key={bn}
                    className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200"
                  >
                    Logic Board {bn}
                  </span>
                ))}
                {analysis.deviceSummary.modelNumbers.map((mn) => (
                  <span
                    key={mn}
                    className="rounded-md border border-cyan-400/35 bg-cyan-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200"
                  >
                    {mn}
                  </span>
                ))}
                {analysis.primaryFault.errorCodes.map((ec) => (
                  <span
                    key={ec}
                    className="rounded-md border border-rose-400/35 bg-rose-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200"
                  >
                    Error {ec}
                  </span>
                ))}
              </div>
              <h2 className="text-base font-bold text-slate-100">{analysis.primaryFault.title}</h2>
              <div className="text-xs font-mono text-fuchsia-200">
                Suspected Subsystem: {analysis.primaryFault.subsystem}
              </div>
              <p className="text-xs text-[var(--wb-text-secondary)] leading-relaxed max-w-4xl">
                {analysis.primaryFault.rootCause}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyBenchReport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/10 shrink-0"
            >
              {copiedReport ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-cyan-300" />
              )}
              <span>{copiedReport ? 'Copied Report' : 'Copy Bench Report'}</span>
            </button>
          </div>

          {/* Evidence Pills */}
          {analysis.primaryFault.evidence.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--wb-text-muted)]">
                Matched Log &amp; Telemetry Evidence
              </div>
              <div className="flex flex-wrap gap-1.5">
                {analysis.primaryFault.evidence.map((ev, i) => (
                  <span
                    key={i}
                    className="rounded-lg border border-white/12 bg-black/30 px-2.5 py-1 font-mono text-[11px] text-slate-200"
                  >
                    {ev}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Automatically Pulled Schematic Matches */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-amber-300" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-200">
                  Matched Logic Board Schematics &amp; Problematic Area Pinpoint
                </h3>
              </div>
              <span className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                {analysis.schematicCoverage.hint}
              </span>
            </div>

            {analysis.schematicMatches.length === 0 ? (
              <div className="rounded-xl border border-dashed border-amber-400/35 bg-amber-500/8 p-4 text-xs text-amber-100/90">
                No local schematic PDF/boardview matched{' '}
                <span className="font-mono font-bold text-amber-200">
                  {analysis.schematicCoverage.boardNumbersSearched.join(', ') ||
                    analysis.deviceSummary.modelName}
                </span>{' '}
                yet. Upload your schematic PDF or link your schematics folder on the right and click{' '}
                <strong>Run Offline AI Board Analysis</strong> again — the brain will automatically pull
                exact pages, nets, and IC locations.
              </div>
            ) : (
              <div className="space-y-3">
                {analysis.schematicMatches.map((match) => (
                  <div
                    key={`${match.filename}:${match.path}`}
                    className="rounded-xl border border-amber-400/35 bg-amber-500/8 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="h-4 w-4 text-amber-300 shrink-0" />
                        <span className="font-mono text-xs font-bold text-slate-100 truncate">
                          {match.filename}
                        </span>
                        <span className="rounded-md border border-amber-400/35 bg-black/30 px-2 py-0.5 font-mono text-[10px] text-amber-200">
                          {match.matchReason}
                        </span>
                      </div>
                      {!previewMode && (
                        <a
                          href={openSchematicUrl(match.filename, match.pages[0]?.page)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>
                            Open Schematic
                            {match.pages[0]?.page ? ` (Page ${match.pages[0].page})` : ''}
                          </span>
                        </a>
                      )}
                    </div>

                    {match.pages.length > 0 && (
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        {match.pages.slice(0, 6).map((pg) => (
                          <div
                            key={pg.page}
                            className="rounded-lg border border-white/10 bg-black/30 p-2.5 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-[11px] font-bold text-cyan-200">
                                Page {pg.page}
                              </span>
                              {!previewMode && (
                                <a
                                  href={openSchematicUrl(match.filename, pg.page)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[10px] text-amber-300 hover:underline font-mono"
                                >
                                  Jump to p.{pg.page} →
                                </a>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {pg.matchedComponents.map((c) => (
                                <span
                                  key={c}
                                  className="rounded border border-fuchsia-400/35 bg-fuchsia-500/15 px-1.5 py-0.5 font-mono text-[10px] text-fuchsia-200"
                                >
                                  {c}
                                </span>
                              ))}
                              {pg.matchedNets.map((n) => (
                                <span
                                  key={n}
                                  className="rounded border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200"
                                >
                                  {n}
                                </span>
                              ))}
                            </div>
                            {pg.snippet && (
                              <p className="font-mono text-[10px] text-slate-300/90 leading-relaxed break-words">
                                {pg.snippet}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Multimeter Rail & Diode-Mode Reference Table */}
          {analysis.railMeasurements.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-cyan-300" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-200">
                  Power Rail &amp; Diode-Mode Measurement Reference
                </h3>
              </div>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full text-left text-xs">
                  <thead className="bg-black/40 font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
                    <tr>
                      <th className="px-3 py-2">Rail / Net</th>
                      <th className="px-3 py-2">Nominal Voltage</th>
                      <th className="px-3 py-2">Diode Mode Ref</th>
                      <th className="px-3 py-2">Component / Pin</th>
                      <th className="px-3 py-2">Bench Guidance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8 bg-black/20">
                    {analysis.railMeasurements.map((r) => (
                      <tr key={r.rail}>
                        <td className="px-3 py-2 font-mono font-semibold text-emerald-300 whitespace-nowrap">
                          {r.rail}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-100 whitespace-nowrap">
                          {r.nominalVoltage}
                        </td>
                        <td className="px-3 py-2 font-mono text-amber-200 whitespace-nowrap">
                          {r.diodeModeRef}
                        </td>
                        <td className="px-3 py-2 font-mono text-fuchsia-200 whitespace-nowrap">
                          {r.componentRef}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-[var(--wb-text-secondary)]">
                          {r.notes}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Step-by-Step Board Repair Procedure */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-emerald-300" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-200">
                Step-by-Step Board-Level Diagnostic Procedure
              </h3>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {analysis.diagnosticSteps.map((step) => (
                <div
                  key={step.stepNumber}
                  className="rounded-xl border border-white/10 bg-black/25 p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                      Step {step.stepNumber} · {step.phase}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-slate-100">{step.title}</div>
                  <p className="text-[11px] text-[var(--wb-text-secondary)] leading-relaxed">
                    {step.action}
                  </p>
                  <div className="text-[10px] font-mono text-emerald-300/90">
                    Expected: {step.expectedResult}
                  </div>
                  {step.schematicHint && (
                    <div className="text-[10px] font-mono text-amber-200/90">
                      Schematic: {step.schematicHint}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {analysis.localLlmSummary && (
            <div className="rounded-xl border border-fuchsia-400/35 bg-fuchsia-500/10 p-3.5 space-y-1">
              <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-fuchsia-200">
                Local Ollama Synthesis (100% Offline Loopback)
              </div>
              <p className="text-xs text-slate-100 whitespace-pre-wrap leading-relaxed">
                {analysis.localLlmSummary}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
