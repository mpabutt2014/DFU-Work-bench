export type DeviceMode = 'Normal' | 'Recovery' | 'DFU' | 'RestoreOS';

export type HardwareArchitecture = 'ibridge_t2' | 'apple_silicon' | 'ios' | 'unknown';

export type FirmwareKind = 'ibridge' | 'universal_mac' | 'ios' | 'other';

export type SerialSource = 'live' | 'cached' | 'manual' | 'unknown';

export type HistoryActionType = 'note' | 'dfu' | 'revive' | 'restore' | 'serial';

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
  verified: boolean;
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
  ecidLogMode: EcidLogMode;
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
  sizeBytes: number;
  releaseDate: string;
  signed: boolean;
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
  timestamp: string;
}

export type JobStatus = 'running' | 'completed' | 'failed';

export interface RestoreJobState {
  jobId: string;
  ecid: string;
  mode: 'dfu' | 'revive' | 'restore' | 'download';
  stage: string;
  progressPercent: number;
  toolUsed: string;
  status: JobStatus;
  verdict?: 'passed' | 'failed' | null;
  attemptLogFile?: string | null;
  failureReason?: string | null;
  diagnosis?: DfuErrorDiagnosis | null;
  logs: string[];
  updatedAt: string;
}

export type SerialSeverity = 'info' | 'warn' | 'error' | 'panic';

export type SerialCaptureMode = 'attach' | 'reboot_serial' | 'idevicesyslog';

export interface SerialLogFrame {
  id: string;
  timestamp: string;
  source: 'uart' | 'syslog' | 'system';
  line: string;
  severity: SerialSeverity;
  matchedTags: string[];
  activeLogFile?: string | null;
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
  timestamp: string;
}

export interface SavedSerialLogFile {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export type WorkbenchPage =
  | 'active-target'
  | 'dfu-restore'
  | 'ipsw-manager'
  | 'serial-console'
  | 'ecid-sessions'
  | 'dfu-guide';
