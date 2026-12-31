/**
 * Informes de devolución del vendedor. Solo se registran: no mueven el
 * inventario del celular; la oficina decide qué hacer en el PC.
 * Contrato de envío: `docs/INFORMES-VENDEDOR.md`.
 */
import { safeText } from './exportText';
import { wireQuantity } from './fractionalWire';
import { QTY_SCALE, formatQty } from './quantity';
import type {
  ReturnReason, ReturnReportExport, ReturnSaleLink, ReturnValidationStatus,
} from '../types/workforce';

/** Motivos que ofrece el formulario (`regret` = el comprador se arrepintió). */
export const RETURN_REASONS: readonly ReturnReason[] = ['damaged', 'expired', 'order_error', 'store_closed', 'other', 'regret'];

/** Estado de la validación que decide el PC (solo lectura en el celular). */
export const VALIDATION_LABEL: Record<ReturnValidationStatus | 'pending', string> = {
  pending: 'Pendiente',
  accepted: 'Validada',
  rejected: 'Rechazada',
  adjusted: 'Ajustada',
};

/** Un informe sin decisión del PC está «Pendiente». */
export const validationLabel = (report: { validationStatus?: ReturnValidationStatus }): string =>
  VALIDATION_LABEL[report.validationStatus ?? 'pending'];

/** `kind` que viaja: el arrepentimiento es su propio tipo; lo demás es devolución. */
export const kindOfReason = (reason: ReturnReason): 'return' | 'regret' => (reason === 'regret' ? 'regret' : 'return');

/**
 * Estado visible del informe. Un informe que el PC rechazó (`returnValidations` con `rejected`, p. ej. por
 * un motivo que no admite) NO se queda como «Enviado»: muestra «Rechazado por la oficina» y su motivo.
 */
export function reportBadge(
  report: { sentExportId: string | null; validationStatus?: ReturnValidationStatus },
): 'rejected' | 'sent' | 'local' {
  if (report.validationStatus === 'rejected') return 'rejected';
  return report.sentExportId ? 'sent' : 'local';
}

/** El PC rechazó el informe al recibir la jornada y no lo guardó (`origin:"import"`): hay que levantar uno nuevo. */
export const wasRejectedOnImport = (report: { validationStatus?: ReturnValidationStatus; validationOrigin?: 'import' }): boolean =>
  report.validationStatus === 'rejected' && report.validationOrigin === 'import';

/** Texto del rechazo para la lista y el detalle (con el motivo que dio el PC o la oficina). */
export function rejectionText(report: { validationStatus?: ReturnValidationStatus; validationOrigin?: 'import'; validationNote?: string }): string {
  const reason = report.validationNote || 'no indicó el motivo';
  return wasRejectedOnImport(report)
    ? `Rechazado por el PC al recibirlo: ${reason}. No quedó guardado en la oficina: levanta uno nuevo.`
    : `Rechazado: ${report.validationNote || 'la oficina no indicó el motivo'}`;
}

export const NO_SALE_NOTE_MIN = 5;

export const RETURN_REASON_LABEL: Record<ReturnReason, string> = {
  damaged: 'Producto dañado',
  expired: 'Producto vencido',
  order_error: 'Error de pedido',
  store_closed: 'Tienda cerrada',
  other: 'Otro motivo',
  regret: 'Se arrepintió',
};

export const NOTE_MAX = 300;
export const ITEM_NAME_MAX = 120;
export const MAX_ITEMS = 60;
/** Igual al tope del PC (`seller_reports/validate.rs`): con más, el PC rechaza el informe entero (M5, D-02). */
export const MAX_QUANTITY = 10_000;

/** Un informe guardado en el celular. `sentExportId` lo llena el cierre de jornada. */
export interface ReturnReportRecord extends ReturnReportExport {
  workerId: string;
  /** Jornada exportada que ya lo lleva; mientras sea null se puede editar o eliminar. */
  sentExportId: string | null;
  /** Lo que decidió el PC (`returnValidations`); ausente hasta que llega. */
  validationStatus?: ReturnValidationStatus;
  acceptedQty?: number;
  validationNote?: string;
  validatedAt?: string;
  link?: ReturnSaleLink;
  /** `import`: el PC lo rechazó al recibir la jornada y NO lo guardó (hay que levantar uno nuevo). */
  validationOrigin?: 'import';
  /** El PC ya devolvió el dinero de este informe. */
  moneyReturned?: true;
  /** Venta (número local) a la que el PC atribuyó el informe; puede ser otra que la declarada. */
  linkedSaleLocalId?: number;
}

