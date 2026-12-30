import { useEffect, useState } from 'react';

/** Toques seguidos al título «Sincronización» que muestran los datos técnicos. */
export const TAPS_TO_REVEAL = 7;
const CHANGED = 'cashflow:advancedsync';
// Solo en memoria: al cerrar la app vuelven a ocultarse.
let taps = 0;
let revealed = false;

export function tapSyncTitle(): void {
  if (revealed) return;
  taps += 1;
  if (taps >= TAPS_TO_REVEAL) {
    revealed = true;
    globalThis.dispatchEvent?.(new Event(CHANGED));
  }
}

/** Solo para las pruebas. */
export function resetAdvancedSync(): void {
  taps = 0;
  revealed = false;
  globalThis.dispatchEvent?.(new Event(CHANGED));
}

export function useAdvancedSync(): boolean {
  const [value, setValue] = useState(revealed);
  useEffect(() => {
    const read = () => setValue(revealed);
    read();
    globalThis.addEventListener(CHANGED, read);
    return () => globalThis.removeEventListener(CHANGED, read);
  }, []);
  return value;
}
