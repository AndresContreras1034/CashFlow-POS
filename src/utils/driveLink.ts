/**
 * Conexión directa con Drive: habla por HTTPS con el script publicado en la cuenta del
 * negocio (`docs/drive-script/Codigo.gs`). No usa servicios de Google ni el selector de carpetas de Android.
 */
import { runOpsOneByOne, type BatchOp, type BatchResult, type FolderEntry, type SyncFolder } from './driveSync';

const CODE = /^(https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/[A-Za-z0-9_-]+\/exec)#([A-Za-z0-9]{32,})$/;
const TIMEOUT_MS = 45_000;
/** Máximo de operaciones que acepta el script en un `batch`. */
export const MAX_BATCH_OPS = 25;
/** Scripts viejos que no conocen `batch` (responden «Orden no válida.»): se les habla orden por orden. */
const withoutBatch = new Set<string>();
/** Solo para las pruebas. */
export const forgetBatchSupport = (): void => withoutBatch.clear();

/** Código que viene dentro del APK (`VITE_DRIVE_CODE` en `.env.local`); vacío si no se puso. */
export const builtInDriveCode = (): string => (import.meta.env.VITE_DRIVE_CODE ?? '').trim();

export const isDriveLink = (uri: string): boolean => uri.startsWith('https://');

/** El código es `<URL del script>#<clave>`; los espacios que meta WhatsApp al copiar se quitan. */
export function parseDriveLink(code: string): { url: string; key: string } {
  const match = CODE.exec(code.replace(/\s+/g, ''));
  if (!match) throw new Error('El código de conexión no está completo. Cópialo entero, como lo envió el administrador.');
  return { url: match[1], key: match[2] };
}

/** Espera corta para lo que bloquea una pantalla (el registro inicial): el script frío puede tardar, pero no minutos. */
export const FAST_TIMEOUT_MS = 8_000;

export interface DriveLinkOptions {
  /** Tiempo máximo por intento (por omisión 45 s). */
  timeoutMs?: number;
  /** Reintentos inmediatos ante un fallo de red; solo para órdenes que no escriben (repetir una lectura es seguro). */
  retries?: number;
}

export function driveLinkFolder(code: string, options: DriveLinkOptions = {}): SyncFolder {
  const { url, key } = parseDriveLink(code);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const retries = options.retries ?? 0;
  const call = async <T>(command: string, path: string[], extra: Record<string, unknown> = {}): Promise<T> => {
    const writes = command === 'write' || (Array.isArray(extra.ops) && (extra.ops as BatchOp[]).some(op => op.command === 'write'));
    const attempts = writes ? 1 : 1 + retries;
    let text = '';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        // Cuerpo de texto sin cabeceras propias: así no hay consulta CORS previa (el script no la atiende).
        const response = await fetch(url, { method: 'POST', body: JSON.stringify({ key, command, path, ...extra }), signal: abort.signal });
        text = await response.text();
        break;
      } catch {
        if (attempt === attempts) throw new Error('Sin conexión con Drive. Se reintentará.');
      } finally {
        clearTimeout(timer);
      }
    }
    let data: { ok?: boolean; error?: string };
    try {
      data = JSON.parse(text) as typeof data;
    } catch {
      throw new Error('Drive no respondió como se esperaba. Avisa al administrador: revisar la publicación del script.');
    }
    if (!data.ok) throw new Error(data.error ?? 'Drive rechazó la operación.');
    return data as T;
  };
  const single: Pick<SyncFolder, 'list' | 'read' | 'write'> = {
    list: async path => (await call<{ entries: FolderEntry[] }>('list', path)).entries,
    read: async (path, name) => (await call<{ content: string }>('read', path, { name })).content,
    write: async (path, name, content, replace = false) =>
      (await call<{ result: 'created' | 'exists' }>('write', path, { name, content, replace })).result,
  };
  const batch = async (ops: BatchOp[]): Promise<BatchResult[]> => {
    if (ops.length === 0) return [];
    if (withoutBatch.has(url)) return runOpsOneByOne(single, ops);
    const results: BatchResult[] = [];
    for (let from = 0; from < ops.length; from += MAX_BATCH_OPS) {
      const chunk = ops.slice(from, from + MAX_BATCH_OPS);
      try {
        const answer = await call<{ results: BatchResult[] }>('batch', [], { ops: chunk });
        if (!Array.isArray(answer.results) || answer.results.length !== chunk.length) {
          throw new Error('Drive no respondió como se esperaba. Avisa al administrador: revisar la publicación del script.');
        }
        results.push(...answer.results);
      } catch (cause) {
        // Script sin actualizar: se recuerda y se sigue como antes, sin perder esta tanda.
        if (cause instanceof Error && cause.message === 'Orden no válida.' && from === 0) {
          withoutBatch.add(url);
          return runOpsOneByOne(single, ops);
        }
        throw cause;
      }
    }
    return results;
  };
  return { ...single, batch };
}
