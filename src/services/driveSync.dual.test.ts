/** Modo «ambos» (Drive + relé): se envía por los dos, se recibe de los dos y nada se borra hasta que todos terminan. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined, saveWorkerProfile: () => undefined,
}));
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: vi.fn(), advanceSales: async () => [], listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: 0, reports: 0, returnReports: 0, deliveryResults: 0 }), closeWorkday: async () => [],
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: async (exportId: string) => ({ export_id: exportId, worker: { id: 'w1', name: 'Ana' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } }),
  refreshProducts: () => undefined, unconfirmedWorkdays: async () => [], saveAgenda: vi.fn(),
}));
vi.mock('../utils/signedWorkday', () => ({ signWorkdays: async (list: unknown[]) => list[0] }));
const relayFlush = vi.fn(async (_force?: boolean) => ({ uploaded: ['relay.json'], failed: [] as Array<{ fileName: string; error: string }>, skipped: 0 }));
const relayPull = vi.fn(async (_force?: boolean) => ({ applied: 0, ignored: 0, errors: [] as string[] }));
vi.mock('./relaySync.service', () => ({
  relayFlush: (force?: boolean) => relayFlush(force), relayPull: (force?: boolean) => relayPull(force),
}));
const written: string[] = [];
let driveDown = false;
vi.mock('../utils/driveLink', async importOriginal => {
  const real = await importOriginal<typeof import('../utils/driveLink')>();
  return {
    ...real,
    isDriveLink: () => true,
    driveLinkFolder: () => ({
      list: async () => [], read: async () => '',
      write: async (_path: string[], name: string) => { if (driveDown) throw new Error('Drive sin respuesta'); written.push(name); return 'created' as const; },
    }),
  };
});

import { queueAndUpload, sendPending, syncCycle, uploadPending } from './driveSync.service';
import { enqueue, loadQueue, patchSyncState, saveQueue } from '../utils/driveSync';
import { RELAY_STATE_KEY } from '../utils/relayState';

const memory = new Map<string, string>();
const workday = (id: string) => ({ export_id: id, worker: { id: 'w1' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } }) as never;
const linkRelay = (transport: string) => memory.set(RELAY_STATE_KEY, JSON.stringify({ transport, baseUrl: 'https://r.onrender.com', deviceId: 'd'.repeat(32) }));

beforeEach(() => {
  memory.clear(); written.length = 0; driveDown = false;
  relayFlush.mockClear(); relayPull.mockClear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } });
  patchSyncState({ folderUri: 'https://script.google.com/macros/s/x/exec#clave' });
});

describe('modo «ambos»', () => {
  it('envía por Drive y por el relé; la copia espera al relé (que confirma después) y no se duplica', async () => {
    linkRelay('both');
    saveQueue(enqueue([], workday('exp-1')));
    const result = await uploadPending(true, false);
    expect(written).toHaveLength(1);
    expect(relayFlush).toHaveBeenCalledWith(false);
    expect(result?.uploaded.sort()).toEqual([written[0], 'relay.json'].sort());
    // Drive ya la tiene, pero el relé aún no la confirmó (el relé simulado no toca la cola): se queda marcada.
    expect(loadQueue()).toMatchObject([{ exportId: 'exp-1', driveDone: true }]);
    await uploadPending(true, false);
    expect(written).toHaveLength(1); // Drive no la sube dos veces
  });

  it('si el relé ya confirmó antes, Drive al terminar borra la copia', async () => {
    linkRelay('both');
    saveQueue([{ ...enqueue([], workday('exp-1'))[0], relayDone: true }]);
    await uploadPending(true, false);
    expect(written).toHaveLength(1);
    expect(loadQueue()).toEqual([]);
  });

  it('Drive caído no frena al relé, y su reintento va aparte (no se pisan las esperas)', async () => {
    linkRelay('both');
    driveDown = true;
    saveQueue(enqueue([], workday('exp-1')));
    const result = await uploadPending(true, false);
    expect(result?.uploaded).toEqual(['relay.json']);
    expect(result?.failed[0].error).toMatch(/Drive sin respuesta/);
    const [item] = loadQueue();
    expect(item.drive).toMatchObject({ attempts: 1 });
    expect(item.drive?.nextAttemptAt).toBeGreaterThan(Date.now());
    expect(item.attempts).toBe(0); // la espera del relé no cambió
    expect(item.driveDone).toBeUndefined();
  });

  it('relé caído no frena a Drive', async () => {
    linkRelay('both');
    relayFlush.mockResolvedValueOnce({ uploaded: [], failed: [{ fileName: 'x', error: 'Sin internet' }], skipped: 0 });
    saveQueue(enqueue([], workday('exp-1')));
    const result = await uploadPending(true, false);
    expect(written).toHaveLength(1);
    expect(result?.failed).toHaveLength(1);
    expect(loadQueue()).toMatchObject([{ driveDone: true }]);
  });

  it('solo Drive: igual que siempre (sin relé, la cola se vacía al subir)', async () => {
    linkRelay('drive');
    saveQueue(enqueue([], workday('exp-1')));
    await uploadPending(true);
    expect(relayFlush).not.toHaveBeenCalled();
    expect(loadQueue()).toEqual([]);
  });

  it('cerrar jornada y envío en «ambos» encola una sola vez y sale por los dos', async () => {
    linkRelay('both');
    await queueAndUpload([workday('exp-9')]);
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(1);
    expect(relayFlush).toHaveBeenCalledTimes(1);
    expect(loadQueue().map(item => item.exportId)).toEqual(['exp-9']);
  });

  it('la vuelta recibe del relé y de Drive, y una vuelta manual confirma el relé', async () => {
    linkRelay('both');
    const result = await syncCycle(true);
    expect(relayPull).toHaveBeenCalledWith(true);
    expect(result.download).not.toBeUndefined();
    expect(relayFlush).toHaveBeenCalledWith(true);
  });

  it('sin relé vinculado se comporta como el Drive de hoy', async () => {
    saveQueue(enqueue([], workday('exp-1')));
    await sendPending();
    expect(relayFlush).not.toHaveBeenCalled();
    expect(relayPull).not.toHaveBeenCalled();
    expect(written).toHaveLength(1);
  });

  it('sin relé ni Drive nada se envía, nada se pierde y vender no se bloquea', async () => {
    patchSyncState({ folderUri: null });
    saveQueue(enqueue([], workday('exp-1')));
    expect(await uploadPending(true)).toBeNull();
    expect(await sendPending()).toBeNull();
    expect(loadQueue()).toHaveLength(1);
  });
});
