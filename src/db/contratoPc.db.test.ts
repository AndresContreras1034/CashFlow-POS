// Contrato con el PC actual: `test/salida-del-pc.json` es el inventario por vendedor y la agenda que
// armó el PC (rama `desktop-dulceria`) después de importar jornadas de esta app.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import salida from '../test/salida-del-pc.json';
import { parseAgenda } from '../utils/agenda';
import { openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

describe('lo que publica el PC', () => {
  it('el inventario entra con existencias, precios y la tienda con su ubicación', async () => {
    const db = await openMobileDb(memoryDb());
    await db.applyInventory(salida.inventory, 'w1');
    expect((await db.listProducts()).map(product => [product.barcode, product.stock, product.price]).sort())
      .toEqual([['7700000000043', 87, 420000], ['7700000000050', 82, 100000]]);
    expect(await db.listStores()).toEqual([
      expect.objectContaining({ id: '1', name: 'Tienda La Ñapa', municipality: 'Soacha', coordinates: [4.58, -74.21] }),
    ]);
  });

  it('la agenda se lee sin errores', () => {
    for (const agenda of salida.agendas) expect(() => parseAgenda(JSON.stringify(agenda), 'w1')).not.toThrow();
  });
});
