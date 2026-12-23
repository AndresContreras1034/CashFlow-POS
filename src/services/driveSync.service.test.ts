import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const advanceSalesNow = vi.fn((): unknown[] => []);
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
  advanceSales: async () => advanceSalesNow(), listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: 0, reports: 0 }), closeWorkday: async () => [],
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: () => unconfirmed(),
}));

import { MAX_PC_REJECTIONS, canAskPinReset, checkPcIdentity, checkRejections, consumePinReset, forgetResent, linkPcWorker, connectDrive, resendRejected, registerWorker, forgetRoster, sendPending, syncAdvances, syncCycle } from './driveSync.service';
import { clearReadCache, loadQueue, loadSyncState, patchSyncState, saveQueue, workdaySyncName } from '../utils/driveSync';
import { forgetBatchSupport } from '../utils/driveLink';
import { forgetPublishedAdvance } from '../utils/advances';

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  invoke.mockReset();
  clearReadCache();
  forgetBatchSupport();
  forgetRoster();
  forgetPublishedAdvance();
  advanceSalesNow.mockReturnValue([]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  });
});

/** Drive de mentira: `files` es ruta ("jornadas/V001") -> nombre de archivo -> contenido. */
const CODE = `https://script.google.com/macros/s/abc/exec#${'k'.repeat(40)}`;
let httpCalls: string[] = [];
const drive = (files: Record<string, Record<string, string>>, options: { oldScript?: boolean } = {}) => {
  const written: Array<{ path: string[]; name: string; content: string }> = [];
  httpCalls = [];
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { command: string; ops?: unknown[] };
    httpCalls.push(body.command);
    if (body.command === 'batch') {
      if (options.oldScript) return { text: async () => JSON.stringify({ ok: false, error: 'Orden no válida.' }) };
      const results = (body.ops ?? []).map(op => safely(op as never));
      return { text: async () => JSON.stringify({ ok: true, results }) };
    }
    return { text: async () => JSON.stringify(safely(body as never)) };
  });
  const safely = (request: never) => {
    try { return { ok: true, ...answerOf(request) }; } catch (cause) { return { ok: false, error: (cause as Error).message }; }
  };
  const answerOf = (request: { command: string; path?: string[]; name?: string; content?: string }) => {
    const { command, ...args } = request;
    return (() => {
      const path = (args.path ?? []).join('/');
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
      if (command === 'read') {
        const content = files[path]?.[args.name!];
        if (content === undefined) throw new Error(`No existe ${args.name}.`);
        return { content };
      }
      if (command === 'write') { written.push({ path: args.path!, name: args.name!, content: args.content! }); return { result: 'created' }; }
      return {};
    })();
  };
  return written;
};

describe('conexión con Drive del celular', () => {
  const empty = { jornadas: {}, inventario: {} };

  it('un código incompleto no se guarda', async () => {
    drive(empty);
    await expect(connectDrive('https://script.google.com/')).rejects.toThrow('código');
    expect(loadSyncState().folderUri).toBeNull();
  });

  it('al conectar encola las jornadas que el PC no ha confirmado', async () => {
    drive(empty);
    unconfirmed.mockResolvedValueOnce([
      { export_id: 'exp-1', worker: { id: 'w1' }, shift: { opened_at: '2026-12-18T08:00:00' } },
    ]);
    await connectDrive(CODE);
    expect(loadQueue().map(item => item.exportId)).toEqual(['exp-1']);
  });

  it('una carpeta elegida con el selector de Android (versión anterior) se descarta con un aviso', async () => {
    drive(empty);
    patchSyncState({ folderUri: 'content://com.android.providers.downloads.documents/tree/x', folderName: 'CashFlow-Sync' });
    await syncCycle(true);
    expect(loadSyncState().folderUri).toBeNull();
    expect(loadSyncState().lastError).toContain('ya no se usa');
  });

  it('el aviso de los avances se quita cuando la siguiente vuelta sale bien', async () => {
    drive(empty);
    await connectDrive(CODE);
    const working = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => (JSON.parse(init.body).command === 'write'
      ? { text: async () => JSON.stringify({ ok: false, error: 'sin espacio' }) }
      : working(url, init as never)));
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBe('sin espacio');
    vi.stubGlobal('fetch', working);
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBeNull();
  });

  it('una vuelta pedida a mano no se conforma con la automática en curso', async () => {
    drive(empty);
    await connectDrive(CODE);
    const automatic = syncCycle();
    const manual = syncCycle(true);
    expect(manual).not.toBe(automatic);
    expect(syncCycle()).toBe(manual);
    await manual;
  });

  it('varios avisos seguidos comparten una sola vuelta', async () => {
    drive(empty);
    await connectDrive(CODE);
    const first = syncCycle();
    expect(syncCycle()).toBe(first);
    await first;
    expect(syncCycle()).not.toBe(first);
  });
});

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

