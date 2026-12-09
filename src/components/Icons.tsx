import React from 'react';
import { Icon } from '@iconify/react';
import type { IconifyIcon } from '@iconify/types';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';

// ============================================================================
// Solar Bold Duotone Icons (Authentic Apple SF Symbols Hierarchical Duotone)
// Primary hardware, Apple, USB, CPU/SoC, firmware, terminal, shield, laptop,
// storage, download, upload, diagnostics, wrench, power, refresh, folder,
// clock, and alert glyphs.
// ============================================================================
import pulse2BoldDuotone from '@iconify-icons/solar/pulse-2-bold-duotone';
import dangerCircleBoldDuotone from '@iconify-icons/solar/danger-circle-bold-duotone';
import dangerBoldDuotone from '@iconify-icons/solar/danger-bold-duotone';
import dangerTriangleBoldDuotone from '@iconify-icons/solar/danger-triangle-bold-duotone';
import archiveBoldDuotone from '@iconify-icons/solar/archive-bold-duotone';
import bookmarkPlusBoldDuotone from '@iconify-icons/solar/bookmark-plus-bold-duotone';
import plugCircleBoldDuotone from '@iconify-icons/solar/plug-circle-bold-duotone';
import checkCircleBoldDuotone from '@iconify-icons/solar/check-circle-bold-duotone';
import checkSquareBoldDuotone from '@iconify-icons/solar/check-square-bold-duotone';
import clipboardBoldDuotone from '@iconify-icons/solar/clipboard-bold-duotone';
import clipboardListBoldDuotone from '@iconify-icons/solar/clipboard-list-bold-duotone';
import clockCircleBoldDuotone from '@iconify-icons/solar/clock-circle-bold-duotone';
import cloudDownloadBoldDuotone from '@iconify-icons/solar/cloud-download-bold-duotone';
import cpuBoltBoldDuotone from '@iconify-icons/solar/cpu-bolt-bold-duotone';
import downloadMinimalisticBoldDuotone from '@iconify-icons/solar/download-minimalistic-bold-duotone';
import eyeBoldDuotone from '@iconify-icons/solar/eye-bold-duotone';
import codeFileBoldDuotone from '@iconify-icons/solar/code-file-bold-duotone';
import filePlusBoldDuotone from '@iconify-icons/solar/file-plus-bold-duotone';
import documentTextBoldDuotone from '@iconify-icons/solar/document-text-bold-duotone';
import addFolderBoldDuotone from '@iconify-icons/solar/add-folder-bold-duotone';
import folderSearchBoldDuotone from '@iconify-icons/solar/folder-search-bold-duotone';
import gitBranchBoldDuotone from '@iconify-icons/solar/git-branch-bold-duotone';
import ssdRoundBoldDuotone from '@iconify-icons/solar/ssd-round-bold-duotone';
import historyBoldDuotone from '@iconify-icons/solar/history-bold-duotone';
import infoCircleBoldDuotone from '@iconify-icons/solar/info-circle-bold-duotone';
import keyboardBoldDuotone from '@iconify-icons/solar/keyboard-bold-duotone';
import laptopBoldDuotone from '@iconify-icons/solar/laptop-bold-duotone';
import layersBoldDuotone from '@iconify-icons/solar/layers-bold-duotone';
import linkMinimalistic2BoldDuotone from '@iconify-icons/solar/link-minimalistic-2-bold-duotone';
import lockKeyholeBoldDuotone from '@iconify-icons/solar/lock-keyhole-bold-duotone';
import minusCircleBoldDuotone from '@iconify-icons/solar/minus-circle-bold-duotone';
import moonStarsBoldDuotone from '@iconify-icons/solar/moon-stars-bold-duotone';
import closeSquareBoldDuotone from '@iconify-icons/solar/close-square-bold-duotone';
import powerBoldDuotone from '@iconify-icons/solar/power-bold-duotone';
import refreshBoldDuotone from '@iconify-icons/solar/refresh-bold-duotone';
import restartBoldDuotone from '@iconify-icons/solar/restart-bold-duotone';
import disketteBoldDuotone from '@iconify-icons/solar/diskette-bold-duotone';
import magnifierCheckBoldDuotone from '@iconify-icons/solar/magnifier-check-bold-duotone';
import settingsBoldDuotone from '@iconify-icons/solar/settings-bold-duotone';
import shieldBoldDuotone from '@iconify-icons/solar/shield-bold-duotone';
import shieldWarningBoldDuotone from '@iconify-icons/solar/shield-warning-bold-duotone';
import shieldCheckBoldDuotone from '@iconify-icons/solar/shield-check-bold-duotone';
import shieldKeyholeBoldDuotone from '@iconify-icons/solar/shield-keyhole-bold-duotone';
import starsMinimalisticBoldDuotone from '@iconify-icons/solar/stars-minimalistic-bold-duotone';
import sun2BoldDuotone from '@iconify-icons/solar/sun-2-bold-duotone';
import programmingBoldDuotone from '@iconify-icons/solar/programming-bold-duotone';
import stopwatchBoldDuotone from '@iconify-icons/solar/stopwatch-bold-duotone';
import trashBinTrashBoldDuotone from '@iconify-icons/solar/trash-bin-trash-bold-duotone';
import uploadMinimalisticBoldDuotone from '@iconify-icons/solar/upload-minimalistic-bold-duotone';
import usbBoldDuotone from '@iconify-icons/solar/usb-bold-duotone';
import volumeLoudBoldDuotone from '@iconify-icons/solar/volume-loud-bold-duotone';
import volumeCrossBoldDuotone from '@iconify-icons/solar/volume-cross-bold-duotone';
import wrenchBoldDuotone from '@iconify-icons/solar/wrench-bold-duotone';
import closeCircleBoldDuotone from '@iconify-icons/solar/close-circle-bold-duotone';
import boltBoldDuotone from '@iconify-icons/solar/bolt-bold-duotone';

