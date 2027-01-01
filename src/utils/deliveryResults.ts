/**
 * Resultado de una entrega (campo opcional `deliveryResults` de la jornada firmada).
 * No mueve inventario ni crea ventas: solo avisa a la oficina qué pasó con la entrega.
 */
import { safeText } from './exportText';

export type DeliveryStatus = 'delivered' | 'not_delivered';
export type DeliveryReason = 'closed' | 'absent' | 'rejected' | 'no_stock' | 'other';

/** Lo entregado de un renglón en una entrega parcial (QOE-10). Solo se registra: no mueve dinero ni stock. */
export interface DeliveryPartialItem {
  lineId: string;
  /** Unidades enteras entregadas (≥ 0). */
  delivered: number;
  /** Exacto en milésimas si lo entregado no es un número entero de unidades. */
  deliveredMilli?: number;
}

export const MAX_PARTIAL_ITEMS = 60;

export interface DeliveryResultExport {
  id: string;
  saleId: string;
  status: DeliveryStatus;
  reason?: DeliveryReason;
  note?: string;
  at: string;
  /** Centavos cobrados (solo si se entregó y se cobró algo). */
  collected?: number;
  /** QOE-10: entrega parcial. Con `status: 'delivered'` y solo si el PC declaró `deliveryDetail`. */
  partial?: true;
  items?: DeliveryPartialItem[];
}

/** Guardado en el celular. `entryDay` y `sentExportId` no viajan. */
export interface DeliveryResultRecord extends DeliveryResultExport {
  workerId: string;
  /** Día de Colombia de la agenda al que corresponde. */
  entryDay: string;
  sentExportId: string | null;
  /** Fiado que se cobra al entregar (solo para anotar el abono; no viaja). */
  creditId?: string;
}

export const DELIVERY_REASONS: readonly DeliveryReason[] = ['closed', 'absent', 'rejected', 'no_stock', 'other'];
export const DELIVERY_REASON_LABEL: Record<DeliveryReason, string> = {
  closed: 'Tienda cerrada',
  absent: 'Nadie recibió',
  rejected: 'Rechazaron el pedido',
  no_stock: 'Faltó producto',
  other: 'Otro motivo',
};
export const DELIVERY_NOTE_MAX = 300;
export const MAX_COLLECTED = 1_000_000_000_000;

export interface DeliveryDraft {
  status: DeliveryStatus;
  reason: DeliveryReason | '';
  note: string;
  /** Texto escrito por el usuario; vacío = no se cobró. */
  collected: number | null;
}

export function validateDelivery(draft: DeliveryDraft): string | null {
  if (draft.note.length > DELIVERY_NOTE_MAX) return `La nota admite hasta ${DELIVERY_NOTE_MAX} caracteres.`;
  if (draft.status === 'not_delivered') {
    if (!draft.reason) return 'Elige por qué no se entregó.';
    if (draft.reason === 'other' && !draft.note.trim()) return 'Con «Otro motivo» la nota es obligatoria.';
  }
  if (draft.collected !== null) {
    if (draft.status === 'not_delivered') return 'Una entrega que no se hizo no lleva monto cobrado.';
    if (!Number.isSafeInteger(draft.collected) || draft.collected < 0 || draft.collected > MAX_COLLECTED) return 'El monto cobrado no es válido.';
  }
  return null;
}

/** Lo que viaja a la oficina: sin campos internos y sin claves vacías. */
export function toExportDelivery(record: DeliveryResultExport, options: { partial?: boolean } = {}): DeliveryResultExport {
  const note = record.note?.trim();
  // `partial` solo viaja si el PC declaró `deliveryDetail` AHORA: un PC viejo lo guardaría como entrega completa.
  // Sin la capacidad, el resultado sale como entrega normal y la nota «Faltó: …» ya dice qué faltó.
  const items = record.items ?? [];
  const partial = options.partial === true && record.status === 'delivered' && record.partial === true
    && items.length >= 1 && items.length <= MAX_PARTIAL_ITEMS;
  return {
    id: record.id,
    saleId: record.saleId,
    status: record.status,
    ...(record.status === 'not_delivered' && record.reason ? { reason: record.reason } : {}),
    ...(note ? { note: safeText(note) } : {}),
    at: record.at,
    ...(record.status === 'delivered' && record.collected !== undefined && record.collected > 0 ? { collected: record.collected } : {}),
    ...(partial ? {
      partial: true as const,
      items: items.map(item => ({
        lineId: item.lineId, delivered: item.delivered,
        ...(item.deliveredMilli !== undefined ? { deliveredMilli: item.deliveredMilli } : {}),
      })),
    } : {}),
  };
}

/**
 * El resultado que corresponde a una entrega: «entregada» completa vale siempre; la parcial, hasta su día (si el
 * resto se reprograma, vuelve a estar pendiente); «no entregada», solo el día anotado. El más reciente gana.
 */
export function resultForEntry(saleId: string | undefined, day: string, results: readonly DeliveryResultRecord[]): DeliveryResultRecord | undefined {
  return results
    .filter(result => result.saleId === saleId
      && (result.entryDay === day || (result.status === 'delivered' && (!result.partial || day < result.entryDay))))
    .sort((a, b) => b.at.localeCompare(a.at))[0];
}
