/**
 * Sincronización por carpeta de Drive (lado celular). Sin servidor: el celular
 * lee y escribe la carpeta `CashFlow-Sync` y el PC hace lo mismo.
 * Contrato en `docs/SINCRONIZACION-DRIVE-CELULAR.md`.
 */
import type { SignedWorkdayFile } from './signedWorkday';
import { readStored, writeStored } from './mobileStorage';
import type { PcRejection } from './pcRejections';
import type { WorkdayExport } from '../types/workforce';

export const SYNC_ROOT = 'CashFlow-Sync';
export const PART_SUFFIX = '.part';

export interface FolderEntry {
  name: string;
  isDir: boolean;
  /** Milisegundos desde 1970; 0 si la carpeta no lo informa. */
  lastModified: number;
  size: number;
}

/** Lo mínimo que se le pide a la carpeta elegida (en Android, Storage Access Framework). */
export interface SyncFolder {
  /** Lista una subcarpeta. Si no existe devuelve []. */
  list(path: string[]): Promise<FolderEntry[]>;
  read(path: string[], name: string): Promise<string>;
  /**
   * Crea las carpetas que falten y escribe primero `<name>.part`, renombrándolo
   * al final: el PC ignora todo lo que no termine en `.json`.
   * Devuelve 'exists' si ya había un archivo con ese nombre (no se pisa).
   */
  write(path: string[], name: string, content: string, replace?: boolean): Promise<'created' | 'exists'>;
}

/** Carácter seguro para nombre de carpeta/archivo; el PC aplica la misma regla al buscar la carpeta. */
export const safeId = (value: string): string =>
  value.trim().replace(/[^A-Za-z0-9._-]/gu, '_').replace(/\.{2,}/g, '_').replace(/^\./, '_');

/** Drive/SAF agrega « (1)», « (2)»… a una carpeta repetida; para reconocerla se quita ese sufijo. */
export const stripDuplicateSuffix = (name: string): string => name.replace(/ \(\d+\)$/, '');

/**
 * Entre varias carpetas del mismo nombre normalizado elige la de nombre exacto
 * y, si no la hay, la más antigua (fecha 0 = desconocida, va al final).
 */
export function pickExistingDir(entries: FolderEntry[], wanted: string): FolderEntry | null {
  const matches = entries.filter(entry => entry.isDir && stripDuplicateSuffix(entry.name) === wanted);
  const age = (entry: FolderEntry) => (entry.lastModified > 0 ? entry.lastModified : Number.MAX_SAFE_INTEGER);
  matches.sort((a, b) => Number(b.name === wanted) - Number(a.name === wanted) || age(a) - age(b) || a.name.localeCompare(b.name));
  return matches[0] ?? null;
}

/**
 * Antes de crear la carpeta del vendedor, lista de nuevo (Drive puede tener la lista
 * en caché), reintenta una vez tras una breve espera y reutiliza la que exista.
 * Devuelve la ruta con el nombre real de la carpeta; solo conserva el nombre pedido si de verdad no existe.
 */
export async function resolveUploadPath(
  folder: SyncFolder, path: string[], retryDelayMs = 1500,
): Promise<string[]> {
  const resolved: string[] = [];
  for (const segment of path) {
    let found = pickExistingDir(await folder.list(resolved), segment);
    if (!found && retryDelayMs >= 0) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      found = pickExistingDir(await folder.list(resolved), segment);
    }
    resolved.push(found?.name ?? segment);
  }
  return resolved;
}

export const uploadPath = (workerId: string): string[] => ['jornadas', safeId(workerId)];

/** FNV-1a de 32 bits. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
}

/**
 * `Jornada_<vendedor_id>_<AAAA-MM-DD>_<huella del export_id>.json`. La huella sale del
 * identificador completo: los del celular empiezan todos igual (`exp-shift-…`).
 */
export function syncFileName(workerId: string, day: string, exportId: string): string {
  const short = fnv1a(exportId).toString(16).padStart(8, '0');
  return `Jornada_${safeId(workerId)}_${day}_${short}.json`;
}

export const workdaySyncName = (workday: Pick<WorkdayExport, 'worker' | 'shift' | 'export_id'>): string =>
  syncFileName(workday.worker.id, workday.shift.opened_at.slice(0, 10), workday.export_id);

/** El contenido sube tal cual lo firmó el celular: ni espacios ni orden distintos. */
export const signedContent = (file: SignedWorkdayFile): string => JSON.stringify(file, null, 2);

