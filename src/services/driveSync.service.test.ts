import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const unconfirmed = vi.fn(async (): Promise<unknown[]> => []);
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
  advanceSales: async () => [], applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: () => unconfirmed(),
}));

import { canAskPinReset, checkPcIdentity, consumePinReset, linkPcWorker, pickSyncFolder, resendRejected, registerWorker, syncAdvances, syncCycle } from './driveSync.service';
import { loadQueue, loadSyncState, patchSyncState } from '../utils/driveSync';

const memory = new Map<string, string>();
/** Carpeta nativa de mentira: `root` son las subcarpetas de la elegida. */
const native = (name: string, root: string[]) => invoke.mockImplementation(
  async (_: string, { command, args }: { command: string; args: { path?: string[] } }) => {
    if (command === 'pickFolder') return { uri: 'content://x', name };
    if (command === 'list') {
      return { entries: args.path?.length ? [] : root.map(entry => ({ name: entry, isDir: true, lastModified: 1, size: 0 })) };
    }
    return { result: 'created' };
  },
);

beforeEach(() => {
  memory.clear();
  invoke.mockReset();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  });
});

describe('carpeta de sincronización del celular', () => {
  it('rechaza una carpeta que no es la del PC', async () => {
    native('Descargas', ['fotos']);
    await expect(pickSyncFolder()).rejects.toThrow('CashFlow-Sync');
    expect(loadSyncState().folderUri).toBeNull();
  });

  it('al elegirla encola las jornadas que el PC no ha confirmado', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    unconfirmed.mockResolvedValueOnce([
      { export_id: 'exp-1', worker: { id: 'w1' }, shift: { opened_at: '2026-12-18T08:00:00' } },
    ]);
    expect(await pickSyncFolder()).toBe(true);
    expect(loadQueue().map(item => item.exportId)).toEqual(['exp-1']);
  });

  it('el aviso de los avances se quita cuando la siguiente vuelta sale bien', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const working = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (name: string, request: { command: string }) => {
      if (request.command === 'write') throw new Error('sin espacio');
      return working(name, request);
    });
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBe('sin espacio');
    invoke.mockImplementation(working);
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBeNull();
  });

  it('una vuelta pedida a mano no se conforma con la automática en curso', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const automatic = syncCycle();
    const manual = syncCycle(true);
    expect(manual).not.toBe(automatic);
    expect(syncCycle()).toBe(manual);
    await manual;
  });

  it('varios avisos seguidos comparten una sola vuelta', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const first = syncCycle();
    expect(syncCycle()).toBe(first);
    await first;
    expect(syncCycle()).not.toBe(first);
  });
});

/** Drive de mentira: `files` es ruta ("jornadas/V001") -> nombre de archivo -> contenido. */
const CODE = `https://script.google.com/macros/s/abc/exec#${'k'.repeat(40)}`;
const drive = (files: Record<string, Record<string, string>>) => {
  const written: Array<{ path: string[]; name: string; content: string }> = [];
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const { command, ...args } = JSON.parse(init.body) as { command: string; path?: string[]; name?: string; content?: string };
    const answer = (() => {
      const path = (args.path ?? []).join('/');
      
      if (command === 'pickFolder') return { uri: 'content://x', name: 'CashFlow-Sync' };
      if (command === 'list') {
        const dirs = new Set<string>();
        for (const key of Object.keys(files)) {
          if (path === '' && key) dirs.add(key.split('/')[0]);
          else if (key.startsWith(`${path}/`)) dirs.add(key.slice(path.length + 1).split('/')[0]);
        }
        const names = Object.keys(files[path] ?? {});
        return { entries: [
          ...[...dirs].map(name => ({ name, isDir: true, lastModified: 1, size: 0 })),
          ...names.map(name => ({ name, isDir: false, lastModified: 1, size: 10 })),
        ] };
      }
      if (command === 'read') return { content: files[path][args.name!] };
      if (command === 'write') { written.push({ path: args.path!, name: args.name!, content: args.content! }); return { result: 'created' }; }
      return {};
    })();
    return { text: async () => JSON.stringify({ ok: true, ...answer }) };
  });
  return written;
};

