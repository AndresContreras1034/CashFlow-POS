/**
 * «Deshacer venta» (celular, QOE-08). Reglas puras; la acción reutiliza la anulación que ya existe
 * (`mobileDb.voidSale`): la venta pasa a «cancelada», el stock vuelve al instante (se calcula con las
 * ventas completadas) y el dinero sale solo (ninguna suma cuenta las canceladas). No hay mecanismo nuevo.
 */
import type { SaleStatus } from '../types';

/** Plazo para deshacer, desde que se hizo la venta. */
export const UNDO_WINDOW_MS = 5 * 60_000;
/** Motivo con que queda anulada: sirve también para reconocer un segundo toque (idempotencia). */
export const UNDO_REASON = 'Deshacer venta (≤ 5 min)';

export interface UndoFacts {
  status: SaleStatus;
  /** ISO de `sale.created_at`. */
  createdAt: string;
  /** La venta ya viajó al PC en una jornada. */
  sent: boolean;
  /** Tiene devoluciones/arrepentimientos no rechazados, o abonos a su fiado. */
  hasFollowUps: boolean;
  voidReason?: string | null;
}

export type UndoVerdict =
  | { kind: 'can'; expiresAt: number }
  | { kind: 'done' }
  | { kind: 'cancelled' }
  | { kind: 'sent' }
  | { kind: 'late' }
  | { kind: 'followups' };

export function undoVerdict(facts: UndoFacts, now: number): UndoVerdict {
  if (facts.status !== 'completed') {
    return facts.status === 'cancelled' && facts.voidReason === UNDO_REASON ? { kind: 'done' } : { kind: 'cancelled' };
  }
  if (facts.sent) return { kind: 'sent' };
  const created = Date.parse(facts.createdAt);
  if (!Number.isFinite(created)) return { kind: 'late' };
  const expiresAt = created + UNDO_WINDOW_MS;
  if (now > expiresAt) return { kind: 'late' };
  if (facts.hasFollowUps) return { kind: 'followups' };
  return { kind: 'can', expiresAt };
}

const FIX_HINT = 'Para corregirla usa «Editar venta» en el Historial; si el cliente se arrepiente, regístralo en Informes → Devoluciones («Arrepentimiento»).';

/** Texto claro cuando ya no se puede deshacer; null si se puede (o ya está deshecha). */
export function undoBlockedText(verdict: UndoVerdict): string | null {
  switch (verdict.kind) {
    case 'sent': return `Esta venta ya viajó al administrador y no se puede deshacer aquí. ${FIX_HINT}`;
    case 'late': return `Pasaron más de 5 minutos. ${FIX_HINT}`;
    case 'followups': return `Esta venta ya tiene una devolución o un abono. ${FIX_HINT}`;
    case 'cancelled': return 'Esta venta ya está anulada.';
    default: return null;
  }
}

/** «quedan 4 min» / «quedan 40 s». */
export function undoLeftText(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return seconds >= 60 ? `quedan ${Math.ceil(seconds / 60)} min` : `quedan ${seconds} s`;
}
