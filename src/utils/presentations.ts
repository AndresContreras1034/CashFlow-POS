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
  /** «Se compra por esta presentación» (la compra a proveedor la ofrece). */
  for_purchase: boolean;
  /** «Se vende»: con código para el celular (si falta, el servidor genera PR{id}). */
  for_sale: boolean;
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
  for_purchase?: boolean;
  for_sale?: boolean;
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

/** Fila corta de `list_presentations_for_variants` (una consulta para muchas variantes). */
export interface PresentationSummary {
  variant_id: number;
  id: number;
  name: string;
  kind: PresentationKind;
  units: number;
  price: number;
  for_purchase: boolean;
  for_sale: boolean;
}

/** Porcentaje escrito → puntos base entero, sin flotantes (−5,25 → −525). */
export function percentToBps(text: string): number | null {
  const match = /^(-?)(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const bps = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -bps : bps;
}

/** Unidades escritas (obligatorio ≥ 2, ≤ 100 000). `null` si no sirve: nunca «caja sin unidades». */
export function parsePackUnits(text: string): number | null {
  if (!/^\d{1,6}$/.test(text.trim())) return null;
  const n = Number(text.trim());
  return n >= MIN_UNITS && n <= MAX_UNITS ? n : null;
}

const NAME_SINGULAR: Record<PresentationKind, string> = {
  caja: 'caja', media: 'media caja', cuarto: 'cuarto de caja', paquete: 'paquete', otro: '',
};
const NAME_PLURAL: Record<PresentationKind, string> = {
  caja: 'cajas', media: 'medias cajas', cuarto: 'cuartos de caja', paquete: 'paquetes', otro: '',
};

/** «caja» / «cajas» según la cantidad; para «Otra» usa el nombre escrito. */
export function presentationNoun(p: Pick<PresentationSummary, 'kind' | 'name'>, count: number): string {
  const fixed = count === 1 ? NAME_SINGULAR[p.kind] : NAME_PLURAL[p.kind];
  return fixed || p.name.trim().toLowerCase();
}

/**
 * El stock SIEMPRE son unidades. Texto: «96 u» y, por presentación activa, «= 8 cajas de 12».
 * Piso (también con stock negativo, igual que el servidor).
 */
export function describeStock(
  stock: number,
  presentations: Pick<PresentationSummary, 'kind' | 'name' | 'units'>[],
): { units: string; equivalents: string[]; short: string } {
  const units = `${stock} ${Math.abs(stock) === 1 ? 'unidad' : 'unidades'}`;
  const valid = presentations.filter(p => Number.isInteger(p.units) && p.units >= MIN_UNITS);
  const equivalents = valid.map(p => {
    const n = stockInPresentations(stock, p.units);
    return `= ${n} ${presentationNoun(p, n)} de ${p.units}`;
  });
  const short = [`${stock} u`, ...valid.map(p => {
    const n = stockInPresentations(stock, p.units);
    return `${n} ${presentationNoun(p, n)}`;
  })].join(' · ');
  return { units, equivalents, short };
}

/** Etiqueta corta de una presentación: «Caja ×12». */
export const presentationChip = (p: Pick<PresentationSummary, 'name' | 'units'>): string =>
  `${p.name.trim()} ×${p.units}`;

/** Agrupa filas por variante. */
export function groupByVariant<T extends { variant_id: number }>(rows: T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.variant_id);
    if (list) list.push(row); else map.set(row.variant_id, [row]);
  }
  return map;
}

/** ¿Ya hay otra presentación activa con esas unidades en la variante? (aviso, no bloqueo). */
export function hasDuplicateUnits(
  items: Pick<Presentation, 'id' | 'units' | 'is_active'>[], units: number, ignoreId?: number,
): boolean {
  return items.some(p => p.is_active && p.units === units && p.id !== ignoreId);
}
