import { invoke } from '@tauri-apps/api/core';
import type { ImportFile } from '../utils/workday';
import type { ImportPreviewItem } from '../types/workforce';
import type { WorkdayImportReport } from './workdayImport.service';
import { isWorkdayReceived, listPendingSales } from './workdayImport.service';

/** Evento que emite el escáner de fondo con la cantidad de archivos pendientes. */
export const DRIVE_NEW_EVENT = 'drive-sync:new';

export interface DriveStatus {
  /** Dirección del script de Drive (conexión directa); no es secreta. */
  remoteUrl: string | null;
  /** Hay una clave guardada en Windows. La clave nunca llega al frontend. */
  remoteKeySaved: boolean;
  lastCheckAt: string | null;
  lastError: string | null;
  ready: number;
  errors: number;
  processed: number;
  rejected: number;
  /** Mensajes del relé que este PC no pudo abrir: no se confirmaron y se reintentan. */
  unreadable: number;
  publishDaily: boolean;
  /** Hora diaria de publicación, `HH:MM`. */
  publishTime: string;
  lastPublishAt: string | null;
  lastPublishSummary: string | null;
  lastPublishError: string | null;
  lastCleanupAt: string | null;
  lastCleanupSummary: string | null;
  /** Transporte elegido: Drive (predeterminado), relé o ambos. */
  transportMode: 'drive' | 'relay' | 'both';
  /** El relé está en uso (modo con relé y PC registrado). */
  relayActive: boolean;
  /** Relé 1.3 (opcional): fracción 0..1 usada de su almacenamiento. Ausente con un relé 1.2. */
  relayStorageUsedRatio?: number;
  /** Relé 1.3 (opcional): mensajes sin confirmar por dirección y tipo (`{up:{workday:2},down:{…}}`). */
  relayOpenByKind?: Record<string, Record<string, number>>;
}

export interface PublishReport { published: string[]; unchanged: number; archived: number; errors: string[]; deferred?: number }

export interface DriveFile {
  fileName: string;
  relativePath: string;
  sha256: string;
  /** Texto del archivo tal como está en Drive. */
  raw: string;
}

export type DriveOutcome = 'processed' | 'rejected' | 'error';

export interface DriveAck {
  relativePath: string;
  sha256: string;
  outcome: DriveOutcome;
  reason?: string;
  exportIds?: string[];
}

export interface DriveAckResult { relativePath: string; ok: boolean; error: string | null }

export const getDriveStatus = (): Promise<DriveStatus> => invoke('drive_sync_status');
export const scanDriveNow = (): Promise<DriveStatus> => invoke('drive_sync_scan_now');
export const fetchDriveFiles = (): Promise<DriveFile[]> => invoke('drive_sync_fetch_new');
export const ackDriveFiles = (acks: DriveAck[]): Promise<DriveAckResult[]> => invoke('drive_sync_ack', { acks });

export const publishDriveNow = (): Promise<PublishReport> => invoke('drive_sync_publish_now');
export const cleanDriveNow = (): Promise<unknown> => invoke('drive_sync_cleanup_now');
export const setDrivePublishSchedule = (daily: boolean, time: string): Promise<DriveStatus> =>
  invoke('drive_sync_set_publish_schedule', { daily, time });

export interface RemoteTest { files: number }

/** Guarda la conexión directa. Clave vacía = conserva la ya guardada. */
export const setDriveRemote = (url: string, key: string): Promise<DriveStatus> =>
  invoke('drive_sync_set_remote', { url, key: key.trim() === '' ? null : key });
export const testDriveRemote = (url: string, key: string): Promise<RemoteTest> =>
  invoke('drive_sync_test_remote', { url, key: key.trim() === '' ? null : key });
export const clearDriveRemote = (): Promise<DriveStatus> => invoke('drive_sync_clear_remote');

/** ¿Hay sincronización en marcha: Drive con su conexión directa, o el relé? */
export const isDriveActive = (status: DriveStatus | null): boolean =>
  status != null && ((status.remoteUrl != null && status.transportMode !== 'relay') || status.relayActive === true);

/** Mensaje para el tendero tras probar la conexión. */
export const describeRemoteTest = (test: RemoteTest): string =>
  test.files === 0
    ? 'Conexión correcta. Todavía no hay archivos en Drive.'
    : `Conexión correcta. Se ven ${test.files} archivo(s) en Drive.`;

/** Resumen corto de una publicación para mostrar al usuario. */
export const describePublish = (report: PublishReport): string => {
  const base = report.published.length === 0
    ? (report.deferred ? '' : 'Los celulares ya tenían lo último; no hubo cambios.')
    : `Se publicaron ${report.published.length} archivo(s) para los celulares.`;
  const waiting = report.deferred
    ? `${base ? ' ' : ''}Hay ${report.deferred} envío(s) en espera: deja el programa abierto unos minutos.`
    : '';
  return report.errors.length > 0 ? `${base}${waiting} Con error: ${report.errors.join(' · ')}` : `${base}${waiting}`;
};

