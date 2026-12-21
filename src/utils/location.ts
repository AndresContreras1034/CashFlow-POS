/** Ubicación del celular para el administrador. Solo con la app abierta. */
import type { SyncFolder } from './driveSync';
import { safeId } from './driveSync';

export const locationName = (workerId: string): string => `Ubicacion_${safeId(workerId)}.json`;

const position = (): Promise<GeolocationPosition | null> => new Promise(resolve => {
  const geo = globalThis.navigator?.geolocation;
  if (!geo) return resolve(null);
  // Sin permiso o sin señal no se insiste: la siguiente sincronización vuelve a probar.
  geo.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 });
});

/** Escribe dónde está ahora. Devuelve false si no hubo ubicación. */
export async function shareLocation(folder: SyncFolder, path: string[], workerId: string): Promise<boolean> {
  const here = await position();
  if (!here) return false;
  await folder.write(path, locationName(workerId), JSON.stringify({
    format: 'cashflow-location',
    worker_id: workerId,
    latitude: here.coords.latitude,
    longitude: here.coords.longitude,
    accuracy_m: Math.round(here.coords.accuracy),
    captured_at: new Date(here.timestamp).toISOString(),
  }), true);
  return true;
}
