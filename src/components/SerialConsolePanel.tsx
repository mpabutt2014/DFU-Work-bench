import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  Cable,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  FileText,
  Info,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Usb,
  X,
  Zap,
} from './Icons';
import { GlassWorkbenchIcon } from './GlassIcons';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  ConnectedDevice,
  PanicAnalysisReport,
  SavedSerialLogFile,
  SerialBaudRate,
  SerialCaptureMode,
  SerialLogFrame,
  SerialPortMeta,
  UsbProbeId,
  UsbProbeResponse,
} from '../types';
import {
  SERIAL_FILTER_TAGS,
  buildFallbackWorkflowProfile,
  formatBytes,
  formatTimestampShort,
} from '../data/dfuPorts';

interface SerialConsolePanelProps {
  frames: SerialLogFrame[];
  serialActive: boolean;
  serialPort: string | null;
  availablePorts: string[];
  activeLogFile: string | null;
  savedLogs: SavedSerialLogFile[];
  activeDevice: ConnectedDevice | null;
  useElevation: boolean;
  baudrate: SerialBaudRate;
  onChangeBaudrate: (b: SerialBaudRate) => void;
  onStartSerial: (mode: SerialCaptureMode, port?: string) => Promise<void>;
  onStopSerial: () => Promise<void>;
  onSendSerial: (command: string) => Promise<void>;
  onRefreshPorts: () => Promise<void>;
  onClearConsole: () => void;
  apiBaseUrl: string;
  previewMode?: boolean;
  authToken?: string | null;
  portDetails?: SerialPortMeta[];
  onSendToAiBrain?: (capturedLog: string) => void;
}

type CommandDeckTab = 'usb_hardware' | 'usb_logs' | 'usb_iboot_vdm' | 'optional_uart';

interface UsbDfuProbeSpec {
  key: string;
  id: UsbProbeId;
  arg?: string;
  label: string;
  cmdDisplay: string;
  safety: 'passive' | 'active' | 'vdm';
  modes: string;
  pulls: string;
  requiresConfirm?: boolean;
  confirmDesc?: string;
}

interface UartCommandSpec {
  cmd: string;
  label: string;
  category: string;
  pulls: string;
  destructive?: boolean;
}

// TAB 1: Pure USB-C Cable Hardware, BootROM & iBoot Pulls (Zero Extra Hardware)
const USB_HARDWARE_PROBES: UsbDfuProbeSpec[] = [
  {
    key: 'ioreg_usb_tree',
    id: 'ioreg_usb_tree',
    label: 'USB-C DFU Enumeration & PID Tree',
    cmdDisplay: 'ioreg -p IOUSB -w0 -l (VID 0x05AC)',
    safety: 'passive',
    modes: 'DFU / Recovery / RestoreOS / Normal',
    pulls:
      'Pulls exact Apple PID (0x1227 BootROM DFU, 0x1281 Recovery/iBoot, 0x1881 RestoreOS, 0x1901/0x1905 BootedOS), USB speed (480 Mbps vs 5 Gbps), LocationID, and raw BootROM serial descriptor over the plain USB-C cable — 100% safe even during restores.',
  },
  {
    key: 'irecovery_bootrom',
    id: 'irecovery_bootrom',
    label: 'SecureROM / BootROM Registers',
    cmdDisplay: 'irecovery -q',
    safety: 'active',
    modes: 'BootROM DFU (0x1227) & Recovery (0x1281)',
    pulls:
      'Pulls raw SoC SecureROM & iBoot registers over a plain USB-C DFU cable: CPID (ChipID), BDID (BoardID), ECID, CPFM (Production/Dev fuses), SCEP, SDOM, PROD, SRTG (SecureROM iBoot build), and live APNonce.',
  },
  {
    key: 'iboot_env_pull',
    id: 'iboot_env_pull',
    label: 'iBoot NVRAM & Boot Variables (Cable Only)',
    cmdDisplay: 'irecovery -q && irecovery -g <auto-boot, boot-args, boot-stage...>',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) & DFU (0x1227)',
    pulls:
      'Pulls live iBoot environment & NVRAM variables (auto-boot, boot-args, boot-stage, serial-number, config, oblit-inprogress, build-style) directly over the standard USB-C DFU cable with zero extra hardware.',
  },
  {
    key: 'cfgutil_identity',
    id: 'cfgutil_identity',
    label: 'Full Target Identity & Boot State (cfgutil)',
    cmdDisplay: 'cfgutil list && cfgutil get ECID UDID boardID chipID firmwareVersion...',
    safety: 'active',
    modes: 'DFU / Recovery / RestoreOS',
    pulls:
      'Pulls ECID, UDID, ProductType (Mac15,6 / iBridge2,12), ChipID, BoardID, SerialNumber, BootedState, FirmwareVersion, and BuildVersion via Apple Configurator over the USB-C DFU port.',
  },
  {
    key: 'usb_pd_power',
    id: 'usb_pd_power',
    label: 'USB-C PD Voltage & AppleHPM Electrical Health',
    cmdDisplay: 'ioreg AppleHPM + system_profiler SPUSBDataType / SPPowerDataType',
    safety: 'passive',
    modes: 'Any Connected Target',
    pulls:
      'Pulls AppleHPM USB-C port controller contract voltage/current/wattage (detects 5V stuck vs 20V healthy) and USB hub topology to catch CD3215/CD3217/SN2501 faults or PPBUS_G3H brownouts.',
  },
  {
    key: 'ncm_restore_stats',
    id: 'ncm_restore_stats',
    label: 'RestoreOS USB-NCM Transfer Counters (anri0)',
    cmdDisplay: 'netstat -ibn (anri* RestoreOS interfaces)',
    safety: 'passive',
    modes: 'RestoreOS (0x1881)',
    pulls:
      'Pulls live TX/RX byte and error counters on the anri0 USB-NCM tunnel created during RestoreOS so you can prove whether ASR firmware flashing is advancing or stuck at 59%/90%.',
  },
];