export const isValidPublishTime = (time: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(time);

/** Resultado de «Revisar ahora»: el estado nuevo y, si falló, el motivo (para mostrarlo). */
export interface DriveScanOutcome { status: DriveStatus | null; error?: string }

export const pendingDriveFiles = (status: DriveStatus | null): number =>
  status ? status.ready + status.errors : 0;

/** Nombre mostrado y clave para volver del resultado al archivo: `vendedor/archivo.json`. */
export const driveLabel = (file: DriveFile): string => file.relativePath.replace(/^jornadas\//, '');

/** Mismo formato que arma la carga manual; un JSON roto queda como error de lectura. */
export function toImportFiles(files: DriveFile[]): ImportFile[] {
  return files.map(file => {
    try {
      return { fileName: driveLabel(file), raw: JSON.parse(file.raw) as unknown };
    } catch (cause) {
      return { fileName: driveLabel(file), raw: undefined, parseError: cause instanceof Error ? cause.message : String(cause) };
    }
  });
}

/** Qué pasó con una jornada al intentar guardarla. */
export type ExportResult =
  | { kind: 'received' }
  | { kind: 'rejected'; reason: string }
  | { kind: 'error'; reason: string };

export const resultOfReport = (report: WorkdayImportReport): ExportResult =>
  report.replayed || isWorkdayReceived(report)
    ? { kind: 'received' }
    : { kind: 'error', reason: 'Quedaron ventas por resolver; el archivo se reintenta' };

/** Rechazo definitivo: archivo inválido, firma rechazada, export_id reutilizado u otra base de datos. */
const DEFINITIVE_CODES = ['JOR-ARCHIVO', 'JOR-FIRMA', 'JOR-DUPLICADA', 'JOR-BASE'];

export function resultOfError(cause: unknown): ExportResult {
  const message = cause instanceof Error ? cause.message : String(cause);
  return DEFINITIVE_CODES.some(code => message.includes(code))
    ? { kind: 'rejected', reason: message }
    : { kind: 'error', reason: message };
}

const belongsTo = (itemFileName: string, file: DriveFile): boolean => {
  const label = driveLabel(file);
  return itemFileName === label || itemFileName.startsWith(`${label} (`);
};

type AckItem = Pick<ImportPreviewItem, 'fileName' | 'status' | 'errors' | 'reason' | 'workday'>;

/** La jornada de la misma tanda por la que `item` salió como repetida (p. ej. la copia de Drive y la del relé). */
function originalOf(item: AckItem, items: AckItem[]): AckItem | undefined {
  const copy = item.workday;
  if (!copy) return undefined;
  const sales = new Set((copy.sales ?? []).map(sale => sale.id));
  return items.find(other => other.status === 'ready' && other.workday != null && (
    other.workday.export_id === copy.export_id
    || other.workday.shift.id === copy.shift.id
    || (other.workday.sales ?? []).some(sale => sales.has(sale.id))
  ));
}

/** Clave de una jornada con ventas que aún se pueden arreglar (ver `buildAcks`). */
export const unresolvedKey = (deviceId: string, exportId: string): string => `${deviceId}|${exportId}`;

/**
 * De las jornadas repetidas, las que ya se recibieron pero tienen ventas por resolver. Solo consulta si hay
 * alguna repetida. Si la consulta falla, el error sube: no se confirma nada a ciegas.
 */
export async function unresolvedExports(items: Pick<ImportPreviewItem, 'status'>[]): Promise<Set<string>> {
  if (!items.some(item => item.status === 'duplicate')) return new Set();
  const pending = await listPendingSales();
  return new Set(pending.filter(sale => sale.retryable).map(sale => unresolvedKey(sale.device_id, sale.export_id)));
}

/**
 * Decide qué se le confirma a la carpeta por cada archivo. Un archivo sin
 * decisión (p. ej. cancelaste la vista previa) no recibe confirmación.
 * Si algo es reintentable el archivo queda; si todo es rechazo definitivo se
 * aparta; si llegó alguna jornada y el resto se rechazó, se da por procesado.
 * Una copia repetida corre la misma suerte que su original: si el original falló
 * o sigue sin decidir, la copia no se confirma (confirmarla daría la jornada por
 * recibida). `unresolved`: jornadas ya recibidas con ventas por resolver.
 */
export function buildAcks(
  files: DriveFile[],
  items: AckItem[],
  results: ReadonlyMap<string, ExportResult>,
  unresolved: ReadonlySet<string> = new Set(),
): DriveAck[] {
  const acks: DriveAck[] = [];
  for (const file of files) {
    const decided: ExportResult[] = [];
    const exportIds: string[] = [];
    let undecided = false;
    for (const item of items.filter(candidate => belongsTo(candidate.fileName, file))) {
      if (item.status === 'duplicate') {
        const original = originalOf(item, items);
        const copy = item.workday;
        if (original?.workday) {
          const result = results.get(original.workday.export_id);
          if (result) decided.push(result);
          else undecided = true;
        } else if (copy && unresolved.has(unresolvedKey(copy.source?.device_id ?? '', copy.export_id))) {
          decided.push({ kind: 'error', reason: 'Quedaron ventas por resolver; el archivo se reintenta' });
        } else {
          decided.push({ kind: 'received' });
        }
      } else if (item.status === 'invalid') {
        decided.push({ kind: 'rejected', reason: [item.reason, ...item.errors].filter(Boolean).join('; ') || 'Archivo no válido' });
      } else if (item.workday) {
        const result = results.get(item.workday.export_id);
        if (result) decided.push(result);
        else undecided = true;
        exportIds.push(item.workday.export_id);
      }
    }
    if (undecided || decided.length === 0) continue;
    const base = { relativePath: file.relativePath, sha256: file.sha256, exportIds };
    const errors = decided.filter(result => result.kind === 'error');
    if (errors.length > 0) {
      acks.push({ ...base, outcome: 'error', reason: errors.map(result => (result as { reason: string }).reason).join('; ') });
    } else if (decided.some(result => result.kind === 'received')) {
      acks.push({ ...base, outcome: 'processed' });
    } else {
      acks.push({
        ...base,
        outcome: 'rejected',
        reason: decided.map(result => (result as { reason: string }).reason).join('; '),
      });
    }
  }
  return acks;
}
