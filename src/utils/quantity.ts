// Cantidades fraccionarias (venta «Caja»): enteros en milésimas, nunca flotantes.
//
// - `qtyMilli` = cantidad × 1000 (1 unidad = 1000). Máximo 3 decimales.
// - El importe de línea se calcula con BigInt (precio × milli puede pasar de 2^53)
//   y se redondea UNA vez, mitad hacia afuera de cero, al paso de la moneda. Una
//   cantidad entera NO se redondea.
// - Réplica exacta de `src-tauri/src/types/quantity.rs` del PC. Ambas leen
//   `src-tauri/tests/data/cross/fraccion/vectores.json` (idéntico byte a byte).
// - Sin `parseFloat`/`Number()` sobre el texto del vendedor.

export const QTY_SCALE = 1000;
/** 100 000 unidades por línea. */
export const QTY_MAX_MILLI = 100_000_000;
export const QTY_MAX_DECIMALS = 3;

/** Códigos estables, iguales a los de Rust (`QtyError::code`). */
export type QtyErrorCode =
  | 'vacio'
  | 'caracter_invalido'
  | 'dos_separadores'
  | 'mas_de_3_decimales'
  | 'cantidad_cero'
  | 'fuera_de_rango'
  | 'solo_enteros'
  | 'importe_cero'
  | 'descuento_excede'
  | 'supera_lo_vendido'
  | 'desbordamiento';

export type QtyResult = { milli: number } | { error: QtyErrorCode };
export type AmountResult = { amount: number } | { error: QtyErrorCode; quedanMilli?: number };

const isDigit = (c: string) => c >= '0' && c <= '9';

/**
 * Texto del vendedor → milésimas. Acepta coma o punto (un solo separador), sin signo,
 * sin espacios internos, sin notación científica. «1.000» = 1 unidad. Más de 3
 * decimales significativos se RECHAZAN (los ceros sobrantes se aceptan).
 * Si `fractional` es false solo se aceptan valores enteros.
 */
export function parseQty(text: string, fractional = true): QtyResult {
  const t = text.trim();
  if (t === '') return { error: 'vacio' };
  let separators = 0;
  let sepIndex = -1;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === ',' || c === '.') {
      separators++;
      sepIndex = i;
    } else if (!isDigit(c)) {
      return { error: 'caracter_invalido' };
    }
  }
  if (separators > 1) return { error: 'dos_separadores' };
  let whole = separators === 1 ? t.slice(0, sepIndex) : t;
  let frac = separators === 1 ? t.slice(sepIndex + 1) : '';
  if (whole === '' && frac === '') return { error: 'caracter_invalido' };
  frac = frac.replace(/0+$/, '');
  if (frac.length > QTY_MAX_DECIMALS) return { error: 'mas_de_3_decimales' };
  whole = whole.replace(/^0+/, '');
  if (whole.length > 9) return { error: 'fuera_de_rango' };
  let milli = (whole === '' ? 0 : parseInt(whole, 10)) * QTY_SCALE;
  milli += frac === '' ? 0 : parseInt(frac.padEnd(QTY_MAX_DECIMALS, '0'), 10);
  if (milli === 0) return { error: 'cantidad_cero' };
  if (milli > QTY_MAX_MILLI) return { error: 'fuera_de_rango' };
  if (!fractional && milli % QTY_SCALE !== 0) return { error: 'solo_enteros' };
  return { milli };
}

const GLYPHS: Record<number, string> = { 500: '½', 250: '¼', 750: '¾', 125: '⅛', 375: '⅜', 625: '⅝', 875: '⅞' };

/**
 * Milésimas → texto canónico: «3», «0,125», «2,5», «-0,001» (coma, sin ceros finales).
 * `glyph:true` SOLO para pantalla del celular (½ ¼ ¾ ⅛ ⅜ ⅝ ⅞, con parte entera «1½»);
 * nunca en CSV, PDF, ticket ni JSON.
 */
