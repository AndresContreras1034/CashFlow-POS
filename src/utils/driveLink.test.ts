/// <reference types="vite/client" />
import source from '../../docs/drive-script/Codigo.gs?raw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { driveLinkFolder, forgetBatchSupport, MAX_BATCH_OPS, parseDriveLink } from './driveLink';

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
let nextId = 1;
class FakeFolder {
  id = `f${nextId++}`;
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

type Answer = { ok: boolean; error?: string; results?: Array<Record<string, unknown>>; entries?: { name: string }[] };

describe('comando batch', () => {
  const props = { KEY: 'clave-celular', ADMIN_KEY: 'clave-pc' };
  const run = (key: string, request: Record<string, unknown>, drive = newDrive()) =>
    callWithKeys(props, { key, command: 'batch', ...request }, drive) as unknown as Answer;

  it('junta lecturas, listas y escrituras en una llamada, en orden', () => {
    const drive = newDrive();
    const answer = run('clave-celular', { ops: [
      { command: 'write', path: ['jornadas', 'V1'], name: 'a.json', content: '{"a":1}' },
      { command: 'list', path: ['jornadas', 'V1'] },
      { command: 'read', path: ['inventario'], name: 'Inventario_1.json' },
    ] }, drive);
    expect(answer.ok).toBe(true);
    expect(answer.results).toEqual([
      { ok: true, result: 'created' },
      { ok: true, entries: [{ name: 'a.json', isDir: false, lastModified: 1000, size: 7 }] },
      { ok: true, content: '{"a":1}' },
    ]);
  });

  it('un error en una operación no tumba las demás', () => {
    const answer = run('clave-celular', { ops: [
      { command: 'read', path: ['inventario'], name: 'no-existe.json' },
      { command: 'list', path: ['inventario'] },
      { command: 'write', path: ['inventario'], name: 'x.json', content: '{}' },
      { command: 'list', path: ['..'] },
    ] });
    expect(answer.ok).toBe(true);
    expect(answer.results?.map(r => r.ok)).toEqual([false, true, false, false]);
    expect(answer.results?.[0].error).toContain('No existe');
    expect(answer.results?.[2].error).toContain('solo lectura');
    expect(answer.results?.[3].error).toBe('Ruta no válida.');
  });

  it('el celular no puede listar todo, borrar ni leer lo bloqueado; el PC sí', () => {
    const ops = [
      { command: 'list_tree', path: [] },
      { command: 'remove', path: ['inventario'], name: 'Inventario_1.json' },
      { command: 'list', path: ['procesadas'] },
      { command: 'read', path: ['inventario', 'archivo'], name: 'a.json' },
    ];
    const phone = run('clave-celular', { ops });
    expect(phone.results).toEqual([
      { ok: false, error: 'Orden no válida.' }, { ok: false, error: 'Orden no válida.' },
      { ok: false, error: 'Esa carpeta no es para el celular.' }, { ok: false, error: 'Esa carpeta no es para el celular.' },
    ]);
    const drive = newDrive();
    const admin = run('clave-pc', { ops: [ops[0], ops[2], ops[1]] }, drive);
    expect(admin.results?.map(r => r.ok)).toEqual([true, true, true]);
    expect(callWithKeys(props, { key: 'clave-pc', command: 'list_tree', path: [] }, drive).entries).toEqual([]);
  });

  it('las reglas de escritura del celular siguen igual dentro del batch', () => {
    const w = (name: string, content: string, path = ['jornadas', 'V1']) =>
      ({ command: 'write', path, name, content, replace: true });
    const answer = run('clave-celular', { ops: [
      w('Jornada_V1_a.json', '{"a":1}'), w('Jornada_V1_a.json', '{"a":2}'),
      w('EnVivo_V1.json', '{"a":1}'), w('EnVivo_V1.json', '{"a":2}'),
      w('x.json', '{}', ['jornadas', 'a', 'b', 'c']), w('x.txt', 'x'),
    ] });
    expect(answer.results).toEqual([
      { ok: true, result: 'created' }, { ok: true, result: 'exists' },
      { ok: true, result: 'created' }, { ok: true, result: 'created' },
      { ok: false, error: 'Ruta demasiado profunda.' }, { ok: false, error: 'Archivo no válido.' },
    ]);
  });

  it('el PC escribe y borra dentro del batch con las reglas de siempre', () => {
    const drive = newDrive();
    const answer = run('clave-pc', { ops: [
      { command: 'write', path: ['inventario'], name: 'Inventario_2.json', content: '{}' },
      { command: 'remove', path: ['inventario'], name: 'Inventario_1.json' },
      { command: 'remove', path: ['inventario'], name: 'Inventario_1.json' },
    ] }, drive);
    expect(answer.results?.map(r => r.ok)).toEqual([true, true, false]);
    expect(callWithKeys(props, { key: 'clave-pc', command: 'list_tree', path: [] }, drive).entries?.map(e => e.path)).toEqual(['inventario/Inventario_2.json']);
  });

  it('acepta 25 operaciones, rechaza 26 y no se anida', () => {
    const list = { command: 'list', path: ['inventario'] };
    expect(run('clave-celular', { ops: Array(25).fill(list) }).results).toHaveLength(25);
    expect(run('clave-celular', { ops: Array(26).fill(list) })).toMatchObject({ ok: false, error: expect.stringContaining('máximo 25') });
    expect(run('clave-celular', { ops: 'no' })).toMatchObject({ ok: false, error: 'Orden no válida.' });
    const nested = run('clave-pc', { ops: [{ command: 'batch', ops: [list] }, null, list] });
    expect(nested.results?.map(r => r.ok)).toEqual([false, false, true]);
    expect(nested.results?.[0].error).toBe('Orden no válida.');
  });

  it('con clave mala no se ejecuta nada', () => {
    expect(run('otra', { ops: [{ command: 'list', path: [] }] })).toMatchObject({ ok: false, error: 'La clave de conexión no es válida.' });
  });
});

describe('carpeta raíz en caché', () => {
  const props = { KEY: 'k', ADMIN_KEY: 'a' };
  /** Cada llamada es una ejecución nueva (como en Apps Script); la caché sí se comparte. */
  function setup() {
    const root = new FakeFolder('CashFlow-Sync');
    root.createFolder('inventario');
    const mine = new FakeFolder('Mi unidad');
    mine.folders.push(root);
    const store = new Map<string, string>();
    const searches = { byName: 0 };
    const drive = {
      getRootFolder: () => ({ getFoldersByName: (n: string) => { searches.byName++; return mine.getFoldersByName(n); } }),
      getFolderById: (id: string) => { if (id !== root.id) throw new Error('No existe'); return root; },
    };
    const cache = { get: (k: string) => store.get(k) ?? null, put: (k: string, v: string) => { store.set(k, v); }, remove: (k: string) => { store.delete(k); } };
    const call = (request: Record<string, unknown>) => {
      const doPost = new Function('DriveApp', 'PropertiesService', 'LockService', 'ContentService', 'CacheService', `${source}\nreturn doPost;`)(
        drive,
        { getScriptProperties: () => ({ getProperty: (name: string) => (props as Record<string, string>)[name] ?? null }) },
        { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
        { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
        { getScriptCache: () => cache },
      ) as (event: unknown) => string;
      return JSON.parse(doPost({ postData: { contents: JSON.stringify({ key: 'k', ...request }) } })) as Answer;
    };
    return { root, mine, store, searches, call };
  }

  it('busca por nombre una vez y luego usa el ID guardado', () => {
    const { searches, call, store } = setup();
    expect(call({ command: 'list', path: ['inventario'] }).ok).toBe(true);
    expect(searches.byName).toBe(1);
    expect(store.size).toBe(1);
    expect(call({ command: 'list', path: ['inventario'] }).ok).toBe(true);
    expect(call({ command: 'batch', ops: [{ command: 'list', path: [] }] }).ok).toBe(true);
    expect(searches.byName).toBe(1);
  });

  it('si la carpeta guardada se fue a la papelera o ya no existe, vuelve a buscar por nombre', () => {
    const { root, searches, call, store } = setup();
    call({ command: 'list', path: [] });
    root.trashed = true;
    expect(call({ command: 'list', path: [] }).ok).toBe(true);
    expect(searches.byName).toBe(2);
    root.trashed = false;
    store.set('ROOT_ID', 'inventada');
    expect(call({ command: 'list', path: [] }).ok).toBe(true);
    expect(searches.byName).toBe(3);
  });

  it('una carpeta duplicada sigue dando error claro', () => {
    const { mine, call } = setup();
    mine.folders.push(new FakeFolder('CashFlow-Sync'));
    expect(call({ command: 'list', path: [] })).toMatchObject({ ok: false, error: expect.stringContaining('más de una carpeta') });
  });
});

describe('batch desde el celular', () => {
  let calls: string[];
  beforeEach(() => {
    forgetBatchSupport();
    serveScript();
    const real = globalThis.fetch as unknown as (url: string, init: { body: string }) => Promise<unknown>;
    calls = [];
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      calls.push(JSON.parse(init.body).command);
      return real(url, init);
    });
  });

  it('manda todo en una sola llamada y devuelve cada resultado', async () => {
    const folder = driveLinkFolder(CODE);
    const results = await folder.batch!([
      { command: 'list', path: ['inventario'] },
      { command: 'read', path: ['inventario'], name: 'Inventario_1.json' },
      { command: 'read', path: ['inventario'], name: 'falta.json' },
      { command: 'write', path: ['jornadas', 'V1'], name: 'a.json', content: '{}' },
    ]);
    expect(calls).toEqual(['batch']);
    expect(results.map(r => r.ok)).toEqual([true, true, false, true]);
    expect(results[1]).toEqual({ ok: true, content: '{"a":1}' });
  });

  it('parte en llamadas de 25', async () => {
    const op = { command: 'list' as const, path: ['inventario'] };
    const results = await driveLinkFolder(CODE).batch!(Array(MAX_BATCH_OPS * 2 + 1).fill(op));
    expect(results).toHaveLength(51);
    expect(calls).toEqual(['batch', 'batch', 'batch']);
  });

  it('con un script viejo («Orden no válida.») hace las órdenes una por una y lo recuerda', async () => {
    const real = globalThis.fetch as unknown as (url: string, init: { body: string }) => Promise<unknown>;
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      const command = JSON.parse(init.body).command as string;
      if (command === 'batch') calls.push(command);
      if (command === 'batch') return { text: async () => JSON.stringify({ ok: false, error: 'Orden no válida.' }) };
      return real(url, init);
    });
    const ops = [
      { command: 'list' as const, path: ['inventario'] },
      { command: 'read' as const, path: ['inventario'], name: 'Inventario_1.json' },
      { command: 'read' as const, path: ['inventario'], name: 'falta.json' },
    ];
    const folder = driveLinkFolder(CODE);
    expect((await folder.batch!(ops)).map(r => r.ok)).toEqual([true, true, false]);
    expect(calls).toEqual(['batch', 'list', 'read', 'read']);
    calls.length = 0;
    await folder.batch!(ops);
    expect(calls).toEqual(['list', 'read', 'read']);
  });

