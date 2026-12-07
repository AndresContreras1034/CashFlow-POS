import { useEffect, useState } from 'react';

export const isMobileMockEnabled = (): boolean =>
  import.meta.env.VITE_MOCK_MOBILE === 'true';

export const isMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches;

export function useMobileLayout(): boolean {
  const [isNarrow, setIsNarrow] = useState(
    () => isMobileMockEnabled() || isMobileViewport(),
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 768px)');
    const update = () => setIsNarrow(isMobileMockEnabled() || mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  return isMobileMockEnabled() || isNarrow;
}
