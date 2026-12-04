export type DeviceMode = 'Normal' | 'Recovery' | 'DFU';

export type SerialSource = 'live' | 'cached' | 'manual' | 'unknown';

export type HistoryActionType = 'note' | 'dfu' | 'revive' | 'restore' | 'serial';

export type HistoryStatus = 'success' | 'warning' | 'error' | 'info';

export interface RepairHistoryEntry {
  id: string;
  timestamp: string;
  action: HistoryActionType;
  status: HistoryStatus;
  summary: string;
  buildId?: string | null;
  ipswFilename?: string | null;
  logFile?: string | null;
}

export interface ConnectedDevice {
  ecid: string;
  ecidDecimal: string;
  udid: string;
  productType: string;
  modelName: string;
  chipId: string;
  boardId: string;
  mode: DeviceMode;
  serialNumber: string;
  serialSource: SerialSource;
  usbLocation: string;
  lastSyncedAt: string;
  repairNotes: string;
  historyCount: number;
  history: RepairHistoryEntry[];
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
  platform: string;
  arch: string;
  demoMode: boolean;
  tools: BridgeToolsStatus;
  paths: {
    ipswCache: string;
    deviceDb: string;
    serialLogs: string;
  };
  serialActive: boolean;
  serialPort: string | null;
  timestamp: string;
}

export interface SavedSerialLogFile {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export type WorkbenchTab = 'workbench' | 'logbook' | 'dfu-guide';
