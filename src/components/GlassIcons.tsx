import React, { useId, useState } from 'react';
import appGlassLogoSrc from '../assets/images/appledfu_glass_logo_1796732736115.jpg';

export type GlassIconName =
  | 'usb-target'
  | 'info-puller'
  | 'dfu-restore'
  | 'ipsw-manager'
  | 'serial-console'
  | 'ecid-sessions'
  | 'dfu-guide'
  | 'permissions'
  | 'updates'
  | 'theme-glass-light'
  | 'theme-glass-dark'
  | 'theme-solid';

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
 * Brand-new Liquid Glass AppleDFU Workbench App Logo.
 * Uses the high-resolution generated optical glass icon with a zero-broken-image refractive SVG fallback.
 */
export const AppGlassLogo: React.FC<AppGlassLogoProps> = ({ size = 'md', className = '' }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const uid = useId().replace(/:/g, '');

  return (
    <div
      className={`wb-logo-frame shrink-0 ${LOGO_SIZE_CLASSES[size]} ${className}`}
      aria-hidden="true"
    >
      {!imgFailed ? (
        <img
          src={appGlassLogoSrc}
          alt="AppleDFU Workbench Liquid Glass Logo"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover scale-[1.24]"
        />
      ) : (
        <svg viewBox="0 0 64 64" className="h-full w-full" fill="none">
          <defs>
            <linearGradient id={`lg-bg-${uid}`} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#60A5FA" />
              <stop offset="48%" stopColor="#2563EB" />
              <stop offset="100%" stopColor="#0F172A" />
            </linearGradient>
            <linearGradient id={`lg-slab-${uid}`} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#BFDBFE" stopOpacity="0.16" />
            </linearGradient>
            <linearGradient id={`lg-die-${uid}`} x1="22" y1="22" x2="42" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F8FAFC" />
              <stop offset="100%" stopColor="#94A3B8" />
            </linearGradient>
          </defs>
          <rect width="64" height="64" rx="14" fill={`url(#lg-bg-${uid})`} />
          <rect x="8" y="8" width="48" height="48" rx="11" fill={`url(#lg-slab-${uid})`} stroke="#FFFFFF" strokeOpacity="0.65" strokeWidth="1.2" />
          <path d="M24 12v8M32 10v10M40 12v8M24 44v8M32 44v10M40 44v8M12 26h8M12 38h8M44 26h8M44 38h8" stroke="#E0F2FE" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.85" />
          <rect x="21" y="21" width="22" height="22" rx="4.5" fill={`url(#lg-die-${uid})`} stroke="#1E3A8A" strokeOpacity="0.4" strokeWidth="1" />
          <path d="M33.2 26.2L28.8 32.5h3.1l-1.1 5.3 4.4-6.3h-3.1l1.1-5.3z" fill="#1D4ED8" />
        </svg>
      )}
    </div>
  );
};