// TAB 2: Pure USB-C Boot, Restore, Checkpoints & Panic Logs (Zero Extra Hardware)
const USB_LOG_PULL_PROBES: UsbDfuProbeSpec[] = [
  {
    key: 'amp_unified_log_pull',
    id: 'amp_unified_log_pull',
    label: 'Apple DFU / AMRestore / iBoot Unified Log (30m)',
    cmdDisplay: 'log show --last 30m (AMPDevicesAgent / AMRestore / iBridgeUpdater / usbmuxd)',
    safety: 'passive',
    modes: 'Intel T2 & Apple Silicon (Cable Only)',
    pulls:
      'Pulls the last 30 minutes of Apple unified restore/DFU logs straight from the host USB-C stack — shows iBSS/iBEC handoffs, TSS personalization, RestoreOS transitions, and exact AMRestore failure codes.',
  },
  {
    key: 'usb_kernel_events_pull',
    id: 'usb_kernel_events_pull',
    label: 'USB-C / AppleHPM / IOUSBHost Kernel Events (30m)',
    cmdDisplay: 'log show --last 30m (IOUSBHostFamily / AppleHPM / AppleTypeC)',
    safety: 'passive',
    modes: 'Intel T2 & Apple Silicon (Cable Only)',
    pulls:
      'Pulls host kernel USB-C port events from the last 30 minutes — reveals cable disconnects, USB-C PD renegotiations, overcurrent trips, and exact timestamps when the MacBook dropped from DFU/RestoreOS.',
  },
  {
    key: 'checkpoint_timeline_pull',
    id: 'checkpoint_timeline_pull',
    label: 'Decoded Restore Checkpoint & Fault Timeline',
    cmdDisplay: 'Parse iBridgeUpdater + Workbench restore logs -> Hardware Checkpoint Map',
    safety: 'passive',
    modes: 'Intel T2 & Apple Silicon Post-Fail',
    pulls:
      'Extracts every Apple restore checkpoint (0x60E NAND, 0x667 MacEFI SPI, 0x1304 eDP/Display, 0x130A BMU, 0x130C IPD Trackpad, 0x1311 Wi-Fi, 0x132F SE) with instant logic-board subsystem annotations.',
  },
  {
    key: 'ibridge_logs_tail',
    id: 'ibridge_logs_tail',
    label: 'iBridgeUpdater / AMP Restore Log Tail',
    cmdDisplay: 'tail ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log',
    safety: 'passive',
    modes: 'Intel T2 & Apple Silicon',
    pulls:
      'Pulls the latest 65 lines of macOS iBridgeUpdater restore logs directly into the console so you can inspect failures or click "Analyze in AI Brain" for automatic schematic localization.',
  },
  {
    key: 'panic_crash_logs_pull',
    id: 'panic_crash_logs_pull',
    label: 'macOS / BridgeOS Kernel Panic & Crash Reports',
    cmdDisplay: 'Scan /Library/Logs/DiagnosticReports & ~/Library/Logs/DiagnosticReports',
    safety: 'passive',
    modes: 'Host & Synced BridgeOS / AMP Crashes',
    pulls:
      'Scans macOS DiagnosticReports for the newest .panic, .ips, BridgeOS, and AMPDevicesAgent crash reports and extracts panic strings, exception codes, and affected hardware subsystems.',
  },
  {
    key: 'idevice_diagnostics',
    id: 'idevice_diagnostics',
    label: 'Booted Device Lockdownd Identity (ideviceinfo)',
    cmdDisplay: 'ideviceinfo',
    safety: 'active',
    modes: 'Normal Booted iOS / iPadOS / Paired',
    pulls:
      'Pulls full lockdownd device info (ProductType, HardwareModel, OS/Build, ActivationState, SerialNumber) over the standard USB-C cable when booted in Normal mode.',
  },
];

// TAB 3: Pure USB-C Interactive iBoot & VDM Commands (Cable Only — Zero Extra Hardware)
const USB_IBOOT_AND_VDM_PROBES: UsbDfuProbeSpec[] = [
  {
    key: 'iboot_getenv_all',
    id: 'iboot_cmd_exec',
    arg: 'getenv',
    label: 'iBoot: Dump All NVRAM Env (getenv)',
    cmdDisplay: 'irecovery -c "getenv"',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Dumps all readable iBoot environment variables over the standard USB-C DFU cable with zero extra hardware.',
  },
  {
    key: 'iboot_getenv_bootargs',
    id: 'iboot_cmd_exec',
    arg: 'getenv boot-args',
    label: 'iBoot: Read boot-args Over USB-C',
    cmdDisplay: 'irecovery -g boot-args',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Reads active XNU kernel boot-args (e.g. -v verbose boot, debug flags) stored in iBoot NVRAM directly over USB-C.',
  },
  {
    key: 'iboot_getenv_autoboot',
    id: 'iboot_cmd_exec',
    arg: 'getenv auto-boot',
    label: 'iBoot: Check auto-boot Flag',
    cmdDisplay: 'irecovery -g auto-boot',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Checks whether auto-boot is stuck false (which traps Macs in Recovery Mode 0x1281 after a failed restore).',
  },
  {
    key: 'iboot_getenv_serial',
    id: 'iboot_cmd_exec',
    arg: 'getenv serial-number',
    label: 'iBoot: Read Hardware Serial Number',
    cmdDisplay: 'irecovery -g serial-number',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Reads the factory MacBook serial-number variable straight from iBoot over the USB-C cable even if macOS will not boot.',
  },
  {
    key: 'iboot_fix_autoboot',
    id: 'iboot_cmd_exec',
    arg: 'setenv auto-boot true',
    label: 'iBoot: Set auto-boot=true (Exit Recovery Loop)',
    cmdDisplay: 'irecovery -c "setenv auto-boot true"',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Sets iBoot auto-boot back to true over USB-C (follow with saveenv + reboot) to recover a Mac stuck in Recovery loop after restore.',
  },
  {
    key: 'iboot_saveenv',
    id: 'iboot_cmd_exec',
    arg: 'saveenv',
    label: 'iBoot: Commit NVRAM (saveenv)',
    cmdDisplay: 'irecovery -c "saveenv"',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Saves modified iBoot NVRAM variables (like auto-boot=true) to persistent flash over the plain USB-C cable.',
  },
  {
    key: 'iboot_reboot',
    id: 'iboot_cmd_exec',
    arg: 'reboot',
    label: 'iBoot: Reboot Target Over USB-C',
    cmdDisplay: 'irecovery -c "reboot"',
    safety: 'active',
    modes: 'Recovery / iBoot (0x1281) — Cable Only',
    pulls:
      'Sends a clean iBoot reboot command over the plain USB-C DFU cable to restart the target MacBook out of Recovery.',
    requiresConfirm: true,
    confirmDesc:
      'This sends irecovery -c "reboot" over the USB-C cable to immediately restart the target MacBook out of Recovery/iBoot Mode.',
  },
  {
    key: 'vdm_dfu_trigger',
    id: 'vdm_dfu_trigger',
    label: 'VDM: Force BootROM DFU (Cable Only)',
    cmdDisplay: 'macvdmtool dfu',
    safety: 'vdm',
    modes: 'Apple Silicon Host -> Apple Silicon Target',
    pulls:
      'Sends Apple USB-C PD VDM DFU sequence over CC pins (plain USB-C cable!) to force an unresponsive Apple Silicon Mac straight into BootROM DFU (0x1227) without touching the keyboard.',
    requiresConfirm: true,
    confirmDesc:
      'This sends macvdmtool dfu over USB-C CC pins to immediately force the connected Apple Silicon Mac into BootROM DFU (0x1227).',
  },
  {
    key: 'vdm_reboot',
    id: 'vdm_reboot',
    label: 'VDM: Warm SoC Reset (Cable Only)',
    cmdDisplay: 'macvdmtool reboot',
    safety: 'vdm',
    modes: 'Apple Silicon Host -> Apple Silicon Target',
    pulls:
      'Sends Apple USB-C PD VDM reboot over CC pins (plain USB-C cable!) to cleanly reset a hung Apple Silicon MacBook.',
    requiresConfirm: true,
    confirmDesc:
      'This sends macvdmtool reboot over USB-C CC pins to immediately restart the connected Apple Silicon target.',
  },
  {
    key: 'vdm_serial_enable',
    id: 'vdm_serial_enable',
    label: 'VDM: Mux DFU Port to 1.2V Serial',
    cmdDisplay: 'macvdmtool serial',
    safety: 'vdm',
    modes: 'Apple Silicon Host -> Apple Silicon Target',
    pulls:
      'Switches the target DFU port SBU1/SBU2 pins into 1.2V debug UART mode via USB-C CC VDM (note: capturing raw 1.2V SBU UART pins requires an optional 1.2V UART adapter).',
  },
];

