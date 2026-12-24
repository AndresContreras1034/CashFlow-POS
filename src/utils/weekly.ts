import type { WeeklyComparison } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import type { ReportCsv } from './reportExport';

const points = (bps: number): string => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(Math.abs(bps) / 100);

/** «8 % abajo de la semana pasada» / «3 % arriba de hace un año» / «sin dato para comparar». */
export function compareText(bps: number | null, base: string): string {
  if (bps === null) return `sin datos de ${base} para comparar`;
  if (bps === 0) return `igual que ${base}`;
  return `${points(bps)} % ${bps > 0 ? 'arriba' : 'abajo'} de ${base}`;
}

export const weeklySentence = (report: WeeklyComparison): string =>
  `Vas ${compareText(report.vs_last_week_bps, 'la semana pasada')} y ${compareText(report.vs_year_ago_bps, 'hace un año')} (mismos días).`;

export const WEEKDAY_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] as const;

/** Altura relativa (0–100) de cada barra respecto a la mayor de las 8 semanas o su equivalente del año anterior. */
export function barHeights(report: WeeklyComparison): Array<{ current: number; yearAgo: number }> {
  const max = Math.max(1, ...report.weeks.flatMap(week => [week.current.sales, week.year_ago.sales]));
  return report.weeks.map(week => ({
    current: Math.round((week.current.sales * 100) / max),
    yearAgo: Math.round((week.year_ago.sales * 100) / max),
  }));
}

export function weeklyCsv(report: WeeklyComparison, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  return {
    filename: `semana-a-semana-${report.today}.csv`,
    headers: ['Semana desde', 'Días', 'Ventas', 'Tiquetes', 'Utilidad', 'Fiado', 'Ventas hace un año', 'Tiquetes hace un año'],
    rows: report.weeks.map(week => [
      week.week_start, week.days, money(week.current.sales), week.current.tickets, money(week.current.profit), money(week.current.credit),
      money(week.year_ago.sales), week.year_ago.tickets,
    ]),
  };
}