// ============================================================================
// Phosphor Duotone Icons (Crisp UI controls, chevrons, arrows, copy, pin,
// wrap, search, play/pause, pencil, etc.)
// ============================================================================
import {
  ArrowBendDownLeftIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  ListIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  PauseIcon,
  PencilSimpleIcon,
  PlayIcon,
  PushPinIcon,
  PushPinSlashIcon,
  StopIcon,
  XIcon,
} from '@phosphor-icons/react';

export interface WorkbenchIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, 'color' | 'ref'> {
  className?: string;
  size?: number | string;
  color?: string;
}

export type WorkbenchIconComponent = React.FC<WorkbenchIconProps>;

function makeSolarIcon(
  iconData: IconifyIcon,
  displayName: string
): WorkbenchIconComponent {
  const Component: WorkbenchIconComponent = ({
    className,
    size,
    color,
    ...rest
  }) => {
    const mergedClass = className ? `shrink-0 ${className}` : 'shrink-0';
    return (
      <Icon
        icon={iconData}
        className={mergedClass}
        color={color}
        {...(size !== undefined ? { width: size, height: size } : {})}
        {...(rest as Record<string, unknown>)}
      />
    );
  };
  Component.displayName = displayName;
  return Component;
}

function makePhosphorIcon(
  PhosphorComp: PhosphorIcon,
  displayName: string
): WorkbenchIconComponent {
  const Component: WorkbenchIconComponent = ({
    className,
    size,
    color,
    ...rest
  }) => {
    const mergedClass = className ? `shrink-0 ${className}` : 'shrink-0';
    return (
      <PhosphorComp
        weight="duotone"
        className={mergedClass}
        color={color}
        {...(size !== undefined ? { size } : {})}
        {...(rest as Record<string, unknown>)}
      />
    );
  };
  Component.displayName = displayName;
  return Component;
}

