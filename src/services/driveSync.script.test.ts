import { beforeEach, describe, expect, it, vi } from 'vitest';
import { folderAt, newScriptDrive, scriptFetch, snapshotFiles, type FakeFolder, type ScriptCall } from '../utils/driveScriptHarness';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
const saveProfile = vi.fn();
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined,
  saveWorkerProfile: (...args: unknown[]) => saveProfile(...args),
}));
const claim = vi.fn(async () => undefined);
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: (...args: unknown[]) => (claim as (...a: unknown[]) => Promise<void>)(...args),
  advanceSales: async () => [], listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: 0, reports: 0 }), closeWorkday: async () => [],
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: async () => [],
}));

import { forgetRoster, prefetchRoster, registerWorker } from './driveSync.service';
import { clearReadCache } from '../utils/driveSync';
import { forgetBatchSupport, MAX_BATCH_OPS } from '../utils/driveLink';
import { forgetPublishedAdvance } from '../utils/advances';

const PHONE_KEY = 'c'.repeat(64);
const props = { KEY: PHONE_KEY, ADMIN_KEY: 'p'.repeat(64) };
const CODE = `https://script.google.com/macros/s/AKf_real/exec#${PHONE_KEY}`;

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  invoke.mockReset(); saveProfile.mockReset(); claim.mockClear();
  clearReadCache(); forgetBatchSupport(); forgetRoster(); forgetPublishedAdvance();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  });
});

const setup = (id: string, name: string) => JSON.stringify({
  format: 'cashflow-worker-setup', format_version: 1, business_name: 'Dulcería', admin_email: null, worker: { id, name },
});
const PC_WORKERS: Array<[string, string]> = [
  ['ana', 'Ana María Gómez'], ['luis', 'Luis Fernando Torres'], ['marta', 'Marta Núñez'], ['pedro', 'Pedro Pablo León'],
  ['sofia', 'Sofía Herrera'], ['diego', 'Diego Rojas'], ['laura', 'Laura Mejía'], ['jose', 'José Ángel Cano'],
];
const PROFILE_NAMES = ['Juan Pérez', 'Lucía Díaz', 'Mateo Ruiz', 'Valeria Sosa', 'Camilo Ríos', 'Elena Mora',
  'Tomás Vega', 'Irene Paz', 'Hugo Salas', 'Nora Cruz', 'Bruno Lara', 'Alba Soto'];

/** El Drive de la prueba, como mapa «ruta» -> archivos; lo usan el script real y el simulador. */
function scenario(): Record<string, Record<string, string>> {
  const files: Record<string, Record<string, string>> = { inventario: { 'Inventario_1.json': '{"a":1}' } };
  PC_WORKERS.forEach(([id, name], index) => {
    files[`configuracion/${id}`] = { [`Configuracion_${index}.json`]: setup(id, name) };
    files[`configuracion/${id}/archivo`] = { 'Configuracion_viejo.json': setup(id, 'Viejo') };
  });
  PROFILE_NAMES.forEach((name, index) => {
    const id = `V${String(index + 1).padStart(3, '0')}`;
    files[`jornadas/${id}`] = { [`Perfil_${id}.json`]: JSON.stringify({ format: 'cashflow-worker-profile', id, name }) };
    if (index % 3 === 0) files[`jornadas/${id}`][`Jornada_${id}_2026-12-1${index % 9}.json`] = '{"venta":1}';
  });
  files['rechazadas/V001'] = { 'Jornada_V001_x.json.motivo.txt': 'Motivo: x' };
  return files;
}

function buildDrive(files: Record<string, Record<string, string>>): FakeFolder {
  const { drive, sync } = newScriptDrive();
  for (const [path, names] of Object.entries(files)) {
    const folder = folderAt(sync, path.split('/'));
    for (const [name, content] of Object.entries(names)) folder.createFile(name, content);
  }
  return drive;
}

