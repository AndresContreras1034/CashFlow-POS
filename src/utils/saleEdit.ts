/**
 * Edición de ventas del vendedor (celular). Reglas, diferencia «antes → ahora» y Δ de stock.
 * Todo es puro (sin base de datos) para poder probarlo; `mobileDb.editSale` lo usa.
 * Diseño: DISENO-DEVOLUCIONES-EDICION-COBRO §3.
 */
import { creditDueError } from './credits';
import { safeOptional, safeText } from './exportText';
import { bogotaDate } from './mobileWorkday';
import { grossOfItem, milliToUnitsAway, netOfItem, wireQuantity } from './fractionalWire';
import { QTY_MAX_MILLI, QTY_SCALE, formatQty, lineAmountChecked } from './quantity';
import { PC_NO_FRACTIONS, qtyErrorMessage } from './qtyMessages';
import type { SaleDetail, SaleItem, SaleItemName, SalePayment } from '../types';
import type { SaleEditDecision, SaleEditExport, SaleEditReason, SaleStateSnapshot } from '../types/workforce';

export const MAX_REVISIONS = 5;
export const MAX_EDITS_PER_WORKDAY = 100;
export const NOTE_MAX = 300;
/** Marca de `sale_edits.sent_export_id` para ediciones que viajan dentro de la venta (venta aún sin enviar). */
export const INLINE_EDIT = 'inline';

export const EDIT_REASONS: { value: SaleEditReason; label: string }[] = [
  { value: 'error', label: 'Me equivoqué' },
  { value: 'discount', label: 'Acordé otro descuento' },
  { value: 'payment', label: 'Cambió lo pagado o fiado' },
  { value: 'other', label: 'Otro motivo' },
];

export interface EditLineInput {
  variant_id: number;
  quantity: number;
  /** Solo líneas fraccionarias (variante «Caja»): cantidad en milésimas; manda sobre `quantity`. */
  qty_milli?: number;
  discount?: number | null;
}

export interface EditSaleInput {
  /** Todas las líneas que quedan (quitar una = no incluirla). */
  items: EditLineInput[];
  /** Descuento general (aparte del de cada línea). Ausente = el que ya tenía. */
  discount?: number | null;
  notes?: string | null;
  /** Parte pagada ahora; ausente = total − fiado. */
  paid_amount?: number;
  /** Parte fiada; `null` = sin fiado; ausente = se conserva (sin pasar del total). */
  credit?: { amount: number; due_date?: string | null; note?: string | null } | null;
  reason: SaleEditReason;
  note?: string | null;
  /** El vendedor confirmó vender más de lo que dice el sistema. */
  allow_oversell?: boolean;
}

export interface CatalogProduct {
  id: number; name: string; price: number; stock: number;
  /** Stock exacto en milésimas; ausente = `stock × 1000`. */
  stock_milli?: number;
  /** La variante admite fracciones (casilla «Caja»). */
  fractional?: boolean;
}

/** Por qué una venta no se puede editar, o null si se puede. */
export function blockedReason(sale: Pick<SaleDetail, 'status' | 'revision'>): string | null {
  if (sale.status !== 'completed') return 'Una venta anulada no se puede editar.';
  if ((sale.revision ?? 0) >= MAX_REVISIONS) return `Esta venta ya llegó al máximo de ${MAX_REVISIONS} ediciones.`;
  return null;
}

const paidOf = (sale: SaleDetail): number =>
  sale.paid_amount ?? sale.payments.reduce((sum, payment) => sum + payment.amount, 0);

/** La venta como estaba (para `previous`/`original`). `barcodes`: código por `variant_id`. */
export function snapshotOf(sale: SaleDetail, barcodes: Record<number, string>): SaleStateSnapshot {
  return {
    total: sale.total,
    discount: sale.discount,
    notes: sale.notes?.trim() || null,
    paid: paidOf(sale),
    credit: sale.credit?.amount ?? 0,
    items: sale.items.map(item => ({
      barcode: barcodes[item.variant_id] || `SIN-CODIGO-${item.variant_id}`,
      name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
      ...wireQuantity(item),
      unit_price: item.unit_price,
      discount: item.discount,
    })),
  };
}

