// El servicio al cambiar de base: saca de la cola lo anterior y avisa una sola vez, en español.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

const sqlite = new DatabaseSync(':memory:');
const run = (query: string, values: unknown[] = []) => {
  const statement = sqlite.prepare(query);
  const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
  return values.length > 0 ? statement.all(params) : statement.all();
};
vi.mock('@tauri-apps/plugin-sql', () => ({
  default: { load: async () => ({ execute: async (q: string, v?: unknown[]) => run(q, v), select: async (q: string, v?: unknown[]) => run(q, v) }) },
}));
const notify = vi.fn();
vi.mock('../utils/notifications', () => ({ notify: (...a: unknown[]) => notify(...a) }));
const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k),
});

import { loadQueue, loadSyncState, saveQueue } from '../utils/driveSync';
import { applyInventory, closeWorkday, createSale, searchVariants } from './mobileApp.service';

const inventory = (base: string, extra: Record<string, unknown> = {}) => ({
  type: 'inventory_snapshot', schema_version: 1, snapshot_id: 's', base_id: base, generated_on: '2026-12-22', applied_shift_ids: [],
  products: [{ barcode: '770', name: 'Gomitas', stock: 10, price: 100 }], ...extra,
});

describe('cambio de base en el servicio', () => {
  it('saca la jornada vieja de la cola, anota la base y avisa con el número de ventas sin enviar', async () => {
    await applyInventory(inventory('base-a', { snapshot_seq: 50 }));
    const [product] = await searchVariants('');
    const sale = () => createSale({
      idempotency_key: `k${Math.random()}`, items: [{ variant_id: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 100 }], created_by: 'Ana',
    } as never, null);
    await sale();
    const [workday] = await closeWorkday({ id: 'w1', name: 'Ana', role: 'Vendedor de ruta' }, [], []);
    saveQueue([{ exportId: workday.export_id, fileName: 'f.json', workerId: 'w1', queuedAt: '', attempts: 0, nextAttemptAt: 0 }]);
    await sale();
    notify.mockClear();
    await applyInventory(inventory('base-b', { snapshot_seq: 1 }));
    expect(loadQueue()).toEqual([]);
    expect(loadSyncState()).toMatchObject({ lastBaseId: 'base-b', lastSnapshotSeq: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]).toEqual([expect.stringContaining('1 venta(s) sin enviar'), 'warn']);
    notify.mockClear();
    await applyInventory(inventory('base-b', { snapshot_seq: 2 }));
    expect(notify).not.toHaveBeenCalled();
  });

  it('avisa los códigos repetidos', async () => {
    notify.mockClear();
    await applyInventory(inventory('base-b', {
      snapshot_seq: 3, products: [{ barcode: '770', name: 'Uno', stock: 1, price: 1 }, { barcode: '770', name: 'Dos', stock: 1, price: 1 }],
    }));
    expect(notify.mock.calls[0]).toEqual([expect.stringContaining('770: Uno / Dos'), 'warn']);
  });
});
