import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';

/** La app instalada en Android: datos en SQLite y sin backend de escritorio. */
export const isMobileApp = (): boolean =>
  isTauri() && /android/i.test(navigator.userAgent);

export const isMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;

export function useMobileLayout(): boolean {
  const [isNarrow, setIsNarrow] = useState(
    () => isMobileApp() || isMobileViewport(),
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 768px)');
    const update = () => setIsNarrow(isMobileApp() || mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  return isMobileApp() || isNarrow;
}
