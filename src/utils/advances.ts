/**
 * Avances entre celulares que venden del mismo inventario. Cada uno publica en
 * `avances/` sus ventas recientes y resta las de los demás que SU último
 * inventario del PC todavía no incluye. No son jornadas: el PC no las importa.
 */
import { readCached, resolveUploadPath, safeId, type SyncFolder } from './driveSync';
import { readStored, writeStored } from './mobileStorage';

export const ADVANCES_DIR = 'avances';
export const SYNC_EVERY_MS = 120_000;
/** Un avance más viejo se ignora (celular perdido o reinstalado). */
export const MAX_ADVANCE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Tolerancia de reloj: un avance «del futuro» más allá de esto no es de fiar. */
export const MAX_ADVANCE_FUTURE_MS = 10 * 60 * 1000;
/** Tope por línea, por venta y por avance: cifras mayores se toman por basura o ataque. */
export const MAX_ITEM_QUANTITY = 100_000;
const MAX_ITEMS_PER_SALE = 500;
const MAX_SALES_PER_ADVANCE = 5_000;

/** true si la fecha no es futura (salvo la tolerancia) ni más vieja que `MAX_ADVANCE_AGE_MS`. */
export function isAdvanceFresh(advance: Pick<Advance, 'generated_at'>, now: number): boolean {
  const age = now - Date.parse(advance.generated_at);
  return Number.isFinite(age) && age <= MAX_ADVANCE_AGE_MS && age >= -MAX_ADVANCE_FUTURE_MS;
}

export interface AdvanceSale {
  /** `sale-<jornada>-<id>` si ya se cerró; si no, `local-<id>`. */
  key: string;
  shift_id: string | null;
  /** Línea fraccionaria: `quantity` = techo (un celular viejo resta de más, nunca de menos) y `quantity_milli` la cantidad exacta. */
  items: { barcode: string; quantity: number; quantity_milli?: number }[];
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

/** Lo ya guardado se vuelve a validar: un avance malo guardado antes de este filtro no debe seguir restando. */
export const loadPeers = (now = Date.now()): Advance[] => {
  const stored = readStored<unknown>(PEERS_KEY);
  if (!Array.isArray(stored)) return [];
  const valid: Advance[] = [];
  for (const entry of stored) {
    try {
      const peer = parseAdvance(JSON.stringify(entry));
      if (isAdvanceFresh(peer, now)) valid.push(peer);
    } catch {
      // Un registro dañado o ajeno se descarta.
    }
  }
  return valid;
};
export const clearPeers = (): void => { writeStored(PEERS_KEY, []); };

export function parseAdvance(text: string): Advance {
  const value = JSON.parse(text) as Partial<Advance> | null;
  if (value?.format !== 'cashflow-advance' || value.format_version !== 1
    || typeof value.worker_id !== 'string' || Number.isNaN(Date.parse(value.generated_at ?? ''))
    || !Array.isArray(value.sales)
    || !value.sales.every(sale => typeof sale?.key === 'string' && Array.isArray(sale.items)
      && sale.items.length <= MAX_ITEMS_PER_SALE
      && sale.items.every(item => typeof item?.barcode === 'string'
        && Number.isSafeInteger(item.quantity) && item.quantity > 0 && item.quantity <= MAX_ITEM_QUANTITY
        && (item.quantity_milli === undefined
          || (Number.isSafeInteger(item.quantity_milli) && item.quantity_milli > 0
            && item.quantity_milli <= MAX_ITEM_QUANTITY * 1000))))
    || value.sales.length > MAX_SALES_PER_ADVANCE
  ) {
    throw new Error('Avance no válido.');
  }
  return value as Advance;
}

/** Unidades por código vendidas por otros y aún no incluidas en el inventario. */
export function peerSold(peers: Advance[], counted: Counted, now = Date.now()): Map<string, number> {
  const sold = new Map<string, number>();
  for (const peer of peers) {
    if (!isAdvanceFresh(peer, now)) continue;
    for (const sale of peer.sales) {
      const shift = sale.shift_id;
      if (shift && counted.applied.has(shift)) continue;
      if (shift && counted.partial.has(shift) && !counted.unapplied.has(sale.key)) continue;
      for (const item of sale.items) sold.set(item.barcode, (sold.get(item.barcode) ?? 0) + item.quantity);
    }
  }
  return sold;
}

/** Como `peerSold`, en milésimas (1 unidad = 1000): suma `quantity_milli` donde lo hay y `quantity × 1000` donde no. */
export function peerSoldMilli(peers: Advance[], counted: Counted, now = Date.now()): Map<string, number> {
  const sold = new Map<string, number>();
  for (const peer of peers) {
    if (!isAdvanceFresh(peer, now)) continue;
    for (const sale of peer.sales) {
      const shift = sale.shift_id;
      if (shift && counted.applied.has(shift)) continue;
      if (shift && counted.partial.has(shift) && !counted.unapplied.has(sale.key)) continue;
      for (const item of sale.items) {
        sold.set(item.barcode, (sold.get(item.barcode) ?? 0) + (item.quantity_milli ?? item.quantity * 1000));
      }
    }
  }
  return sold;
}

/** Lo último que se publicó bien: si no cambió, publicarlo otra vez dentro de poco no aporta nada. */
let lastPublished: { workerId: string; signature: string; at: number } | null = null;
const salesSignature = (sales: AdvanceSale[]): string => JSON.stringify(sales);

/** true si estas mismas ventas ya se publicaron hace menos de `withinMs`. */
export function advanceAlreadyPublished(workerId: string, sales: AdvanceSale[], withinMs = 120_000, now = Date.now()): boolean {
  return lastPublished !== null && lastPublished.workerId === workerId
    && lastPublished.signature === salesSignature(sales) && now - lastPublished.at < withinMs;
}

/** Solo para las pruebas. */
export const forgetPublishedAdvance = (): void => { lastPublished = null; };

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
  // Escribir y listar salen juntas (en el mismo `batch` si la carpeta lo permite).
  const written = folder.write(path, advanceName(workerId), JSON.stringify(own), true)
    .then(() => { lastPublished = { workerId, signature: salesSignature(sales), at: now.getTime() }; })
    .catch(cause => { writeError = cause; });
  const listing = folder.list([ADVANCES_DIR]);
  listing.catch(() => undefined);
  await written;