/** El simulador de siempre (sin reglas de permisos ni topes), para comparar resultados. */
function simulator(files: Record<string, Record<string, string>>) {
  const written: Array<{ path: string; name: string }> = [];
  const answer = (request: { command: string; path?: string[]; name?: string }) => {
    const path = (request.path ?? []).join('/');
    if (request.command === 'list') {
      const dirs = new Set<string>();
      for (const key of Object.keys(files)) {
        if (path === '' && key) dirs.add(key.split('/')[0]);
        else if (key.startsWith(`${path}/`)) dirs.add(key.slice(path.length + 1).split('/')[0]);
      }
      return { entries: [
        ...[...dirs].map(name => ({ name, isDir: true, lastModified: 1, size: 0 })),
        ...Object.keys(files[path] ?? {}).map(name => ({ name, isDir: false, lastModified: 1, size: 10 })),
      ] };
    }
    if (request.command === 'read') {
      const content = files[path]?.[request.name!];
      if (content === undefined) throw new Error(`No existe ${request.name}.`);
      return { content };
    }
    if (files[path]?.[request.name!] !== undefined) return { result: 'exists' };
    (files[path] ??= {})[request.name!] = 'x';
    written.push({ path, name: request.name! });
    return { result: 'created' };
  };
  const safely = (request: never) => { try { return { ok: true, ...answer(request) }; } catch (e) { return { ok: false, error: (e as Error).message }; } };
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { command: string; ops?: unknown[] };
    const out = body.command === 'batch' ? { ok: true, results: (body.ops ?? []).map(op => safely(op as never)) } : safely(body as never);
    return { text: async () => JSON.stringify(out) };
  });
  return written;
}

/** Cambios en archivos nuevos entre dos fotos del Drive real. */
const newFiles = (before: Record<string, string[]>, after: Record<string, string[]>) =>
  Object.entries(after).flatMap(([path, names]) => names.filter(n => !(before[path] ?? []).includes(n)).map(name => ({ path, name })))
    .sort((a, b) => `${a.path}${a.name}`.localeCompare(`${b.path}${b.name}`));

/** Lo que el script rechazó por permisos o topes (las lecturas de «No existe» no cuentan). */
const refusals = (log: ScriptCall[]) => log.flatMap(call => {
  const parsed = JSON.parse(call.response) as { ok: boolean; error?: string; results?: Array<{ ok: boolean; error?: string }> };
  return [parsed, ...(parsed.results ?? [])].map(item => item.error).filter((e): e is string => !!e && !e.startsWith('No existe'));
});

const REGISTRATIONS: Array<[string, string, string, 'write' | 'none']> = [
  ['nombre nuevo', '  Pedro   Nuevo ', 'V013', 'write'],
  ['nombre que ya existe en el PC', 'ana maría gomez', 'ana', 'none'],
  ['nombre del PC dado solo con palabras únicas', 'Luis Torres', 'luis', 'none'],
  ['nombre con perfil previo (reinstalación)', 'CAMILO RIOS', 'V005', 'none'],
];

