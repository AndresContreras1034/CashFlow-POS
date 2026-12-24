import React from 'react';
import type { NavigationPath } from '../../utils/shortcuts';

/** Trazos de 24×24, dibujados con el color del texto. */
const ICONS: Record<NavigationPath | '/training', string> = {
  '/training': 'M2 9l10-5 10 5-10 5zM6 11.5V16c0 1.5 2.7 3 6 3s6-1.5 6-3v-4.5M22 9v6',
  '/por-hacer': 'M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h9',
  '/inventory': 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  '/sales-history': 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l4 2',
  '/returns': 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  '/customers': 'M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 20v-1a4 4 0 0 0-3-3.9M15.5 4.1a3.5 3.5 0 0 1 0 6.8',
  '/cuentas': 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3',
  '/suppliers': 'M2 6h12v10H2zM14 10h4l4 3v3h-8M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  '/suppliers/purchases': 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6',
  '/workers': 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11M12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
  '/deliveries': 'M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  '/reports': 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  '/audit': 'M12 3l8 3v6c0 4.5-3.4 7.8-8 9-4.6-1.2-8-4.5-8-9V6zM9 12l2 2 4-4',
  '/settings': 'M4 6h10M18 6h2M16 4v4M4 12h2M10 12h10M8 10v4M4 18h12M20 18h0M18 16v4',
};

export const NavIcon: React.FC<{ path: NavigationPath | '/training' }> = ({ path }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={ICONS[path]} />
  </svg>
);