/** La venta completa con la forma del archivo de la jornada (`saleEdits[].sale`). */
export function exportBody(sale: SaleDetail, barcodes: Record<number, string>): SaleEditExport['sale'] {
  const items = sale.items.map(item => ({
    barcode: barcodes[item.variant_id] || `SIN-CODIGO-${item.variant_id}`,
    name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
    ...wireQuantity(item),
    unit_price: item.unit_price,
    discount: item.discount,
    tax: item.tax,
    subtotal: netOfItem(item),
  }));
  const subtotal = sale.items.reduce((total, item) => total + grossOfItem(item), 0);
  return {
    observations: safeOptional(sale.notes?.trim() || sale.courtesy_reason?.trim() || null),
    subtotal,
    discount: subtotal - sale.total,
    tax: sale.tax,
    total: sale.total,
    items,
    payments: sale.payments.map(({ method, amount, declared }) =>
      declared === false ? { method, amount, declared: false } : { method, amount }),
  };
}

/** El fiado como va en `saleEdits[].credit`. */
export function exportCredit(sale: SaleDetail): SaleEditExport['credit'] {
  const credit = sale.credit;
  if (!credit || !(credit.amount > 0)) return null;
  const dueDate = credit.due_date?.trim();
  const note = credit.note?.trim();
  return {
    id: credit.id, amount: credit.amount,
    ...(dueDate ? { dueDate } : {}), ...(note ? { note: safeText(note) } : {}),
  };
}

/** Unidades por producto (`variant_id`) de una lista de líneas. */
export function quantities(items: readonly { variant_id: number; quantity: number }[]): Map<number, number> {
  const result = new Map<number, number>();
  for (const item of items) result.set(item.variant_id, (result.get(item.variant_id) ?? 0) + item.quantity);
  return result;
}

/** Milésimas por producto (`variant_id`) de una lista de líneas (`qty_milli` donde lo hay, `quantity × 1000` donde no). */
export function quantitiesMilli(items: readonly { variant_id: number; quantity: number; qty_milli?: number }[]): Map<number, number> {
  const result = new Map<number, number>();
  for (const item of items) result.set(item.variant_id, (result.get(item.variant_id) ?? 0) + (item.qty_milli ?? item.quantity * QTY_SCALE));
  return result;
}

/** Δ de stock en milésimas (nuevo − anterior) por `variant_id`; solo los productos que cambian. */
export function stockDeltaMilli(
  before: readonly { variant_id: number; quantity: number; qty_milli?: number }[],
  after: readonly { variant_id: number; quantity: number; qty_milli?: number }[],
): Record<string, number> {
  const old = quantitiesMilli(before);
  const next = quantitiesMilli(after);
  const result: Record<string, number> = {};
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const delta = (next.get(id) ?? 0) - (old.get(id) ?? 0);
    if (delta !== 0) result[String(id)] = delta;
  }
  return result;
}

/** Δ de stock (nuevo − anterior) por `variant_id`; solo los productos que cambian. */
export function stockDelta(
  before: readonly { variant_id: number; quantity: number }[],
  after: readonly { variant_id: number; quantity: number }[],
): Record<string, number> {
  const old = quantities(before);
  const next = quantities(after);
  const result: Record<string, number> = {};
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const delta = (next.get(id) ?? 0) - (old.get(id) ?? 0);
    if (delta !== 0) result[String(id)] = delta;
  }
  return result;
}

export interface BuiltEdit {
  next: SaleDetail;
  /** Δ de unidades por `variant_id` de esta edición (con fracciones, redondeado hacia afuera de cero; para lectores viejos). */
  delta: Record<string, number>;
  /** Δ exacto en milésimas por `variant_id`: la verdad del stock. */
  deltaMilli: Record<string, number>;
}