export interface ReturnDraft {
  id?: string;
  reportDate: string;
  storeId: string;
  storeName: string;
  reason: ReturnReason | '';
  note: string;
  /** `quantity_milli` solo en una cantidad fraccionaria (variante «Caja»); `quantity` entonces es el techo. */
  items: { productId?: string; name: string; quantity: number; quantity_milli?: number }[];
  /** Venta de origen (opcional); sin ella el informe es «Sin venta registrada». */
  kind?: ReturnReportExport['kind'];
  saleLocalId?: number;
  saleInvoice?: string;
  saleCreatedAt?: string;
  saleTotal?: number;
  /** El vendedor eligió «Sin venta registrada» (exige nota). */
  noSale?: boolean;
}

/** Una venta que se puede elegir como origen de la devolución. */
export interface SaleOption {
  saleLocalId: number;
  createdAt: string;
  total: number;
  /** `unitPrice` (centésimas por unidad entera) y `fractional` (variante «Caja» o línea vendida en fracción): solo los trae la venta real. */
  lines: { productId: string; name: string; quantity: number; quantity_milli?: number; unitPrice?: number; fractional?: boolean;
    /** Neto cobrado de la línea (tras el descuento global, IVA incl.; `netPerLine`). Ausente si los datos de la venta no cuadran. */
    netValue?: number }[];
}

/** Milésimas de una línea (`quantity_milli` donde lo hay; `quantity × 1000` donde no). */
const milliOf = (item: { quantity: number; quantity_milli?: number }): number => item.quantity_milli ?? item.quantity * QTY_SCALE;

/** Tope por producto: `max` en unidades enteras (hacia abajo) y `maxMilli` exacto. */
export interface ReturnLimit {
  name: string; max: number; maxMilli?: number;
  /** La línea se vendió (o la variante es) fraccionaria: admite devolver en milésimas si el PC declara `fractionalSales`. */
  fractional?: true;
  /** Precio por unidad entera (centésimas) de la venta; solo para mostrar el valor devuelto. */
  unitPrice?: number;
  /** Neto cobrado del renglón y lo vendido (milésimas): con ellos el valor estimado sale igual que en el PC (`returnValue`). Solo con una línea por producto. */
  net?: number;
  soldMilli?: number;
  /** Varias líneas del mismo producto con neto distinto: no hay valor estimado único. */
  noEstimate?: true;
}

/**
 * Lo que aún se puede devolver de cada producto de la venta: vendido − lo ya declarado en otros
 * informes de esa venta que el PC no rechazó (`ignoreId` = el informe que se está editando).
 */
