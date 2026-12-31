/** R-04: las ventas se juntan en una sola jornada (espera de 2 min tras la última) y salen ya con «Enviar ya», segundo plano o sync manual. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined, saveWorkerProfile: () => undefined,
}));
let pendingSales = 0;
let pendingPayments = 0;
let pendingEdits = 0;
let sealed = 0;
const closeWorkday = vi.fn(async () => {
  sealed += 1;
  pendingSales = 0;
  pendingPayments = 0;
  pendingEdits = 0;
  return [{ export_id: `exp-${sealed}`, worker: { id: 'w1' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } }] as never[];
});
vi.mock('./mobileApp.service', () => ({
  claimWorkerId: vi.fn(), advanceSales: async () => [], listReports: async () => [], listStores: async () => [],
  getPendingSummary: async () => ({ sales: pendingSales, reports: 0, returnReports: 0, deliveryResults: 0, payments: pendingPayments, edits: pendingEdits }),
  closeWorkday: () => closeWorkday(),
  listSales: async () => ({ data: [] }), getSale: vi.fn(), applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: async (exportId: string) => ({ export_id: exportId, worker: { id: 'w1', name: 'Ana' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } }),
  refreshProducts: () => undefined, unconfirmedWorkdays: async () => [], saveAgenda: vi.fn(),
}));
vi.mock('../utils/signedWorkday', () => ({ signWorkdays: async (list: unknown[]) => list[0] }));
vi.mock('./relaySync.service', () => ({ relayFlush: async () => null, relayPull: async () => null }));
const written: string[] = [];
vi.mock('../utils/driveLink', async importOriginal => {
  const real = await importOriginal<typeof import('../utils/driveLink')>();
  return {
    ...real,
    isDriveLink: () => true,
    driveLinkFolder: () => ({
      list: async () => [], read: async () => '',
      write: async (_path: string[], name: string) => { written.push(name); return 'created' as const; },
    }),
  };
});

import { cancelScheduledSend, scheduleSend, sendNow, sendPending, syncCycle } from './driveSync.service';
import { loadQueue, patchSyncState } from '../utils/driveSync';
import { SEND_DEBOUNCE_MS, SEND_MAX_HOLD_MS, isHeld, noteActivity, resetSendSchedule, sealDueAt, sendWaitText } from '../utils/sendSchedule';

const memory = new Map<string, string>();
const START = new Date('2026-12-23T15:00:00-05:00').getTime();

/** Deja correr el reloj simulado (incluye la pausa de 1,1 s que hay tras sellar). */
const settle = async <T>(job: Promise<T>): Promise<T> => { await vi.advanceTimersByTimeAsync(1_500); return job; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(START);
  memory.clear(); written.length = 0; sealed = 0; pendingSales = 0; pendingPayments = 0; pendingEdits = 0; closeWorkday.mockClear();
  resetSendSchedule();
  vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } });
  patchSyncState({ folderUri: 'https://script.google.com/macros/s/x/exec#clave' });
});
afterEach(() => { cancelScheduledSend(); vi.useRealTimers(); });

const sell = (count = 1) => { pendingSales += count; noteActivity(Date.now()); };

