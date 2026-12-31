/** Conexión directa con Drive (script de la cuenta del negocio) y orquestación de subida/bajada. */
import { invoke } from '@tauri-apps/api/core';
import { uploadPath, resolveUploadPath,
  safeId, enqueue, newestFile, flushQueue, loadQueue, stripDuplicateSuffix, loadSyncState, patchSyncState, pullFromFolder, saveQueue, signedContent, recordSnapshotSeq,
  runOpsOneByOne, type BatchOp, type BatchResult, type FlushResult, type FolderEntry, type PullResult, type SyncFolder,
} from '../utils/driveSync';
import { pendingDepartures } from '../utils/visitLog';
import { buildLiveDay, colombiaDay } from '../utils/liveDay';
import { notify } from '../utils/notifications';
import { driveLinkFolder, isDriveLink, MAX_BATCH_OPS, parseDriveLink } from '../utils/driveLink';
import { readStored, writeStored } from '../utils/mobileStorage';
import { isMobileApp } from '../utils/mobileMode';
import { readRejections } from '../utils/pcRejections';
import { signWorkdays } from '../utils/signedWorkday';
import { saveAdminEmail } from '../utils/workdayFile';
import { getWorkerProfile, saveMobileBusiness, saveWorkerProfile } from '../utils/workerProfile';
import { parseAgenda } from '../utils/agenda';
import { saveAgendaStatus } from '../utils/agendaStatus';
import { parseWorkerSetup, type WorkerSetup } from '../utils/workerSetupFile';
import type { WorkdayExport } from '../types/workforce';
import { advanceAlreadyPublished, clearPeers, exchangeAdvances, loadPeers } from '../utils/advances';
import { runCoalesced } from '../utils/driveBatcher';
import { SEND_DEBOUNCE_MS, clearActivity, isHeld, noteActivity, sealDueAt, type PendingCounts } from '../utils/sendSchedule';
import { driveOn, relayOn } from '../utils/transport';
import { relayFlush, relayPull } from './relaySync.service';
import {
  advanceSales, saveAgenda, closeWorkday, getPendingSummary, getSale, listReports, listSales, listStores, applyInventory, claimWorkerId, dropSetAsideFromQueue, currentSnapshotId, getWorkdayExport, refreshProducts, unconfirmedWorkdays,
} from './mobileApp.service';

type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const call: Call = (command, args = {}) => invoke('sync_folder', { command, args });

/** Conexión directa: se prueba el código antes de guardarlo. */
export async function connectDrive(code: string): Promise<void> {
  const { url, key } = parseDriveLink(code);
  const link = `${url}#${key}`;
  await driveLinkFolder(link).list([]);
  await useFolder(link, 'Drive (conexión directa)');
}

async function useFolder(folderUri: string, folderName: string | null): Promise<void> {
  patchSyncState({
    folderUri, folderName, lastError: null, lastAdvanceError: null,
    lastInventoryName: null, lastInventoryKey: null, rejections: [], rejectionTimes: {}, notOnPc: false,
    // Otra carpeta puede ser de otro PC (otra numeración de inventarios): se empieza de cero.
    lastSnapshotSeq: null, lastSnapshotSeqDrive: null, lastSnapshotSeqRelay: null,
  });
  // Lo cerrado antes de conectar (o perdido) también debe subir; repetir es seguro.
  saveQueue((await unconfirmedWorkdays()).reduce(enqueueOne, loadQueue()));
}

/** Número de un ID automático «V003» (null si no tiene esa forma). */
const autoIdNumber = (name: string): number | null => {
  const match = /^V(\d+)$/i.exec(stripDuplicateSuffix(name));
  return match ? Number(match[1]) : null;
};
const formatAutoId = (n: number): string => `V${String(n).padStart(3, '0')}`;

/** Para comparar nombres: sin tildes, mayúsculas ni espacios de más (como el PC). */
const sameName = (value: string) =>
  value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-CO').trim().replace(/\s+/g, ' ');

/** Los vendedores creados en el PC, según sus `configuracion/<id>/Configuracion_*.json`. */
async function readPcWorkers(folder: SyncFolder, dirs: FolderEntry[]): Promise<WorkerSetup[]> {
  const setups: WorkerSetup[] = [];
  for (const dir of dirs.filter(entry => entry.isDir).slice(0, 100)) {
    const file = newestFile(await folder.list(['configuracion', dir.name]), 'Configuracion_');
    if (!file) continue;
    try {
      setups.push(parseWorkerSetup(await folder.read(['configuracion', dir.name], file.name)));
    } catch {
      // Un archivo dañado no impide revisar los demás.
    }
  }
  return setups;
}

/** El de ese nombre; o el único cuyo nombre contiene todas las palabras («Andres» → «Andres Contreras»). */
function matchPcWorker(setups: WorkerSetup[], name: string): WorkerSetup | null {
  const wanted = sameName(name);
  const exact = setups.find(setup => sameName(setup.worker.name) === wanted);
  if (exact) return exact;
  const words = wanted.split(' ').filter(Boolean);
  if (words.length === 0) return null;
  const partial = setups.filter(setup => {
    const theirs = sameName(setup.worker.name).split(' ');
    return words.every(word => theirs.includes(word));
  });
  return partial.length === 1 ? partial[0] : null;
}