interface GlassWorkbenchIconProps {
  name: GlassIconName;
  active?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const TILE_SIZES: Record<NonNullable<GlassWorkbenchIconProps['size']>, { box: string; svg: string }> = {
  xs: { box: 'h-5 w-5 rounded-[6px]', svg: 'h-3.5 w-3.5' },
  sm: { box: 'h-6 w-6 rounded-[7px]', svg: 'h-4 w-4' },
  md: { box: 'h-8 w-8 rounded-[9px]', svg: 'h-5 w-5' },
};

const TINT_CLASSES: Record<GlassIconName, string> = {
  'usb-target': 'text-blue-600 dark:text-blue-400',
  'info-puller': 'text-sky-600 dark:text-sky-400',
  'dfu-restore': 'text-amber-600 dark:text-amber-400',
  'ipsw-manager': 'text-indigo-600 dark:text-indigo-400',
  'serial-console': 'text-emerald-600 dark:text-emerald-400',
  'ecid-sessions': 'text-slate-700 dark:text-slate-300',
  'dfu-guide': 'text-cyan-700 dark:text-cyan-400',
  permissions: 'text-emerald-600 dark:text-emerald-400',
  updates: 'text-blue-600 dark:text-blue-400',
  'theme-glass-light': 'text-sky-600 dark:text-sky-300',
  'theme-glass-dark': 'text-indigo-600 dark:text-indigo-300',
  'theme-solid': 'text-slate-600 dark:text-slate-300',
};

/**
 * Multi-layered refractive Liquid Glass SVG icons for every section & action in AppleDFU Workbench.
 * Uses pure SVG gradients + specular rim highlights so it stays razor-sharp on both old macOS (12+)
 * and new macOS (15/26 Liquid Glass) without heavy raster overhead.
 */
export const GlassWorkbenchIcon: React.FC<GlassWorkbenchIconProps> = ({
  name,
  active = false,
  size = 'sm',
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const dims = TILE_SIZES[size];
  const tint = TINT_CLASSES[name];

  const renderGlyph = () => {
    switch (name) {
      case 'usb-target':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="3" x2="20" y2="21" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.88" />
                <stop offset="100%" stopColor="#1D4ED8" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <rect x="4" y="8" width="16" height="8" rx="4" fill={`url(#g-${uid})`} fillOpacity="0.24" stroke="currentColor" strokeWidth="1.5" />
            <rect x="7" y="10.75" width="10" height="2.5" rx="1.25" fill={`url(#g-${uid})`} />
            <path d="M9 5.5h6M9 18.5h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeOpacity="0.7" />
          </>
        );
      case 'info-puller':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="3" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#0284C7" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <circle cx="10.5" cy="10.5" r="6" fill={`url(#g-${uid})`} fillOpacity="0.22" stroke="currentColor" strokeWidth="1.5" />
            <rect x="8.25" y="8.25" width="4.5" height="4.5" rx="1.1" fill={`url(#g-${uid})`} />
            <path d="M15.2 15.2L19.5 19.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <path d="M7.5 7.5a4.2 4.2 0 0 1 4.2-1" stroke="#FFFFFF" strokeOpacity="0.75" strokeWidth="1.1" strokeLinecap="round" />
          </>
        );
      case 'dfu-restore':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="6" y1="3" x2="18" y2="21" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FBBF24" />
                <stop offset="100%" stopColor="#D97706" />
              </linearGradient>
            </defs>
            <circle cx="12" cy="12" r="8.2" fill={`url(#g-${uid})`} fillOpacity="0.16" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" strokeDasharray="3 2.5" />
            <path d="M13.2 4.5L7.5 13h4.2l-0.9 6.5L16.5 11h-4.2l0.9-6.5z" fill={`url(#g-${uid})`} stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
          </>
        );
      case 'ipsw-manager':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#818CF8" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#3730A3" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <path d="M4.5 9.2L12 5l7.5 4.2L12 13.4 4.5 9.2z" fill={`url(#g-${uid})`} fillOpacity="0.34" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M4.5 13.2L12 17.4l7.5-4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.82" />
            <path d="M4.5 16.4L12 20.4l7.5-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.52" />
          </>
        );
      case 'serial-console':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#34D399" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#059669" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <rect x="3.5" y="4.5" width="17" height="15" rx="3.2" fill={`url(#g-${uid})`} fillOpacity="0.2" stroke="currentColor" strokeWidth="1.5" />
            <path d="M7.5 10l3 2.5-3 2.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M12.5 15h4" stroke={`url(#g-${uid})`} strokeWidth="1.8" strokeLinecap="round" />
          </>
        );
      case 'ecid-sessions':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#94A3B8" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#475569" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <circle cx="12" cy="12" r="7.5" fill={`url(#g-${uid})`} fillOpacity="0.2" stroke="currentColor" strokeWidth="1.5" />
            <path d="M12 7.8V12l3 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M7.5 6.8a6.2 6.2 0 0 1 6.2-1.2" stroke="#FFFFFF" strokeOpacity="0.6" strokeWidth="1" strokeLinecap="round" />
          </>
        );
      case 'dfu-guide':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.88" />
                <stop offset="100%" stopColor="#0284C7" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h5v16H7a2.5 2.5 0 0 0-2.5 2V6.5z" fill={`url(#g-${uid})`} fillOpacity="0.24" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M19.5 6.5A2.5 2.5 0 0 0 17 4h-5v16h5a2.5 2.5 0 0 1 2.5 2V6.5z" fill={`url(#g-${uid})`} fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </>
        );
      case 'permissions':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="5" y1="3" x2="19" y2="21" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#34D399" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#059669" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <path d="M12 3.5L5.5 6.3v5.4c0 4.2 2.8 7.5 6.5 8.8 3.7-1.3 6.5-4.6 6.5-8.8V6.3L12 3.5z" fill={`url(#g-${uid})`} fillOpacity="0.24" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M9.2 12.1l2 2 3.8-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </>
        );
      case 'updates':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.92" />
                <stop offset="100%" stopColor="#2563EB" stopOpacity="0.95" />
              </linearGradient>
            </defs>
            <path d="M12 3.8l7 3.9v8.6l-7 3.9-7-3.9V7.7l7-3.9z" fill={`url(#g-${uid})`} fillOpacity="0.22" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
            <path d="M12 11.7V20M5 7.7l7 4 7-4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.78" />
          </>
        );
      case 'theme-glass-light':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38BDF8" />
                <stop offset="100%" stopColor="#2563EB" />
              </linearGradient>
            </defs>
            <path d="M12 3.5l6.5 4.8L12 20.5 5.5 8.3 12 3.5z" fill={`url(#g-${uid})`} fillOpacity="0.28" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M5.5 8.3h13M12 3.5v17" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.65" />
          </>
        );
      case 'theme-glass-dark':
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="5" y1="4" x2="19" y2="20" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#93C5FD" />
                <stop offset="100%" stopColor="#3B82F6" />
              </linearGradient>
            </defs>
            <path d="M18.2 14.6A6.8 6.8 0 0 1 9.4 5.8a6.8 6.8 0 1 0 8.8 8.8z" fill={`url(#g-${uid})`} fillOpacity="0.32" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
            <path d="M15.5 5.5v3M14 7h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </>
        );
      case 'theme-solid':
      default:
        return (
          <>
            <rect x="4.5" y="4.5" width="15" height="15" rx="3.2" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.5" />
            <path d="M12 4.5v15" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.6" />
          </>
        );
    }
  };

  return (
    <span
      className={`wb-glass-icon-tile ${dims.box} ${tint} ${className}`}
      data-active={active ? 'true' : 'false'}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className={`relative z-10 ${dims.svg}`} fill="none">
        {renderGlyph()}
      </svg>
    </span>
  );
};