export function formatQty(milli: number, opts: { glyph?: boolean } = {}): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / QTY_SCALE);
  const frac = abs % QTY_SCALE;
  if (frac === 0) return `${sign}${whole}`;
  if (opts.glyph && GLYPHS[frac]) return `${sign}${whole === 0 ? '' : whole}${GLYPHS[frac]}`;
  return `${sign}${whole},${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

const BIG_SCALE = BigInt(QTY_SCALE);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function stepOf(decimals: number): bigint {
  return 10n ** BigInt(2 - Math.min(Math.max(decimals, 0), 2));
}

/** round_half_away(numerator / denominator) al paso de la moneda (mismo algoritmo que Rust). */
function roundRatio(numerator: bigint, denominator: bigint, decimals: number): bigint {
  const unit = stepOf(decimals);
  const scaled = denominator * unit;
  const magnitude = numerator < 0n ? -numerator : numerator;
  const result = ((magnitude + scaled / 2n) / scaled) * unit;
  return numerator < 0n ? -result : result;
}

const isInt = (n: number) => Number.isInteger(n);

/**
 * Importe bruto de una línea en centésimas. Entera: `precio × unidades` exacto, sin
 * redondeo. Fraccionaria: `precio × milli / 1000` en BigInt, redondeado una vez al paso
 * de la moneda. `null` si precio < 0, cantidad fuera de 1..=MAX o el resultado no es un
 * entero seguro de JS.
 */
export function lineAmount(unitPrice: number, qtyMilli: number, decimals: number): number | null {
  if (!isInt(unitPrice) || !isInt(qtyMilli) || unitPrice < 0 || qtyMilli <= 0 || qtyMilli > QTY_MAX_MILLI) return null;
  const price = BigInt(unitPrice);
  const milli = BigInt(qtyMilli);
  const result = qtyMilli % QTY_SCALE === 0 ? price * (milli / BIG_SCALE) : roundRatio(price * milli, BIG_SCALE, decimals);
  return result > MAX_SAFE ? null : Number(result);
}

/** Como `lineAmount` pero rechaza lo que cuesta menos que la unidad mínima de la moneda. */
export function lineAmountChecked(unitPrice: number, qtyMilli: number, decimals: number): AmountResult {
  const amount = lineAmount(unitPrice, qtyMilli, decimals);
  if (amount === null) return { error: 'desbordamiento' };
  if (unitPrice > 0 && amount === 0) return { error: 'importe_cero' };
  return { amount };
}

/** Neto de línea: `0 <= descuento <= bruto`. */
export function netAmount(gross: number, discount: number): AmountResult {
  if (discount < 0 || discount > gross) return { error: 'descuento_excede' };
  return { amount: gross - discount };
}

/** `redondeo(total × parte / todo)` al paso de la moneda (valor acumulado de devoluciones). */
export function prorateAmount(total: number, partMilli: number, wholeMilli: number, decimals: number): number | null {
  if (!isInt(total) || !isInt(partMilli) || !isInt(wholeMilli)) return null;
  if (total < 0 || partMilli < 0 || wholeMilli <= 0 || partMilli > wholeMilli) return null;
  const r = roundRatio(BigInt(total) * BigInt(partMilli), BigInt(wholeMilli), decimals);
  return r > MAX_SAFE ? null : Number(r);
}

/** Valor de devolver `nowMilli` habiendo devuelto ya `alreadyMilli` de `soldMilli`: f(ya+ahora) − f(ya). */
export function returnValue(net: number, soldMilli: number, alreadyMilli: number, nowMilli: number, decimals: number): AmountResult {
  const remaining = soldMilli - alreadyMilli;
  if (nowMilli <= 0) return { error: 'cantidad_cero' };
  if (nowMilli > remaining) return { error: 'supera_lo_vendido', quedanMilli: Math.max(remaining, 0) };
  const after = prorateAmount(net, alreadyMilli + nowMilli, soldMilli, decimals);
  const before = prorateAmount(net, alreadyMilli, soldMilli, decimals);
  if (after === null || before === null) return { error: 'desbordamiento' };
  return { amount: after - before };
}

/** Milésimas que consume vender `qtyMilli` presentaciones de `units` unidades. */
export function presentationConsumedMilli(qtyMilli: number, units: number): number | null {
  if (!isInt(units) || units <= 0) return null;
  const r = qtyMilli * units;
  return Number.isSafeInteger(r) ? r : null;
}

/** Presentaciones enteras que caben en el stock (nunca negativo). */
export function boxesAvailable(stockMilli: number, units: number): number {
  if (units <= 0 || stockMilli <= 0) return 0;
  return Math.floor(stockMilli / (units * QTY_SCALE));
}