async function findPcWorker(folder: SyncFolder, dirs: FolderEntry[], name: string): Promise<WorkerSetup | null> {
  return matchPcWorker(await readPcWorkers(folder, dirs), name);
}

/** Nombres que el PC tiene, para escoger con un toque. */
export async function listPcWorkerNames(): Promise<string[]> {
  const folder = await openFolder();
  if (!folder) return [];
  const setups = await readPcWorkers(folder, await folder.list(['configuracion']));
  return setups.map(setup => setup.worker.name);
}

/** El celular pasa a ser ese vendedor del PC (falla si hay ventas sin confirmar de otro ID). */
async function adoptPcWorker(setup: WorkerSetup): Promise<void> {
  await claimWorkerId(setup.worker.id);
  saveWorkerProfile(setup.worker.id, setup.worker.name);
  saveMobileBusiness({ name: setup.businessName, phone: setup.businessPhone });
  if (setup.adminEmail) saveAdminEmail(setup.adminEmail);
  // El inventario se vuelve a aplicar para traer las tiendas de este vendedor.
  // También se olvida la numeración: el mismo inventario debe volver a aplicarse para traer las tiendas del vendedor nuevo.
  patchSyncState({ lastInventoryKey: null, lastInventoryName: null, notOnPc: false, rejections: [], lastSnapshotSeq: null, lastSnapshotSeqDrive: null, lastSnapshotSeqRelay: null });
}

/** Si el ID del celular no existe en el PC, adopta el vendedor del mismo nombre o avisa. */
export async function checkPcIdentity(shared?: SyncFolder): Promise<void> {
  if (!isMobileApp() || !loadSyncState().folderUri) return;
  try {
    const folder = shared ?? await openFolder();
    if (!folder) return;
    const dirs = (await folder.list(['configuracion'])).filter(entry => entry.isDir);
    const { id, name } = getWorkerProfile();
    if (dirs.length === 0 || dirs.some(dir => dir.name === safeId(id))) {
      patchSyncState({ notOnPc: false });
      return;
    }
    const setup = await findPcWorker(folder, dirs, name);
    if (setup) await adoptPcWorker(setup);
    else patchSyncState({ notOnPc: true });
  } catch (cause) {
    patchSyncState({ lastError: message(cause) });
  }
}

/** El vendedor escribe su nombre como está en el PC para recuperar sus tiendas. */
export async function linkPcWorker(name: string): Promise<string> {
  const folder = await openFolder();
  if (!folder) throw new Error('Primero conecta con Drive.');
  const setup = await findPcWorker(folder, await folder.list(['configuracion']), name);
  if (!setup) throw new Error('El PC no tiene un vendedor con ese nombre. Escribe el nombre completo, como aparece allí.');
  await adoptPcWorker(setup);
  await syncCycle(true);
  return setup.worker.name;
}

/** Tope de espera de la lista de vendedores del primer ingreso (con un reintento inmediato). Con muchos vendedores ya registrados la lista pesa y 8 s no alcanzaba: salía «Drive tarda en responder» justo al escribir un nombre ya registrado. */
const REGISTER_TIMEOUT_MS = 40_000;
/** Escribir el perfil no se repite solo (podría reservar dos números): se le da más margen. */
const RESERVE_TIMEOUT_MS = 20_000;
const ROSTER_TTL_MS = 90_000;

/** Lo que el primer ingreso necesita saber de Drive: vendedores del PC y perfiles ya reservados. */
interface Roster {
  pcDirs: FolderEntry[];
  pcSetups: WorkerSetup[];
  jornadas: Array<{ dir: FolderEntry; files: FolderEntry[]; profileName: string | null }>;
}

let rosterCache: { link: string; at: number; promise: Promise<Roster> } | null = null;
/** Solo para las pruebas. */
export const forgetRoster = (): void => { rosterCache = null; };

/** Varias órdenes en paralelo (tandas de 25 a la vez); sin `batch` se hacen una por una. */
async function runBatches(folder: SyncFolder, ops: BatchOp[]): Promise<BatchResult[]> {
  if (ops.length === 0) return [];
  if (!folder.batch) return runOpsOneByOne(folder, ops);
  const chunks: BatchOp[][] = [];
  for (let from = 0; from < ops.length; from += MAX_BATCH_OPS) chunks.push(ops.slice(from, from + MAX_BATCH_OPS));
  return (await Promise.all(chunks.map(chunk => folder.batch!(chunk)))).flat();
}

const entriesOf = (result: BatchResult | undefined): FolderEntry[] => (result?.ok ? result.entries ?? [] : []);

