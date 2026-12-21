/// <reference types="vite/client" />
import source from '../../docs/drive-script/Codigo.gs?raw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { driveLinkFolder, parseDriveLink } from './driveLink';

const KEY = 'a'.repeat(64);
const CODE = `https://script.google.com/macros/s/AKf_x-1/exec#${KEY}`;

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
class FakeFolder {
  folders: FakeFolder[] = [];
  files: ReturnType<typeof fakeFile>[] = [];
  constructor(private name: string) {}
  getName() { return this.name; }
  getDateCreated() { return new Date(1); }
  getLastUpdated() { return new Date(1); }
  getFolders() { return iterator(this.folders); }
  getFiles() { return iterator(this.files.filter(f => !f.trashed)); }
  getFoldersByName(n: string) { return iterator(this.folders.filter(f => f.name === n)); }
  getFilesByName(n: string) { return iterator(this.files.filter(f => f.name === n && !f.trashed)); }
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

/** El mismo script con las dos claves reales: la del celular y la del PC. */
function newDrive() {
  const drive = new FakeFolder('Mi unidad');
  drive.createFolder('CashFlow-Sync').createFolder('inventario').createFile('Inventario_1.json', '{"a":1}');
  return drive;
}

function callWithKeys(props: Record<string, string>, request: Record<string, unknown>, drive = newDrive()) {
  const doPost = new Function('DriveApp', 'PropertiesService', 'LockService', 'ContentService', `${source}\nreturn doPost;`)(
    { getRootFolder: () => drive },
    { getScriptProperties: () => ({ getProperty: (name: string) => props[name] ?? null }) },
    { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
    { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
  ) as (event: unknown) => string;
  return JSON.parse(doPost({ postData: { contents: JSON.stringify(request) } })) as { ok: boolean; error?: string; entries?: { path: string }[] };
}

describe('dos claves: celular y PC', () => {
  const props = { KEY: 'clave-celular', ADMIN_KEY: 'clave-pc' };
  const drive = newDrive();
  const asPhone = (request: Record<string, unknown>) => callWithKeys(props, { key: 'clave-celular', ...request }, drive);
  const asAdmin = (request: Record<string, unknown>) => callWithKeys(props, { key: 'clave-pc', ...request }, drive);

  it('el PC lista todo, escribe el inventario y borra; el celular no puede nada de eso', () => {
    expect(asAdmin({ command: 'list_tree', path: [] }).entries?.map(e => e.path)).toEqual(['inventario/Inventario_1.json']);
    expect(asAdmin({ command: 'write', path: ['inventario'], name: 'Inventario_2.json', content: '{}' }).ok).toBe(true);
    expect(asAdmin({ command: 'remove', path: ['inventario'], name: 'Inventario_1.json' }).ok).toBe(true);
    expect(asAdmin({ command: 'list_tree', path: [] }).entries?.map(e => e.path)).toEqual(['inventario/Inventario_2.json']);
    expect(asPhone({ command: 'list_tree', path: [] })).toMatchObject({ ok: false, error: 'Orden no válida.' });
    expect(asPhone({ command: 'remove', path: ['inventario'], name: 'Inventario_2.json' })).toMatchObject({ ok: false, error: 'Orden no válida.' });
    expect(asPhone({ command: 'write', path: ['inventario'], name: 'x.json', content: '{}' }).error).toContain('solo lectura');
  });

  it('el celular no lee el historial de ventas ni los inventarios archivados, el PC sí', () => {
    for (const path of [['procesadas'], ['procesadas', 'v1', '2026-12'], ['inventario', 'archivo']]) {
      expect(asPhone({ command: 'list', path })).toMatchObject({ ok: false, error: 'Esa carpeta no es para el celular.' });
      expect(asPhone({ command: 'read', path, name: 'a.json' })).toMatchObject({ ok: false, error: 'Esa carpeta no es para el celular.' });
    }
    expect(asPhone({ command: 'list', path: ['inventario'] }).ok).toBe(true);
    expect(asAdmin({ command: 'list', path: ['procesadas'] }).ok).toBe(true);
  });

  it('el celular no pisa una jornada ya enviada ni crea rutas muy profundas', () => {
    const w = (name: string, content: string, path = ['jornadas', 'V1']) =>
      asPhone({ command: 'write', path, name, content, replace: true });
    expect(w('Jornada_V1_a.json', '{"a":1}').ok).toBe(true);
    expect(w('Jornada_V1_a.json', '{"a":2}')).toMatchObject({ ok: true, result: 'exists' });
    expect(w('EnVivo_V1.json', '{"a":1}').ok).toBe(true);
    expect(w('EnVivo_V1.json', '{"a":2}')).toMatchObject({ ok: true, result: 'created' });
    expect(w('x.json', '{}', ['jornadas', 'a', 'b', 'c'])).toMatchObject({ ok: false, error: 'Ruta demasiado profunda.' });
  });

  it('una clave desconocida o vacía no entra, y rutas con .. se rechazan', () => {
    for (const key of ['otra', '', undefined]) {
      expect(callWithKeys(props, { key, command: 'list', path: [] }).ok).toBe(false);
    }
    expect(asAdmin({ command: 'remove', path: ['..'], name: 'a.json' }).error).toBe('Ruta no válida.');
  });

  it('si las dos claves fueran iguales, el celular nunca llega a administrador', () => {
    const same = { KEY: 'igual', ADMIN_KEY: 'igual' };
    expect(callWithKeys(same, { key: 'igual', command: 'list_tree', path: [] }).ok).toBe(false);
    expect(callWithKeys(same, { key: 'igual', command: 'remove', path: ['inventario'], name: 'Inventario_1.json' }).ok).toBe(false);
  });
});
