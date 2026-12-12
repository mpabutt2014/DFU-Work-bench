export type DeviceMode = 'Normal' | 'Recovery' | 'DFU' | 'RestoreOS';

export type HardwareArchitecture = 'ibridge_t2' | 'apple_silicon' | 'ios' | 'unknown';

export type FirmwareKind = 'ibridge' | 'universal_mac' | 'ios' | 'other';

export type SerialSource = 'live' | 'cached' | 'manual' | 'unknown';

export type HistoryActionType = 'note' | 'dfu' | 'revive' | 'restore' | 'serial' | 'info_pull';

export type HistoryStatus = 'success' | 'warning' | 'error' | 'info';

export type SessionOutcome = 'passed' | 'failed' | 'active' | 'idle';

export type EcidLogMode = 'append' | 'new_file';

export type SerialBaudRate = 115200 | 230400 | 460800 | 921600;

export interface BootromRegisters {
  srtg?: string;
  cpfm?: string;
  scep?: string;
  sdom?: string;
  ibfl?: string;
  cprv?: string;
  nonc?: string;
  prod?: string;
  pwnd?: string;
}

export interface WorkflowBootStage {
  id: string;
  key:
    | 'securerom'
    | 'ibss'
    | 'ibec'
    | 'sep'
    | 'filesystem'
    | 'cryptex'
    | 'recoveryos'
    | 'seal';
  label: string;
  subtitle: string;
  thresholdPct: number;
  failureHints: string[];
  checkpointIds?: string[];
  hardwareComponents?: string[];
}

export interface DeviceWorkflowProfile {
  profileId: 'intel_t2' | 'apple_silicon' | 'ios' | 'unknown';
  displayName: string;
  shortBadge: string;
  firmwareClassLabel: string;
  requiredFirmwareKind: FirmwareKind;
  hostIsAppleSilicon: boolean;
  reviveEffect: string;
  restoreEffect: string;
  postRestoreNote: string;
  dfuPortHint: string;
  keyComboHint: string;
  hostCompatibilityNote: string;
  technicianChecklist: string[];
  supportedCommands: {
    enterDfuVdm: boolean;
    enterRecovery: boolean;
    restart: boolean;
    revive: boolean;
    restore: boolean;
    uart1v2Serial: boolean;
    idevicesyslog: boolean;
  };
  blockedCommandReasons: Record<string, string>;
  stages: WorkflowBootStage[];
  estimatedReviveLabel?: string;
  estimatedRestoreLabel?: string;
  requiredHostDiskGb?: number;
  tssRequestCount?: number;
  supportsAttestation?: boolean;
  payloadSummary?: string;
  reviveCheckpoints?: string[];
  restoreCheckpoints?: string[];
}


export interface DfuErrorDiagnosis {
  code: string;
  domain: string;
  title: string;
  stage: string;
  severity: 'hardware' | 'firmware' | 'cable' | 'network';
  rootCause: string;
  actions: string[];
  matchedLine?: string;
}