/**
 * ¿La carpeta elegida es la del PC? Vale si se llama `CashFlow-Sync`, si la contiene
 * o si ya tiene `inventario/` (el PC la crea al configurar Drive).
 */
export async function looksLikeSyncFolder(folder: Pick<SyncFolder, 'list'>, name: string): Promise<boolean> {
  if (stripDuplicateSuffix(name) === SYNC_ROOT) return true;
  const entries = await folder.list([]);
  return Boolean(pickExistingDir(entries, SYNC_ROOT) ?? pickExistingDir(entries, 'inventario'));
}

// ---------- Cola de envío ----------

export interface QueueItem {
  exportId: string;
  fileName: string;
  workerId: string;
  queuedAt: string;
  attempts: number;
  lastError?: string;
  /** Hora (ms) antes de la cual no se reintenta solo. */
  nextAttemptAt: number;
}

const QUEUE_KEY = 'cashflow.mobile.syncQueue';
const STATE_KEY = 'cashflow.mobile.syncState';

export const loadQueue = (): QueueItem[] => {
  const stored = readStored<QueueItem[]>(QUEUE_KEY);
  return Array.isArray(stored) ? stored.filter(item => typeof item?.exportId === 'string') : [];
};
export const saveQueue = (queue: QueueItem[]): boolean => writeStored(QUEUE_KEY, queue);

/** Espera entre reintentos automáticos: 30 s, 1 min, 2 min… hasta 1 hora. */
export const backoffMs = (attempts: number): number => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);

/** Agrega a la cola sin duplicar: reenviar el mismo `export_id` es seguro, pero no hace falta dos veces. */
export function enqueue(queue: QueueItem[], workday: WorkdayExport, now = new Date()): QueueItem[] {
  if (queue.some(item => item.exportId === workday.export_id)) return queue;
  return [...queue, {
    exportId: workday.export_id,
    fileName: workdaySyncName(workday),
    workerId: workday.worker.id,
    queuedAt: now.toISOString(),
    attempts: 0,
    nextAttemptAt: 0,
  }];
}

export interface FlushResult {
  uploaded: string[];
  failed: { fileName: string; error: string }[];
  skipped: number;
}

/** Un solo envío a la vez: dos a la vez escribían el mismo archivo y se pisaban la cola. */
let flushing: Promise<unknown> = Promise.resolve();

/**
 * Intenta subir lo que está en la cola. Lo subido sale de la cola; lo que falla
 * se queda con su contador y la hora del próximo intento. `force` ignora la espera.
 */
export function flushQueue(
  folder: SyncFolder,
  buildContent: (exportId: string) => Promise<string>,
  options: { force?: boolean; now?: number; retryDelayMs?: number } = {},
): Promise<FlushResult> {
  const run = flushing.then(() => flushNow(folder, buildContent, options));
  flushing = run.catch(() => undefined);
  return run;
}

async function flushNow(
  folder: SyncFolder,
  buildContent: (exportId: string) => Promise<string>,
  options: { force?: boolean; now?: number; retryDelayMs?: number } = {},
): Promise<FlushResult> {
  const now = options.now ?? Date.now();
  const result: FlushResult = { uploaded: [], failed: [], skipped: 0 };
  const done = new Set<string>();
  const retried = new Map<string, QueueItem>();
  for (const item of loadQueue()) {
    if (!options.force && item.nextAttemptAt > now) {
      result.skipped += 1;
      continue;
    }
    try {
      await folder.write(await resolveUploadPath(folder, uploadPath(item.workerId), options.retryDelayMs), item.fileName, await buildContent(item.exportId));
      result.uploaded.push(item.fileName);
      done.add(item.exportId);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      const attempts = item.attempts + 1;
      result.failed.push({ fileName: item.fileName, error });
      retried.set(item.exportId, { ...item, attempts, lastError: error, nextAttemptAt: now + backoffMs(attempts) });
    }
  }
  // Se relee la cola: mientras se subía pudo cerrarse otra jornada.
  saveQueue(loadQueue().filter(item => !done.has(item.exportId)).map(item => retried.get(item.exportId) ?? item));
  return result;
}

// ---------- Estado visible ----------

