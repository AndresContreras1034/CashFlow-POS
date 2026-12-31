/**
 * Envío agrupado (R-04): antes cada venta sellaba y mandaba su propia jornada. Ahora se espera `SEND_DEBOUNCE_MS` tras la
 * ÚLTIMA venta o evento antes de sellar y encolar (una jornada junta lo de varias ventas). Sale de inmediato al pasar a
 * segundo plano, con «Enviar ya» y en una sincronización pedida a mano. Lo vendido sigue guardado y publicado «en vivo»
 * mientras tanto; nada se pierde si la app se cierra (al abrir se sella lo que quedó).
 * Aquí solo vive el reloj de la espera y los textos; el envío está en `driveSync.service.ts`.
 */

/** Espera tras la última venta/evento antes de sellar y encolar. */
export const SEND_DEBOUNCE_MS = 120_000;

/** Tope: aunque el vendedor no pare de vender, lo pendiente sale a más tardar 5 min después de la primera venta sin enviar. */
export const SEND_MAX_HOLD_MS = 300_000;

/** Cambió la espera (hubo actividad o se envió): la pantalla se vuelve a dibujar. */
export const SEND_SCHEDULE_CHANGED = 'cashflow:sendschedule';

let lastActivityAt: number | null = null;
let firstActivityAt: number | null = null;

const emit = (): void => { globalThis.dispatchEvent?.(new Event(SEND_SCHEDULE_CHANGED)); };

/** Hubo una venta o un evento: la espera empieza de nuevo. */
export function noteActivity(now: number = Date.now()): void {
  lastActivityAt = now;
  if (firstActivityAt === null) firstActivityAt = now;
  emit();
}

/** Ya se selló lo que había hasta `upTo` (una actividad posterior a ese momento sigue esperando). */
export function clearActivity(upTo: number = Date.now()): void {
  if (lastActivityAt !== null && lastActivityAt <= upTo) {
    lastActivityAt = null;
    firstActivityAt = null;
    emit();
  } else if (lastActivityAt !== null) {
    // Hubo actividad mientras se sellaba: esa venta empieza su propia espera.
    firstActivityAt = lastActivityAt;
    emit();
  }
}

/** Cuándo se podrá sellar; null si no hay nada esperando. */
export const sealDueAt = (): number | null => (lastActivityAt === null || firstActivityAt === null
  ? null
  : Math.min(lastActivityAt + SEND_DEBOUNCE_MS, firstActivityAt + SEND_MAX_HOLD_MS));

/** ¿Todavía hay que esperar antes de sellar? */
export const isHeld = (now: number = Date.now()): boolean => {
  const due = sealDueAt();
  return due !== null && now < due;
};

/** Solo para las pruebas. */
export const resetSendSchedule = (): void => { lastActivityAt = null; firstActivityAt = null; };

const clock = (time: number): string =>
  new Date(time).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Bogota' });

export interface PendingCounts { sales: number; reports?: number; returnReports?: number; deliveryResults?: number; payments?: number; edits?: number }

/** Texto para el vendedor: cuántas ventas hay por enviar y cuándo saldrán. null si no hay nada por enviar. */
export function sendWaitText(pending: PendingCounts, now: number = Date.now()): string | null {
  const others = (pending.reports ?? 0) + (pending.returnReports ?? 0) + (pending.deliveryResults ?? 0)
    + (pending.payments ?? 0) + (pending.edits ?? 0);
  if (pending.sales <= 0 && others <= 0) return null;
  const parts: string[] = [];
  if (pending.sales > 0) parts.push(`${pending.sales} ${pending.sales === 1 ? 'venta' : 'ventas'}`);
  if (others > 0) parts.push(`${others} ${others === 1 ? 'registro' : 'registros'}`);
  const what = `${parts.join(' y ')} por enviar`;
  const due = sealDueAt();
  if (due !== null && due > now) {
    const seconds = Math.ceil((due - now) / 1000);
    const left = seconds > 60 ? `${Math.ceil(seconds / 60)} min` : 'menos de 1 min';
    return `${what}. Saldrán en ${left} (a las ${clock(due)}), después de tu última venta; o toca «Enviar ya».`;
  }
  return `${what}. Salen en el próximo envío automático (menos de 1 minuto); o toca «Enviar ya».`;
}
