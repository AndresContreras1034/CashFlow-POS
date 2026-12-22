/// <reference types="vite/client" />
/** Arnés de pruebas: ejecuta el Codigo.gs REAL contra un Drive de mentira (carpetas y archivos en memoria). */
import source from '../../docs/drive-script/Codigo.gs?raw';

const iterator = <T>(items: T[]) => { let i = 0; return { hasNext: () => i < items.length, next: () => items[i++] }; };
const fakeFile = (name: string, content: string) => ({
  name, content, trashed: false,
  getName: () => name,
  getId: () => name,
  setTrashed(value: boolean) { this.trashed = value; },
  getLastUpdated: () => new Date(1000),
  getSize: () => content.length,
  setContent(next: string) { this.content = next; },
  getBlob() { return { getDataAsString: () => this.content }; },
});
let nextId = 1;
export class FakeFolder {
  id = `h${nextId++}`;
  trashed = false;
  folders: FakeFolder[] = [];
  files: ReturnType<typeof fakeFile>[] = [];
  constructor(private name: string) {}
  getName() { return this.name; }
  getId() { return this.id; }
  isTrashed() { return this.trashed; }
  getDateCreated() { return new Date(1); }
  getLastUpdated() { return new Date(1); }
  getFolders() { return iterator(this.folders); }
  getFiles() { return iterator(this.files.filter(f => !f.trashed)); }
  getFoldersByName(n: string) { return iterator(this.folders.filter(f => f.name === n)); }
  getFilesByName(n: string) { return iterator(this.files.filter(f => f.name === n && !f.trashed)); }
  createFolder(n: string) { const f = new FakeFolder(n); this.folders.push(f); return f; }
  createFile(n: string, c: string) { this.files.push(fakeFile(n, c)); }
}

/** «Mi unidad» con CashFlow-Sync dentro; devuelve las dos. */
export function newScriptDrive() {
  const drive = new FakeFolder('Mi unidad');
  const sync = drive.createFolder('CashFlow-Sync');
  return { drive, sync };
}

/** Crea (si hace falta) la ruta de carpetas bajo `root` y devuelve la última. */
export function folderAt(root: FakeFolder, path: string[]): FakeFolder {
  return path.reduce((folder, name) => folder.folders.find(f => f.getName() === name) ?? folder.createFolder(name), root);
}

/** Todos los archivos del árbol: «ruta/carpeta» -> nombres (para comparar antes y después). */
export function snapshotFiles(root: FakeFolder, prefix = ''): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (root.files.length) out[prefix] = root.files.filter(f => !f.trashed).map(f => f.name).sort();
  for (const child of root.folders) {
    const here = prefix ? `${prefix}/${child.getName()}` : child.getName();
    Object.assign(out, snapshotFiles(child, here));
    if (!child.files.length && !child.folders.length) out[here] = [];
  }
  return out;
}

export interface ScriptCall { command: string; ops?: number; key: string; response: string }

/** El `doPost` del script real, con las propiedades de claves dadas. */
export function scriptDoPost(drive: FakeFolder, props: Record<string, string>) {
  return new Function('DriveApp', 'PropertiesService', 'LockService', 'ContentService', `${source}\nreturn doPost;`)(
    { getRootFolder: () => drive },
    { getScriptProperties: () => ({ getProperty: (name: string) => props[name] ?? null }) },
    { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
    { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
  ) as (event: unknown) => string;
}

/** Un `fetch` que habla con el script real y anota cada llamada. */
export function scriptFetch(drive: FakeFolder, props: Record<string, string>, log: ScriptCall[] = []) {
  const doPost = scriptDoPost(drive, props);
  const fetcher = async (_: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { command: string; ops?: unknown[]; key: string };
    const response = doPost({ postData: { contents: init.body } });
    log.push({ command: body.command, ops: body.ops?.length, key: body.key, response });
    return { text: async () => response };
  };
  return { fetcher, log };
}
