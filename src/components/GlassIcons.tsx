import React, { useState } from 'react';
import { Icon } from '@iconify/react';
import type { IconifyIcon } from '@iconify/types';
import usbBoldDuotone from '@iconify-icons/solar/usb-bold-duotone';
import magniferBugBoldDuotone from '@iconify-icons/solar/magnifer-bug-bold-duotone';
import boltCircleBoldDuotone from '@iconify-icons/solar/bolt-circle-bold-duotone';
import layersBoldDuotone from '@iconify-icons/solar/layers-bold-duotone';
import programmingBoldDuotone from '@iconify-icons/solar/programming-bold-duotone';
import historyBoldDuotone from '@iconify-icons/solar/history-bold-duotone';
import bookBookmarkBoldDuotone from '@iconify-icons/solar/book-bookmark-bold-duotone';
import shieldCheckBoldDuotone from '@iconify-icons/solar/shield-check-bold-duotone';
import boxBoldDuotone from '@iconify-icons/solar/box-bold-duotone';
import cpuBoltBoldDuotone from '@iconify-icons/solar/cpu-bolt-bold-duotone';
import { APP_GLASS_LOGO_DATA_URI } from '../assets/appGlassLogoData';

export type GlassIconName =
  | 'usb-target'
  | 'info-puller'
  | 'dfu-restore'
  | 'ipsw-manager'
  | 'serial-console'
  | 'ecid-sessions'
  | 'dfu-guide'
  | 'ai-brain'
  | 'permissions'
  | 'updates';

interface AppGlassLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const LOGO_SIZE_CLASSES: Record<NonNullable<AppGlassLogoProps['size']>, string> = {
  sm: 'h-7 w-7',
  md: 'h-9 w-9',
  lg: 'h-12 w-12',
};

/**
 * Dark Liquid Glass AppleDFU Workbench Brand Logo.
 * Renders the embedded optical liquid-glass icon with an obsidian specular rim
 * and a crisp Solar Bold Duotone SoC fallback if the data URI fails to decode.
 */
export const AppGlassLogo: React.FC<AppGlassLogoProps> = ({ size = 'md', className = '' }) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className={`wb-logo-frame shrink-0 flex items-center justify-center bg-gradient-to-br from-sky-500/25 via-blue-600/25 to-slate-950/90 ${LOGO_SIZE_CLASSES[size]} ${className}`}
      aria-hidden="true"
    >
      {!imgFailed ? (
        <img
          src={APP_GLASS_LOGO_DATA_URI}
          alt="AppleDFU Workbench Liquid Glass Logo"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover scale-[1.24]"
        />
      ) : (
        <Icon
          icon={cpuBoltBoldDuotone}
          className="relative z-10 h-[62%] w-[62%] text-sky-300 drop-shadow-[0_0_8px_rgba(56,189,248,0.45)]"
        />
      )}
    </div>
  );
};

export const WorkbenchBrandLogo = AppGlassLogo;

interface GlassWorkbenchIconProps {
  name: GlassIconName;
  active?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const TILE_SIZES: Record<
  NonNullable<GlassWorkbenchIconProps['size']>,
  { box: string; glyph: string }
> = {
  xs: { box: 'h-5 w-5 rounded-[6px]', glyph: 'h-3.5 w-3.5' },
  sm: { box: 'h-6 w-6 rounded-[8px]', glyph: 'h-4 w-4' },
  md: { box: 'h-8 w-8 rounded-[10px]', glyph: 'h-[18px] w-[18px]' },
};

const MEDALLION_CONFIG: Record<
  GlassIconName,
  {
    icon: IconifyIcon;
    tint: string;
    activeGlow: string;
  }
> = {
  'usb-target': {
    icon: usbBoldDuotone,
    tint: 'text-sky-400',
    activeGlow: 'from-sky-500/26 via-blue-500/14 to-slate-950/80',
  },
  'info-puller': {
    icon: magniferBugBoldDuotone,
    tint: 'text-cyan-300',
    activeGlow: 'from-cyan-500/26 via-sky-500/14 to-slate-950/80',
  },
  'dfu-restore': {
    icon: boltCircleBoldDuotone,
    tint: 'text-amber-400',
    activeGlow: 'from-amber-500/26 via-orange-500/14 to-slate-950/80',
  },
  'ipsw-manager': {
    icon: layersBoldDuotone,
    tint: 'text-indigo-400',
    activeGlow: 'from-indigo-500/26 via-blue-500/14 to-slate-950/80',
  },
  'serial-console': {
    icon: programmingBoldDuotone,
    tint: 'text-emerald-400',
    activeGlow: 'from-emerald-500/26 via-teal-500/14 to-slate-950/80',
  },
  'ecid-sessions': {
    icon: historyBoldDuotone,
    tint: 'text-slate-300',
    activeGlow: 'from-slate-400/22 via-slate-600/14 to-slate-950/80',
  },
  'dfu-guide': {
    icon: bookBookmarkBoldDuotone,
    tint: 'text-sky-300',
    activeGlow: 'from-sky-400/24 via-cyan-500/14 to-slate-950/80',
  },
  'ai-brain': {
    icon: cpuBoltBoldDuotone,
    tint: 'text-fuchsia-300',
    activeGlow: 'from-fuchsia-500/26 via-violet-500/16 to-slate-950/80',
  },
  permissions: {
    icon: shieldCheckBoldDuotone,
    tint: 'text-emerald-400',
    activeGlow: 'from-emerald-500/24 via-teal-500/12 to-slate-950/80',
  },
  updates: {
    icon: boxBoldDuotone,
    tint: 'text-blue-400',
    activeGlow: 'from-blue-500/24 via-indigo-500/12 to-slate-950/80',
  },
};

/**
 * Dark Liquid Glass refractive obsidian-tinted squircle medallion housing a
 * Solar Bold Duotone glyph for authentic Apple SF Symbols hierarchical depth.
 */
export const GlassWorkbenchIcon: React.FC<GlassWorkbenchIconProps> = ({
  name,
  active = false,
  size = 'sm',
  className = '',
}) => {
  const dims = TILE_SIZES[size];
  const cfg = MEDALLION_CONFIG[name] ?? MEDALLION_CONFIG['usb-target'];

  return (
    <span
      className={`wb-glass-icon-tile ${dims.box} ${cfg.tint} ${
        active ? `bg-gradient-to-br ${cfg.activeGlow}` : ''
      } ${className}`}
      data-active={active ? 'true' : 'false'}
      aria-hidden="true"
    >
      <Icon
        icon={cfg.icon}
        className={`relative z-10 ${dims.glyph} drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]`}
      />
    </span>
  );
};

export interface NavMedallionProps {
  active?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

export const NavUsbTargetIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="usb-target" {...props} />
);
export const NavInfoPullerIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="info-puller" {...props} />
);
export const NavDfuRestoreIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="dfu-restore" {...props} />
);
export const NavIpswManagerIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="ipsw-manager" {...props} />
);
export const NavSerialConsoleIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="serial-console" {...props} />
);
export const NavLogbookIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="ecid-sessions" {...props} />
);
export const NavPortGuideIcon: React.FC<NavMedallionProps> = (props) => (
  <GlassWorkbenchIcon name="dfu-guide" {...props} />
);
