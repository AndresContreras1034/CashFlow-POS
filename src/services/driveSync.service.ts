/** Puente con la carpeta de sincronización (Android, Storage Access Framework) y orquestación de subida/bajada. */
import { invoke } from '@tauri-apps/api/core';
import { uploadPath, resolveUploadPath,
  SYNC_ROOT, safeId, enqueue, newestFile, flushQueue, loadQueue, looksLikeSyncFolder, pickExistingDir, stripDuplicateSuffix, loadSyncState, patchSyncState, pullFromFolder, saveQueue, signedContent,
  type FlushResult, type FolderEntry, type PullResult, type SyncFolder,
} from '../utils/driveSync';
import { pendingDepartures } from '../utils/visitLog';
import { shareLocation } from '../utils/location';
import { buildLiveDay, colombiaDay } from '../utils/liveDay';
import { notify } from '../utils/notifications';
import { driveLinkFolder, isDriveLink, parseDriveLink } from '../utils/driveLink';
import { readStored, writeStored } from '../utils/mobileStorage';
import { isMobileApp } from '../utils/mobileMode';
import { readRejections } from '../utils/pcRejections';
import { signWorkdays } from '../utils/signedWorkday';
import { saveAdminEmail } from '../utils/workdayFile';
import { getWorkerProfile, saveMobileBusiness, saveWorkerProfile } from '../utils/workerProfile';
import { parseWorkerSetup, type WorkerSetup } from '../utils/workerSetupFile';
import type { WorkdayExport } from '../types/workforce';
import { clearPeers, exchangeAdvances } from '../utils/advances';
import {
  advanceSales, closeWorkday, getPendingSummary, getSale, listReports, listSales, listStores, applyInventory, claimWorkerId, currentSnapshotId, getWorkdayExport, refreshProducts, unconfirmedWorkdays,
} from './mobileApp.service';

type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const call: Call = (command, args = {}) => invoke('sync_folder', { command, args });

/** Elegir la carpeta guarda el permiso de forma persistente (takePersistableUriPermission). */
export async function pickSyncFolder(): Promise<boolean> {
  const picked = await call<{ uri?: string; name?: string }>('pickFolder');
  if (!picked?.uri) return false;
  const { uri } = picked;
  const list = async (path: string[]) => (await call<{ entries: FolderEntry[] }>('list', { uri, path })).entries;
  if (!await looksLikeSyncFolder({ list }, picked.name ?? '')) {
    if (uri !== loadSyncState().folderUri) await call('releaseFolder', { uri }).catch(() => undefined);
    throw new Error(`Esa no es la carpeta del PC. Elige «${SYNC_ROOT}» (la que se crea al configurar Drive en el PC).`);
  }
  await useFolder(picked.uri, picked.name ?? null);
  return true;
}

/** Conexión directa: se prueba el código antes de guardarlo. */
export async function connectDrive(code: string): Promise<void> {
  const { url, key } = parseDriveLink(code);
  const link = `${url}#${key}`;
  await driveLinkFolder(link).list([]);
  const { folderUri } = loadSyncState();
  if (folderUri && !isDriveLink(folderUri)) await call('releaseFolder', { uri: folderUri }).catch(() => undefined);
  await useFolder(link, 'Drive (conexión directa)');
}

