import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  FileText,
  FolderPlus,
  FolderSearch,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
  X,
  Zap,
} from './Icons';
import { GlassWorkbenchIcon } from './GlassIcons';
import type {
  AiBoardAnalysis,
  AiBrainStatusResponse,
  ConnectedDevice,
  IndexedSchematicFile,
  RestoreJobState,
  SchematicPreviewDetails,
  SchematicSearchResponse,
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
  const [revealingVault, setRevealingVault] = useState(false);
  const [schematicSearch, setSchematicSearch] = useState('');

  // Active Locked Schematic + Inline PDF Inspector State
  const [activeSchematicName, setActiveSchematicName] = useState<string | null>(null);
  const [activeSchematicDetails, setActiveSchematicDetails] =
    useState<SchematicPreviewDetails | null>(null);
  const [loadingActiveSchematic, setLoadingActiveSchematic] = useState(false);
  const [strictSchematicOnly, setStrictSchematicOnly] = useState(true);
  const [showInlinePdf, setShowInlinePdf] = useState(true);
  const [pdfPage, setPdfPage] = useState<number>(1);
  const [netSearchQuery, setNetSearchQuery] = useState('');
  const [searchingNets, setSearchingNets] = useState(false);
  const [netSearchResults, setNetSearchResults] = useState<SchematicSearchResponse | null>(null);

  const [selectedBoardKey, setSelectedBoardKey] = useState<string>('auto');
  const [logText, setLogText] = useState<string>(initialLogText);
  const [panicText, setPanicText] = useState<string>('');
  const [useLocalOllama, setUseLocalOllama] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AiBoardAnalysis | null>(
    initialAnalysis ?? restoreJob?.aiBoardAnalysis ?? null
  );
  const [completedSteps, setCompletedSteps] = useState<Record<number, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfSectionRef = useRef<HTMLDivElement | null>(null);
  const restoredInitialActiveRef = useRef(false);

  useEffect(() => {
    if (initialAnalysis) {
      setAnalysis(initialAnalysis);
      setCompletedSteps({});
    } else if (restoreJob?.aiBoardAnalysis) {
      setAnalysis(restoreJob.aiBoardAnalysis);
      setCompletedSteps({});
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

  const fetchSchematicDetails = useCallback(
    async (filename: string): Promise<SchematicPreviewDetails | null> => {
      if (previewMode) {
        return {
          filename,
          path: `~/Library/Application Support/AppleDFU Workbench/schematics/${filename}`,
          source: 'vault',
          format: filename.toLowerCase().endsWith('.pdf') ? 'pdf' : 'brd',
          sizeBytes: 12480000,
          pageCount: 94,
          boardNumbers: filename.includes('820-02016') ? ['820-02016'] : ['820-01521'],
          modelNumbers: filename.includes('820-02016') ? ['A2337'] : ['A1932'],
          codenames: filename.includes('820-02016') ? ['J313'] : ['J140A'],
          netCount: 412,
          componentCount: 1290,
          powerRails: [
            'PPBUS_G3H',
            'PP3V3_G3H_RTC',
            'PP1V8_SLPS2R',
            'PP0V9_SLPDDR',
            'PP3V3_S4_TPAD',
            'PP2V5_NAND_SSD0',
          ],
          keyComponents: ['U7800', 'U7000', 'CD3215', 'J6700', 'U9080', 'F7000'],
          keyPages: [
            {
              page: 49,
              netCount: 24,
              componentCount: 18,
              sampleNets: ['PP3V3_S4_TPAD', 'PP5V_S4_TPAD', 'SPI_IPD_MOSI'],
              sampleComponents: ['J6700', 'U6700'],
              snippet: 'J6700 IPD / TRACKPAD CONNECTOR — PP3V3_S4_TPAD & SPI_IPD bus',
            },
            {
              page: 70,
              netCount: 38,
              componentCount: 29,
              sampleNets: ['PPBUS_G3H', 'PPDCIN_G3H', 'CHGR_AMON'],
              sampleComponents: ['U7000', 'F7000', 'Q7030'],
              snippet: 'U7000 ISL9240 CHARGER / PPBUS_G3H BUCK-BOOST REGULATION',
            },
          ],
        };
      }
      const res = await fetch(
        `${apiBaseUrl}/api/ai/schematics/preview/${encodeURIComponent(filename)}`,
        { headers: authHeaders() }
      );
      if (!res.ok) return null;
      return (await res.json()) as SchematicPreviewDetails;
    },
    [apiBaseUrl, authHeaders, previewMode]
  );

  const loadVaultAndStatus = useCallback(async () => {
    if (previewMode) {
      setStatus({
        ready: true,
        offlineOnly: true,
        engine: 'AppleDFU Offline Hardware & Firmware AI Brain v2.17',
        vaultDir: '~/Library/Application Support/AppleDFU Workbench/schematics',
        folders: ['~/Documents/MacBook Schematics'],
        totalSchematics: 2,
        supportedBoardCount: 24,
        activeSchematic: '820-01521_A1932_J140A_Schematic.pdf',
        vaultStorageMode: 'application_support_persistent',
        localOllamaAvailable: false,
      });
      setSchematics([
        {
          filename: '820-01521_A1932_J140A_Schematic.pdf',
          path: '~/Library/Application Support/AppleDFU Workbench/schematics/820-01521_A1932_J140A_Schematic.pdf',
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
      let restoredActive: string | null = null;
      if (statusRes.ok) {
        const st = (await statusRes.json()) as AiBrainStatusResponse;
        setStatus(st);
        restoredActive = st.activeSchematic ?? null;
      }
      if (schRes.ok) {
        const data = (await schRes.json()) as { schematics?: IndexedSchematicFile[] };
        setSchematics(data.schematics ?? []);
      }
      if (boardsRes.ok) {
        const bData = (await boardsRes.json()) as { boards?: BoardCatalogEntry[] };
        setBoards(bData.boards ?? []);
      }
      // Restore previously locked schematic from persistent Application Support prefs on first mount
      if (!restoredInitialActiveRef.current && restoredActive) {
        restoredInitialActiveRef.current = true;
        setActiveSchematicName(restoredActive);
        setStrictSchematicOnly(true);
        const details = await fetchSchematicDetails(restoredActive);
        if (details) {
          setActiveSchematicDetails(details);
        }
      }
    } catch {
      setErrorMsg('Unable to reach local Offline AI Brain service.');
    } finally {
      setLoadingVault(false);
    }
  }, [apiBaseUrl, authHeaders, fetchSchematicDetails, previewMode]);

  useEffect(() => {
    void loadVaultAndStatus();
  }, [loadVaultAndStatus]);

  const runAnalysis = useCallback(
    async (overrideSchematic?: string | null, overrideStrict?: boolean) => {
      setAnalyzing(true);
      setErrorMsg(null);
      try {
        const effectiveLog =
          logText.trim() ||
          (restoreJob?.logs && restoreJob.logs.length > 0 ? restoreJob.logs.join('\n') : '');

        const selectedBoard =
          selectedBoardKey !== 'auto'
            ? boards.find((b) => b.boardConfig === selectedBoardKey)
            : null;

        const targetSchematic =
          overrideSchematic !== undefined ? overrideSchematic : activeSchematicName;
        const useStrict =
          overrideStrict !== undefined
            ? overrideStrict
            : Boolean(targetSchematic && strictSchematicOnly);

        if (previewMode) {
          const lockedName = targetSchematic || '820-01521_A1932_J140A_Schematic.pdf';
          const isM1 = lockedName.includes('820-02016');
          const previewResult: AiBoardAnalysis = {
            analysisId: 'ai-preview-locked',
            generatedAt: new Date().toISOString(),
            engine: 'AppleDFU Offline Hardware & Firmware AI Brain v2.17',
            offlineOnly: true,
            confidence: 94,
            severity: 'critical',
            deviceSummary: {
              modelName: isM1
                ? 'MacBook Air 13" (M1, 2020)'
                : (activeDevice?.modelName ?? 'MacBook Air 13" Retina (2019, T2)'),
              productType: isM1 ? 'MacBookAir10,1' : (activeDevice?.productType ?? 'iBridge2,12'),
              boardConfig: isM1 ? 'j313ap' : (activeDevice?.boardConfig ?? 'j140aap'),
              chipId: isM1 ? '0x8103' : (activeDevice?.chipId ?? '0x8012'),
              boardId: isM1 ? '0x22' : (activeDevice?.boardId ?? '0x37'),
              ecid: activeDevice?.ecid ?? '0x001E008C26D30026',
              architecture: isM1 ? 'apple_silicon' : (activeDevice?.architecture ?? 'ibridge_t2'),
              boardNumbers: [isM1 ? '820-02016' : '820-01521'],
              modelNumbers: [isM1 ? 'A2337' : 'A1932'],
              codename: isM1 ? 'J313' : 'J140A',
            },
            primaryFault: {
              subsystem: 'Trackpad / IPD Flex (J6700) & PPBUS_G3H RestoreOS Commit',
              title: 'Mid-RestoreOS Reset (Error 4010) / IPD Checkpoint 0x130C',
              rootCause: `Diagnosed exclusively against locked schematic ${lockedName}. Target completed ASR transfer and SE TSS signing, then reset out of RestoreOS (0x1881) into Recovery (0x1281).`,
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
                filename: lockedName,
                path: `~/Library/Application Support/AppleDFU Workbench/schematics/${lockedName}`,
                format: lockedName.endsWith('.pdf') ? 'pdf' : 'brd',
                matchReason: useStrict
                  ? `Locked Active Schematic (${lockedName})`
                  : 'Matched board 820-01521 (A1932 / J140A)',
                matchedBoards: [isM1 ? '820-02016' : '820-01521'],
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
              boardNumbersSearched: [isM1 ? '820-02016' : '820-01521'],
              hint: `Locked strictly to active schematic '${lockedName}'.`,
            },
            railMeasurements: [
              {
                rail: 'PPBUS_G3H',
                nominalVoltage: '12.6V (with charger)',
                diodeModeRef: '0.410V – 0.460V',
                componentRef: 'F7000 / U7000',
                notes: 'Must stay rock-solid during SPI/NAND write spikes — attach 30W–67W charger on 2nd USB-C port.',
                foundInSchematic: true,
                schematicPages: [70],
              },
              {
                rail: 'PP3V3_S4_TPAD',
                nominalVoltage: '3.3V',
                diodeModeRef: '0.420V – 0.500V',
                componentRef: 'J6700',
                notes: 'Inspect J6700 pins for liquid corrosion; disconnect IPD flex to isolate 0x130C.',
                foundInSchematic: true,
                schematicPages: [49],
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
                schematicHint: `Check F7000 / U7000 PPBUS_G3H rail on ${lockedName} p.70.`,
              },
              {
                stepNumber: 2,
                phase: 'Hardware Isolation',
                title: 'Disconnect Trackpad/IPD Flex Cable (J6700)',
                action:
                  'Disconnect battery, unplug J6700 IPD flex, inspect under microscope for green corrosion on PP3V3_S4_TPAD / SPI_IPD pins, reconnect battery + charger, and retry Restore.',
                expectedResult: 'Restore bypasses faulty IPD bus pull-down and reaches BootedOS.',
                schematicHint: `${lockedName} Page 49 — J6700 (PP3V3_S4_TPAD, PP5V_S4_TPAD, SPI_IPD_*).`,
              },
            ],
            lockedSchematic: targetSchematic
              ? {
                  filename: lockedName,
                  path: `~/Library/Application Support/AppleDFU Workbench/schematics/${lockedName}`,
                  format: lockedName.endsWith('.pdf') ? 'pdf' : 'brd',
                  pageCount: 94,
                  boardNumbers: [isM1 ? '820-02016' : '820-01521'],
                  modelNumbers: [isM1 ? 'A2337' : 'A1932'],
                  netCount: 412,
                  componentCount: 1290,
                  strictMode: useStrict,
                  vaultDir: '~/Library/Application Support/AppleDFU Workbench/schematics',
                }
              : null,
            localLlmSummary: null,
          };
          setAnalysis(previewResult);
          setCompletedSteps({});
          if (previewResult.schematicMatches[0]?.pages[0]?.page) {
            setPdfPage(previewResult.schematicMatches[0].pages[0].page);
          }
          return;
        }

        const body: Record<string, unknown> = {
          ecid: selectedBoard || useStrict ? undefined : activeDevice?.ecid,
          logText: effectiveLog,
          panicText: panicText.trim() || undefined,
          productType: selectedBoard?.productType ?? (useStrict ? undefined : activeDevice?.productType),
          boardConfig: selectedBoard?.boardConfig ?? (useStrict ? undefined : activeDevice?.boardConfig),
          chipId: selectedBoard || useStrict ? undefined : activeDevice?.chipId,
          boardId: selectedBoard || useStrict ? undefined : activeDevice?.boardId,
          modelName: selectedBoard?.modelName ?? (useStrict ? undefined : activeDevice?.modelName),
          useLocalOllama,
          selectedSchematic: targetSchematic || undefined,
          strictSchematicOnly: useStrict,
        };

        // Keep ECID log auto-pull active even in strict schematic mode when a target is connected and log box is empty
        if (!effectiveLog && activeDevice?.ecid && !selectedBoard) {
          body.ecid = activeDevice.ecid;
        }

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
        setCompletedSteps({});
        const firstHitPage = data.schematicMatches[0]?.pages[0]?.page;
        if (firstHitPage && firstHitPage > 0) {
          setPdfPage(firstHitPage);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Offline AI Brain analysis failed.');
      } finally {
        setAnalyzing(false);
      }
    },
    [
      activeDevice,
      activeSchematicName,
      apiBaseUrl,
      authHeaders,
      boards,
      logText,
      panicText,
      previewMode,
      restoreJob?.logs,
      selectedBoardKey,
      strictSchematicOnly,
      useLocalOllama,
    ]
  );

  // Click any schematic in library -> save as active persistent schematic, load inline PDF/details, and auto-diagnose strictly against THAT schematic!
  const handleSelectAndLoadSchematic = async (filename: string) => {
    setLoadingActiveSchematic(true);
    setErrorMsg(null);
    setNetSearchQuery('');
    setNetSearchResults(null);
    setPdfPage(1);
    setShowInlinePdf(true);
    try {
      setActiveSchematicName(filename);
      setStrictSchematicOnly(true);

      let details: SchematicPreviewDetails | null = null;
      if (previewMode) {
        details = await fetchSchematicDetails(filename);
      } else {
        const res = await fetch(`${apiBaseUrl}/api/ai/schematics/active`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ filename }),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(err.detail || `Failed to load schematic ${filename}`);
        }
        const payload = (await res.json()) as {
          activeSchematic?: string | null;
          details?: SchematicPreviewDetails | null;
        };
        details = payload.details ?? (await fetchSchematicDetails(filename));
      }
      setActiveSchematicDetails(details);
      setInfoMsg(
        `Loaded "${filename}" into Offline AI Brain — diagnosing strictly against this schematic.`
      );
      await runAnalysis(filename, true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open schematic in AI Brain.');
    } finally {
      setLoadingActiveSchematic(false);
    }
  };

  const handleUnlockSchematic = async () => {
    setErrorMsg(null);
    setActiveSchematicName(null);
    setActiveSchematicDetails(null);
    setNetSearchQuery('');
    setNetSearchResults(null);
    if (!previewMode) {
      try {
        await fetch(`${apiBaseUrl}/api/ai/schematics/active`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ filename: null }),
        });
      } catch {
        // Non-fatal
      }
    }
    setInfoMsg('Unlocked schematic scope — AI Brain now auto-matches all indexed schematics.');
  };

  const handleSearchActiveSchematic = async (queryOverride?: string) => {
    const q = (queryOverride !== undefined ? queryOverride : netSearchQuery).trim();
    if (!activeSchematicName || !q) {
      setNetSearchResults(null);
      return;
    }
    if (queryOverride !== undefined) {
      setNetSearchQuery(queryOverride);
    }
    setSearchingNets(true);
    setErrorMsg(null);
    try {
      if (previewMode) {
        setNetSearchResults({
          filename: activeSchematicName,
          query: q,
          totalHits: 1,
          pages: [
            {
              page: q.toUpperCase().includes('PPBUS') ? 70 : 49,
              matchedNets: [q.toUpperCase()],
              matchedComponents: q.toUpperCase().includes('PPBUS') ? ['U7000', 'F7000'] : ['J6700'],
              snippet: `Preview hit for ${q.toUpperCase()} on ${activeSchematicName}`,
            },
          ],
        });
        setPdfPage(q.toUpperCase().includes('PPBUS') ? 70 : 49);
        return;
      }
      const res = await fetch(
        `${apiBaseUrl}/api/ai/schematics/search?filename=${encodeURIComponent(activeSchematicName)}&q=${encodeURIComponent(q)}&limit=15`,
        { headers: authHeaders() }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || 'Search failed.');
      }
      const data = (await res.json()) as SchematicSearchResponse;
      setNetSearchResults(data);
      if (data.pages[0]?.page) {
        setPdfPage(data.pages[0].page);
        setShowInlinePdf(true);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to search schematic.');
    } finally {
      setSearchingNets(false);
    }
  };

  const handleJumpToSchematicPage = (filename: string, page: number) => {
    const targetPage = Math.max(1, page);
    if (activeSchematicName !== filename) {
      setActiveSchematicName(filename);
      void fetchSchematicDetails(filename).then((d) => {
        if (d) setActiveSchematicDetails(d);
      });
    }
    setPdfPage(targetPage);
    setShowInlinePdf(true);
    pdfSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleRevealVault = async () => {
    if (previewMode) {
      setInfoMsg(
        'Persistent schematic vault: ~/Library/Application Support/AppleDFU Workbench/schematics'
      );
      return;
    }
    setRevealingVault(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/ai/schematics/reveal`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { vaultDir?: string; openedInFinder?: boolean };
        setInfoMsg(
          data.openedInFinder
            ? `Opened persistent schematic vault in Finder: ${data.vaultDir}`
            : `Persistent schematic vault folder: ${data.vaultDir}`
        );
      }
    } catch {
      setErrorMsg('Unable to reveal schematic vault folder.');
    } finally {
      setRevealingVault(false);
    }
  };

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
      let lastUploadedName: string | null = null;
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
        const payload = (await res.json().catch(() => ({}))) as {
          schematic?: { filename?: string };
        };
        lastUploadedName = payload.schematic?.filename || file.name;
        uploaded += 1;
      }
      await loadVaultAndStatus();
      if (uploaded === 1 && lastUploadedName) {
        // Automatically load & lock newly uploaded single schematic into AI Brain
        await handleSelectAndLoadSchematic(lastUploadedName);
      } else {
        setInfoMsg(
          `Saved ${uploaded} schematic files to persistent Application Support vault — click any file to load & lock in AI Brain.`
        );
      }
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
        setInfoMsg('Re-indexed persistent Application Support schematic vault and linked folders.');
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
        if (activeSchematicName === filename) {
          setActiveSchematicName(null);
          setActiveSchematicDetails(null);
          setNetSearchResults(null);
        }
        setInfoMsg(`Removed ${filename} from persistent schematic vault.`);
        await loadVaultAndStatus();
      }
    } catch {
      setErrorMsg(`Failed to delete ${filename}.`);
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
      ...(analysis.lockedSchematic
        ? [
            `Schematic  : LOCKED STRICTLY TO ${analysis.lockedSchematic.filename} (${analysis.lockedSchematic.boardNumbers.join(', ') || 'Custom'})`,
          ]
        : []),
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
        (r) =>
          `- ${r.rail}: ${r.nominalVoltage} | Diode: ${r.diodeModeRef} | Ref: ${r.componentRef}${r.foundInSchematic && r.schematicPages?.length ? ` [Verified p.${r.schematicPages.join(',')}]` : ''} (${r.notes})`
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

  const completedStepCount = useMemo(
    () =>
      (analysis?.diagnosticSteps ?? []).filter((s) => Boolean(completedSteps[s.stepNumber])).length,
    [analysis?.diagnosticSteps, completedSteps]
  );

  const activeIsPdf = Boolean(
    activeSchematicName && activeSchematicName.toLowerCase().endsWith('.pdf')
  );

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
                {activeSchematicName && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                    <Lock className="h-3 w-3" />
                    <span>Locked: {activeSchematicName}</span>
                  </span>
                )}
                {status?.localOllamaAvailable && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-400/40 bg-fuchsia-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-fuchsia-200">
                    <Sparkles className="h-3 w-3" />
                    <span>Local Ollama Ready</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--wb-text-secondary)] leading-relaxed max-w-3xl">
                Uploads are stored persistently in macOS Application Support.{' '}
                <strong className="text-slate-100">Click any schematic file</strong> to open it right
                here and lock the Offline AI Brain so every diagnosis, power-rail check, and page
                pinpoint runs strictly against that schematic.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRevealVault()}
              disabled={revealingVault}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/12 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <FolderSearch className="h-3.5 w-3.5" />
              <span>Reveal Vault in Finder</span>
            </button>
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
              System Vault Storage
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
              {status?.totalSchematics ?? schematics.length} files saved
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/25 px-3 py-2">
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)]">
              Active AI Scope
            </div>
            <div className="mt-0.5 font-mono text-xs font-bold text-amber-200 truncate">
              {activeSchematicName
                ? strictSchematicOnly
                  ? `Locked: ${activeSchematicName}`
                  : `Preferred: ${activeSchematicName}`
                : 'Auto-Match All Schematics'}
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
        <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/45 bg-rose-500/12 px-4 py-2.5 text-xs text-rose-200">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-300 hover:text-white"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {infoMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-200">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{infoMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setInfoMsg(null)}
            className="text-emerald-300 hover:text-white"
            aria-label="Dismiss notice"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Two-Column Grid: Analyzer Input + Persistent Schematic Library */}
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
                  {activeSchematicName && strictSchematicOnly
                    ? `From Locked Schematic`
                    : activeDevice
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

          {activeSchematicName && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <Lock className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                <span className="text-amber-100 truncate">
                  Strict Schematic Lock active:{' '}
                  <strong className="font-mono text-amber-200">{activeSchematicName}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleUnlockSchematic()}
                className="rounded-md border border-amber-300/40 bg-black/30 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/20 shrink-0"
              >
                Unlock / Auto-Match All
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-[var(--wb-text-secondary)]">
                Restore / cfgutil / iBridgeUpdater / AMRestore / USB-C Probe Log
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
                Enhance with Local Loopback Ollama (127.0.0.1:11434)
                {!status?.localOllamaAvailable && ' (not detected)'}
              </span>
            </label>

            <button
              type="button"
              onClick={() => void runAnalysis()}
              disabled={analyzing}
              className="inline-flex items-center gap-2 rounded-xl border border-fuchsia-400/50 bg-gradient-to-r from-fuchsia-600/80 via-violet-600/80 to-cyan-600/80 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-fuchsia-950/40 hover:brightness-110 disabled:opacity-55"
            >
              {analyzing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cpu className="h-4 w-4" />
              )}
              <span>
                {analyzing
                  ? 'Analyzing Board & Schematics...'
                  : activeSchematicName && strictSchematicOnly
                    ? 'Diagnose Against Loaded Schematic'
                    : 'Run Offline AI Board Analysis'}
              </span>
            </button>
          </div>
        </div>

        {/* Right: Persistent Application Support Schematic & Boardview Vault */}
        <div className="lg:col-span-5 wb-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-amber-300" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                2. Persistent Schematic Vault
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

          {/* Persistent System Folder Storage Indicator */}
          <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/8 px-2.5 py-2 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                <span>Saved Permanently in App System Folder</span>
              </span>
              <button
                type="button"
                onClick={() => void handleRevealVault()}
                className="font-mono text-[10px] text-amber-300 hover:underline shrink-0"
              >
                Open Folder →
              </button>
            </div>
            <div className="font-mono text-[10px] text-slate-300/90 truncate" title={status?.vaultDir}>
              {status?.vaultDir || '~/Library/Application Support/AppleDFU Workbench/schematics'}
            </div>
            <div className="text-[10px] text-slate-400">
              Click any file below to open it inline &amp; lock the AI Brain exclusively to that schematic.
            </div>
          </div>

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

          {/* Filter + Click-to-Load List */}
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

          <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
            {filteredSchematics.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/15 bg-black/20 p-4 text-center text-[11px] text-[var(--wb-text-muted)]">
                No schematics indexed yet. Upload PDFs/boardviews or link your local MacBook schematics folder.
              </div>
            ) : (
              filteredSchematics.map((s) => {
                const isLocked = activeSchematicName === s.filename;
                return (
                  <div
                    key={`${s.source}:${s.path}`}
                    onClick={() => void handleSelectAndLoadSchematic(s.filename)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void handleSelectAndLoadSchematic(s.filename);
                      }
                    }}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 cursor-pointer transition-colors ${
                      isLocked
                        ? 'border-amber-400/60 bg-amber-500/15 shadow-sm shadow-amber-950/40'
                        : 'border-white/10 bg-black/25 hover:border-cyan-400/45 hover:bg-white/6'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isLocked ? (
                          <Lock className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                        )}
                        <span className="font-mono text-[11px] font-semibold text-slate-100 truncate">
                          {s.filename}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--wb-text-muted)]">
                        {isLocked && (
                          <span className="rounded border border-amber-300/50 bg-amber-500/25 px-1.5 py-0.2 font-bold text-amber-100">
                            LOADED IN AI
                          </span>
                        )}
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
                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => void handleSelectAndLoadSchematic(s.filename)}
                        className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors ${
                          isLocked
                            ? 'border-amber-300/50 bg-amber-500/25 text-amber-100'
                            : 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                        }`}
                        title="Open schematic inside AI Brain & diagnose strictly against it"
                      >
                        {isLocked ? 'Active' : 'Open in AI'}
                      </button>
                      {!previewMode && (
                        <a
                          href={openSchematicUrl(s.filename)}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-md border border-white/12 bg-white/6 p-1 text-slate-300 hover:text-cyan-200 hover:bg-white/15"
                          title="Open raw file externally"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {s.source === 'vault' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteVaultFile(s.filename)}
                          className="rounded-md border border-white/12 bg-white/6 p-1 text-slate-400 hover:text-rose-300"
                          title="Delete from persistent vault"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Active Locked Schematic Workspace + Inline PDF Viewer + Net/IC Search */}
      {activeSchematicName && (
        <div
          ref={pdfSectionRef}
          className="wb-card p-5 space-y-4 border-amber-400/40 bg-gradient-to-b from-amber-500/6 via-transparent to-transparent"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3.5">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-200">
                  <Lock className="h-3 w-3" />
                  <span>Active Locked Schematic · AI Brain Diagnoses Strictly Against This File</span>
                </span>
                {activeSchematicDetails?.boardNumbers.map((bn) => (
                  <span
                    key={bn}
                    className="rounded border border-amber-400/35 bg-black/35 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200"
                  >
                    {bn}
                  </span>
                ))}
                {activeSchematicDetails?.modelNumbers.map((mn) => (
                  <span
                    key={mn}
                    className="rounded border border-cyan-400/35 bg-cyan-500/12 px-2 py-0.5 font-mono text-[10px] text-cyan-200"
                  >
                    {mn}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-amber-300 shrink-0" />
                <h3 className="font-mono text-sm font-bold text-slate-100 truncate">
                  {activeSchematicName}
                </h3>
                {loadingActiveSchematic && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                )}
              </div>
              {activeSchematicDetails && (
                <div className="font-mono text-[11px] text-[var(--wb-text-muted)]">
                  {activeSchematicDetails.pageCount} pages · {activeSchematicDetails.netCount}{' '}
                  indexed nets · {activeSchematicDetails.componentCount} components ·{' '}
                  {formatBytes(activeSchematicDetails.sizeBytes)}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeIsPdf && (
                <button
                  type="button"
                  onClick={() => setShowInlinePdf((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>{showInlinePdf ? 'Hide PDF Viewer' : 'Show PDF Viewer'}</span>
                </button>
              )}
              {!previewMode && (
                <a
                  href={openSchematicUrl(activeSchematicName, pdfPage)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open External (p.{pdfPage})</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => void handleUnlockSchematic()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-500/12 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
              >
                <X className="h-3.5 w-3.5" />
                <span>Unlock Schematic</span>
              </button>
            </div>
          </div>

          {/* Search Nets & Components Inside Active Schematic */}
          <div className="space-y-2.5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSearchActiveSchematic();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="relative flex-1 min-w-[240px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={netSearchQuery}
                  onChange={(e) => setNetSearchQuery(e.target.value)}
                  placeholder={`Search rails, nets, or ICs inside ${activeSchematicName} (e.g. PPBUS_G3H, U7800, CD3215, J6700)...`}
                  className="w-full rounded-lg border border-white/15 bg-black/40 pl-9 pr-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400/60 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingNets || !netSearchQuery.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/20 px-3.5 py-2 text-xs font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-45"
              >
                {searchingNets ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>Find in Schematic</span>
              </button>
              {netSearchResults && (
                <button
                  type="button"
                  onClick={() => {
                    setNetSearchQuery('');
                    setNetSearchResults(null);
                  }}
                  className="rounded-lg border border-white/12 bg-black/30 px-2.5 py-2 text-xs text-slate-300 hover:text-white"
                >
                  Clear
                </button>
              )}
            </form>

            {/* Quick Clickable Extracted Rails & ICs */}
            {activeSchematicDetails &&
              (activeSchematicDetails.powerRails.length > 0 ||
                activeSchematicDetails.keyComponents.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--wb-text-muted)] mr-1">
                    Quick Locate:
                  </span>
                  {activeSchematicDetails.powerRails.slice(0, 10).map((rail) => (
                    <button
                      key={rail}
                      type="button"
                      onClick={() => void handleSearchActiveSchematic(rail)}
                      className="rounded border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200 hover:bg-emerald-500/25"
                    >
                      {rail}
                    </button>
                  ))}
                  {activeSchematicDetails.keyComponents.slice(0, 10).map((ic) => (
                    <button
                      key={ic}
                      type="button"
                      onClick={() => void handleSearchActiveSchematic(ic)}
                      className="rounded border border-fuchsia-400/30 bg-fuchsia-500/10 px-1.5 py-0.5 font-mono text-[10px] text-fuchsia-200 hover:bg-fuchsia-500/25"
                    >
                      {ic}
                    </button>
                  ))}
                </div>
              )}

            {/* Net Search Results */}
            {netSearchResults && (
              <div className="rounded-xl border border-cyan-400/30 bg-black/30 p-3 space-y-2">
                <div className="font-mono text-[11px] text-cyan-200">
                  Found <strong>{netSearchResults.totalHits}</strong> page hit
                  {netSearchResults.totalHits === 1 ? '' : 's'} for &ldquo;
                  {netSearchResults.query}&rdquo; in {netSearchResults.filename}
                </div>
                {netSearchResults.pages.length === 0 ? (
                  <div className="text-xs text-slate-400">
                    No matching net or component text found in indexed PDF pages.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    {netSearchResults.pages.slice(0, 9).map((hit) => (
                      <button
                        key={hit.page}
                        type="button"
                        onClick={() => handleJumpToSchematicPage(activeSchematicName, hit.page)}
                        className={`text-left rounded-lg border p-2.5 transition-colors space-y-1 ${
                          pdfPage === hit.page
                            ? 'border-amber-400/60 bg-amber-500/15'
                            : 'border-white/10 bg-black/35 hover:border-cyan-400/45'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[11px] font-bold text-amber-200">
                            Page {hit.page}
                          </span>
                          <span className="font-mono text-[10px] text-cyan-300">View p.{hit.page} →</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {hit.matchedComponents.slice(0, 4).map((c) => (
                            <span
                              key={c}
                              className="rounded bg-fuchsia-500/20 px-1 py-0.2 font-mono text-[9px] text-fuchsia-200"
                            >
                              {c}
                            </span>
                          ))}
                          {hit.matchedNets.slice(0, 4).map((n) => (
                            <span
                              key={n}
                              className="rounded bg-emerald-500/20 px-1 py-0.2 font-mono text-[9px] text-emerald-200"
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                        {hit.snippet && (
                          <div className="font-mono text-[10px] text-slate-400 line-clamp-2">
                            {hit.snippet}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Embedded Inline PDF Viewer */}
          {activeIsPdf && showInlinePdf && (
            <div className="rounded-xl border border-white/15 bg-black/50 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-slate-900/90 px-3.5 py-2 font-mono text-[11px]">
                <span className="text-slate-200">
                  Inline Schematic PDF Viewer ·{' '}
                  <strong className="text-amber-300">Page {pdfPage}</strong>
                  {activeSchematicDetails?.pageCount
                    ? ` of ${activeSchematicDetails.pageCount}`
                    : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={pdfPage <= 1}
                    onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-white/15 bg-black/40 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-white/10 disabled:opacity-40"
                  >
                    ← Prev Page
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={activeSchematicDetails?.pageCount || 999}
                    value={pdfPage}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      if (!Number.isNaN(v) && v >= 1) setPdfPage(v);
                    }}
                    aria-label="Jump to schematic PDF page"
                    className="w-16 rounded border border-white/15 bg-black/60 px-2 py-0.5 text-center font-mono text-[11px] text-amber-200"
                  />
                  <button
                    type="button"
                    disabled={
                      Boolean(
                        activeSchematicDetails?.pageCount &&
                          pdfPage >= activeSchematicDetails.pageCount
                      )
                    }
                    onClick={() => setPdfPage((p) => p + 1)}
                    className="rounded border border-white/15 bg-black/40 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-white/10 disabled:opacity-40"
                  >
                    Next Page →
                  </button>
                </div>
              </div>
              {previewMode ? (
                <div className="flex h-64 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
                  <FileText className="h-8 w-8 text-amber-300/70" />
                  <div className="font-mono text-slate-200">
                    {activeSchematicName} — Page {pdfPage}
                  </div>
                  <p className="max-w-md text-[11px]">
                    In live macOS desktop mode, the embedded PDF renders directly here with automatic
                    page jumps from AI fault analysis and net searches.
                  </p>
                </div>
              ) : (
                <iframe
                  key={`${activeSchematicName}:${pdfPage}`}
                  src={openSchematicUrl(activeSchematicName, pdfPage)}
                  title={`Schematic PDF: ${activeSchematicName} Page ${pdfPage}`}
                  className="h-[520px] w-full bg-slate-950"
                />
              )}
            </div>
          )}
        </div>
      )}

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
                {analysis.lockedSchematic && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-100">
                    <Lock className="h-3 w-3" />
                    <span>Strict Schematic: {analysis.lockedSchematic.filename}</span>
                  </span>
                )}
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
                yet. Upload your schematic PDF into the persistent vault on the right and click it
                to load &amp; diagnose strictly against it.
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
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleJumpToSchematicPage(match.filename, match.pages[0]?.page || 1)
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                        >
                          <Eye className="h-3 w-3" />
                          <span>
                            View Inline
                            {match.pages[0]?.page ? ` (p.${match.pages[0].page})` : ''}
                          </span>
                        </button>
                        {!previewMode && (
                          <a
                            href={openSchematicUrl(match.filename, match.pages[0]?.page)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/30 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/10"
                            title="Open in new tab / external viewer"
                          >
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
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
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleJumpToSchematicPage(match.filename, pg.page)}
                                  className="text-[10px] text-amber-300 hover:underline font-mono font-semibold"
                                >
                                  Open Inline p.{pg.page} →
                                </button>
                                {!previewMode && (
                                  <a
                                    href={openSchematicUrl(match.filename, pg.page)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-slate-400 hover:text-cyan-200"
                                    title={`Open external page ${pg.page}`}
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </a>
                                )}
                              </div>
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
                      <th className="px-3 py-2">Schematic Verify</th>
                      <th className="px-3 py-2">Nominal Voltage</th>
                      <th className="px-3 py-2">Diode Mode Ref</th>
                      <th className="px-3 py-2">Component / Pin</th>
                      <th className="px-3 py-2">Bench Guidance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8 bg-black/20">
                    {analysis.railMeasurements.map((r) => {
                      const firstPage = r.schematicPages?.[0];
                      const jumpTargetFile =
                        analysis.lockedSchematic?.filename ??
                        analysis.schematicMatches[0]?.filename ??
                        activeSchematicName;
                      return (
                        <tr key={r.rail}>
                          <td className="px-3 py-2 font-mono font-semibold text-emerald-300 whitespace-nowrap">
                            {r.rail}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {r.foundInSchematic && firstPage && jumpTargetFile ? (
                              <button
                                type="button"
                                onClick={() => handleJumpToSchematicPage(jumpTargetFile, firstPage)}
                                className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                                title={`Jump to page ${firstPage} in ${jumpTargetFile}`}
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                <span>Verified p.{r.schematicPages?.slice(0, 2).join(',')}</span>
                              </button>
                            ) : r.foundInSchematic ? (
                              <span className="rounded border border-emerald-400/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] text-emerald-200">
                                Verified
                              </span>
                            ) : (
                              <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                Ref Guide
                              </span>
                            )}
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
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Step-by-Step Board Repair Procedure with Interactive Technician Checklist */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wrench className="h-4 w-4 text-emerald-300" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-200">
                  Step-by-Step Board-Level Diagnostic Procedure
                </h3>
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-emerald-300">
                <CheckSquare className="h-3.5 w-3.5" />
                <span>
                  {completedStepCount} / {analysis.diagnosticSteps.length} steps checked
                </span>
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {analysis.diagnosticSteps.map((step) => {
                const checked = Boolean(completedSteps[step.stepNumber]);
                return (
                  <label
                    key={step.stepNumber}
                    className={`rounded-xl border p-3.5 space-y-1.5 cursor-pointer transition-colors ${
                      checked
                        ? 'border-emerald-400/45 bg-emerald-500/10'
                        : 'border-white/10 bg-black/25 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                        Step {step.stepNumber} · {step.phase}
                      </span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setCompletedSteps((prev) => ({
                            ...prev,
                            [step.stepNumber]: !prev[step.stepNumber],
                          }))
                        }
                        className="rounded border-white/25 bg-black/40 text-emerald-400"
                      />
                    </div>
                    <div
                      className={`text-xs font-semibold ${
                        checked ? 'text-emerald-200 line-through' : 'text-slate-100'
                      }`}
                    >
                      {step.title}
                    </div>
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
                  </label>
                );
              })}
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
