/** Resumen persistente de lo que la recepción automática trajo (ADM-10). Lógica pura, sin Tauri. */

export interface ReceptionEntry {
  /** Clave de idempotencia: `device_id|export_id` (la misma jornada nunca se cuenta dos veces). */
  key: string;
  workerName: string;
  /** Día de la jornada (YYYY-MM-DD). */
  date: string;
  imported: number;
  /** Ventas que quedaron «por resolver» (rechazadas reintentables). */
  unresolved: number;
  /** Alertas de precio, unidades y abonos: quedan a la vista hasta «Entendido». */
  notes?: string[];
  /** Cuándo se trajo a este equipo (ms). */
  receivedAt?: number;
}

export const RECEPTION_STORAGE_KEY = 'cashflow-reception-summary';
export const RECEPTION_MAX_ENTRIES = 20;

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

/** «mar 16» a partir de YYYY-MM-DD (sin zona horaria: se calcula en UTC al mediodía). */
export function shortDayLabel(date: string): string {
  const at = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return date;
  return `${WEEKDAYS[at.getUTCDay()]} ${Number(date.slice(8, 10))}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** «Carla · mar 16: 41 ventas, 2 por resolver». */
export function receptionLine(entry: ReceptionEntry): string {
  const sales = plural(entry.imported, 'venta', 'ventas');
  const open = entry.unresolved > 0 ? `, ${entry.unresolved} por resolver` : '';
  return `${entry.workerName} · ${shortDayLabel(entry.date)}: ${sales}${open}`;
}

/** Suma lo nuevo a lo acumulado: misma clave reemplaza (no duplica), lo más reciente primero, tope fijo. */
export function mergeReception(current: ReceptionEntry[], incoming: ReceptionEntry[]): ReceptionEntry[] {
  if (incoming.length === 0) return current;
  const keys = new Set(incoming.map(item => item.key));
  return [...incoming, ...current.filter(item => !keys.has(item.key))].slice(0, RECEPTION_MAX_ENTRIES);
}

const STAYS_MS = 24 * 60 * 60 * 1000;

/** El aviso se retira solo al día siguiente; lo que quedó por resolver espera a «Entendido». */
export function freshReception(entries: ReceptionEntry[], now = Date.now()): ReceptionEntry[] {
  return entries.filter(item => item.unresolved > 0 || now - (item.receivedAt ?? 0) < STAYS_MS);
}

export function totalsOf(entries: ReceptionEntry[]): { imported: number; unresolved: number } {
  return entries.reduce((sum, item) => ({ imported: sum.imported + item.imported, unresolved: sum.unresolved + item.unresolved }), { imported: 0, unresolved: 0 });
}

export function parseReception(raw: string | null): ReceptionEntry[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ReceptionEntry => (
      typeof item === 'object' && item !== null
      && typeof (item as ReceptionEntry).key === 'string' && typeof (item as ReceptionEntry).workerName === 'string'
      && typeof (item as ReceptionEntry).date === 'string' && Number.isFinite((item as ReceptionEntry).imported)
      && Number.isFinite((item as ReceptionEntry).unresolved)
    )).slice(0, RECEPTION_MAX_ENTRIES);
  } catch {
    return [];
  }
}

export const RECEPTION_PAGE = 20;

/** Registro de recepción: filtro por vendedor y los primeros `limit` (lo más reciente va primero). */
export function pageLog<T extends { workday: { worker: { id: string } } }>(log: T[], workerId: string | null, limit: number): { rows: T[]; total: number } {
  const filtered = workerId ? log.filter(item => item.workday.worker.id === workerId) : log;
  return { rows: filtered.slice(0, limit), total: filtered.length };
}