export interface SyncState {
  folderUri: string | null;
  folderName: string | null;
  lastUploadAt: string | null;
  lastUploadFile: string | null;
  lastDownloadAt: string | null;
  lastDownloadSnapshotId: string | null;
  lastError: string | null;
  /** Falló el intercambio de avances (null si la última vuelta salió bien). */
  lastAdvanceError: string | null;
  /** Nombre del último inventario aplicado y huella de su contenido. */
  lastInventoryName: string | null;
  lastInventoryKey: string | null;
  lastInventoryAppliedAt: string | null;
  /** Fecha («generated_on») que trae ese inventario. */
  lastInventoryGeneratedOn: string | null;
  /** Por qué falló la última bajada (null si salió bien). */
  lastDownloadError: string | null;
  /** Jornadas sin confirmar que el PC apartó, con su motivo. */
  rejections: PcRejection[];
  /** El PC tiene vendedores, pero ninguno con el ID de este celular: no llegan sus tiendas. */
  notOnPc: boolean;
  /** Última revisión de la carpeta sin errores. */
  lastSyncOkAt?: string | null;
}

const EMPTY: SyncState = {
  folderUri: null, folderName: null, lastUploadAt: null, lastUploadFile: null,
  lastDownloadAt: null, lastDownloadSnapshotId: null, lastError: null, lastAdvanceError: null,
  lastInventoryName: null, lastInventoryKey: null, lastInventoryAppliedAt: null,
  lastInventoryGeneratedOn: null, lastDownloadError: null, rejections: [], notOnPc: false,
};

/** El estado cambió: la tarjeta se vuelve a leer (la bajada corre en segundo plano). */
export const SYNC_STATE_CHANGED = 'cashflow:syncstate';

export const loadSyncState = (): SyncState => ({ ...EMPTY, ...(readStored<Partial<SyncState>>(STATE_KEY) ?? {}) });
export const patchSyncState = (patch: Partial<SyncState>): SyncState => {
  const state = { ...loadSyncState(), ...patch };
  writeStored(STATE_KEY, state);
  globalThis.dispatchEvent?.(new Event(SYNC_STATE_CHANGED));
  return state;
};

/** Texto para el vendedor: Drive acepta la escritura local y sube después, así que no se afirma que el PC ya lo tiene. */
export function uploadStatusText(state: Pick<SyncState, 'lastUploadAt' | 'lastUploadFile'>, pending: number): { text: string; hint: string | null } | null {
  if (pending > 0) {
    return { text: `${pending} jornada(s) pendiente(s) por guardar en la carpeta.`, hint: null };
  }
  if (!state.lastUploadAt) return null;
  return {
    text: 'Guardado en Drive; llegará al PC cuando Drive suba el archivo.',
    hint: 'Si no llega, abre Drive y revisa que no esté pendiente de subir. Si usa «Transfer files only over Wi-Fi» (solo Wi-Fi), la subida queda en pausa: apágalo en Drive > Ajustes > Uso de datos.',
  };
}

// ---------- Descarga ----------

const isJson = (name: string) => name.endsWith('.json') && !name.endsWith(PART_SUFFIX);

/** El más reciente por fecha de la carpeta y, a igual fecha, por nombre (llevan fecha y hora). */
export function newestFile(entries: FolderEntry[], prefix: string): FolderEntry | null {
  const matches = entries.filter(entry => !entry.isDir && entry.name.startsWith(prefix) && isJson(entry.name));
  matches.sort((a, b) => b.lastModified - a.lastModified || b.name.localeCompare(a.name));
  return matches[0] ?? null;
}

/** Carpetas donde se busca, de la más específica a la general. */
export const inventoryPaths = (workerId: string): string[][] => [
  ['inventario', 'por_vendedor', safeId(workerId)],
  ['inventario'],
];
export const configPaths = (workerId: string): string[][] => [
  ['inventario', 'por_vendedor', safeId(workerId)],
  ['configuracion', safeId(workerId)],
  ['inventario'],
];

export interface Download {
  path: string[];
  name: string;
  content: string;
}

/** Primer archivo con ese prefijo, buscando de la carpeta más específica a la general. */
export async function findLatest(folder: SyncFolder, paths: string[][], prefix: string): Promise<Download | null> {
  for (const path of paths) {
    const entry = newestFile(await folder.list(path), prefix);
    if (entry) return { path, name: entry.name, content: await folder.read(path, entry.name) };
  }
  return null;
}

