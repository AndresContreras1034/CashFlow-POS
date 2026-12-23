import { useEffect, type RefObject } from 'react';
import { createBandejaKeyHandler } from '../utils/bandejaShortcuts';

export const BANDEJA_ITEM_ATTR = 'data-bandeja-item';

/**
 * J/K recorren las tarjetas (`[data-bandeja-item]`) de la bandeja; A y R pulsan el botón
 * `[data-bandeja-action="apply"|"reject"]` de la tarjeta activa (el botón sigue dando su feedback).
 * Solo actúa mientras la bandeja tiene tarjetas y no se escribe en un campo; en esos casos
 * J/K/A/R no llegan a los atajos de navegación del menú.
 */
export function useBandejaShortcuts(containerRef: RefObject<HTMLElement | null>, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const handle = createBandejaKeyHandler({
      items: () => Array.from(containerRef.current?.querySelectorAll<HTMLElement>(`[${BANDEJA_ITEM_ATTR}]`) ?? []),
      blocked: () => document.body.hasAttribute('data-tour-active') || document.querySelector('[role="dialog"]') !== null,
    });
    const onKey = (event: KeyboardEvent) => { handle(event); };
    // En captura y antes que el menú, para que J/K/A/R de la bandeja no abran otra pantalla.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [containerRef, enabled]);
}
