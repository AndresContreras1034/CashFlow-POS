import type { SyncState } from '../../utils/driveSync';

/** Destinos que ya existen en las rutas del celular (no se inventa ninguno). */
export const SIDE_MENU_ITEMS = [
  { to: '/workers', label: 'Inicio' },
  { to: '/sales', label: 'Vender' },
  { to: '/inventory', label: 'Inventario' },
  { to: '/sales-history', label: 'Historial' },
  { to: '/worker-report', label: 'Visitas' },
  { to: '/worker-json', label: 'Hoy' },
  { to: '/worker-stores', label: 'Tiendas' },
  { to: '/training', label: 'Capacitación' },
] as const;

export type SyncTone = 'ok' | 'pending' | 'error' | 'idle';

/** Resumen corto del estado de sincronización para el menú. */
export function syncSummary(
  state: Pick<SyncState, 'lastDownloadAt' | 'lastError' | 'lastDownloadError'>,
  pending: number,
): { tone: SyncTone; text: string } {
  if (state.lastError || state.lastDownloadError) return { tone: 'error', text: 'Con avisos de sincronización' };
  if (pending > 0) return { tone: 'pending', text: `${pending} pendiente(s) por enviar` };
  if (state.lastDownloadAt) return { tone: 'ok', text: 'Sincronizado con Drive' };
  return { tone: 'idle', text: 'Sin sincronizar todavía' };
}

/** Tab dentro del panel: devuelve el índice al que saltar para no salir, o null si el navegador basta. */
export function trapTabTarget(current: number, count: number, shift: boolean): number | null {
  if (count <= 0) return null;
  if (shift && current <= 0) return count - 1;
  if (!shift && current >= count - 1) return 0;
  return null;
}

/** Deslizar a la izquierda, sobre todo horizontal. */
export function isCloseSwipe(dx: number, dy: number, min = 56): boolean {
  return dx <= -min && Math.abs(dy) < Math.abs(dx) / 2;
}

/** El menú se cierra al cambiar de ruta. */
export const menuOpenAfterNavigate = (_open: boolean): boolean => false;

export const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
