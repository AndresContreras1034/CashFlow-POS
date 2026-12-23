/** Hora de llegada y de salida de cada tienda, marcadas por el vendedor. */
import type { NoSaleReason, VisitOutcome } from '../types/workforce';
import { readStored, writeStored } from './mobileStorage';

export interface VisitTiming {
  storeId: string;
  arrivedAt: string;
  departedAt: string | null;
  /** Cómo quedó la visita al salir. */
  outcome: VisitOutcome;
  noSaleReason: NoSaleReason | null;
  /** La salida ya va en una jornada cerrada. */
  sent: boolean;
}

const KEY = 'cashflow.mobile.visits';
/** Lo enviado se conserva poco; lo que falta por enviar, siempre. */
const KEEP_SENT_MS = 3 * 86_400_000;

export const readVisits = (): VisitTiming[] => {
  const stored = readStored<VisitTiming[]>(KEY);
  return Array.isArray(stored) ? stored : [];
};

const save = (visits: VisitTiming[], now: Date) => writeStored(KEY, visits.filter(visit =>
  !visit.sent || now.getTime() - Date.parse(visit.arrivedAt) < KEEP_SENT_MS));

export const openVisit = (storeId: string, visits = readVisits()): VisitTiming | null =>
  visits.find(visit => visit.storeId === storeId && !visit.departedAt) ?? null;

/** Más de esto sin marcar la salida es un olvido: la hora de hoy ya no sirve. */
const STILL_THERE_MS = 12 * 3_600_000;
const recent = (visit: VisitTiming, now: Date) => now.getTime() - Date.parse(visit.arrivedAt) < STILL_THERE_MS;

/** La visita abierta más reciente. */
export const currentVisit = (now = new Date()): VisitTiming | null =>
  [...readVisits()].reverse().find(visit => !visit.departedAt && recent(visit, now)) ?? null;

/**
 * Al escoger la tienda. Volver a escogerla conserva la hora; una anterior sin salida
 * marcada se queda así, porque no se sabe cuándo se fue.
 */
export function arrive(storeId: string, now = new Date()): void {
  const visits = readVisits();
  const open = openVisit(storeId, visits);
  const sameDay = open && recent(open, now);
  const others = visits.filter(visit => visit.departedAt);
  const next = sameDay ? open : {
    storeId, arrivedAt: now.toISOString(), departedAt: null,
    outcome: 'no_sale' as const, noSaleReason: 'other' as const, sent: false,
  };
  // Las abiertas de otras tiendas van antes: la actual es siempre la última.
  save([...others, ...visits.filter(visit => !visit.departedAt && visit.storeId !== storeId && recent(visit, now)), next], now);
}

export function depart(
  storeId: string, result: Pick<VisitTiming, 'outcome' | 'noSaleReason'>, now = new Date(),
): void {
  save(readVisits().map(visit => visit.storeId === storeId && !visit.departedAt
    ? { ...visit, ...result, departedAt: now.toISOString() }
    : visit), now);
}

/**
 * Corrige el motivo de «sin venta» de una visita ya cerrada (chips tras «Ya salí»). Solo si sigue sin enviar
 * y quedó sin venta: no cambia el formato de la jornada, solo el valor que ya viajaba en `noSaleReason`.
 */
export function setNoSaleReason(storeId: string, arrivedAt: string, reason: NoSaleReason, now = new Date()): boolean {
  let changed = false;
  const next = readVisits().map(visit => {
    if (visit.storeId !== storeId || visit.arrivedAt !== arrivedAt || !visit.departedAt || visit.sent || visit.outcome !== 'no_sale') return visit;
    changed = true;
    return { ...visit, noSaleReason: reason };
  });
  if (changed) save(next, now);
  return changed;
}

/** Tiendas de las que ya se salió hoy (aunque sin venta): «siguiente negocio» no vuelve a ellas. */
export const departedStoreIds = (day: string, dayOf: (iso: string) => string, visits = readVisits()): Set<string> =>
  new Set(visits.filter(visit => visit.departedAt && dayOf(visit.arrivedAt) === day).map(visit => visit.storeId));

export const pendingDepartures = (visits = readVisits()): VisitTiming[] =>
  visits.filter(visit => visit.departedAt && !visit.sent);

export function markDeparturesSent(sent: VisitTiming[], now = new Date()): void {
  const keys = new Set(sent.map(visit => `${visit.storeId}|${visit.arrivedAt}`));
  save(readVisits().map(visit => keys.has(`${visit.storeId}|${visit.arrivedAt}`) && visit.departedAt
    ? { ...visit, sent: true } : visit), now);
}
