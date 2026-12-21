/**
 * Junta en una sola llamada a Drive lo que varias tareas piden a la vez.
 *
 * Cada llamada al script tarda segundos. Si la vuelta de sincronización lanza sus tareas
 * (identidad, bajada, avances, rechazos) en paralelo con carpetas «de tarea» creadas aquí,
 * las lecturas y escrituras que piden al mismo tiempo viajan juntas en un `batch`.
 * Se envía la tanda cuando TODAS las tareas están esperando a Drive (o ya terminaron).
 * Si el script es viejo (sin `batch`), las tareas corren una tras otra, como antes.
 */
import type { BatchOp, BatchResult, FolderEntry, SyncFolder } from './driveSync';

/** Por si una tarea se queda esperando otra cosa (base local): se envía lo que haya. */
const MAX_WAIT_MS = 400;

interface Pending {
  op: BatchOp;
  task: number;
  settle(result: BatchResult): void;
  fail(error: unknown): void;
}

export async function runCoalesced<T>(folder: SyncFolder, tasks: Array<(folder: SyncFolder) => Promise<T>>): Promise<T[]> {
  const batch = folder.batch?.bind(folder);
  if (!batch) {
    const results: T[] = [];
    for (const task of tasks) results.push(await task(folder));
    return results;
  }

  const queue: Pending[] = [];
  const waiting = tasks.map(() => 0);
  const finished = tasks.map(() => false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let checking = false;

  const flush = (): void => {
    if (timer) { clearTimeout(timer); timer = null; }
    const sending = queue.splice(0);
    if (sending.length === 0) return;
    batch(sending.map(item => item.op)).then(results => {
      sending.forEach((item, index) => {
        waiting[item.task] -= 1;
        item.settle(results[index] ?? { ok: false, error: 'Drive no respondió como se esperaba.' });
      });
    }, error => {
      sending.forEach(item => { waiting[item.task] -= 1; item.fail(error); });
    });
  };

  const allWaiting = (): boolean => tasks.every((_, index) => finished[index] || waiting[index] > 0);

  /**
   * Cuando ninguna tarea tiene algo más que pedir sin esperar, se envía lo acumulado. La revisión
   * se hace en el turno siguiente, para que las peticiones que salen una tras otra viajen juntas.
   */
  const maybeFlush = (): void => {
    if (queue.length === 0 || checking) return;
    checking = true;
    setTimeout(() => {
      checking = false;
      if (queue.length === 0) return;
      if (allWaiting()) flush();
      else if (!timer) timer = setTimeout(flush, MAX_WAIT_MS);
    }, 0);
  };

  const facade = (task: number): SyncFolder => {
    const ask = (op: BatchOp): Promise<BatchResult> => new Promise((resolve, reject) => {
      waiting[task] += 1;
      queue.push({ op, task, settle: resolve, fail: reject });
      maybeFlush();
    });
    const unwrap = async (op: BatchOp): Promise<BatchResult & { ok: true }> => {
      const result = await ask(op);
      if (!result.ok) throw new Error(result.error);
      return result;
    };
    return {
      list: async path => (await unwrap({ command: 'list', path })).entries as FolderEntry[],
      read: async (path, name) => (await unwrap({ command: 'read', path, name })).content as string,
      write: async (path, name, content, replace = false) =>
        (await unwrap({ command: 'write', path, name, content, replace })).result as 'created' | 'exists',
    };
  };

  return Promise.all(tasks.map(async (run, index) => {
    try {
      return await run(facade(index));
    } finally {
      finished[index] = true;
      maybeFlush();
    }
  }));
}