export interface SessionLogFileMeta {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface RepairHistoryEntry {
  id: string;
  attemptNumber?: number;
  timestamp: string;
  completedAt?: string | null;
  action: HistoryActionType;
  status: HistoryStatus;
  outcome?: 'passed' | 'failed' | 'info';
  summary: string;
  failureReason?: string | null;
  diagnosis?: DfuErrorDiagnosis | null;
  toolUsed?: string | null;
  buildId?: string | null;
  ipswFilename?: string | null;
  attemptLogFile?: string | null;
  logFile?: string | null;
  sessionLogFile?: string | null;
}

export interface ConnectedDevice {
  ecid: string;
  ecidDecimal: string;
  udid: string;
  productType: string;
  modelName: string;
  chipId: string;
  boardId: string;
  boardConfig?: string | null;
  boardModelLabel?: string | null;
  transitioning?: boolean;
  transitionState?: string | null;
  architecture?: HardwareArchitecture;
  chipFamily?: string;
  requiredFirmwareKind?: FirmwareKind;
  fallbackApiIdentifier?: string;
  recommendedIpsw?: string | null;
  recommendedIpswVersion?: string | null;
  recommendedIpswBuild?: string | null;
  recommendedIpswKind?: FirmwareKind;
  bootromRegisters?: BootromRegisters;
  mode: DeviceMode;
  serialNumber: string;
  serialSource: SerialSource;
  usbLocation: string;
  lastSyncedAt: string;
  repairNotes: string;
  historyCount: number;
  history: RepairHistoryEntry[];
  sessionCount: number;
  passedCount: number;
  failedCount: number;
  lastSessionStatus: SessionOutcome;
  activeSessionLogFile: string;
  sessionLogFiles: SessionLogFileMeta[];
  workflowProfile?: DeviceWorkflowProfile;
}

export interface DeviceDbRecord {
  ecid: string;
  ecidDecimal: string;
  serialNumber: string;
  productType: string;
  modelName: string;
  chipId: string;
  boardId: string;
  udid: string;
  firstSeen: string;
  lastSeen: string;
  repairNotes: string;
  history: RepairHistoryEntry[];
  sessionCount: number;
  passedCount: number;
  failedCount: number;
  lastSessionStatus: SessionOutcome;
  activeSessionLogFile: string;
  sessionLogFiles: SessionLogFileMeta[];
}

export interface IpswCacheEntry {
  filename: string;
  identifier: string;
  supportedDevices?: string[];
  version: string;
  buildId: string;
  sizeBytes: number;
  sha1: string;
  sha256?: string;
  verified: boolean;
  pinned?: boolean;
  signingStatus?: 'signed' | 'unsigned' | 'unknown';
  downloadedAt: string;
  localPath: string;
  source?: string;
  firmwareKind?: FirmwareKind;
}

export interface DiscoveredSystemIpsw extends IpswCacheEntry {
  alreadyInCache: boolean;
  sourceId: string;
  sourcePath: string;
}

export interface SystemScanFolder {
  id: string;
  label: string;
  path: string;
  exists: boolean;
  readable: boolean;
  foundCount: number;
  error: string | null;
}

export interface WorkbenchSettings {
  customFolders: string[];
  autoPullSystemIpsw: boolean;
  autoDownloadMissingIpsw: boolean;
  autoUpdateFirmware?: boolean;
  ecidLogMode: EcidLogMode;
  pinnedIpswFiles?: string[];
}

export interface SystemIpswScanResponse {
  folders: SystemScanFolder[];
  discovered: DiscoveredSystemIpsw[];
  summary?: {
    totalDiscovered: number;
    ibridgeCount: number;
    universalMacCount: number;
    spotlightExtraCount: number;
  };
  settings: WorkbenchSettings;
  timestamp: string;
}

export interface RemoteIpswUpdate {
  identifier: string;
  version: string;
  buildId: string;
  url: string;
  sha1: string;
  sha256?: string;
  sizeBytes: number;
  releaseDate: string;
  signed: boolean;
  source?: string;
}

export interface FirmwareAutoState {
  phase: 'idle' | 'scanning_local' | 'checking_apple' | 'downloading' | 'ready' | 'error';
  message: string;
  targetEcid: string | null;
  targetIdentifier: string | null;
  targetChipFamily: string | null;
  firmwareKind: string | null;
  selectedFilename: string | null;
  activeDownloadJobId: string | null;
  downloadProgress: number;
  remoteLatest: RemoteIpswUpdate | null;
  updateAvailable: boolean;
  lastCheckedAt: string | null;
}

export interface ActiveIpswDownload {
  jobId: string;
  filename: string;
  firmwareKind: string;
  version: string;
  buildId: string;
  progressPercent: number;
  status: string;
}

export type IpswUpdateStatus =
  | 'offline_cached'
  | 'up_to_date'
  | 'update_available'
  | 'no_local_cache';

export interface IpswStatusResponse {
  cacheDir: string;
  files: IpswCacheEntry[];
  matchingFiles: IpswCacheEntry[];
  ibridgeCount?: number;
  universalMacCount?: number;
  latestIbridge?: IpswCacheEntry | null;
  latestUniversalMac?: IpswCacheEntry | null;
  remoteLatest: RemoteIpswUpdate | null;
  updateStatus: IpswUpdateStatus;
  onlineError: string | null;
  firmwareAuto?: FirmwareAutoState | null;
  activeDownloads?: ActiveIpswDownload[];
  settings?: WorkbenchSettings;
  timestamp: string;
}

export type JobStatus = 'running' | 'completed' | 'failed';

export interface RestoreJobState {
  jobId: string;
  ecid: string;
  mode: 'dfu' | 'revive' | 'restore' | 'download';
  stage: string;
  stageKey?:
    | 'securerom'
    | 'ibss'
    | 'ibec'
    | 'sep'
    | 'filesystem'
    | 'cryptex'
    | 'recoveryos'
    | 'seal'
    | null;
  checkpointId?: string | null;
  checkpointName?: string | null;
  checkpointHardware?: string | null;
  transitionState?: string | null;
  attestationLevel?: string | null;
  sleepAssertionActive?: boolean;
  progressPercent: number;
  toolUsed: string;
  status: JobStatus;
  verdict?: 'passed' | 'failed' | null;
  attemptLogFile?: string | null;
  failureReason?: string | null;
  diagnosis?: DfuErrorDiagnosis | null;
  postRestoreVerification?: PostRestoreVerification | null;
  aiBoardAnalysis?: AiBoardAnalysis | null;
  logs: string[];
  startedAt?: string | null;
  updatedAt: string;
}

export type SerialSeverity = 'info' | 'warn' | 'error' | 'panic';

export type SerialCaptureMode =
  | 'usbc_dfu_stream'
  | 'usbc_port_watch'
  | 'ibridge_tail_stream'
  | 'iboot_usb_console'
  | 'attach'
  | 'reboot_serial'
  | 'idevicesyslog';

export interface SerialLogFrame {
  id: string;
  timestamp: string;
  source: 'uart' | 'syslog' | 'system' | 'usb-probe';
  line: string;
  severity: SerialSeverity;
  matchedTags: string[];
  activeLogFile?: string | null;
}

export interface SerialPortMeta {
  path: string;
  description: string;
  manufacturer: string;
  vid: string | null;
  pid: string | null;
  isAppleDebug: boolean;
}

export interface BridgeToolsStatus {
  macvdmtool: boolean;
  cfgutil: boolean;
  idevicerestore: boolean;
  irecovery: boolean;
  ideviceinfo: boolean;
  idevicesyslog: boolean;
  pyserial: boolean;
}

export interface BridgeHealth {
  status: string;
  version: string;
  hostName?: string;
  platform: string;
  osRelease?: string;
  arch: string;
  demoMode: boolean;
  tools: BridgeToolsStatus;
  paths: {
    ipswCache: string;
    deviceDb: string;
    ecidSessions?: string;
    serialLogs: string;
  };
  settings?: WorkbenchSettings;
  serialActive: boolean;
  serialPort: string | null;
  sleepAssertionActive?: boolean;
  timestamp: string;
}

export interface SavedSerialLogFile {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export type InfoPullProbeKey = 'dfu_recovery' | 'normal_usb' | 'serial_uart' | 'ecid_cache';

export type InfoPullStageStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'error';

export type InfoPullSerialSource =
  | 'live_normal'
  | 'live_recovery'
  | 'live_serial'
  | 'cached'
  | 'manual'
  | 'unavailable';

export interface InfoPullStageResult {
  id: InfoPullProbeKey;
  label: string;
  status: InfoPullStageStatus;
  durationMs: number;
  toolsChecked: string[];
  fieldsFoundCount: number;
  summary: string;
}

export interface DeviceInfoPullReport {
  pullId: string;
  timestamp: string;
  startedAt: string;
  detected: boolean;
  savedLogFile?: string | null;
  ecid: string;
  ecidDecimal: string;
  udid: string;
  serialNumber: string;
  serialSource: InfoPullSerialSource;
  modelName: string;
  productType: string;
  chipFamily: string;
  chipId: string;
  boardId: string;
  architecture: HardwareArchitecture;
  requiredFirmwareKind: FirmwareKind;
  mode: DeviceMode;
  usbLocation: string;
  osVersion: string;
  buildVersion: string;
  bridgeOsVersion: string;
  activationState: string;
  hardwarePlatform: string;
  hardwareModel: string;
  cpuArchitecture: string;
  deviceName: string;
  modelNumber: string;
  regionInfo: string;
  bootromRegisters: BootromRegisters;
  rawSources: string[];
  stages: InfoPullStageResult[];
  logs: string[];
  workflowProfile?: DeviceWorkflowProfile;
}

export interface InfoPullLiveState {
  pullId: string | null;
  running: boolean;
  stages: InfoPullStageResult[];
  logs: string[];
  report: DeviceInfoPullReport | null;
  error: string | null;
}

export interface PreflightCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface PreflightManifestVerification {
  matched: boolean;
  chipIdMatched: boolean;
  boardIdMatched: boolean;
  variantMatched: boolean;
  matchedVariant?: string | null;
  boardConfig?: string | null;
  recoveryOsPresent?: boolean;
  detail: string;
}

export interface PreflightReport {
  ready: boolean;
  ecid: string | null;
  usbSpeed: string | null;
  hubDetected: boolean;
  usbPdInfo: string | null;
  usbPdVoltage?: number | null;
  usbPdCurrent?: number | null;
  usbPdWatts?: number | null;
  usbLocationId?: string | null;
  freeDiskBytes: number;
  freeDiskGb: number;
  requiredDiskGb?: number;
  sleepAssertionAvailable?: boolean;
  frozenDuringRestore?: boolean;
  conflictingApps?: string[];
  tssReachable?: boolean | null;
  tssLatencyMs?: number | null;
  hostsHijackDetected?: boolean;
  hostMacosVersion?: string | null;
  manifestVerification?: PreflightManifestVerification | null;
  checks: PreflightCheckItem[];
  workflowProfile?: DeviceWorkflowProfile;
  timestamp: string;
}

export interface PanicFinding {
  id: string;
  subsystem: string;
  severity: 'critical' | 'high' | 'medium' | 'info';
  title: string;
  likelyCause: string;
  actions: string[];
  matchedLines: string[];
}

export interface PanicAnalysisReport {
  matched: boolean;
  panicType: string | null;
  soc: string | null;
  findings: PanicFinding[];
  summary: string;
}

export interface IpswSigningStatus {
  filename: string;
  identifier: string;
  buildId: string;
  signed: boolean | null;
  status: 'signed' | 'unsigned' | 'unknown';
  checkedAt: string;
  detail: string;
}


export interface AppUpdateStatus {
  currentVersion: string;
  repoSlug: string;
  status: 'idle' | 'checking' | 'up_to_date' | 'update_available' | 'installing' | 'error';
  latestVersion: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  dmgDownloadUrl: string | null;
  publishedAt: string | null;
  errorMessage: string | null;
  isTauriRuntime: boolean;
}

export type PermissionItemStatus =
  | 'granted'
  | 'needs_approval'
  | 'needs_settings_toggle'
  | 'missing_tool'
  | 'not_applicable';

export interface PermissionCheckItem {
  id: string;
  title: string;
  scope: string;
  required: boolean;
  status: PermissionItemStatus;
  canAutoGrant: boolean;
  settingsPane: 'full_disk_access' | 'usb_accessories' | 'privacy_root' | null;
  detail: string;
}

export interface PermissionDiagnosticReport {
  platform: string;
  arch: string;
  isMacOS: boolean;
  requiredReady: boolean;
  allReady: boolean;
  needsSetupGate: boolean;
  permanentVdmActive: boolean;
  items: PermissionCheckItem[];
  timestamp: string;
}

export interface PostRestoreVerification {
  status: 'verified_boot' | 'recovery_fallback' | 'dfu_loop' | 'restoreos_still_active' | 'unconfirmed';
  label: string;
  detail: string;
  observedMode: string | null;
  elapsedSeconds: number;
  checkedAt: string;
}

export interface SchematicPageHit {
  page: number;
  matchedNets: string[];
  matchedComponents: string[];
  snippet: string;
}

export interface SchematicMatchResult {
  filename: string;
  path: string;
  format: string;
  matchReason: string;
  matchedBoards: string[];
  pages: SchematicPageHit[];
  allMatchedNets: string[];
  allMatchedComponents: string[];
}

export interface RailMeasurementRef {
  rail: string;
  nominalVoltage: string;
  diodeModeRef: string;
  componentRef: string;
  notes: string;
  foundInSchematic?: boolean;
  schematicPages?: number[];
}

export interface LockedSchematicInfo {
  filename: string;
  path: string;
  format: string;
  pageCount: number;
  boardNumbers: string[];
  modelNumbers: string[];
  netCount: number;
  componentCount: number;
  strictMode: boolean;
  vaultDir: string;
}

export interface AiDiagnosticStep {
  stepNumber: number;
  phase: string;
  title: string;
  action: string;
  expectedResult: string;
  schematicHint: string;
}

export interface AiBoardAnalysis {
  analysisId: string;
  generatedAt: string;
  engine: string;
  offlineOnly: boolean;
  confidence: number;
  severity: 'critical' | 'warning' | 'info';
  deviceSummary: {
    modelName: string;
    productType: string;
    boardConfig: string | null;
    chipId: string | null;
    boardId: string | null;
    ecid: string | null;
    architecture: string;
    boardNumbers: string[];
    modelNumbers: string[];
    codename: string | null;
  };
  primaryFault: {
    subsystem: string;
    title: string;
    rootCause: string;
    evidence: string[];
    errorCodes: string[];
    checkpoints: string[];
  };
  secondarySuspects: Array<{
    subsystem: string;
    confidence: number;
    reason: string;
    targetNets: string[];
    targetComponents: string[];
  }>;
  schematicMatches: SchematicMatchResult[];
  schematicCoverage: {
    matchedCount: number;
    totalIndexed: number;
    boardNumbersSearched: string[];
    hint: string;
  };
  railMeasurements: RailMeasurementRef[];
  diagnosticSteps: AiDiagnosticStep[];
  lockedSchematic?: LockedSchematicInfo | null;
  localLlmSummary?: string | null;
}

export interface IndexedSchematicFile {
  filename: string;
  path: string;
  source: 'vault' | 'folder';
  format: string;
  sizeBytes: number;
  pageCount: number;
  boardNumbers: string[];
  modelNumbers: string[];
  codenames: string[];
  netCount: number;
  componentCount: number;
  indexedAt?: string;
}

export interface AiBrainStatusResponse {
  ready: boolean;
  offlineOnly: boolean;
  engine: string;
  vaultDir: string;
  folders: string[];
  totalSchematics: number;
  supportedBoardCount: number;
  activeSchematic?: string | null;
  vaultStorageMode?: string;
  localOllamaAvailable: boolean;
}

export interface SchematicPreviewPageSummary {
  page: number;
  netCount: number;
  componentCount: number;
  sampleNets: string[];
  sampleComponents: string[];
  snippet: string;
}

export interface SchematicPreviewDetails {
  filename: string;
  path: string;
  source: 'vault' | 'folder';
  format: string;
  sizeBytes: number;
  pageCount: number;
  boardNumbers: string[];
  modelNumbers: string[];
  codenames: string[];
  netCount: number;
  componentCount: number;
  powerRails: string[];
  keyComponents: string[];
  keyPages: SchematicPreviewPageSummary[];
  indexedAt?: string;
}

export interface SchematicSearchResponse {
  filename: string;
  query: string;
  totalHits: number;
  pages: SchematicPageHit[];
}

export type UsbProbeId =
  | 'ioreg_usb_tree'
  | 'usb_pd_power'
  | 'cfgutil_identity'
  | 'irecovery_bootrom'
  | 'iboot_env_pull'
  | 'iboot_cmd_exec'
  | 'amp_unified_log_pull'
  | 'usb_kernel_events_pull'
  | 'checkpoint_timeline_pull'
  | 'panic_crash_logs_pull'
  | 'vdm_serial_enable'
  | 'vdm_dfu_trigger'
  | 'vdm_reboot'
  | 'ncm_restore_stats'
  | 'ibridge_logs_tail'
  | 'idevice_diagnostics';

export interface UsbProbeResponse {
  ok: boolean;
  probeId: UsbProbeId;
  title: string;
  commandRun: string;
  passive: boolean;
  demoMode?: boolean;
  lines: string[];
  output: string;
}

export type WorkbenchPage =
  | 'active-target'
  | 'info-puller'
  | 'dfu-restore'
  | 'ipsw-manager'
  | 'serial-console'
  | 'ecid-sessions'
  | 'ai-brain'
  | 'dfu-guide';
