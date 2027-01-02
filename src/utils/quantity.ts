/**
 * Cantidades de inventario en milésimas (1 unidad = 1000), sin flotantes.
 * Espejo de `src-tauri/src/types/quantity.rs`: hasta 3 decimales, coma o punto.
 */

export const QTY_SCALE = 1000;
/** Tope de una cantidad: el mismo que el backend (`QTY_MAX_MILLI`). */
export const QTY_MAX_MILLI = 100_000_000;

export type QtyError = 'empty' | 'invalid' | 'negative' | 'too_many_decimals' | 'only_integers' | 'too_big';

export type QtyParse = { ok: true; milli: number } | { ok: false; error: QtyError };

/**
 * Lee «2», «0,5» o «0.125». Con `fractional = false` solo admite enteros.
 * Acepta cero (stock inicial); quien lo necesite positivo lo valida aparte.
 */
export function parseQtyInput(text: string, fractional: boolean): QtyParse {
  // Sin decimales, «1.000» es mil (punto de miles), no uno.
  const raw = text.trim();
  const value = !fractional && /^[1-9]\d{0,2}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw.replace(',', '.');
  if (value === '') return { ok: false, error: 'empty' };
  if (value.startsWith('-')) return { ok: false, error: 'negative' };
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(value)) return { ok: false, error: 'invalid' };

  const [whole = '0', decimals = ''] = value.split('.');
  if (decimals.length > 3) return { ok: false, error: 'too_many_decimals' };
  if (!fractional && /[1-9]/.test(decimals)) return { ok: false, error: 'only_integers' };

  const wholeMilli = Number(whole === '' ? '0' : whole) * QTY_SCALE;
  const milli = wholeMilli + Number(decimals.padEnd(3, '0'));
  if (!Number.isSafeInteger(milli) || milli > QTY_MAX_MILLI) return { ok: false, error: 'too_big' };
  return { ok: true, milli };
}

/** «3», «0,125», «2,5»: sin ceros sobrantes, coma decimal. */
export function formatQty(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.trunc(abs / QTY_SCALE);
  const rest = abs % QTY_SCALE;
  if (rest === 0) return `${sign}${whole}`;
  return `${sign}${whole},${String(rest).padStart(3, '0').replace(/0+$/, '')}`;
}

/** Mensaje para el usuario según el error de lectura. */
export function qtyErrorMessage(error: QtyError): string {
  switch (error) {
    case 'empty': return 'Escribe una cantidad';
    case 'negative': return 'La cantidad no puede ser negativa';
    case 'too_many_decimals': return 'Máximo 3 decimales';
    case 'only_integers': return 'Esta variante no es «Caja»: usa un número entero';
    case 'too_big': return 'La cantidad es demasiado grande';
    default: return 'Escribe un número válido';
  }
}
