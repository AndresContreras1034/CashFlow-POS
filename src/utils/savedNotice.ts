/** Textos de «guardado aunque se apague»: la venta ya está en el celular; sin internet, cuántas esperan. */
export const SAVED_LINE = 'Guardada en tu celular aunque se apague';
export const SAVED_LINE_PLURAL = 'Guardadas en tu celular aunque se apague';

/** «Sin internet: 3 ventas esperan para enviarse» (null si hay señal o no hay nada esperando). */
export function waitingText(unsent: number, online: boolean): string | null {
  if (online || !Number.isFinite(unsent) || unsent <= 0) return null;
  const count = Math.floor(unsent);
  return count === 1
    ? 'Sin internet: 1 venta espera para enviarse'
    : `Sin internet: ${count} ventas esperan para enviarse`;
}
