/** Las jornadas que llegan a Drive se guardan solas; solo se pregunta por un celular que no se reconoce. */
import type { WorkdayExport } from '../types/workforce';
import { previewImport } from '../utils/workday';
import { unwrapSignedFiles } from '../utils/workdaySignature';
import { expandBundles, workdayDate } from '../utils/workdaySync';
import {
  ackDriveFiles, buildAcks, fetchDriveFiles, resultOfError, resultOfReport, scanDriveNow, toImportFiles,
  type ExportResult,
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
  blocked: BlockedWorkday[];
  problems: string[];
}

let running: Promise<AutoImportResult> | null = null;

async function run(scan: boolean): Promise<AutoImportResult> {
  const result: AutoImportResult = { saved: 0, blocked: [], problems: [] };
  if (scan) await scanDriveNow();
  const driveFiles = await fetchDriveFiles();
  if (driveFiles.length === 0) return result;
  const [board, team, inventory] = await Promise.all([loadWorkdayBoard(), listFieldWorkers(), getInventorySnapshot()]);
  const { files, signedByExportId } = unwrapSignedFiles(expandBundles(toImportFiles(driveFiles)));
  const preview = previewImport(files, board.imported, inventory.products, {
    registeredWorkerIds: team.map(worker => worker.id),
  });
  const outcomes = new Map<string, ExportResult>();
  const blockedFiles: string[] = [];
  for (const workday of preview.accepted) {
    const payload: WorkdayExport | ReturnType<typeof signedByExportId.get> = signedByExportId.get(workday.export_id) ?? workday;
    try {
      let inspection = await inspectWorkdayFile(payload!);
      // Se confía en el vendedor, no en la huella: el celular de alguien del equipo se vincula solo.
      // Uno revocado a mano, o con otra clave que la ya vinculada, sí se pregunta: así nadie que
      // conozca la clave del celular puede quitarle el vínculo al de verdad ni firmar en su nombre.
      if (!inspection.accepted && inspection.public_key
        && inspection.device_status !== 'revoked' && inspection.device_status !== 'key_mismatch'
        && team.some(worker => worker.id === workday.worker.id && worker.is_active)) {
        await trustDevice(inspection, workday.worker.name);
        inspection = await inspectWorkdayFile(payload!);
      }
      if (!inspection.accepted) {
        result.blocked.push({ exportId: workday.export_id, workerName: workday.worker.name, date: workdayDate(workday), inspection });
        blockedFiles.push(...preview.items.filter(item => item.workday?.export_id === workday.export_id).map(item => item.fileName));
        continue;
      }
      const report = await importWorkdaySales(payload!);
      outcomes.set(workday.export_id, resultOfReport(report));
      result.saved += report.replayed ? 0 : report.imported.length;
      result.problems.push(...report.rejected.map(item => `${workday.worker.name}: ${item.reason}`));
    } catch (cause) {
      outcomes.set(workday.export_id, resultOfError(cause));
      result.problems.push(`${workday.worker.name}: ${String(cause)}`);
    }
  }
  // Un archivo con algo sin aceptar se queda en Drive para la siguiente vuelta.
  const decided = driveFiles.filter(file => !blockedFiles.some(name => name.startsWith(file.fileName)));
  const acks = buildAcks(decided, preview.items, outcomes);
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
