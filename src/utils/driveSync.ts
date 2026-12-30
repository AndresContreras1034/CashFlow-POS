/**
 * Sincronización por carpeta de Drive (lado celular). Sin servidor: el celular
 * lee y escribe la carpeta `CashFlow-Sync` y el PC hace lo mismo.
 * Contrato en `docs/SINCRONIZACION-DRIVE-CELULAR.md`.
 */
import { isOlderInventory, snapshotBaseOf } from './inventoryBase';
import type { SignedWorkdayFile } from './signedWorkday';
import { readStored, writeStored } from './mobileStorage';
import type { PcRejection } from './pcRejections';
import type { WorkdayExport } from '../types/workforce';
import { AGENDA_FILE, MAX_AGENDA_BYTES } from './agenda';

export const PART_SUFFIX = '.part';

export interface FolderEntry {
  name: string;
  isDir: boolean;
  /** Milisegundos desde 1970; 0 si la carpeta no lo informa. */
  lastModified: number;
  size: number;
}

/** Una operación dentro de `batch` (mismo formato que manda el script de Drive). */
export type BatchOp =
  | { command: 'list'; path: string[] }
  | { command: 'read'; path: string[]; name: string }
  | { command: 'write'; path: string[]; name: string; content: string; replace?: boolean };

/** Resultado de una operación: lo mismo que devolvería sola, o su error. */
export type BatchResult =
  | { ok: true; entries?: FolderEntry[]; content?: string; result?: 'created' | 'exists' }
  | { ok: false; error: string };

