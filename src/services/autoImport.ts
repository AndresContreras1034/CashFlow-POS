/** Las jornadas que llegan a Drive se guardan solas; solo se pregunta por un celular que no se reconoce. */
import { importNotes } from '../utils/importWarnings';
import type { WorkdayExport } from '../types/workforce';
import type { ReceptionEntry } from '../utils/receptionSummary';
import { previewImport } from '../utils/workday';
import { OTHER_DATABASE_REASON } from '../utils/baseIdentity';
import { unwrapSignedFiles } from '../utils/workdaySignature';
import { expandBundles, workdayDate } from '../utils/workdaySync';
import {
  ackDriveFiles, buildAcks, fetchDriveFiles, resultOfError, resultOfReport, scanDriveNow, toImportFiles,
  unresolvedExports, type ExportResult,
} from './driveSync.service';
import { listFieldWorkers, loadWorkdayBoard } from './fieldTeam.service';
import {
  getInventorySnapshot, importWorkdaySales, inspectWorkdayFile, pairWorkdayDevice, revokeWorkdayDevice,
  type SignatureInspection,
} from './workdayImport.service';

export const WORKDAYS_IMPORTED = 'cashflow-workdays-imported';

export interface BlockedWorkday {
  exportId: string;
  workerName: string;
  date: string;
  inspection: SignatureInspection;
}

export interface AutoImportResult {
  saved: number;
  /** Una entrada por jornada recién guardada (no las repetidas): alimenta el resumen persistente. */
  received: ReceptionEntry[];
  blocked: BlockedWorkday[];
  problems: string[];
}

let running: Promise<AutoImportResult> | null = null;

async function run(scan: boolean): Promise<AutoImportResult> {
  const result: AutoImportResult = { saved: 0, received: [], blocked: [], problems: [] };
  if (scan) await scanDriveNow();
  const driveFiles = await fetchDriveFiles();
  if (driveFiles.length === 0) return result;
  const [board, team, inventory] = await Promise.all([loadWorkdayBoard(), listFieldWorkers(), getInventorySnapshot()]);
  const { files, signedByExportId } = unwrapSignedFiles(expandBundles(toImportFiles(driveFiles)));
  const preview = previewImport(files, board.imported, inventory.products, {
    registeredWorkerIds: team.map(worker => worker.id),
    baseId: inventory.base_id,
  });
  // Un rechazo por ser de otra base de datos no puede pasar en silencio.
  result.problems.push(...preview.items
    .filter(item => item.reason === OTHER_DATABASE_REASON)
    .map(item => `${item.workday?.worker.name ?? item.fileName}: ${OTHER_DATABASE_REASON}`));
  const outcomes = new Map<string, ExportResult>();
  for (const workday of preview.accepted) {
    const payload: WorkdayExport | ReturnType<typeof signedByExportId.get> = signedByExportId.get(workday.export_id) ?? workday;
    try {
      const inspection = await inspectWorkdayFile(payload!);
      // Un celular nuevo (sin vincular), revocado o con otra clave NO se vincula solo: la clave del
      // celular viaja en el APK y cualquiera que la tenga podría firmar a nombre de un vendedor.
      // Queda pendiente hasta que el administrador pulse «Aceptar/Vincular este celular».
      // Uno ya vinculado con la misma clave sigue importando solo.
      if (!inspection.accepted) {
        result.blocked.push({ exportId: workday.export_id, workerName: workday.worker.name, date: workdayDate(workday), inspection });
        continue;
      }
      const report = await importWorkdaySales(payload!);
      outcomes.set(workday.export_id, resultOfReport(report));
      // Una jornada con algo pendiente se reintenta cada 30 s: si esta vuelta no trajo nada
      // nuevo, no se repite el aviso ya visto (y no pisa sus alertas).
      const fresh = report.new_sale_ids?.length ?? report.imported.length;
      const repeated = fresh === 0 && (report.imported.length > 0 || report.rejected.some(item => (item.attempts ?? 1) > 1));
      result.saved += report.replayed ? 0 : fresh;
      if (!report.replayed && !repeated) {
        const notes = importNotes(report);
        result.received.push({
          key: `${report.device_id}|${report.export_id}`, workerName: workday.worker.name, date: workdayDate(workday),
          imported: report.imported.length, unresolved: report.rejected.filter(item => item.retryable).length,
          ...(notes.length > 0 ? { notes } : {}),
        });
      }
      if (!repeated) result.problems.push(...report.rejected.map(item => `${workday.worker.name}: ${item.reason}`));
    } catch (cause) {
      outcomes.set(workday.export_id, resultOfError(cause));
      result.problems.push(`${workday.worker.name}: ${String(cause)}`);
    }
  }
  // Un archivo con algo sin aceptar (sin resultado) se queda para la siguiente vuelta: `buildAcks` no lo confirma.
  const acks = buildAcks(driveFiles, preview.items, outcomes, await unresolvedExports(preview.items));
  if (acks.length > 0) await ackDriveFiles(acks);
  if (outcomes.size > 0) globalThis.dispatchEvent(new Event(WORKDAYS_IMPORTED));
  return result;
}

/** Una vuelta a la vez. `scan: false` usa lo que el escaneo de fondo del PC ya encontró. */
export function runAutoImport(scan = true): Promise<AutoImportResult> {
  running ??= run(scan).finally(() => { running = null; });
  return running;
}

/** El administrador reconoce el celular: se reemplaza la clave vieja (si la había) por la nueva. */
export async function trustDevice(inspection: SignatureInspection, workerName: string): Promise<void> {
  const { device_id: deviceId, public_key: publicKey, device_status: status } = inspection;
  if (!deviceId || !publicKey) throw new Error('El archivo no trae la firma del celular.');
  if (status === 'key_mismatch') await revokeWorkdayDevice(deviceId);
  await pairWorkdayDevice({ device_id: deviceId, public_key: publicKey, label: `Celular de ${workerName}` });
}
