import type { DormantCapital, Risk, StoreReceivable } from '../services/receivables.service';
import { formatCsvAmount, type CsvCell } from './csv';
import { formatAttributes, formatMoney } from './format';
import { formatQty } from './quantity';
import type { ReportCsv } from './reportExport';

export const RISK_LABEL: Record<Risk, string> = { red: 'Rojo', amber: 'Ámbar', green: 'Verde' };

/** «hace 3 meses y medio», pero sin jerga: meses de compra que debe. */
export const monthsOwedText = (x100: number | null): string => {
  if (x100 === null) return 'Sin compras en 12 meses';
  const months = x100 / 100;
  return `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(months)} meses de compra`;
};

export const percentText = (bps: number | null): string =>
  bps === null ? '—' : `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(bps / 100)} %`;

/** Texto listo para pegar en WhatsApp. No trae jerga ni datos internos. */
export const collectionMessage = (store: StoreReceivable, decimals: number): string => {
  const amount = formatMoney(store.debt, undefined, decimals);
  const old = store.buckets[3] > 0 ? ` Hay una parte con más de 60 días.` : '';
  return `Hola, te escribo de parte del negocio. Tienes un saldo pendiente de ${amount} en ${store.fiados} ${store.fiados === 1 ? 'fiado' : 'fiados'}.${old} ¿Cuándo podemos pasar a cobrarlo?`;
};

export function receivablesCsv(stores: readonly StoreReceivable[], today: string, decimals: number): ReportCsv {
  const money = (value: number): CsvCell => formatCsvAmount(value, decimals);
  return {
    filename: `fiados-por-cobrar-${today}.csv`,
    headers: ['Tienda', 'Vendedor', 'Riesgo', 'Motivo', 'Deuda', '0-7 días', '8-30 días', '31-60 días', 'Más de 60 días', 'Vencido', 'Fiados', 'Días de la más vieja'],
    rows: stores.map(store => [
      store.store_name, store.worker_name ?? '', RISK_LABEL[store.risk], store.reason, money(store.debt),
      money(store.buckets[0]), money(store.buckets[1]), money(store.buckets[2]), money(store.buckets[3]),
      money(store.overdue), store.fiados, store.max_days,
    ]),
  };
}

export function dormantCsv(report: DormantCapital, decimals: number): ReportCsv {
  return {
    filename: `capital-inmovilizado-${report.today}.csv`,
    headers: ['Producto', 'Categoría', 'Cantidad', 'Costo', 'Valor', 'Días sin moverse', 'Última venta', 'Última entrada', 'Sin costo'],
    rows: report.products.map(product => [
      `${product.product_name}${formatAttributes(product.attributes) ? ` (${formatAttributes(product.attributes)})` : ''}`,
      product.category_name, formatQty(product.stock_milli), formatCsvAmount(product.cost, decimals),
      formatCsvAmount(product.value, decimals), product.days_idle, product.last_sale ?? '', product.last_entry ?? '',
      product.cost_missing ? 'Sí' : '',
    ]),
  };
}
