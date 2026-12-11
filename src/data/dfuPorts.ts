import type {
  ConnectedDevice,
  DeviceMode,
  DeviceWorkflowProfile,
  DfuErrorDiagnosis,
  FirmwareKind,
  IpswStatusResponse,
  SerialLogFrame,
  SystemIpswScanResponse,
  WorkflowBootStage,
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
  aNumbers?: string[];
  dfuPortLocation: string;
  cableNote: string;
  dfuCableNote?: string;
  uartCableNote?: string;
  warningNote?: string;
  architecture: 'Apple Silicon' | 'Intel T2';
  firmwareRequired: 'UniversalMac IPSW' | 'iBridgeOS IPSW';
  chassisForm: 'macbook-left' | 'mac-desktop-rear' | 'imac-rear' | 'mac-pro-top' | 'mac-pro-front';
  ports: ChassisPortDef[];
  keyCombo: string;
  vdmSupported: boolean;
}

const STANDARD_DFU_CABLE_NOTE =
  'Standard USB-C data or charge cable (USB 2.0/3.x or passive TB4) works for DFU Revive/Restore; avoid active Thunderbolt 3 cables and USB hubs.';
const STANDARD_UART_CABLE_NOTE =
  'Full-pin passive USB-C Gen2 (10 Gbps+) or passive Thunderbolt 4 cable with SBU1/SBU2 lines required for 1.2V UART serial & macvdmtool VDM.';
const APPLE_SILICON_LAPTOP_KEY_COMBO =
  'Power 1s → Hold Power + L-Ctrl + L-Opt + R-Shift (10s) → Release 3 keys, keep holding Power (up to 10s until DFU appears)';
const T2_LAPTOP_KEY_COMBO =
  'Press Power → Immediately hold R-Shift + L-Opt + L-Ctrl + Power for 3s → Release all keys (screen remains black in DFU)';
const DESKTOP_KEY_COMBO =
  'Unplug AC power → Hold Power button → Reconnect AC power while holding → Release after 3s (amber status LED)';