// TAB 4: Optional External 1.2V UART & Serial Shell Reference
const OPTIONAL_UART_COMMANDS: UartCommandSpec[] = [
  { cmd: 'help', label: 'help', category: 'iBoot UART', pulls: 'Lists built-in iBoot / m1n1 commands over 1.2V SBU1/SBU2 UART.' },
  { cmd: 'printenv', label: 'printenv', category: 'iBoot UART', pulls: 'Dumps all iBoot NVRAM environment variables.' },
  { cmd: 'devicetree', label: 'devicetree', category: 'iBoot UART', pulls: 'Dumps Apple DeviceTree (ADT) SoC hardware nodes.' },
  { cmd: 'syscfg print', label: 'syscfg print', category: 'NAND SysCfg', pulls: 'Reads factory SysCfg keys (SrNm, MLB, Wi-Fi/BT MAC) from NAND.' },
  { cmd: 'pmgr', label: 'pmgr', category: 'Power / Clocks', pulls: 'Inspects SoC PMGR clock domains & power gates.' },
  { cmd: 'pmu', label: 'pmu', category: 'PMIC / Rails', pulls: 'Queries PMU fault latches, reset reason, and rail status.' },
  { cmd: 'nvme', label: 'nvme', category: 'ANS2 / NAND', pulls: 'Probes ANS2 NVMe controller & NAND dies.' },
  { cmd: 'sep', label: 'sep', category: 'SEP', pulls: 'Checks Secure Enclave Processor mailbox & boot state.' },
  { cmd: 'i2c', label: 'i2c', category: 'I2C / SMBUS', pulls: 'Inspects I2C bus devices (ACE/BMU/audio/trackpad) for pull-downs.' },
  { cmd: 'mem', label: 'mem', category: 'LPDDR', pulls: 'Reports unified LPDDR memory training & ECC map.' },
  { cmd: 'dmesg | tail -n 60', label: 'dmesg (XNU)', category: 'macOS Shell', pulls: 'Pulls latest 60 XNU kernel ring buffer lines from serial shell.' },
  { cmd: 'pmset -g log | tail -n 40', label: 'pmset shutdowns', category: 'macOS Shell', pulls: 'Pulls recent shutdown cause codes & battery/charger events.' },
  { cmd: 'reset', label: 'reset', category: 'Control', pulls: 'Hard-reboots target SoC over UART.', destructive: true },
  { cmd: 'poweroff', label: 'poweroff', category: 'Control', pulls: 'Powers down target PMU rails over UART.', destructive: true },
];

const BAUD_OPTIONS: SerialBaudRate[] = [115200, 230400, 460800, 921600];
const QUICK_IBOOT_USB_CMDS = ['getenv', 'getenv boot-args', 'getenv auto-boot', 'getenv serial-number', 'saveenv', 'reboot'];
const QUICK_UART_CMDS = ['help', 'printenv', 'devicetree', 'reset'];
const RENDER_WINDOW_SIZE = 400;