  it('un error de clave no se confunde con un script viejo', async () => {
    await expect(driveLinkFolder(CODE.replace(KEY, 'b'.repeat(64))).batch!([{ command: 'list', path: [] }])).rejects.toThrow('clave');
  });
});

describe('endurecimiento 2026-12-21b', () => {
  const props = { KEY: 'clave-celular', ADMIN_KEY: 'clave-pc' };
  const sync = (drive: FakeFolder) => drive.folders[0];
  const folderAt = (drive: FakeFolder, ...names: string[]) =>
    names.reduce((folder, name) => folder.folders.find(f => f.getName() === name) ?? folder.createFolder(name), sync(drive));
  const fill = (folder: FakeFolder, count: number, prefix = 'f') => {
    for (let i = 0; i < count; i += 1) folder.createFile(`${prefix}${i}.json`, '{}');
  };
  const phone = (drive: FakeFolder, request: Record<string, unknown>) =>
    callWithKeys(props, { key: 'clave-celular', ...request }, drive) as unknown as Answer & { truncated?: boolean };
  const admin = (drive: FakeFolder, request: Record<string, unknown>) =>
    callWithKeys(props, { key: 'clave-pc', ...request }, drive) as unknown as Answer & { truncated?: boolean };
  const put = (name: string, path: string[], replace = false) => ({ command: 'write', path, name, content: '{"a":1}', replace });

  it('tope por vendedor: el archivo 1501 no se crea y reemplazar sigue permitido', () => {
    const drive = newDrive();
    fill(folderAt(drive, 'jornadas', 'V1'), 1499);
    expect(phone(drive, put('Jornada_V1_x.json', ['jornadas', 'V1']))).toMatchObject({ ok: true, result: 'created' });
    expect(phone(drive, put('Jornada_V1_y.json', ['jornadas', 'V1']))).toMatchObject({ ok: false, error: expect.stringContaining('máximo 1500') });
    expect(phone(drive, put('EnVivo_V1.json', ['jornadas', 'V1'], true)).ok).toBe(false);
    expect(phone(drive, put('f0.json', ['jornadas', 'V1'], true))).toMatchObject({ ok: true, result: 'created' });
    // Otro vendedor no se ve afectado
    expect(phone(drive, put('Jornada_V2_x.json', ['jornadas', 'V2'])).ok).toBe(true);
    // El PC no tiene tope
    expect(admin(drive, put('Jornada_V1_z.json', ['jornadas', 'V1'])).ok).toBe(true);
  });

  it('tope total en jornadas/ y de carpetas de vendedor', () => {
    const total = newDrive();
    for (let v = 0; v < 8; v += 1) fill(folderAt(total, 'jornadas', `V${v}`), 375);
    expect(phone(total, put('Jornada_N_x.json', ['jornadas', 'N']))).toMatchObject({ ok: false, error: expect.stringContaining('máximo 3000') });
    const dirs = newDrive();
    for (let v = 0; v < 500; v += 1) folderAt(dirs, 'jornadas', `D${v}`);
    expect(phone(dirs, put('Perfil_N.json', ['jornadas', 'N']))).toMatchObject({ ok: false, error: expect.stringContaining('Demasiados vendedores') });
    const avances = newDrive();
    fill(folderAt(avances, 'avances'), 500, 'Avance_');
    expect(phone(avances, put('Avance_X.json', ['avances']))).toMatchObject({ ok: false, error: expect.stringContaining('avances/') });
    expect(phone(avances, put('Avance_0.json', ['avances'], true)).ok).toBe(true);
  });

  it('list y list_tree no fallan con más de 5000 archivos: devuelven 5000 y truncated', () => {
    const drive = newDrive();
    fill(folderAt(drive, 'jornadas', 'V1'), 5001);
    const listed = phone(drive, { command: 'list', path: ['jornadas', 'V1'] });
    expect(listed.ok).toBe(true);
    expect(listed.entries).toHaveLength(5000);
    expect(listed.truncated).toBe(true);
    const tree = admin(drive, { command: 'list_tree', path: ['jornadas'] });
    expect(tree.ok).toBe(true);
    expect(tree.entries).toHaveLength(5000);
    expect(tree.truncated).toBe(true);
    // Sin exceso no hay campo extra
    expect(Object.keys(admin(drive, { command: 'list_tree', path: ['inventario'] })).sort()).toEqual(['entries', 'ok']);
  });

  it('la clave del celular no lee archivo de configuración, jornadas ajenas ni rechazos; perfiles y notas sí', () => {
    const drive = newDrive();
    folderAt(drive, 'configuracion', 'V1', 'archivo').createFile('Configuracion_1.json', '{}');
    folderAt(drive, 'jornadas', 'V2').createFile('Jornada_V2_a.json', '{"venta":1}');
    folderAt(drive, 'jornadas', 'V2').createFile('Perfil_V2.json', '{"name":"x"}');
    folderAt(drive, 'rechazadas', 'V2').createFile('Jornada_V2_a.json', '{"venta":1}');
    folderAt(drive, 'rechazadas', 'V2').createFile('Jornada_V2_a.json.motivo.txt', 'Motivo: x');
    const blocked = 'Esa carpeta no es para el celular.';
    expect(phone(drive, { command: 'list', path: ['configuracion', 'V1', 'archivo'] }).error).toBe(blocked);
    expect(phone(drive, { command: 'read', path: ['configuracion', 'V1', 'archivo'], name: 'Configuracion_1.json' }).error).toBe(blocked);
    expect(phone(drive, { command: 'read', path: ['jornadas', 'V2'], name: 'Jornada_V2_a.json' }).error).toBe(blocked);
    expect(phone(drive, { command: 'read', path: ['rechazadas', 'V2'], name: 'Jornada_V2_a.json' }).error).toBe(blocked);
    expect(phone(drive, { command: 'list', path: ['configuracion', 'V1'] }).ok).toBe(true);
    expect(phone(drive, { command: 'read', path: ['jornadas', 'V2'], name: 'Perfil_V2.json' }).ok).toBe(true);
    expect(phone(drive, { command: 'read', path: ['rechazadas', 'V2'], name: 'Jornada_V2_a.json.motivo.txt' }).ok).toBe(true);
    expect(admin(drive, { command: 'read', path: ['jornadas', 'V2'], name: 'Jornada_V2_a.json' }).ok).toBe(true);
    expect(admin(drive, { command: 'read', path: ['configuracion', 'V1', 'archivo'], name: 'Configuracion_1.json' }).ok).toBe(true);
  });

  it('Perfil_ no se reemplaza y los archivos con ID solo van en la carpeta de ese ID', () => {
    const drive = newDrive();
    expect(phone(drive, put('Perfil_V1.json', ['jornadas', 'V1'], true))).toMatchObject({ ok: true, result: 'created' });
    expect(phone(drive, put('Perfil_V1.json', ['jornadas', 'V1'], true))).toMatchObject({ ok: true, result: 'exists' });
    for (const name of ['Perfil_V2.json', 'EnVivo_V2.json', 'Ubicacion_V2.json']) {
      expect(phone(drive, put(name, ['jornadas', 'V1'], true))).toMatchObject({ ok: false, error: expect.stringContaining('no corresponde') });
    }
    expect(phone(drive, put('Ubicacion_V1.json', ['jornadas', 'V1'], true)).ok).toBe(true);
    expect(admin(drive, put('Perfil_V1.json', ['jornadas', 'V1'], true)).ok).toBe(true);
  });

  it('un batch con más de 40 MB de contenido se rechaza completo y sin escribir nada', () => {
    const drive = newDrive();
    const big = 'x'.repeat(14 * 1024 * 1024);
    const ops = [1, 2, 3].map(n => ({ command: 'write', path: ['jornadas', 'V1'], name: `Jornada_V1_${n}.json`, content: big }));
    const answer = phone(drive, { command: 'batch', ops });
    expect(answer).toMatchObject({ ok: false, error: expect.stringContaining('demasiado grande') });
    expect(phone(drive, { command: 'list', path: ['jornadas', 'V1'] }).entries).toEqual([]);
    expect((phone(drive, { command: 'batch', ops: ops.slice(0, 2) }) as unknown as Answer).results?.map(r => r.ok)).toEqual([true, true]);
  });

  it('las claves se comparan completas: prefijos, más largas y vacías no entran', () => {
    for (const key of ['clave-celula', 'clave-celular2', 'CLAVE-CELULAR', '']) {
      expect(callWithKeys(props, { key, command: 'list', path: [] }).ok).toBe(false);
    }
    expect(callWithKeys({ KEY: '', ADMIN_KEY: '' }, { key: '', command: 'list', path: [] }).ok).toBe(false);
  });
});