// --- Solar Bold Duotone Exports ---
export const Activity = makeSolarIcon(pulse2BoldDuotone, 'Activity');
export const AlertCircle = makeSolarIcon(dangerCircleBoldDuotone, 'AlertCircle');
export const AlertOctagon = makeSolarIcon(dangerBoldDuotone, 'AlertOctagon');
export const AlertTriangle = makeSolarIcon(dangerTriangleBoldDuotone, 'AlertTriangle');
export const Archive = makeSolarIcon(archiveBoldDuotone, 'Archive');
export const BookmarkPlus = makeSolarIcon(bookmarkPlusBoldDuotone, 'BookmarkPlus');
export const Cable = makeSolarIcon(plugCircleBoldDuotone, 'Cable');
export const CheckCircle2 = makeSolarIcon(checkCircleBoldDuotone, 'CheckCircle2');
export const CheckSquare = makeSolarIcon(checkSquareBoldDuotone, 'CheckSquare');
export const Clipboard = makeSolarIcon(clipboardBoldDuotone, 'Clipboard');
export const ClipboardList = makeSolarIcon(clipboardListBoldDuotone, 'ClipboardList');
export const Clock = makeSolarIcon(clockCircleBoldDuotone, 'Clock');
export const CloudDownload = makeSolarIcon(cloudDownloadBoldDuotone, 'CloudDownload');
export const Cpu = makeSolarIcon(cpuBoltBoldDuotone, 'Cpu');
export const Download = makeSolarIcon(downloadMinimalisticBoldDuotone, 'Download');
export const Eye = makeSolarIcon(eyeBoldDuotone, 'Eye');
export const FileJson = makeSolarIcon(codeFileBoldDuotone, 'FileJson');
export const FilePlus2 = makeSolarIcon(filePlusBoldDuotone, 'FilePlus2');
export const FileText = makeSolarIcon(documentTextBoldDuotone, 'FileText');
export const FolderPlus = makeSolarIcon(addFolderBoldDuotone, 'FolderPlus');
export const FolderSearch = makeSolarIcon(folderSearchBoldDuotone, 'FolderSearch');
export const GitBranch = makeSolarIcon(gitBranchBoldDuotone, 'GitBranch');
export const HardDrive = makeSolarIcon(ssdRoundBoldDuotone, 'HardDrive');
export const History = makeSolarIcon(historyBoldDuotone, 'History');
export const Info = makeSolarIcon(infoCircleBoldDuotone, 'Info');
export const Keyboard = makeSolarIcon(keyboardBoldDuotone, 'Keyboard');
export const Laptop = makeSolarIcon(laptopBoldDuotone, 'Laptop');
export const Layers = makeSolarIcon(layersBoldDuotone, 'Layers');
export const Link2 = makeSolarIcon(linkMinimalistic2BoldDuotone, 'Link2');
export const Lock = makeSolarIcon(lockKeyholeBoldDuotone, 'Lock');
export const MinusCircle = makeSolarIcon(minusCircleBoldDuotone, 'MinusCircle');
export const Moon = makeSolarIcon(moonStarsBoldDuotone, 'Moon');
export const OctagonX = makeSolarIcon(closeSquareBoldDuotone, 'OctagonX');
export const Power = makeSolarIcon(powerBoldDuotone, 'Power');
export const RefreshCw = makeSolarIcon(refreshBoldDuotone, 'RefreshCw');
export const RotateCcw = makeSolarIcon(restartBoldDuotone, 'RotateCcw');
export const Save = makeSolarIcon(disketteBoldDuotone, 'Save');
export const SearchCheck = makeSolarIcon(magnifierCheckBoldDuotone, 'SearchCheck');
export const Settings = makeSolarIcon(settingsBoldDuotone, 'Settings');
export const Shield = makeSolarIcon(shieldBoldDuotone, 'Shield');
export const ShieldAlert = makeSolarIcon(shieldWarningBoldDuotone, 'ShieldAlert');
export const ShieldCheck = makeSolarIcon(shieldCheckBoldDuotone, 'ShieldCheck');
export const ShieldQuestion = makeSolarIcon(shieldKeyholeBoldDuotone, 'ShieldQuestion');
export const Sparkles = makeSolarIcon(starsMinimalisticBoldDuotone, 'Sparkles');
export const Sun = makeSolarIcon(sun2BoldDuotone, 'Sun');
export const Terminal = makeSolarIcon(programmingBoldDuotone, 'Terminal');
export const Timer = makeSolarIcon(stopwatchBoldDuotone, 'Timer');
export const Trash2 = makeSolarIcon(trashBinTrashBoldDuotone, 'Trash2');
export const Upload = makeSolarIcon(uploadMinimalisticBoldDuotone, 'Upload');
export const Usb = makeSolarIcon(usbBoldDuotone, 'Usb');
export const Volume2 = makeSolarIcon(volumeLoudBoldDuotone, 'Volume2');
export const VolumeX = makeSolarIcon(volumeCrossBoldDuotone, 'VolumeX');
export const Wrench = makeSolarIcon(wrenchBoldDuotone, 'Wrench');
export const XCircle = makeSolarIcon(closeCircleBoldDuotone, 'XCircle');
export const Zap = makeSolarIcon(boltBoldDuotone, 'Zap');

// --- Phosphor Duotone Exports ---
export const ArrowDown = makePhosphorIcon(ArrowDownIcon, 'ArrowDown');
export const ArrowRight = makePhosphorIcon(ArrowRightIcon, 'ArrowRight');
export const Check = makePhosphorIcon(CheckIcon, 'Check');
export const ChevronDown = makePhosphorIcon(CaretDownIcon, 'ChevronDown');
export const ChevronRight = makePhosphorIcon(CaretRightIcon, 'ChevronRight');
export const ChevronUp = makePhosphorIcon(CaretUpIcon, 'ChevronUp');
export const Copy = makePhosphorIcon(CopyIcon, 'Copy');
export const ExternalLink = makePhosphorIcon(ArrowSquareOutIcon, 'ExternalLink');
export const Loader2 = makePhosphorIcon(CircleNotchIcon, 'Loader2');
export const Menu = makePhosphorIcon(ListIcon, 'Menu');
export const Pause = makePhosphorIcon(PauseIcon, 'Pause');
export const Pencil = makePhosphorIcon(PencilSimpleIcon, 'Pencil');
export const Pin = makePhosphorIcon(PushPinIcon, 'Pin');
export const PinOff = makePhosphorIcon(PushPinSlashIcon, 'PinOff');
export const Play = makePhosphorIcon(PlayIcon, 'Play');
export const Search = makePhosphorIcon(MagnifyingGlassIcon, 'Search');
export const Send = makePhosphorIcon(PaperPlaneTiltIcon, 'Send');
export const Square = makePhosphorIcon(StopIcon, 'Square');
export const WrapText = makePhosphorIcon(ArrowBendDownLeftIcon, 'WrapText');
export const X = makePhosphorIcon(XIcon, 'X');
