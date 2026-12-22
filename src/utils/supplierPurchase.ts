import type { PurchaseLineDto } from '../types/supplierPurchases';
import { parseMoneyInput } from './format';

export const MAX_PURCHASE_QUANTITY = 100_000;
export const MAX_PURCHASE_LINES = 300;

/** Fila editable de la pantalla «Nueva compra» (todo como texto, como lo teclea la persona). */
export interface DraftLine {
  variantId: number;
  name: string;
  detail: string;
  stock: number;
  quantity: string;
  unitCost: string;
}

export interface DraftLineErrors {
  quantity?: string;
  unitCost?: string;
}

/** Cantidad entera de 1 a 100 000; `null` si no es válida. */
export const parsePurchaseQuantity = (raw: string): number | null => {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= MAX_PURCHASE_QUANTITY ? value : null;
};

export interface DraftValidation {
  errors: Record<number, DraftLineErrors>;
  formError: string | null;
  lines: PurchaseLineDto[] | null;
  units: number;
  total: number;
}

/**
 * Valida las filas con las mismas reglas del servidor: cantidad > 0, costo >= 0 con la
 * precisión de la moneda. El total se calcula en centésimas enteras (sin flotantes).
 */
export const validateDraft = (
  rows: readonly DraftLine[],
  decimals: number,
): DraftValidation => {
  const errors: Record<number, DraftLineErrors> = {};
  const lines: PurchaseLineDto[] = [];
  let units = 0;
  let total = 0;

  for (const row of rows) {
    const rowErrors: DraftLineErrors = {};
    const quantity = parsePurchaseQuantity(row.quantity);
    if (quantity === null) {
      rowErrors.quantity = `Entero de 1 a ${MAX_PURCHASE_QUANTITY}`;
    }
    const cost = row.unitCost.trim() === '' ? null : parseMoneyInput(row.unitCost, decimals);
    if (cost === null) {
      rowErrors.unitCost = decimals > 0
        ? `Costo de 0 o más (máx. ${decimals} decimales)`
        : 'Costo entero de 0 o más';
    }
    if (rowErrors.quantity || rowErrors.unitCost) {
      errors[row.variantId] = rowErrors;
      continue;
    }
    lines.push({ variant_id: row.variantId, quantity: quantity!, unit_cost: cost! });
    units += quantity!;
    total += quantity! * cost!;
  }

  const hasErrors = Object.keys(errors).length > 0;
  let formError: string | null = null;
  if (rows.length === 0) formError = 'Agrega al menos un producto';
  else if (rows.length > MAX_PURCHASE_LINES) {
    formError = `Una compra admite hasta ${MAX_PURCHASE_LINES} productos`;
  } else if (!Number.isSafeInteger(total)) formError = 'El total es demasiado grande';

  return {
    errors,
    formError,
    lines: hasErrors || formError ? null : lines,
    units,
    total,
  };
};

/** Suma `days` a una fecha `YYYY-MM-DD` sin depender de la zona horaria del equipo. */
export const addDays = (isoDate: string, days: number): string => {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
};

export const paymentLabel = (status: 'paid' | 'pending'): string =>
  status === 'paid' ? 'Pagada' : 'Pendiente de pago';
