import type { SaleEdit, SaleEditChangeItem, SaleEditReason, SaleEditStatus } from '../types/saleEdits';

export const STATUS_LABELS: Record<SaleEditStatus, string> = {
  applied: 'Aplicada',
  en_revision: 'En revisión',
  orphan: 'Esperando la venta',
  rejected: 'Rechazada',
  superseded: 'Reemplazada',
};

export const REASON_LABELS: Record<SaleEditReason, string> = {
  error: 'Se equivocó',
  discount: 'Otro descuento',
  payment: 'Cambió lo pagado o fiado',
  other: 'Otro motivo',
};

/** ¿Espera una decisión del administrador? */
export const isOpen = (edit: Pick<SaleEdit, 'status'>): boolean =>
  edit.status === 'en_revision' || edit.status === 'orphan';

/** Quién decidió, en una frase. */
export function decidedLabel(edit: Pick<SaleEdit, 'status' | 'decided_by' | 'folded'>): string {
  if (edit.folded) return 'Editada en el celular antes de enviarse';
  if (isOpen(edit)) return 'Espera tu decisión';
  if (!edit.decided_by) return 'Sin decisión';
  return edit.decided_by === 'automático' ? 'Se aplicó sola al recibirla' : `Decidió ${edit.decided_by}`;
}

/** «6 → 4 uds» / «se quitó (3 uds)» / «se añadió (2 uds)». */
export function lineChangeText(item: SaleEditChangeItem): string {
  if (item.kind === 'removed') return `se quitó (${item.before?.quantity ?? 0} uds)`;
  if (item.kind === 'added') return `se añadió (${item.after?.quantity ?? 0} uds)`;
  if (item.before && item.after && item.before.quantity !== item.after.quantity) {
    return `${item.before.quantity} → ${item.after.quantity} uds`;
  }
  return 'cambió el precio o el descuento';
}

/** Cuántas ediciones de una jornada necesitan atención (en revisión, huérfanas o rechazadas). */
export const needsAttention = (counts: { en_revision: number; rejected: number; orphan: number }): number =>
  counts.en_revision + counts.rejected + counts.orphan;
