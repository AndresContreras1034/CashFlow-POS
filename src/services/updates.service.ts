import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { runBackupNow } from './backup.service';

// Canal de esta línea (Rutas comerciales, PC): release fijo `rutas-pc-estable`
// en GitHub. Ver docs/PUBLICAR_VERSION.md.

export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
  handle: Update;
}

export const getAppVersion = () => getVersion();

/** `null` si ya está en la última versión. */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  const update = await check({ timeout: 15_000 });
  if (!update) return null;
  return {
    version: update.version,
    currentVersion: update.currentVersion,
    notes: update.body?.trim() || null,
    date: update.date ?? null,
    handle: update,
  };
}

export type InstallStep = 'backup' | 'download' | 'install';

/**
 * Backup (si se pide), descarga verificada con la firma del actualizador,
 * instalación y reinicio. La nueva versión aplica sus migraciones al abrir;
 * el backup previo es lo que permite volver a la versión anterior.
 */
export async function installUpdate(
  update: AvailableUpdate,
  options: { backupFirst: boolean; onStep: (step: InstallStep, percent?: number) => void },
): Promise<void> {
  if (options.backupFirst) {
    options.onStep('backup');
    // El actor lo pone el backend a partir de la sesión.
    await runBackupNow(null);
  }
  let total = 0;
  let received = 0;
  options.onStep('download', 0);
  await update.handle.downloadAndInstall(event => {
    if (event.event === 'Started') total = event.data.contentLength ?? 0;
    if (event.event === 'Progress') {
      received += event.data.chunkLength;
      options.onStep('download', total > 0 ? Math.min(100, Math.round((received / total) * 100)) : undefined);
    }
    if (event.event === 'Finished') options.onStep('install');
  });
  await relaunch();
}
