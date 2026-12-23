/**
 * Acciones en lote (ADM-06): llaman, UNA POR UNA y en orden, al mismo comando individual de siempre.
 * Las reglas de dinero las sigue decidiendo el servidor: aquí solo se junta lo que cada llamada responde.
 */

export interface BatchFailure<T> { item: T; error: string }

export interface BatchResult<T> {
  done: T[];
  failed: BatchFailure<T>[];
}

export interface BatchProgress<T> {
  /** Cuántas se llevan terminadas (con éxito o con error). */
  finished: number;
  total: number;
  /** La que se está procesando ahora (`null` al terminar). */
  current: T | null;
}

const messageOf = (cause: unknown): string =>
  typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : 'Error desconocido';

/**
 * Procesa `items` en secuencia. Si una falla NO se detiene: sigue con las demás y la anota.
 * `action` puede lanzar o devolver un texto de fallo envuelto en `{ error }` (cuando el comando
 * responde «no se pudo» sin lanzar, como el reintento de una venta).
 */
export async function runBatch<T>(
  items: readonly T[],
  action: (item: T) => Promise<void | { error: string }>,
  onProgress?: (progress: BatchProgress<T>) => void,
): Promise<BatchResult<T>> {
  const result: BatchResult<T> = { done: [], failed: [] };
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    onProgress?.({ finished: index, total: items.length, current: item });
    try {
      const outcome = await action(item);
      if (outcome && typeof outcome === 'object' && 'error' in outcome) result.failed.push({ item, error: outcome.error });
      else result.done.push(item);
    } catch (cause) {
      result.failed.push({ item, error: messageOf(cause) });
    }
  }
  onProgress?.({ finished: items.length, total: items.length, current: null });
  return result;
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString('es-CO')} ${count === 1 ? one : many}`;

/** Resumen para el dueño: cuántas salieron bien y cuántas no (y que las demás siguieron). */
export function summarizeBatch(
  result: Pick<BatchResult<unknown>, 'done' | 'failed'>,
  words: { doneOne: string; doneMany: string; failedOne?: string; failedMany?: string },
): string {
  const ok = result.done.length;
  const bad = result.failed.length;
  if (bad === 0) return `Listo: ${plural(ok, words.doneOne, words.doneMany)}.`;
  const failedPart = plural(bad, words.failedOne ?? 'falló', words.failedMany ?? 'fallaron');
  if (ok === 0) return `No se pudo con ninguna: ${failedPart}. No se cambió nada.`;
  return `${plural(ok, words.doneOne, words.doneMany)} y ${failedPart}. Las que fallaron no frenaron a las demás.`;
}

/** Deja en la selección solo lo que sigue existiendo (tras recargar la lista). */
export function pruneSelection<K>(selected: ReadonlySet<K>, existing: Iterable<K>): Set<K> {
  const alive = new Set(existing);
  return new Set([...selected].filter(key => alive.has(key)));
}

export function toggleSelection<K>(selected: ReadonlySet<K>, key: K): Set<K> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Filtra por vendedor (`''` = todos). */
export function filterByWorker<T>(items: readonly T[], workerKey: string, keyOf: (item: T) => string | null | undefined): T[] {
  return workerKey ? items.filter(item => keyOf(item) === workerKey) : [...items];
}

/** Vendedores distintos (id → nombre), por orden alfabético, para el filtro. */
export function workerOptions<T>(
  items: readonly T[], keyOf: (item: T) => string | null | undefined, nameOf: (item: T) => string | null | undefined,
): { id: string; name: string }[] {
  const map = new Map<string, string>();
  for (const item of items) {
    const key = keyOf(item);
    if (key) map.set(key, nameOf(item) || key);
  }
  return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
