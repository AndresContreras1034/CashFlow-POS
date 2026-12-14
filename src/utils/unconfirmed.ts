import type { WorkdayExport } from '../types/workforce';

/** Días sin que el PC confirme una jornada antes de avisar. */
export const STALE_DAYS = 3;

/** Jornadas cerradas hace 3 días o más que el último inventario del PC no incluye. */
export function staleWorkdays(unconfirmed: WorkdayExport[], now = new Date()): WorkdayExport[] {
  const limit = now.getTime() - STALE_DAYS * 24 * 60 * 60 * 1000;
  return unconfirmed.filter(workday => new Date(workday.shift.closed_at ?? workday.exported_at).getTime() <= limit);
}

export const staleWarning = (count: number): string =>
  `Tienes ${count} jornada(s) sin confirmar desde hace ${STALE_DAYS} días o más. `
  + 'Envíalas otra vez; si ya las enviaste, pide un inventario nuevo al administrador.';
