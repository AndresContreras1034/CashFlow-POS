import { isMobileApp } from './mobileMode';

/**
 * Almacenamiento del propio teléfono. En un proveedor en la nube (Drive) abrir
 * en modo «añadir» sin datos podría dejar el archivo vacío: allí no se hace.
 */
const LOCAL_PROVIDERS = /^content:\/\/(com\.android\.(providers\.(downloads|media)|externalstorage)\.documents|media)\//;

/**
 * Guarda un archivo. En Android el WebView no descarga enlaces, así que se usa
 * el selector del sistema. Devuelve false si la persona canceló.
 */
export async function saveFile(fileName: string, content: Blob): Promise<boolean> {
  if (isMobileApp()) {
    const [{ save }, { writeFile }] = await Promise.all([
      import('@tauri-apps/plugin-dialog'),
      import('@tauri-apps/plugin-fs'),
    ]);
    const path = await save({ defaultPath: fileName });
    if (!path) return false;
    await writeFile(path, new Uint8Array(await content.arrayBuffer()));
    // Android mide el archivo al abrirlo, antes de escribir, y el selector lo
    // entrega como 0 bytes. Reabrirlo sin añadir nada hace que lo mida otra vez.
    // Si falla, el archivo ya está escrito.
    if (LOCAL_PROVIDERS.test(path)) {
      await writeFile(path, new Uint8Array(0), { append: true }).catch(() => undefined);
    }
    return true;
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
