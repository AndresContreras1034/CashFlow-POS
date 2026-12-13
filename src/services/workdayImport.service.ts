import { invoke } from './tauri';
import type { WorkdayExport } from '../types/workforce';

export interface ImportedWorkdaySale {
  source_sale_id: string;
  source_invoice: string;
  sale_id: number;
}

export interface RejectedWorkdaySale {
  source_sale_id: string;
  reason: string;
  /**
   * true: falta algo en el servidor (stock, producto, cliente); se corrige y se
   * vuelve a cargar el mismo archivo. false: el archivo trae un dato inválido.
   */
  retryable: boolean;
}

/** Respuesta del comando `import_workday_sales` del backend. */
export interface WorkdaySalesImportReport {
  export_id: string;
  device_id: string;
  imported: ImportedWorkdaySale[];
  rejected: RejectedWorkdaySale[];
  /** Ventas anuladas en el celular: no se importan y no son un error. */
  skipped: RejectedWorkdaySale[];
  /** true si esta jornada ya se había importado: no se duplicó nada. */
  replayed: boolean;
}

/**
 * Registra las ventas de una jornada en la base de datos: crea las ventas, descuenta el
 * inventario y deja auditoría. Es idempotente: volver a importar la misma jornada no duplica.
 */
export const importWorkdaySales = (workday: WorkdayExport): Promise<WorkdaySalesImportReport> =>
  invoke('import_workday_sales', { payload: workday });

/**
 * La jornada queda recibida si no le falta nada que se pueda reintentar.
 * Con rechazos reintentables, se corrige la causa y se vuelve a cargar el
 * mismo archivo: el servidor reintenta solo esas ventas.
 */
export const isWorkdayReceived = (report: WorkdaySalesImportReport): boolean =>
  report.rejected.every(rejected => !rejected.retryable);

export interface ImportOutcome {
  workerName: string;
  exportId: string;
  report?: WorkdaySalesImportReport;
  error?: string;
}

/** Importa una por una; si una falla, las demás se intentan igual. */
export async function importWorkdays(
  workdays: WorkdayExport[],
  importOne: (workday: WorkdayExport) => Promise<WorkdaySalesImportReport> = importWorkdaySales,
): Promise<ImportOutcome[]> {
  const outcomes: ImportOutcome[] = [];
  for (const workday of workdays) {
    const base = { workerName: workday.worker.name, exportId: workday.export_id };
    try {
      outcomes.push({ ...base, report: await importOne(workday) });
    } catch (cause) {
      outcomes.push({ ...base, error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return outcomes;
}

export function summarizeImport(outcomes: ImportOutcome[]) {
  return outcomes.reduce(
    (total, outcome) => ({
      imported: total.imported + (outcome.report?.imported.length ?? 0),
      rejected: total.rejected + (outcome.report?.rejected.length ?? 0),
      retryable: total.retryable + (outcome.report?.rejected.filter(item => item.retryable).length ?? 0),
      skipped: total.skipped + (outcome.report?.skipped?.length ?? 0),
      replayed: total.replayed + (outcome.report?.replayed ? 1 : 0),
      failed: total.failed + (outcome.error ? 1 : 0),
    }),
    { imported: 0, rejected: 0, retryable: 0, skipped: 0, replayed: 0, failed: 0 },
  );
}
