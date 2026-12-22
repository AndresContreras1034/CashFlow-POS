/** Semana de lunes a domingo del vendedor, calculada con días de Colombia («AAAA-MM-DD»). */

const parse = (day: string): Date => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
};
const format = (date: Date): string => date.toISOString().slice(0, 10);

export const addDays = (day: string, days: number): string => {
  const date = parse(day);
  date.setUTCDate(date.getUTCDate() + days);
  return format(date);
};

/** Lunes de la semana que contiene el día. */
export function weekStart(day: string): string {
  const weekday = parse(day).getUTCDay(); // 0 = domingo
  return addDays(day, -((weekday + 6) % 7));
}

export const weekDays = (start: string): string[] => Array.from({ length: 7 }, (_, index) => addDays(start, index));

const WEEKDAYS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export const weekdayLabel = (day: string): string => WEEKDAYS[(parse(day).getUTCDay() + 6) % 7];
export const dayNumber = (day: string): number => parse(day).getUTCDate();

/** «21 – 27 dic 2026», «28 dic – 3 ene 2027» o «29 dic 2026 – 4 ene 2027». */
export function weekTitle(start: string): string {
  const end = addDays(start, 6);
  const a = parse(start);
  const b = parse(end);
  const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
  const sameMonth = sameYear && a.getUTCMonth() === b.getUTCMonth();
  const left = sameMonth ? `${a.getUTCDate()}` : `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]}${sameYear ? '' : ` ${a.getUTCFullYear()}`}`;
  return `${left} – ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`;
}

export interface DayStoreSales { day: string; storeId: string | null; sales: number; total: number; unsent: number }
export interface VisitMark { day: string; storeId: string }

export interface WeekDay {
  day: string;
  sales: number;
  total: number;
  /** Tiendas con venta o con informe de visita ese día. */
  visits: number;
  /** Tiendas con venta completada. */
  storesWithSale: number;
}

export interface WeekSummary {
  start: string;
  days: WeekDay[];
  sales: number;
  total: number;
  visits: number;
  storesWithSale: number;
  unsent: number;
}

/** Agrupa las ventas y las visitas por cada día de la semana que empieza en `start`. */
export function summarizeWeek(start: string, sales: DayStoreSales[], visits: VisitMark[]): WeekSummary {
  const days = weekDays(start).map((day): WeekDay => {
    const rows = sales.filter(row => row.day === day);
    const stores = new Set<string>();
    for (const row of rows) if (row.storeId) stores.add(row.storeId);
    const visited = new Set(stores);
    for (const mark of visits) if (mark.day === day) visited.add(mark.storeId);
    return {
      day,
      sales: rows.reduce((sum, row) => sum + row.sales, 0),
      total: rows.reduce((sum, row) => sum + row.total, 0),
      visits: visited.size,
      storesWithSale: stores.size,
    };
  });
  const inWeek = sales.filter(row => days.some(item => item.day === row.day));
  return {
    start,
    days,
    sales: days.reduce((sum, item) => sum + item.sales, 0),
    total: days.reduce((sum, item) => sum + item.total, 0),
    visits: days.reduce((sum, item) => sum + item.visits, 0),
    storesWithSale: days.reduce((sum, item) => sum + item.storesWithSale, 0),
    unsent: inWeek.reduce((sum, row) => sum + row.unsent, 0),
  };
}

export interface WeekComparison {
  /** null si la semana anterior no tiene ventas: no se inventa un porcentaje. */
  percent: number | null;
  difference: number;
  hasPrevious: boolean;
}

export function compareWeeks(current: WeekSummary, previous: WeekSummary): WeekComparison {
  const hasPrevious = previous.sales > 0 && previous.total > 0;
  return {
    hasPrevious,
    difference: current.total - previous.total,
    percent: hasPrevious ? Math.round(((current.total - previous.total) / previous.total) * 100) : null,
  };
}