export function returnableByProduct(
  sale: SaleOption, reports: readonly ReturnReportRecord[], ignoreId?: string,
): Map<string, ReturnLimit> {
  const result = new Map<string, ReturnLimit>();
  const seen = new Map<string, number>();
  for (const line of sale.lines) {
    const entry = result.get(line.productId);
    const maxMilli = (entry?.maxMilli ?? 0) + milliOf(line);
    const count = (seen.get(line.productId) ?? 0) + 1;
    seen.set(line.productId, count);
    // Un solo precio: si la misma variante se vendió a precios distintos, no se muestra valor (no se inventa).
    const price = line.unitPrice !== undefined && (entry === undefined || entry.unitPrice === line.unitPrice) ? { unitPrice: line.unitPrice } : {};
    // Con neto conocido (venta real) el valor se calcula como el PC; con varias líneas del mismo producto el neto no es
    // único y no se estima nada (antes se mostraba precio × cantidad sin descuentos, que no coincide con el PC).
    const exact = line.netValue === undefined ? {}
      : count === 1 ? { net: line.netValue, soldMilli: milliOf(line) } : { noEstimate: true as const };
    result.set(line.productId, {
      name: line.name, max: Math.floor(maxMilli / QTY_SCALE), maxMilli,
      ...(entry?.fractional || line.fractional ? { fractional: true as const } : {}),
      ...price,
      ...exact,
    });
    if (count > 1 && (line.netValue !== undefined || entry?.net !== undefined)) {
      const merged = result.get(line.productId)!;
      delete merged.unitPrice; delete merged.net; delete merged.soldMilli;
      merged.noEstimate = true;
    }
  }
  for (const report of reports) {
    if (report.id === ignoreId || report.saleLocalId !== sale.saleLocalId || report.validationStatus === 'rejected') continue;
    // «Ajustada» con un solo producto: solo cuenta lo que la oficina aceptó, lo demás se puede volver a informar.
    const accepted = report.validationStatus === 'adjusted' && report.items.length === 1 ? report.acceptedQty : undefined;
    for (const item of report.items) {
      const entry = item.productId ? result.get(item.productId) : undefined;
      if (entry) {
        const used = accepted === undefined ? milliOf(item) : Math.min(milliOf(item), accepted * QTY_SCALE);
        entry.maxMilli = Math.max(0, (entry.maxMilli ?? 0) - used);
        entry.max = Math.floor(entry.maxMilli / QTY_SCALE);
      }
    }
  }
  return result;
}

/** Tope superado (también lo usa el campo decimal): «solo se pueden devolver 0,25». */
export const overReturnMessage = (name: string, maxMilli: number): string => (maxMilli === 0
  ? `De «${name}» ya no queda nada por devolver de esa venta.`
  : `De «${name}» solo se pueden devolver ${formatQty(maxMilli)} de esa venta.`);

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** UUID v4; `crypto.randomUUID` donde exista y, si no, uno armado con `getRandomValues`/`Math.random`. */
export function newReturnId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Mensaje en español del primer problema del borrador, o null si se puede guardar. */
export function validateReturnDraft(
  draft: ReturnDraft, today: string, returnable?: ReadonlyMap<string, ReturnLimit>,
): string | null {
  if (!draft.storeName.trim()) return 'Elige la tienda.';
  if (!DATE.test(draft.reportDate)) return 'La fecha no es válida.';
  if (draft.reportDate > today) return 'La fecha no puede ser futura.';
  if (!draft.reason) return 'Elige el motivo de la devolución.';
  if (draft.reason === 'other' && !draft.note.trim()) return 'Con «Otro motivo» la nota es obligatoria.';
  const hasSale = draft.saleLocalId !== undefined;
  if (!hasSale && !draft.noSale) return 'Elige la venta de origen o «Sin venta registrada».';
  if (!hasSale && draft.note.trim().length < NO_SALE_NOTE_MIN) {
    return `Sin venta registrada la nota es obligatoria (mínimo ${NO_SALE_NOTE_MIN} caracteres).`;
  }
  if (draft.note.length > NOTE_MAX) return `La nota admite hasta ${NOTE_MAX} caracteres.`;
  if (draft.items.length === 0) return 'Agrega al menos un producto.';
  if (draft.items.length > MAX_ITEMS) return `Máximo ${MAX_ITEMS} productos por informe.`;
  for (const item of draft.items) {
    if (!item.name.trim()) return 'Un producto no tiene nombre.';
    if (item.quantity_milli !== undefined) {
      // Cantidad fraccionaria: entera en milésimas, de 0,001 hasta el tope del PC.
      if (!Number.isSafeInteger(item.quantity_milli) || item.quantity_milli < 1 || item.quantity_milli > MAX_QUANTITY * QTY_SCALE) {
        return `La cantidad de «${item.name}» no es válida (de 0,001 a ${MAX_QUANTITY.toLocaleString('es-CO')}).`;
      }
    } else if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) {
      return `La cantidad de «${item.name}» debe ser un número entero mayor que cero.`;
    }
  }
  if (hasSale && returnable) {
    const asked = new Map<string, number>();
    for (const item of draft.items) {
      const limit = item.productId ? returnable.get(item.productId) : undefined;
      if (!limit) return `«${item.name}» no está en la venta elegida.`;
      const total = (asked.get(item.productId!) ?? 0) + milliOf(item);
      asked.set(item.productId!, total);
      const maxMilli = limit.maxMilli ?? limit.max * QTY_SCALE;
      if (total > maxMilli) {
        return overReturnMessage(item.name, maxMilli);
      }
    }
  }
  return null;
}

