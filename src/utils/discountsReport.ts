import type { DiscountsReport } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import { formatMoney } from './format';
import type { ReportCsv } from './reportExport';

export const discountsHeadline = (report: DiscountsReport, decimals: number): string => {
  if (report.total_subtotal <= 0 && report.courtesy_count === 0) return 'No hay ventas en este período.';
  const money = (value: number) => formatMoney(value, undefined, decimals);
  const discount = `Rebajaste ${money(report.total_discount)} en descuentos`;
  const courtesy = report.courtesy_count > 0
    ? ` y regalaste ${report.courtesy_count} ${report.courtesy_count === 1 ? 'venta' : 'ventas'} por ${money(report.courtesy_value)} (te costaron ${money(report.courtesy_cost)}).`
    : '.';
  return `${discount}${courtesy}`;
};

export const highSellers = (report: DiscountsReport): string[] =>
  report.rows.filter(row => row.high).map(row => `${row.worker_name} da descuentos muy por encima del resto del equipo: conviene conversarlo.`);

export function discountsCsv(report: DiscountsReport, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  return {
    filename: `descuentos-y-cortesias-${report.date_from}_${report.date_to}.csv`,
    headers: ['Vendedor', 'Tiquetes', 'Venta sin descuento', 'Descuentos', '% descuento', 'Cortesías', 'Valor regalado'],
    rows: report.rows.map(row => [
      row.worker_name, row.tickets, money(row.subtotal), money(row.discount),
      row.discount_bps === null ? '' : formatCsvAmount(row.discount_bps, 2), row.courtesy_count, money(row.courtesy_value),
    ]),
  };
}
