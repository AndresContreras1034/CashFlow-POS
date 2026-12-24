/** Utilidades de la agenda semanal por trabajador (sin acceso a datos). */
import type { AgendaDay, AgendaEntry, AgendaItemInput, AgendaView, DayRole, DeliveryReason, DeliveryResult } from '../services/agenda.service';

export const MAX_TASK_LENGTH = 300;

export const REASON_LABELS: Record<DeliveryReason, string> = {
  closed: 'Tienda cerrada',
  absent: 'Nadie lo recibió',
  rejected: 'Lo rechazaron',
  no_stock: 'Faltó mercancía',
  other: 'Otro motivo',
};

/** Texto de un pendiente listo para guardar, o el error que ve la persona. */
export function checkTask(text: string): { text: string } | { error: string } {
  const clean = text.replace(/[^\S\n\t]+/g, ' ').trim();
  if (!clean) return { error: 'Escribe el pendiente.' };
  if (clean.length > MAX_TASK_LENGTH) return { error: `El pendiente admite hasta ${MAX_TASK_LENGTH} caracteres.` };
  return { text: clean };
}

export const toInput = (entry: AgendaEntry): AgendaItemInput => ({
  id: entry.id,
  kind: entry.kind,
  store_id: entry.store_id,
  text: entry.text,
  active: entry.active,
});

/** Mueve el elemento `from` a la posición `to` (arrastrar y soltar), sin mutar. */
export function reorder<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** «2 visitas · 1 pendiente · 1 entrega», o «Sin nada asignado». */
export function summarizeDay(day: AgendaDay): string {
  const visits = day.items.filter(item => item.kind === 'visit').length;
  const tasks = day.items.length - visits;
  const parts = [
    visits > 0 && plural(visits, 'visita', 'visitas'),
    tasks > 0 && plural(tasks, 'pendiente', 'pendientes'),
    day.deliveries.length > 0 && plural(day.deliveries.length, 'entrega', 'entregas'),
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Sin nada asignado';
}

/** Estado legible de una entrega: entregada, no entregada (con motivo) o pendiente. */
export function resultLabel(result: Pick<DeliveryResult, 'status' | 'reason' | 'partial'> | null | undefined): string {
  if (!result) return 'Pendiente';
  if (result.status === 'delivered') return result.partial ? 'Entrega parcial' : 'Entregada';
  return result.reason ? `No entregada: ${REASON_LABELS[result.reason] ?? 'otro motivo'}` : 'No entregada';
}

/** Cantidad en milésimas como texto: «3» o «2,5». */
export const milliText = (milli: number): string => {
  const whole = Math.trunc(milli / 1000);
  const rest = Math.abs(milli % 1000);
  return rest === 0 ? String(whole) : `${whole},${String(rest).padStart(3, '0').replace(/0+$/, '')}`;
};

/** Renglones que faltaron en una entrega parcial: «Faltó: 1 Arroz; 2,5 Aceite». Vacío si no es parcial. */
export function partialMissing(result: Pick<DeliveryResult, 'partial' | 'partial_items'> | null | undefined): string {
  if (!result?.partial || !result.partial_items) return '';
  const missing = result.partial_items
    .filter(line => line.delivered_milli < line.ordered_milli)
    .map(line => `${milliText(line.ordered_milli - line.delivered_milli)} ${line.name}`);
  return missing.length > 0 ? `Faltó: ${missing.join('; ')}` : '';
}

export const DAY_ROLE_LABELS: Record<string, string> = {
  seller: 'Vendedor', deliverer: 'Entregador', both: 'Ambos', '': 'Como siempre',
};

/** Rol que se ve en un día: el guardado o el de siempre (entregador si está vinculado a un entregador). */
export function effectiveDayRole(view: Pick<AgendaView, 'day_roles' | 'driver_id' | 'worker_id'>, weekday: number): DayRole {
  const stored = view.day_roles?.[String(weekday)];
  if (stored) return stored;
  return view.worker_id && view.driver_id != null ? 'deliverer' : 'seller';
}

/** Avisos de un día: el rol no cuadra con lo programado (solo avisa, nunca bloquea). */
export function dayRoleWarnings(
  view: Pick<AgendaView, 'day_roles' | 'driver_id' | 'worker_id'>,
  day: Pick<AgendaDay, 'weekday' | 'deliveries'>,
): string[] {
  const role = effectiveDayRole(view, day.weekday);
  const out: string[] = [];
  if ((role === 'deliverer' || role === 'both') && view.driver_id == null) out.push('Entregador sin vínculo');
  if (role === 'deliverer' && day.deliveries.length === 0) out.push('Entregador sin entregas programadas');
  if (role === 'seller' && day.deliveries.length > 0) {
    out.push(`Vendedor con ${day.deliveries.length} ${day.deliveries.length === 1 ? 'entrega' : 'entregas'}`);
  }
  return out;
}

export const resultTone = (result: Pick<DeliveryResult, 'status'> | null | undefined): 'ok' | 'bad' | 'wait' =>
  !result ? 'wait' : result.status === 'delivered' ? 'ok' : 'bad';

/** Fecha y hora cortas de un instante ISO, en la zona del equipo. */
export function resultMoment(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
