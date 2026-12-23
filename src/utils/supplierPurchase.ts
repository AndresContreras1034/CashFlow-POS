import type { CatalogRow, PackOption, PurchaseLineDto, PurchaseVariantOption, SupplierPurchaseDetail, SupplierPurchaseItem } from '../types/supplierPurchases';
import { parseMoneyInput } from './format';
import { presentationNoun } from './presentations';

export const MAX_PURCHASE_QUANTITY = 100_000;
export const MAX_PURCHASE_LINES = 300;

/** Presentación de compra elegible en una fila. */
export type DraftPack = PackOption & { lastPackCost?: number | null };

/**
 * Fila editable de la compra (todo como texto, como lo teclea la persona). Un mismo producto
 * puede tener varias filas (cajas y sueltas): por eso la fila tiene su propia `key`.
 * Sin `presentationId` la fila es POR UNIDAD.
 */
export interface DraftLine {
  key: string;
  variantId: number;
  name: string;
  detail: string;
  stock: number;
  stockMin?: number;
  /** Presentaciones de compra del producto (de mayor a menor). */
  packs: DraftPack[];
  presentationId: number | null;
  quantity: string;
  /** Costo POR PRESENTACIÓN elegida (por unidad si no hay). */
  unitCost: string;
  /** Costo por unidad del producto y último costo por unidad de este proveedor (para proponer). */
  baseCost?: number;
  lastCost?: number | null;
  origin?: 'catalog' | 'added';
  /** La persona tecleó cantidad o costo en esta fila (lo precargado no cuenta). */
  edited?: boolean;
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

/**
 * Misma regla que el servidor (`divide_to_currency`): importe en centésimas entre `divisor`,
 * redondeado UNA vez a la precisión de la moneda, mitad hacia afuera de cero. BigInt: sin flotantes.
 */
export const divideToCurrency = (amount: number, divisor: number, decimals: number): number => {
  if (divisor === 0) return 0;
  const unit = BigInt(10 ** (2 - Math.min(Math.max(decimals, 0), 2)));
  const numerator = BigInt(amount) * (divisor < 0 ? -1n : 1n);
  const denominator = BigInt(Math.abs(divisor)) * unit;
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = ((magnitude + denominator / 2n) / denominator) * unit;
  return Number(numerator < 0n ? -rounded : rounded);
};

export const packsOfOption = (option: Pick<PurchaseVariantOption, 'packs'>): DraftPack[] =>
  (option.packs ?? []).map(pack => ({ ...pack }));

/** Unidades por presentación de la fila (1 si es por unidad o si la presentación ya no está). */
export const unitsPerPack = (row: Pick<DraftLine, 'packs' | 'presentationId'>): number => {
  if (row.presentationId === null) return 1;
  return row.packs.find(pack => pack.presentation_id === row.presentationId)?.units ?? 0;
};

export interface VariantGroup {
  variantId: number;
  /** Σ cantidad × unidades de la presentación (lo que sube al stock). */
  units: number;
  /** Σ cantidad × costo de la presentación, EXACTO. */
  total: number;
  /** Costo por unidad informativo: un solo redondeo del total entre las unidades. */
  unitCost: number;
  /** Cajas por presentación (para el pie y el resumen). */
  packs: { presentationId: number; name: string; count: number; unitsEach: number }[];
  looseUnits: number;
}

export interface DraftValidation {
  errors: Record<string, DraftLineErrors>;
  formError: string | null;
  /** Líneas listas para el servidor (varias por variante si mezcla cajas y sueltas). */
  lines: PurchaseLineDto[] | null;
  /** Unidades totales (las cajas ya multiplicadas). */
  units: number;
  /** Cajas/presentaciones totales (sin contar sueltas). */
  packCount: number;
  /** Total exacto en centésimas. */
  total: number;
  /** Una entrada por producto (fusión de sus filas). */
  groups: VariantGroup[];
  /** Filas con datos válidos que se enviarán. */
  lineCount: number;
}

export interface ValidateOptions {
  /** «Entrada por proveedor»: una fila con cantidad vacía simplemente no se envía. */
  skipEmpty?: boolean;
}

/**
 * Valida las filas con las mismas reglas del servidor: cantidad > 0, costo >= 0 con la
 * precisión de la moneda, sin (producto, presentación) repetido y cada producto de 1 a
 * 100 000 unidades. Total en centésimas enteras (sin flotantes).
 */
export const validateDraft = (
  rows: readonly DraftLine[],
  decimals: number,
  options: ValidateOptions = {},
): DraftValidation => {
  const errors: Record<string, DraftLineErrors> = {};
  const lines: PurchaseLineDto[] = [];
  const groupMap = new Map<number, VariantGroup>();
  const seen = new Set<string>();
  let formError: string | null = null;
  let units = 0;
  let packCount = 0;
  let total = 0;
  let considered = 0;

  for (const row of rows) {
    if (options.skipEmpty && row.quantity.trim() === '') continue;
    considered += 1;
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
    const each = unitsPerPack(row);
    if (each === 0) rowErrors.quantity = 'Esa presentación ya no está disponible: elige otra';
    if (rowErrors.quantity || rowErrors.unitCost) {
      errors[row.key] = rowErrors;
      continue;
    }

    const identity = `${row.variantId}:${row.presentationId ?? 'u'}`;
    if (seen.has(identity)) {
      errors[row.key] = { quantity: 'Ya hay otra fila igual de este producto: junta las cantidades' };
      continue;
    }
    seen.add(identity);

    const lineUnits = quantity! * each;
    const lineTotal = quantity! * cost!;
    const line: PurchaseLineDto = { variant_id: row.variantId, quantity: quantity!, unit_cost: cost! };
    if (row.presentationId !== null) line.presentation_id = row.presentationId;
    lines.push(line);

    const group = groupMap.get(row.variantId) ?? {
      variantId: row.variantId, units: 0, total: 0, unitCost: 0, packs: [], looseUnits: 0,
    };
    group.units += lineUnits;
    group.total += lineTotal;
    if (row.presentationId === null) group.looseUnits += quantity!;
    else {
      const pack = row.packs.find(item => item.presentation_id === row.presentationId)!;
      group.packs.push({
        presentationId: pack.presentation_id, name: pack.name, count: quantity!, unitsEach: pack.units,
      });
      packCount += quantity!;
    }
    groupMap.set(row.variantId, group);
    units += lineUnits;
    total += lineTotal;
  }

  const groups = [...groupMap.values()];
  for (const group of groups) {
    if (group.units > MAX_PURCHASE_QUANTITY) {
      const offender = rows.find(row => row.variantId === group.variantId);
      if (offender) {
        errors[offender.key] = {
          ...errors[offender.key],
          quantity: `«${offender.name}» suma ${group.units} unidades; el máximo por producto es ${MAX_PURCHASE_QUANTITY}`,
        };
      }
    }
    group.unitCost = divideToCurrency(group.total, group.units, decimals);
  }

  const hasErrors = Object.keys(errors).length > 0;
  if (considered === 0) formError = 'Agrega al menos un producto';
  else if (lines.length > MAX_PURCHASE_LINES) {
    formError = `Una compra admite hasta ${MAX_PURCHASE_LINES} líneas`;
  } else if (!Number.isSafeInteger(total)) formError = 'El total es demasiado grande';

  return {
    errors,
    formError,
    lines: hasErrors || formError ? null : lines,
    units,
    packCount,
    total,
    groups,
    lineCount: lines.length,
  };
};

const unitWord = (n: number): string => (n === 1 ? 'unidad' : 'unidades');

/** «3 cajas × 12 = 36 unidades»; por unidad: «5 unidades». */
export const describeLineUnits = (
  row: Pick<DraftLine, 'packs' | 'presentationId'>,
  quantity: number,
): string => {
  const pack = row.presentationId === null
    ? null
    : row.packs.find(item => item.presentation_id === row.presentationId) ?? null;
  if (!pack) return `${quantity} ${unitWord(quantity)}`;
  const total = quantity * pack.units;
  return `${quantity} ${presentationNoun(pack, quantity)} × ${pack.units} = ${total} ${unitWord(total)}`;
};

/** Costo propuesto (en centésimas) al elegir una presentación: último de caja o costo × unidades. */
export const proposedCost = (
  row: Pick<DraftLine, 'packs' | 'baseCost' | 'lastCost'>,
  presentationId: number | null,
): number => {
  const base = row.lastCost ?? row.baseCost ?? 0;
  if (presentationId === null) return base;
  const pack = row.packs.find(item => item.presentation_id === presentationId);
  if (!pack) return 0;
  if (pack.lastPackCost != null) return pack.lastPackCost;
  return (row.baseCost ?? 0) * pack.units;
};

export const costToInput = (minor: number, decimals: number): string =>
  minor > 0 ? (minor / 100).toFixed(Math.min(Math.max(decimals, 0), 2)) : '';

export const optionToRow = (
  option: PurchaseVariantOption,
  key: string,
  detail: string,
  decimals: number,
): DraftLine => ({
  key,
  variantId: option.variant_id,
  name: option.product_name,
  detail,
  stock: option.stock,
  packs: packsOfOption(option),
  presentationId: null,
  quantity: '1',
  unitCost: costToInput(option.cost, decimals),
  baseCost: option.cost,
  lastCost: null,
  origin: 'added',
});

/** Fila de la rejilla «Entrada por proveedor»: cantidad vacía y costo precargado. */
export const catalogToRow = (
  entry: CatalogRow,
  key: string,
  detail: string,
  decimals: number,
): DraftLine => ({
  key,
  variantId: entry.variant_id,
  name: entry.product_name,
  detail,
  stock: entry.stock,
  stockMin: entry.stock_min,
  packs: entry.packs.map(pack => ({
    presentation_id: pack.presentation_id,
    name: pack.name,
    kind: pack.kind,
    units: pack.units,
    lastPackCost: pack.last_pack_cost,
  })),
  presentationId: null,
  quantity: '',
  unitCost: costToInput(entry.last_cost ?? entry.cost, decimals),
  baseCost: entry.cost,
  lastCost: entry.last_cost,
  origin: 'catalog',
});

/** Presentación aún no usada por otra fila del mismo producto (o `null` = unidad si está libre). */
export const nextFreePresentation = (
  rows: readonly DraftLine[],
  variantId: number,
): { ok: boolean; presentationId: number | null } => {
  const mine = rows.filter(row => row.variantId === variantId);
  const packs = mine[0]?.packs ?? [];
  const used = new Set(mine.map(row => row.presentationId));
  for (const pack of packs) {
    if (!used.has(pack.presentation_id)) return { ok: true, presentationId: pack.presentation_id };
  }
  if (!used.has(null)) return { ok: true, presentationId: null };
  return { ok: false, presentationId: null };
};

/** Nombre guardado en la factura («Media caja ×6») → «media caja» / «medias cajas». */
export const nounFromName = (name: string, count: number): string => {
  const clean = name.replace(/\s*[×x]\s*\d+\s*$/i, '').trim().toLowerCase();
  const kind = clean.startsWith('media') ? 'media'
    : clean.startsWith('cuarto') ? 'cuarto'
      : clean.startsWith('caja') ? 'caja'
        : clean.startsWith('paquete') ? 'paquete'
          : 'otro';
  return presentationNoun({ kind, name: clean }, count);
};

/** Texto de una línea de factura ya registrada: «3 cajas × 12 = 36 u (+ 2 sueltas)». */
export const describePurchasedItem = (item: SupplierPurchaseItem): string => {
  const packs = item.packs ?? [];
  if (packs.length === 0) return `${item.quantity} ${unitWord(item.quantity)}`;
  const parts = packs.map(pack => {
    const noun = nounFromName(pack.presentation_name, pack.packs);
    return `${pack.packs} ${noun} × ${pack.units_each} = ${pack.packs * pack.units_each} u`;
  });
  const loose = item.loose_units ?? 0;
  if (loose > 0) parts.push(`${loose} ${loose === 1 ? 'suelta' : 'sueltas'}`);
  return `${parts.join(' + ')} → ${item.quantity} ${unitWord(item.quantity)}`;
};

/** Pie de la compra: «3 productos · 164 unidades (13 cajas) · Total». */
export const summaryText = (productCount: number, units: number, packCount: number): string => {
  const base = `${productCount} ${productCount === 1 ? 'producto' : 'productos'} · ${units} ${unitWord(units)}`;
  return packCount > 0 ? `${base} (${packCount} ${packCount === 1 ? 'caja/paquete' : 'cajas/paquetes'})` : base;
};

/**
 * Aviso tras registrar una compra. Es el MISMO para las dos entradas (Proveedores → «Nueva
 * compra» e Inventario → «Entrada por proveedor»): una sola redacción, un solo comportamiento.
 */
export const purchaseCreatedNotice = (
  detail: Pick<SupplierPurchaseDetail, 'already_registered' | 'purchase' | 'items'>,
  money: (minor: number) => string,
): string => {
  const { purchase } = detail;
  if (detail.already_registered) {
    return `La compra #${purchase.id} ya estaba registrada; no se sumó stock otra vez`;
  }
  const units = detail.items.reduce((sum, item) => sum + item.quantity, 0);
  const debt = purchase.debt_id !== null
    ? ` Deuda de ${money(purchase.total)} con ${purchase.supplier_name}.`
    : '';
  return `Compra #${purchase.id} registrada: ${units} ${unitWord(units)} sumadas al inventario.${debt}`;
};

/** Suma `days` a una fecha `YYYY-MM-DD` sin depender de la zona horaria del equipo. */
export const addDays = (isoDate: string, days: number): string => {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
};

export const paymentLabel = (status: 'paid' | 'pending'): string =>
  status === 'paid' ? 'Pagada' : 'Pendiente de pago';

/**
 * F-02: ¿la fila tiene cantidad o costo ESCRITOS por la persona? Lo precargado (costo propuesto,
 * cantidad inicial de una fila recién agregada) no cuenta: quitarla es directo. En 0 o vacío,
 * aunque se haya tocado, también es directo.
 */
export const rowHasData = (row: Pick<DraftLine, 'edited' | 'quantity' | 'unitCost'>): boolean => {
  if (!row.edited) return false;
  const quantity = Number(row.quantity.trim() === '' ? 0 : row.quantity);
  const cost = Number(row.unitCost.trim() === '' ? 0 : row.unitCost);
  return (Number.isFinite(quantity) && quantity > 0) || (Number.isFinite(cost) && cost > 0);
};

/** `direct`: quita sin preguntar; `confirm`: pide una confirmación breve. */
export const removeDecision = (
  row: Pick<DraftLine, 'edited' | 'quantity' | 'unitCost'>,
): 'direct' | 'confirm' => (rowHasData(row) ? 'confirm' : 'direct');

/** Quita la fila `key` (solo local). Devuelve las filas nuevas y lo quitado para poder deshacer. */
export const removeDraftRow = (
  rows: readonly DraftLine[],
  key: string,
): { rows: DraftLine[]; removed: DraftLine | null; index: number } => {
  const index = rows.findIndex(row => row.key === key);
  if (index < 0) return { rows: [...rows], removed: null, index: -1 };
  return { rows: rows.filter(row => row.key !== key), removed: rows[index], index };
};

/** Deshace la última eliminación: reinserta la fila en su posición (o al final) si no volvió ya. */
export const restoreDraftRow = (
  rows: readonly DraftLine[],
  removed: DraftLine,
  index: number,
): DraftLine[] => {
  const taken = rows.some(
    row => row.variantId === removed.variantId && row.presentationId === removed.presentationId,
  );
  if (taken || rows.some(row => row.key === removed.key)) return [...rows];
  const at = Math.min(Math.max(index, 0), rows.length);
  return [...rows.slice(0, at), removed, ...rows.slice(at)];
};
