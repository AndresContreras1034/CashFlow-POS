/**
 * Avances entre celulares que venden del mismo inventario. Cada uno publica en
 * `avances/` sus ventas recientes y resta las de los demás que SU último
 * inventario del PC todavía no incluye. No son jornadas: el PC no las importa.
 */
import { pickExistingDir, resolveUploadPath, safeId, type SyncFolder } from './driveSync';
import { readStored, writeStored } from './mobileStorage';

export const ADVANCES_DIR = 'avances';
export const SYNC_EVERY_MS = 60 * 60 * 1000;
/** Un avance más viejo se ignora (celular perdido o reinstalado). */
export const MAX_ADVANCE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface AdvanceSale {
  /** `sale-<jornada>-<id>` si ya se cerró; si no, `local-<id>`. */
  key: string;
  shift_id: string | null;
  items: { barcode: string; quantity: number }[];
}

export interface Advance {
  format: 'cashflow-advance';
  format_version: 1;
  worker_id: string;
  generated_at: string;
  sales: AdvanceSale[];
}

/** Lo que el inventario del PC de ESTE celular ya descontó. */
export interface Counted {
  applied: Set<string>;
  partial: Set<string>;
  unapplied: Set<string>;
}

const PEERS_KEY = 'cashflow.mobile.peerAdvances';
export const advanceName = (workerId: string): string => `Avance_${safeId(workerId)}.json`;

export const loadPeers = (): Advance[] => {
  const stored = readStored<Advance[]>(PEERS_KEY);
  return Array.isArray(stored) ? stored : [];
};
export const clearPeers = (): void => { writeStored(PEERS_KEY, []); };

export function parseAdvance(text: string): Advance {
  const value = JSON.parse(text) as Partial<Advance> | null;
  if (value?.format !== 'cashflow-advance' || value.format_version !== 1
    || typeof value.worker_id !== 'string' || Number.isNaN(Date.parse(value.generated_at ?? ''))
    || !Array.isArray(value.sales)
    || !value.sales.every(sale => typeof sale?.key === 'string' && Array.isArray(sale.items)
      && sale.items.every(item => typeof item?.barcode === 'string'
        && Number.isSafeInteger(item.quantity) && item.quantity > 0))
  ) {
    throw new Error('Avance no válido.');
  }
  return value as Advance;
}

/** Unidades por código vendidas por otros y aún no incluidas en el inventario. */
export function peerSold(peers: Advance[], counted: Counted, now = Date.now()): Map<string, number> {
  const sold = new Map<string, number>();
  for (const peer of peers) {
    if (now - Date.parse(peer.generated_at) > MAX_ADVANCE_AGE_MS) continue;
    for (const sale of peer.sales) {
      const shift = sale.shift_id;
      if (shift && counted.applied.has(shift)) continue;
      if (shift && counted.partial.has(shift) && !counted.unapplied.has(sale.key)) continue;
      for (const item of sale.items) sold.set(item.barcode, (sold.get(item.barcode) ?? 0) + item.quantity);
    }
  }
  return sold;
}

/**
 * Publica el avance propio y lee los de los demás. Un archivo a medias o dañado
 * no borra lo último que se supo de ese vendedor. Devuelve true si cambió algo.
 */
export async function exchangeAdvances(
  folder: SyncFolder, workerId: string, sales: AdvanceSale[],
  options: { now?: Date; retryDelayMs?: number } = {},
): Promise<{ changed: boolean; peers: number; writeError?: unknown }> {
  const now = options.now ?? new Date();
  const own: Advance = {
    format: 'cashflow-advance', format_version: 1, worker_id: workerId, generated_at: now.toISOString(), sales,
  };
  const path = await resolveUploadPath(folder, [ADVANCES_DIR], options.retryDelayMs);
  // Aunque no se pueda publicar el propio, se leen los de los demás.
  let writeError: unknown = null;
  await folder.write(path, advanceName(workerId), JSON.stringify(own), true)
    .catch(cause => { writeError = cause; });

  const before = loadPeers();
  const latest = new Map(before.map(peer => [peer.worker_id, peer]));
  const dir = pickExistingDir(await folder.list([]), ADVANCES_DIR)?.name ?? ADVANCES_DIR;
  for (const entry of await folder.list([dir])) {
    if (entry.isDir || !entry.name.startsWith('Avance_') || !entry.name.endsWith('.json')) continue;
    try {
      const peer = parseAdvance(await folder.read([dir], entry.name));
      const known = latest.get(peer.worker_id);
      if (!known || Date.parse(peer.generated_at) >= Date.parse(known.generated_at)) latest.set(peer.worker_id, peer);
    } catch {
      // Se reintenta en la siguiente vuelta.
    }
  }
  const peers = [...latest.values()].filter(peer =>
    peer.worker_id !== workerId && now.getTime() - Date.parse(peer.generated_at) <= MAX_ADVANCE_AGE_MS);
  writeStored(PEERS_KEY, peers);
  const stock = (list: Advance[]) => JSON.stringify(list.map(peer => [peer.worker_id, peer.sales]).sort());
  return { changed: stock(before) !== stock(peers), peers: peers.length, ...(writeError ? { writeError } : {}) };
}
