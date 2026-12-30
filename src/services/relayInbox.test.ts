// Bandeja del relé sin servidor (cliente simulado): reintento del inventario antes de confirmar, avisos de rechazo e
// inventarios viejos. No toca la red.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const inbox: { id: string; seq: number; kind: string; export_id: string; body: string; encrypted: boolean }[] = [];
const ack = vi.fn(async (_id: string) => undefined);
vi.mock('../utils/relayClient', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/relayClient')>()),
  RelayClient: class {
    healthz = async () => undefined;
    status = async () => ({ store_epoch: 'e1' });
    publishEncKey = async () => ({ kid: 'k' });
    inbox = async (since: number) => ({ items: inbox.filter(item => item.seq > since), has_more: false, next_since: since });
    ack = ack;
  },
}));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), hasWorkerProfile: () => true, saveMobileBusiness: vi.fn(), saveWorkerProfile: vi.fn(),
}));
const notify = vi.fn();
vi.mock('../utils/notifications', () => ({ notify: (...a: unknown[]) => notify(...a) }));
const applyInventory = vi.fn(async (_raw: unknown) => ({ generatedOn: '2026-12-22', updated: 1 }));
const open = [{ export_id: 'exp-shift-w1-20261222-20261222100000', shift: { opened_at: '2026-12-22T08:00:00-05:00' } }];
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: vi.fn(), workerSwitchBlocker: async () => null, applyInventory: (raw: unknown) => applyInventory(raw),
  currentSnapshotId: async () => 's', getWorkdayExport: vi.fn(), saveAgenda: vi.fn(), unconfirmedWorkdays: async () => open,
}));

import { loadQueue, loadSyncState, patchSyncState, saveQueue } from '../utils/driveSync';
import { OlderInventoryError } from '../utils/inventoryBase';
import { patchRelayState } from '../utils/relayState';
import { relayPull, setRelaySigner } from './relaySync.service';

const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k),
});
const inventory = (extra: Record<string, unknown> = {}) => JSON.stringify({
  type: 'inventory_snapshot', schema_version: 1, snapshot_id: 's', generated_on: '2026-12-22', applied_shift_ids: [], products: [], ...extra,
});
let seq = 0;
const put = (kind: string, id: string, body: string) => inbox.push({ id, seq: (seq += 1), kind, export_id: id, body, encrypted: false });

beforeEach(() => {
  memory.clear();
  inbox.length = 0;
  vi.clearAllMocks();
  setRelaySigner({ publicKey: async () => new Uint8Array(32), sign: async () => new Uint8Array(64) });
  patchRelayState({ baseUrl: 'https://rele.invalid', deviceId: 'd', transport: 'relay' });
});

describe('inventario que no se pudo guardar', () => {
  it('no se confirma hasta el tercer intento; si sale bien antes, se confirma ahí', async () => {
    put('inventory', 'inv-1', inventory());
    applyInventory.mockRejectedValue(new Error('base ocupada'));
    await relayPull(true);
    await relayPull(true);
    expect(ack).not.toHaveBeenCalled();
    await relayPull(true);
    expect(ack).toHaveBeenCalledWith('inv-1');
    put('inventory', 'inv-2', inventory());
    applyInventory.mockRejectedValueOnce(new Error('base ocupada')).mockResolvedValue({ generatedOn: '2026-12-22', updated: 1 });
    ack.mockClear();
    await relayPull(true);
    expect(ack).not.toHaveBeenCalled();
    await relayPull(true);
    expect(ack).toHaveBeenCalledWith('inv-2');
  });

  it('uno dañado se confirma ya; uno viejo se ignora y se confirma', async () => {
    put('inventory', 'roto', '{}');
    applyInventory.mockRejectedValueOnce(new Error('dañado'));
    expect((await relayPull(true))!.errors).toHaveLength(1);
    expect(ack).toHaveBeenCalledWith('roto');
    put('inventory', 'viejo', inventory({ base_id: 'b', snapshot_seq: 1 }));
    applyInventory.mockRejectedValueOnce(new OlderInventoryError());
    expect(await relayPull(true)).toMatchObject({ ignored: 1, errors: [] });
  });

  it('de otra base no lo frena el número anterior', async () => {
    patchSyncState({ lastSnapshotSeq: 90, lastBaseId: 'a' });
    put('inventory', 'misma-base', inventory({ base_id: 'a', snapshot_seq: 1 }));
    await relayPull(true);
    expect(applyInventory).not.toHaveBeenCalled();
    put('inventory', 'otra-base', inventory({ base_id: 'b', snapshot_seq: 1 }));
    await relayPull(true);
    expect(applyInventory).toHaveBeenCalledTimes(1);
  });
});

describe('aviso de rechazo', () => {
  const id = open[0].export_id;
  const queued = () => saveQueue([{ exportId: id, fileName: 'f', workerId: 'w1', queuedAt: '', attempts: 0, nextAttemptAt: 0 }]);

  it.each([
    ['JSON', JSON.stringify({ type: 'workday_rejected', export_id: id, reason: 'El celular está revocado' })],
    ['texto', `El PC rechazó la jornada ${id}.\nMotivo: El celular está revocado`],
  ])('%s: se muestra, queda en rechazos y sale de la cola', async (_name, body) => {
    queued();
    put('notice', `n-${_name}`, body);
    await relayPull(true);
    expect(loadSyncState().rejections).toEqual([expect.objectContaining({ exportId: id, day: '2026-12-22', reason: 'El celular está revocado', source: 'relay' })]);
    expect(loadSyncState().rejectionTimes).toEqual({ [id]: 1 });
    expect(loadQueue()).toEqual([]);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('revocado'), 'warn');
  });

  it('rechazo sin jornada conocida: igual se avisa; un aviso normal no marca nada', async () => {
    put('notice', 'x', 'Jornada rechazada: sin firma');
    put('notice', 'y', 'Mañana hay inventario');
    await relayPull(true);
    expect(notify.mock.calls).toEqual([[expect.stringContaining('rechazó una jornada'), 'warn'], ['Mañana hay inventario']]);
    expect(loadSyncState().rejections).toEqual([]);
  });
});
