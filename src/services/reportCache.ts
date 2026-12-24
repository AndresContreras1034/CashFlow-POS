import { WORKDAYS_IMPORTED } from './autoImport';

/**
 * Caché en memoria de los reportes, con vida corta. La clave incluye todo lo que cambia el
 * resultado (consulta + rango + filtros). Así, al volver a una pestaña con el mismo rango no se
 * recalcula; al pulsar «Actualizar» o llegar jornadas importadas se vacía por completo.
 * No guarda errores y comparte la consulta que ya está en vuelo para la misma clave.
 */
export const REPORT_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_ENTRIES = 80;

interface Entry { value: unknown; at: number }

const done = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
let epoch = 0;

export function invalidateReportCache(): void {
  done.clear();
  inflight.clear();
  epoch += 1;
}

/** Valor guardado y aún fresco, o `undefined`. */
export function readCachedReport<T>(key: string): T | undefined {
  const entry = done.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > REPORT_CACHE_TTL_MS) {
    done.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function loadReport<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { force?: boolean } = {},
): Promise<T> {
  if (!options.force) {
    const cached = readCachedReport<T>(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = inflight.get(key);
    if (pending) return pending as Promise<T>;
  }
  const startedAt = epoch;
  const promise: Promise<T> = fetcher()
    .then(value => {
      if (startedAt === epoch) {
        done.delete(key);
        done.set(key, { value, at: Date.now() });
        while (done.size > MAX_ENTRIES) {
          const oldest = done.keys().next().value;
          if (oldest === undefined) break;
          done.delete(oldest);
        }
      }
      return value;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

/** Clave estable para un filtro: mismos campos → misma clave, sin importar el orden. */
export function reportKey(name: string, params: object): string {
  const entries = Object.entries(params as Record<string, unknown>)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `${name}|${JSON.stringify(entries)}`;
}

// Llegaron jornadas importadas: todo lo guardado puede estar viejo. Este oyente se registra al
// cargar el módulo, antes que el de cualquier pantalla, así que corre primero.
if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener(WORKDAYS_IMPORTED, invalidateReportCache);
}
