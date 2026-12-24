import type {
  DormantCapital,
  ReorderLine,
  ReorderReport,
  Risk,
  StoreReceivable,
  SupplierOrder,
  Urgency,
} from '../services/receivables.service';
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


export const URGENCY_LABEL: Record<Urgency, string> = { red: 'Urgente', amber: 'Pronto', green: 'Con tiempo' };

/** «5,2 días» o «Agotado». Cobertura en décimas de día. */
export const coverageText = (x10: number): string =>
  x10 <= 0 ? 'Agotado' : `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(x10 / 10)} días`;

export const lineName = (line: ReorderLine): string => {
  const attributes = line.attributes ? formatAttributes(line.attributes) : '';
  return attributes ? `${line.product_name} (${attributes})` : line.product_name;
};

/** Lo que se le dice al usuario en la tarjeta de arriba: qué pedir y cuánto se agota antes de que llegue. */
export const reorderHeadline = (report: ReorderReport, decimals: number): string => {
  if (report.products === 0) return 'Hoy no hace falta pedir nada.';
  const urgent = report.stockout_before_arrival;
  const noun = report.products === 1 ? 'producto' : 'productos';
  const base = `Hoy conviene pedir ${report.products} ${noun} por ${formatMoney(report.estimated_cost, undefined, decimals)}`;
  return urgent > 0
    ? `${base}; ${urgent} ${urgent === 1 ? 'se agota' : 'se agotan'} antes de que llegue el pedido.`
    : `${base}.`;
};

/** Pedido de un proveedor, listo para llamar o para pegar en WhatsApp. */
export const orderMessage = (order: SupplierOrder): string =>
  [`Pedido para ${order.supplier_name}:`, ...order.lines.map(line => `- ${lineName(line)}: ${line.suggested_qty}`)].join('\n');

export function reorderCsv(report: ReorderReport, decimals: number): ReportCsv {
  return {
    filename: `que-comprar-${report.today}.csv`,
    headers: ['Proveedor', 'Producto', 'Categoría', 'Existencia', 'Vende por día', 'Alcanza para', 'Plazo (días)', 'En camino', 'Pedir', 'Costo', 'Total estimado', 'Urgencia', 'Sin costo'],
    rows: report.suppliers.flatMap(order =>
      order.lines.map((line): CsvCell[] => [
        order.supplier_name, lineName(line), line.category_name, formatQty(Math.max(line.stock_milli, 0)), formatQty(line.daily_milli),
        coverageText(line.coverage_days_x10), line.lead_days, formatQty(line.incoming_milli), line.suggested_qty,
        formatCsvAmount(line.cost, decimals), formatCsvAmount(line.estimated_cost, decimals), URGENCY_LABEL[line.urgency],
        line.cost_missing ? 'Sí' : '',
      ]),
    ),
  };
}
