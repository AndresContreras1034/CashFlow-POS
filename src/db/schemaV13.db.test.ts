// Migración 13 (TIENDA-01): columnas de contacto de la tienda, aditivas e idempotentes; viajan en la jornada y la valida el celular.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { buildMobileWorkdays } from '../utils/mobileWorkday';
import { validateWorkday } from '../utils/workday';
import { MIGRATIONS, migrate, openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (query, values) => run(query, values), select: async <T>(query: string, values?: unknown[]) => run(query, values) as T };
}
const version = async (sql: SqlDb) => (await sql.select<{ user_version: number }[]>('PRAGMA user_version'))[0].user_version;

describe('migración 13: contacto de la tienda', () => {
  it('desde V12 con una tienda guardada: no cambia nada y las columnas nuevas quedan vacías', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 12));
    await sql.execute("INSERT INTO customers (id, name, address, city, latitude, longitude, created_by, created_at, phone) VALUES ('7', 'Tienda Vieja', 'Calle 1', 'Cali', 3.4, -76.5, 'w1', '2026-12-01T00:00:00Z', '+573001112233')");
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
    expect(await version(sql)).toBe(15);
    const db = await openMobileDb(sql);
    expect(await db.listStores()).toEqual([
      { id: '7', name: 'Tienda Vieja', address: 'Calle 1', municipality: 'Cali', coordinates: [3.4, -76.5], phone: '+573001112233' },
    ]);
  });

  it('es idempotente: repetirla (user_version vuelve a 12) no falla ni borra datos', async () => {
    const sql = memoryDb();
    await migrate(sql);
    const db = await openMobileDb(sql);
    await db.saveStore({ id: 'store-1', name: 'A', address: 'B', municipality: 'C', coordinates: [1, 2], phone: '+573142802480', contactName: 'Rosa' }, 'w1');
    await sql.execute('PRAGMA user_version = 12');
    expect(await migrate(sql)).toBe(15);
    expect((await db.listStores())[0].contactName).toBe('Rosa');
  });

  it('guarda y lee teléfono, contacto, barrio y tipo; actualizar solo el teléfono no borra lo demás', async () => {
    const sql = memoryDb();
    await migrate(sql);
    const db = await openMobileDb(sql);
    const base = { id: 'store-9', name: 'Tienda', address: 'Calle 9', municipality: 'Cali', coordinates: [3.4, -76.5] as [number, number] };
    await db.saveStore({ ...base, contactName: 'Rosa', neighborhood: 'Junto a la iglesia', businessType: 'Panadería' }, 'w1');
    await db.saveStore({ ...base, phone: '+573142802480' }, 'w1');
    await db.saveStore({ ...base, phone: '+573142802480' }, 'w1'); // doble toque: una sola fila
    const stores = await db.listStores();
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ phone: '+573142802480', contactName: 'Rosa', neighborhood: 'Junto a la iglesia', businessType: 'Panadería' });
  });

  it('viajan en la jornada como campos aditivos opcionales y la jornada sigue siendo válida', () => {
    const sale = {
      sale: {
        id: 1, store_id: 'store-9', customer_id: null, subtotal: 1000, tax: 0, discount: 0, total: 1000, status: 'completed', notes: null,
        courtesy_reason: null, cash_received: null, change_given: null, created_by: 'Ana', created_at: '2026-12-22T15:00:00.000Z',
        voided_at: null, void_reason: null, voided_by: null,
        items: [{ id: 1, sale_id: 1, variant_id: 7, quantity: 1, unit_price: 1000, unit_cost: 0, discount: 0, tax: 0, subtotal: 1000 }],
        payments: [{ id: 1, sale_id: 1, method: 'cash', amount: 1000 }], item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
      } as unknown as SaleDetail,
      barcodes: { 7: '7700000000043' },
    };
    const worker = { id: 'w1', name: 'Ana', role: 'Vendedor de ruta' };
    const base = { id: 'store-9', name: 'Tienda', address: 'Calle 9', municipality: 'Cali', coordinates: [3.4, -76.5] as [number, number] };
    const now = new Date('2026-12-23T20:00:00.000Z');
    const full = buildMobileWorkdays({ worker, sales: [sale], reports: [], now,
      stores: [{ ...base, phone: '+573142802480', contactName: 'Rosa', neighborhood: 'Barrio Sur', businessType: 'Droguería' }] });
    expect(full[0].customers_registered[0]).toMatchObject({
      phone: '+573142802480', contact_name: 'Rosa', neighborhood: 'Barrio Sur', business_type: 'Droguería',
    });
    expect(validateWorkday(JSON.parse(JSON.stringify(full[0]))).errors).toEqual([]);
    const bare = buildMobileWorkdays({ worker, sales: [sale], reports: [], now, stores: [base] });
    const customer = bare[0].customers_registered[0];
    expect('contact_name' in customer || 'neighborhood' in customer || 'business_type' in customer).toBe(false);
  });
});