/** Tres vueltas a Drive en total (antes: una por carpeta de cada vendedor, en fila). Un error de la primera aborta. */
async function fetchRoster(link: string): Promise<Roster> {
  const folder = driveLinkFolder(link, { timeoutMs: REGISTER_TIMEOUT_MS, retries: 1 });
  const [pcList, jornadasList] = await runBatches(folder, [
    { command: 'list', path: ['configuracion'] }, { command: 'list', path: ['jornadas'] },
  ]);
  for (const result of [pcList, jornadasList]) if (!result.ok) throw new Error(result.error);
  const pcDirs = entriesOf(pcList).filter(entry => entry.isDir).slice(0, 100);
  const dirs = entriesOf(jornadasList).filter(entry => entry.isDir).slice(0, 50);

  const second = await runBatches(folder, [
    ...pcDirs.map((dir): BatchOp => ({ command: 'list', path: ['configuracion', dir.name] })),
    ...dirs.flatMap((dir): BatchOp[] => [
      { command: 'list', path: ['jornadas', dir.name] },
      { command: 'read', path: ['jornadas', dir.name], name: `Perfil_${stripDuplicateSuffix(dir.name)}.json` },
    ]),
  ]);
  const setupFiles = pcDirs.map((dir, index) => ({ dir, file: newestFile(entriesOf(second[index]), 'Configuracion_') }));
  const reads = await runBatches(folder, setupFiles.flatMap(({ dir, file }): BatchOp[] =>
    file ? [{ command: 'read', path: ['configuracion', dir.name], name: file.name }] : []));
  const pcSetups: WorkerSetup[] = [];
  let next = 0;
  for (const { file } of setupFiles) {
    if (!file) continue;
    const read = reads[next++];
    try {
      if (read?.ok && read.content !== undefined) pcSetups.push(parseWorkerSetup(read.content));
    } catch {
      // Un archivo dañado no impide revisar los demás.
    }
  }
  const jornadas = dirs.map((dir, index) => {
    const read = second[pcDirs.length + index * 2 + 1];
    let profileName: string | null = null;
    if (read?.ok && read.content !== undefined) {
      try {
        const data = JSON.parse(read.content) as { name?: unknown };
        if (typeof data.name === 'string') profileName = data.name;
      } catch {
        // Un perfil dañado no impide asignar un ID nuevo.
      }
    }
    return { dir, files: entriesOf(second[pcDirs.length + index * 2]), profileName };
  });
  return { pcDirs, pcSetups, jornadas };
}

function getRoster(link: string): Promise<Roster> {
  if (rosterCache && rosterCache.link === link && Date.now() - rosterCache.at < ROSTER_TTL_MS) return rosterCache.promise;
  const entry = { link, at: Date.now(), promise: fetchRoster(link) };
  rosterCache = entry;
  // Un fallo no se queda guardado: el siguiente intento vuelve a preguntar.
  entry.promise.catch(() => { if (rosterCache === entry) rosterCache = null; });
  return entry.promise;
}

/**
 * Mientras la persona escribe su nombre, ya se va leyendo la lista de Drive (no depende del nombre).
 * Cuando toca «Conectar» casi todo está listo. Sin código válido o sin red no hace nada.
 */
export function prefetchRoster(code: string): void {
  try {
    const { url, key } = parseDriveLink(code);
    void getRoster(`${url}#${key}`).catch(() => undefined);
  } catch {
    // Código incompleto: se avisa al conectar, no mientras escribe.
  }
}

/**
 * Primer uso sin archivo de configuración: el vendedor escribe su nombre y pega el código de conexión.
 * El ID es consecutivo (V001, V002…): se toma el siguiente libre de `jornadas/` y se reserva creando
 * `jornadas/<ID>/Perfil_<ID>.json`. Si ya existe un perfil con ese mismo nombre (reinstalación), se reutiliza su ID.
 * Necesita Drive (es la única forma de que dos celulares no reciban el mismo ID), pero con tope de espera
 * y la lista ya leída en segundo plano (`prefetchRoster`).
 */
export async function registerWorker(rawName: string, code: string): Promise<{ id: string; name: string }> {
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Escribe tu nombre.');
  if (name.length > 100) throw new Error('El nombre es muy largo (máximo 100 caracteres).');
  const { url, key } = parseDriveLink(code);
  const link = `${url}#${key}`;
  try {
    const result = await registerWith(link, name);
    // Ya quedó registrado: la lista guardada no vuelve a servir.
    forgetRoster();
    return result;
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith('Sin conexión con Drive')) {
      throw new Error('Drive tarda en responder. Revisa tu señal y toca «Conectar con Drive» otra vez; lo ya leído se conserva.');
    }
    throw cause;
  }
}

