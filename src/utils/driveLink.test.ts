/// <reference types="vite/client" />
import source from '../../docs/drive-script/Codigo.gs?raw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { driveLinkFolder, parseDriveLink } from './driveLink';

const KEY = 'a'.repeat(64);
const CODE = `https://script.google.com/macros/s/AKf_x-1/exec#${KEY}`;

const iterator = <T>(items: T[]) => { let i = 0; return { hasNext: () => i < items.length, next: () => items[i++] }; };
const fakeFile = (name: string, content: string) => ({
  name, content,
  getName: () => name,
  getLastUpdated: () => new Date(1000),
  getSize: () => content.length,
  setContent(next: string) { this.content = next; },
  getBlob() { return { getDataAsString: () => this.content }; },
});
class FakeFolder {
  folders: FakeFolder[] = [];
  files: ReturnType<typeof fakeFile>[] = [];
  constructor(private name: string) {}
  getName() { return this.name; }
  getDateCreated() { return new Date(1); }
  getLastUpdated() { return new Date(1); }
  getFolders() { return iterator(this.folders); }
  getFiles() { return iterator(this.files); }
  getFoldersByName(n: string) { return iterator(this.folders.filter(f => f.name === n)); }
  getFilesByName(n: string) { return iterator(this.files.filter(f => f.name === n)); }
  createFolder(n: string) { const f = new FakeFolder(n); this.folders.push(f); return f; }
  createFile(n: string, c: string) { this.files.push(fakeFile(n, c)); }
}

/** Corre el script real (Codigo.gs) con un Drive de mentira. */
function serveScript() {
  const drive = new FakeFolder('Mi unidad');
  drive.createFolder('CashFlow-Sync').createFolder('inventario').createFile('Inventario_1.json', '{"a":1}');
  const doPost = new Function('DriveApp', 'PropertiesService', 'LockService', 'ContentService', `${source}\nreturn doPost;`)(
    { getRootFolder: () => drive },
    { getScriptProperties: () => ({ getProperty: () => KEY }) },
    { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
    { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
  ) as (event: unknown) => string;
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const text = doPost({ postData: { contents: init.body } });
    return { text: async () => text };
  });
}

describe('conexión directa con Drive', () => {
  beforeEach(serveScript);

  it('acepta el código con espacios y rechaza uno incompleto u otro sitio', () => {
    expect(parseDriveLink(` ${CODE.slice(0, 30)}\n${CODE.slice(30)} `).key).toBe(KEY);
    expect(() => parseDriveLink(CODE.split('#')[0])).toThrow('código');
    expect(() => parseDriveLink(`https://otro.example/exec#${KEY}`)).toThrow('código');
  });

  it('lista, lee y escribe sin pisar lo que ya está, salvo que se pida', async () => {
    const folder = driveLinkFolder(CODE);
    expect((await folder.list(['inventario'])).map(e => e.name)).toEqual(['Inventario_1.json']);
    expect(await folder.read(['inventario'], 'Inventario_1.json')).toBe('{"a":1}');
    expect(await folder.list(['jornadas'])).toEqual([]);
    expect(await folder.write(['jornadas', 'V001'], 'J.json', '{"n":1}')).toBe('created');
    expect(await folder.write(['jornadas', 'V001'], 'J.json', '{"n":2}')).toBe('exists');
    expect(await folder.read(['jornadas', 'V001'], 'J.json')).toBe('{"n":1}');
    await folder.write(['jornadas', 'V001'], 'J.json', '{"n":3}', true);
    expect(await folder.read(['jornadas', 'V001'], 'J.json')).toBe('{"n":3}');
  });

  it('el celular no puede escribir el inventario ni entrar con otra clave', async () => {
    await expect(driveLinkFolder(CODE).write(['inventario'], 'Inventario_2.json', '{}')).rejects.toThrow('solo lectura');
    for (const path of [['configuracion', 'V001'], ['rechazadas'], ['Configuracion'], []]) {
      await expect(driveLinkFolder(CODE).write(path, 'x.json', '{}')).rejects.toThrow('solo lectura');
    }
    await expect(driveLinkFolder(CODE.replace(KEY, 'b'.repeat(64))).list([])).rejects.toThrow('clave');
  });

  it('sin red lo dice claro', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline'); });
    await expect(driveLinkFolder(CODE).list([])).rejects.toThrow('Sin conexión');
  });
});
