import type { ReturnSuggestion, SellerReport, SellerReportStatus } from '../types/sellerReports';

export const REPORT_STATUS_LABELS: Record<SellerReportStatus, string> = {
  pendiente: 'Pendiente',
  atendido: 'Atendido',
  descartado: 'Descartado',
};

export const REPORT_STATUSES = Object.keys(REPORT_STATUS_LABELS) as SellerReportStatus[];

export const totalUnits = (report: Pick<SellerReport, 'items'>): number =>
  report.items.reduce((sum, item) => sum + item.quantity, 0);

/** Sin tildes, minúsculas y espacios simples, para comparar nombres de producto. */
export const normalizeName = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Cantidad sugerida para un producto de la venta: solo si el nombre del informe
 * coincide (igual o uno contiene al otro). Si no hay coincidencia, no se inventa nada.
 */
export function suggestedQuantity(
  productName: string,
  items: ReturnSuggestion['items'],
  available: number,
): string {
  const target = normalizeName(productName);
  if (!target) return '';
  const total = items
    .filter(item => {
      const name = normalizeName(item.name);
      return name !== '' && (name === target || target.includes(name) || name.includes(target));
    })
    .reduce((sum, item) => sum + item.quantity, 0);
  const capped = Math.min(total, available);
  return capped > 0 ? String(capped) : '';
}

export function buildSuggestion(report: SellerReport): ReturnSuggestion {
  return {
    workerName: report.worker_name,
    storeName: report.store_name,
    customer: report.customer_id ? { id: report.customer_id, name: report.store_name } : null,
    reason: report.reason_code,
    note: report.note ?? '',
    items: report.items.map(item => ({ name: item.name, quantity: item.quantity })),
  };
}
