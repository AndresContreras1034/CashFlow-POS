import type { WorkdayExport, WorkerProfile } from '../types/workforce';
import { formatMoney } from './format';
import { formatCsvAmount, toCsv, type CsvCell } from './csv';
import type { RouteStore } from './routes';
import { storeLookup } from './dailySales';
import { cashAbonosOf, creditTotalOf, mergeByWorker } from './workday';
import { addDays, buildCoverage, dayKey, workdayDate } from './workdaySync';

/** Jornada tal como la entrega el panel, con su marca de «completa». */
export interface BoardWorkday { payload: WorkdayExport; complete: boolean; notSaved?: string[] }

export interface WeekInput {
  workers: WorkerProfile[];
  /** Jornadas de la semana pedida y de la anterior (completas o con ventas por resolver). */
  workdays: BoardWorkday[];
  /** Claves `trabajador|fecha`. */
  absences: string[];
  /** Hoy en Bogotá, según la base. */
  today: string;
  /** Lunes de la semana pedida. */
  weekStart: string;
  /** Tiendas de la ruta: con ellas se sabe cuáles no recibieron visita. */
  stores?: RouteStore[];
}

export interface WeekDay {
  date: string;
  /** Jornadas recibidas ese día (una por vendedor). */
  workdays: number;
  salesCount: number;
  /** Centésimas, solo ventas completadas. */
  total: number;
  /** Parte del total que quedó fiada. Cobrado = total − credit. */
  credit: number;
  visits: number;
  storesVisited: number;
  storesBought: number;
  absences: number;
  /** Jornadas con ventas por resolver: su total puede estar incompleto. */
  pending: number;
  /** Vendedores a los que se les esperaba jornada y no ha llegado. */
  missing: string[];
  isFuture: boolean;
  isToday: boolean;
}

export interface WeekTotals {
  workdays: number;
  salesCount: number;
  total: number;
  credit: number;
  /** Abonos de fiado en efectivo: se entregan además de lo cobrado. */
  abonos: number;
  visits: number;
  storesVisited: number;
  storesBought: number;
  absences: number;
  pending: number;
  missing: number;
}

export interface WorkerWeek {
  worker: WorkerProfile;
  workdays: number;
  salesCount: number;
  total: number;
  credit: number;
  abonos: number;
  visits: number;
}

export interface WeekReport {
  start: string;
  end: string;
  days: WeekDay[];
  totals: WeekTotals;
  workers: WorkerWeek[];
  /** Tiendas asignadas al alcance elegido que no tuvieron ninguna visita. */
  storesWithoutVisit: string[];
  /** La semana no ha terminado: las cifras crecen cada día. */
  inProgress: boolean;
  /** Hay jornadas sin importar o con ventas por resolver. */
  partial: boolean;
}

export interface WeekComparison {
  previous: WeekReport;
  difference: number;
  /** `null` si la semana anterior no vendió nada: un porcentaje no tendría sentido. */
  percent: number | null;
  /** La semana anterior también estaba incompleta: la comparación es aproximada. */
  previousPartial: boolean;
}

export interface WeeklyClose {
  current: WeekReport;
  comparison: WeekComparison;
  empty: boolean;
  notices: string[];
}

const noonOf = (date: string): Date => new Date(`${date}T12:00:00Z`);

/** Hoy en Bogotá, para cuando la base aún no ha respondido. */
export const bogotaToday = (now: Date = new Date()): string =>
  now.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

export const daysBetween = (from: string, to: string): number =>
  Math.round((noonOf(to).getTime() - noonOf(from).getTime()) / 86_400_000);

