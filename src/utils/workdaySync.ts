import type { WorkerProfile, WorkdayExport } from '../types/workforce';
import type { ImportFile } from './workday';

export interface Receipt { receivedOn: string; fileName: string }
export interface SyncState {
  /** Jornadas recibidas, tal como están en la base. */
  imported: WorkdayExport[];
  /** Jornadas recibidas con alguna venta por reintentar: siguen pendientes, pero sus ventas se muestran. */
  partial?: WorkdayExport[];
  receipts: Record<string, Receipt>;
  /** Claves `trabajador|fecha` de días marcados como no laborados. */
  absences: string[];
  /** Fecha de hoy en Bogotá, según la base. */
  today: string;
}

export const EMPTY_SYNC_STATE: SyncState = { imported: [], receipts: {}, absences: [], today: '' };

export const workdayDate = (workday: WorkdayExport): string => workday.shift.opened_at.slice(0, 10);
export const dayKey = (workerId: string, date: string): string => `${workerId}|${date}`;

export function addDays(date: string, amount: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

const isSunday = (date: string): boolean => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;

/** Permite que un solo archivo traiga varios días: una lista o `{ "workdays": [...] }`. */
export function expandBundles(files: ImportFile[]): ImportFile[] {
  return files.flatMap(file => {
    const raw = file.raw as { workdays?: unknown } | null | undefined;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.workdays) ? raw.workdays : null;
    if (!list || list.length === 0) return [file];
    return list.map((item: unknown, index: number) => ({
      fileName: `${file.fileName} (${index + 1}/${list.length})`,
      raw: item,
    }));
  });
}

export type DayStatus = 'on_time' | 'late' | 'missing' | 'excused' | 'off' | 'today';
export interface DayCell { date: string; status: DayStatus; workdays: WorkdayExport[] }
export interface CoverageRow { worker: WorkerProfile; cells: DayCell[]; missing: string[] }

export function buildCoverage(
  workers: WorkerProfile[],
  workdays: WorkdayExport[],
  state: Pick<SyncState, 'receipts' | 'absences'>,
  today: string,
  length = 10,
): CoverageRow[] {
  // Cada uno cuenta desde que entró (o desde su primera jornada, si es anterior).
  const startOf = (worker: WorkerProfile): string | null => {
    if (!worker.since) return null;
    const first = workdays.filter(item => item.worker.id === worker.id).map(workdayDate).sort()[0];
    return first && first < worker.since ? first : worker.since;
  };
  const starts = workers.map(startOf);
  const earliest = starts.length > 0 && starts.every(start => start !== null)
    ? [...starts as string[]].sort()[0]
    : null;
  const dates = Array.from({ length }, (_, index) => addDays(today, index - length + 1))
    // No se muestran días anteriores a la primera persona del equipo.
    .filter(date => date === today || earliest === null || date >= earliest);
  return workers.map((worker, position) => {
    const cells = dates.map((date): DayCell => {
      const own = workdays.filter(item => item.worker.id === worker.id && workdayDate(item) === date);
      let status: DayStatus;
      if (own.length > 0) {
        // Se considera tarde si llegó después del día siguiente a la jornada.
        const late = own.some(item => {
          const receipt = state.receipts[item.shift.id];
          return receipt !== undefined && receipt.receivedOn > addDays(date, 1);
        });
        status = late ? 'late' : 'on_time';
      } else if (state.absences.includes(dayKey(worker.id, date))) status = 'excused';
      else if (date === today) status = 'today';
      else status = isSunday(date) || date < (starts[position] ?? '') ? 'off' : 'missing';
      return { date, status, workdays: own };
    });
    return { worker, cells, missing: cells.filter(cell => cell.status === 'missing').map(cell => cell.date) };
  });
}
