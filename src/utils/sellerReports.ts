import type {
  ReturnSuggestion,
  SaleLink,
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
    // `regret` no es un motivo de devolución de dinero: se registra como «otro» con su nota.
    reason: report.reason_code === 'regret' ? 'other' : report.reason_code,
    note: report.reason_code === 'regret'
      ? `Se arrepintió${report.note ? `: ${report.note}` : ''}`
      : report.note ?? '',
    items: report.items.map(item => ({ name: item.name, quantity: item.quantity })),
  };
}

export const SALE_LINK_LABELS: Record<SaleLink, string> = {
  none: 'Sin venta',
  pending: 'Venta pendiente',
  linked: 'Vinculada',
  mismatch: 'No coincide',
};

export const KIND_LABELS = { return: 'Devolución', regret: 'Arrepentimiento' } as const;

/** La venta atribuida, para mostrarla en listados: factura del PC, o la que declaró el celular. */
export function saleLabel(
  report: Pick<SellerReport, 'sale_link' | 'sale_id' | 'sale_number' | 'sale_invoice' | 'sale_local_id'>,
): string {
  if (report.sale_link === 'linked' && report.sale_id != null) {
    return report.sale_number ?? `Venta #${report.sale_id}`;
  }
  if (report.sale_invoice) return report.sale_invoice;
  return report.sale_local_id != null ? `Venta local ${report.sale_local_id}` : '—';
}

/**
 * El vendedor declaró una venta y esa venta no está vinculada: para aceptar mercancía hay que
 * vincularla o confirmar «Aceptar sin venta» con una nota.
 */
export const needsSaleConfirmation = (
  report: Pick<SellerReport, 'sale_local_id' | 'sale_link'>,
): boolean => report.sale_local_id != null && report.sale_link !== 'linked';

/** Se puede registrar la devolución de dinero: validada, con venta vinculada y sin otra hecha. */
export const canReturnMoney = (
  report: Pick<SellerReport, 'validation_status' | 'sale_link' | 'money_returned' | 'items'>,
): boolean =>
  (report.validation_status === 'accepted' || report.validation_status === 'adjusted') &&
  report.sale_link === 'linked' &&
  !report.money_returned &&
  report.items.some(item => (item.accepted_qty ?? 0) > 0);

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

/** Está esperando que el administrador la valide. */
export const isAwaitingValidation = (
  report: Pick<SellerReport, 'status' | 'validation_status'>,
): boolean => report.status === 'pendiente' && report.validation_status === 'por_validar';

/**
 * Por qué un informe NO se puede aceptar en lote tal como lo declaró el vendedor (`null` = sí se puede).
 * Son los mismos requisitos del botón «Aceptar» de cada informe; el tope por venta lo sigue aplicando el servidor.
 */
export const batchAcceptBlock = (
  report: Pick<SellerReport, 'sale_local_id' | 'sale_link' | 'items' | 'status' | 'validation_status'>,
): string | null => {
  if (!isAwaitingValidation(report)) return 'Ya no está por validar.';
  if (needsSaleConfirmation(report)) {
    return 'Declara una venta que no está vinculada: ábrela para vincularla o aceptarla «sin venta».';
  }
  if (report.items.length === 0 || report.items.every(item => item.quantity <= 0)) return 'No trae unidades que aceptar.';
  if (report.items.some(item => item.quantity > 0 && item.variant_id == null)) {
    return 'Trae productos que no existen en el inventario: ábrela para ponerlos en 0 o crearlos.';
  }
  return null;
};
