import type { ReturnsReport } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import { formatAttributes, formatMoney } from './format';
import { formatQty } from './quantity';
import type { ReportCsv } from './reportExport';

/** Motivos en palabras del negocio, con a quién apuntan. */
export const REASON_INFO: Record<string, { label: string; hint: string }> = {
  damaged: { label: 'Dañado', hint: 'Revisa el empaque o reclama al proveedor' },
  expired: { label: 'Vencido', hint: 'Pide fechas más largas o rota mejor el inventario' },
  order_error: { label: 'Error en el pedido', hint: 'Revisa cómo se toman y alistan los pedidos' },
  store_closed: { label: 'Tienda cerrada', hint: 'Confirma la visita antes de salir o ajusta la ruta' },
  other: { label: 'Otro motivo', hint: 'Mira las notas de cada devolución' },
};

export const reasonLabel = (code: string): string => REASON_INFO[code]?.label ?? code;

export const lostHeadline = (report: ReturnsReport, decimals: number): string => {
  if (report.total_units === 0) return 'No hubo devoluciones en este período.';
  const lost = formatMoney(report.lost_cost, undefined, decimals);
  const returned = formatMoney(report.total_value, undefined, decimals);
  return `Se devolvieron ${returned} y perdiste ${lost} en mermas (al costo).`;
};

export const productLabel = (row: ReturnsReport['by_product'][number]): string => {
  const attributes = row.attributes ? formatAttributes(row.attributes) : '';
  return attributes ? `${row.product_name} (${attributes})` : row.product_name;
};

export function returnsCsv(report: ReturnsReport, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  return {
    filename: `devoluciones-${report.date_from}_${report.date_to}.csv`,
    headers: ['Producto', 'Unidades devueltas', 'Valor devuelto', 'Unidades a merma', 'Vendido en el período', '% devuelto'],
    rows: report.by_product.map(row => [
      productLabel(row), row.units, money(row.value), row.waste_units, formatQty(row.sold_milli),
      row.rate_bps === null ? '' : formatCsvAmount(row.rate_bps, 2),
    ]),
  };
}
