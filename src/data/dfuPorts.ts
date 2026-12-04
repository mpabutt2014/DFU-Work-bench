import type {
  ConnectedDevice,
  DfuErrorDiagnosis,
  IpswStatusResponse,
  SerialLogFrame,
  SystemIpswScanResponse,
} from '../types';

export interface ChassisPortDef {
  id: string;
  label: string;
  isDfu: boolean;
  kind: 'magsafe' | 'usb-c' | 'ethernet' | 'hdmi' | 'power' | 'audio';
}

export interface DfuPortSpec {
  id: string;
  family: string;
  models: string;
  dfuPortLocation: string;
  cableNote: string;
  architecture: 'Apple Silicon' | 'Intel T2';
  firmwareRequired: 'UniversalMac IPSW' | 'iBridgeOS IPSW';
  chassisForm: 'macbook-left' | 'mac-desktop-rear' | 'imac-rear';
  ports: ChassisPortDef[];
  keyCombo: string;
  vdmSupported: boolean;
}

export const DFU_PORT_SPECS: DfuPortSpec[] = [
  {
    id: 'mba-as',
    family: 'MacBook Air (Apple Silicon)',
    models: 'M1 (2020), M2 (2022–2023), M3 (2024), M4 (2025)',
    dfuPortLocation: 'Left edge — Rear Thunderbolt/USB-C port (closest to hinge / MagSafe 3)',
    cableNote: 'USB 3.x SuperSpeed or passive Thunderbolt 3/4 data cable (direct host-to-target)',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: 'Power 1s → Hold Power + L-Ctrl + L-Opt + R-Shift (10s) → Hold Power only (10s)',
    vdmSupported: true,
  },
  {
    id: 'mbp-14-16-as',
    family: 'MacBook Pro 14" & 16" (Apple Silicon)',
    models: 'M1 Pro/Max, M2 Pro/Max, M3/Pro/Max, M4/Pro/Max',
    dfuPortLocation: 'Left edge — Rear Thunderbolt port (immediately beside MagSafe 3)',
    cableNote: 'Connect directly to host Mac DFU/Thunderbolt port; bypass hubs and docks',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
      { id: 'aux', label: '3.5mm Audio', isDfu: false, kind: 'audio' },
    ],
    keyCombo: 'Power 1s → Hold Power + L-Ctrl + L-Opt + R-Shift (10s) → Hold Power only (10s)',
    vdmSupported: true,
  },
  {
    id: 'mbp-13-as',
    family: 'MacBook Pro 13" (Apple Silicon)',
    models: 'M1 (2020), M2 (2022) — 2 Thunderbolt ports',
    dfuPortLocation: 'Left edge — Rear port (closest to display hinge)',
    cableNote: 'SuperSpeed USB-C data cable required for USB-PD VDM & 1.2V UART',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: 'Power 1s → Hold Power + L-Ctrl + L-Opt + R-Shift (10s) → Hold Power only (10s)',
    vdmSupported: true,
  },
  {
    id: 'mbp-t2',
    family: 'MacBook Pro 13" & 16" (Intel T2)',
    models: '2018–2020 T2 Security Chip (iBridge2,x — ChipID 0x8012)',
    dfuPortLocation: 'Left edge — Front port (closest to trackpad / user)',
    cableNote: 'T2 BridgeOS Revive/Restore via cfgutil or idevicerestore using iBridge IPSW',
    architecture: 'Intel T2',
    firmwareRequired: 'iBridgeOS IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB Rear', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB / T2 DFU', isDfu: true, kind: 'usb-c' },
    ],
    keyCombo: 'Press Power → Hold R-Shift + L-Opt + L-Ctrl + Power (3s) → Release keys, hold Power',
    vdmSupported: true,
  },
  {
    id: 'mini-m1-m2',
    family: 'Mac mini (M1 / M2 / M2 Pro)',
    models: 'Macmini9,1, Mac14,3, Mac14,12',
    dfuPortLocation: 'Rear I/O — Thunderbolt port closest to Ethernet jack',
    cableNote: 'Hold Power while plugging AC cord in; release after 3s (amber LED)',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'pwr', label: 'AC Power', isDfu: false, kind: 'power' },
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
      { id: 'hdmi', label: 'HDMI', isDfu: false, kind: 'hdmi' },
    ],
    keyCombo: 'Unplug AC → Hold Power button → Reconnect AC → Hold 3s until amber status LED',
    vdmSupported: true,
  },
  {
    id: 'mini-m4',
    family: 'Mac mini (M4 / M4 Pro)',
    models: 'Mac16,10, Mac16,11',
    dfuPortLocation: 'Rear I/O — Center Thunderbolt port (Port 2 of 3)',
    cableNote: 'Front USB-C ports are NOT wired to BootROM DFU controller',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
      { id: 'hdmi', label: 'HDMI', isDfu: false, kind: 'hdmi' },
      { id: 'tb1', label: 'TB Port 1', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB / DFU Center', isDfu: true, kind: 'usb-c' },
      { id: 'tb3', label: 'TB Port 3', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: 'Unplug AC → Hold Power button → Reconnect AC → Hold 3s until amber LED blinks',
    vdmSupported: true,
  },
  {
    id: 'studio-as',
    family: 'Mac Studio (M1 / M2 / M3 / M4)',
    models: 'Mac13,1, Mac13,2, Mac14,13, Mac14,14',
    dfuPortLocation: 'Rear I/O — Thunderbolt port closest to the power button',
    cableNote: 'Front USB-C / SD ports do not carry DFU or 1.2V UART signals',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
      { id: 'tb3', label: 'TB Port 3', isDfu: false, kind: 'usb-c' },
      { id: 'tb4', label: 'TB Port 4', isDfu: false, kind: 'usb-c' },
      { id: 'eth', label: '10GbE', isDfu: false, kind: 'ethernet' },
    ],
    keyCombo: 'Unplug AC → Hold Power button → Plug AC back in → Hold 3s until amber LED',
    vdmSupported: true,
  },
  {
    id: 'imac-24-as',
    family: 'iMac 24" (Apple Silicon)',
    models: 'M1 (2021), M3 (2023), M4 (2024)',
    dfuPortLocation: 'Rear lower edge — Port closest to the magnetic power cord',
    cableNote: 'Verify SuperSpeed data capability (Apple braided charge cable will fail VDM)',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'imac-rear',
    ports: [
      { id: 'pwr', label: 'Mag Power', isDfu: false, kind: 'power' },
      { id: 'tb1', label: 'TB / DFU Port', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Port 2', isDfu: false, kind: 'usb-c' },
      { id: 'usb3', label: 'USB-C 3', isDfu: false, kind: 'usb-c' },
      { id: 'usb4', label: 'USB-C 4', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: 'Unplug magnetic power → Hold Power → Reattach magnetic power → Hold 3s',
    vdmSupported: true,
  },
];

export const DFU_ERROR_CATALOG: DfuErrorDiagnosis[] = [
  {
    code: '4013',
    domain: 'AMRestoreErrorDomain',
    title: 'USB Enumeration Lost During RestoreOS / NAND Handoff',
    stage: 'iBEC → RestoreOS / NAND',
    severity: 'hardware',
    rootCause:
      'Target dropped off the USB bus after iBEC booted. Common causes: shorted NAND power rail (PP2V5_NAND), failed ANS2/T2 NAND chip, or intermittent USB-C cable/port.',
    actions: [
      'Replace cable with a short, direct SuperSpeed USB-C / passive Thunderbolt 3/4 cable (no hubs).',
      'Attach 115200-baud UART console before retrying to capture the exact iBoot/ANS2 panic line.',
      'Measure PP2V5_NAND / PP0V9_NAND / PP1V8_SSD rails and inspect CD3217/SN2501 USB-C controllers.',
    ],
  },
  {
    code: '4042',
    domain: 'AMRestoreErrorDomain',
    title: 'DFU / Recovery Handoff Rejected by Target SoC',
    stage: 'SecureROM → iBSS',
    severity: 'firmware',
    rootCause:
      'Host could not transition the target from DFU to Recovery/RestoreOS — frequent on Apple Silicon Macs when macOS host is older than target IPSW or cable is in wrong port.',
    actions: [
      'Confirm cable is plugged into the designated DFU port (left-rear on M-series MacBooks, left-front on Intel T2).',
      'Update host macOS / Apple Configurator / MobileDevice.framework to match or exceed target IPSW version.',
      'Attempt Erase & Restore if Revive repeatedly fails with 4042 on a corrupted APFS Preboot volume.',
    ],
  },
  {
    code: '4014',
    domain: 'AMRestoreErrorDomain',
    title: 'SoC Failed to Boot iBSS / DRAM Initialization Fault',
    stage: 'SecureROM → iBSS',
    severity: 'hardware',
    rootCause:
      'Target acknowledged DFU but hung before iBEC enumerated. Points to LPDDR/SoC power rail instability, corrupt SPI NOR (SoC ROM), or weak USB-C VBUS.',
    actions: [
      'Ensure target Mac has its own AC charger connected (or healthy battery >20%) during DFU.',
      'Verify host port delivers clean data lines without dongles or adapters.',
      'Capture 1.2V UART serial log to check whether SecureROM halts before DRAM calibration.',
    ],
  },
  {
    code: '9',
    domain: 'AMRestoreErrorDomain',
    title: 'Unexpected USB Disconnect / NAND Write Timeout',
    stage: 'RestoreOS → APFS / NAND',
    severity: 'hardware',
    rootCause:
      'USB transport timed out mid-flash. Occurs when target resets due to NAND write failure, SoC thermal/PMU brownout, or loose USB-C receptacle.',
    actions: [
      'Test a fresh USB-C port on the host Mac and inspect the target DFU receptacle for debris/bent pins.',
      'Check battery/charger supply on target Mac so VBUS never sags under NAND erase load.',
      'Inspect UART serial output for ANS2 NVMe timeout or PMU brownout panic.',
    ],
  },
  {
    code: '21',
    domain: 'AMRestoreErrorDomain',
    title: 'Invalid Boot Stage or Firmware Architecture Mismatch',
    stage: 'iBSS / APTicket Validation',
    severity: 'firmware',
    rootCause:
      'Target rejected the uploaded iBSS image — typically caused by mismatched IPSW (e.g., UniversalMac on T2 or vice versa), tampered IPSW, or host firewall intercepting TSS.',
    actions: [
      'Verify firmware class matches SoC: Intel T2 (0x8012) requires iBridge IPSW; M1–M4 requires UniversalMac IPSW.',
      'Re-verify IPSW SHA-1 hash in Local IPSW Manager and re-pull if corrupted.',
      'Disable VPN/proxy/Little Snitch rules blocking gs.apple.com during TSS signing.',
    ],
  },
  {
    code: '75',
    domain: 'AMRestoreErrorDomain',
    title: 'APFS System Volume / Preboot Mount Failure During Revive',
    stage: 'RestoreOS → APFS Preboot',
    severity: 'firmware',
    rootCause:
      'Revive could not mount or repair the existing encrypted APFS Preboot/Recovery container without erasing user data.',
    actions: [
      'Retry Revive once with the latest signed UniversalMac / iBridge IPSW.',
      'If 75 persists, the Preboot metadata or SEP keybag is unrecoverable — switch to Erase & Restore.',
    ],
  },
  {
    code: '3194',
    domain: 'AMRestoreErrorDomain',
    title: 'Apple TSS Signing Server Rejected IPSW Build',
    stage: 'TSS Personalization (gs.apple.com)',
    severity: 'network',
    rootCause:
      'Selected IPSW build is no longer signed by Apple or host cannot reach gs.apple.com (DNS, /etc/hosts override, or offline host).',
    actions: [
      'Run Check Apple API / Auto-Resolve in Local IPSW Manager to fetch the latest signed build.',
      'Check /etc/hosts for stale gs.apple.com entries and confirm internet access on host Mac.',
    ],
  },
  {
    code: '53',
    domain: 'AMRestoreErrorDomain',
    title: 'Touch ID / SEP Biometric Enclave Verification Failure',
    stage: 'SEP Firmware Personalization',
    severity: 'hardware',
    rootCause:
      'SEP could not validate the paired Touch ID sensor or Mesa flex cable during restore verification.',
    actions: [
      'Inspect Touch ID / Power button flex connector on logic board for liquid damage or loose seating.',
      'Check UART log for AppleMesa / SEPOS calibration failure lines.',
    ],
  },
  {
    code: '14',
    domain: 'AMRestoreErrorDomain',
    title: 'Corrupted IPSW Archive or USB Transfer Checksum Error',
    stage: 'IPSW Extraction / USB Bulk Transfer',
    severity: 'cable',
    rootCause:
      'IPSW payload failed integrity check during streaming to target, or USB bulk transfer dropped packets.',
    actions: [
      'Delete the cached IPSW and re-download fresh from Apple CDN with SHA-1 verification.',
      'Swap to a shorter shielded USB 3.x / Thunderbolt cable directly into the host Mac.',
    ],
  },
  {
    code: '2009',
    domain: 'AMRestoreErrorDomain',
    title: 'USB Interface Claim / Host Bus Communication Failure',
    stage: 'USB Enumeration',
    severity: 'cable',
    rootCause:
      'macOS usbmuxd or Apple Configurator failed to claim the USB DFU interface, often caused by a hub, VM passthrough, or competing Finder/Configurator window.',
    actions: [
      'Quit Finder restore sheets and Apple Configurator GUI while running cfgutil from the workbench.',
      'Connect host-to-target directly without any hub, adapter, or docking station.',
    ],
  },
  {
    code: '100',
    domain: 'AMRestoreErrorDomain',
    title: 'RestoreOS Failed to Boot After iBEC Transfer',
    stage: 'iBEC → RestoreOS',
    severity: 'hardware',
    rootCause:
      'Kernelcache/RestoreOS could not initialize on the target SoC — often a logic board sensor/PMU/NAND initialization hang.',
    actions: [
      'Enable 1.2V UART serial logging via macvdmtool and re-run restore to read the exact kernel panic.',
      'Check board rails and peripheral flexes (trackpad, lid angle sensor, Touch Bar on T2).',
    ],
  },
  {
    code: '4005',
    domain: 'AMRestoreErrorDomain',
    title: 'Target Forced Reboot Into DFU Mid-Restore',
    stage: 'RestoreOS Transition',
    severity: 'hardware',
    rootCause:
      'Target panicked and fell back into BootROM DFU while RestoreOS was initializing.',
    actions: [
      'Verify host macOS is up to date and retry with a known-good SuperSpeed USB-C cable.',
      'Capture serial debug logs to identify whether PMU, SEP, or NAND triggered the watchdog reset.',
    ],
  },
  {
    code: 'VDM-HPM',
    domain: 'AppleHPM / USB-PD VDM',
    title: 'USB-PD Vendor Defined Message Rejected or Unsupported Cable',
    stage: 'USB-PD VDM Trigger',
    severity: 'cable',
    rootCause:
      'macvdmtool could not send the Apple proprietary VDM packet over CC/SBU lines (charge-only cable, Intel host without AppleHPM, or missing sudo).',
    actions: [
      'Use a SuperSpeed USB 3.x or passive Thunderbolt 3/4 data cable (not Apple’s white 2.0 charging cable).',
      'Enable macOS Admin Elevation toggle for root AppleHPM access, or use manual key combo on Intel hosts.',
    ],
  },
];

export function decodeDfuErrorLocally(input: string): DfuErrorDiagnosis | null {
  const clean = input.trim();
  if (!clean) return null;
  const low = clean.toLowerCase();

  // Direct code match first
  const exactCode = DFU_ERROR_CATALOG.find(
    (entry) => entry.code.toLowerCase() === low || `error ${entry.code}`.toLowerCase() === low
  );
  if (exactCode) return exactCode;

  // Regex extraction from raw cfgutil / AMRestoreErrorDomain / console logs
  const patterns = [
    /AMRestoreErrorDomain[^0-9-]*(-?\d{1,5})/i,
    /AMSupport[A-Za-z0-9_]*error[^0-9-]*(-?\d{1,5})/i,
    /\berror\s*(?:code)?\s*[:=(#\s]\s*(-?\d{1,5})\b/i,
    /\b(4013|4014|4042|4005|3194|2009|100|75|53|21|14|9)\b/,
  ];
  for (const pat of patterns) {
    const m = clean.match(pat);
    if (m && m[1]) {
      const code = m[1].replace(/^-/, '');
      const found = DFU_ERROR_CATALOG.find((e) => e.code === code);
      if (found) return found;
    }
  }

  if (low.includes('vdm') || low.includes('applehpm') || low.includes('macvdmtool')) {
    return DFU_ERROR_CATALOG.find((e) => e.code === 'VDM-HPM') ?? null;
  }
  if (low.includes('nand') || low.includes('ans2')) {
    return DFU_ERROR_CATALOG.find((e) => e.code === '4013') ?? null;
  }
  if (low.includes('tss') || low.includes('gs.apple.com') || low.includes('signed')) {
    return DFU_ERROR_CATALOG.find((e) => e.code === '3194') ?? null;
  }

  // Keyword match across title/rootCause
  return (
    DFU_ERROR_CATALOG.find(
      (e) =>
        e.title.toLowerCase().includes(low) ||
        e.stage.toLowerCase().includes(low) ||
        e.rootCause.toLowerCase().includes(low)
    ) ?? null
  );
}

export const SERIAL_FILTER_TAGS = [
  'panic',
  'iBoot',
  'SEP',
  'NAND',
  'PMU',
  'error',
  'BridgeOS',
] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx >= 3 ? 2 : idx >= 1 ? 1 : 0)} ${units[idx]}`;
}

export function formatTimestampShort(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatDateShort(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

/* Interactive Lab Preview fixtures (used ONLY when user explicitly opens Interactive Preview while local bridge :8765 is offline) */
export const PREVIEW_DEVICES: ConnectedDevice[] = [
  {
    ecid: '0x000F9210A47B1104',
    ecidDecimal: '4382725216080132',
    udid: '00008103-001428C11A02801E',
    productType: 'MacBookAir10,1',
    modelName: 'MacBook Air (M1, 2020)',
    chipId: '0x8103',
    boardId: '0x22',
    architecture: 'apple_silicon',
    chipFamily: 'Apple M1 (T8103)',
    requiredFirmwareKind: 'universal_mac',
    fallbackApiIdentifier: 'MacBookAir10,1',
    recommendedIpsw: 'UniversalMac_15.1.1_24B91_Restore.ipsw',
    recommendedIpswVersion: '15.1.1',
    recommendedIpswBuild: '24B91',
    recommendedIpswKind: 'universal_mac',
    bootromRegisters: {
      srtg: 'iBoot-5281.0.0.100.45',
      cpfm: '0x03 (Production)',
      scep: '0x01',
      sdom: '0x01 (Darwin)',
      ibfl: '0x3C',
      cprv: '0x11',
      prod: 'Production',
    },
    mode: 'DFU',
    serialNumber: 'FVFHX2M4Q6LR',
    serialSource: 'cached',
    usbLocation: '0x02100000 (Left Rear DFU Port)',
    lastSyncedAt: new Date().toISOString(),
    repairNotes: 'Arrived no-boot after interrupted macOS update. 20V 0.08A draw on USB-C ammeter; entered DFU cleanly via VDM.',
    historyCount: 2,
    sessionCount: 2,
    passedCount: 1,
    failedCount: 1,
    lastSessionStatus: 'passed',
    activeSessionLogFile: 'ECID_000F9210A47B1104_revive_attempt2.log',
    sessionLogFiles: [
      {
        filename: 'ECID_000F9210A47B1104_revive_attempt2.log',
        sizeBytes: 18420,
        modifiedAt: new Date(Date.now() - 12 * 60000).toISOString(),
      },
      {
        filename: 'ECID_000F9210A47B1104_revive_attempt1.log',
        sizeBytes: 9120,
        modifiedAt: new Date(Date.now() - 48 * 60000).toISOString(),
      },
    ],
    history: [
      {
        id: 'att-m1-2',
        attemptNumber: 2,
        timestamp: new Date(Date.now() - 14 * 60000).toISOString(),
        completedAt: new Date(Date.now() - 12 * 60000).toISOString(),
        action: 'revive',
        status: 'success',
        outcome: 'passed',
        summary: 'Revive (Preserve Data) passed via cfgutil — BootROM & SEP sealed cleanly',
        toolUsed: 'cfgutil',
        ipswFilename: 'UniversalMac_15.1.1_24B91_Restore.ipsw',
        attemptLogFile: 'ECID_000F9210A47B1104_revive_attempt2.log',
      },
      {
        id: 'att-m1-1',
        attemptNumber: 1,
        timestamp: new Date(Date.now() - 50 * 60000).toISOString(),
        completedAt: new Date(Date.now() - 48 * 60000).toISOString(),
        action: 'revive',
        status: 'error',
        outcome: 'failed',
        summary: 'Revive failed via cfgutil (rc=1)',
        failureReason: 'AMRestoreErrorDomain error 4042 — Gave up waiting for device to transition to Recovery.',
        diagnosis: DFU_ERROR_CATALOG.find((e) => e.code === '4042') ?? null,
        toolUsed: 'cfgutil',
        ipswFilename: 'UniversalMac_15.1.1_24B91_Restore.ipsw',
        attemptLogFile: 'ECID_000F9210A47B1104_revive_attempt1.log',
      },
    ],
  },
  {
    ecid: '0x001C88407F2A0918',
    ecidDecimal: '8031109964040472',
    udid: '00008012-000B41C20E20001E',
    productType: 'iBridge2,14',
    modelName: 'Apple T2 Security Chip (MacBook Pro 16" 2019)',
    chipId: '0x8012',
    boardId: '0x08',
    architecture: 'ibridge_t2',
    chipFamily: 'Apple T2 Security Chip (iBridgeOS)',
    requiredFirmwareKind: 'ibridge',
    fallbackApiIdentifier: 'iBridge2,14',
    recommendedIpsw: 'iBridge2,1_8.5_21P5072_Restore.ipsw',
    recommendedIpswVersion: '8.5',
    recommendedIpswBuild: '21P5072',
    recommendedIpswKind: 'ibridge',
    bootromRegisters: {
      srtg: 'iBoot-3401.0.0.1.16',
      cpfm: '0x03 (Production)',
      scep: '0x01',
      sdom: '0x01 (Darwin)',
      ibfl: '0x3C',
      cprv: '0x10',
      prod: 'Production',
    },
    mode: 'DFU',
    serialNumber: 'C02ZK3B8MD6T',
    serialSource: 'cached',
    usbLocation: '0x01100000 (Left Front T2 DFU Port)',
    lastSyncedAt: new Date().toISOString(),
    repairNotes: 'Stuck in 5V/20V loop after BridgeOS crash. Auto-matched iBridge2,1_8.5_21P5072_Restore.ipsw.',
    historyCount: 1,
    sessionCount: 1,
    passedCount: 0,
    failedCount: 1,
    lastSessionStatus: 'failed',
    activeSessionLogFile: 'ECID_001C88407F2A0918_revive_attempt1.log',
    sessionLogFiles: [
      {
        filename: 'ECID_001C88407F2A0918_revive_attempt1.log',
        sizeBytes: 12040,
        modifiedAt: new Date(Date.now() - 25 * 60000).toISOString(),
      },
    ],
    history: [
      {
        id: 'att-t2-1',
        attemptNumber: 1,
        timestamp: new Date(Date.now() - 27 * 60000).toISOString(),
        completedAt: new Date(Date.now() - 25 * 60000).toISOString(),
        action: 'revive',
        status: 'error',
        outcome: 'failed',
        summary: 'Revive (Preserve Data) failed via cfgutil (rc=1)',
        failureReason: 'AMRestoreErrorDomain error 4013 — Lost USB link during ANS2 NAND handoff.',
        diagnosis: DFU_ERROR_CATALOG.find((e) => e.code === '4013') ?? null,
        toolUsed: 'cfgutil',
        ipswFilename: 'iBridge2,1_8.5_21P5072_Restore.ipsw',
        attemptLogFile: 'ECID_001C88407F2A0918_revive_attempt1.log',
      },
    ],
  },
];

export const PREVIEW_IPSW_STATUS: IpswStatusResponse = {
  cacheDir: './ipsw_cache',
  files: [
    {
      filename: 'UniversalMac_15.1.1_24B91_Restore.ipsw',
      identifier: 'MacBookAir10,1',
      supportedDevices: ['MacBookAir10,1', 'MacBookPro18,1', 'Mac15,6', 'Mac16,10'],
      version: '15.1.1',
      buildId: '24B91',
      sizeBytes: 14_820_400_128,
      sha1: '8a4e921b0c4f82e3d901a712c9a6302f4b18e7c4',
      verified: true,
      downloadedAt: new Date(Date.now() - 86400_000).toISOString(),
      localPath: './ipsw_cache/UniversalMac_15.1.1_24B91_Restore.ipsw',
      source: 'Apple Configurator Cache (Auto-Linked)',
      firmwareKind: 'universal_mac',
    },
    {
      filename: 'iBridge2,1_8.5_21P5072_Restore.ipsw',
      identifier: 'iBridge2,14',
      supportedDevices: ['iBridge2,1', 'iBridge2,14', 'iBridge2,16', 'iBridge2,19'],
      version: '8.5',
      buildId: '21P5072',
      sizeBytes: 632_400_896,
      sha1: '4f1c2e9d87b1203fa5c77e12a98810bc554e92a1',
      verified: true,
      downloadedAt: new Date(Date.now() - 172800_000).toISOString(),
      localPath: './ipsw_cache/iBridge2,1_8.5_21P5072_Restore.ipsw',
      source: 'Finder Restore Cache (Auto-Linked)',
      firmwareKind: 'ibridge',
    },
  ],
  matchingFiles: [],
  ibridgeCount: 1,
  universalMacCount: 1,
  latestIbridge: {
    filename: 'iBridge2,1_8.5_21P5072_Restore.ipsw',
    identifier: 'iBridge2,14',
    version: '8.5',
    buildId: '21P5072',
    sizeBytes: 632_400_896,
    sha1: '4f1c2e9d87b1203fa5c77e12a98810bc554e92a1',
    verified: true,
    downloadedAt: new Date(Date.now() - 172800_000).toISOString(),
    localPath: './ipsw_cache/iBridge2,1_8.5_21P5072_Restore.ipsw',
    source: 'Finder Restore Cache (Auto-Linked)',
    firmwareKind: 'ibridge',
  },
  latestUniversalMac: {
    filename: 'UniversalMac_15.1.1_24B91_Restore.ipsw',
    identifier: 'MacBookAir10,1',
    version: '15.1.1',
    buildId: '24B91',
    sizeBytes: 14_820_400_128,
    sha1: '8a4e921b0c4f82e3d901a712c9a6302f4b18e7c4',
    verified: true,
    downloadedAt: new Date(Date.now() - 86400_000).toISOString(),
    localPath: './ipsw_cache/UniversalMac_15.1.1_24B91_Restore.ipsw',
    source: 'Apple Configurator Cache (Auto-Linked)',
    firmwareKind: 'universal_mac',
  },
  remoteLatest: null,
  updateStatus: 'up_to_date',
  onlineError: null,
  timestamp: new Date().toISOString(),
};

export const PREVIEW_SYSTEM_SCAN: SystemIpswScanResponse = {
  folders: [
    {
      id: 'apple_configurator',
      label: 'Apple Configurator Cache',
      path: '~/Library/Group Containers/K36BKF7T3D.group.com.apple.configurator/Library/Caches/Firmware',
      exists: true,
      readable: true,
      foundCount: 1,
      error: null,
    },
    {
      id: 'finder_mac',
      label: 'Finder Mac Software Updates',
      path: '~/Library/iTunes/Mac Software Updates',
      exists: true,
      readable: true,
      foundCount: 1,
      error: null,
    },
    {
      id: 'downloads',
      label: 'Downloads Folder',
      path: '~/Downloads',
      exists: true,
      readable: true,
      foundCount: 0,
      error: null,
    },
  ],
  discovered: [
    {
      ...PREVIEW_IPSW_STATUS.files[0],
      alreadyInCache: true,
      sourceId: 'apple_configurator',
      sourcePath:
        '~/Library/Group Containers/K36BKF7T3D.group.com.apple.configurator/Library/Caches/Firmware/UniversalMac_15.1.1_24B91_Restore.ipsw',
    },
    {
      ...PREVIEW_IPSW_STATUS.files[1],
      alreadyInCache: true,
      sourceId: 'finder_mac',
      sourcePath: '~/Library/iTunes/Mac Software Updates/iBridge2,1_8.5_21P5072_Restore.ipsw',
    },
  ],
  summary: {
    totalDiscovered: 2,
    ibridgeCount: 1,
    universalMacCount: 1,
    spotlightExtraCount: 0,
  },
  settings: {
    customFolders: [],
    autoPullSystemIpsw: true,
    autoDownloadMissingIpsw: true,
    ecidLogMode: 'new_file',
  },
  timestamp: new Date().toISOString(),
};

export const PREVIEW_SERIAL_FRAMES: SerialLogFrame[] = [
  {
    id: 'ser-1',
    timestamp: new Date(Date.now() - 8000).toISOString(),
    source: 'system',
    line: 'macvdmtool serial -> 1.2V UART debug console enabled on /dev/cu.debug-console (115200 8N1)',
    severity: 'info',
    matchedTags: [],
  },
  {
    id: 'ser-2',
    timestamp: new Date(Date.now() - 7200).toISOString(),
    source: 'uart',
    line: 'iBoot-10151.121.1 (t8103-Release) :: Secure Boot Stage 1 initialized',
    severity: 'info',
    matchedTags: ['iBoot'],
  },
  {
    id: 'ser-3',
    timestamp: new Date(Date.now() - 6400).toISOString(),
    source: 'uart',
    line: 'PMU: ACE2 USB-PD controller negotiated 20.0V / 3.25A (VBUS nominal)',
    severity: 'info',
    matchedTags: ['PMU'],
  },
  {
    id: 'ser-4',
    timestamp: new Date(Date.now() - 5600).toISOString(),
    source: 'uart',
    line: 'SEP: Loading SEPOS firmware hash 0x8F4C... verified via BootROM',
    severity: 'info',
    matchedTags: ['SEP'],
  },
  {
    id: 'ser-5',
    timestamp: new Date(Date.now() - 4800).toISOString(),
    source: 'uart',
    line: 'NAND: ANS2 NVMe namespace 1 online (512 GB, APFS container mounted)',
    severity: 'info',
    matchedTags: ['NAND'],
  },
  {
    id: 'ser-6',
    timestamp: new Date(Date.now() - 3600).toISOString(),
    source: 'uart',
    line: 'PMU: Warning — USB-C port 1 VCONN transient retry (recovered in 4ms)',
    severity: 'warn',
    matchedTags: ['PMU'],
  },
  {
    id: 'ser-7',
    timestamp: new Date(Date.now() - 2200).toISOString(),
    source: 'uart',
    line: 'panic(cpu 2 caller 0xfffffe0018a4c910): "ANS2 NAND controller timeout waiting for FTL commit"',
    severity: 'panic',
    matchedTags: ['panic', 'NAND'],
  },
];
