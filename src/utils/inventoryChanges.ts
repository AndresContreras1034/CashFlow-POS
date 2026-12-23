/**
 * Aviso «Llegó mercancía / Se agotó»: compara el stock que el celular tenía con el del inventario nuevo.
 * Puro: no calcula el stock (lo entrega el catálogo tal cual); solo lo compara y arma el texto.
 */
export interface StockEntry { id: number; name: string; stock: number }
export interface StockChange { id: number; name: string; from: number; to: number }
export interface InventoryChanges { risen: StockChange[]; soldOut: StockChange[] }
/** id de variante → stock que se vio la última vez. */
export type StockBaseline = Record<string, number>;
export interface StoredBaseline { snapshotId: string; stock: StockBaseline }

export const BASELINE_KEY = 'cashflow.inventory.baseline:v1';
/** Cuántos nombres se muestran antes de «y N más». */
export const ABBREVIATED_NAMES = 3;

export const baselineOf = (entries: readonly StockEntry[]): StockBaseline =>
  Object.fromEntries(entries.map(entry => [String(entry.id), entry.stock]));

/**
 * Qué subió y qué se agotó. Sin base anterior no hay comparación (primera vez: sin aviso).
 * «Subió» = hay más que antes y ya hay existencias (o es un producto nuevo con existencias); «se agotó» = había y ya no hay.
 */
export function diffInventory(previous: StockBaseline | null, next: readonly StockEntry[]): InventoryChanges {
  const changes: InventoryChanges = { risen: [], soldOut: [] };
  if (!previous) return changes;
  for (const entry of next) {
    const before = previous[String(entry.id)];
    if (before === undefined) {
      if (entry.stock > 0) changes.risen.push({ id: entry.id, name: entry.name, from: 0, to: entry.stock });
    } else if (before > 0 && entry.stock <= 0) {
      changes.soldOut.push({ id: entry.id, name: entry.name, from: before, to: entry.stock });
    } else if (entry.stock > 0 && entry.stock > before) {
      changes.risen.push({ id: entry.id, name: entry.name, from: before, to: entry.stock });
    }
  }
  return changes;
}

export const hasChanges = (changes: InventoryChanges): boolean => changes.risen.length + changes.soldOut.length > 0;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** «Llegó mercancía: 9 productos subieron / 2 se agotaron» (solo las partes que hay). */
export function inventoryNoticeText(changes: InventoryChanges): string {
  const parts: string[] = [];
  if (changes.risen.length > 0) parts.push(`${plural(changes.risen.length, 'producto subió', 'productos subieron')}`);
  if (changes.soldOut.length > 0) parts.push(`${plural(changes.soldOut.length, 'se agotó', 'se agotaron')}`);
  const head = changes.risen.length > 0 ? 'Llegó mercancía' : 'Cambió el inventario';
  return `${head}: ${parts.join(' / ')}`;
}

/** «Arequipe, Leche, Pan y 4 más». */
export function abbreviatedNames(list: readonly Pick<StockChange, 'name'>[], max = ABBREVIATED_NAMES): string {
  const names = [...new Set(list.map(item => item.name))];
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} y ${names.length - max} más`;
}

export function readBaseline(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): StoredBaseline | null {
  try {
    const parsed = JSON.parse(storage?.getItem(BASELINE_KEY) ?? 'null') as StoredBaseline | null;
    return parsed && typeof parsed.snapshotId === 'string' && parsed.stock && typeof parsed.stock === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeBaseline(value: StoredBaseline, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(BASELINE_KEY, JSON.stringify(value));
  } catch {
    // Sin espacio: la próxima comparación simplemente arranca sin base (sin aviso falso).
  }
}

/**
 * Un paso completo: dado el snapshot actual y el catálogo, decide si hay aviso y cuál es la base nueva.
 * Mismo snapshot → solo se actualiza la base (ventas propias bajan el stock sin que sea «mercancía»).
 */
export function evaluateInventory(
  stored: StoredBaseline | null, snapshotId: string, entries: readonly StockEntry[],
): { changes: InventoryChanges | null; baseline: StoredBaseline } {
  const baseline: StoredBaseline = { snapshotId, stock: baselineOf(entries) };
  if (!stored || stored.snapshotId === snapshotId) return { changes: null, baseline };
  const changes = diffInventory(stored.stock, entries);
  return { changes: hasChanges(changes) ? changes : null, baseline };
}
