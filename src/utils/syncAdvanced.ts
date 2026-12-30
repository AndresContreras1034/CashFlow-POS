/**
 * La configuración técnica de la sincronización (dirección, claves, códigos, transporte) no la ve el
 * tendero: aparece al pulsar 7 veces el título de la sección y sigue visible hasta cerrar la app.
 */
import { useRef, useSyncExternalStore } from 'react';

export const REVEAL_CLICKS = 7;

let revealed = false;
const listeners = new Set<() => void>();

export function setSyncAdvanced(value: boolean): void {
  revealed = value;
  listeners.forEach(listener => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const current = () => revealed;

export function useSyncAdvanced(): { advanced: boolean; onTitleClick: () => void } {
  const advanced = useSyncExternalStore(subscribe, current, current);
  const clicks = useRef(0);
  return {
    advanced,
    onTitleClick: () => {
      clicks.current += 1;
      if (clicks.current >= REVEAL_CLICKS) setSyncAdvanced(true);
    },
  };
}

/** Un error de sincronización dicho para el tendero; el texto técnico solo se ve en la vista avanzada. */
export function plainSyncError(raw: string): string {
  const text = raw.toLowerCase();
  if (/(sin red|internet|dns|tls|network|timed? ?out|tiempo agotado|conexi[oó]n|connect)/.test(text)) {
    return 'No hay conexión con los celulares. Revisa el internet de este computador; se vuelve a intentar solo.';
  }
  if (/(cuota|quota|l[ií]mite|tope)/.test(text)) {
    return 'Se llegó al límite de envíos de hoy. Se vuelve a intentar solo.';
  }
  if (/(clave|key|firma|autoriz|revoc|401|403)/.test(text)) {
    return 'La conexión con los celulares no está autorizada. Llama a quien te instaló el programa.';
  }
  return 'No se pudo sincronizar. Se vuelve a intentar solo; si sigue pasando, llama a quien te instaló el programa.';
}