export const SerialConsolePanel: React.FC<SerialConsolePanelProps> = ({
  frames,
  serialActive,
  serialPort,
  availablePorts,
  activeLogFile,
  savedLogs,
  activeDevice,
  baudrate,
  onChangeBaudrate,
  onStartSerial,
  onStopSerial,
  onSendSerial,
  onRefreshPorts,
  onClearConsole,
  apiBaseUrl,
  previewMode = false,
  authToken = null,
  portDetails = [],
  onSendToAiBrain,
}) => {
  const [selectedPort, setSelectedPort] = useState<string>('');
  const [activeMode, setActiveMode] = useState<SerialCaptureMode | null>(null);
  const [showOptionalHardware, setShowOptionalHardware] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [paused, setPaused] = useState(false);
  const [autoPausedByScroll, setAutoPausedByScroll] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [showAllSavedLogs, setShowAllSavedLogs] = useState(false);

  const [txInput, setTxInput] = useState('');
  const [txHistory, setTxHistory] = useState<string[]>([]);
  const [txHistoryIdx, setTxHistoryIdx] = useState<number>(-1);
  const [sendingTx, setSendingTx] = useState(false);
  const [startingMode, setStartingMode] = useState<SerialCaptureMode | null>(null);

  // Command Deck & USB-C DFU Probe State
  const [showCommandDeck, setShowCommandDeck] = useState(true);
  const [deckTab, setDeckTab] = useState<CommandDeckTab>('usb_hardware');
  const [runningProbeKey, setRunningProbeKey] = useState<string | null>(null);
  const [lastProbeResult, setLastProbeResult] = useState<UsbProbeResponse | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [deckHint, setDeckHint] = useState<string | null>(null);
  const [copiedProbe, setCopiedProbe] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Inline Panic / Fault analysis
  const [analyzingPanic, setAnalyzingPanic] = useState(false);
  const [panicAnalysis, setPanicAnalysis] = useState<PanicAnalysisReport | null>(null);
  const [panicError, setPanicError] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const workflow = useMemo(
    () => activeDevice?.workflowProfile ?? buildFallbackWorkflowProfile(activeDevice),
    [activeDevice]
  );

  const uartBlocked = Boolean(activeDevice && !workflow.supportedCommands.uart1v2Serial);
  const vdmBlocked = Boolean(activeDevice && !workflow.supportedCommands.enterDfuVdm);
  const syslogBlocked = Boolean(activeDevice && !workflow.supportedCommands.idevicesyslog);
  const uartBlockedReason =
    workflow.blockedCommandReasons.uart1v2Serial ||
    '1.2V SBU1/SBU2 VDM UART is unsupported on this target/host architecture.';
  const vdmBlockedReason =
    workflow.blockedCommandReasons.enterDfuVdm ||
    'USB-C PD VDM commands (macvdmtool) require an Apple Silicon host and Apple Silicon target Mac.';
  const syslogBlockedReason =
    workflow.blockedCommandReasons.idevicesyslog ||
    'idevicesyslog requires an iOS/iPadOS Normal-mode lockdownd session.';

  // Detect active console TX capability cleanly
  const isIbootUsbMode =
    serialActive &&
    (activeMode === 'iboot_usb_console' ||
      (serialPort ?? '').toLowerCase().includes('iboot-irecovery'));

  const isReadOnlyStream =
    serialActive &&
    !isIbootUsbMode &&
    (activeMode === 'usbc_dfu_stream' ||
      activeMode === 'usbc_port_watch' ||
      activeMode === 'ibridge_tail_stream' ||
      activeMode === 'idevicesyslog' ||
      (serialPort ?? '').toLowerCase().includes('dfu-log-stream') ||
      (serialPort ?? '').toLowerCase().includes('port-ncm-watch') ||
      (serialPort ?? '').toLowerCase().includes('ibridge-tail') ||
      (serialPort ?? '').toLowerCase().includes('syslog'));

  const canTransmit = serialActive && !isReadOnlyStream;

  const portMetaMap = useMemo(() => {
    const map = new Map<string, SerialPortMeta>();
    for (const meta of portDetails) {
      map.set(meta.path, meta);
    }
    return map;
  }, [portDetails]);

  const panicCount = useMemo(
    () => frames.filter((f) => f.severity === 'panic').length,
    [frames]
  );
  const errorCount = useMemo(
    () => frames.filter((f) => f.severity === 'error').length,
    [frames]
  );

  const capturedPanicExcerpt = useMemo(() => {
    const panicIndices: number[] = [];
    for (let i = 0; i < frames.length; i += 1) {
      const low = frames[i].line.toLowerCase();
      if (
        frames[i].severity === 'panic' ||
        low.includes('panic(cpu') ||
        low.includes('debugger message:') ||
        low.includes('iboot panic') ||
        low.includes('ans2') ||
        low.includes('sep panic') ||
        low.includes('amrestoreerrordomain')
      ) {
        panicIndices.push(i);
      }
    }
    if (panicIndices.length === 0) return null;
    const lastIdx = panicIndices[panicIndices.length - 1];
    const start = Math.max(0, lastIdx - 12);
    const end = Math.min(frames.length, lastIdx + 40);
    return {
      count: panicIndices.length,
      headline: frames[lastIdx].line.slice(0, 140),
      excerpt: frames
        .slice(start, end)
        .map((f) => f.line)
        .join('\n'),
    };
  }, [frames]);

  const filteredFrames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return frames.filter((f) => {
      if (onlyErrors && f.severity !== 'panic' && f.severity !== 'error') {
        return false;
      }
      if (activeTags.length > 0) {
        const lineLow = f.line.toLowerCase();
        const matchesTag = activeTags.some(
          (tag) =>
            f.matchedTags.includes(tag) || lineLow.includes(tag.toLowerCase())
        );
        if (!matchesTag) return false;
      }
      if (q && !f.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [frames, onlyErrors, activeTags, searchQuery]);

  const hasActiveFilter =
    onlyErrors || activeTags.length > 0 || searchQuery.trim().length > 0;

  const hiddenOlderCount = showAllFrames
    ? 0
    : Math.max(0, filteredFrames.length - RENDER_WINDOW_SIZE);

  const visibleFrames = useMemo(() => {
    if (showAllFrames || filteredFrames.length <= RENDER_WINDOW_SIZE) {
      return filteredFrames;
    }
    return filteredFrames.slice(-RENDER_WINDOW_SIZE);
  }, [filteredFrames, showAllFrames]);

  const lastFrameId = visibleFrames.length > 0 ? visibleFrames[visibleFrames.length - 1].id : '';

  useEffect(() => {
    if (paused || autoPausedByScroll) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [lastFrameId, visibleFrames.length, paused, autoPausedByScroll]);

  const handleViewportScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom > 36) {
      if (!autoPausedByScroll) setAutoPausedByScroll(true);
    } else if (autoPausedByScroll) {
      setAutoPausedByScroll(false);
    }
  };

  const jumpToBottom = () => {
    setPaused(false);
    setAutoPausedByScroll(false);
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const toggleTag = (tag: string) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleStart = async (mode: SerialCaptureMode) => {
    if ((mode === 'attach' || mode === 'reboot_serial') && uartBlocked) return;
    if (mode === 'idevicesyslog' && syslogBlocked) return;
    setStartingMode(mode);
    setProbeError(null);
    setDeckHint(null);
    try {
      setActiveMode(mode);
      await onStartSerial(
        mode,
        mode === 'attach' || mode === 'reboot_serial' ? selectedPort || undefined : undefined
      );
    } finally {
      setStartingMode(null);
    }
  };

  const executeTx = async (rawCmd: string, recordHistory = true) => {
    if (!canTransmit) return;
    setSendingTx(true);
    try {
      await onSendSerial(rawCmd);
      if (recordHistory && rawCmd.trim()) {
        setTxHistory((prev) => {
          const next =
            prev[prev.length - 1] === rawCmd.trim()
              ? prev
              : [...prev.slice(-49), rawCmd.trim()];
          return next;
        });
      }
      setTxHistoryIdx(-1);
      setTxInput('');
    } finally {
      setSendingTx(false);
    }
  };

  const handleTxSubmit = async (cmd: string) => {
    if (!canTransmit || sendingTx) return;
    const clean = cmd.trim();
    const low = clean.toLowerCase();
    if (low === 'reset' || low === 'reboot' || low === 'poweroff') {
      setPendingConfirm({
        title: `Send '${low}' Command to Target Mac?`,
        description:
          low === 'poweroff'
            ? "Sending 'poweroff' cuts target PMU power rails and shuts down the MacBook."
            : `Sending '${low}' immediately restarts the connected MacBook over the ${isIbootUsbMode ? 'USB-C DFU cable (irecovery)' : '1.2V UART line'}.`,
        confirmLabel: `Send ${low}`,
        onConfirm: async () => {
          await executeTx(low, true);
        },
      });
      return;
    }
    await executeTx(clean, clean.length > 0);
  };

  const executeUsbProbe = async (spec: UsbDfuProbeSpec) => {
    setRunningProbeKey(spec.key);
    setProbeError(null);
    setDeckHint(null);
    try {
      if (previewMode) {
        const previewLines = [
          `[Preview · Pure USB-C Cable] ${spec.cmdDisplay}`,
          `Target: ${activeDevice?.modelName || 'MacBook (Preview)'} | ECID: ${activeDevice?.ecid || '0x001E008C26D30026'}`,
          `Output: ${spec.pulls}`,
        ];
        setLastProbeResult({
          ok: true,
          probeId: spec.id,
          title: spec.label,
          commandRun: spec.cmdDisplay,
          passive: spec.safety === 'passive',
          demoMode: true,
          lines: previewLines,
          output: previewLines.join('\n'),
        });
        return;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
        headers['X-Workbench-Token'] = authToken;
      }
      const res = await fetch(`${apiBaseUrl}/api/serial/usb-probe`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          probe: spec.id,
          ecid: activeDevice?.ecid || undefined,
          arg: spec.arg || undefined,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(err.detail || `USB-C cable pull failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as UsbProbeResponse;
      setLastProbeResult(data);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'USB-C DFU probe failed.');
    } finally {
      setRunningProbeKey(null);
    }
  };

  const handleClickUsbProbe = (spec: UsbDfuProbeSpec) => {
    if (runningProbeKey !== null) return;
    if (spec.safety === 'vdm' && vdmBlocked) {
      setProbeError(vdmBlockedReason);
      return;
    }
    if (spec.requiresConfirm) {
      setPendingConfirm({
        title: `Run ${spec.label} Over USB-C DFU Cable?`,
        description: spec.confirmDesc || spec.pulls,
        confirmLabel: `Run ${spec.cmdDisplay}`,
        onConfirm: async () => {
          await executeUsbProbe(spec);
        },
      });
      return;
    }
    void executeUsbProbe(spec);
  };

  const handleClickOptionalUartCmd = (spec: UartCommandSpec) => {
    setProbeError(null);
    if (!canTransmit) {
      setTxInput(spec.cmd);
      setDeckHint(
        `Staged "${spec.cmd}" — for cable-only iBoot commands click "Open USB-C iBoot Console" above, or attach an optional 1.2V UART adapter.`
      );
      return;
    }
    setDeckHint(null);
    void handleTxSubmit(spec.cmd);
  };

  const handleCopyProbeOutput = async () => {
    if (!lastProbeResult) return;
    try {
      await navigator.clipboard.writeText(
        `[${lastProbeResult.title}] (${lastProbeResult.commandRun})\n${lastProbeResult.output}`
      );
      setCopiedProbe(true);
      window.setTimeout(() => setCopiedProbe(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleTxKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (txHistory.length === 0) return;
      e.preventDefault();
      const nextIdx =
        txHistoryIdx === -1 ? txHistory.length - 1 : Math.max(0, txHistoryIdx - 1);
      setTxHistoryIdx(nextIdx);
      setTxInput(txHistory[nextIdx] ?? '');
    } else if (e.key === 'ArrowDown') {
      if (txHistoryIdx === -1) return;
      e.preventDefault();
      if (txHistoryIdx >= txHistory.length - 1) {
        setTxHistoryIdx(-1);
        setTxInput('');
      } else {
        const nextIdx = txHistoryIdx + 1;
        setTxHistoryIdx(nextIdx);
        setTxInput(txHistory[nextIdx] ?? '');
      }
    }
  };

  const exportTranscript = (sourceFrames: SerialLogFrame[], suffix: string) => {
    const text = sourceFrames
      .map((f) => `[${f.timestamp}] [${f.source}] ${f.line}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const baseName =
      activeLogFile?.replace(/\.log$/i, '') ||
      `usbc_serial_${activeDevice?.serialNumber || 'capture'}`;
    a.download = `${baseName}${suffix}.log`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleAnalyzePanic = async () => {
    if (frames.length === 0 || analyzingPanic) return;
    setAnalyzingPanic(true);
    setPanicError(null);
    try {
      const sample = (hasActiveFilter ? filteredFrames : frames)
        .slice(-500)
        .map((f) => f.line)
        .join('\n');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(`${apiBaseUrl}/api/diagnostics/panic-analyze`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: sample }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from panic analyzer`);
      }
      const data = (await res.json()) as PanicAnalysisReport;
      setPanicAnalysis(data);
    } catch (err) {
      setPanicError(
        err instanceof Error
          ? err.message
          : 'Could not analyze terminal output for fault signatures.'
      );
    } finally {
      setAnalyzingPanic(false);
    }
  };

  const displayedSavedLogs = showAllSavedLogs ? savedLogs : savedLogs.slice(0, 9);

  const renderProbeGrid = (items: UsbDfuProbeSpec[]) => (
    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
      {items.map((spec) => {
        const isRunning = runningProbeKey === spec.key;
        const isBlockedVdm = spec.safety === 'vdm' && vdmBlocked;
        const badgeClass =
          spec.safety === 'passive'
            ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
            : spec.safety === 'vdm'
              ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200';
        const badgeLabel =
          spec.safety === 'passive'
            ? 'Cable Only · Passive'
            : spec.safety === 'vdm'
              ? 'Cable Only · Apple Silicon VDM'
              : 'Cable Only · Active USB';

        return (
          <div
            key={spec.key}
            className="rounded-xl border border-white/10 bg-black/25 p-3 flex flex-col justify-between gap-2.5 hover:border-cyan-400/35 transition-colors"
          >
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100">{spec.label}</div>
                  <div className="font-mono text-[10px] text-cyan-300/90 truncate">
                    {spec.cmdDisplay}
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono text-[9px] font-bold uppercase shrink-0 ${badgeClass}`}
                >
                  {badgeLabel}
                </span>
              </div>
              <p className="text-[11px] text-[var(--wb-text-secondary)] leading-relaxed">
                <strong className="text-slate-200">Pulls over USB-C DFU:</strong> {spec.pulls}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/8">
              <span className="font-mono text-[10px] text-[var(--wb-text-muted)]">
                {spec.modes}
              </span>
              <button
                type="button"
                disabled={runningProbeKey !== null || isBlockedVdm}
                title={isBlockedVdm ? vdmBlockedReason : `Run ${spec.cmdDisplay}`}
                onClick={() => handleClickUsbProbe(spec)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors shrink-0 ${
                  isBlockedVdm
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-300/60 cursor-not-allowed'
                    : spec.requiresConfirm
                      ? 'border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30 disabled:opacity-45'
                      : 'border-cyan-400/45 bg-cyan-500/20 text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-45'
                }`}
              >
                {isRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : isBlockedVdm ? (
                  <Lock className="h-3 w-3" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                <span>
                  {isBlockedVdm ? 'Apple Silicon Only' : isRunning ? 'Pulling...' : 'Pull Now'}
                </span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--wb-border)] pb-4">
        <div className="flex items-start gap-3">
          <GlassWorkbenchIcon name="serial-console" active size="md" className="mt-0.5" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight text-[var(--wb-text)]">
                Pure USB-C DFU Port Logs &amp; iBoot Console
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                <Cable className="h-3 w-3" />
                <span>Standard USB-C Cable Only · Zero Extra Hardware</span>
              </span>
            </div>
            <p className="text-sm text-[var(--wb-text-secondary)]">
              Stream live Apple DFU/RestoreOS/iBoot unified logs, watch USB-C PID transitions &amp; RestoreOS MB/s, pull SecureROM/iBoot NVRAM variables, decode checkpoints &amp; panics, and send iBoot commands over a plain USB-C DFU cable.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <span
            className={
              serialActive
                ? 'text-emerald-400 font-semibold'
                : 'text-[var(--wb-text-muted)]'
            }
          >
            {serialActive ? `LIVE · ${serialPort ?? 'USB-C'}` : 'READY · USB-C DFU'}
          </span>
          {(panicCount > 0 || errorCount > 0) && (
            <>
              <span className="text-[var(--wb-border-strong)]">·</span>
              <button
                type="button"
                onClick={() => setOnlyErrors((v) => !v)}
                className="inline-flex items-center gap-1 text-red-400 hover:text-red-300"
              >
                <AlertOctagon className="h-3.5 w-3.5" />
                <span>
                  {panicCount} Panic / {errorCount} Err
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Primary Pure USB-C Cable Live Streams Bar (ZERO EXTRA HARDWARE!) */}
      <section className="rounded-lg border border-cyan-500/35 bg-[var(--wb-surface)] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Usb className="h-4 w-4 text-cyan-300" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-100">
              Pure USB-C Cable Live Streams (No Adapters Required · Intel T2 &amp; Apple Silicon)
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowOptionalHardware((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-black/25 px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:bg-white/10"
          >
            {showOptionalHardware ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            <span>Optional: External 1.2V UART / iOS Syslog</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={startingMode !== null}
            onClick={() => void handleStart('usbc_dfu_stream')}
            title="Live real-time macOS unified log stream for AMPDevicesAgent, AMRestore, iBridgeUpdater, iBoot, AppleHPM & IOUSBHost — 100% passive, zero extra hardware"
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 border border-cyan-400/40 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            {startingMode === 'usbc_dfu_stream' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Stream USB-C Boot &amp; Restore Logs</span>
          </button>

          <button
            type="button"
            disabled={startingMode !== null}
            onClick={() => void handleStart('usbc_port_watch')}
            title="100% passive live USB-C DFU port watcher: tracks PID transitions (0x1227 DFU -> 0x1281 Recovery -> 0x1881 RestoreOS -> BootedOS) and live anri0 MB/s transfer rate"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            {startingMode === 'usbc_port_watch' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>Watch USB-C Port &amp; NCM MB/s</span>
          </button>

          <button
            type="button"
            disabled={startingMode !== null}
            onClick={() => void handleStart('ibridge_tail_stream')}
            title="Live file tailer of ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log showing real-time checkpoints as restore progresses"
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/12 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/22 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            {startingMode === 'ibridge_tail_stream' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            <span>Tail iBridgeUpdater Log</span>
          </button>

          <button
            type="button"
            disabled={startingMode !== null}
            onClick={() => void handleStart('iboot_usb_console')}
            title="Open an interactive Pure USB-C iBoot shell via irecovery (no UART adapter needed) to query SecureROM registers and send Recovery/iBoot commands"
            className="inline-flex items-center gap-1.5 rounded-lg border border-fuchsia-400/45 bg-fuchsia-500/15 px-3 py-2 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/25 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            {startingMode === 'iboot_usb_console' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Terminal className="h-3.5 w-3.5" />
            )}
            <span>Open USB-C iBoot Console</span>
          </button>

          {serialActive && (
            <button
              type="button"
              onClick={() => void onStopSerial()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/55 bg-red-500/18 px-3 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/28 whitespace-nowrap shrink-0 transition-colors"
            >
              <Square className="h-3.5 w-3.5" />
              <span>Stop Stream</span>
            </button>
          )}
        </div>

        {/* Honest Hardware Physics Summary */}
        <div className="flex items-start gap-2 rounded-lg border border-emerald-400/25 bg-emerald-500/8 px-3 py-2 text-[11px] text-emerald-100/90">
          <ShieldCheck className="h-4 w-4 text-emerald-300 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <strong className="text-emerald-200">100% Standard USB-C DFU Cable:</strong> All 4 live streams above and all 22 cable-only pulls/commands below work with a regular USB-C to USB-C cable on both{' '}
            <strong className="text-slate-100">Intel T2</strong> and{' '}
            <strong className="text-slate-100">Apple Silicon (M1–M5)</strong> Macs (passive streams stay safe even while a DFU Restore is actively flashing).{' '}
            <span className="text-slate-300">
              Only raw pre-USB 1.2V SBU1/SBU2 electrical UART pins require an optional debug adapter (tucked under the Optional Hardware drawer).
            </span>
          </p>
        </div>

        {/* Optional External 1.2V UART Adapter / iOS Syslog Drawer */}
        {showOptionalHardware && (
          <div className="rounded-lg border border-white/12 bg-black/25 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Optional External 1.2V SBU1/SBU2 UART Adapter &amp; iOS Syslog
              </span>
              <span className="font-mono text-[10px] text-slate-400">{baudrate} 8N1</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={startingMode !== null || uartBlocked}
                  title={uartBlocked ? uartBlockedReason : 'Attach external 1.2V SBU1/SBU2 UART adapter'}
                  onClick={() => void handleStart('attach')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    uartBlocked
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300/70 cursor-not-allowed opacity-70'
                      : 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                  }`}
                >
                  {uartBlocked ? <Lock className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  <span>{uartBlocked ? '1.2V UART (Blocked)' : 'Attach 1.2V UART'}</span>
                </button>

                <button
                  type="button"
                  disabled={startingMode !== null || uartBlocked}
                  title={uartBlocked ? uartBlockedReason : 'Reboot target into 1.2V UART via macvdmtool'}
                  onClick={() => void handleStart('reboot_serial')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    uartBlocked
                      ? 'border-amber-500/30 bg-amber-500/8 text-amber-300/70 cursor-not-allowed opacity-65'
                      : 'border-amber-500/40 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20'
                  }`}
                >
                  {uartBlocked ? <Lock className="h-3 w-3" /> : <Terminal className="h-3 w-3" />}
                  <span>{uartBlocked ? 'Reboot + UART (Blocked)' : 'Reboot + 1.2V UART'}</span>
                </button>

                <button
                  type="button"
                  disabled={startingMode !== null || syslogBlocked}
                  title={syslogBlocked ? syslogBlockedReason : 'Stream iOS/iPadOS lockdownd syslog'}
                  onClick={() => void handleStart('idevicesyslog')}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    syslogBlocked
                      ? 'border-white/10 bg-white/5 text-slate-400 cursor-not-allowed opacity-60'
                      : 'border-white/15 bg-white/8 text-slate-100 hover:bg-white/15'
                  }`}
                >
                  {syslogBlocked && <Lock className="h-3 w-3 text-slate-400" />}
                  <span>{syslogBlocked ? 'idevicesyslog (iOS Only)' : 'idevicesyslog'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedPort}
                  disabled={serialActive}
                  onChange={(e) => setSelectedPort(e.target.value)}
                  aria-label="Optional External Serial Port"
                  className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2 py-1.5 font-mono text-[11px] text-[var(--wb-text)] disabled:opacity-50"
                >
                  <option value="">Auto /dev/cu.*</option>
                  {availablePorts.map((p) => {
                    const meta = portMetaMap.get(p);
                    const badge = meta?.isAppleDebug ? ' [Apple Debug]' : '';
                    return (
                      <option key={p} value={p}>
                        {p}
                        {badge}
                      </option>
                    );
                  })}
                </select>
                <select
                  value={baudrate}
                  disabled={serialActive}
                  onChange={(e) => onChangeBaudrate(Number(e.target.value) as SerialBaudRate)}
                  aria-label="UART Baud Rate"
                  className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-canvas)] px-2 py-1.5 font-mono text-[11px] text-[var(--wb-text)] disabled:opacity-50"
                >
                  {BAUD_OPTIONS.map((b) => (
                    <option key={b} value={b}>
                      {b} baud
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void onRefreshPorts()}
                  className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-secondary)] hover:text-[var(--wb-text)]"
                  title="Rescan /dev/cu.* ports"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {activeDevice && uartBlocked && (
              <div className="flex items-center gap-2 text-[11px] text-amber-200/90">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                <span>{uartBlockedReason}</span>
              </div>
            )}
          </div>
        )}

        {/* Filter & Search Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--wb-border)] pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SERIAL_FILTER_TAGS.map((tag) => {
              const active = activeTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? tag === 'panic' || tag === 'error'
                        ? 'border-red-500/55 bg-red-500/15 text-red-300 font-medium'
                        : 'border-cyan-500/55 bg-cyan-500/15 text-cyan-300 font-medium'
                      : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setOnlyErrors((v) => !v)}
              className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                onlyErrors
                  ? 'border-red-500/55 bg-red-500/15 text-red-300 font-medium'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
              }`}
            >
              Errors Only
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--wb-text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter terminal output..."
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

            {onSendToAiBrain && frames.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onSendToAiBrain(
                    capturedPanicExcerpt?.excerpt ||
                      frames
                        .slice(-250)
                        .map((f) => f.line)
                        .join('\n')
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-fuchsia-400/45 bg-fuchsia-500/15 px-2.5 py-1.5 text-xs font-medium text-fuchsia-200 hover:bg-fuchsia-500/25 whitespace-nowrap shrink-0 transition-colors"
              >
                <Sparkles className="h-3 w-3" />
                <span>Send to Offline AI Brain</span>
              </button>
            )}

            <button
              type="button"
              disabled={frames.length === 0 || analyzingPanic}
              onClick={() => void handleAnalyzePanic()}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/12 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
            >
              {analyzingPanic ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>{analyzingPanic ? 'Analyzing...' : 'Analyze Faults'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (paused || autoPausedByScroll) {
                  jumpToBottom();
                } else {
                  setPaused(true);
                }
              }}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs whitespace-nowrap shrink-0 transition-colors ${
                paused || autoPausedByScroll
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                  : 'border-[var(--wb-border)] bg-[var(--wb-surface-alt)] text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]'
              }`}
            >
              {paused || autoPausedByScroll ? (
                <Play className="h-3 w-3" />
              ) : (
                <Pause className="h-3 w-3" />
              )}
              <span>{paused || autoPausedByScroll ? 'Resume' : 'Pause'}</span>
            </button>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => exportTranscript(filteredFrames, '_filtered')}
                disabled={filteredFrames.length === 0}
                className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-300 hover:bg-blue-500/20 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Download className="h-3 w-3" />
                <span>Export Filtered</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => exportTranscript(frames, '')}
              disabled={frames.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-2.5 py-1.5 text-xs text-[var(--wb-text-secondary)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClearConsole();
                setPanicAnalysis(null);
                setPanicError(null);
                setLastProbeResult(null);
              }}
              className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-1.5 text-[var(--wb-text-muted)] hover:border-[var(--wb-border-strong)] hover:text-[var(--wb-text)]"
              title="Clear console buffer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Pure USB-C DFU Port Command Deck & Extraction Guide */}
      <section className="rounded-lg border border-cyan-500/30 bg-[var(--wb-surface)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wb-border)] bg-black/25 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Cable className="h-4 w-4 text-emerald-300 shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-100">
                  Pure USB-C DFU Port Pull Deck (Zero Extra Hardware)
                </h2>
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  22 Cable-Only Actions + Explanations
                </span>
              </div>
              <p className="text-[11px] text-[var(--wb-text-muted)]">
                One-click commands that pull BootROM registers, iBoot NVRAM, unified boot/restore logs, decoded checkpoints, USB-PD power, and panics straight over a regular USB-C cable.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowCommandDeck((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-black/30 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-white/10 shrink-0"
          >
            {showCommandDeck ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span>Hide Deck</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span>Show Pull Deck</span>
              </>
            )}
          </button>
        </div>

        {showCommandDeck && (
          <div className="p-4 space-y-3.5">
            {/* 4 Clean Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-3">
              <button
                type="button"
                onClick={() => setDeckTab('usb_hardware')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  deckTab === 'usb_hardware'
                    ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-100'
                    : 'border-white/12 bg-black/25 text-slate-300 hover:bg-white/8'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>USB-C BootROM &amp; iBoot Pulls ({USB_HARDWARE_PROBES.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setDeckTab('usb_logs')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  deckTab === 'usb_logs'
                    ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100'
                    : 'border-white/12 bg-black/25 text-slate-300 hover:bg-white/8'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Boot, Restore, Checkpoints &amp; Panics ({USB_LOG_PULL_PROBES.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setDeckTab('usb_iboot_vdm')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  deckTab === 'usb_iboot_vdm'
                    ? 'border-fuchsia-400/55 bg-fuchsia-500/20 text-fuchsia-100'
                    : 'border-white/12 bg-black/25 text-slate-300 hover:bg-white/8'
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                <span>USB-C iBoot Commands &amp; VDM ({USB_IBOOT_AND_VDM_PROBES.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setDeckTab('optional_uart')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  deckTab === 'optional_uart'
                    ? 'border-amber-400/50 bg-amber-500/18 text-amber-100'
                    : 'border-white/10 bg-black/20 text-slate-400 hover:bg-white/8'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                <span>Optional: 1.2V UART Ref ({OPTIONAL_UART_COMMANDS.length})</span>
              </button>
            </div>

            {probeError && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/45 bg-rose-500/12 px-3 py-2 text-xs text-rose-200">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                  <span>{probeError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setProbeError(null)}
                  className="text-rose-300 hover:text-white"
                  aria-label="Dismiss probe error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {deckHint && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-100">
                <div className="flex items-center gap-2 min-w-0">
                  <Info className="h-4 w-4 text-cyan-300 shrink-0" />
                  <span>{deckHint}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDeckHint(null)}
                  className="text-cyan-300 hover:text-white"
                  aria-label="Dismiss hint"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {deckTab === 'usb_hardware' && renderProbeGrid(USB_HARDWARE_PROBES)}
            {deckTab === 'usb_logs' && renderProbeGrid(USB_LOG_PULL_PROBES)}
            {deckTab === 'usb_iboot_vdm' && renderProbeGrid(USB_IBOOT_AND_VDM_PROBES)}

            {deckTab === 'optional_uart' && (
              <div className="space-y-2.5">
                <div className="rounded-lg border border-amber-400/25 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-100/90">
                  <strong>Optional External 1.2V UART Reference:</strong> Only needed if you attach an external 1.2V SBU1/SBU2 debug UART adapter. For zero-extra-hardware USB-C DFU logging, use the first 3 tabs and the 4 live USB-C streams above.
                </div>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                  {OPTIONAL_UART_COMMANDS.map((item) => (
                    <div
                      key={item.cmd}
                      className="rounded-xl border border-white/10 bg-black/25 p-3 flex flex-col justify-between gap-2"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-amber-200">
                            {item.label}
                          </span>
                          <span className="rounded border border-white/12 bg-white/5 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
                            {item.category}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--wb-text-secondary)] leading-relaxed">
                          {item.pulls}
                        </p>
                      </div>
                      <div className="flex justify-end pt-1 border-t border-white/8">
                        <button
                          type="button"
                          disabled={sendingTx}
                          onClick={() => handleClickOptionalUartCmd(item)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                            item.destructive
                              ? 'border-rose-400/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                              : canTransmit
                                ? 'border-amber-400/45 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                                : 'border-white/15 bg-white/8 text-slate-200 hover:bg-white/15'
                          }`}
                        >
                          <Send className="h-3 w-3" />
                          <span>{canTransmit ? `Send "${item.cmd}"` : `Stage "${item.cmd}"`}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Latest USB-C Cable Pull Output Preview */}
            {lastProbeResult && (
              <div className="rounded-xl border border-emerald-400/35 bg-black/40 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="rounded border border-emerald-400/45 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-emerald-200">
                      USB-C Cable Pull Result
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      {lastProbeResult.title}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 truncate">
                      ({lastProbeResult.commandRun})
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyProbeOutput()}
                      className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/30 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/10"
                    >
                      {copiedProbe ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 text-cyan-300" />
                      )}
                      <span>{copiedProbe ? 'Copied' : 'Copy'}</span>
                    </button>
                    {onSendToAiBrain && (
                      <button
                        type="button"
                        onClick={() =>
                          onSendToAiBrain(
                            `[USB-C Cable Pull: ${lastProbeResult.title}]\n${lastProbeResult.output}`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-fuchsia-400/45 bg-fuchsia-500/20 px-2 py-1 text-[11px] font-semibold text-fuchsia-100 hover:bg-fuchsia-500/30"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>Analyze in AI Brain</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLastProbeResult(null)}
                      className="text-slate-400 hover:text-white p-1"
                      aria-label="Close probe output"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <pre className="max-h-44 overflow-auto rounded-lg border border-white/10 bg-slate-950/90 p-2.5 font-mono text-[11px] text-emerald-200/95 whitespace-pre-wrap break-all">
                  {lastProbeResult.output || '(no output returned)'}
                </pre>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Inline Fault / Panic Analysis Banner */}
      {(panicError || panicAnalysis) && (
        <section className="rounded-lg border border-amber-500/40 bg-[var(--wb-surface)] p-4 space-y-3 animate-modal-enter">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--wb-text)]">
              <Sparkles className="h-4 w-4 text-amber-400" />
              <span>USB-C / Boot Log Fault &amp; Panic Analysis</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setPanicAnalysis(null);
                setPanicError(null);
              }}
              aria-label="Dismiss panic analysis"
              className="text-[var(--wb-text-muted)] hover:text-[var(--wb-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {panicError && (
            <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{panicError}</span>
            </div>
          )}

          {panicAnalysis && (
            <div className="space-y-2.5">
              <div className="text-xs text-[var(--wb-text-secondary)]">
                {panicAnalysis.summary}
                {panicAnalysis.soc && (
                  <span className="ml-2 font-mono text-[11px] text-[var(--wb-text-muted)]">
                    · SoC: {panicAnalysis.soc}
                  </span>
                )}
              </div>
              {panicAnalysis.findings.length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {panicAnalysis.findings.map((finding) => (
                    <div
                      key={finding.id}
                      className="rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--wb-text)]">
                          {finding.title}
                        </span>
                        <span className="font-mono text-[10px] uppercase text-amber-300">
                          {finding.subsystem} · {finding.severity}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--wb-text-secondary)] leading-relaxed">
                        {finding.likelyCause}
                      </p>
                      {finding.actions.length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[var(--wb-text)]">
                          {finding.actions.slice(0, 3).map((act, i) => (
                            <li key={i}>{act}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Live Terminal Output Viewport + Cable-Only iBoot / UART TX Bar */}
      <section className="relative rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-terminal)] overflow-hidden shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-4 py-2 font-mono text-[11px] text-slate-400">
          <span className="tabular-nums">
            Showing {visibleFrames.length}
            {hiddenOlderCount > 0 ? ` (latest ${RENDER_WINDOW_SIZE} of ${filteredFrames.length})` : ''} /{' '}
            {frames.length} lines
            {activeLogFile ? ` · Recording -> ./serial_logs/${activeLogFile}` : ''}
          </span>
          <div className="flex items-center gap-3">
            {hiddenOlderCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllFrames(true)}
                className="text-blue-400 hover:text-blue-300 underline underline-offset-2"
              >
                Show older (+{hiddenOlderCount})
              </button>
            )}
            {showAllFrames && filteredFrames.length > RENDER_WINDOW_SIZE && (
              <button
                type="button"
                onClick={() => setShowAllFrames(false)}
                className="text-slate-400 hover:text-slate-200 underline underline-offset-2"
              >
                Window latest {RENDER_WINDOW_SIZE}
              </button>
            )}
            <span>Pure USB-C DFU Stream &amp; iBoot · UTF-8</span>
          </div>
        </div>

        <div className="relative">
          {capturedPanicExcerpt && (
            <div className="mx-3 mt-2 mb-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/45 bg-rose-500/12 px-3 py-2 text-xs text-rose-100">
              <div className="flex items-center gap-2 min-w-0">
                <AlertOctagon className="h-4 w-4 text-rose-400 shrink-0" />
                <div className="min-w-0">
                  <span className="font-semibold text-rose-200">
                    Fault / Panic Auto-Captured ({capturedPanicExcerpt.count} line
                    {capturedPanicExcerpt.count > 1 ? 's' : ''}):
                  </span>{' '}
                  <span className="font-mono text-[11px] text-rose-100/90 truncate inline-block max-w-[420px] align-bottom">
                    {capturedPanicExcerpt.headline}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleAnalyzePanic()}
                  className="rounded-md border border-amber-400/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
                >
                  Decode Fault
                </button>
                {onSendToAiBrain && (
                  <button
                    type="button"
                    onClick={() => onSendToAiBrain(capturedPanicExcerpt.excerpt)}
                    className="rounded-md border border-fuchsia-400/45 bg-fuchsia-500/20 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-100 hover:bg-fuchsia-500/30"
                  >
                    Open in AI Brain + Schematics
                  </button>
                )}
              </div>
            </div>
          )}

          <div
            ref={scrollContainerRef}
            onScroll={handleViewportScroll}
            className="h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed space-y-1"
          >
            {visibleFrames.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-slate-500 gap-2">
                <Usb className="h-7 w-7 text-cyan-500/60" />
                <div className="text-xs font-medium text-slate-300">
                  {frames.length === 0
                    ? 'Plug a standard USB-C cable into the MacBook DFU port — click "Stream USB-C Boot & Restore Logs" or any Pull button above (zero extra hardware required).'
                    : 'No log lines match the active filter.'}
                </div>
              </div>
            ) : (
              visibleFrames.map((f) => {
                const rowClass =
                  f.severity === 'panic'
                    ? 'bg-red-500/15 text-red-300 px-2 py-0.5 rounded'
                    : f.severity === 'error'
                      ? 'text-red-400'
                      : f.severity === 'warn'
                        ? 'text-amber-300'
                        : f.source === 'usb-probe'
                          ? 'text-emerald-300'
                          : f.source === 'system'
                            ? 'text-blue-300'
                            : 'text-slate-200';
                return (
                  <div key={f.id} className={`flex items-start gap-3 ${rowClass}`}>
                    <span className="text-slate-500 select-none shrink-0 tabular-nums">
                      {formatTimestampShort(f.timestamp)}
                    </span>
                    <span className="text-slate-500 uppercase text-[10px] mt-0.5 w-16 shrink-0 select-none">
                      {f.source}
                    </span>
                    <span className="break-all flex-1">{f.line}</span>
                  </div>
                );
              })
            )}
          </div>

          {(autoPausedByScroll || paused) && visibleFrames.length > 0 && (
            <button
              type="button"
              onClick={jumpToBottom}
              className="absolute bottom-3 right-4 inline-flex items-center gap-1.5 rounded-full border border-blue-500/50 bg-slate-900/95 px-3 py-1.5 font-mono text-[11px] font-medium text-blue-300 shadow-lg hover:bg-slate-800"
            >
              <ArrowDown className="h-3 w-3" />
              <span>Jump to bottom</span>
            </button>
          )}
        </div>

        {/* Interactive Cable-Only USB-C iBoot TX / Optional UART TX Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleTxSubmit(txInput);
          }}
          className="flex flex-wrap items-center gap-2 border-t border-slate-800 bg-slate-900/95 px-4 py-2.5"
        >
          <span
            className={`font-mono text-xs font-semibold select-none ${
              isIbootUsbMode ? 'text-fuchsia-300' : 'text-blue-400'
            }`}
          >
            {isIbootUsbMode ? 'USB-C iBoot TX>' : 'TX>'}
          </span>
          <input
            type="text"
            value={txInput}
            onChange={(e) => {
              setTxInput(e.target.value);
              setTxHistoryIdx(-1);
            }}
            onKeyDown={handleTxKeyDown}
            disabled={!canTransmit}
            placeholder={
              isIbootUsbMode
                ? 'Send Pure USB-C iBoot command (getenv, getenv boot-args, setenv auto-boot true, saveenv, reboot)...'
                : isReadOnlyStream
                  ? 'Passive read-only USB-C stream active — click "Open USB-C iBoot Console" for interactive cable-only iBoot TX...'
                  : serialActive
                    ? 'Send command (Up/Down for history)...'
                    : 'Click "Open USB-C iBoot Console" above to send iBoot commands over a plain USB-C cable...'
            }
            className="flex-1 min-w-[200px] bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {!isIbootUsbMode && canTransmit && (
              <button
                type="button"
                disabled={sendingTx}
                onClick={() => void executeTx('\x03', false)}
                title="Send Ctrl+C (ETX 0x03) interrupt"
                className="rounded border border-amber-500/45 bg-amber-500/12 px-2 py-1 font-mono text-[11px] text-amber-300 hover:bg-amber-500/20 disabled:opacity-35 whitespace-nowrap shrink-0"
              >
                Ctrl+C
              </button>
            )}
            {(isIbootUsbMode ? QUICK_IBOOT_USB_CMDS : QUICK_UART_CMDS).map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={!canTransmit || sendingTx}
                onClick={() => void handleTxSubmit(cmd)}
                className={`rounded border px-2 py-1 font-mono text-[11px] disabled:opacity-35 whitespace-nowrap shrink-0 ${
                  cmd === 'reset' || cmd === 'reboot'
                    ? 'border-red-500/45 bg-red-500/12 text-red-300 hover:bg-red-500/20'
                    : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                {cmd}
              </button>
            ))}
            <button
              type="submit"
              disabled={!canTransmit || sendingTx}
              className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Send className="h-3 w-3" />
              <span>{txInput.trim() ? 'Send' : isIbootUsbMode ? 'Send' : 'Wake (↵)'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Saved Serial Log Files */}
      {savedLogs.length > 0 && (
        <section className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--wb-text)]">
              Saved USB-C &amp; Serial Captures (./serial_logs · {savedLogs.length})
            </h3>
            {savedLogs.length > 9 && (
              <button
                type="button"
                onClick={() => setShowAllSavedLogs((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:text-cyan-300"
              >
                {showAllSavedLogs ? (
                  <>
                    <ChevronUp className="h-3.5 w-3.5" />
                    <span>Show less</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3.5 w-3.5" />
                    <span>Show all ({savedLogs.length})</span>
                  </>
                )}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {displayedSavedLogs.map((log) => (
              <div
                key={log.filename}
                className="flex items-center justify-between gap-2 rounded-md border border-[var(--wb-border)] bg-[var(--wb-surface-alt)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-[var(--wb-text)] truncate">{log.filename}</div>
                  <div className="font-mono text-[11px] text-[var(--wb-text-muted)] tabular-nums">
                    {formatBytes(log.sizeBytes)}
                  </div>
                </div>
                {!previewMode && (
                  <a
                    href={`${apiBaseUrl}/api/serial/logs/${encodeURIComponent(log.filename)}`}
                    download={log.filename}
                    className="rounded border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-2 py-1 text-[11px] text-[var(--wb-text)] hover:bg-[var(--wb-elevated)] whitespace-nowrap shrink-0"
                  >
                    .log
                  </a>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Confirm Destructive USB-C iBoot / VDM / UART Action */}
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description ?? ''}
        confirmLabel={pendingConfirm?.confirmLabel ?? 'Confirm'}
        cancelLabel="Cancel"
        tone="danger"
        onCancel={() => setPendingConfirm(null)}
        onConfirm={async () => {
          const action = pendingConfirm?.onConfirm;
          setPendingConfirm(null);
          if (action) await action();
        }}
      />
    </div>
  );
};