describe('primer ingreso contra el Codigo.gs real (clave del celular)', () => {
  for (const [label, typed, expectedId, write] of REGISTRATIONS) {
    it(`${label}: mismo resultado que el simulador y sin rechazos del script`, async () => {
      // Simulador
      const simWrites = simulator(scenario());
      const viaSim = await registerWorker(typed, CODE);
      const simProfile = saveProfile.mock.calls.map(c => [...c]);
      const simClaims = claim.mock.calls.map(c => [...c]);

      // Script real
      forgetRoster(); forgetBatchSupport(); clearReadCache(); saveProfile.mockReset(); claim.mockClear();
      const drive = buildDrive(scenario());
      const before = snapshotFiles(drive.folders[0]);
      const { fetcher, log } = scriptFetch(drive, props);
      vi.stubGlobal('fetch', fetcher);
      const viaScript = await registerWorker(typed, CODE);
      const realWrites = newFiles(before, snapshotFiles(drive.folders[0]));

      expect(viaScript).toEqual(viaSim);
      expect(viaScript.id).toBe(expectedId);
      expect(saveProfile.mock.calls.map(c => [...c])).toEqual(simProfile);
      expect(claim.mock.calls.map(c => [...c])).toEqual(simClaims);
      expect(realWrites).toEqual(simWrites.sort((a, b) => `${a.path}${a.name}`.localeCompare(`${b.path}${b.name}`)));
      expect(refusals(log)).toEqual([]);
      if (write === 'write') {
        expect(realWrites).toEqual([{ path: `jornadas/${expectedId}`, name: `Perfil_${expectedId}.json` }]);
        const stored = drive.folders[0].folders.find(f => f.getName() === 'jornadas')!.folders.find(f => f.getName() === expectedId)!;
        expect(JSON.parse((stored.files[0].getBlob().getDataAsString() as string))).toMatchObject({ id: expectedId, name: 'Pedro Nuevo' });
      } else {
        expect(realWrites).toEqual([]);
      }
    });
  }

  it('lee todo con pocas llamadas: tandas de 25 como máximo y ninguna lectura rechazada', async () => {
    const drive = buildDrive(scenario());
    const { fetcher, log } = scriptFetch(drive, props);
    vi.stubGlobal('fetch', fetcher);
    await registerWorker('Pedro Nuevo', CODE);
    const commands = log.map(call => `${call.command}${call.ops ? `:${call.ops}` : ''}`);
    // 1 ronda de 2 listas; 8 listas de PC + 12×(lista+perfil) = 32 -> 25 + 7; 8 lecturas de configuración; 1 escritura
    expect(commands).toEqual(['batch:2', 'batch:25', 'batch:7', 'batch:8', 'write']);
    expect(Math.max(...log.map(call => call.ops ?? 0))).toBeLessThanOrEqual(MAX_BATCH_OPS);
    expect(log.every(call => call.key === PHONE_KEY)).toBe(true);
    expect(refusals(log)).toEqual([]);
  });

  it('prefetchRoster mientras escribe el nombre y luego registrar reutiliza la lectura', async () => {
    const drive = buildDrive(scenario());
    const { fetcher, log } = scriptFetch(drive, props);
    vi.stubGlobal('fetch', fetcher);
    prefetchRoster(CODE);
    expect((await registerWorker('Marta Nunez', CODE)).id).toBe('marta');
    expect(log.map(call => call.command)).toEqual(['batch', 'batch', 'batch', 'batch']);
    expect(refusals(log)).toEqual([]);
  });

  it('ID ocupado: otro celular reserva V013 entre la lectura y la escritura -> toma V014', async () => {
    const drive = buildDrive(scenario());
    const { fetcher, log } = scriptFetch(drive, props);
    vi.stubGlobal('fetch', fetcher);
    prefetchRoster(CODE);
    await vi.waitFor(() => expect(log.length).toBe(4));
    folderAt(drive.folders[0], ['jornadas', 'V013']).createFile('Perfil_V013.json', '{"name":"Otro"}');
    const before = snapshotFiles(drive.folders[0]);
    expect((await registerWorker('Pedro Nuevo', CODE)).id).toBe('V014');
    expect(newFiles(before, snapshotFiles(drive.folders[0]))).toEqual([{ path: 'jornadas/V014', name: 'Perfil_V014.json' }]);
    expect(log.filter(call => call.command === 'write')).toHaveLength(2);
    expect(refusals(log)).toEqual([]);
  });

  it('con un script viejo (sin batch) el registro sigue funcionando una orden por una', async () => {
    const drive = buildDrive(scenario());
    const { fetcher, log } = scriptFetch(drive, props);
    const oldScript = async (url: string, init: { body: string }) => (JSON.parse(init.body).command === 'batch'
      ? { text: async () => JSON.stringify({ ok: false, error: 'Orden no válida.' }) }
      : fetcher(url, init));
    vi.stubGlobal('fetch', oldScript);
    expect(await registerWorker('Pedro Nuevo', CODE)).toEqual({ id: 'V013', name: 'Pedro Nuevo' });
    expect(log.every(call => call.command !== 'batch')).toBe(true);
    expect(refusals(log)).toEqual([]);
  });

  it('los topes (1500 por vendedor, 3000 en total, 500 carpetas) no estorban con 12 perfiles y 8 vendedores', async () => {
    const files = scenario();
    for (let v = 1; v <= 12; v += 1) { // jornadas reales: 60 por vendedor
      const id = `V${String(v).padStart(3, '0')}`;
      for (let d = 0; d < 60; d += 1) files[`jornadas/${id}`][`Jornada_${id}_d${d}.json`] = '{}';
    }
    const drive = buildDrive(files);
    const { fetcher, log } = scriptFetch(drive, props);
    vi.stubGlobal('fetch', fetcher);
    expect((await registerWorker('Pedro Nuevo', CODE)).id).toBe('V013');
    expect(refusals(log)).toEqual([]);
  });

  it('un vendedor con jornadas hasta el tope se registra bien, pero con la clave mala el script no deja entrar', async () => {
    const drive = buildDrive(scenario());
    const { fetcher } = scriptFetch(drive, props);
    vi.stubGlobal('fetch', fetcher);
    await expect(registerWorker('Pedro Nuevo', CODE.replace(PHONE_KEY, 'z'.repeat(64)))).rejects.toThrow('clave');
  });
});
