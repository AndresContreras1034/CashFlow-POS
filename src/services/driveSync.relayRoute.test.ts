import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => { throw new Error('Drive no debe usarse'); }) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined, saveWorkerProfile: () => undefined,
}));
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: vi.fn(), advanceSales: async () => [], listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: 0, reports: 0, returnReports: 0, deliveryResults: 0 }), closeWorkday: async () => [],
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: async () => [], saveAgenda: vi.fn(),
}));
const relayFlush = vi.fn(async () => ({ uploaded: ['a.json'], failed: [], skipped: 0 }));
const relayPull = vi.fn(async () => ({ applied: 0, ignored: 0, errors: [] }));
vi.mock('./relaySync.service', () => ({
  relayFlush: (...a: unknown[]) => (relayFlush as (...x: unknown[]) => unknown)(...a),
  relayPull: (...a: unknown[]) => (relayPull as (...x: unknown[]) => unknown)(...a),
}));

import { queueAndUpload, sendPending, syncCycle, uploadPending, downloadUpdates } from './driveSync.service';
import { loadQueue, loadSyncState } from '../utils/driveSync';
import { loadRelayState, RELAY_STATE_KEY } from '../utils/relayState';

const memory = new Map<string, string>();
const workday = { export_id: 'exp-1', worker: { id: 'w1' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } } as never;
let fetched = vi.fn();

beforeEach(() => {
  memory.clear();
  relayFlush.mockClear(); relayPull.mockClear();
  fetched = vi.fn(async () => { throw new Error('sin red de Drive en esta prueba'); });
  vi.stubGlobal('fetch', fetched);
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } });
});

const useRelay = () => memory.set(RELAY_STATE_KEY, JSON.stringify({ transport: 'relay', baseUrl: 'https://r.onrender.com', deviceId: 'd'.repeat(32) }));

describe('con el relé elegido, Drive no se toca', () => {
  it('cerrar jornada y envío: encola y sale por el relé', async () => {
    useRelay();
    expect(await queueAndUpload([workday])).toMatchObject({ uploaded: ['a.json'] });
    expect(relayFlush).toHaveBeenCalledTimes(1);
    expect(loadQueue().map(item => item.exportId)).toEqual(['exp-1']);
    expect(await uploadPending(false)).not.toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('la vuelta de sincronización baja del relé y no pregunta a Drive', async () => {
    useRelay();
    const result = await syncCycle(true);
    expect(relayPull).toHaveBeenCalledWith(true);
    expect(result.download).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
    expect(await downloadUpdates()).toBeNull();
    expect(await sendPending()).toBeNull();
  });
});

describe('sin relé (el APK de Drive de siempre)', () => {
  it('no hay carpeta: no envía por ningún lado y no llama al relé', async () => {
    expect(await queueAndUpload([workday])).toBeNull();
    expect(await syncCycle(false)).toMatchObject({ download: null });
    expect(relayFlush).not.toHaveBeenCalled();
    expect(relayPull).not.toHaveBeenCalled();
    expect(loadSyncState().folderUri).toBeNull();
  });

  it('relé vinculado pero elegido «solo Drive» y sin carpeta: el relé no se usa', async () => {
    memory.set(RELAY_STATE_KEY, JSON.stringify({ transport: 'drive', baseUrl: 'https://r.onrender.com', deviceId: 'd'.repeat(32) }));
    expect(await queueAndUpload([workday])).toBeNull();
    expect(relayFlush).not.toHaveBeenCalled();
  });

  it('un estado guardado antes de 1.2 se respeta: active:true = solo relé, active:false = ambos (el predeterminado)', async () => {
    memory.set(RELAY_STATE_KEY, JSON.stringify({ active: true, baseUrl: 'https://r.onrender.com', deviceId: 'd'.repeat(32) }));
    expect(loadRelayState().transport).toBe('relay');
    memory.set(RELAY_STATE_KEY, JSON.stringify({ active: false, baseUrl: 'https://r.onrender.com', deviceId: 'd'.repeat(32) }));
    expect(loadRelayState().transport).toBe('both');
    // «ambos» sin carpeta de Drive: sale por el relé y no toca la red de Drive.
    expect(await queueAndUpload([workday])).toMatchObject({ uploaded: ['a.json'] });
    expect(fetched).not.toHaveBeenCalled();
  });
});