describe('registro del vendedor por nombre', () => {
  beforeEach(() => { saveProfile.mockReset(); claim.mockClear(); });

  it('en una carpeta sin vendedores asigna V001 y crea su perfil', async () => {
    const written = drive({ jornadas: {}, inventario: {} });
    expect(await registerWorker('  Camilo   Pérez ', CODE)).toEqual({ id: 'V001', name: 'Camilo Pérez' });
    expect(written).toHaveLength(1);
    expect(written[0].path).toEqual(['jornadas', 'V001']);
    expect(written[0].name).toBe('Perfil_V001.json');
    expect(JSON.parse(written[0].content)).toMatchObject({ id: 'V001', name: 'Camilo Pérez' });
    expect(saveProfile).toHaveBeenCalledWith('V001', 'Camilo Pérez');
    expect(claim).toHaveBeenCalledWith('V001');
  });

  it('toma el siguiente número libre aunque falte alguno', async () => {
    drive({
      jornadas: {}, inventario: {},
      'jornadas/V001': { 'Perfil_V001.json': '{"name":"Ana"}' },
      'jornadas/V004': { 'Perfil_V004.json': '{"name":"Luis"}' },
      'jornadas/otro': {},
    });
    expect((await registerWorker('Camilo', CODE)).id).toBe('V005');
  });

  it('reutiliza la carpeta vacía de un intento que no terminó', async () => {
    drive({
      inventario: {}, jornadas: {},
      'jornadas/V001': { 'Perfil_V001.json': '{"name":"Ana"}' },
      'jornadas/V002': {},
      'jornadas/V003': {},
    });
    expect((await registerWorker('test', CODE)).id).toBe('V002');
  });

  it('si ya existe un perfil con ese nombre reutiliza su ID y no escribe nada', async () => {
    const written = drive({
      jornadas: {}, inventario: {},
      'jornadas/V002': { 'Perfil_V002.json': '{"name":"CAMILO"}' },
    });
    expect((await registerWorker('camilo', CODE)).id).toBe('V002');
    expect(written).toHaveLength(0);
  });

  it('pide el nombre y no guarda la conexión con un código incompleto', async () => {
    drive({ jornadas: {}, inventario: {} });
    await expect(registerWorker('   ', CODE)).rejects.toThrow('nombre');
    await expect(registerWorker('Ana', 'https://script.google.com/')).rejects.toThrow('código');
    expect(loadSyncState().folderUri).toBeNull();
  });
});

describe('vendedor creado en el PC', () => {
  beforeEach(() => { saveProfile.mockReset(); claim.mockClear(); });
  const setup = (id: string, name: string) => JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, business_name: 'Tienda', admin_email: null, worker: { id, name } });
  const pc = { jornadas: {}, inventario: {}, configuracion: {}, 'configuracion/marta': { 'Configuracion_1.json': setup('marta', 'Marta Núñez') } };

  it('usa su ID al registrarse, sin importar tildes ni mayúsculas, y no crea perfil', async () => {
    const written = drive(pc);
    expect((await registerWorker('marta nunez', CODE)).id).toBe('marta');
    expect(written).toHaveLength(0);
    expect(claim).toHaveBeenCalledWith('marta');
  });

  it('enlaza por el nombre parcial solo si hay un único vendedor así', async () => {
    drive(pc);
    expect((await registerWorker('Marta', CODE)).id).toBe('marta');

    const written = drive({ ...pc, 'configuracion/w2': { 'Configuracion_1.json': setup('w2', 'Marta Gómez') } });
    expect((await registerWorker('Marta', CODE)).id).toBe('V001');
    expect(written).toHaveLength(1);
  });

  it('avisa si el ID del celular no está en el PC y el nombre no coincide', async () => {
    drive(pc);
    await registerWorker('Marta', CODE);
    await checkPcIdentity();
    expect(loadSyncState().notOnPc).toBe(true);
  });
});

describe('reenvío, vendedor y PIN', () => {
  beforeEach(() => { saveProfile.mockReset(); claim.mockClear(); });
  const setup = (id: string, name: string) => JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, business_name: 'Tienda', admin_email: null, worker: { id, name } });

  it('reenviar sube solo las jornadas rechazadas', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const day = (id: string) => ({ export_id: id, worker: { id: 'w1' }, shift: { opened_at: '2026-12-18T08:00:00' } });
    unconfirmed.mockResolvedValue([day('exp-1'), day('exp-2')]);
    patchSyncState({ rejections: [{ exportId: 'exp-2', day: '2026-12-18', reason: 'x', advice: 'y' }] });
    expect(await resendRejected()).toBe(1);
    expect(loadQueue()).toEqual([]);
    unconfirmed.mockResolvedValue([]);
  });

  it('un celular ya registrado puede pasar a ser el vendedor del PC', async () => {
    drive({ jornadas: {}, inventario: {}, configuracion: {}, 'configuracion/marta': { 'Configuracion_1.json': setup('marta', 'Marta Núñez') } });
    await registerWorker('Marta', CODE);
    await expect(linkPcWorker('Pedro')).rejects.toThrow('no tiene un vendedor');
    expect(await linkPcWorker('marta nunez')).toBe('Marta Núñez');
    expect(claim).toHaveBeenLastCalledWith('marta');
  });

  it('el PIN solo se restablece con un permiso de hoy y una vez', async () => {
    const now = Date.parse('2026-12-21T15:00:00Z');
    drive({ jornadas: {}, inventario: {}, 'configuracion/w1': { 'RestablecerPIN_2026-12-19.json': '{}' } });
    expect(canAskPinReset()).toBe(false);
    patchSyncState({ folderUri: CODE });
    expect(await consumePinReset(now)).toBe(false);
    drive({ 'configuracion/w1': { 'RestablecerPIN_2026-12-21.json': '{}' } });
    expect(await consumePinReset(now)).toBe(true);
    expect(await consumePinReset(now)).toBe(false);
  });
});

