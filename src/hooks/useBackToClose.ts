import { useEffect, useRef } from 'react';

/** El botón «Atrás» de Android cierra lo que está abierto en vez de sacar de la pantalla. */
export function useBackToClose(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const marked = () => Boolean((window.history.state as { overlay?: boolean } | null)?.overlay);
    window.history.pushState({ ...(window.history.state as object | null), overlay: true }, '');
    const onPop = () => { if (!marked()) latest.current(); };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Cerrado desde la pantalla: se quita la entrada que se agregó (si ya se navegó, no hay nada que quitar).
      if (marked()) window.history.back();
    };
  }, [open]);
}
