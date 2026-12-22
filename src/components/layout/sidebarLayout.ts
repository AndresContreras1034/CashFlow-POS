import { useCallback, useEffect, useState } from 'react';

/** Debajo de este ancho la barra pasa a modo cajón. */
export const NARROW_QUERY = '(max-width: 899px)';
export const COLLAPSED_KEY = 'cashflow.sidebar.collapsed';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultStorage = (): StorageLike | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function readCollapsed(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCollapsed(value: boolean, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(COLLAPSED_KEY, value ? '1' : '0');
  } catch {
    /* sin almacenamiento: la preferencia vive solo en esta sesión */
  }
}

/** Índice siguiente al navegar con flechas/Inicio/Fin; `null` si la tecla no navega. */
export function nextFocusIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown': return current < 0 ? 0 : (current + 1) % count;
    case 'ArrowUp': return current <= 0 ? count - 1 : current - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/** Índice al que debe ir el foco con Tab/Shift+Tab para no salir del cajón; `null` = comportamiento normal. */
export function trapTabIndex(shift: boolean, current: number, count: number): number | null {
  if (count <= 0) return null;
  if (!shift && current === count - 1) return 0;
  if (shift && current <= 0) return count - 1;
  return null;
}

export interface SidebarLayout {
  narrow: boolean;
  collapsed: boolean;
  drawerOpen: boolean;
  toggle: () => void;
  closeDrawer: () => void;
}

export function useSidebarLayout(): SidebarLayout {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches,
  );
  const [collapsed, setCollapsed] = useState(() => readCollapsed());
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = () => {
      setNarrow(query.matches);
      if (!query.matches) setDrawerOpen(false);
    };
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const toggle = useCallback(() => {
    if (narrow) {
      setDrawerOpen(open => !open);
    } else {
      setCollapsed(value => {
        writeCollapsed(!value);
        return !value;
      });
    }
  }, [narrow]);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  return { narrow, collapsed, drawerOpen: narrow && drawerOpen, toggle, closeDrawer };
}
