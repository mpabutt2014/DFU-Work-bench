export interface DfuPortSpec {
  family: string;
  models: string;
  dfuPortLocation: string;
  cableNote: string;
  architecture: 'Apple Silicon' | 'Intel T2';
}

export const DFU_PORT_SPECS: DfuPortSpec[] = [
  {
    family: 'MacBook Air (Apple Silicon)',
    models: 'M1 (2020), M2 (2022–2023), M3 (2024), M4 (2025)',
    dfuPortLocation: 'Left side — Rear port (closest to display hinge / MagSafe 3)',
    cableNote: 'USB 3.x SuperSpeed or passive Thunderbolt 3/4 data cable',
    architecture: 'Apple Silicon',
  },
  {
    family: 'MacBook Pro 14" & 16" (Apple Silicon)',
    models: 'M1 Pro/Max, M2 Pro/Max, M3/Pro/Max, M4/Pro/Max',
    dfuPortLocation: 'Left side — Rear port (immediately beside MagSafe 3)',
    cableNote: 'Direct host-to-target connection; avoid USB-C hubs',
    architecture: 'Apple Silicon',
  },
  {
    family: 'MacBook Pro 13" (Apple Silicon)',
    models: 'M1 (2020), M2 (2022) — 2 Thunderbolt ports',
    dfuPortLocation: 'Left side — Rear port (closest to hinge)',
    cableNote: 'SuperSpeed USB-C data cable required for VDM & 1.2V UART',
    architecture: 'Apple Silicon',
  },
  {
    family: 'MacBook Pro 13" & 16" (Intel T2)',
    models: '2018–2020 T2 Security Chip (iBridge2,x)',
    dfuPortLocation: 'Left side — Front port (closest to trackpad / user)',
    cableNote: 'T2 BridgeOS Revive/Restore via cfgutil or idevicerestore',
    architecture: 'Intel T2',
  },
  {
    family: 'Mac mini (M1 / M2 / M2 Pro)',
    models: 'Macmini9,1, Mac14,3, Mac14,12',
    dfuPortLocation: 'Back — Thunderbolt port closest to Ethernet jack',
    cableNote: 'Use direct USB-C cable from host Mac',
    architecture: 'Apple Silicon',
  },
  {
    family: 'Mac mini (M4 / M4 Pro)',
    models: 'Mac16,10, Mac16,11',
    dfuPortLocation: 'Back — Center Thunderbolt port',
    cableNote: 'Do not use front USB-C ports for DFU',
    architecture: 'Apple Silicon',
  },
  {
    family: 'Mac Studio (M1 / M2 / M3 / M4)',
    models: 'Mac13,1, Mac13,2, Mac14,13, Mac14,14',
    dfuPortLocation: 'Back — Thunderbolt port closest to the power button',
    cableNote: 'Front USB-C ports are not wired for DFU BootROM',
    architecture: 'Apple Silicon',
  },
  {
    family: 'iMac 24" (Apple Silicon)',
    models: 'M1 (2021), M3 (2023), M4 (2024)',
    dfuPortLocation: 'Back — Port closest to the magnetic power cord',
    cableNote: 'Verify SuperSpeed data capability (not charge-only)',
    architecture: 'Apple Silicon',
  },
];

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
