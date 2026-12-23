/**
 * Informes de devolución del vendedor. Solo se registran: no mueven el
 * inventario del celular; la oficina decide qué hacer en el PC.
 * Contrato de envío: `docs/INFORMES-VENDEDOR.md`.
 */
import type {
  ReturnReason, ReturnReportExport, ReturnSaleLink, ReturnValidationStatus,
} from '../types/workforce';

/** Motivos que ofrece el formulario. `regret` ya viaja en el contrato; el formulario lo ofrece en el paso M3. */
export const RETURN_REASONS: readonly ReturnReason[] = ['damaged', 'expired', 'order_error', 'store_closed', 'other'];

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
export const MAX_QUANTITY = 100_000;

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
}

export interface ReturnDraft {
  id?: string;
  reportDate: string;
  storeId: string;
  storeName: string;
  reason: ReturnReason | '';
  note: string;
  items: { productId?: string; name: string; quantity: number }[];
  /** Venta de origen (opcional); sin ella el informe es «Sin venta registrada». */
  kind?: ReturnReportExport['kind'];
  saleLocalId?: number;
  saleInvoice?: string;
  saleCreatedAt?: string;
  saleTotal?: number;
}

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
export function validateReturnDraft(draft: ReturnDraft, today: string): string | null {
  if (!draft.storeName.trim()) return 'Elige la tienda.';
  if (!DATE.test(draft.reportDate)) return 'La fecha no es válida.';
  if (draft.reportDate > today) return 'La fecha no puede ser futura.';
  if (!draft.reason) return 'Elige el motivo de la devolución.';
  if (draft.reason === 'other' && !draft.note.trim()) return 'Con «Otro motivo» la nota es obligatoria.';
  if (draft.note.length > NOTE_MAX) return `La nota admite hasta ${NOTE_MAX} caracteres.`;
  if (draft.items.length === 0) return 'Agrega al menos un producto.';
  if (draft.items.length > MAX_ITEMS) return `Máximo ${MAX_ITEMS} productos por informe.`;
  for (const item of draft.items) {
    if (!item.name.trim()) return 'Un producto no tiene nombre.';
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY) {
      return `La cantidad de «${item.name}» debe ser un número entero mayor que cero.`;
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
    if (found) merged.set(key, { ...found, quantity: found.quantity + item.quantity });
    else merged.set(key, { ...item, name: item.name.trim() });
  }
  return [...merged.values()];
}

/** Lo que viaja a la oficina: sin campos internos y sin claves vacías. */
export function toExportReport(record: ReturnReportExport): ReturnReportExport {
  const note = record.note?.trim();
  return {
    id: record.id,
    createdAt: record.createdAt,
    reportDate: record.reportDate,
    ...(record.storeId ? { storeId: record.storeId } : {}),
    storeName: record.storeName,
    reason: record.reason,
    // Aditivos: solo viajan si el informe los trae (los informes anteriores salen idénticos).
    ...(record.kind && record.kind !== 'return' ? { kind: record.kind } : {}),
    ...(note ? { note } : {}),
    items: record.items.map(item => ({
      ...(item.productId ? { productId: item.productId } : {}),
      name: item.name,
      quantity: item.quantity,
    })),
    ...(Number.isSafeInteger(record.saleLocalId) && record.saleLocalId! >= 1 ? { saleLocalId: record.saleLocalId } : {}),
    ...(record.saleInvoice ? { saleInvoice: record.saleInvoice } : {}),
    ...(record.saleCreatedAt ? { saleCreatedAt: record.saleCreatedAt } : {}),
    ...(Number.isSafeInteger(record.saleTotal) ? { saleTotal: record.saleTotal } : {}),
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
    ...report.items.map(item => `• ${item.quantity} × ${item.name}`),
    `Total: ${totalUnits(report)} unidad(es)`,
  ];
  if (report.note?.trim()) lines.push(`Nota: ${report.note.trim()}`);
  lines.push('Solo es un aviso: no cambia el inventario.');
  return lines.join('\n');
}