async function registerWith(link: string, name: string): Promise<{ id: string; name: string }> {
  const roster = await getRoster(link);
  // La clave y el script ya respondieron: ahora sí se guarda la conexión.
  await useFolder(link, 'Drive (conexión directa)');

  // Si el PC ya creó a este vendedor, manda su ID: a él están asignadas las tiendas.
  const fromPc = matchPcWorker(roster.pcSetups, name);
  if (fromPc) {
    await adoptPcWorker(fromPc);
    return fromPc.worker;
  }

  const wanted = sameName(name);
  /** Carpetas reservadas que quedaron vacías porque el registro no terminó. */
  const unused: number[] = [];
  for (const { dir, files, profileName } of roster.jornadas) {
    const number = autoIdNumber(dir.name);
    if (files.length === 0 && number !== null && dir.name === formatAutoId(number)
      && !roster.pcDirs.some(item => item.name === dir.name)) unused.push(number);
    if (profileName !== null && sameName(profileName) === wanted) {
      const id = stripDuplicateSuffix(dir.name);
      await claimWorkerId(id);
      saveWorkerProfile(id, name);
      return { id, name };
    }
  }
  const last = [...roster.jornadas.map(item => item.dir), ...roster.pcDirs]
    .reduce((max, dir) => Math.max(max, autoIdNumber(dir.name) ?? 0), 0);
  // Primero las vacías, para no gastar un número en cada intento.
  // 'exists': otro celular reservó ese número entre la lista y la escritura; se toma el siguiente.
  const candidates = [...unused.sort((a, b) => a - b), ...Array.from({ length: 20 }, (_, index) => last + 1 + index)];
  const writer = driveLinkFolder(link, { timeoutMs: RESERVE_TIMEOUT_MS });
  let id = '';
  for (const number of candidates) {
    const free = formatAutoId(number);
    const profile = JSON.stringify({ format: 'cashflow-worker-profile', id: free, name }, null, 2);
    if (await writer.write(['jornadas', free], `Perfil_${free}.json`, profile) !== 'exists') { id = free; break; }
  }
  if (!id) throw new Error('No se pudo reservar un ID. Intenta de nuevo.');
  await claimWorkerId(id);
  saveWorkerProfile(id, name);
  return { id, name };
}

export const forgetSyncFolder = async (): Promise<void> => {
  await call('stopLocation').catch(() => undefined);
  patchSyncState({ folderUri: null, folderName: null, lastError: null, lastAdvanceError: null, rejections: [], notOnPc: false });
  clearPeers();
  refreshProducts();
};

