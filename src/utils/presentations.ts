// Presentaciones de venta (caja, media caja...). Aritmética exacta con BigInt:
// nunca flotantes para dinero ni para unidades. Espejo de
// `src-tauri/src/modules/presentations/calc.rs`; el servidor es quien manda.

export type PresentationKind = 'caja' | 'media' | 'cuarto' | 'paquete' | 'otro';
export type PriceRule = 'unidad' | 'caja' | 'manual';

export interface Presentation {
  id: number;
  variant_id: number;
  name: string;
  kind: PresentationKind;
  units: number;
  barcode: string | null;
  price_rule: PriceRule;
  reference_id: number | null;
  adjust_bps: number;
  rounding_step: number;
  price: number;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PresentationInput {
  id?: number;
  variant_id: number;
  name: string;
  kind: PresentationKind;
  units: number;
  barcode?: string | null;
  price_rule: PriceRule;
  reference_id?: number | null;
  adjust_bps: number;
  rounding_step: number;
  manual_price?: number | null;
  performed_by?: string | null;
}

export interface PresentationPreview {
  units: number;
  price: number;
  loose_price: number;
  saving: number;
  cost: number;
  margin_bps: number | null;
}

export interface PriceChange {
  id: number;
  name: string;
  old_price: number;
  new_price: number;
}

export const MIN_UNITS = 2;
export const MAX_UNITS = 100_000;

export const KIND_LABELS: Record<PresentationKind, string> = {
  caja: 'Caja',
  media: 'Media caja',
  cuarto: 'Un cuarto de caja',
  paquete: 'Paquete',
  otro: 'Otra',
};

export const RULE_LABELS: Record<PriceRule, string> = {
  unidad: 'Proporcional al precio de la unidad',
  caja: 'Proporcional al precio de la caja',
  manual: 'Precio manual',
};

/** Unidades de una fracción de caja; `null` si no da un entero (no se inventan unidades). */
export function fractionUnits(packUnits: number, num: number, den: number): number | null {
  if (![packUnits, num, den].every(Number.isInteger) || packUnits < MIN_UNITS || num < 1 || den < 1) {
    return null;
  }
  const total = packUnits * num;
  if (total % den !== 0) return null;
  const units = total / den;
  return units >= MIN_UNITS && units <= MAX_UNITS ? units : null;
}

/** Unidades base que descuenta vender `quantity` presentaciones. */
export function baseUnits(quantity: number, units: number): number | null {
  if (!Number.isInteger(quantity) || !Number.isInteger(units) || quantity < 1 || units < 1) return null;
  const total = quantity * units;
  return Number.isSafeInteger(total) && total <= 2_147_483_647 ? total : null;
}

/** Cuántas presentaciones enteras caben en el stock (piso; también con stock negativo). */
export function stockInPresentations(stock: number, units: number): number {
  if (!Number.isInteger(units) || units < 1) return stock;
  return Math.floor(stock / units);
}

export type RuleInput =
  | { rule: 'unidad'; unitPrice: number }
  | { rule: 'caja'; referencePrice: number; referenceUnits: number }
  | { rule: 'manual'; price: number };

const BPS = BigInt(10000);

/** Precio con ajuste (puntos base) y un solo redondeo (mitad hacia arriba) al paso. */
export function computePrice(
  input: RuleInput,
  units: number,
  adjustBps: number,
  step: number,
): number | null {
  if (!Number.isInteger(units) || units < MIN_UNITS || units > MAX_UNITS) return null;
  if (!Number.isInteger(step) || step < 1) return null;
  if (!Number.isInteger(adjustBps) || adjustBps < -9000 || adjustBps > 100000) return null;
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
  let numerator: bigint;
  let denominator = BigInt(1);
  if (input.rule === 'manual') {
    return valid(input.price) ? input.price : null;
  } else if (input.rule === 'unidad') {
    if (!valid(input.unitPrice)) return null;
    numerator = BigInt(input.unitPrice) * BigInt(units);
  } else {
    if (!valid(input.referencePrice) || input.referenceUnits < MIN_UNITS) return null;
    numerator = BigInt(input.referencePrice) * BigInt(units);
    denominator = BigInt(input.referenceUnits);
  }
  const scaled = denominator * BPS;
  const raw = (numerator * (BPS + BigInt(adjustBps)) * BigInt(2) + scaled) / (scaled * BigInt(2));
  const s = BigInt(step);
  const rounded = ((raw + s / BigInt(2)) / s) * s;
  return rounded <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rounded) : null;
}

/** Código sugerido para el celular: el de la variante + unidades. Editable. */
export function suggestBarcode(variantBarcode: string | null | undefined, units: number): string {
  const base = (variantBarcode ?? '').trim();
  return base ? `${base}-X${units}` : '';
}
