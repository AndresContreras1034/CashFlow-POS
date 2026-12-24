import type { SellerPerformance, SellerRow } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import { formatMoney } from './format';
import type { ReportCsv } from './reportExport';

export const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'] as const;

/** Las personas con vendedor (la fila «Sin vendedor (PC)» no se compara con ellas). */
export const namedSellers = (rows: readonly SellerRow[]): SellerRow[] => rows.filter(row => row.worker_id !== '');

type Metric = 'return_rate_bps' | 'credit_bps' | 'discount_bps';
const METRIC_TEXT: Record<Metric, string> = {
  return_rate_bps: 'devuelve',
  credit_bps: 'fía',
  discount_bps: 'descuenta',
};

/**
 * Frases sencillas para conversar con cada persona: solo cuando alguien está claramente por encima
 * del promedio de los demás (al menos el doble y 2 puntos más) y hay al menos 2 vendedores.
 */
export function sellerInsights(rows: readonly SellerRow[]): string[] {
  const people = namedSellers(rows).filter(row => row.sales > 0);
  if (people.length < 2) return [];
  const messages: string[] = [];
  (Object.keys(METRIC_TEXT) as Metric[]).forEach(metric => {
    people.forEach(person => {
      const own = person[metric];
      if (own === null) return;
      const others = people.filter(other => other.worker_id !== person.worker_id && other[metric] !== null);
      if (others.length === 0) return;
      const average = others.reduce((sum, other) => sum + (other[metric] ?? 0), 0) / others.length;
      if (own >= 200 && own >= average * 2 && own - average >= 200) {
        const times = average > 0 ? ` (${(own / average).toFixed(1).replace('.', ',')} veces más que el resto)` : '';
        messages.push(`${person.worker_name} ${METRIC_TEXT[metric]} más que los demás: ${(own / 100).toFixed(1).replace('.', ',')} % de sus ventas${times}.`);
      }
    });
  });
  people.forEach(person => {
    if (person.cash_difference < 0) {
      messages.push(`${person.worker_name} tiene faltantes de caja en el período.`);
    }
  });
  return messages;
}

/** Índice del peor valor de una columna entre las personas (para resaltarlo), o null si no hay comparación. */
export function worstIndex(rows: readonly SellerRow[], pick: (row: SellerRow) => number | null, higherIsWorse: boolean): number | null {
  let worst: number | null = null;
  let compared = 0;
  rows.forEach((row, index) => {
    const value = row.worker_id === '' ? null : pick(row);
    if (value === null) return;
    compared += 1;
    if (worst === null) { worst = index; return; }
    const current = pick(rows[worst]) ?? 0;
    if (higherIsWorse ? value > current : value < current) worst = index;
  });
  return compared >= 2 ? worst : null;
}

export function sellersCsv(report: SellerPerformance, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  const pct = (bps: number | null) => (bps === null ? '' : formatCsvAmount(bps, 2));
  return {
    filename: `rendimiento-vendedores-${report.date_from}_${report.date_to}.csv`,
    headers: ['Vendedor', 'Ventas', 'Tiquetes', 'Ticket promedio', 'Devoluciones', 'Ventas netas', '% devuelto', 'Fiado', '% fiado', 'Descuentos', '% descuento', 'Visitas', 'Visitas con venta', '% efectividad', 'Diferencia de caja', 'Días con ventas'],
    rows: report.sellers.map(row => [
      row.worker_name, money(row.sales), row.tickets, money(row.average_ticket), money(row.returns), money(row.net_sales),
      pct(row.return_rate_bps), money(row.credit), pct(row.credit_bps), money(row.discounts), pct(row.discount_bps),
      row.visits, row.visits_invoiced, pct(row.effectiveness_bps), money(row.cash_difference),
      row.worker_id === '' ? '' : row.days_with_sales,
    ]),
  };
}

export const moneyText = (value: number, decimals: number): string => formatMoney(value, undefined, decimals);