export const DFU_PORT_SPECS: DfuPortSpec[] = [
  {
    id: 'mba-m4-m5',
    family: 'MacBook Air 13" & 15" (M4 2025 / M5)',
    models: 'Mac16,12, Mac16,13 (M4 2025) & M5 MacBook Air',
    aNumbers: ['A3240', 'A3241'],
    dfuPortLocation:
      'Left edge — FRONT / rightmost USB-C port (closest to palm rest / trackpad)',
    cableNote:
      'DFU: Standard USB-C data/charge cable works (avoid active TB3). UART/VDM: Full-pin passive USB-C Gen2 / TB4 cable.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Apple moved the DFU port forward starting with M4 MacBook Air (2025). Unlike M1–M3 MacBook Air, the rear port beside MagSafe 3 is NOT the DFU port.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB Rear', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front / DFU', isDfu: true, kind: 'usb-c' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mba-m2-m3',
    family: 'MacBook Air 13" & 15" (M2 / M3)',
    models: 'Mac14,2, Mac14,15 (M2), Mac15,12, Mac15,13 (M3)',
    aNumbers: ['A2681', 'A2941', 'A3113', 'A3114'],
    dfuPortLocation:
      'Left edge — Rear Thunderbolt/USB-C port (closest to MagSafe 3 / display hinge)',
    cableNote:
      'DFU: Standard USB-C data/charge cable works (avoid active TB3). UART/VDM: Full-pin passive USB-C Gen2 / TB4 cable.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB Rear / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mba-m1',
    family: 'MacBook Air 13" (M1, 2020)',
    models: 'MacBookAir10,1 (M1, 2020) — 2 USB-C/TB ports, no MagSafe 3',
    aNumbers: ['A2337'],
    dfuPortLocation:
      'Left edge — Rear Thunderbolt/USB-C port (closest to display hinge; no MagSafe 3)',
    cableNote:
      'DFU: Standard USB-C data/charge cable works (avoid active TB3). UART/VDM: Full-pin passive USB-C Gen2 / TB4 cable.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB Rear / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mba-t2',
    family: 'MacBook Air 13" (Intel T2, 2018–2020)',
    models: 'MacBookAir8,1, MacBookAir8,2, MacBookAir9,1 (iBridge2,x — ChipID 0x8012)',
    aNumbers: ['A1932', 'A2179'],
    dfuPortLocation: 'Left edge — Front Thunderbolt 3 port (closest to trackpad / palm rest)',
    cableNote:
      'T2 BridgeOS Revive/Restore via cfgutil/idevicerestore using iBridgeOS IPSW. Full-pin USB-C Gen2 / passive TB4 for VDM/UART.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Intel T2',
    firmwareRequired: 'iBridgeOS IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB Rear', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front / T2 DFU', isDfu: true, kind: 'usb-c' },
    ],
    keyCombo: T2_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mbp-14-m4-m5-base',
    family: 'MacBook Pro 14" (Base M4 / M5)',
    models: 'Mac16,1 (Base M4, 2024) & Base M5 14" MacBook Pro',
    aNumbers: ['A3112'],
    dfuPortLocation:
      'Left edge — FRONT / rightmost USB-C port (closest to palm rest / 3.5mm audio)',
    cableNote:
      'DFU: Standard USB-C data/charge cable works (avoid active TB3). UART/VDM: Full-pin passive USB-C Gen2 / TB4 cable.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Known Base M4/M5 14" quirk (Mac16,1 / A3112): The rear port beside MagSafe 3 can falsely appear to enumerate, causing DFU/Revive errors. Always connect to the FRONT left-side port closest to the palm rest.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB Rear', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'aux', label: '3.5mm Audio', isDfu: false, kind: 'audio' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mbp-14-16-as',
    family: 'MacBook Pro 14" & 16" (M1–M3 & M4/M5 Pro/Max)',
    models: 'MacBookPro18,1–Mac16,8 (M1/M2/M3 all models, M4/M5 Pro & Max)',
    aNumbers: [
      'A2442',
      'A2485',
      'A2779',
      'A2780',
      'A2918',
      'A2991',
      'A2992',
      'A3185',
      'A3186',
      'A3401',
      'A3403',
    ],
    dfuPortLocation: 'Left edge — Rear Thunderbolt port (immediately beside MagSafe 3)',
    cableNote:
      'Connect directly to host Mac without hubs. Standard USB-C data/charge cable works for DFU; full-pin Gen2/TB4 for UART/VDM.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'ms3', label: 'MagSafe 3', isDfu: false, kind: 'magsafe' },
      { id: 'tb1', label: 'TB Rear / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front', isDfu: false, kind: 'usb-c' },
      { id: 'aux', label: '3.5mm Audio', isDfu: false, kind: 'audio' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mbp-13-as',
    family: 'MacBook Pro 13" (M1 / M2)',
    models: 'MacBookPro17,1 (M1, 2020), Mac14,7 (M2, 2022) — 2 Thunderbolt ports',
    aNumbers: ['A2338'],
    dfuPortLocation: 'Left edge — Rear Thunderbolt/USB-C port (closest to display hinge)',
    cableNote:
      'DFU: Standard USB-C data/charge cable works (avoid active TB3). UART/VDM: Full-pin passive USB-C Gen2 / TB4 cable.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB Rear / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: APPLE_SILICON_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mbp-t2',
    family: 'MacBook Pro 13", 15" & 16" (Intel T2, 2018–2020)',
    models: 'MacBookPro15,1–MacBookPro16,4 (iBridge2,x — ChipID 0x8012)',
    aNumbers: ['A1989', 'A1990', 'A2141', 'A2159', 'A2251', 'A2289'],
    dfuPortLocation: 'Left edge — Front Thunderbolt 3 port (closest to trackpad / user)',
    cableNote:
      'T2 BridgeOS Revive/Restore via cfgutil or idevicerestore using iBridgeOS IPSW. Full-pin USB-C Gen2 / passive TB4 for VDM/UART.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Intel T2',
    firmwareRequired: 'iBridgeOS IPSW',
    chassisForm: 'macbook-left',
    ports: [
      { id: 'tb1', label: 'TB Rear', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Front / T2 DFU', isDfu: true, kind: 'usb-c' },
    ],
    keyCombo: T2_LAPTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-mini-m4',
    family: 'Mac mini (M4 / M4 Pro)',
    models: 'Mac16,10 (M4), Mac16,11 (M4 Pro)',
    aNumbers: ['A3238', 'A3239'],
    dfuPortLocation: 'Rear I/O — Center Thunderbolt port (Port 2 of 3 rear Thunderbolt ports)',
    cableNote:
      'Front USB-C ports are NOT wired to the BootROM DFU controller. Use rear center Thunderbolt port.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Front USB-C ports do not support DFU or 1.2V UART. Use the center Thunderbolt port on the rear panel.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
      { id: 'hdmi', label: 'HDMI', isDfu: false, kind: 'hdmi' },
      { id: 'tb1', label: 'TB Port 1', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Center / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb3', label: 'TB Port 3', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-mini-m1-m2',
    family: 'Mac mini (M1 / M2 / M2 Pro)',
    models: 'Macmini9,1 (M1), Mac14,3 (M2, 2-port), Mac14,12 (M2 Pro, 4-port)',
    aNumbers: ['A2348', 'A2686', 'A2816'],
    dfuPortLocation:
      'Rear I/O — Thunderbolt port closest to Ethernet (Port 1 on both 2-port M1/M2 and 4-port M2 Pro)',
    cableNote:
      'Hold Power while plugging AC cord in; release after 3s (amber LED). On 4-port M2 Pro, use the leftmost TB port beside Ethernet.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'pwr', label: 'AC Power', isDfu: false, kind: 'power' },
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
      { id: 'tb1', label: 'TB 1 / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB 2 (–4)', isDfu: false, kind: 'usb-c' },
      { id: 'hdmi', label: 'HDMI', isDfu: false, kind: 'hdmi' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-mini-t2',
    family: 'Mac mini (Intel T2, 2018)',
    models: 'Macmini8,1 (Intel T2 2018 — iBridge2,5 / ChipID 0x8012)',
    aNumbers: ['A1993'],
    dfuPortLocation: 'Rear I/O — Rightmost Thunderbolt 3 port (Port 4, closest to HDMI)',
    cableNote:
      'Uses iBridgeOS IPSW. Connect to the rightmost rear Thunderbolt 3 port immediately beside HDMI.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Intel T2',
    firmwareRequired: 'iBridgeOS IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
      { id: 'tb1', label: 'TB 1', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB 2', isDfu: false, kind: 'usb-c' },
      { id: 'tb3', label: 'TB 3', isDfu: false, kind: 'usb-c' },
      { id: 'tb4', label: 'TB 4 / T2 DFU', isDfu: true, kind: 'usb-c' },
      { id: 'hdmi', label: 'HDMI', isDfu: false, kind: 'hdmi' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-studio',
    family: 'Mac Studio (M1 / M2 / M3 Ultra / M4 Max)',
    models: 'Mac13,1, Mac13,2, Mac14,13, Mac14,14, Mac15,14 (M3 Ultra), Mac16,9 (M4 Max)',
    aNumbers: ['A2615', 'A2901', 'A3118', 'A3389'],
    dfuPortLocation:
      'Rear I/O (facing rear) — Rightmost Thunderbolt port (Port 4, closest to 10GbE Ethernet)',
    cableNote:
      'Front USB-C / SD ports do not carry DFU or 1.2V UART signals. Use rear Thunderbolt Port 4 next to 10GbE.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Facing the rear of Mac Studio, the DFU port is Port 4 (rightmost Thunderbolt port, closest to 10GbE Ethernet) — NOT the port closest to the AC power cord.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-desktop-rear',
    ports: [
      { id: 'pwr', label: 'Power', isDfu: false, kind: 'power' },
      { id: 'tb1', label: 'TB 1', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB 2', isDfu: false, kind: 'usb-c' },
      { id: 'tb3', label: 'TB 3', isDfu: false, kind: 'usb-c' },
      { id: 'tb4', label: 'TB 4 / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'eth', label: '10GbE', isDfu: false, kind: 'ethernet' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'imac-24-as',
    family: 'iMac 24" (M1 / M3 / M4)',
    models:
      'iMac21,1, iMac21,2 (M1), Mac15,4, Mac15,5 (M3), Mac16,2, Mac16,3 (M4 — 2-port & 4× TB4)',
    aNumbers: ['A2438', 'A2439', 'A2873', 'A2874', 'A3137', 'A3138'],
    dfuPortLocation:
      'Rear lower-left I/O (facing rear) — Rightmost USB-C/Thunderbolt port closest to the magnetic power cord',
    cableNote:
      'Both 2-port and 4-port (including M4 4× TB4) models use the rightmost USB-C port closest to magnetic power.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Facing the rear of iMac 24", the ports sit to the LEFT of the magnetic power connector. Always use the rightmost USB-C/Thunderbolt port closest to magnetic power.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'imac-rear',
    ports: [
      { id: 'tb4', label: 'TB4 / USB4', isDfu: false, kind: 'usb-c' },
      { id: 'tb3', label: 'TB3', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB2', isDfu: false, kind: 'usb-c' },
      { id: 'tb1', label: 'TB1 / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'pwr', label: 'Mag Power', isDfu: false, kind: 'power' },
    ],
    keyCombo:
      'Unplug magnetic power → Hold Power button → Reattach magnetic power while holding → Release after 3s',
    vdmSupported: true,
  },
  {
    id: 'imac-t2',
    family: 'iMac 27" (2020) & iMac Pro (2017) (Intel T2)',
    models: 'iMac20,1, iMac20,2 (2020), iMacPro1,1 (2017) — iBridge2,x / ChipID 0x8012',
    aNumbers: ['A2115', 'A1862'],
    dfuPortLocation:
      'Rear I/O (facing rear) — Rightmost Thunderbolt 3 port closest to the Ethernet port',
    cableNote:
      'Uses iBridgeOS IPSW. Connect to the rightmost rear Thunderbolt 3 port adjacent to Ethernet.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    architecture: 'Intel T2',
    firmwareRequired: 'iBridgeOS IPSW',
    chassisForm: 'imac-rear',
    ports: [
      { id: 'tb1', label: 'TB 1', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB 2 / T2 DFU', isDfu: true, kind: 'usb-c' },
      { id: 'eth', label: 'Ethernet', isDfu: false, kind: 'ethernet' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-pro-tower',
    family: 'Mac Pro Tower (M2 Ultra 2023 & Intel T2 2019)',
    models: 'Mac14,8 (M2 Ultra 2023 — UniversalMac) & MacPro7,1 (Intel T2 2019 — iBridgeOS)',
    aNumbers: ['A2786', 'A1991'],
    dfuPortLocation:
      'Top enclosure I/O — Thunderbolt port FARTHEST from the power button',
    cableNote:
      'M2 Ultra (Mac14,8) requires UniversalMac IPSW; Intel T2 2019 (MacPro7,1) requires iBridgeOS IPSW.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Mac Pro Tower uses the TOP Thunderbolt port FARTHEST from the power button. (Mac Pro Rack is the opposite: front port closest to power button.)',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-pro-top',
    ports: [
      { id: 'pwr', label: 'Power Btn', isDfu: false, kind: 'power' },
      { id: 'tb1', label: 'TB Near', isDfu: false, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Far / DFU', isDfu: true, kind: 'usb-c' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
    vdmSupported: true,
  },
  {
    id: 'mac-pro-rack',
    family: 'Mac Pro Rack (M2 Ultra 2023 & Intel T2 2019)',
    models: 'Mac14,8 (M2 Ultra 2023 — UniversalMac) & MacPro7,1 (Intel T2 2019 — iBridgeOS)',
    aNumbers: ['A2787', 'A2304'],
    dfuPortLocation:
      'Front enclosure I/O — Thunderbolt port CLOSEST to the power button',
    cableNote:
      'M2 Ultra (Mac14,8) requires UniversalMac IPSW; Intel T2 2019 (MacPro7,1) requires iBridgeOS IPSW.',
    dfuCableNote: STANDARD_DFU_CABLE_NOTE,
    uartCableNote: STANDARD_UART_CABLE_NOTE,
    warningNote:
      'Mac Pro Rack uses the FRONT Thunderbolt port CLOSEST to the power button — opposite to the Mac Pro Tower.',
    architecture: 'Apple Silicon',
    firmwareRequired: 'UniversalMac IPSW',
    chassisForm: 'mac-pro-front',
    ports: [
      { id: 'pwr', label: 'Power Btn', isDfu: false, kind: 'power' },
      { id: 'tb1', label: 'TB Near / DFU', isDfu: true, kind: 'usb-c' },
      { id: 'tb2', label: 'TB Far', isDfu: false, kind: 'usb-c' },
    ],
    keyCombo: DESKTOP_KEY_COMBO,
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
      'Replace cable with a short, direct USB-C data / passive Thunderbolt 4 cable (no hubs or active TB3 cables).',
      'Attach 115200-baud UART console before retrying to capture the exact iBoot/ANS2 panic line.',
      'Measure PP2V5_NAND / PP0V9_NAND / PP1V8_SSD rails and inspect CD3217/SN2501/ACE2 USB-C controllers.',
    ],
  },
  {
    code: '4042',
    domain: 'AMRestoreErrorDomain',
    title: 'DFU / Recovery Handoff Rejected by Target SoC',
    stage: 'SecureROM → iBSS',
    severity: 'firmware',
    rootCause:
      'Host could not transition the target from DFU to Recovery/RestoreOS — frequent on Apple Silicon Macs when host macOS is older than target IPSW or cable is in the wrong port.',
    actions: [
      'Confirm cable is plugged into the exact model-specific DFU port (front-left on M4/M5 Air & Base M4/M5 14" MBP; rear-left on M1–M3 Air & Pro/Max).',
      'Update host macOS / Apple Configurator / MobileDevice.framework to match or exceed target IPSW version.',
      'Attempt Erase & Restore if Revive repeatedly fails with 4042 on a corrupted APFS Preboot volume.',
    ],
  },
  {
    code: '4047',
    domain: 'AMRestoreErrorDomain',
    title: 'RestoreOS Handoff / Personalization Timeout on Apple Silicon',
    stage: 'iBEC → RestoreOS / APFS Seal',
    severity: 'firmware',
    rootCause:
      'Target failed to complete RestoreOS boot or APFS volume verification. Frequently triggered by outdated host macOS/Configurator, wrong DFU port (e.g., Base M4 14" rear port), or corrupted Preboot/NAND.',
    actions: [
      'Verify host macOS and Apple Configurator are updated to the latest release supporting the target IPSW.',
      'Double-check the exact DFU port in the Port Locator (especially M4/M5 MacBook Air and Base M4 14" MacBook Pro).',
      'If Revive repeatedly throws 4047, switch to Erase & Restore or capture 1.2V UART output to inspect NAND/SEP faults.',
    ],
  },
  {
    code: '4010',
    domain: 'AMRestoreErrorDomain',
    title: 'Target Rejected Restore Session / Incompatible Host or Port',
    stage: 'SecureROM → iBSS / USB Setup',
    severity: 'firmware',
    rootCause:
      'Restore handshake aborted before stage 2 — typically caused by plugging into a non-DFU USB-C port, outdated host macOS/MobileDevice, or an incompatible IPSW build.',
    actions: [
      'Reconnect directly to the verified DFU port using a known-good passive USB-C cable (no hubs).',
      'Confirm IPSW architecture matches target (UniversalMac for Apple Silicon, iBridgeOS for Intel T2).',
      'Update host macOS / Apple Configurator and quit any competing Finder restore window.',
    ],
  },
  {
    code: '4045',
    domain: 'AMRestoreErrorDomain',
    title: 'Target Failed to Transition Into Recovery / RestoreOS',
    stage: 'DFU → Recovery Transition',
    severity: 'firmware',
    rootCause:
      'Host timed out waiting for the target Mac to re-enumerate in Recovery/RestoreOS after sending initial boot stages, often due to host USB Accessory approval prompt or old host macOS.',
    actions: [
      'Check host macOS for an "Allow accessory to connect" dialog (System Settings → Privacy & Security → Allow accessories to connect: Always).',
      'Update host macOS to at least the same major version as the target IPSW.',
      'Retry with a direct cable into a primary host Thunderbolt/USB-C port.',
    ],
  },
  {
    code: '4037',
    domain: 'AMRestoreErrorDomain',
    title: 'Device Locked or Activation / MDM Policy Blocked Restore',
    stage: 'Pre-Restore Authorization',
    severity: 'firmware',
    rootCause:
      'Target device is passcode-locked in Normal mode, or Activation Lock / enterprise supervision policy refused a non-DFU restore request.',
    actions: [
      'Place target Mac cleanly into BootROM DFU Mode (0x1227) rather than Normal mode before running Revive/Restore.',
      'Verify Find My Mac / Activation Lock ownership credentials if performing Erase & Restore.',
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
    code: '4005',
    domain: 'AMRestoreErrorDomain',
    title: 'Target Forced Reboot Into DFU Mid-Restore',
    stage: 'RestoreOS Transition',
    severity: 'hardware',
    rootCause:
      'Target panicked and fell back into BootROM DFU while RestoreOS was initializing.',
    actions: [
      'Verify host macOS is up to date and retry with a known-good direct USB-C cable.',
      'Capture serial debug logs to identify whether PMU, SEP, or NAND triggered the watchdog reset.',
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
    code: '3014',
    domain: 'AMRestoreErrorDomain',
    title: 'Apple TSS Personalization Server Verification Failed',
    stage: 'TSS Personalization (gs.apple.com)',
    severity: 'network',
    rootCause:
      'Host could not validate the personalized APTicket response from Apple TSS servers due to TLS interception, proxy/VPN, clock skew, or transient Apple server outage.',
    actions: [
      'Disable VPN, corporate TLS proxy, or firewall rules (Little Snitch / LuLu) blocking gs.apple.com.',
      'Verify host macOS date/time is synced automatically and retry after 60 seconds.',
    ],
  },
  {
    code: '3004',
    domain: 'AMRestoreErrorDomain',
    title: 'Unable to Contact Apple Firmware Signing Server',
    stage: 'TSS Personalization (gs.apple.com)',
    severity: 'network',
    rootCause:
      'Host had no internet connectivity or DNS resolution failed when requesting TSS blobs from gs.apple.com.',
    actions: [
      'Verify active internet access on the host Mac and test connectivity to gs.apple.com.',
      'Check /etc/hosts and local DNS resolver settings, then retry the restore.',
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
    code: '2005',
    domain: 'AMRestoreErrorDomain',
    title: 'USB Bus Instability or Power Droop During Restore',
    stage: 'USB Bulk Transfer',
    severity: 'cable',
    rootCause:
      'USB connection became unstable or suffered VBUS power sag mid-transfer, commonly via unpowered hubs, long cables, or degraded USB-C receptacles.',
    actions: [
      'Connect host and target directly with a short (<1m) shielded USB-C cable; remove all hubs/docks.',
      'Plug the target Mac into its own AC power adapter during the restore.',
    ],
  },
  {
    code: '2003',
    domain: 'AMRestoreErrorDomain',
    title: 'USB Transport Read/Write Failure',
    stage: 'USB Bulk Transfer',
    severity: 'cable',
    rootCause:
      'Host lost USB bulk endpoint communication while streaming firmware payloads to the target device.',
    actions: [
      'Swap to a different host USB-C port and a verified direct USB-C / passive TB4 cable.',
      'Inspect target DFU port pins for oxidation, lint, or loose mechanical retention.',
    ],
  },
  {
    code: '1671',
    domain: 'AMRestoreErrorDomain',
    title: 'Host Firmware Download / Extraction Interrupted',
    stage: 'Host IPSW Preparation',
    severity: 'network',
    rootCause:
      'Host failed while downloading, decompressing, or staging the IPSW update payload (often low free disk space or interrupted CDN download).',
    actions: [
      'Verify the host Mac has at least 25–35 GB free disk space for IPSW extraction.',
      'Re-verify the cached IPSW SHA-1/SHA-256 hash or re-download cleanly in Local IPSW Manager.',
    ],
  },
  {
    code: '1109',
    domain: 'AMRestoreErrorDomain',
    title: 'Network / Security Software Interrupted Personalization',
    stage: 'TSS Personalization / USB Handoff',
    severity: 'network',
    rootCause:
      'Security software, firewall, VPN, or unstable USB link interrupted firmware verification between host and Apple servers.',
    actions: [
      'Temporarily disable VPN, endpoint security filters, or custom firewall rules on the host Mac.',
      'Reconnect directly via USB-C without hubs and retry.',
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
    code: '78',
    domain: 'AMRestoreErrorDomain',
    title: 'Insufficient Target Storage or Corrupted APFS Container (Revive)',
    stage: 'RestoreOS → APFS Container',
    severity: 'firmware',
    rootCause:
      'Target internal SSD lacks sufficient free space or has unrepairable APFS snapshot/container metadata, preventing a non-destructive Revive.',
    actions: [
      'If user data is already backed up (or unrecoverable), switch from Revive to Erase & Restore.',
      'Check UART logs if Erase & Restore also fails — may indicate read-only/failing NAND.',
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
    code: '53',
    domain: 'AMRestoreErrorDomain',
    title: 'Legacy iPhone Touch ID / Biometric Pairing Verification Failure',
    stage: 'SEP Firmware Personalization',
    severity: 'hardware',
    rootCause:
      'Primarily a legacy iPhone Touch ID / Secure Enclave pairing failure. Note: on Apple Silicon Macs, a disconnected Touch ID sensor does NOT normally cause Error 53 — if seen on a Mac, inspect SEP/logic board faults or host security software.',
    actions: [
      'On legacy iPhones: inspect the original paired Touch ID home button flex and logic board connector.',
      'On Apple Silicon / T2 Macs: do not assume Touch ID flex alone caused Error 53 — capture UART logs for SEP/Mesa faults and verify IPSW integrity.',
    ],
  },
  {
    code: '21',
    domain: 'AMRestoreErrorDomain',
    title: 'Boot Stage Rejected, Unapproved USB Accessory, or Host Interference',
    stage: 'iBSS / USB Handoff / APTicket',
    severity: 'firmware',
    rootCause:
      'Target rejected the boot stage or USB handoff was blocked — commonly caused by macOS USB Accessory approval blocking re-enumeration, wrong USB-C port, VM USB passthrough, mismatched IPSW architecture, or host firewall/antivirus.',
    actions: [
      'Set macOS System Settings → Privacy & Security → Allow accessories to connect to "Always" and replug into the exact DFU port.',
      'Verify firmware class matches SoC (Intel T2 = iBridgeOS IPSW; Apple Silicon = UniversalMac IPSW) and avoid VM USB passthrough.',
      'Disable VPN/firewall/security tools intercepting gs.apple.com and verify IPSW hash.',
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
      'Delete the cached IPSW and re-download fresh from Apple CDN with SHA-1/SHA-256 verification.',
      'Swap to a shorter shielded USB-C / passive Thunderbolt 4 cable directly into the host Mac.',
    ],
  },
  {
    code: '10',
    domain: 'AMRestoreErrorDomain',
    title: 'Host macOS / Apple Configurator Too Old for Target IPSW',
    stage: 'Host Compatibility Check',
    severity: 'firmware',
    rootCause:
      'The host Mac is running an older macOS or MobileDevice/Apple Configurator version that cannot personalize or restore the selected newer IPSW.',
    actions: [
      'Update host macOS and Apple Configurator to the latest release, then retry.',
      'Alternatively, verify you are using a signed IPSW compatible with your host MobileDevice framework.',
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
    code: '6',
    domain: 'AMRestoreErrorDomain',
    title: 'Firmware Flash Interrupted / Unexpected Target Reset',
    stage: 'RestoreOS → Firmware Write',
    severity: 'hardware',
    rootCause:
      'Target disconnected unexpectedly during low-level firmware writing (NOR/NAND/SEP) or host USB port reset.',
    actions: [
      'Use a direct passive USB-C cable with target AC power connected and bypass all hubs.',
      'Capture 1.2V UART output to see whether a hardware watchdog or NAND fault triggered the reset.',
    ],
  },
  {
    code: 'USB_BLOCKED',
    domain: 'macOS Privacy & Security',
    title: 'macOS Blocked USB Accessory Connection',
    stage: 'Host USB Enumeration',
    severity: 'cable',
    rootCause:
      'macOS "Allow accessories to connect" security policy blocked the target Mac when transitioning between DFU, Recovery, and RestoreOS (especially if the host Mac screen locked).',
    actions: [
      'Open System Settings → Privacy & Security → Allow accessories to connect → select "Always" (or "Ask Every Time" and click Allow).',
      'Keep the host Mac unlocked while running DFU Revive or Restore, then unplug and replug the USB-C cable.',
    ],
  },
  {
    code: 'CFGUTIL_NO_DEV',
    domain: 'Apple Configurator / cfgutil',
    title: 'cfgutil Detected No Connected DFU / Recovery Device',
    stage: 'USB Device Discovery',
    severity: 'cable',
    rootCause:
      'cfgutil could not enumerate any target device on USB. Usually caused by plugging into a non-DFU port, charge-only/active TB3 cable, target not in DFU mode, or blocked USB accessory permission.',
    actions: [
      'Verify the exact DFU port for your Mac model in the DFU Port Locator (M4/M5 Air & Base M4 14" MBP use the FRONT left port!).',
      'Confirm macOS allowed the USB accessory and avoid active Thunderbolt 3 cables or hubs.',
      'Trigger DFU via macvdmtool or the manual hardware key combo, then click Refresh Devices.',
    ],
  },
  {
    code: 'VDM-HPM',
    domain: 'AppleHPM / USB-PD VDM',
    title: 'USB-PD Vendor Defined Message Rejected or Unsupported Cable',
    stage: 'USB-PD VDM Trigger',
    severity: 'cable',
    rootCause:
      'macvdmtool could not send the Apple proprietary VDM packet over CC/SBU lines (charge-only/USB 2.0 cable lacking SBU pins, Intel host without AppleHPM, or missing root elevation).',
    actions: [
      'Use a full-pin passive USB-C Gen2 (10 Gbps+) or passive Thunderbolt 4 cable with SBU1/SBU2 lines.',
      'Enable macOS Admin Elevation or grant permanent one-time macOS permissions, or use the manual key combo on Intel hosts.',
    ],
  },
];

const NUMERIC_CATALOG_CODES = DFU_ERROR_CATALOG.map((e) => e.code).filter((c) => /^\d+$/.test(c));
const LONG_NUMERIC_CODES = NUMERIC_CATALOG_CODES.filter((c) => Number(c) >= 1000).sort(
  (a, b) => b.length - a.length
);
const SHORT_NUMERIC_CODES = NUMERIC_CATALOG_CODES.filter((c) => Number(c) < 1000).sort(
  (a, b) => b.length - a.length
);

const APPLE_DOMAIN_CODE_RE =
  /(?:AMRestoreErrorDomain|AMSupport[A-Za-z0-9_]*|AMDevice[A-Za-z0-9_]*|MobileDevice[A-Za-z0-9_]*)[^0-9\r\n-]{0,48}(-?\d{1,5})(?![0-9%.]|:\d)/i;
const ERROR_CONTEXT_RE =
  /\b(?:error|code|amrestore|amsupport|status|failed|failure|rc=|err=|domain)\b/i;
const CONTEXT_CODE_RE =
  /\b(?:error|err|code|status|rc)\s*(?:code)?\s*[:=(#\s]\s*(?<![-\d])(\d{1,5})(?![0-9%.]|:\d)\b/i;
const LONG_CODE_RE =
  LONG_NUMERIC_CODES.length > 0
    ? new RegExp(`(?<![\\d:-])(${LONG_NUMERIC_CODES.join('|')})(?![\\d%.]|:\\d)`)
    : null;
const SHORT_CODE_RE =
  SHORT_NUMERIC_CODES.length > 0
    ? new RegExp(`(?<![\\d:-])(${SHORT_NUMERIC_CODES.join('|')})(?![\\d%.]|:\\d)`)
    : null;

export function decodeDfuErrorLocally(input: string): DfuErrorDiagnosis | null {
  const clean = input.trim();
  if (!clean) return null;
  const low = clean.toLowerCase();

  // 1. Direct exact code match (e.g. "4013", "error 4047", "USB_BLOCKED", "VDM-HPM")
  const exactCode = DFU_ERROR_CATALOG.find(
    (entry) =>
      entry.code.toLowerCase() === low || `error ${entry.code}`.toLowerCase() === low
  );
  if (exactCode) return { ...exactCode, matchedLine: clean };

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 2. Structured Apple domain & contextual error extraction per line
  for (const line of lines) {
    // 2a. Explicit Apple error domain (allows signed negative Apple codes like AMRestoreErrorDomain error -9)
    const domainMatch = line.match(APPLE_DOMAIN_CODE_RE);
    if (domainMatch && domainMatch[1]) {
      const normalized = domainMatch[1].replace(/^-/, '');
      const found = DFU_ERROR_CATALOG.find((e) => e.code === normalized);
      if (found) return { ...found, matchedLine: line };
    }

    // 2b. Explicit "error 4010" / "code: 78" / "rc=10" (preserves negative sign: refuses POSIX -9)
    const ctxMatch = line.match(CONTEXT_CODE_RE);
    if (ctxMatch && ctxMatch[1]) {
      const found = DFU_ERROR_CATALOG.find((e) => e.code === ctxMatch[1]);
      if (found) return { ...found, matchedLine: line };
    }

    // 2c. 4-digit known Apple error codes anywhere on the line (still avoiding % and timestamps)
    if (LONG_CODE_RE) {
      const longMatch = line.match(LONG_CODE_RE);
      if (longMatch && longMatch[1]) {
        const found = DFU_ERROR_CATALOG.find((e) => e.code === longMatch[1]);
        if (found) return { ...found, matchedLine: line };
      }
    }

    // 2d. Short codes (< 1000) ONLY when error/domain context is present on the SAME line
    //     and never matching percentages (9%, 14%, 53%, 75%, 100%), timestamps (14:21:53), or POSIX -9.
    if (SHORT_CODE_RE && ERROR_CONTEXT_RE.test(line)) {
      const shortMatch = line.match(SHORT_CODE_RE);
      if (shortMatch && shortMatch[1]) {
        const found = DFU_ERROR_CATALOG.find((e) => e.code === shortMatch[1]);
        if (found) return { ...found, matchedLine: line };
      }
    }
  }

  // 3. Domain-specific diagnostic keyword matching
  for (const line of lines) {
    const l = line.toLowerCase();
    if (
      l.includes('allow accessory') ||
      l.includes('usb_blocked') ||
      l.includes('accessories to connect') ||
      l.includes('accessory blocked')
    ) {
      const entry = DFU_ERROR_CATALOG.find((e) => e.code === 'USB_BLOCKED');
      if (entry) return { ...entry, matchedLine: line };
    }
    if (
      l.includes('cfgutil_no_dev') ||
      l.includes('no devices found') ||
      (l.includes('cfgutil') && (l.includes('no device') || l.includes('0 devices')))
    ) {
      const entry = DFU_ERROR_CATALOG.find((e) => e.code === 'CFGUTIL_NO_DEV');
      if (entry) return { ...entry, matchedLine: line };
    }
    if (l.includes('vdm') || l.includes('applehpm') || l.includes('macvdmtool')) {
      const entry = DFU_ERROR_CATALOG.find((e) => e.code === 'VDM-HPM');
      if (entry) return { ...entry, matchedLine: line };
    }
    if (l.includes('nand') || l.includes('ans2')) {
      const entry = DFU_ERROR_CATALOG.find((e) => e.code === '4013');
      if (entry) return { ...entry, matchedLine: line };
    }
    if (l.includes('gs.apple.com') || /\btss\b/.test(l) || l.includes('not signed')) {
      const entry = DFU_ERROR_CATALOG.find((e) => e.code === '3194');
      if (entry) return { ...entry, matchedLine: line };
    }
  }

  // 4. Fallback text search across title/stage/rootCause ONLY for meaningful queries (>= 4 chars)
  if (clean.length >= 4) {
    const keywordMatch = DFU_ERROR_CATALOG.find(
      (e) =>
        e.title.toLowerCase().includes(low) ||
        e.stage.toLowerCase().includes(low) ||
        e.rootCause.toLowerCase().includes(low)
    );
    if (keywordMatch) {
      return { ...keywordMatch, matchedLine: lines[0] ?? clean };
    }
  }

  return null;
}

export interface AppleCheckpointSpec {
  id: string;
  name: string;
  stage: string;
  architecture: 'Both' | 'Intel T2' | 'Apple Silicon';
  hardwareComponent: string;
  boardIc: string;
  rootCause: string;
  actions: string[];
}

export const APPLE_CHECKPOINT_CATALOG: AppleCheckpointSpec[] = [
  {
    id: '0x1318',
    name: 'wait_for_dfu_device',
    stage: 'DFU & TSS Handshake',
    architecture: 'Both',
    hardwareComponent: 'SecureROM DFU / USB-C Port Controller',
    boardIc: 'CD3217 / ACE2 / ACE3 USB-C Controller',
    rootCause:
      'Host is enumerating SecureROM DFU (05AC:1227) and requesting personalized TSS APTicket blobs from gs.apple.com. Stalls here indicate wrong DFU port, USB hub, blocked accessory approval, or damaged USB-C CC/D+/D- lines.',
    actions: [
      'Confirm cable is in the exact model-specific DFU port (front-left on M4/M5 Air & Base M4 14" MBP and Intel T2 laptops).',
      'Set macOS Privacy & Security → Allow accessories to connect to "Always" and bypass all hubs.',
      'Check CD3217/ACE2/ACE3 VBUS negotiation (5V/20V) and USB 2.0 D+/D- diode-mode readings.',
    ],
  },
  {
    id: '0x131A',
    name: 'send_ibec_enter_recovery',
    stage: 'Recovery iBoot / mBoot → iBEC',
    architecture: 'Both',
    hardwareComponent: 'iBSS / iBEC / LPDDR Unified Memory',
    boardIc: 'SoC LPDDR / PMIC / SPI NOR',
    rootCause:
      'Uploading signed stage-1/2 bootloaders and transitioning USB PID from 0x1227 (DFU) to 0x1281 (Recovery). Failures (4014/4042/4045) point to DRAM init fault, outdated host macOS, or accessory lock blocking re-enumeration.',
    actions: [
      'Ensure target Mac has its own AC charger connected during DFU handoff.',
      'Update host macOS / Apple Configurator to match or exceed target IPSW version.',
      'Capture 1.2V UART serial logs (Apple Silicon) to see whether SecureROM halts before DRAM training.',
    ],
  },
  {
    id: '0x60E',
    name: 'update_NAND_firmware',
    stage: 'NAND, SEP & Coprocessor Firmware',
    architecture: 'Both',
    hardwareComponent: 'NAND / ANS2 NVMe Storage Controller',
    boardIc: 'ANS2 NAND Modules · PP2V5_NAND / PP0V9_NAND / PP1V8_SSD',
    rootCause:
      'Flashing low-level ANS2/NVMe controller firmware and initializing NAND namespaces. Halts or Error 4013/9 at 0x60E are the #1 hardware signature of shorted PP2V5_NAND, failed NAND IC, or missing SSD power rail.',
    actions: [
      'Measure PP2V5_NAND, PP0V9_NAND, and PP1V8_SSD rails for shorts to ground (common on T2 & M-Series liquid/surge boards).',
      'Inspect NAND power PMIC (TPS62180 / U9080 / UP800) and thermal-cam the SSD modules during DFU boot.',
      'Verify direct passive USB-C cable with target AC power attached to rule out VBUS brownout.',
    ],
  },
  {
    id: '0x666',
    name: 'update_SEP_firmware',
    stage: 'NAND, SEP & Coprocessor Firmware',
    architecture: 'Both',
    hardwareComponent: 'Secure Enclave Processor (SEPOS)',
    boardIc: 'SoC / T2 SEP Subsystem · PMU / Touch ID Mesa Rail',
    rootCause:
      'Personalizing and flashing SEPOS firmware and Secure Enclave keybags. Failures at 0x666 indicate corrupted SEP keybag, TSS personalization mismatch, or PMU/SEP power instability.',
    actions: [
      'Verify host internet connectivity to gs.apple.com without VPN/TLS proxy interception.',
      'If Revive fails at 0x666 (Error 75/78), the existing SEP keybag is corrupt — switch to Erase & Restore.',
      'Inspect logic board SEP/PMU rails and disconnect damaged Touch Bar / trackpad flexes on T2 boards.',
    ],
  },
  {
    id: '0x643',
    name: 'update_macefi_precheck',
    stage: 'NAND, SEP & MacEFI',
    architecture: 'Intel T2',
    hardwareComponent: 'x86 MacEFI SPI Flash',
    boardIc: 'MacEFI SPI ROM / T2-to-PCH Bridge',
    rootCause:
      'Verifying x86 host MacEFI flash interface over the T2 bridge before writing bridgeOS system volume. Stalls here point to corrupt EFI SPI ROM or missing T2-to-PCH communication.',
    actions: [
      'Check T2-to-PCH SPI lines and MacEFI SPI ROM rail stability.',
      'Disconnect external peripherals and retry Intel T2 Revive before Erase & Restore.',
    ],
  },
  {
    id: '0x603',
    name: 'asr_stream_filesystem',
    stage: 'APFS ASR System Stream',
    architecture: 'Both',
    hardwareComponent: 'Internal NVMe APFS System Volume',
    boardIc: 'ANS2 NAND Array · USB Bulk Endpoint',
    rootCause:
      'Apple Software Restore (ASR) streaming the compressed APFS system image (~179 MB bridgeOS on T2; ~11.3 GB macOS on Apple Silicon). Drops here (Error 9/14/2003) indicate unstable USB link, corrupt IPSW, or NAND write errors.',
    actions: [
      'Verify host IPSW SHA-1/SHA-256 hash and free host disk space (>=4 GB T2 / >=35 GB Apple Silicon).',
      'Swap to a short shielded USB-C / passive TB4 cable plugged directly into the host Mac.',
    ],
  },
  {
    id: '0x667',
    name: 'update_stockholm_se',
    stage: 'iBoot, SE & MacEFI FW',
    architecture: 'Intel T2',
    hardwareComponent: 'Stockholm Secure Element (NFC / Apple Pay)',
    boardIc: 'Stockholm SE IC / T2 I2C Bus',
    rootCause:
      'Flashing Stockholm Secure Element applet firmware on Intel T2 logic boards. Failures here suggest I2C bus fault or damaged Stockholm IC.',
    actions: [
      'Inspect Stockholm SE I2C pull-ups and power rail if restore consistently fails at 0x667.',
      'Verify latest signed iBridgeOS IPSW is cached and selected.',
    ],
  },
  {
    id: '0x670',
    name: 'update_macefi_firmware',
    stage: 'iBoot, SE & MacEFI FW',
    architecture: 'Intel T2',
    hardwareComponent: 'MacEFI & T2 iBoot Firmware',
    boardIc: 'T2 SPI NOR / x86 MacEFI Flash',
    rootCause:
      'Committing final T2 iBoot and x86 MacEFI firmware payloads after bridgeOS ASR completes.',
    actions: [
      'Wait for completion — never unplug cable during MacEFI SPI commit.',
      'After T2 Erase & Restore completes, hold Cmd+R / Cmd+Opt+R to reinstall macOS.',
    ],
  },
  {
    id: '0x6A6',
    name: 'install_splat',
    stage: 'Cryptex1 & LocalPolicy',
    architecture: 'Apple Silicon',
    hardwareComponent: 'Cryptex1 OS / App Splat & LocalPolicy',
    boardIc: 'SEP LocalPolicy · APFS Preboot / Cryptex1',
    rootCause:
      'Personalizing and installing Cryptex1 OS/App splats (Safari/WebKit/Rosetta/Dyld shared cache) and signing LocalPolicy with SEP. Failures (Error 4047/75) indicate outdated host macOS/Configurator or corrupted Preboot volume.',
    actions: [
      'Update host macOS and Apple Configurator to match or exceed the target UniversalMac IPSW version.',
      'If Revive fails at 0x6A6, switch to Erase & Restore to rebuild Cryptex1 and Preboot cleanly.',
    ],
  },
  {
    id: '0x6A5',
    name: 'update_local_policy',
    stage: 'Cryptex1 & LocalPolicy',
    architecture: 'Apple Silicon',
    hardwareComponent: 'Apple Silicon LocalPolicy / SEP',
    boardIc: 'SEP Keystore · APFS Preboot Volume',
    rootCause:
      'Signing and sealing the boot-time LocalPolicy object linking iBoot, SEP, and the macOS SSV.',
    actions: [
      'Ensure gs.apple.com is reachable for all 6 Apple Silicon TSS personalization rounds.',
      'Retry with Erase & Restore if Preboot metadata is corrupted.',
    ],
  },
  {
    id: '0x69E',
    name: 'install_recoveryos',
    stage: 'RecoveryOS & L6 Attest',
    architecture: 'Apple Silicon',
    hardwareComponent: 'Paired RecoveryOS & SFR Volume',
    boardIc: 'APFS Recovery / SFR Container · TCON / Retimer',
    rootCause:
      'Writing paired RecoveryOS, System Firmware Recovery (SFR), and verifying display TCON / USB-C Retimer firmware consistency.',
    actions: [
      'Verify UniversalMac IPSW BuildManifest contains RecoveryOS and matches target BoardID.',
      'Inspect Ace/Retimer/TCON rails if RestoreOS panics during coprocessor firmware verification.',
    ],
  },
  {
    id: '0x699',
    name: 'verify_dfu_attestation_l6',
    stage: 'RecoveryOS & L6 Attest',
    architecture: 'Apple Silicon',
    hardwareComponent: 'Level 6 DFU Cryptographic Attestation',
    boardIc: 'Apple Silicon SEP · SSV Seal',
    rootCause:
      'Final Level 6 cryptographic DFU attestation and APFS Signed System Volume (SSV) seal verification before rebooting to Setup Assistant.',
    actions: [
      'Allow target Mac to reboot cleanly into macOS Setup Assistant without disconnecting power.',
    ],
  },
];

export function decodeCheckpointLocally(input: string): AppleCheckpointSpec | null {
  const clean = input.trim();
  if (!clean) return null;
  const low = clean.toLowerCase();
  const hexMatch = low.match(/0x([0-9a-f]{3,4})/);
  if (hexMatch) {
    const norm = `0x${hexMatch[1]}`.toLowerCase();
    const byHex = APPLE_CHECKPOINT_CATALOG.find((c) => c.id.toLowerCase() === norm);
    if (byHex) return byHex;
  }
  const byExact = APPLE_CHECKPOINT_CATALOG.find(
    (c) => c.id.toLowerCase() === low || c.name.toLowerCase() === low
  );
  if (byExact) return byExact;
  if (clean.length >= 3) {
    return (
      APPLE_CHECKPOINT_CATALOG.find(
        (c) =>
          c.name.toLowerCase().includes(low) ||
          c.hardwareComponent.toLowerCase().includes(low) ||
          c.boardIc.toLowerCase().includes(low)
      ) ?? null
    );
  }
  return null;
}

export function inferFirmwareKind(filename: string, identifier?: string): FirmwareKind {
  const fn = (filename || '').toLowerCase();
  const id = (identifier || '').toLowerCase();

  if (fn.includes('ibridge') || id.includes('ibridge')) {
    return 'ibridge';
  }
  if (
    fn.includes('universalmac') ||
    /^(mac|imac|macbook|macmini|macpro|macstudio)/.test(id)
  ) {
    return 'universal_mac';
  }
  if (
    fn.includes('iphone') ||
    fn.includes('ipad') ||
    fn.includes('ipod') ||
    /^(iphone|ipad|ipod)/.test(id)
  ) {
    return 'ios';
  }
  return 'other';
}

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const cleaned = raw.trim().replace(/^v/i, '').split('+')[0];
    const dashIdx = cleaned.indexOf('-');
    const coreStr = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
    const preStr = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
    const core = coreStr.split('.').map((part) => parseInt(part, 10) || 0);
    const pre = preStr ? preStr.split('.') : [];
    return { core, pre };
  };

  const pa = parse(a);
  const pb = parse(b);
  const maxCore = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < maxCore; i += 1) {
    const da = pa.core[i] ?? 0;
    const db = pb.core[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }

  // Semver 2.0.0: a pre-release version has lower precedence than a normal version
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  const maxPre = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < maxPre; i += 1) {
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const numA = /^\d+$/.test(ia);
    const numB = /^\d+$/.test(ib);
    if (numA && numB) {
      const na = Number(ia);
      const nb = Number(ib);
      if (na > nb) return 1;
      if (na < nb) return -1;
    } else if (numA !== numB) {
      // Numeric identifiers always have lower precedence than non-numeric identifiers
      return numA ? -1 : 1;
    } else if (ia !== ib) {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

export function getUsbPidLabel(mode: DeviceMode, pid?: string): string {
  const normPid = (pid || '').trim().toLowerCase().replace(/^0x/, '');
  if (normPid === '1227') return '0x1227 (SecureROM DFU)';
  if (normPid === '1281') return '0x1281 (iBoot Recovery)';
  if (normPid === '1282') return '0x1282 (RestoreOS)';
  if (normPid === '12a8') return '0x12A8 (Normal / usbmuxd)';
  if (normPid === '1905') return '0x1905 (Apple T2 BridgeOS)';

  switch (mode) {
    case 'DFU':
      return '0x1227 (SecureROM DFU)';
    case 'Recovery':
      return '0x1281 (iBoot Recovery)';
    case 'RestoreOS':
      return '0x1282 (RestoreOS)';
    case 'Normal':
    default:
      return '0x12A8 (Normal USB)';
  }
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

const INTEL_T2_STAGES: WorkflowBootStage[] = [
  {
    id: 'dfu_tss',
    key: 'securerom',
    label: 'DFU & TSS',
    subtitle: 'USB 05AC:1227 · CPID 0x8012 & 2× TSS',
    thresholdPct: 8,
    checkpointIds: ['0x1318', '0x1319'],
    hardwareComponents: ['T2 SecureROM', 'CD3217 USB-C', 'gs.apple.com TSS'],
    failureHints: [
      'Confirm cable is in the FRONT-left Thunderbolt 3 port on 2018–2020 T2 laptops (rightmost rear TB3 on Mac mini 2018 / iMac 2020).',
      'Verify host macOS "Allow accessories to connect" is set to Always and gs.apple.com is reachable (2 TSS calls).',
    ],
  },
  {
    id: 'recovery_iboot',
    key: 'ibec',
    label: 'Recovery iBoot',
    subtitle: 'iBSS → iBEC → RecoveryOS handoff',
    thresholdPct: 24,
    checkpointIds: ['0x131A', '0x131B'],
    hardwareComponents: ['T2 LPDDR4', 'iBSS / iBEC', 'RestoreRamDisk'],
    failureHints: [
      'Error 4014/4042 here points to T2 LPDDR instability, weak VBUS, or active Thunderbolt 3 cable.',
      'Error 21/4045 means macOS blocked USB re-enumeration from DFU (0x1227) to Recovery (0x1281).',
    ],
  },
  {
    id: 'nand_sep_macefi',
    key: 'sep',
    label: 'NAND, SEP & MacEFI',
    subtitle: 'ANS2 NAND FW, SEPOS & MacEFI pre-check',
    thresholdPct: 45,
    checkpointIds: ['0x60E', '0x666', '0x643'],
    hardwareComponents: ['ANS2 NAND', 'T2 SEP', 'MacEFI SPI'],
    failureHints: [
      'Error 4013/9 at 0x60E (update_NAND_firmware) indicates shorted PP2V5_NAND or failed T2 SSD controller.',
      'Disconnect damaged Touch Bar / trackpad flexes if T2 hangs during SEP (0x666) or peripheral init.',
    ],
  },
  {
    id: 'bridgeos_asr',
    key: 'filesystem',
    label: 'bridgeOS ASR (179 MB)',
    subtitle: 'Streaming 179 MB iBridgeOS APFS image',
    thresholdPct: 68,
    checkpointIds: ['0x603', '0x608'],
    hardwareComponents: ['bridgeOS APFS', 'T2 NVMe'],
    failureHints: [
      'Error 75/78 during T2 Revive means bridgeOS metadata is corrupt — switch to T2 Erase & Restore.',
      'Persistent Error 4013/6/9 during ASR points to failing T2 NAND or VBUS power rail droop.',
    ],
  },
  {
    id: 'se_macefi_fw',
    key: 'ibss',
    label: 'iBoot, SE & MacEFI FW',
    subtitle: 'Flashing T2 iBoot, Stockholm SE & MacEFI',
    thresholdPct: 86,
    checkpointIds: ['0x667', '0x670', '0x644'],
    hardwareComponents: ['Stockholm SE', 'MacEFI NOR', 'T2 iBoot'],
    failureHints: [
      'Checkpoint 0x667/0x670 flashes Stockholm Secure Element and x86 MacEFI SPI ROM — never unplug cable.',
      'Failures here point to Stockholm I2C bus fault or corrupted x86 MacEFI SPI flash.',
    ],
  },
  {
    id: 'seal_ready',
    key: 'seal',
    label: 'Seal & Ready',
    subtitle: 'bridgeOS sealed — boot macOS or Cmd+R',
    thresholdPct: 100,
    checkpointIds: ['0x699'],
    hardwareComponents: ['T2 Secure Boot', 'x86_64 Handoff'],
    failureHints: [
      'After T2 Erase & Restore (~96s avg), hold Cmd+R / Cmd+Opt+R (Internet Recovery) or use a bootable USB installer to reinstall macOS.',
    ],
  },
];

const APPLE_SILICON_STAGES: WorkflowBootStage[] = [
  {
    id: 'dfu_dual_tss',
    key: 'securerom',
    label: 'DFU & Dual-TSS',
    subtitle: 'USB 05AC:1227 · Dual-TSS & iBSS stage 1',
    thresholdPct: 6,
    checkpointIds: ['0x1318', '0x1319'],
    hardwareComponents: ['M-Series SecureROM', 'ACE2/ACE3 USB-C', 'Dual TSS'],
    failureHints: [
      'Confirm the exact model DFU port (FRONT-left on M4/M5 Air & Base M4/M5 14" MBP; REAR-left beside MagSafe 3 on M1–M3 & Pro/Max).',
      'Use a direct passive USB-C / TB4 cable with no hubs or active TB3 cables.',
    ],
  },
  {
    id: 'mboot_ibec_chain',
    key: 'ibec',
    label: 'mBoot → iBEC (12 FWs)',
    subtitle: 'Unified RAM init, 12 boot FWs & RestoreOS',
    thresholdPct: 18,
    checkpointIds: ['0x131A', '0x131B'],
    hardwareComponents: ['mBoot / LLB', 'iBEC', 'LPDDR Unified RAM'],
    failureHints: [
      'Error 4014/4042 here suggests wrong DFU port, outdated host macOS, or unified memory/PMU fault.',
      'Capture 1.2V UART serial output on an Apple Silicon host to inspect SecureROM/iBoot halts.',
    ],
  },
  {
    id: 'nand_sep_coproc',
    key: 'sep',
    label: 'NAND, SEP, TCON & Retimer',
    subtitle: 'ANS2 NAND, SEPOS, display TCON & Retimers',
    thresholdPct: 36,
    checkpointIds: ['0x60E', '0x666'],
    hardwareComponents: ['ANS2 NAND', 'SEPOS', 'TCON', 'USB-C Retimer'],
    failureHints: [
      'Error 4013/9 at 0x60E points to NAND power rails (PP2V5_NAND) or failing SSD module.',
      'Verify target AC power is attached so VBUS never sags under NAND write load.',
    ],
  },
  {
    id: 'macos_apfs_asr',
    key: 'filesystem',
    label: 'macOS APFS ASR (11 GB)',
    subtitle: 'Streaming 11.3 GB UniversalMac APFS volume',
    thresholdPct: 56,
    checkpointIds: ['0x603', '0x608'],
    hardwareComponents: ['APFS System Volume', 'ANS2 NVMe'],
    failureHints: [
      'Error 75/78 on Revive indicates corrupted APFS Preboot or low disk space — use Erase & Restore.',
      'Ensure host Mac has >=35 GB free scratch space for UniversalMac extraction.',
    ],
  },
  {
    id: 'cryptex_localpolicy',
    key: 'cryptex',
    label: 'Cryptex1 & LocalPolicy',
    subtitle: 'Installing Cryptex1 splats & signing LocalPolicy',
    thresholdPct: 76,
    checkpointIds: ['0x6A6', '0x6A5'],
    hardwareComponents: ['Cryptex1 OS/App', 'SEP LocalPolicy'],
    failureHints: [
      'Error 4047/10 at 0x6A6 (install_splat) indicates host macOS / Apple Configurator is older than the target UniversalMac IPSW.',
      'Ensure gs.apple.com is reachable for all 6 Apple Silicon TSS personalization rounds.',
    ],
  },
  {
    id: 'recoveryos_attest',
    key: 'recoveryos',
    label: 'RecoveryOS & L6 Attest',
    subtitle: 'Paired RecoveryOS, SFR & L6 DFU Attestation',
    thresholdPct: 90,
    checkpointIds: ['0x69E', '0x699'],
    hardwareComponents: ['Paired RecoveryOS', 'SFR', 'L6 Attestation'],
    failureHints: [
      'Verify BuildManifest.plist includes RecoveryOS and matches the target BoardID / ChipID.',
      'Do not interrupt USB or power during Level 6 DFU cryptographic attestation.',
    ],
  },
  {
    id: 'seal_setup',
    key: 'seal',
    label: 'Seal & Setup Assistant',
    subtitle: 'SSV cryptographic seal verified — boot macOS',
    thresholdPct: 100,
    checkpointIds: ['0x699'],
    hardwareComponents: ['APFS SSV Seal', 'macOS Setup Assistant'],
    failureHints: [
      'Apple Silicon Erase & Restore (~11–14 min) installs a complete bootable macOS — target boots directly into Setup Assistant.',
    ],
  },
];

const IOS_STAGES: WorkflowBootStage[] = [
  {
    id: 'ios-securerom',
    key: 'securerom',
    label: 'iOS BootROM / Recovery',
    subtitle: 'USB 05AC:1227 / 0x1281 enumeration',
    thresholdPct: 8,
    failureHints: ['Connect directly to the host Mac without USB hubs.'],
  },
  {
    id: 'ios-ibss',
    key: 'ibss',
    label: 'Sending iBSS',
    subtitle: 'Uploading signed stage-1 bootloader',
    thresholdPct: 24,
    failureHints: ['Error 4014 indicates cable drop or DRAM/PMIC hardware fault.'],
  },
  {
    id: 'ios-ibec',
    key: 'ibec',
    label: 'Sending iBEC',
    subtitle: 'Validating TSS signature & booting RestoreOS',
    thresholdPct: 48,
    failureHints: ['Verify signed iOS IPSW and active internet connectivity to gs.apple.com.'],
  },
  {
    id: 'ios-sep',
    key: 'sep',
    label: 'Flashing SEP & Baseband',
    subtitle: 'Updating Secure Enclave, baseband, and NOR',
    thresholdPct: 70,
    failureHints: ['Error 4013/9 points to NAND or baseband PMU issue.'],
  },
  {
    id: 'ios-filesystem',
    key: 'filesystem',
    label: 'Restoring iOS APFS',
    subtitle: 'Writing system volume & user partition layout',
    thresholdPct: 92,
    failureHints: ['Error 14 suggests corrupted IPSW archive or unstable Lightning/USB-C cable.'],
  },
  {
    id: 'ios-seal',
    key: 'seal',
    label: 'Seal & Activation',
    subtitle: 'APFS seal verified — rebooting to Hello screen',
    thresholdPct: 100,
    failureHints: ['Complete setup and Apple Activation after reboot.'],
  },
];

function detectDeviceProfileId(
  device: ConnectedDevice | null | undefined
): DeviceWorkflowProfile['profileId'] {
  if (!device) return 'unknown';
  const arch = device.architecture;
  const reqKind = device.requiredFirmwareKind;
  const prod = (device.productType || '').toLowerCase();
  const chip = (device.chipId || '').toLowerCase();

  if (
    arch === 'ibridge_t2' ||
    reqKind === 'ibridge' ||
    prod.includes('ibridge') ||
    chip === '0x8012' ||
    chip === '8012'
  ) {
    return 'intel_t2';
  }

  if (
    arch === 'ios' ||
    reqKind === 'ios' ||
    prod.startsWith('iphone') ||
    prod.startsWith('ipad') ||
    prod.startsWith('ipod')
  ) {
    return 'ios';
  }

  if (
    arch === 'apple_silicon' ||
    reqKind === 'universal_mac' ||
    /^(mac|imac21|macbookair10|macbookpro17|macbookpro18|macmini9)/.test(prod) ||
    /^0x(81|60)/.test(chip)
  ) {
    return 'apple_silicon';
  }

  return 'unknown';
}

export function buildFallbackWorkflowProfile(
  device: ConnectedDevice | null | undefined,
  hostIsAppleSilicon = true
): DeviceWorkflowProfile {
  const profileId = detectDeviceProfileId(device);

  if (profileId === 'intel_t2') {
    return {
      profileId: 'intel_t2',
      displayName: 'Intel Mac with Apple T2 Security Chip',
      shortBadge: 'Intel T2 · iBridgeOS',
      firmwareClassLabel: 'iBridgeOS IPSW (~700 MB)',
      requiredFirmwareKind: 'ibridge',
      hostIsAppleSilicon,
      estimatedReviveLabel: '~1 min (61s avg)',
      estimatedRestoreLabel: '~1.5 min (96s avg) + Cmd+R',
      requiredHostDiskGb: 4,
      tssRequestCount: 2,
      supportsAttestation: false,
      payloadSummary: '~700 MB iBridgeOS · 179 MB ASR + MacEFI + Stockholm SE',
      reviveCheckpoints: ['0x1318', '0x131A', '0x60E', '0x666', '0x667', '0x670'],
      restoreCheckpoints: ['0x1318', '0x131A', '0x60E', '0x666', '0x603', '0x667', '0x670'],
      reviveEffect:
        'Updates T2 BridgeOS firmware & Secure Enclave without erasing the internal macOS APFS volume or user data.',
      restoreEffect:
        'Erases T2 BridgeOS AND destroys internal SSD FileVault hardware keys — wipes all user data and requires macOS reinstall.',
      postRestoreNote:
        'Important: iBridgeOS IPSW only flashes the T2 Security Chip (~650 MB). After Erase & Restore, boot the Intel Mac with Cmd+Opt+R (Internet Recovery) or a bootable macOS USB installer to reinstall macOS.',
      dfuPortHint:
        'Left-edge FRONT Thunderbolt 3 port on 2018–2020 MacBook Air/Pro; rightmost rear TB3 beside HDMI/Ethernet on Mac mini 2018 & iMac 2020.',
      keyComboHint: T2_LAPTOP_KEY_COMBO,
      hostCompatibilityNote:
        'Intel T2 Revive/Restore works from any Apple Silicon or Intel macOS host via cfgutil or idevicerestore. USB-PD VDM and 1.2V UART serial are NOT supported on Intel T2 targets.',
      technicianChecklist: [
        'Connect a direct passive USB-C / TB4 cable to the T2 DFU port (front-left on T2 MacBooks).',
        'Use ONLY an iBridgeOS IPSW (~650 MB) — UniversalMac IPSWs are incompatible with Intel T2.',
        'Use the 3-second manual hardware key combo to enter T2 DFU (screen stays black).',
        'Keep target AC power connected and host macOS "Allow accessories to connect" set to Always.',
      ],
      supportedCommands: {
        enterDfuVdm: false,
        enterRecovery: false,
        restart: true,
        revive: true,
        restore: true,
        uart1v2Serial: false,
        idevicesyslog: false,
      },
      blockedCommandReasons: {
        enterDfuVdm:
          'Intel T2 Macs do not accept Apple Silicon macvdmtool USB-PD VDM DFU triggers. Use the 3-second T2 hardware key combo instead.',
        enterRecovery:
          'ideviceenterrecovery is for iOS/iPadOS devices only. Place Intel T2 into DFU Mode using the hardware key combo.',
        uart1v2Serial:
          'Apple Silicon 1.2V USB-C SBU UART (macvdmtool serial) is not exposed on Intel T2 targets; use a dedicated T2 serial probe if needed.',
        idevicesyslog:
          'idevicesyslog streams usbmuxd lockdown logs from Normal-mode iOS devices and is unavailable for Intel T2 Macs.',
      },
      stages: INTEL_T2_STAGES,
    };
  }

  if (profileId === 'apple_silicon') {
    const blockedCommandReasons: Record<string, string> = {
      enterRecovery:
        'ideviceenterrecovery applies to iOS/iPadOS devices only. Hold the Power button on Apple Silicon Macs for macOS Recovery, or use DFU Mode.',
      idevicesyslog:
        'idevicesyslog is only for iOS/iPadOS devices. Use 1.2V USB-C UART serial console for Apple Silicon boot logs.',
    };

    if (!hostIsAppleSilicon) {
      blockedCommandReasons.enterDfuVdm =
        'USB-PD VDM DFU trigger (macvdmtool) requires an Apple Silicon host Mac with AppleHPM. Use the 10-second manual hardware key combo on Intel hosts.';
      blockedCommandReasons.uart1v2Serial =
        'AppleHPM 1.2V USB-C UART serial console (macvdmtool serial) requires an Apple Silicon host Mac. Use an external debug cable on Intel hosts.';
    }

    return {
      profileId: 'apple_silicon',
      displayName: 'Apple Silicon Mac (M-Series SoC)',
      shortBadge: 'Apple Silicon · UniversalMac',
      firmwareClassLabel: 'UniversalMac IPSW (~15 GB)',
      requiredFirmwareKind: 'universal_mac',
      hostIsAppleSilicon,
      estimatedReviveLabel: '~3–5 min',
      estimatedRestoreLabel: '~11–14 min (687s avg)',
      requiredHostDiskGb: 35,
      tssRequestCount: 6,
      supportsAttestation: true,
      payloadSummary: '~15 GB UniversalMac · 11.3 GB ASR + Cryptex1 + RecoveryOS',
      reviveCheckpoints: ['0x1318', '0x131A', '0x60E', '0x666', '0x6A5', '0x69E', '0x699'],
      restoreCheckpoints: ['0x1318', '0x131A', '0x60E', '0x666', '0x603', '0x6A6', '0x6A5', '0x69E', '0x699'],
      reviveEffect:
        'Reflashes iBoot, LLB, SEPOS, and RecoveryOS firmware in place without erasing the APFS Data volume or user files.',
      restoreEffect:
        'Completely wipes the internal NVMe SSD and installs a fresh, cryptographically sealed macOS + system firmware from UniversalMac IPSW.',
      postRestoreNote:
        'UniversalMac IPSW includes the complete macOS operating system. After Erase & Restore completes, the Mac boots directly into Setup Assistant with no Internet Recovery step required.',
      dfuPortHint:
        'Rear-left TB port beside MagSafe 3 on M1–M3 & M4/M5 Pro/Max; FRONT-left port closest to trackpad on M4/M5 MacBook Air & Base M4/M5 14" MacBook Pro.',
      keyComboHint: APPLE_SILICON_LAPTOP_KEY_COMBO,
      hostCompatibilityNote: hostIsAppleSilicon
        ? 'Apple Silicon host detected: full AppleHPM USB-PD VDM DFU triggering and 1.2V USB-C UART serial console are enabled.'
        : 'Intel macOS host detected: DFU Revive/Restore via cfgutil works normally, but AppleHPM VDM DFU & 1.2V UART serial require an Apple Silicon host (use manual key combo).',
      technicianChecklist: [
        'Verify exact DFU port (M4/M5 Air & Base M4 14" MBP use FRONT-left port; Pro/Max & M1–M3 use REAR-left).',
        'Use ONLY a signed UniversalMac IPSW (~15 GB) — never select an iBridgeOS archive.',
        'Ensure host macOS / Apple Configurator is at least as new as the target IPSW (prevents Error 4047/10).',
        'Confirm 25–35 GB free disk space on the host Mac and direct cable with no USB hubs.',
      ],
      supportedCommands: {
        enterDfuVdm: hostIsAppleSilicon,
        enterRecovery: false,
        restart: true,
        revive: true,
        restore: true,
        uart1v2Serial: hostIsAppleSilicon,
        idevicesyslog: false,
      },
      blockedCommandReasons,
      stages: APPLE_SILICON_STAGES,
    };
  }

  if (profileId === 'ios') {
    return {
      profileId: 'ios',
      displayName: 'iOS / iPadOS Device',
      shortBadge: 'iOS / iPadOS',
      firmwareClassLabel: 'Device-Specific iOS IPSW',
      requiredFirmwareKind: 'ios',
      hostIsAppleSilicon,
      reviveEffect:
        'Updates iOS/iPadOS system firmware in place while attempting to preserve user data.',
      restoreEffect:
        'Erases internal storage and performs a clean factory restore using the matching signed iOS IPSW.',
      postRestoreNote:
        'After restore finishes, complete iOS Hello setup and Apple Activation (Find My / Activation Lock applies if enabled).',
      dfuPortHint: 'Connect the iOS/iPadOS device directly to a primary USB port on the host Mac.',
      keyComboHint:
        'Use Enter Recovery (Normal mode) or the model-specific Volume/Side button DFU sequence.',
      hostCompatibilityNote:
        'Supports ideviceenterrecovery, idevicesyslog, and idevicerestore/cfgutil on both Apple Silicon and Intel hosts.',
      technicianChecklist: [
        'Match the exact ProductType iOS IPSW archive.',
        'Connect directly without USB hubs.',
      ],
      supportedCommands: {
        enterDfuVdm: false,
        enterRecovery: true,
        restart: true,
        revive: true,
        restore: true,
        uart1v2Serial: false,
        idevicesyslog: true,
      },
      blockedCommandReasons: {
        enterDfuVdm:
          'USB-PD VDM DFU triggering (macvdmtool) is for Apple Silicon Macs only, not iOS/iPadOS devices.',
        uart1v2Serial:
          'Apple Silicon 1.2V USB-C SBU UART serial is not available on iOS/iPadOS devices; use idevicesyslog instead.',
      },
      stages: IOS_STAGES,
    };
  }

  return {
    profileId: 'unknown',
    displayName: 'Unidentified Apple Target',
    shortBadge: 'Detecting Architecture',
    firmwareClassLabel: 'Architecture-Matched IPSW',
    requiredFirmwareKind: 'other',
    hostIsAppleSilicon,
    reviveEffect:
      'Attempts a non-destructive firmware revive once target architecture is identified.',
    restoreEffect:
      'Erases target storage and flashes architecture-matched signed Apple firmware.',
    postRestoreNote:
      'Connect a target Mac in DFU mode or run Info Puller to lock in the exact Intel T2 vs Apple Silicon workflow.',
    dfuPortHint: 'Refer to the DFU Port & Cable Guide for the exact model-specific DFU port.',
    keyComboHint:
      'Apple Silicon: Power + L-Ctrl + L-Opt + R-Shift (10s) · Intel T2: 3s hold.',
    hostCompatibilityNote:
      'Connect a target device on USB-C to evaluate exact host and command capabilities.',
    technicianChecklist: [
      'Connect target Mac directly to the host Mac using a verified passive USB-C cable.',
      'Run Info Puller or Refresh Devices to classify Apple Silicon vs Intel T2.',
    ],
    supportedCommands: {
      enterDfuVdm: hostIsAppleSilicon,
      enterRecovery: false,
      restart: true,
      revive: true,
      restore: true,
      uart1v2Serial: hostIsAppleSilicon,
      idevicesyslog: false,
    },
    blockedCommandReasons: {
      enterRecovery: 'Enter Recovery is only available for Normal-mode iOS/iPadOS devices.',
      idevicesyslog: 'idevicesyslog is only available for Normal-mode iOS/iPadOS devices.',
      ...(hostIsAppleSilicon
        ? {}
        : {
            enterDfuVdm: 'USB-PD VDM DFU requires an Apple Silicon host Mac.',
            uart1v2Serial: '1.2V USB-C UART serial requires an Apple Silicon host Mac.',
          }),
    },
    stages: APPLE_SILICON_STAGES,
  };
}

/* Interactive Lab Preview fixture factory (used ONLY when user explicitly opens Interactive Preview while local bridge :8765 is offline) */
export function createPreviewData(nowMs: number = Date.now()): {
  devices: ConnectedDevice[];
  ipswStatus: IpswStatusResponse;
  systemScan: SystemIpswScanResponse;
  serialFrames: SerialLogFrame[];
} {
  const iso = (offsetMs = 0) => new Date(nowMs + offsetMs).toISOString();

  const rawDevices: ConnectedDevice[] = [
    {
      ecid: '0x000F9210A47B1104',
      ecidDecimal: '4382725216080132',
      udid: '00006041-001428C11A02801E',
      productType: 'Mac16,5',
      modelName: 'MacBook Pro 16" (M4 Max, 2024)',
      chipId: '0x6041',
      boardId: '0x0A',
      boardConfig: 'j616cap',
      boardModelLabel: 'J616cAP · MacBook Pro 16" (M4 Max)',
      architecture: 'apple_silicon',
      chipFamily: 'Apple M4 Max (T6041)',
      requiredFirmwareKind: 'universal_mac',
      fallbackApiIdentifier: 'Mac16,5',
      recommendedIpsw: 'UniversalMac_15.3.2_24D81_Restore.ipsw',
      recommendedIpswVersion: '15.3.2',
      recommendedIpswBuild: '24D81',
      recommendedIpswKind: 'universal_mac',
      bootromRegisters: {
        srtg: 'iBoot-11881.81.4',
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
      usbLocation: '0x02100000 (Left Rear DFU Port beside MagSafe 3)',
      lastSyncedAt: iso(),
      repairNotes:
        'Arrived no-boot after interrupted macOS Sequoia update. 20V 0.08A draw on USB-C ammeter; entered DFU cleanly via VDM.',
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
          modifiedAt: iso(-12 * 60000),
        },
        {
          filename: 'ECID_000F9210A47B1104_revive_attempt1.log',
          sizeBytes: 9120,
          modifiedAt: iso(-48 * 60000),
        },
      ],
      history: [
        {
          id: 'att-m4-2',
          attemptNumber: 2,
          timestamp: iso(-14 * 60000),
          completedAt: iso(-12 * 60000),
          action: 'revive',
          status: 'success',
          outcome: 'passed',
          summary: 'Revive (Preserve Data) passed via cfgutil — BootROM & SEP sealed cleanly',
          toolUsed: 'cfgutil',
          ipswFilename: 'UniversalMac_15.3.2_24D81_Restore.ipsw',
          attemptLogFile: 'ECID_000F9210A47B1104_revive_attempt2.log',
        },
        {
          id: 'att-m4-1',
          attemptNumber: 1,
          timestamp: iso(-50 * 60000),
          completedAt: iso(-48 * 60000),
          action: 'revive',
          status: 'error',
          outcome: 'failed',
          summary: 'Revive failed via cfgutil (rc=1)',
          failureReason:
            'AMRestoreErrorDomain error 4042 — Gave up waiting for device to transition to Recovery.',
          diagnosis: DFU_ERROR_CATALOG.find((e) => e.code === '4042') ?? null,
          toolUsed: 'cfgutil',
          ipswFilename: 'UniversalMac_15.3.2_24D81_Restore.ipsw',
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
      boardConfig: 'j140aap',
      boardModelLabel: 'J140aAP · Apple T2 Security Chip',
      architecture: 'ibridge_t2',
      chipFamily: 'Apple T2 Security Chip (iBridgeOS)',
      requiredFirmwareKind: 'ibridge',
      fallbackApiIdentifier: 'iBridge2,14',
      recommendedIpsw: 'iBridge2,1_9.3_22P3051_Restore.ipsw',
      recommendedIpswVersion: '9.3',
      recommendedIpswBuild: '22P3051',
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
      lastSyncedAt: iso(),
      repairNotes:
        'Stuck in 5V/20V loop after BridgeOS crash. Auto-matched iBridge2,1_9.3_22P3051_Restore.ipsw.',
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
          modifiedAt: iso(-25 * 60000),
        },
      ],
      history: [
        {
          id: 'att-t2-1',
          attemptNumber: 1,
          timestamp: iso(-27 * 60000),
          completedAt: iso(-25 * 60000),
          action: 'revive',
          status: 'error',
          outcome: 'failed',
          summary: 'Revive (Preserve Data) failed via cfgutil (rc=1)',
          failureReason:
            'AMRestoreErrorDomain error 4013 — Lost USB link during ANS2 NAND handoff.',
          diagnosis: DFU_ERROR_CATALOG.find((e) => e.code === '4013') ?? null,
          toolUsed: 'cfgutil',
          ipswFilename: 'iBridge2,1_9.3_22P3051_Restore.ipsw',
          attemptLogFile: 'ECID_001C88407F2A0918_revive_attempt1.log',
        },
      ],
    },
  ];

  const devices: ConnectedDevice[] = rawDevices.map((d) => ({
    ...d,
    workflowProfile: buildFallbackWorkflowProfile(d, true),
  }));

  const macFile = {
    filename: 'UniversalMac_15.3.2_24D81_Restore.ipsw',
    identifier: 'Mac16,5',
    supportedDevices: ['Mac16,5', 'MacBookAir10,1', 'MacBookPro18,1', 'Mac15,6', 'Mac16,10', 'Mac16,12'],
    version: '15.3.2',
    buildId: '24D81',
    sizeBytes: 15_340_820_480,
    sha1: '8a4e921b0c4f82e3d901a712c9a6302f4b18e7c4',
    sha256: '3c1f648e910a2b7c54e8d2098765f1a23c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f',
    verified: true,
    pinned: true,
    signingStatus: 'signed' as const,
    downloadedAt: iso(-86_400_000),
    localPath: './ipsw_cache/UniversalMac_15.3.2_24D81_Restore.ipsw',
    source: 'Apple Configurator Cache (Auto-Linked)',
    firmwareKind: 'universal_mac' as const,
  };

  const bridgeFile = {
    filename: 'iBridge2,1_9.3_22P3051_Restore.ipsw',
    identifier: 'iBridge2,14',
    supportedDevices: ['iBridge2,1', 'iBridge2,14', 'iBridge2,16', 'iBridge2,19'],
    version: '9.3',
    buildId: '22P3051',
    sizeBytes: 648_210_432,
    sha1: '4f1c2e9d87b1203fa5c77e12a98810bc554e92a1',
    sha256: '9d2a1b3c4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef',
    verified: true,
    pinned: false,
    signingStatus: 'signed' as const,
    downloadedAt: iso(-172_800_000),
    localPath: './ipsw_cache/iBridge2,1_9.3_22P3051_Restore.ipsw',
    source: 'Finder Restore Cache (Auto-Linked)',
    firmwareKind: 'ibridge' as const,
  };

  const ipswStatus: IpswStatusResponse = {
    cacheDir: './ipsw_cache',
    files: [macFile, bridgeFile],
    matchingFiles: [macFile],
    ibridgeCount: 1,
    universalMacCount: 1,
    latestIbridge: bridgeFile,
    latestUniversalMac: macFile,
    remoteLatest: null,
    updateStatus: 'up_to_date',
    onlineError: null,
    settings: {
      customFolders: [],
      autoPullSystemIpsw: true,
      autoDownloadMissingIpsw: true,
      autoUpdateFirmware: false,
      ecidLogMode: 'new_file',
      pinnedIpswFiles: [macFile.filename],
    },
    timestamp: iso(),
  };

  const systemScan: SystemIpswScanResponse = {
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
        ...macFile,
        alreadyInCache: true,
        sourceId: 'apple_configurator',
        sourcePath:
          '~/Library/Group Containers/K36BKF7T3D.group.com.apple.configurator/Library/Caches/Firmware/UniversalMac_15.3.2_24D81_Restore.ipsw',
      },
      {
        ...bridgeFile,
        alreadyInCache: true,
        sourceId: 'finder_mac',
        sourcePath:
          '~/Library/iTunes/Mac Software Updates/iBridge2,1_9.3_22P3051_Restore.ipsw',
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
      autoUpdateFirmware: false,
      ecidLogMode: 'new_file',
      pinnedIpswFiles: [macFile.filename],
    },
    timestamp: iso(),
  };

  const serialFrames: SerialLogFrame[] = [
    {
      id: 'ser-1',
      timestamp: iso(-8000),
      source: 'system',
      line: 'macvdmtool serial -> 1.2V UART debug console enabled on /dev/cu.debug-console (115200 8N1)',
      severity: 'info',
      matchedTags: [],
    },
    {
      id: 'ser-2',
      timestamp: iso(-7200),
      source: 'uart',
      line: 'iBoot-11881.81.4 (t6041-Release) :: Secure Boot Stage 1 initialized',
      severity: 'info',
      matchedTags: ['iBoot'],
    },
    {
      id: 'ser-3',
      timestamp: iso(-6400),
      source: 'uart',
      line: 'PMU: ACE3 USB-PD controller negotiated 20.0V / 3.25A (VBUS nominal)',
      severity: 'info',
      matchedTags: ['PMU'],
    },
    {
      id: 'ser-4',
      timestamp: iso(-5600),
      source: 'uart',
      line: 'SEP: Loading SEPOS firmware hash 0x8F4C... verified via BootROM',
      severity: 'info',
      matchedTags: ['SEP'],
    },
    {
      id: 'ser-5',
      timestamp: iso(-4800),
      source: 'uart',
      line: 'NAND: ANS2 NVMe namespace 1 online (1 TB, APFS container mounted)',
      severity: 'info',
      matchedTags: ['NAND'],
    },
    {
      id: 'ser-6',
      timestamp: iso(-3600),
      source: 'uart',
      line: 'PMU: Warning — USB-C port 1 VCONN transient retry (recovered in 4ms)',
      severity: 'warn',
      matchedTags: ['PMU'],
    },
    {
      id: 'ser-7',
      timestamp: iso(-2200),
      source: 'uart',
      line: 'panic(cpu 2 caller 0xfffffe0018a4c910): "ANS2 NAND controller timeout waiting for FTL commit"',
      severity: 'panic',
      matchedTags: ['panic', 'NAND'],
    },
  ];

  return { devices, ipswStatus, systemScan, serialFrames };
}

const initialPreview = createPreviewData();
export const PREVIEW_DEVICES: ConnectedDevice[] = initialPreview.devices;
export const PREVIEW_IPSW_STATUS: IpswStatusResponse = initialPreview.ipswStatus;
export const PREVIEW_SYSTEM_SCAN: SystemIpswScanResponse = initialPreview.systemScan;
export const PREVIEW_SERIAL_FRAMES: SerialLogFrame[] = initialPreview.serialFrames;
