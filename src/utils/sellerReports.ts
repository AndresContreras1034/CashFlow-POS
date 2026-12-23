import type {
  ReturnSuggestion,
  ReturnsSummaryRow,
  SellerReport,
  SellerReportStatus,
  ValidationStatus,
} from '../types/sellerReports';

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

export const VALIDATION_LABELS: Record<ValidationStatus, string> = {
  por_validar: 'Por validar',
  accepted: 'Aceptada',
  adjusted: 'Ajustada',
  rejected: 'Rechazada',
  legacy: 'Atendida',
};

/** Unidades aceptadas (0 mientras no se valide). */
export const acceptedUnits = (report: Pick<SellerReport, 'items'>): number =>
  report.items.reduce((sum, item) => sum + (item.accepted_qty ?? 0), 0);

/** Líneas que no existen en el inventario del PC: no se pueden reponer. */
export const unmappedItems = (report: Pick<SellerReport, 'items'>) =>
  report.items.filter(item => item.variant_id == null);

const csvCell = (value: string | number): string => {
  const text = String(value);
  const safe = /^[=+\-@]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV del informe de devoluciones por una dimensión (trabajador, producto o motivo). */
export const summaryToCsv = (
  title: string,
  rows: ReturnsSummaryRow[],
  labelOf: (row: ReturnsSummaryRow) => string,
): string => {
  const head = [title, 'Informes', 'Declaradas', 'Por validar', 'Aceptadas', 'Rechazadas', 'Valor declarado', 'Valor por validar', 'Valor aceptado'];
  const lines = rows.map(row =>
    [
      labelOf(row), row.reports, row.declared_units, row.pending_units, row.accepted_units,
      row.rejected_units, row.declared_value / 100, row.pending_value / 100, row.accepted_value / 100,
    ].map(csvCell).join(','),
  );
  return [head.map(csvCell).join(','), ...lines].join('\n');
};