describe('H-11: una jornada rechazada no se reenvía en cada arranque', () => {
  const day = (id: string, date = '2026-12-18') => ({ export_id: id, worker: { id: 'w1' }, shift: { opened_at: `${date}T08:00:00` } });
  const rejectionFiles = (...days: Array<ReturnType<typeof day>>) => ({
    jornadas: {}, inventario: {},
    'rechazadas/w1': Object.fromEntries(days.map(item => [`${workdaySyncName(item as never)}.motivo.txt`, 'Motivo: El celular movil-w1 no está vinculado.'])),
  });
  const afterConnect = async (files: Parameters<typeof drive>[0]) => {
    drive(files);
    await connectDrive(CODE);
    saveQueue([]);
  };

  it('al arrancar NO vuelve a encolar la rechazada, pero sí lo demás sin confirmar', async () => {
    drive({ jornadas: {}, inventario: {} });
    await connectDrive(CODE);
    saveQueue([]);
    const written = drive({ jornadas: {}, inventario: {} });
    unconfirmed.mockResolvedValue([day('exp-1'), day('exp-2')]);
    patchSyncState({ rejections: [{ exportId: 'exp-2', day: '2026-12-18', reason: 'x', advice: 'y' }], rejectionTimes: { 'exp-2': 1 } });
    forgetResent();
    await sendPending();
    // Se intentó subir la que no está rechazada, y la rechazada ni se encoló.
    expect(written.map(file => file.name).filter(name => name.startsWith('Jornada_'))).toEqual([workdaySyncName(day('exp-1') as never)]);
    unconfirmed.mockResolvedValue([]);
  });

  it('aunque la lista visible esté vacía (ya se reenvió una vez), el historial de rechazos sigue frenando el reenvío automático', async () => {
    drive({ jornadas: {}, inventario: {} });
    await connectDrive(CODE);
    saveQueue([]);
    const written = drive({ jornadas: {}, inventario: {} });
    unconfirmed.mockResolvedValue([day('exp-2')]);
    patchSyncState({ rejections: [], rejectionTimes: { 'exp-2': 2 } });
    forgetResent();
    await sendPending();
    expect(written.filter(file => file.name.startsWith('Jornada_'))).toEqual([]);
    expect(loadQueue()).toEqual([]);
    unconfirmed.mockResolvedValue([]);
  });

  it('cada rechazo nuevo suma; el límite deja de permitir «Reenviar» y explica por qué', async () => {
    const rejected = day('exp-2');
    unconfirmed.mockResolvedValue([rejected]);
    await afterConnect(rejectionFiles(rejected));
    await checkRejections();
    expect(loadSyncState().rejections.map(item => item.exportId)).toEqual(['exp-2']);
    expect(loadSyncState().rejectionTimes).toEqual({ 'exp-2': 1 });
    // Se revisa otra vez sin cambios: no suma.
    await checkRejections();
    expect(loadSyncState().rejectionTimes).toEqual({ 'exp-2': 1 });
    // El PC lo rechaza otra vez tras un reenvío (la lista quedó vacía entre medias): suma.
    patchSyncState({ rejections: [] });
    await checkRejections();
    expect(loadSyncState().rejectionTimes).toEqual({ 'exp-2': 2 });
    patchSyncState({ rejections: [] });
    await checkRejections();
    expect(loadSyncState().rejectionTimes).toEqual({ 'exp-2': MAX_PC_REJECTIONS });
    await expect(resendRejected()).rejects.toThrow(/ya rechazó esta jornada 3 veces/);
    expect(loadQueue()).toEqual([]);
    unconfirmed.mockResolvedValue([]);
  });

  it('cuando el PC por fin la acepta (ya no está sin confirmar) se olvida su historial', async () => {
    const rejected = day('exp-2');
    unconfirmed.mockResolvedValue([rejected]);
    await afterConnect(rejectionFiles(rejected));
    await checkRejections();
    expect(loadSyncState().rejectionTimes).toEqual({ 'exp-2': 1 });
    unconfirmed.mockResolvedValue([]);
    await checkRejections();
    expect(loadSyncState().rejectionTimes).toEqual({});
    expect(loadSyncState().rejections).toEqual([]);
  });
});

