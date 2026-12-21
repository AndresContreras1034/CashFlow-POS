/**
 * Conexión directa con Drive: habla por HTTPS con el script publicado en la cuenta del
 * negocio (`docs/drive-script/Codigo.gs`). No usa servicios de Google ni el selector de carpetas de Android.
 */
import type { FolderEntry, SyncFolder } from './driveSync';

const CODE = /^(https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/[A-Za-z0-9_-]+\/exec)#([A-Za-z0-9]{32,})$/;
const TIMEOUT_MS = 45_000;

/** Código que viene dentro del APK (`VITE_DRIVE_CODE` en `.env.local`); vacío si no se puso. */
export const builtInDriveCode = (): string => (import.meta.env.VITE_DRIVE_CODE ?? '').trim();

export const isDriveLink = (uri: string): boolean => uri.startsWith('https://');

/** El código es `<URL del script>#<clave>`; los espacios que meta WhatsApp al copiar se quitan. */
export function parseDriveLink(code: string): { url: string; key: string } {
  const match = CODE.exec(code.replace(/\s+/g, ''));
  if (!match) throw new Error('El código de conexión no está completo. Cópialo entero, como lo envió el administrador.');
  return { url: match[1], key: match[2] };
}

export function driveLinkFolder(code: string): SyncFolder {
  const { url, key } = parseDriveLink(code);
  const call = async <T>(command: string, path: string[], extra: Record<string, unknown> = {}): Promise<T> => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    let text: string;
    try {
      // Cuerpo de texto sin cabeceras propias: así no hay consulta CORS previa (el script no la atiende).
      const response = await fetch(url, { method: 'POST', body: JSON.stringify({ key, command, path, ...extra }), signal: abort.signal });
      text = await response.text();
    } catch {
      throw new Error('Sin conexión con Drive. Se reintentará.');
    } finally {
      clearTimeout(timer);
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
  return {
    list: async path => (await call<{ entries: FolderEntry[] }>('list', path)).entries,
    read: async (path, name) => (await call<{ content: string }>('read', path, { name })).content,
    write: async (path, name, content, replace = false) =>
      (await call<{ result: 'created' | 'exists' }>('write', path, { name, content, replace })).result,
  };
}
