import type { AbcClass, ProfitabilityReport, ProfitRow } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import { formatAttributes, formatMoney } from './format';
import { formatQty } from './quantity';
import type { ReportCsv } from './reportExport';

export const CLASS_LABEL: Record<AbcClass, string> = {
  A: 'A · te dejan la mayor parte',
  B: 'B · aportan algo',
  C: 'C · aportan poco',
  None: 'Sin utilidad',
};

export const rowName = (row: ProfitRow): string => {
  const attributes = row.attributes ? formatAttributes(row.attributes) : '';
  return attributes ? `${row.product_name} (${attributes})` : row.product_name;
};

/** Lo que se le dice al dueño arriba del reporte. */
export function profitHeadline(report: ProfitabilityReport, decimals: number): string {
  if (report.rows.length === 0) return 'No hay ventas en este período.';
  const money = formatMoney(report.total_profit, undefined, decimals);
  const a = report.class_a;
  return `Ganaste ${money}. ${a} ${a === 1 ? 'producto te dejó' : 'productos te dejaron'} el 80 % de esa ganancia.`;
}

/** Texto de «qué hacer» para una fila. */
export function advice(row: ProfitRow): string | null {
  if (row.cost_drift_bps !== null && row.cost_drift_bps >= 300) return 'El costo subió: revisa el precio de venta';
  if (row.sells_much_earns_little) return 'Vende mucho y gana poco: prueba subir el precio';
  if (row.class === 'None' && row.costed_revenue > 0) return 'Se vende sin ganancia: sube el precio o deja de comprarlo';
  if (row.uncosted_units_milli > 0 && row.costed_revenue === 0) return 'Registra su costo para saber si te deja plata';
  return null;
}

export function profitabilityCsv(report: ProfitabilityReport, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  return {
    filename: `rentabilidad-${report.date_from}_${report.date_to}.csv`,
    headers: ['Producto', 'Categoría', 'Clase', 'Unidades', 'Ingreso', 'Utilidad', '% margen', 'Utilidad por unidad', '% de la utilidad', 'Costo de hoy', 'Costo promedio vendido', 'Cambio del costo', 'Unidades sin costo'],
    rows: report.rows.map(row => [
      rowName(row), row.category_name, row.class === 'None' ? '' : row.class, formatQty(row.units_milli), money(row.revenue), money(row.profit),
      row.margin_bps === null ? '' : formatCsvAmount(row.margin_bps, 2), row.profit_per_unit === null ? '' : money(row.profit_per_unit),
      formatCsvAmount(row.share_bps, 2), money(row.cost_now), row.avg_sold_cost === null ? '' : money(row.avg_sold_cost),
      row.cost_drift === null ? '' : money(row.cost_drift), formatQty(row.uncosted_units_milli),
    ]),
  };
}