/** La conexión directa con Drive; null si no hay ninguna. */
async function openFolder(): Promise<SyncFolder | null> {
  const { folderUri } = loadSyncState();
  if (!folderUri) return null;
  if (!isDriveLink(folderUri)) {
    // Una carpeta elegida con el selector de Android (versión anterior): ya no se usa.
    patchSyncState({ folderUri: null, folderName: null, lastError: 'La carpeta del celular ya no se usa. Conecta con Drive de nuevo.' });
    return null;
  }
  // El script ya apunta a CashFlow-Sync: no hay que buscarla (una consulta menos).
  return driveLinkFolder(folderUri);
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Lo que se sube es el envoltorio firmado de siempre, generado de nuevo desde lo guardado. */
async function buildContent(exportId: string): Promise<string> {
  const file = await signWorkdays([await getWorkdayExport(exportId)]);
  return signedContent(file as Parameters<typeof signedContent>[0]);
}

/** Junta dos resultados de envío (cada archivo cuenta una vez aunque haya salido por los dos caminos). */
function mergeFlush(first: FlushResult | null, second: FlushResult | null): FlushResult | null {
  if (!first || !second) return first ?? second;
  return {
    uploaded: [...new Set([...first.uploaded, ...second.uploaded])],
    failed: [...first.failed, ...second.failed],
    skipped: Math.max(first.skipped, second.skipped),
  };
}

/**
 * Sube lo pendiente por el relé y por Drive (modo «ambos»: los dos, el PC deduplica por export_id; la copia local
 * se borra cuando todos los caminos activos terminaron). Sin ninguno vinculado queda en cola. `relayForce`: ignorar la
 * espera de reintentos del relé (por omisión igual que `force`).
 */
export async function uploadPending(force = false, relayForce = force): Promise<FlushResult | null> {
  if (!isMobileApp() || loadQueue().length === 0) return null;
  const viaRelay = relayOn();
  const viaDrive = driveOn();
  if (!viaRelay && !viaDrive) return null;
  const relayResult = viaRelay ? await relayFlush(relayForce) : null;
  if (!viaDrive) return relayResult;
  let folder: SyncFolder | null;
  try {
    folder = await openFolder();
  } catch (cause) {
    patchSyncState({ lastError: message(cause) });
    return relayResult;
  }
  if (!folder) return relayResult;
  const result = await flushQueue(folder, buildContent, { force, alsoRelay: viaRelay });
  const uploaded = result.uploaded[result.uploaded.length - 1];
  patchSyncState({
    ...(uploaded ? { lastUploadAt: new Date().toISOString(), lastUploadFile: uploaded } : {}),
    lastError: result.failed[0]?.error ?? null,
  });
  return mergeFlush(relayResult, result);
}

/** Al cerrar la jornada: se encola cada día y se intenta subir. El envío manual sigue disponible. */
export async function queueAndUpload(workdays: WorkdayExport[]): Promise<FlushResult | null> {
  if (!isMobileApp() || !(relayOn() || driveOn())) return null;
  saveQueue(workdays.reduce(enqueueOne, loadQueue()));
  // El avance va primero: el PC no puede importar la jornada antes de que los demás sepan cuál es.
  await syncAdvances();
  return uploadPending(true, false);
}
/** Deja las jornadas en la cola sin subirlas todavía: quedan aunque se cancele «compartir». */
export function queueWorkdays(workdays: readonly WorkdayExport[]): void {
  // Sin Drive ni relé nada vaciaría la cola: quien solo comparte archivos no tiene qué encolar.
  if (!isMobileApp() || !(relayOn() || driveOn())) return;
  saveQueue(workdays.reduce(enqueueOne, loadQueue()));
}
const enqueueOne = (queue: ReturnType<typeof loadQueue>, workday: WorkdayExport) => enqueue(queue, workday);

let sending: Promise<unknown> = Promise.resolve();
let resent = false;
/** Solo para las pruebas: vuelve a hacer el reenvío «de arranque». */
export const forgetResent = (): void => { resent = false; };

/** Veces que el PC puede rechazar la misma jornada antes de que el celular deje de reenviarla (H-11). */
export const MAX_PC_REJECTIONS = 3;

/**
 * Sin «cerrar jornada»: lo vendido se empaqueta y se sube solo, pero agrupado (R-04): mientras no pasen
 * `SEND_DEBOUNCE_MS` desde la última venta o evento NO se sella (ni se encola) una jornada nueva; lo ya sellado sí sigue
 * su camino y el avance de existencias a los demás celulares sale de inmediato. `immediate` ignora la espera: al pasar a
 * segundo plano, con «Enviar ya», en una sincronización pedida a mano y al cerrar el día.
 */
export function sendPending(options: { immediate?: boolean } = {}): Promise<FlushResult | null> {
  const run = sending.then(async () => {
    const { id, name } = getWorkerProfile();
    if (!isMobileApp() || !(relayOn() || driveOn()) || !id) return null;
    // Una vez por arranque se repite lo que el PC no ha confirmado (repetir no duplica ventas).
    if (!resent) {
      // H-11: lo que el PC ya rechazó NO se reenvía en cada arranque (cada intento dejaba otra copia en `rechazadas/`):
      // solo con el botón «Reenviar», y con un límite. Lo demás sin confirmar sí se repite (repetir no duplica).
      const known = loadSyncState();
      const rejected = new Set([...known.rejections.map(item => item.exportId), ...Object.keys(known.rejectionTimes ?? {})]);
      // Lo de una base anterior del PC no sale (por si la app se cerró justo al cambiar de base).
      try {
        await dropSetAsideFromQueue();
      } catch {
        // Sin poder leer la base no se envía menos: lo cerrado de la base anterior ya se sacó al cambiar.
      }
      saveQueue((await unconfirmedWorkdays()).filter(workday => !rejected.has(workday.export_id)).reduce(enqueueOne, loadQueue()));
      resent = true;
    }
    const held = !options.immediate && isHeld();
    // En espera ni se consulta lo pendiente: cada venta nueva ya no cuesta una lectura completa.
    const reports = held ? [] : await listReports(id, colombiaDay(Date.now()));
    const pending = held ? null : await getPendingSummary(reports);
    if (pending && (pending.sales > 0 || pending.reports > 0 || pending.returnReports > 0 || pending.deliveryResults > 0 || pending.payments > 0 || pending.edits > 0 || pendingDepartures().length > 0)) {
      const sealing = Date.now();
      const workdays = await closeWorkday({ id, name, role: 'Vendedor de ruta' }, reports, await listStores(id));
      saveQueue(workdays.reduce(enqueueOne, loadQueue()));
      // Lo anotado hasta aquí ya quedó sellado; una venta posterior sigue esperando su turno.
      clearActivity(sealing);
      // El ID de cada envío lleva la hora al segundo: dos no pueden caer en el mismo.
      await new Promise(resolve => setTimeout(resolve, 1_100));
    }
    // El avance va primero: los demás celulares deben conocer la venta antes de que el PC la importe.
    // Si la vuelta ya lo publicó igual hace un momento, no se repite (solo se vuelve a publicar si hay venta nueva).
    await syncAdvances(undefined, { skipIfJustPublished: true });
    return uploadPending(true, false);
  }).catch(cause => {
    patchSyncState({ lastError: message(cause) });
    return null;
  });
  sending = run;
  return run;
}

let sendTimer: ReturnType<typeof setTimeout> | null = null;

/** Hubo una venta o un evento: se reinicia la espera y, al cumplirse sin más actividad, se sella y se envía. */
export function scheduleSend(): void {
  noteActivity();
  if (sendTimer) clearTimeout(sendTimer);
  // Sin más actividad sale a los 2 min; si el vendedor no para de vender, el tope (`SEND_MAX_HOLD_MS`) lo adelanta.
  const wait = Math.max(0, (sealDueAt() ?? Date.now() + SEND_DEBOUNCE_MS) - Date.now()) + 250;
  sendTimer = setTimeout(() => {
    sendTimer = null;
    void sendPending();
  }, wait);
}

/** Cancela la espera programada (ya se envió todo). */
export function cancelScheduledSend(): void {
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = null;
}

export interface SendNowResult {
  /** Ventas que había por enviar. */
  sales: number;
  /** Archivos que salieron en este intento. */
  uploaded: number;
  /** Primer error, si algo no salió (queda guardado y se reintenta solo). */
  error: string | null;
  /** Falta vincular Drive o el relé: no hay por dónde enviar. */
  offline: boolean;
  /** Archivos que siguen en la cola. */
  queued: number;
}

/** Lo que hay por enviar (para decirle al vendedor cuántas ventas esperan). */
export async function pendingCounts(): Promise<PendingCounts> {
  const { id } = getWorkerProfile();
  const pending = await getPendingSummary(id ? await listReports(id, colombiaDay(Date.now())) : []);
  return { sales: pending.sales, reports: pending.reports, returnReports: pending.returnReports, deliveryResults: pending.deliveryResults, payments: pending.payments, edits: pending.edits };
}

/** «Enviar ya» (y el envío al pasar a segundo plano): sella lo pendiente sin esperar y lo sube. Nunca lanza. */
export async function sendNow(): Promise<SendNowResult> {
  cancelScheduledSend();
  if (!isMobileApp() || !(relayOn() || driveOn())) {
    return { sales: 0, uploaded: 0, error: null, offline: true, queued: loadQueue().length };
  }
  let sales = 0;
  try {
    sales = (await pendingCounts()).sales;
  } catch {
    // Solo es para el mensaje; el envío sigue.
  }
  const result = await sendPending({ immediate: true });
  const error = result?.failed[0]?.error ?? (result ? null : loadSyncState().lastError);
  return { sales, uploaded: result?.uploaded.length ?? 0, error, offline: false, queued: loadQueue().length };
}

let advancing: Promise<unknown> = Promise.resolve();

/** Publica las ventas propias y resta las de los demás vendedores. Uno a la vez. */
export function syncAdvances(shared?: SyncFolder, options: { skipIfJustPublished?: boolean } = {}): Promise<number | null> {
  const run = advancing.then(async () => {
    if (!isMobileApp() || !driveOn()) return null;
    const folder = shared ?? await openFolder();
    if (!folder) return null;
    const sales = await advanceSales();
    // La vuelta ya publicó exactamente estas ventas hace un momento: no se repite la llamada.
    // Si hubo una venta nueva (o cambió su clave al cerrarse), la firma cambia y se publica antes de subir la jornada.
    if (options.skipIfJustPublished && advanceAlreadyPublished(getWorkerProfile().id, sales)) return loadPeers().length;
    const result = await exchangeAdvances(folder, getWorkerProfile().id, sales);
    if (result.changed) refreshProducts();
    patchSyncState({ lastAdvanceError: result.writeError ? message(result.writeError) : null });
    return result.peers;
  }).catch(cause => {
    patchSyncState({ lastAdvanceError: message(cause) });
    return null;
  });
  advancing = run;
  return run;
}

/** El inventario que bajó Drive quedó atrás: el otro camino aplicó uno posterior mientras terminaba la vuelta. */
function superseded(result: PullResult): boolean {
  const { lastBaseId, lastSnapshotSeq } = loadSyncState();
  if (result.baseId && lastBaseId && result.baseId !== lastBaseId) return true;
  return result.snapshotSeq !== undefined && typeof lastSnapshotSeq === 'number' && result.snapshotSeq < lastSnapshotSeq;
}

/** Al abrir la app: toma el inventario y la configuración más recientes de la carpeta. */
export async function downloadUpdates(shared?: SyncFolder): Promise<PullResult | null> {
  if (!isMobileApp() || !driveOn()) return null;
  try {
    const folder = shared ?? await openFolder();
    if (!folder) return null;
    const result = await pullFromFolder(folder, {
      workerId: getWorkerProfile().id,
      lastInventoryKey: () => loadSyncState().lastInventoryKey,
      lastInventoryName: () => loadSyncState().lastInventoryName,
      lastSnapshotSeq: () => loadSyncState().lastSnapshotSeq ?? null,
      lastBaseId: () => loadSyncState().lastBaseId ?? null,
      currentSnapshotId,
      applyInventory,
      applySetup: text => {
        const setup = parseWorkerSetup(text);
        // La configuración de otro vendedor no se aplica a este celular.
        if (setup.worker.id !== getWorkerProfile().id) return false;
        saveMobileBusiness({ name: setup.businessName, phone: setup.businessPhone });
        if (setup.adminEmail) saveAdminEmail(setup.adminEmail);
        return true;
      },
      applyAgenda: async text => {
        const { agenda, skipped, trimmed } = parseAgenda(text);
        // La agenda de otro trabajador (carpeta compartida) no se aplica a este celular.
        if (agenda.workerId !== getWorkerProfile().id) return false;
        const changed = await saveAgenda(agenda, colombiaDay(Date.now()), { skipped, trimmed });
        return changed ? 'applied' : 'unchanged';
      },
    });
    // Una agenda dañada no cuenta como falla de sincronización: se guarda aparte y la agenda anterior sigue vigente.
    saveAgendaStatus(result.agenda === 'error' ? result.agendaError ?? 'No se pudo leer la agenda.' : null);
    const failure = result.errors[0]
      ?? (result.inventory === 'missing' ? 'No se encontró ningún archivo Inventario_*.json en la carpeta inventario/ (¿el PC ya publicó y Drive ya lo sincronizó en este celular?).' : null);
    patchSyncState({
      lastDownloadAt: new Date().toISOString(),
      lastDownloadError: failure,
      ...(failure ? {} : { lastSyncOkAt: new Date().toISOString() }),
      ...(result.snapshotId && result.inventory !== 'error' ? { lastDownloadSnapshotId: result.snapshotId } : {}),
      // Si mientras tanto el relé aplicó uno más nuevo, lo que se muestra sigue siendo lo de ese.
      ...(result.inventory === 'applied' && result.inventoryName && !superseded(result) ? {
        lastInventoryName: result.inventoryName,
        lastInventoryKey: result.inventoryKey ?? null,
        lastInventoryAppliedAt: new Date().toISOString(),
        lastInventoryGeneratedOn: result.generatedOn ?? null,
        lastInventoryProducts: result.inventoryProducts ?? null,
      } : {}),
    });
    if (result.inventory === 'applied' && result.snapshotSeq !== undefined && !superseded(result)) {
      recordSnapshotSeq('drive', { snapshot_seq: result.snapshotSeq });
    }
    if (result.inventory === 'applied') notify('Llegó inventario nuevo del PC.');
    return result;
  } catch (cause) {
    patchSyncState({ lastDownloadAt: new Date().toISOString(), lastDownloadError: message(cause) });
    return null;
  }
}

/** Lee por qué el PC apartó jornadas. Sin red se conserva el último aviso. */
export async function checkRejections(shared?: SyncFolder): Promise<void> {
  if (!isMobileApp() || !driveOn()) return;
  try {
    const folder = shared ?? await openFolder();
    if (!folder) return;
    const before = loadSyncState();
    const known = new Set(before.rejections.map(item => item.exportId));
    const open = await unconfirmedWorkdays();
    const fromDrive = await readRejections(folder, open);
    // Los que avisó el relé no tienen nota en Drive: se conservan mientras la jornada siga sin confirmar.
    const rejections = [...fromDrive, ...loadSyncState().rejections.filter(item => item.source === 'relay'
      && open.some(workday => workday.export_id === item.exportId)
      && !fromDrive.some(other => other.exportId === item.exportId))];
    // Cuántas veces el PC rechazó cada jornada (cada rechazo nuevo suma); lo ya confirmado se olvida.
    const times: Record<string, number> = {};
    for (const workday of open) {
      const count = (before.rejectionTimes?.[workday.export_id] ?? 0) + (rejections.some(item => item.exportId === workday.export_id && !known.has(item.exportId)) ? 1 : 0);
      if (count > 0) times[workday.export_id] = count;
    }
    patchSyncState({ rejections, rejectionTimes: times });
    if (rejections.some(item => !known.has(item.exportId))) notify('El PC rechazó una jornada. Revísala en Hoy.', 'warn');
  } catch {
    // Los fallos de conexión ya se muestran en la subida y la bajada.
  }
}

/** Después de que el administrador vincula el celular: vuelve a subir lo rechazado. */
export async function resendRejected(): Promise<number> {
  const state = loadSyncState();
  // El relé descarta un reenvío del mismo identificador: lo que él rechazó solo puede volver a salir por Drive.
  const resendable = state.rejections.filter(item => driveOn() || item.source !== 'relay');
  if (state.rejections.length > 0 && resendable.length === 0) {
    throw new Error('El PC ya recibió esta jornada y la rechazó: no se puede reenviar desde aquí. Muestra el motivo al administrador.');
  }
  const ids = new Set(resendable.map(item => item.exportId));
  // H-11: tras `MAX_PC_REJECTIONS` rechazos de la misma jornada ya no se reenvía (el PC guardaría otra copia cada vez).
  const allowed = new Set([...ids].filter(id => (state.rejectionTimes?.[id] ?? 1) < MAX_PC_REJECTIONS));
  if (ids.size > 0 && allowed.size === 0) {
    throw new Error(`El PC ya rechazó esta jornada ${MAX_PC_REJECTIONS} veces: no se reenvía más. Muestra el motivo al administrador.`);
  }
  const workdays = (await unconfirmedWorkdays()).filter(workday => allowed.has(workday.export_id));
  saveQueue(workdays.reduce(enqueueOne, loadQueue()));
  patchSyncState({ rejections: loadSyncState().rejections.filter(item => !(item.source === 'relay' && allowed.has(item.exportId))) });
  const result = await uploadPending(true);
  await checkRejections();
  return result?.uploaded.length ?? 0;
}

const PIN_RESET_KEY = 'cashflow.mobile.pinReset';
const bogotaDay = (time: number) => new Date(time - 5 * 3_600_000).toISOString().slice(0, 10);

/** Solo con la conexión directa: el celular no puede escribir en `configuracion/`, así que el permiso viene del administrador. */
export const canAskPinReset = (): boolean => isDriveLink(loadSyncState().folderUri ?? '');

/**
 * El administrador permite crear otro PIN poniendo en `configuracion/<id>/` un archivo
 * `RestablecerPIN_<AAAA-MM-DD>.json` con la fecha de hoy (vale también el de ayer). Cada archivo sirve una vez.
 */
export async function consumePinReset(now = Date.now()): Promise<boolean> {
  if (!canAskPinReset()) return false;
  const folder = await openFolder();
  if (!folder) return false;
  const allowed = [now, now - 86_400_000].map(time => `RestablecerPIN_${bogotaDay(time)}.json`);
  const used = readStored<string>(PIN_RESET_KEY);
  const file = (await folder.list(['configuracion', safeId(getWorkerProfile().id)]))
    .find(entry => !entry.isDir && allowed.includes(entry.name) && entry.name !== used);
  if (!file) return false;
  writeStored(PIN_RESET_KEY, file.name);
  return true;
}

export interface CycleResult {
  upload: FlushResult | null;
  download: PullResult | null;
  others: number | null;
}

let cycle: { run: Promise<CycleResult>; force: boolean } | null = null;

let living: Promise<unknown> = Promise.resolve();

/** Publica lo de hoy (ventas y visitas). Si no hay señal, va en la siguiente vuelta. */
export function pushLive(): Promise<unknown> {
  living = living.then(async () => {
    if (!isMobileApp() || !driveOn()) return;
    const folder = await openFolder();
    const { id } = getWorkerProfile();
    if (!folder || !id) return;
    const today = colombiaDay(Date.now());
    const [sales, reports, stores] = await Promise.all([
      listSales({ date_from: today, date_to: today, page_size: 200 })
        .then(page => Promise.all(page.data.map(sale => getSale(sale.id)))),
      listReports(id, today), listStores(id),
    ]);
    const path = await resolveUploadPath(folder, uploadPath(id));
    await folder.write(path, `EnVivo_${safeId(id)}.json`, JSON.stringify(buildLiveDay(id, sales, reports, stores)), true);
  }).catch(() => undefined);
  return living;
}

async function sendLocation(): Promise<void> {
  if (!isMobileApp() || !driveOn()) return;
  try {
    const { id } = getWorkerProfile();
    const uri = loadSyncState().folderUri;
    // Lo hace un servicio de Android, que sigue con la app cerrada.
    if (id && uri && isDriveLink(uri)) await call('startLocation', { ...parseDriveLink(uri), workerId: safeId(id) });
  } catch {
    // La ubicación es opcional: los errores de Drive ya los muestra el resto de la vuelta.
  }
}

/**
 * La parte de lectura de la vuelta: identidad, bajada, avances y rechazos. Se lanzan juntas y
 * lo que piden a Drive viaja en un `batch` (2 llamadas: listas+escritura del avance, y lecturas).
 * Si resulta que el vendedor cambió de ID (se enlazó con uno del PC), la bajada y los avances se repiten.
 */
async function pullAndExchange(): Promise<{ download: PullResult | null; others: number | null }> {
  if (!isMobileApp() || !driveOn()) return { download: null, others: null };
  let folder: SyncFolder | null = null;
  try {
    folder = await openFolder();
  } catch (cause) {
    patchSyncState({ lastError: message(cause) });
  }
  if (!folder) return { download: null, others: null };
  const before = getWorkerProfile().id;
  const [, download, others] = await runCoalesced<unknown>(folder, [
    shared => checkPcIdentity(shared),
    shared => downloadUpdates(shared),
    shared => syncAdvances(shared),
    shared => checkRejections(shared),
  ]);
  if (getWorkerProfile().id !== before) {
    return { download: await downloadUpdates(), others: await syncAdvances() };
  }
  return { download: download as PullResult | null, others: others as number | null };
}

/**
 * Una vuelta completa. Volver a la app no lanza varias; una pedida a mano no se
 * conforma con la automática en curso: espera y fuerza los reintentos.
 */
export function syncCycle(force = false): Promise<CycleResult> {
  if (cycle && (cycle.force || !force)) return cycle.run;
  const previous: Promise<unknown> = cycle?.run.catch(() => undefined) ?? Promise.resolve();
  const next = {
    force,
    run: previous.then(async () => {
      // «Ambos»: se recibe por el relé y por Drive y se envía por los dos. Sin relé vinculado es el Drive de siempre.
      const viaRelay = relayOn();
      if (viaRelay) await relayPull(force);
      const { download, others } = await pullAndExchange();
      // Una vuelta pedida a mano manda todo ya; la automática respeta la espera de lo recién vendido.
      const packed = await sendPending({ immediate: force }) ?? await uploadPending(force);
      // Una vuelta pedida a mano también confirma lo ya enviado al relé (sin esperar a su siguiente turno).
      const upload = force && viaRelay ? mergeFlush(packed, await relayFlush(true)) : packed;
      // Va al final y sin esperar: el GPS puede tardar y no debe frenar las ventas.
      void sendLocation();
      void pushLive();
      return { upload, download, others };
    }).finally(() => { if (cycle === next) cycle = null; }),
  };
  cycle = next;
  return next.run;
}
