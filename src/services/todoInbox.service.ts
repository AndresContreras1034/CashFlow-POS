import { countOpenSaleEdits } from './saleEdits.service';
import { listPendingSales } from './workdayImport.service';
import { listDeliveryResultRejections } from './deliveryResults.service';
import { countPendingSellerReturnReports, listRejectedSellerReturnReports } from './sellerReports.service';
import { listFiados, listRejectedFiadoImports } from './fiados.service';
import { getDriveStatus } from './driveSync.service';
import { getShortages } from './suppliers.service';
import { getBackupStatus } from './backup.service';
import { backupProblems, EMPTY_TODO_COUNTS, type TodoCounts, type TodoDetails, type TodoKey, type TodoTruncated } from '../utils/todoInbox';

export interface TodoSnapshot {
  counts: TodoCounts;
  truncated: TodoTruncated;
  details: TodoDetails;
  /** Qué consultas fallaron (para decirlo; no se esconden como «cero»). */
  failed: TodoKey[];
}

/**
 * Junta lo que espera al administrador usando SOLO los comandos que ya existen.
 * Una consulta que falla no tumba a las demás: queda como «no se pudo consultar».
 */
export async function loadTodoSnapshot(today: string): Promise<TodoSnapshot> {
  const counts: TodoCounts = { ...EMPTY_TODO_COUNTS };
  const truncated: TodoTruncated = {};
  const failed: TodoKey[] = [];
  const details: TodoDetails = {};

  const task = async <T>(key: TodoKey, query: () => Promise<T>, apply: (value: T) => number): Promise<void> => {
    try {
      counts[key] = apply(await query());
    } catch {
      failed.push(key);
    }
  };

  let drive: Awaited<ReturnType<typeof getDriveStatus>> | null = null;
  const driveTask = async () => {
    try { drive = await getDriveStatus(); } catch { failed.push('workdaysToImport', 'workdaysRejected'); }
  };

  await Promise.all([
    task('saleEdits', countOpenSaleEdits, value => value),
    task('pendingSales', listPendingSales, value => value.length),
    task('deliveryResults', () => listDeliveryResultRejections(false), value => value.length),
    task('returnReports', countPendingSellerReturnReports, value => value),
    task('rejectedReturnReports', listRejectedSellerReturnReports, value => value.length),
    task('overdueFiados', () => listFiados({ today, status: 'overdue' }), value => {
      if (value.truncated) truncated.overdueFiados = true;
      return value.data.length;
    }),
    task('rejectedFiados', listRejectedFiadoImports, value => value.length),
    task('shortages', () => getShortages(), value => value.summary.products),
    task('backups', getBackupStatus, status => {
      const problems = backupProblems(status);
      details.backups = problems;
      return problems.length;
    }),
    driveTask(),
  ]);

  if (drive) {
    const status = drive as Awaited<ReturnType<typeof getDriveStatus>>;
    counts.workdaysToImport = status.ready;
    counts.workdaysRejected = status.rejected + status.errors + status.unreadable;
  }
  return { counts, truncated, failed, details };
}