export interface BuildEditOptions {
  /** Unidades ya devueltas por `variant_id`. */
  returned?: ReadonlyMap<number, number>;
  /** Milésimas ya devueltas por `variant_id` (manda sobre `returned` donde esté). */
  returnedMilli?: ReadonlyMap<number, number>;
  newCreditId: () => string;
  /** El PC declara `fractionalSales`: sin ella no se crea una cantidad fraccionaria nueva. */
  allowFractional?: boolean;
  /** Decimales de la moneda del PC con que se redondea una línea fraccionaria (0 = COP). */
  decimals?: number;
}

/**
 * Aplica la edición a la venta y valida todas las reglas. Líneas existentes conservan su precio;
 * las nuevas usan el del catálogo. No toca cliente, fecha ni precios.
 * `returned`: unidades ya devueltas por `variant_id` (declaradas no rechazadas o confirmadas).
 */
export function buildEditedSale(
  sale: SaleDetail,
  input: EditSaleInput,
  catalog: readonly CatalogProduct[],
  options: BuildEditOptions,
): BuiltEdit {
  const blocked = blockedReason(sale);
  if (blocked) throw new Error(blocked);
  if (!input.reason) throw new Error('Elige el motivo de la edición.');
  const reasonNote = input.note?.trim() ?? '';
  if (input.reason === 'other' && !reasonNote) throw new Error('Con «Otro motivo» la nota es obligatoria.');
  if (reasonNote.length > NOTE_MAX) throw new Error(`La nota admite hasta ${NOTE_MAX} caracteres.`);
  if (input.items.length === 0) throw new Error('La venta debe quedar con al menos un producto; para quitarla, anúlala.');

  // Se suman las líneas repetidas del mismo producto.
  const wanted = new Map<number, { quantity: number; discount: number | null }>();
  for (const line of input.items) {
    // `wanted.quantity` son MILÉSIMAS: una línea sin `qty_milli` vale `quantity × 1000` (exacto, como siempre).
    if (line.qty_milli === undefined) {
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
        throw new Error('La cantidad debe ser un entero mayor que cero.');
      }
    } else if (!Number.isSafeInteger(line.qty_milli) || line.qty_milli <= 0 || line.qty_milli > QTY_MAX_MILLI) {
      throw new Error(qtyErrorMessage(line.qty_milli > QTY_MAX_MILLI ? 'fuera_de_rango' : 'cantidad_cero'));
    }
    const lineMilli = line.qty_milli ?? line.quantity * QTY_SCALE;
    const entry = wanted.get(line.variant_id);
    const discount = line.discount ?? null;
    wanted.set(line.variant_id, {
      quantity: (entry?.quantity ?? 0) + lineMilli,
      discount: entry?.discount == null && discount == null ? null : (entry?.discount ?? 0) + (discount ?? 0),
    });
  }

  const oldQuantity = quantitiesMilli(sale.items);
  const decimals = options.decimals ?? 0;
  const items: SaleItem[] = [];
  const names: SaleItemName[] = [];
  for (const [variantId, line] of wanted) {
    const existing = sale.items.find(item => item.variant_id === variantId);
    const product = catalog.find(entry => entry.id === variantId);
    if (!existing && !product) throw new Error(`El producto ${variantId} no existe.`);
    const milli = line.quantity; // milésimas (ver arriba)
    const fractional = milli % QTY_SCALE !== 0;
    // Una cantidad fraccionaria NUEVA exige variante «Caja» y la capacidad del PC; la que ya tenía la venta se respeta.
    if (fractional && milli !== (oldQuantity.get(variantId) ?? 0)) {
      if (!options.allowFractional) throw new Error(PC_NO_FRACTIONS);
      if (product?.fractional !== true) throw new Error(qtyErrorMessage('solo_enteros'));
    }
    const more = milli - (oldQuantity.get(variantId) ?? 0);
    if (more > 0) {
      if (!product) throw new Error('Un producto de la venta ya no está en el inventario; no se puede subir su cantidad.');
      if (more > (product.stock_milli ?? product.stock * QTY_SCALE) && !input.allow_oversell) throw new Error(`Stock insuficiente para ${product.name}.`);
    }
    const unitPrice = existing?.unit_price ?? product!.price;
    // Entera: precio × cantidad exacto. Fraccionaria: redondeo único al paso de la moneda.
    let gross = unitPrice * (milli / QTY_SCALE);
    if (fractional) {
      const amount = lineAmountChecked(unitPrice, milli, decimals);
      if ('error' in amount) throw new Error(qtyErrorMessage(amount.error));
      gross = amount.amount;
    }
    // Sin descuento indicado se conserva el que tenía la línea (sumado si estaba repetida).
    const discount = line.discount
      ?? sale.items.filter(item => item.variant_id === variantId).reduce((sum, item) => sum + item.discount, 0);
    if (!Number.isSafeInteger(discount) || discount < 0 || discount > gross) {
      throw new Error('El descuento no es válido.');
    }
    const id = items.length + 1;
    items.push({
      id, sale_id: sale.id, variant_id: variantId,
      quantity: fractional ? Math.ceil(milli / QTY_SCALE) : milli / QTY_SCALE,
      ...(fractional ? { qty_milli: milli } : {}),
      unit_price: unitPrice,
      unit_cost: existing?.unit_cost ?? 0, discount, tax: existing?.tax ?? 0,
      subtotal: gross - discount,
    });
    names.push({
      item_id: id,
      product_name: sale.item_names.find(name => name.item_id === existing?.id)?.product_name ?? product?.name ?? 'Producto',
      sku: null, attributes: {},
    });
  }

  // Tope por devoluciones: ninguna línea baja de lo devuelto.
  const returnedMilli = new Map<number, number>();
  for (const [variantId, units] of options.returned ?? []) returnedMilli.set(variantId, units * QTY_SCALE);
  for (const [variantId, milli] of options.returnedMilli ?? []) returnedMilli.set(variantId, milli);
  for (const [variantId, returned] of returnedMilli) {
    const leftItem = items.find(item => item.variant_id === variantId);
    const left = leftItem ? leftItem.qty_milli ?? leftItem.quantity * QTY_SCALE : 0;
    if (returned > 0 && left < returned) {
      const name = names.find(entry => entry.item_id === items.find(item => item.variant_id === variantId)?.id)?.product_name
        ?? sale.item_names.find(entry => entry.item_id === sale.items.find(item => item.variant_id === variantId)?.id)?.product_name
        ?? 'el producto';
      throw new Error(`No puedes dejar ${name} por debajo de lo devuelto (${formatQty(returned)}).`);
    }
  }

  const gross = items.reduce((sum, item) => sum + grossOfItem(item), 0);
  const lineDiscounts = items.reduce((sum, item) => sum + item.discount, 0);
  const oldGeneral = Math.max(0, sale.discount - sale.items.reduce((sum, item) => sum + item.discount, 0));
  const general = input.discount ?? oldGeneral;
  if (!Number.isSafeInteger(general) || general < 0) throw new Error('El descuento no es válido.');
  const discount = lineDiscounts + general;
  const total = gross - discount;
  if (total < 0) throw new Error('El descuento no es válido.');
  if (total === 0 && general > 0) throw new Error('El descuento no puede dejar la venta en 0: el PC no la recibiría.');

  // Reparto Pagado / Fiado.
  const oldCredit = sale.credit?.amount ?? 0;
  const creditAmount = input.credit !== undefined ? (input.credit?.amount ?? 0)
    : oldCredit > 0 ? Math.max(0, total - (sale.total - oldCredit)) : 0;
  if (!Number.isSafeInteger(creditAmount) || creditAmount < 0) throw new Error('El fiado no es válido.');
  const paid = input.paid_amount ?? total - creditAmount;
  if (!Number.isSafeInteger(paid) || paid < 0 || paid + creditAmount !== total) {
    throw new Error('Pagado y fiado deben sumar el total de la venta.');
  }
  if (creditAmount > 0 && input.credit?.due_date) {
    const dueError = creditDueError(input.credit.due_date, bogotaDate(sale.created_at));
    if (dueError) throw new Error(dueError);
  }
  if (creditAmount > 0 && !sale.store_id) throw new Error('Para fiar escoge el cliente (tienda).');
  if (creditAmount > 0 && sale.courtesy_reason) throw new Error('Una venta de cortesía no se puede fiar.');

  const first = sale.payments[0];
  const payments: SalePayment[] = paid > 0
    ? [{
      id: 1, sale_id: sale.id, method: first?.method ?? 'cash', amount: paid,
      // Sin pagos previos (todo fiado) se registra como «Pagado» sin método elegido.
      ...(first ? (first.declared === false ? { declared: false } : {}) : { declared: false }),
    }]
    : [];
  const mode = creditAmount === 0 ? (sale.payment_mode ? 'paid' : undefined) : paid === 0 ? 'credit' : 'mixed';
  const notes = input.notes === undefined ? sale.notes : (input.notes?.trim() || null);
  const sameMoney = paid === paidOf(sale);

  const { credit: _oldCredit, payment_mode: _mode, paid_amount: _paid, ...rest } = sale;
  const next: SaleDetail = {
    ...rest,
    subtotal: gross,
    discount,
    total,
    notes,
    items,
    payments,
    item_names: names,
    cash_received: sameMoney ? sale.cash_received : null,
    change_given: sameMoney ? sale.change_given : null,
    ...(mode ? { payment_mode: mode, paid_amount: paid } : {}),
    ...(creditAmount > 0
      ? {
        credit: {
          id: sale.credit?.id ?? options.newCreditId(), amount: creditAmount,
          due_date: input.credit === undefined ? sale.credit?.due_date ?? null : input.credit?.due_date?.trim() || null,
          note: input.credit === undefined ? sale.credit?.note ?? null : input.credit?.note?.trim() || null,
          ...(sale.credit?.on_delivery ? { on_delivery: true } : {}),
        },
      }
      : {}),
  };
  const deltaMilli = stockDeltaMilli(sale.items, items);
  const delta = Object.fromEntries(Object.entries(deltaMilli).map(([id, milli]) => [id, milliToUnitsAway(milli)]));
  return { next, delta, deltaMilli };
}