describe('envío agrupado (debounce de 2 min)', () => {
  it.each(['abono', 'corrección'])('sin ventas nuevas, un %s también se sella y se envía', async kind => {
    if (kind === 'abono') pendingPayments = 1; else pendingEdits = 1;
    await settle(sendPending({ immediate: true }));
    expect(closeWorkday).toHaveBeenCalledTimes(1);
  });

  it('tras una venta NO se sella ni se encola: la jornada espera a que pasen 2 min sin más ventas', async () => {
    sell();
    await settle(sendPending());
    expect(closeWorkday).not.toHaveBeenCalled();
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(0);
    expect(isHeld()).toBe(true);
    // Un minuto después (la vuelta automática de 60 s): sigue esperando.
    vi.setSystemTime(START + 60_000);
    await settle(sendPending());
    expect(closeWorkday).not.toHaveBeenCalled();
  });

  it('40 ventas seguidas con pausas menores de 2 min salen en UNA sola jornada, 2 min después de la última', async () => {
    for (let index = 0; index < 40; index += 1) {
      sell();
      await settle(sendPending()); // lo que dispara cada venta
      vi.setSystemTime(START + (index + 1) * 5_000);
    }
    expect(closeWorkday).not.toHaveBeenCalled();
    vi.setSystemTime(START + 39 * 5_000 + SEND_DEBOUNCE_MS + 1);
    await settle(sendPending());
    expect(closeWorkday).toHaveBeenCalledTimes(1);
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(1);
    expect(loadQueue()).toEqual([]);
    expect(isHeld()).toBe(false);
  });

  it('el temporizador de la última venta dispara el envío solo (sin que nadie abra la app)', async () => {
    sell();
    scheduleSend();
    await vi.advanceTimersByTimeAsync(SEND_DEBOUNCE_MS - 1_000);
    expect(closeWorkday).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000 + 1_500);
    expect(closeWorkday).toHaveBeenCalledTimes(1);
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(1);
  });

  it('una venta nueva reinicia la espera (el temporizador anterior no sella antes de tiempo)', async () => {
    sell();
    scheduleSend();
    await vi.advanceTimersByTimeAsync(90_000);
    sell();
    scheduleSend();
    await vi.advanceTimersByTimeAsync(90_000); // 3 min desde la primera, 90 s desde la última
    expect(closeWorkday).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(31_000 + 1_500);
    expect(closeWorkday).toHaveBeenCalledTimes(1);
  });

  it('tope: aunque no pare de vender, sale a más tardar a los 5 min de la primera venta sin enviar', async () => {
    sell();
    for (let at = 60_000; at < SEND_MAX_HOLD_MS; at += 60_000) {
      vi.setSystemTime(START + at);
      sell();
    }
    expect(sealDueAt()).toBe(START + SEND_MAX_HOLD_MS);
    vi.setSystemTime(START + SEND_MAX_HOLD_MS - 1_000);
    await settle(sendPending());
    expect(closeWorkday).not.toHaveBeenCalled();
    vi.setSystemTime(START + SEND_MAX_HOLD_MS + 1);
    await settle(sendPending());
    expect(closeWorkday).toHaveBeenCalledTimes(1);
  });

  it('«Enviar ya» / segundo plano: sella y sube sin esperar, y dice cuántas ventas salieron', async () => {
    sell(3);
    const result = await settle(sendNow());
    expect(closeWorkday).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sales: 3, uploaded: 1, error: null, offline: false, queued: 0 });
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(1);
    expect(isHeld()).toBe(false);
  });

  it('«Enviar ya» dos veces seguidas no duplica: la segunda no encuentra nada y no vuelve a sellar', async () => {
    sell(2);
    await settle(sendNow());
    const second = await settle(sendNow());
    expect(closeWorkday).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ sales: 0, uploaded: 0, error: null });
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(1);
  });

  it('una sincronización pedida a mano («Sincronizar ahora») manda todo ya; la automática respeta la espera', async () => {
    sell();
    await settle(syncCycle(false));
    expect(closeWorkday).not.toHaveBeenCalled();
    await settle(syncCycle(true));
    expect(closeWorkday).toHaveBeenCalledTimes(1);
  });

  it('sin actividad reciente (app recién abierta con ventas de antes) se sella en el primer envío', async () => {
    pendingSales = 5;
    await settle(sendPending());
    expect(closeWorkday).toHaveBeenCalledTimes(1);
  });

  it('una venta que llega mientras se sella empieza su propia espera', async () => {
    sell();
    const job = sendPending({ immediate: true });
    await vi.advanceTimersByTimeAsync(10);
    vi.setSystemTime(Date.now() + 10);
    noteActivity(Date.now() + 10_000); // posterior al sellado en curso
    await settle(job);
    expect(isHeld(Date.now() + 10_001)).toBe(true);
  });

  it('sin Drive ni relé, «Enviar ya» no rompe ni pierde nada: avisa que falta conectar', async () => {
    patchSyncState({ folderUri: null });
    sell(2);
    const result = await settle(sendNow());
    expect(result.offline).toBe(true);
    expect(closeWorkday).not.toHaveBeenCalled();
    expect(pendingSales).toBe(2);
  });
});

describe('jornada grande en varios lotes (R-14)', () => {
  it('los lotes se encolan en orden, suben todos y reintentar no sube nada dos veces', async () => {
    const batch = (n: number) => ({ export_id: `exp-lote-${n}`, worker: { id: 'w1' }, shift: { opened_at: '2026-12-22T08:00:00-05:00' } }) as never;
    closeWorkday.mockImplementationOnce(async () => { pendingSales = 0; return [batch(1), batch(2), batch(3)]; });
    pendingSales = 400;
    const result = await settle(sendNow());
    expect(result.sales).toBe(400);
    expect(result.uploaded).toBe(3);
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(3);
    expect(new Set(written).size).toBe(3); // tres archivos distintos
    expect(loadQueue()).toEqual([]);
    // Reintento: nada vuelve a subirse.
    await settle(sendNow());
    expect(written.filter(name => name.startsWith('Jornada_'))).toHaveLength(3);
  });
});

describe('textos «por enviar»', () => {
  it('nada pendiente: sin texto', () => {
    expect(sendWaitText({ sales: 0 })).toBeNull();
  });

  it('con espera: dice cuántas ventas, en cuántos minutos y a qué hora', () => {
    noteActivity(START);
    const text = sendWaitText({ sales: 3 }, START + 30_000)!;
    expect(text).toContain('3 ventas por enviar');
    expect(text).toContain('Saldrán en 2 min');
    expect(text).toContain('Enviar ya');
    expect(sendWaitText({ sales: 1 }, START + 100_000)).toContain('1 venta por enviar. Saldrán en menos de 1 min');
  });

  it('sin espera (ya pasó): sale en el próximo envío automático; los registros sueltos también cuentan', () => {
    const text = sendWaitText({ sales: 2, reports: 1, deliveryResults: 1 }, START)!;
    expect(text).toContain('2 ventas y 2 registros por enviar');
    expect(text).toContain('próximo envío automático');
  });
});
