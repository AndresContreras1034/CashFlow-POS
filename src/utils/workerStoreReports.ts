import type { NoSaleReason, VisitOutcome } from '../types/workforce';

const VISIT_OUTCOMES: VisitOutcome[] = [
  'invoiced',
  'closed',
  'no_sale',
  'not_found',
  'rescheduled',
];
const NO_SALE_REASONS: NoSaleReason[] = [
  'closed',
  'has_stock',
  'price',
  'owner_absent',
  'other',
];

export interface WorkerStoreReport {
  worker_id: string;
  store_id: string;
  report_date: string;
  outcome: VisitOutcome;
  no_sale_reason: NoSaleReason | null;
  sales_total: number | null;
  notes: string;
  submitted_at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseReport(value: unknown): WorkerStoreReport {
  if (!isRecord(value)
    || typeof value.worker_id !== 'string'
    || value.worker_id.length === 0
    || typeof value.store_id !== 'string'
    || value.store_id.length === 0
    || typeof value.report_date !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(value.report_date)
    || !VISIT_OUTCOMES.includes(value.outcome as VisitOutcome)
    || !(value.no_sale_reason === null || NO_SALE_REASONS.includes(value.no_sale_reason as NoSaleReason))
    || !(value.sales_total === null
      || (typeof value.sales_total === 'number' && Number.isFinite(value.sales_total) && value.sales_total >= 0))
    || typeof value.notes !== 'string'
    || value.notes.length > 500
    || typeof value.submitted_at !== 'string'
  ) {
    throw new Error('Un informe de tienda tiene datos inválidos.');
  }
  const outcome = value.outcome as VisitOutcome;
  const reason = value.no_sale_reason as NoSaleReason | null;
  const salesTotal = value.sales_total as number | null;
  if ((outcome === 'invoiced' && (salesTotal === null || salesTotal <= 0 || reason !== null))
    || (outcome === 'no_sale' && (reason === null || salesTotal !== null))
    || (outcome !== 'invoiced' && outcome !== 'no_sale' && (reason !== null || salesTotal !== null))) {
    throw new Error('El resultado del informe no coincide con sus datos de venta.');
  }
  return {
    worker_id: value.worker_id,
    store_id: value.store_id,
    report_date: value.report_date,
    outcome,
    no_sale_reason: reason,
    sales_total: salesTotal,
    notes: value.notes,
    submitted_at: value.submitted_at,
  };
}

export function parseWorkerStoreReports(raw: string | null): WorkerStoreReport[] {
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('No se pudo leer el archivo de informes: no es válido.');
  }
  if (!Array.isArray(parsed)) throw new Error('La lista de informes guardada no es válida.');
  return parsed.map(parseReport);
}

export function parseWorkerStoreReportExport(
  value: unknown,
  workerId: string,
  assignedStoreIds: ReadonlySet<string>,
): WorkerStoreReport[] {
  if (!isRecord(value)
    || value.schema_version !== 1
    || !isRecord(value.worker)
    || value.worker.id !== workerId
    || !Array.isArray(value.reports)
  ) {
    throw new Error('El archivo debe ser un informe exportado por este trabajador.');
  }
  const reports = value.reports.map(parseReport);
  if (reports.some(report =>
    report.worker_id !== workerId || !assignedStoreIds.has(report.store_id),
  )) {
    throw new Error('El archivo incluye informes de otro trabajador o de tiendas no asignadas.');
  }
  return reports;
}

export function filterWorkerStoreReports(
  reports: WorkerStoreReport[],
  workerId: string,
  assignedStoreIds: ReadonlySet<string>,
): WorkerStoreReport[] {
  return reports.filter(report =>
    report.worker_id === workerId && assignedStoreIds.has(report.store_id),
  );
}

/** Los `count` informes más recientes. Las fechas ISO se comparan como texto. */
export function latestReports(reports: WorkerStoreReport[], count: number): WorkerStoreReport[] {
  const newest = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  return [...reports]
    .sort((a, b) => newest(a.report_date, b.report_date) || newest(a.submitted_at, b.submitted_at))
    .slice(0, count);
}