/** Lo mínimo que se le pide a la carpeta de sincronización (hoy, el script de Drive por HTTPS). */
export interface SyncFolder {
  /** Varias operaciones en una sola llamada (máximo 25 por llamada; las parte solas). Un error no tumba las demás. */
  batch?(ops: BatchOp[]): Promise<BatchResult[]>;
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

/** Ejecuta las operaciones una por una (como antes de existir `batch`); cada error queda en su resultado. */
export async function runOpsOneByOne(folder: Pick<SyncFolder, 'list' | 'read' | 'write'>, ops: BatchOp[]): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  for (const op of ops) {
    try {
      if (op.command === 'list') results.push({ ok: true, entries: await folder.list(op.path) });
      else if (op.command === 'read') results.push({ ok: true, content: await folder.read(op.path, op.name) });
      else results.push({ ok: true, result: await folder.write(op.path, op.name, op.content, op.replace) });
    } catch (cause) {
      results.push({ ok: false, error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return results;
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
 * La ruta de subida tal cual. El script de Drive busca la carpeta por su nombre y la crea
 * una sola vez (con candado), así que ya no hay que listar antes ni esperar por duplicadas.
 */
export async function resolveUploadPath(_folder: SyncFolder, path: string[], _retryDelayMs?: number): Promise<string[]> {
  return [...path];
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
  /** Solo con el transporte «relé»: ya está en el relé y se espera su `acked` antes de borrar la copia. Drive lo ignora. */
  relay?: { id: string; status: string; sentAt: number; checkedAt: number };
  /** Modo «ambos»: Drive ya lo tiene. Se borra la copia cuando todos los transportes activos terminaron. */
  driveDone?: boolean;
  /** Modo «ambos»: el relé ya lo confirmó (`acked`) o no puede llevarlo (pesa más que su tope). */
  relayDone?: boolean;
  /** Modo «ambos»: reintentos propios de Drive (para que un relé caído no retrase a Drive ni al revés). */
  drive?: { attempts: number; nextAttemptAt: number; lastError?: string };
}

/**
 * ¿Ya terminaron todos los transportes activos? Con uno solo, el envío borra la copia por su cuenta;
 * esto cubre el caso «ambos» y el cambio de transporte con copias a medias.
 */
export const isSettled = (item: QueueItem, senders: { drive: boolean; relay: boolean }): boolean =>
  (senders.drive || senders.relay)
  && (!senders.drive || item.driveDone === true)
  && (!senders.relay || item.relayDone === true)
  && (item.driveDone === true || item.relayDone === true);

/** Quita de la cola lo que ya salió por todos los transportes activos. */
export const pruneSettled = (senders: { drive: boolean; relay: boolean }): void => {
  const queue = loadQueue();
  const kept = queue.filter(item => !isSettled(item, senders));
  if (kept.length !== queue.length) saveQueue(kept);
};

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

/** Mismo texto (tolerando que Drive cambie los saltos de línea). */
const sameContent = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

/** Un solo envío a la vez: dos a la vez escribían el mismo archivo y se pisaban la cola. */
let flushing: Promise<unknown> = Promise.resolve();

/**
 * Intenta subir lo que está en la cola. Lo subido sale de la cola; lo que falla
 * se queda con su contador y la hora del próximo intento. `force` ignora la espera.
 */
export function flushQueue(
  folder: SyncFolder,
  buildContent: (exportId: string) => Promise<string>,
  options: { force?: boolean; now?: number; retryDelayMs?: number; alsoRelay?: boolean } = {},
): Promise<FlushResult> {
  const run = flushing.then(() => flushNow(folder, buildContent, options));
  flushing = run.catch(() => undefined);
  return run;
}

async function flushNow(
  folder: SyncFolder,
  buildContent: (exportId: string) => Promise<string>,
  options: { force?: boolean; now?: number; retryDelayMs?: number; alsoRelay?: boolean } = {},
): Promise<FlushResult> {
  const now = options.now ?? Date.now();
  const dual = options.alsoRelay === true;
  const result: FlushResult = { uploaded: [], failed: [], skipped: 0 };
  const done = new Set<string>();
  const retried = new Map<string, { attempts: number; lastError: string; nextAttemptAt: number }>();
  for (const item of loadQueue()) {
    if (dual && item.driveDone) continue; // ya está en Drive; lo que falta es del relé
    const due = dual ? item.drive?.nextAttemptAt ?? 0 : item.nextAttemptAt;
    if (!options.force && due > now) {
      result.skipped += 1;
      continue;
    }
    try {
      const path = await resolveUploadPath(folder, uploadPath(item.workerId), options.retryDelayMs);
      const content = await buildContent(item.exportId);
      if (await folder.write(path, item.fileName, content) === 'exists') {
        // El nombre es predecible: quien tenga la clave pudo crear antes un archivo ajeno. Solo se
        // da por enviado si lo que hay en Drive es idéntico; no se sobrescribe (el script no deja
        // reemplazar Jornada_*) y el PC verá ese archivo ajeno como rechazo.
        const remote = await folder.read(path, item.fileName);
        if (!sameContent(remote, content)) {
          throw new Error('En Drive ya existe un archivo con este nombre y su contenido es distinto. Avisa al administrador: debe borrarlo de la carpeta.');
        }
      }
      result.uploaded.push(item.fileName);
      done.add(item.exportId);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      const attempts = (dual ? item.drive?.attempts ?? 0 : item.attempts) + 1;
      result.failed.push({ fileName: item.fileName, error });
      retried.set(item.exportId, { attempts, lastError: error, nextAttemptAt: now + backoffMs(attempts) });
    }
  }
  // Se relee la cola: mientras se subía pudo cerrarse otra jornada (o el relé confirmó otra a la vez).
  saveQueue(loadQueue().flatMap((item): QueueItem[] => {
    if (done.has(item.exportId)) {
      // Con el relé también activo, la copia se queda hasta que él confirme.
      return dual && !item.relayDone ? [{ ...item, driveDone: true, drive: undefined }] : [];
    }
    const failure = retried.get(item.exportId);
    if (!failure) return [item];
    return [dual ? { ...item, drive: failure } : { ...item, ...failure }];
  }));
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
  /** Cuántos productos traía ese inventario (null = no se sabe; 0 = llegó vacío). */
  lastInventoryProducts?: number | null;
  /** Por qué falló la última bajada (null si salió bien). */
  lastDownloadError: string | null;
  /** Jornadas sin confirmar que el PC apartó, con su motivo. */
  rejections: PcRejection[];
  /** Cuántas veces el PC rechazó cada jornada sin confirmar (por `export_id`); pasado el límite ya no se reenvía (H-11). */
  rejectionTimes?: Record<string, number>;
  /** El PC tiene vendedores, pero ninguno con el ID de este celular: no llegan sus tiendas. */
  notOnPc: boolean;
  /** Última revisión de la carpeta sin errores. */
  lastSyncOkAt?: string | null;
  /** Mayor `snapshot_seq` de inventario aplicado, por cualquier camino (H-08). Un inventario con uno menor o igual no se aplica. */
  lastSnapshotSeq?: number | null;
  /** Lo mismo por canal, solo informativo. */
  lastSnapshotSeqDrive?: number | null;
  lastSnapshotSeqRelay?: number | null;
  /** `generated_at` del último inventario aplicado que lo traía. */
  lastInventoryGeneratedAt?: string | null;
  /** `base_id` del último inventario aplicado que lo traía. */
  lastBaseId?: string | null;
}

/** `snapshot_seq` del inventario (monotónico, lo pone el PC); null si el PC es viejo o el valor no sirve. */
export const snapshotSeqOf = (raw: unknown): number | null => {
  const value = (raw as { snapshot_seq?: unknown } | null)?.snapshot_seq;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
};

/**
 * ¿Es de otra base del PC que la última anotada? Entonces el número no compara y decide la base de datos
 * (un cambio de `base_id` pasa por encima del orden).
 */
export const isOtherBase = (raw: unknown, lastBaseId: string | null | undefined): boolean => {
  const base = snapshotBaseOf(raw);
  return base !== null && !!lastBaseId && base !== lastBaseId;
};

/** Anota la base recién aplicada; si cambió, el número de orden empieza de nuevo. */
export function recordAppliedBase(raw: unknown): void {
  const base = snapshotBaseOf(raw);
  if (base === null || loadSyncState().lastBaseId === base) return;
  patchSyncState({ lastBaseId: base, lastSnapshotSeq: snapshotSeqOf(raw), lastSnapshotSeqDrive: null, lastSnapshotSeqRelay: null });
}

/** ¿Este inventario es más viejo (o el mismo) que el último aplicado? Sin el campo (PC viejo) nunca lo es. */
export const isStaleSnapshot = (seq: number | null, lastApplied: number | null | undefined): boolean =>
  seq !== null && typeof lastApplied === 'number' && Number.isFinite(lastApplied) && seq <= lastApplied;

/** Recuerda el mayor `snapshot_seq` aplicado (global y del canal). Nunca baja. */
export function recordSnapshotSeq(channel: 'drive' | 'relay', raw: unknown): void {
  const seq = snapshotSeqOf(raw);
  if (seq === null) return;
  const state = loadSyncState();
  const channelKey = channel === 'drive' ? 'lastSnapshotSeqDrive' : 'lastSnapshotSeqRelay';
  const generatedAt = (raw as { generated_at?: unknown } | null)?.generated_at;
  patchSyncState({
    lastSnapshotSeq: Math.max(state.lastSnapshotSeq ?? 0, seq),
    [channelKey]: Math.max(state[channelKey] ?? 0, seq),
    ...(typeof generatedAt === 'string' ? { lastInventoryGeneratedAt: generatedAt.slice(0, 40) } : {}),
  });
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

/** Lo último leído de cada archivo: si Drive informa la misma fecha y tamaño, no se vuelve a bajar. */
const readCache = new Map<string, { lastModified: number; size: number; content: string }>();

/** Lee un archivo; si Drive informa la misma fecha y tamaño que la última vez, no lo baja otra vez. */
export async function readCached(folder: SyncFolder, path: string[], entry: FolderEntry): Promise<string> {
  const key = `${path.join('/')}/${entry.name}`;
  const cached = readCache.get(key);
  // Sin fecha (0) no se confía: se baja siempre.
  if (cached && entry.lastModified > 0 && cached.lastModified === entry.lastModified && cached.size === entry.size) {
    return cached.content;
  }
  const content = await folder.read(path, entry.name);
  readCache.set(key, { lastModified: entry.lastModified, size: entry.size, content });
  return content;
}

/** Primer archivo con ese prefijo, buscando de la carpeta más específica a la general. */
export async function findLatest(
  folder: SyncFolder, paths: string[][], prefix: string,
  list: (path: string[]) => Promise<FolderEntry[]> = path => folder.list(path),
): Promise<Download | null> {
  for (const path of paths) {
    const entry = newestFile(await list(path), prefix);
    if (!entry) continue;
    return { path, name: entry.name, content: await readCached(folder, path, entry) };
  }
  return null;
}

/** Solo para las pruebas. */
export const clearReadCache = (): void => readCache.clear();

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
  /** Mayor `snapshot_seq` ya aplicado (de Drive o del relé): uno menor o igual no se aplica (H-08). */
  lastSnapshotSeq?(): number | null;
  /** `base_id` del último inventario aplicado. */
  lastBaseId?(): string | null;
  currentSnapshotId(): Promise<string | undefined>;
  applyInventory(raw: unknown): Promise<{ generatedOn: string; updated: number; received?: number }>;
  /** Recibe el texto de un Configuracion_*.json; lo valida y lo guarda solo si es de este vendedor (devuelve true). */
  applySetup(text: string): boolean;
  /**
   * Recibe el texto de un `agenda.json`. Opcional y aditivo: un PC viejo no lo publica.
   * 'applied' = agenda nueva guardada; 'unchanged' = ya la teníamos; false = es de otro trabajador.
   */
  applyAgenda?(text: string): Promise<'applied' | 'unchanged' | false>;
}

export interface PullResult {
  inventory: 'applied' | 'unchanged' | 'missing' | 'error';
  snapshotId?: string;
  inventoryName?: string;
  inventoryKey?: string;
  generatedOn?: string;
  /** `snapshot_seq` del inventario aplicado (solo si el PC lo envía). */
  snapshotSeq?: number;
  /** `base_id` del inventario aplicado (solo si el PC lo envía). */
  baseId?: string;
  /** Productos que traía el inventario aplicado (0 = llegó vacío). */
  inventoryProducts?: number;
  setup: 'applied' | 'missing' | 'error';
  /** Agenda semanal del trabajador. Aparte de `errors`: una agenda dañada no es una falla de la sincronización. */
  agenda?: 'applied' | 'unchanged' | 'missing' | 'error';
  agendaError?: string;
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
  // Todas las carpetas se listan a la vez (una sola llamada si la carpeta junta pedidos) y cada una una sola vez.
  const listings = new Map<string, Promise<FolderEntry[]>>();
  const list = (path: string[]): Promise<FolderEntry[]> => {
    const key = path.join('/');
    let listing = listings.get(key);
    if (!listing) {
      listing = folder.list(path);
      listing.catch(() => undefined);
      listings.set(key, listing);
    }
    return listing;
  };
  const paths = [...inventoryPaths(deps.workerId), ...configPaths(deps.workerId)];
  for (const path of paths) void list(path);

  const inventoryErrors: string[] = [];
  const pullInventory = async (): Promise<void> => {
    try {
      const file = await findLatest(folder, inventoryPaths(deps.workerId), 'Inventario_', list);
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
        // El PC numera cada inventario (`snapshot_seq`, monotónico): uno menor o igual al ya aplicado, por Drive o por el
        // relé, no pisa al nuevo. Sin el campo (PC viejo) solo valen los guardias de arriba. Con la base vacía sí se aplica.
        const seq = snapshotSeqOf(raw);
        const hasBase = await deps.currentSnapshotId() !== undefined;
        // Se vuelve a leer justo antes de aplicar (sin esperas en medio): el relé pudo aplicar uno más nuevo mientras
        // tanto. La base de datos lo comprueba otra vez dentro de su cola de escrituras.
        const otherBase = isOtherBase(raw, deps.lastBaseId?.());
        const staleSeq = !otherBase && isStaleSnapshot(seq, deps.lastSnapshotSeq?.()) && hasBase;
        if ((older && !otherBase) || staleSeq || (sameFile && sameSnapshot)) {
          result.inventory = 'unchanged';
        } else {
          try {
            const applied = await deps.applyInventory(raw);
            result.generatedOn = applied.generatedOn;
            if (seq !== null) result.snapshotSeq = seq;
            const base = snapshotBaseOf(raw);
            if (base !== null) result.baseId = base;
            result.inventoryProducts = applied.received ?? applied.updated;
            result.inventory = 'applied';
          } catch (cause) {
            if (!isOlderInventory(cause)) throw cause;
            result.inventory = 'unchanged';
          }
        }
      }
    } catch (cause) {
      result.inventory = 'error';
      inventoryErrors.push(`Inventario: ${message(cause)}`);
    }
  };
  const setupErrors: string[] = [];
  const pullSetup = async (): Promise<void> => {
    try {
      // Varios vendedores pueden compartir carpeta: se toma el más reciente que sea de este.
      search: for (const path of configPaths(deps.workerId)) {
        const entries = (await list(path))
          .filter(entry => !entry.isDir && entry.name.startsWith('Configuracion_') && isJson(entry.name))
          .sort((a, b) => b.lastModified - a.lastModified || b.name.localeCompare(a.name))
          .slice(0, MAX_SETUP_CANDIDATES);
        for (const entry of entries) {
          try {
            if (deps.applySetup(await readCached(folder, path, entry))) {
              result.setup = 'applied';
              break search;
            }
          } catch (cause) {
            // Un archivo ajeno o dañado no impide leer el siguiente.
            result.setup = 'error';
            setupErrors.push(`Configuración ${entry.name}: ${message(cause)}`);
          }
        }
      }
    } catch (cause) {
      result.setup = 'error';
      setupErrors.push(`Configuración: ${message(cause)}`);
    }
  };
  const pullAgenda = async (): Promise<void> => {
    if (!deps.applyAgenda) return;
    result.agenda = 'missing';
    try {
      // La carpeta de configuración primero; un PC sin agenda simplemente no tiene el archivo.
      search: for (const path of configPaths(deps.workerId)) {
        const entries = (await list(path))
          .filter(entry => !entry.isDir && entry.name.toLocaleLowerCase('en') === AGENDA_FILE && entry.size <= MAX_AGENDA_BYTES)
          .sort((a, b) => b.lastModified - a.lastModified)
          .slice(0, MAX_SETUP_CANDIDATES);
        for (const entry of entries) {
          const outcome = await deps.applyAgenda(await readCached(folder, path, entry));
          if (outcome) { result.agenda = outcome; break search; }
        }
      }
    } catch (cause) {
      result.agenda = 'error';
      result.agendaError = message(cause);
    }
  };
  // Inventario, configuración y agenda a la vez: sus lecturas también salen juntas.
  await Promise.all([pullInventory(), pullSetup(), pullAgenda()]);
  result.errors.push(...inventoryErrors, ...setupErrors);
  return result;
}