/** Une renglones repetidos del mismo producto sumando sus cantidades. */
export function mergeItems(items: ReturnDraft['items']): ReturnDraft['items'] {
  const merged = new Map<string, ReturnDraft['items'][number]>();
  for (const item of items) {
    const key = item.productId ?? `n:${item.name.trim().toLocaleLowerCase('es')}`;
    const found = merged.get(key);
    if (found) {
      const { quantity_milli: _drop, ...rest } = found;
      const milli = milliOf(found) + milliOf(item);
      merged.set(key, milli % QTY_SCALE === 0
        ? { ...rest, quantity: milli / QTY_SCALE }
        : { ...rest, quantity: Math.ceil(milli / QTY_SCALE), quantity_milli: milli });
    }
    else merged.set(key, { ...item, name: item.name.trim() });
  }
  return [...merged.values()];
}

/** Lo que viaja a la oficina: sin campos internos y sin claves vacías. */
export function toExportReport(record: ReturnReportExport, options: { attribution?: boolean } = {}): ReturnReportExport {
  const attribution = options.attribution ?? true;
  const note = record.note?.trim();
  return {
    id: record.id,
    createdAt: record.createdAt,
    reportDate: record.reportDate,
    ...(record.storeId ? { storeId: record.storeId } : {}),
    storeName: safeText(record.storeName),
    reason: record.reason,
    // Aditivos: solo viajan si el informe los trae (los informes anteriores salen idénticos).
    ...((kindOfReason(record.reason) === 'regret' || (record.kind && record.kind !== 'return')) ? { kind: 'regret' as const } : {}),
    ...(note ? { note: safeText(note) } : {}),
    items: record.items.map(item => ({
      ...(item.productId ? { productId: item.productId } : {}),
      name: safeText(item.name),
      // Entera: `quantity` como siempre. Fraccionaria: `quantity: 0` y `quantity_milli`.
      ...wireQuantity({ quantity: item.quantity, qty_milli: item.quantity_milli }),
    })),
    // Atribución a venta: solo si el PC declara `returnAttribution` (se guarda siempre en el celular).
    ...(attribution && Number.isSafeInteger(record.saleLocalId) && record.saleLocalId! >= 1 ? { saleLocalId: record.saleLocalId } : {}),
    ...(attribution && record.saleInvoice ? { saleInvoice: record.saleInvoice } : {}),
    ...(attribution && record.saleCreatedAt ? { saleCreatedAt: record.saleCreatedAt } : {}),
    ...(attribution && Number.isSafeInteger(record.saleTotal) ? { saleTotal: record.saleTotal } : {}),
  };
}

export const totalUnits = (report: Pick<ReturnReportExport, 'items'>): number =>
  report.items.reduce((sum, item) => sum + item.quantity, 0);

/** Fecha «AAAA-MM-DD» como «21 dic 2026», sin pasar por el huso del equipo. */
export function longDate(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${date} ${months[month - 1]} ${year}`;
}

/** Texto para compartir por WhatsApp o correo. */
export function returnReportText(report: ReturnReportExport, workerName: string): string {
  const lines = [
    'Informe de devolución',
    `Vendedor: ${workerName}`,
    `Tienda: ${report.storeName}`,
    `Fecha: ${longDate(report.reportDate)}`,
    `Motivo: ${RETURN_REASON_LABEL[report.reason]}`,
    'Productos:',
    ...report.items.map(item => `• ${formatQty(milliOf(item))} × ${item.name}`),
    `Total: ${formatQty(report.items.reduce((sum, item) => sum + milliOf(item), 0))} unidad(es)`,
  ];
  if (report.note?.trim()) lines.push(`Nota: ${report.note.trim()}`);
  lines.push('Solo es un aviso: no cambia el inventario.');
  return lines.join('\n');
}