// ---------- Diferencia «antes → ahora» ----------

export interface LineDiff {
  barcode: string;
  name: string;
  kind: 'added' | 'removed' | 'changed';
  /** Unidades (con fracciones: milésimas/1000; muéstralo con `formatQty(Math.round(x * 1000))`). */
  before: number;
  after: number;
}

/** Milésimas de una línea de snapshot (`quantity_milli` donde lo hay; `quantity × 1000` donde no). */
const snapMilli = (item: { quantity: number; quantity_milli?: number }): number => item.quantity_milli ?? item.quantity * QTY_SCALE;

export interface SaleDiff {
  lines: LineDiff[];
  total?: [number, number];
  discount?: [number, number];
  paid?: [number, number];
  credit?: [number, number];
  notes?: [string | null, string | null];
  changed: boolean;
}

/** Qué cambió entre dos estados de una venta (líneas por código de barras). */
export function diffSnapshots(before: SaleStateSnapshot, after: SaleStateSnapshot): SaleDiff {
  const lines: LineDiff[] = [];
  const old = new Map<string, SaleStateSnapshot['items'][number]>();
  for (const item of before.items) {
    const entry = old.get(item.barcode);
    old.set(item.barcode, entry
      ? { ...entry, quantity: 0, quantity_milli: snapMilli(entry) + snapMilli(item), discount: entry.discount + item.discount }
      : item);
  }
  const seen = new Set<string>();
  for (const item of after.items) {
    if (seen.has(item.barcode)) continue;
    seen.add(item.barcode);
    const milli = after.items.filter(line => line.barcode === item.barcode).reduce((sum, line) => sum + snapMilli(line), 0);
    const discount = after.items.filter(line => line.barcode === item.barcode).reduce((sum, line) => sum + line.discount, 0);
    const prev = old.get(item.barcode);
    if (!prev) lines.push({ barcode: item.barcode, name: item.name, kind: 'added', before: 0, after: milli / QTY_SCALE });
    else if (snapMilli(prev) !== milli || prev.discount !== discount) {
      lines.push({ barcode: item.barcode, name: item.name, kind: 'changed', before: snapMilli(prev) / QTY_SCALE, after: milli / QTY_SCALE });
    }
  }
  for (const [barcode, item] of old) {
    if (!seen.has(barcode)) lines.push({ barcode, name: item.name, kind: 'removed', before: snapMilli(item) / QTY_SCALE, after: 0 });
  }
  const pair = (a: number, b: number): [number, number] | undefined => (a === b ? undefined : [a, b]);
  const total = pair(before.total, after.total);
  const discount = pair(before.discount, after.discount);
  const paid = pair(before.paid, after.paid);
  const credit = pair(before.credit, after.credit);
  const notes = (before.notes ?? null) === (after.notes ?? null) ? undefined : [before.notes ?? null, after.notes ?? null] as [string | null, string | null];
  return {
    lines,
    ...(total ? { total } : {}), ...(discount ? { discount } : {}), ...(paid ? { paid } : {}),
    ...(credit ? { credit } : {}), ...(notes ? { notes } : {}),
    changed: lines.length > 0 || Boolean(total || discount || paid || credit || notes),
  };
}