  const before = loadPeers(now.getTime());
  const latest = new Map(before.map(peer => [peer.worker_id, peer]));
  // El script ya resuelve la carpeta por su nombre: no hace falta listar la raíz para buscarla.
  const entries = (await listing).filter(entry => !entry.isDir && entry.name.startsWith('Avance_') && entry.name.endsWith('.json')
    && entry.name !== advanceName(workerId));
  // Todas las lecturas juntas; las que Drive dice que no cambiaron salen de la memoria.
  const read = await Promise.all(entries.map(async entry => {
    try {
      const advance = parseAdvance(await readCached(folder, [ADVANCES_DIR], entry));
      // El archivo debe ser del vendedor que dice ser: no se acepta uno que suplante a otro.
      return entry.name === advanceName(advance.worker_id) ? advance : null;
    } catch {
      // Se reintenta en la siguiente vuelta.
      return null;
    }
  }));
  for (const peer of read) {
    if (!peer || !isAdvanceFresh(peer, now.getTime())) continue;
    const known = latest.get(peer.worker_id);
    if (!known || Date.parse(peer.generated_at) >= Date.parse(known.generated_at)) latest.set(peer.worker_id, peer);
  }
  const peers = [...latest.values()].filter(peer =>
    peer.worker_id !== workerId && isAdvanceFresh(peer, now.getTime()));
  writeStored(PEERS_KEY, peers);
  const stock = (list: Advance[]) => JSON.stringify(list.map(peer => [peer.worker_id, peer.sales]).sort());
  return { changed: stock(before) !== stock(peers), peers: peers.length, ...(writeError ? { writeError } : {}) };
}
