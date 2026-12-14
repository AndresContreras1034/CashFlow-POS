import { isMobileApp } from './mobileMode';

/**
 * Almacenamiento del propio teléfono. En un proveedor en la nube (Drive) abrir
 * en modo «añadir» sin datos podría dejar el archivo vacío: allí no se hace.
 */
const LOCAL_PROVIDERS = /^content:\/\/(com\.android\.(providers\.(downloads|media)|externalstorage)\.documents|media)\//;

/**
 * Cada llamada a Android copia los datos varias veces: con un respaldo de un
 * año (50 MB) de una sola vez, el sistema cerraba la app y el archivo quedaba
 * en 0 bytes.
 */
const CHUNK = 512 * 1024;

type Write = (bytes: Uint8Array) => Promise<void>;

/** Abre el archivo elegido y deja que `produce` lo escriba por partes. */
async function writeToPath(path: string, produce: (write: Write) => Promise<void>): Promise<void> {
  const { open, writeFile } = await import('@tauri-apps/plugin-fs');
  const file = await open(path, { write: true, create: true, truncate: true });
  try {
    await produce(async bytes => {
      let rest = bytes;
      while (rest.length > 0) {
        const written = await file.write(rest);
        if (written <= 0) throw new Error('No se pudo escribir el archivo completo.');
        rest = rest.subarray(written);
      }
    });
  } finally {
    await file.close();
  }
  // Android mide el archivo al abrirlo, antes de escribir, y el selector lo
  // entrega como 0 bytes. Reabrirlo sin añadir nada hace que lo mida otra vez.
  // Si falla, el archivo ya está escrito.
  if (LOCAL_PROVIDERS.test(path)) {
    await writeFile(path, new Uint8Array(0), { append: true }).catch(() => undefined);
  }
}

/**
 * En el celular, pide dónde guardar y entrega a `produce` una función para ir
 * escribiendo (partes de 512 KB como mucho). Devuelve false si se canceló.
 */
export async function saveInParts(
  fileName: string,
  produce: (write: Write) => Promise<void>,
): Promise<boolean> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath: fileName });
  if (!path) return false;
  await writeToPath(path, produce);
  return true;
}

/**
 * Guarda un archivo. En Android el WebView no descarga enlaces, así que se usa
 * el selector del sistema. Devuelve false si la persona canceló.
 */
export async function saveFile(fileName: string, content: Blob): Promise<boolean> {
  if (isMobileApp()) {
    return saveInParts(fileName, async write => {
      for (let offset = 0; offset < content.size; offset += CHUNK) {
        await write(new Uint8Array(await content.slice(offset, offset + CHUNK).arrayBuffer()));
      }
    });
  }

  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1_000);
  return true;
}

export const saveJsonFile = (fileName: string, value: unknown): Promise<boolean> =>
  saveFile(fileName, new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
