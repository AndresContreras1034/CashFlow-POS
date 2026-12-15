/** Puente con la carpeta de sincronización (Android, Storage Access Framework) y orquestación de subida/bajada. */
import { invoke } from '@tauri-apps/api/core';
import {
  SYNC_ROOT, enqueue, flushQueue, loadQueue, loadSyncState, patchSyncState, pullFromFolder, saveQueue, signedContent,
  type FlushResult, type FolderEntry, type PullResult, type SyncFolder,
} from '../utils/driveSync';
import { isMobileApp } from '../utils/mobileMode';
import { signWorkdays } from '../utils/signedWorkday';
import { saveAdminEmail } from '../utils/workdayFile';
import { getWorkerProfile, saveMobileBusiness } from '../utils/workerProfile';
import { parseWorkerSetup } from '../utils/workerSetupFile';
import type { WorkdayExport } from '../types/workforce';
import { applyInventory, currentSnapshotId, getWorkdayExport } from './mobileApp.service';

type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const call: Call = (command, args = {}) => invoke('sync_folder', { command, args });

/** Elegir la carpeta guarda el permiso de forma persistente (takePersistableUriPermission). */
export async function pickSyncFolder(): Promise<boolean> {
  const picked = await call<{ uri?: string; name?: string }>('pickFolder');
  if (!picked?.uri) return false;
  patchSyncState({ folderUri: picked.uri, folderName: picked.name ?? null, lastError: null });
  return true;
}

export const forgetSyncFolder = async (): Promise<void> => {
  const { folderUri } = loadSyncState();
  if (folderUri) await call('releaseFolder', { uri: folderUri }).catch(() => undefined);
  patchSyncState({ folderUri: null, folderName: null });
};

/** La carpeta elegida; si dentro hay una `CashFlow-Sync`, se trabaja en ella. */
async function openFolder(): Promise<SyncFolder | null> {
  const { folderUri } = loadSyncState();
  if (!folderUri) return null;
  const native = <T>(command: string, path: string[], extra: Record<string, unknown> = {}) =>
    call<T>(command, { uri: folderUri, path, ...extra });
  const raw: SyncFolder = {
    list: async path => (await native<{ entries: FolderEntry[] }>('list', path)).entries,
    read: async (path, name) => (await native<{ content: string }>('read', path, { name })).content,
    write: async (path, name, content) => (await native<{ result: 'created' | 'exists' }>('write', path, { name, content })).result,
  };
  const inside = (await raw.list([])).some(entry => entry.isDir && entry.name === SYNC_ROOT);
  if (!inside) return raw;
  const under = (path: string[]) => [SYNC_ROOT, ...path];
  return {
    list: path => raw.list(under(path)),
    read: (path, name) => raw.read(under(path), name),
    write: (path, name, content) => raw.write(under(path), name, content),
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
  return uploadPending(true);
}
const enqueueOne = (queue: ReturnType<typeof loadQueue>, workday: WorkdayExport) => enqueue(queue, workday);

/** Al abrir la app: toma el inventario y la configuración más recientes de la carpeta. */
export async function downloadUpdates(): Promise<PullResult | null> {
  if (!isMobileApp() || !loadSyncState().folderUri) return null;
  try {
    const folder = await openFolder();
    if (!folder) return null;
    const result = await pullFromFolder(folder, {
      workerId: getWorkerProfile().id,
      lastInventoryKey: () => loadSyncState().lastInventoryKey,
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
      ...(result.snapshotId && result.inventory !== 'error' ? { lastDownloadSnapshotId: result.snapshotId } : {}),
      ...(result.inventory === 'applied' && result.inventoryName ? {
        lastInventoryName: result.inventoryName,
        lastInventoryKey: result.inventoryKey ?? null,
        lastInventoryAppliedAt: new Date().toISOString(),
        lastInventoryGeneratedOn: result.generatedOn ?? null,
      } : {}),
    });
    return result;
  } catch (cause) {
    patchSyncState({ lastDownloadAt: new Date().toISOString(), lastDownloadError: message(cause) });
    return null;
  }
}