const DECISIONS: readonly SaleEditDecision['status'][] = ['applied', 'en_revision', 'rejected', 'orphan', 'superseded'];
export const MAX_SALE_EDIT_DECISIONS = 200;

/** Decisiones del PC (`saleEditDecisions` del `agenda.json`): dato no confiable; lo dañado se omite. */
export function parseSaleEditDecisions(raw: unknown): SaleEditDecision[] {
  if (!Array.isArray(raw)) return [];
  const result: SaleEditDecision[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_SALE_EDIT_DECISIONS)) {
    if (typeof item !== 'object' || item === null) continue;
    const row = item as Record<string, unknown>;
    const status = DECISIONS.find(value => value === row.status);
    if (typeof row.editId !== 'string' || !row.editId || row.editId.length > 64 || !status) continue;
    if (typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) continue;
    if (!Number.isSafeInteger(row.saleLocalId) || !Number.isSafeInteger(row.revision)) continue;
    if (seen.has(row.editId)) continue;
    seen.add(row.editId);
    const note = typeof row.note === 'string' ? row.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    result.push({
      editId: row.editId, saleLocalId: row.saleLocalId as number, revision: row.revision as number,
      status, at: row.at, ...(note ? { note } : {}),
    });
  }
  return result;
}

/** Estado de la última edición para la etiqueta del historial. */
export function editStatusLabel(edit: { decision?: string; sentExportId: string | null } | undefined): string {
  if (!edit) return '';
  switch (edit.decision) {
    case 'applied': return 'Aplicada';
    case 'en_revision': return 'En revisión';
    case 'rejected': return 'Rechazada';
    case 'orphan': return 'Pendiente en la oficina';
    case 'superseded': return 'Reemplazada';
    default: return edit.sentExportId && edit.sentExportId !== INLINE_EDIT ? 'Edición sin respuesta del PC' : 'Pendiente de envío';
  }
}