async function useFolder(folderUri: string, folderName: string | null): Promise<void> {
  patchSyncState({
    folderUri, folderName, lastError: null, lastAdvanceError: null,
    lastInventoryName: null, lastInventoryKey: null, rejections: [], notOnPc: false,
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
async function findPcWorker(folder: SyncFolder, dirs: FolderEntry[], name: string): Promise<WorkerSetup | null> {
  const setups = await readPcWorkers(folder, dirs);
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
  patchSyncState({ lastInventoryKey: null, lastInventoryName: null, notOnPc: false, rejections: [] });
}

/** Si el ID del celular no existe en el PC, adopta el vendedor del mismo nombre o avisa. */
export async function checkPcIdentity(): Promise<void> {
  if (!isMobileApp() || !loadSyncState().folderUri) return;
  try {
    const folder = await openFolder();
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

/**
 * Primer uso sin archivo de configuración: el vendedor escribe su nombre y pega el código de conexión.
 * El ID es consecutivo (V001, V002…): se toma el siguiente libre de `jornadas/` y se reserva creando
 * `jornadas/<ID>/Perfil_<ID>.json`. Si ya existe un perfil con ese mismo nombre (reinstalación), se reutiliza su ID.
 */
export async function registerWorker(rawName: string, code: string): Promise<{ id: string; name: string }> {
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Escribe tu nombre.');
  if (name.length > 100) throw new Error('El nombre es muy largo (máximo 100 caracteres).');
  await connectDrive(code);
  const folder = await openFolder();
  if (!folder) throw new Error('No se pudo abrir la carpeta de Drive.');

  // Si el PC ya creó a este vendedor, manda su ID: a él están asignadas las tiendas.
  const pcDirs = (await folder.list(['configuracion'])).filter(entry => entry.isDir);
  const fromPc = await findPcWorker(folder, pcDirs, name);
  if (fromPc) {
    await adoptPcWorker(fromPc);
    return fromPc.worker;
  }

  const dirs = (await folder.list(['jornadas'])).filter(entry => entry.isDir);
  const wanted = sameName(name);
  /** Carpetas reservadas que quedaron vacías porque el registro no terminó. */
  const unused: number[] = [];
  for (const dir of dirs.slice(0, 50)) {
    const id = stripDuplicateSuffix(dir.name);
    const files = await folder.list(['jornadas', dir.name]);
    const number = autoIdNumber(dir.name);
    if (files.length === 0 && number !== null && dir.name === formatAutoId(number)
      && !pcDirs.some(item => item.name === dir.name)) unused.push(number);
    const profile = files.find(f => !f.isDir && f.name === `Perfil_${id}.json`);
    if (!profile) continue;
    try {
      const data = JSON.parse(await folder.read(['jornadas', dir.name], profile.name)) as { name?: unknown };
      if (typeof data.name === 'string' && sameName(data.name) === wanted) {
        await claimWorkerId(id);
        saveWorkerProfile(id, name);
        return { id, name };
      }
    } catch {
      // Un perfil dañado no impide asignar un ID nuevo.
    }
  }
  const last = [...dirs, ...pcDirs].reduce((max, dir) => Math.max(max, autoIdNumber(dir.name) ?? 0), 0);
  // Primero las vacías, para no gastar un número en cada intento.
  // 'exists': otro celular reservó ese número entre la lista y la escritura; se toma el siguiente.
  const candidates = [...unused.sort((a, b) => a - b), ...Array.from({ length: 20 }, (_, index) => last + 1 + index)];
  let id = '';
  for (const number of candidates) {
    const free = formatAutoId(number);
    const profile = JSON.stringify({ format: 'cashflow-worker-profile', id: free, name }, null, 2);
    if (await folder.write(['jornadas', free], `Perfil_${free}.json`, profile) !== 'exists') { id = free; break; }
  }
  if (!id) throw new Error('No se pudo reservar un ID. Intenta de nuevo.');
  await claimWorkerId(id);
  saveWorkerProfile(id, name);
  return { id, name };
}

export const forgetSyncFolder = async (): Promise<void> => {
  await call('stopLocation').catch(() => undefined);
  const { folderUri } = loadSyncState();
  if (folderUri && !isDriveLink(folderUri)) await call('releaseFolder', { uri: folderUri }).catch(() => undefined);
  patchSyncState({ folderUri: null, folderName: null, lastError: null, lastAdvanceError: null, rejections: [], notOnPc: false });
  clearPeers();
  refreshProducts();
};

/** La carpeta elegida; si dentro hay una `CashFlow-Sync`, se trabaja en ella. */
async function openFolder(): Promise<SyncFolder | null> {
  const { folderUri } = loadSyncState();
  if (!folderUri) return null;
  // El script ya apunta a CashFlow-Sync: no hay que buscarla (una consulta menos).
  if (isDriveLink(folderUri)) return driveLinkFolder(folderUri);
  const native = <T>(command: string, path: string[], extra: Record<string, unknown> = {}) =>
    call<T>(command, { uri: folderUri, path, ...extra });
  const raw: SyncFolder = {
    list: async path => (await native<{ entries: FolderEntry[] }>('list', path)).entries,
    read: async (path, name) => (await native<{ content: string }>('read', path, { name })).content,
    write: async (path, name, content, replace = false) =>
      (await native<{ result: 'created' | 'exists' }>('write', path, { name, content, replace })).result,
  };
  const inside = pickExistingDir(await raw.list([]), SYNC_ROOT);
  if (!inside) return raw;
  const under = (path: string[]) => [inside.name, ...path];
  return {
    list: path => raw.list(under(path)),
    read: (path, name) => raw.read(under(path), name),
    write: (path, name, content, replace) => raw.write(under(path), name, content, replace),
  };
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Lo que se sube es el envoltorio firmado de siempre, generado de nuevo desde lo guardado. */
async function buildContent(exportId: string): Promise<string> {
  const file = await signWorkdays([await getWorkdayExport(exportId)]);
  return signedContent(file as Parameters<typeof signedContent>[0]);
}

/** Sube lo pendiente. Sin carpeta elegida o sin red, queda en cola. */
export async function uploadPending(force = false): Promise<FlushResult | null> {
  if (!isMobileApp() || loadQueue().length === 0) return null;
  let folder: SyncFolder | null;
  try {
    folder = await openFolder();
  } catch (cause) {
    patchSyncState({ lastError: message(cause) });
    return null;
  }
  if (!folder) return null;
  const result = await flushQueue(folder, buildContent, { force });
  const uploaded = result.uploaded[result.uploaded.length - 1];
  patchSyncState({
    ...(uploaded ? { lastUploadAt: new Date().toISOString(), lastUploadFile: uploaded } : {}),
    lastError: result.failed[0]?.error ?? null,
  });
  return result;
}

/** Al cerrar la jornada: se encola cada día y se intenta subir. El envío manual sigue disponible. */
export async function queueAndUpload(workdays: WorkdayExport[]): Promise<FlushResult | null> {
  if (!isMobileApp() || !loadSyncState().folderUri) return null;
  saveQueue(workdays.reduce(enqueueOne, loadQueue()));
  // El avance va primero: el PC no puede importar la jornada antes de que los demás sepan cuál es.
  await syncAdvances();
  return uploadPending(true);
}
const enqueueOne = (queue: ReturnType<typeof loadQueue>, workday: WorkdayExport) => enqueue(queue, workday);

let sending: Promise<unknown> = Promise.resolve();
let resent = false;

/** Sin «cerrar jornada»: cada venta o visita se empaqueta y se sube sola. */
export function sendPending(): Promise<FlushResult | null> {
  const run = sending.then(async () => {
    const { id, name } = getWorkerProfile();
    if (!isMobileApp() || !loadSyncState().folderUri || !id) return null;
    // Una vez por arranque se repite lo que el PC no ha confirmado (repetir no duplica ventas).
    if (!resent) {
      saveQueue((await unconfirmedWorkdays()).reduce(enqueueOne, loadQueue()));
      resent = true;
    }
    const reports = await listReports(id, colombiaDay(Date.now()));
    const pending = await getPendingSummary(reports);
    if (pending.sales > 0 || pending.reports > 0 || pendingDepartures().length > 0) {
      const workdays = await closeWorkday({ id, name, role: 'Vendedor de ruta' }, reports, await listStores(id));
      saveQueue(workdays.reduce(enqueueOne, loadQueue()));
      // El ID de cada envío lleva la hora al segundo: dos no pueden caer en el mismo.
      await new Promise(resolve => setTimeout(resolve, 1_100));
    }
    // El avance va primero: los demás celulares deben conocer la venta antes de que el PC la importe.
    await syncAdvances();
    return uploadPending(true);
  }).catch(cause => {
    patchSyncState({ lastError: message(cause) });
    return null;
  });
  sending = run;
  return run;
}

let advancing: Promise<unknown> = Promise.resolve();

/** Publica las ventas propias y resta las de los demás vendedores. Uno a la vez. */
export function syncAdvances(): Promise<number | null> {
  const run = advancing.then(async () => {
    if (!isMobileApp() || !loadSyncState().folderUri) return null;
    const folder = await openFolder();
    if (!folder) return null;
    const result = await exchangeAdvances(folder, getWorkerProfile().id, await advanceSales());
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

/** Al abrir la app: toma el inventario y la configuración más recientes de la carpeta. */
export async function downloadUpdates(): Promise<PullResult | null> {
  if (!isMobileApp() || !loadSyncState().folderUri) return null;
  try {
    const folder = await openFolder();
    if (!folder) return null;
    const result = await pullFromFolder(folder, {
      workerId: getWorkerProfile().id,
      lastInventoryKey: () => loadSyncState().lastInventoryKey,
      lastInventoryName: () => loadSyncState().lastInventoryName,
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
    });
    const failure = result.errors[0]
      ?? (result.inventory === 'missing' ? 'No se encontró ningún archivo Inventario_*.json en la carpeta inventario/ (¿el PC ya publicó y Drive ya lo sincronizó en este celular?).' : null);
    patchSyncState({
      lastDownloadAt: new Date().toISOString(),
      lastDownloadError: failure,
      ...(failure ? {} : { lastSyncOkAt: new Date().toISOString() }),
      ...(result.snapshotId && result.inventory !== 'error' ? { lastDownloadSnapshotId: result.snapshotId } : {}),
      ...(result.inventory === 'applied' && result.inventoryName ? {
        lastInventoryName: result.inventoryName,
        lastInventoryKey: result.inventoryKey ?? null,
        lastInventoryAppliedAt: new Date().toISOString(),
        lastInventoryGeneratedOn: result.generatedOn ?? null,
      } : {}),
    });
    if (result.inventory === 'applied') notify('Llegó inventario nuevo del PC.');
    return result;
  } catch (cause) {
    patchSyncState({ lastDownloadAt: new Date().toISOString(), lastDownloadError: message(cause) });
    return null;
  }
}

/** Lee por qué el PC apartó jornadas. Sin red se conserva el último aviso. */
export async function checkRejections(): Promise<void> {
  if (!isMobileApp() || !loadSyncState().folderUri) return;
  try {
    const folder = await openFolder();
    if (!folder) return;
    const known = new Set(loadSyncState().rejections.map(item => item.exportId));
    const rejections = await readRejections(folder, await unconfirmedWorkdays());
    patchSyncState({ rejections });
    if (rejections.some(item => !known.has(item.exportId))) notify('El PC apartó una jornada. Revísala en Hoy.', 'warn');
  } catch {
    // Los fallos de conexión ya se muestran en la subida y la bajada.
  }
}

/** Después de que el administrador vincula el celular: vuelve a subir lo rechazado. */
export async function resendRejected(): Promise<number> {
  const ids = new Set(loadSyncState().rejections.map(item => item.exportId));
  const workdays = (await unconfirmedWorkdays()).filter(workday => ids.has(workday.export_id));
  saveQueue(workdays.reduce(enqueueOne, loadQueue()));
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
    if (!isMobileApp() || !loadSyncState().folderUri) return;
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
  if (!isMobileApp() || !loadSyncState().folderUri) return;
  try {
    const { id } = getWorkerProfile();
    const uri = loadSyncState().folderUri;
    // Con la conexión directa lo hace un servicio de Android, que sigue con la app cerrada.
    if (id && uri && isDriveLink(uri)) {
      await call('startLocation', { ...parseDriveLink(uri), workerId: safeId(id) });
      return;
    }
    const folder = await openFolder();
    if (folder && id) await shareLocation(folder, await resolveUploadPath(folder, uploadPath(id)), id);
  } catch {
    // La ubicación es opcional: los errores de Drive ya los muestra el resto de la vuelta.
  }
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
      await checkPcIdentity();
      const download = await downloadUpdates();
      const others = await syncAdvances();
      const upload = await sendPending() ?? await uploadPending(force);
      await checkRejections();
      // Va al final y sin esperar: el GPS puede tardar y no debe frenar las ventas.
      void sendLocation();
      void pushLive();
      return { upload, download, others };
    }).finally(() => { if (cycle === next) cycle = null; }),
  };
  cycle = next;
  return next.run;
}