/** Lunes de la semana (lunes–domingo) a la que pertenece la fecha. */
export function mondayOf(date: string): string {
  const weekday = noonOf(date).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export const weekDates = (start: string): string[] => Array.from({ length: 7 }, (_, index) => addDays(start, index));
export const shiftWeek = (start: string, weeks: number): string => addDays(start, weeks * 7);

const shortDate = (date: string): string => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

export const weekdayName = (date: string): string => {
  const text = new Intl.DateTimeFormat('es-CO', { weekday: 'long', timeZone: 'UTC' }).format(noonOf(date));
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const weekLabel = (start: string): string => {
  const end = addDays(start, 6);
  return `${shortDate(start)}/${start.slice(0, 4)} al ${shortDate(end)}/${end.slice(0, 4)}`;
};

const emptyTotals = (): WeekTotals => ({
  workdays: 0, salesCount: 0, total: 0, credit: 0, abonos: 0, visits: 0, storesVisited: 0, storesBought: 0, absences: 0, pending: 0, missing: 0,
});

function buildWeek(input: WeekInput, start: string): WeekReport {
  const { workers, today } = input;
  const ids = new Set(workers.map(worker => worker.id));
  const dates = weekDates(start);
  const inScope = input.workdays.filter(item => ids.has(item.payload.worker.id));
  // Un mismo turno no se cuenta dos veces.
  const unique = [...new Map(inScope.map(item => [item.payload.shift.id, item])).values()];
  const incomplete = new Set(unique.filter(item => !item.complete).map(item => item.payload.shift.id));

  // Los días por importar salen de la misma regla que la cobertura de Recepción.
  const span = daysBetween(start, today) + 1;
  const coverage = span >= 1
    ? buildCoverage(workers, unique.map(item => item.payload), { receipts: {}, absences: input.absences }, today, Math.min(span, 400))
    : [];

  const days: WeekDay[] = dates.map(date => {
    const own = unique.filter(item => workdayDate(item.payload) === date);
    const merged = mergeByWorker(own.map(item => item.payload));
    const completed = merged.flatMap(workday => workday.sales.filter(sale => sale.status === 'completed'));
    const visitedStores = new Set<string>();
    const boughtStores = new Set<string>();
    let visits = 0;
    for (const workday of merged) {
      for (const visit of workday.visits) {
        visits += 1;
        const key = visit.customer_key ?? visit.customer_name?.trim().toLowerCase() ?? visit.id;
        visitedStores.add(key);
        if (workday.sales.some(sale => sale.status === 'completed' && sale.visit_id === visit.id)) boughtStores.add(key);
      }
    }
    return {
      date,
      workdays: merged.length,
      salesCount: completed.length,
      total: completed.reduce((sum, sale) => sum + sale.total, 0),
      credit: merged.reduce((sum, workday) => sum + creditTotalOf(workday), 0),
      visits,
      storesVisited: visitedStores.size,
      storesBought: boughtStores.size,
      absences: workers.filter(worker => input.absences.includes(dayKey(worker.id, date))).length,
      pending: own.filter(item => incomplete.has(item.payload.shift.id)).length,
      missing: coverage.filter(row => row.missing.includes(date)).map(row => row.worker.name),
      isFuture: date > today,
      isToday: date === today,
    };
  });

  const totals = days.reduce<WeekTotals>((sum, day) => ({
    workdays: sum.workdays + day.workdays,
    salesCount: sum.salesCount + day.salesCount,
    total: sum.total + day.total,
    credit: sum.credit + day.credit,
    visits: sum.visits + day.visits,
    storesVisited: sum.storesVisited + day.storesVisited,
    storesBought: sum.storesBought + day.storesBought,
    absences: sum.absences + day.absences,
    pending: sum.pending + day.pending,
    missing: sum.missing + day.missing.length,
    abonos: 0,
  }), emptyTotals());

  const weekWorkdays = unique.filter(item => dates.includes(workdayDate(item.payload)));
  totals.abonos = weekWorkdays.reduce((sum, item) => sum + cashAbonosOf(item.payload), 0);

  const perWorker: WorkerWeek[] = workers.map(worker => {
    const own = weekWorkdays.filter(item => item.payload.worker.id === worker.id).map(item => item.payload);
    const sales = own.flatMap(workday => workday.sales.filter(sale => sale.status === 'completed'));
    return {
      worker,
      workdays: own.length,
      salesCount: sales.length,
      total: sales.reduce((sum, sale) => sum + sale.total, 0),
      credit: own.reduce((sum, workday) => sum + creditTotalOf(workday), 0),
      abonos: own.reduce((sum, workday) => sum + cashAbonosOf(workday), 0),
      visits: mergeByWorker(own).reduce((sum, workday) => sum + workday.visits.length, 0),
    };
  });

  let storesWithoutVisit: string[] = [];
  if (input.stores) {
    const assigned = input.stores.filter(store => store.workerId !== null && ids.has(store.workerId));
    const lookup = storeLookup(assigned);
    const seen = new Set(weekWorkdays.flatMap(item => item.payload.visits)
      .map(visit => lookup(visit.customer_name)).filter((id): id is string => id !== undefined));
    storesWithoutVisit = assigned.filter(store => !seen.has(store.id)).map(store => store.name);
  }

  const end = addDays(start, 6);
  return {
    start,
    end,
    days,
    totals,
    workers: perWorker,
    storesWithoutVisit,
    inProgress: today <= end && today >= start,
    partial: totals.pending > 0 || totals.missing > 0,
  };
}

export function buildWeeklyClose(input: WeekInput): WeeklyClose {
  const current = buildWeek(input, input.weekStart);
  const previous = buildWeek({ ...input, stores: undefined }, shiftWeek(input.weekStart, -1));
  const difference = current.totals.total - previous.totals.total;
  const comparison: WeekComparison = {
    previous,
    difference,
    percent: previous.totals.total > 0 ? Math.round((difference / previous.totals.total) * 1000) / 10 : null,
    previousPartial: previous.partial && previous.totals.workdays > 0,
  };

  const notices: string[] = [];
  const { totals } = current;
  // Lo rechazado en firme sí se cobró (va en las cifras), pero no está en Ventas ni en el inventario.
  const inWeek = weekDates(input.weekStart);
  const ids = new Set(input.workers.map(worker => worker.id));
  const lost = input.workdays
    .filter(item => ids.has(item.payload.worker.id) && inWeek.includes(workdayDate(item.payload)))
    .flatMap(item => item.payload.sales.filter(sale => sale.status === 'completed' && item.notSaved?.includes(sale.id)));
  if (lost.length > 0) {
    const money = formatMoney(lost.reduce((sum, sale) => sum + sale.total, 0));
    notices.push(`${lost.length} ${lost.length === 1 ? 'venta fue rechazada' : 'ventas fueron rechazadas'} (${money}): cuenta en este cierre, pero no está en Ventas ni en el inventario. Revísala en Recepción.`);
  }
  if (totals.pending > 0) {
    notices.push(`${totals.pending} ${totals.pending === 1 ? 'jornada tiene' : 'jornadas tienen'} ventas por resolver: el total de la semana puede estar incompleto.`);
  }
  const missingDays = current.days.filter(day => day.missing.length > 0);
  if (totals.missing > 0) {
    const detail = missingDays.map(day => `${shortDate(day.date)}: ${day.missing.join(', ')}`).join('; ');
    notices.push(`Faltan ${totals.missing} ${totals.missing === 1 ? 'jornada' : 'jornadas'} por importar (${detail}). La cifra es parcial.`);
  }
  if (current.inProgress) notices.push('La semana sigue en curso: las cifras llegan hasta hoy y todavía no son finales.');
  if (comparison.previousPartial) {
    notices.push('La semana anterior también tiene jornadas pendientes o sin importar: la comparación es aproximada.');
  }
  return { current, comparison, empty: totals.workdays === 0 && totals.absences === 0, notices };
}

/** Texto de la variación para la tabla y los archivos. */
export function describeChange(comparison: WeekComparison): string {
  if (comparison.percent === null) return comparison.previous.totals.workdays === 0 ? 'Sin semana anterior para comparar' : 'La semana anterior no tuvo ventas';
  const sign = comparison.percent > 0 ? '+' : '';
  return `${sign}${comparison.percent.toLocaleString('es-CO')} %`;
}

export const WEEKLY_HEADERS = [
  'Fecha', 'Día', 'Ventas (cant.)', 'Total ventas', 'Cobrado', 'Fiado', 'Visitas', 'Tiendas visitadas', 'Tiendas con compra',
  'Ausencias', 'Jornadas pendientes', 'Jornadas sin importar', 'Estado',
];

const dayState = (day: WeekDay): string => {
  if (day.isFuture) return 'Por venir';
  if (day.missing.length > 0) return 'Falta importar';
  if (day.pending > 0) return 'Pendiente';
  if (day.absences > 0 && day.workdays === 0) return 'Ausencia';
  if (day.workdays === 0) return 'Sin jornada';
  return day.isToday ? 'En curso' : 'Completo';
};

export const dayStateLabel = dayState;

export interface WeeklyCsv { filename: string; headers: string[]; rows: CsvCell[][] }

export function weeklyCsvReport(close: WeeklyClose, scopeName: string, decimals: number): WeeklyCsv {
  const { current, comparison } = close;
  const money = (value: number) => formatCsvAmount(value, decimals);
  const rows: CsvCell[][] = current.days.map(day => [
    day.date, weekdayName(day.date), day.salesCount, money(day.total), money(day.total - day.credit), money(day.credit),
    day.visits, day.storesVisited, day.storesBought, day.absences, day.pending, day.missing.length, dayState(day),
  ]);
  const t = current.totals;
  rows.push(['Total semana', '', t.salesCount, money(t.total), money(t.total - t.credit), money(t.credit), t.visits, t.storesVisited,
    t.storesBought, t.absences, t.pending, t.missing, close.notices.length > 0 ? 'Parcial' : 'Final']);
  const p = comparison.previous.totals;
  rows.push([`Semana anterior (${weekLabel(comparison.previous.start)})`, '', p.salesCount, money(p.total), money(p.total - p.credit), money(p.credit), p.visits, p.storesVisited, p.storesBought, p.absences, p.pending, p.missing, '']);
  rows.push(['Diferencia de ventas', '', '', money(comparison.difference), '', '', '', '', '', '', '', '', describeChange(comparison)]);
  if (t.abonos > 0) {
    rows.push(['Abonos de fiado en efectivo', '', '', '', money(t.abonos), '', '', '', '', '', '', '', `Debe recibir ${money(t.total - t.credit + t.abonos)}`]);
  }
  if (current.workers.length > 1) {
    for (const item of current.workers) {
      rows.push([`Vendedor: ${item.worker.name}`, '', item.salesCount, money(item.total), money(item.total - item.credit), money(item.credit), item.visits, '', '', '', '', '', `${item.workdays} jornadas`]);
    }
  }
  if (current.storesWithoutVisit.length > 0) {
    rows.push([`Tiendas sin visita (${current.storesWithoutVisit.length})`, current.storesWithoutVisit.join(' / '), '', '', '', '', '', '', '', '', '', '', '']);
  }
  for (const notice of close.notices) rows.push(['Aviso', notice, '', '', '', '', '', '', '', '', '', '', '']);
  const slug = scopeName.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'equipo';
  return { filename: `cierre-semanal-${current.start}-${slug}.csv`, headers: WEEKLY_HEADERS, rows };
}

export const weeklyCsv = (close: WeeklyClose, scopeName: string, decimals: number): string => {
  const report = weeklyCsvReport(close, scopeName, decimals);
  return toCsv(report.headers, report.rows);
};