/**
 * Huella del archivo (FNV-1a de 32 bits). El `snapshot_id` del PC identifica el catálogo de
 * precios, no el stock: dos publicaciones con otras existencias traen el mismo `snapshot_id`.
 */
export function contentKey(name: string, content: string): string {
  return `${name}:${content.length}:${fnv1a(content).toString(16)}`;
}

export interface PullDeps {
  workerId: string;
  /** Huella del último inventario aplicado en este celular (null si ninguno). */
  lastInventoryKey?(): string | null;
  /** Nombre del último inventario aplicado: uno anterior no lo pisa. */
  lastInventoryName?(): string | null;
  currentSnapshotId(): Promise<string | undefined>;
  applyInventory(raw: unknown): Promise<{ generatedOn: string; updated: number }>;
  /** Recibe el texto de un Configuracion_*.json; lo valida y lo guarda solo si es de este vendedor (devuelve true). */
  applySetup(text: string): boolean;
}

export interface PullResult {
  inventory: 'applied' | 'unchanged' | 'missing' | 'error';
  snapshotId?: string;
  inventoryName?: string;
  inventoryKey?: string;
  generatedOn?: string;
  setup: 'applied' | 'missing' | 'error';
  errors: string[];
}

const MAX_SETUP_CANDIDATES = 20;
/** Fecha y hora que el PC pone en el nombre; null si el nombre no la trae. */
const inventoryStamp = (name: string | null | undefined): string | null =>
  /^Inventario_(\d{4}-\d{2}-\d{2}_\d{2}-\d{2})\.json$/.exec(name ?? '')?.[1] ?? null;
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Baja el inventario más reciente y la configuración propia. Cada parte falla
 * por separado: sin red o con un archivo dañado la app sigue con el último inventario.
 */
export async function pullFromFolder(folder: SyncFolder, deps: PullDeps): Promise<PullResult> {
  const result: PullResult = { inventory: 'missing', setup: 'missing', errors: [] };
  try {
    const file = await findLatest(folder, inventoryPaths(deps.workerId), 'Inventario_');
    if (file) {
      const raw: unknown = JSON.parse(file.content);
      const snapshotId = (raw as { snapshot_id?: unknown } | null)?.snapshot_id;
      if (typeof snapshotId === 'string') result.snapshotId = snapshotId;
      result.inventoryName = file.name;
      result.inventoryKey = contentKey(file.name, file.content);
      // Mismo snapshot_id NO basta: no cambia aunque cambie el stock. Se compara también el archivo.
      const sameFile = result.inventoryKey === (deps.lastInventoryKey?.() ?? null);
      // Si la base del celular se vació (otro snapshot_id), se vuelve a aplicar aunque el archivo sea el mismo.
      const sameSnapshot = typeof snapshotId !== 'string' || snapshotId === await deps.currentSnapshotId();
      // Drive puede mostrar tarde un archivo viejo: no reemplaza a uno más nuevo.
      const stamp = inventoryStamp(file.name);
      const last = inventoryStamp(deps.lastInventoryName?.());
      const older = stamp !== null && last !== null && stamp < last
        && await deps.currentSnapshotId() !== undefined;
      if (older || (sameFile && sameSnapshot)) {
        result.inventory = 'unchanged';
      } else {
        result.generatedOn = (await deps.applyInventory(raw)).generatedOn;
        result.inventory = 'applied';
      }
    }
  } catch (cause) {
    result.inventory = 'error';
    result.errors.push(`Inventario: ${message(cause)}`);
  }
  try {
    // Varios vendedores pueden compartir carpeta: se toma el más reciente que sea de este.
    search: for (const path of configPaths(deps.workerId)) {
      const entries = (await folder.list(path))
        .filter(entry => !entry.isDir && entry.name.startsWith('Configuracion_') && isJson(entry.name))
        .sort((a, b) => b.lastModified - a.lastModified || b.name.localeCompare(a.name))
        .slice(0, MAX_SETUP_CANDIDATES);
      for (const entry of entries) {
        try {
          if (deps.applySetup(await folder.read(path, entry.name))) {
            result.setup = 'applied';
            break search;
          }
        } catch (cause) {
          // Un archivo ajeno o dañado no impide leer el siguiente.
          result.setup = 'error';
          result.errors.push(`Configuración ${entry.name}: ${message(cause)}`);
        }
      }
    }
  } catch (cause) {
    result.setup = 'error';
    result.errors.push(`Configuración: ${message(cause)}`);
  }
  return result;
}