describe('reenvío, vendedor y PIN', () => {
  beforeEach(() => { saveProfile.mockReset(); claim.mockClear(); });
  const setup = (id: string, name: string) => JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, business_name: 'Tienda', admin_email: null, worker: { id, name } });

  it('reenviar sube solo las jornadas rechazadas', async () => {
    drive({ jornadas: {}, inventario: {} });
    await connectDrive(CODE);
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


describe('llamadas por vuelta', () => {
  /** Una vuelta y, aparte, lo que ella lanza sin esperar (EnVivo). */
  const cycle = async () => { await syncCycle(true); await new Promise(resolve => setTimeout(resolve, 30)); };
  const setup = (id: string, name: string) => JSON.stringify({ format: 'cashflow-worker-setup', format_version: 1, business_name: 'Tienda', admin_email: null, worker: { id, name } });
  const advance = (worker: string) => JSON.stringify({ format: 'cashflow-advance', format_version: 1, worker_id: worker, generated_at: new Date().toISOString(), sales: [] });
  const files = {
    jornadas: {}, inventario: {}, configuracion: {},
    'configuracion/w1': { 'Configuracion_1.json': setup('w1', 'Ana') },
    avances: { 'Avance_b.json': advance('b'), 'Avance_c.json': advance('c') },
  };

  it('una vuelta en reposo usa 3 llamadas o menos (antes unas 17)', async () => {
    drive(files);
    await connectDrive(CODE);
    httpCalls = [];
    await cycle();
    // 1: lista + escribe el avance; 2: lee configuración y avances; 3: EnVivo.
    expect(httpCalls).toEqual(['batch', 'batch', 'write']);
    expect(loadSyncState().lastError).toBeNull();
    expect(loadSyncState().lastAdvanceError).toBeNull();
  });

  it('la siguiente vuelta no vuelve a bajar lo que Drive dice que no cambió', async () => {
    drive(files);
    await connectDrive(CODE);
    await cycle();
    httpCalls = [];
    await cycle();
    expect(httpCalls).toEqual(['batch', 'write']);
  });

  it('con una venta nueva el avance se publica antes de subir la jornada y una sola vez', async () => {
    const written = drive(files);
    await connectDrive(CODE);
    await cycle();
    written.length = 0;
    advanceSalesNow.mockReturnValue([{ key: 'local-1', shift_id: null, items: [{ barcode: 'a', quantity: 1 }] }]);
    await cycle();
    expect(written.map(item => item.name)).toEqual(['Avance_w1.json', 'EnVivo_w1.json']);
    expect(JSON.parse(written[0].content).sales).toHaveLength(1);
  });

  it('con un script viejo sigue funcionando orden por orden', async () => {
    drive(files, { oldScript: true });
    await connectDrive(CODE);
    httpCalls = [];
    await cycle();
    expect(httpCalls.filter(command => command === 'batch')).toHaveLength(1);
    expect(httpCalls).toContain('read');
    expect(loadSyncState().lastError).toBeNull();
    expect(loadSyncState().lastAdvanceError).toBeNull();
  });
});
