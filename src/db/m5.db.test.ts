// M5: columnas nuevas de `return_reports` (V10) y lo que el PC agrega a `returnValidations`. SQLite real de Node.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { ReturnReportRecord } from '../utils/returnReports';
import { reportBadge, rejectionText, wasRejectedOnImport } from '../utils/returnReports';
import { creditDueError } from '../utils/credits';
import { ALL_CAPABILITIES } from '../utils/pcCapabilities';
import { MIGRATIONS, migrate, openMobileDb, type SqlDb } from './mobileDb';

function memoryDb(): SqlDb {
  const sqlite = new DatabaseSync(':memory:');
  const run = (query: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(query);
    const params = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value]));
    return values.length > 0 ? statement.all(params) : statement.all();
  };
  return { execute: async (q, v) => run(q, v), select: async <T>(q: string, v?: unknown[]) => run(q, v) as T };
}

const ID = '3f0d6a1e-5b7c-4c1e-9a52-0d9b1c2e7a10';
const record = (patch: Partial<ReturnReportRecord> = {}): ReturnReportRecord => ({
  id: ID, workerId: 'w1', createdAt: '2026-12-21T15:30:00.000Z', reportDate: '2026-12-21', storeName: 'La Esquina',
  reason: 'damaged', items: [{ productId: '7700000000043', name: 'Gomitas', quantity: 3 }], sentExportId: null, ...patch,
});

describe('migración 10: lo que el PC dice de los informes', () => {
  it('V9 → V10 conserva el informe y su validación anterior, y se puede repetir', async () => {
    const sql = memoryDb();
    await migrate(sql, MIGRATIONS.slice(0, 9));
    await sql.execute(
      `INSERT INTO return_reports (id, worker_id, created_at, report_date, store_name, reason, items, sent_export_id, validation_status, accepted_qty, validated_at, link)
       VALUES ($1, 'w1', '2026-12-21T15:30:00.000Z', '2026-12-21', 'La Esquina', 'damaged', '[]', 'exp-1', 'accepted', 3, '2026-12-22T10:00:00Z', 'linked')`,
      [ID],
    );
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
    const [row] = await sql.select<Record<string, unknown>[]>('SELECT * FROM return_reports');
    expect(row).toMatchObject({
      validation_status: 'accepted', accepted_qty: 3, link: 'linked',
      validation_origin: null, money_returned: null, linked_sale_local_id: null,
    });
    expect(await migrate(sql)).toBe(MIGRATIONS.length);
  });
});

describe('applyReturnValidations con los campos de M5', () => {
  it('origin:import → rechazado por el PC; moneyReturned y saleLocalId se guardan; es idempotente', async () => {
    const db = await openMobileDb(memoryDb());
    await db.saveReturnReport(record());
    const decision = {
      reportId: ID, status: 'rejected' as const, acceptedQty: 0, note: 'El motivo «foo» no es válido',
      at: '2026-12-22T21:30:00Z', origin: 'import' as const,
    };
    expect(await db.applyReturnValidations([decision])).toBe(1);
    expect(await db.applyReturnValidations([decision])).toBe(0);
    const [saved] = await db.listReturnReports('w1');
    expect(saved).toMatchObject({ validationStatus: 'rejected', validationOrigin: 'import', validationNote: 'El motivo «foo» no es válido' });
    expect(wasRejectedOnImport(saved)).toBe(true);
    expect(reportBadge(saved)).toBe('rejected');
    expect(rejectionText(saved)).toContain('levanta uno nuevo');

    // Después el administrador lo valida de verdad (decisión más nueva): se limpia el origen y entra lo demás.
    const later = {
      reportId: ID, status: 'accepted' as const, acceptedQty: 3, at: '2026-12-23T10:00:00Z',
      link: 'linked' as const, saleLocalId: 118, moneyReturned: true as const,
    };
    expect(await db.applyReturnValidations([later])).toBe(1);
    const [accepted] = await db.listReturnReports('w1');
    expect(accepted).toMatchObject({ validationStatus: 'accepted', link: 'linked', linkedSaleLocalId: 118, moneyReturned: true });
    expect('validationOrigin' in accepted).toBe(false);
    // Una decisión más vieja no pisa la nueva.
    expect(await db.applyReturnValidations([decision])).toBe(0);
    // Solo cambió moneyReturned: se detecta.
    const { moneyReturned: _unused, ...withoutMoney } = later;
    void _unused;
    expect(await db.applyReturnValidations([withoutMoney])).toBe(1);
    expect('moneyReturned' in (await db.listReturnReports('w1'))[0]).toBe(false);
  });
});

describe('D-03: el vencimiento del fiado que el PC aceptaría', () => {
  it('creditDueError: vacío vale; formato real y no antes de la venta', () => {
    expect(creditDueError(undefined, '2026-12-21')).toBeNull();
    expect(creditDueError(' ', '2026-12-21')).toBeNull();
    expect(creditDueError('2026-12-21', '2026-12-21')).toBeNull();
    expect(creditDueError('2026-12-31', '2026-12-21')).toBeNull();
    expect(creditDueError('2026-12-20', '2026-12-21')).toMatch(/antes de la fecha/);
    expect(creditDueError('21/12/2026', '2026-12-21')).toMatch(/no es válida/);
    expect(creditDueError('2026-02-31', '2026-12-21')).toMatch(/no es válida/);
  });

  it('createSale no guarda un fiado que el PC rechazaría y deja la venta sin deuda', async () => {
    const db = await openMobileDb(memoryDb());
    await db.saveCapabilities(ALL_CAPABILITIES, '2026-12-01T00:00:00Z');
    await db.applyInventory({
      type: 'inventory_snapshot', schema_version: 1, generated_on: '2026-12-22', applied_shift_ids: [],
      products: [{ barcode: '7700000000043', name: 'Gomitas', stock: 10, price: 300_000 }],
    });
    const [product] = await db.listProducts();
    const sell = (due: string) => db.createSale({
      idempotency_key: `k-${due}`, items: [{ variant_id: product.id, quantity: 1 }], payments: [], created_by: 'A',
      payment_mode: 'credit', paid_amount: 0, credit: { amount: 300_000, due_date: due },
    }, 'tienda-1');
    await expect(sell('2020-01-01')).rejects.toThrow('antes de la fecha');
    await expect(sell('mañana')).rejects.toThrow('no es válida');
    expect((await db.listSales()).length).toBe(0);
    await expect(sell('2999-01-01')).resolves.toMatchObject({ credit: { amount: 300_000, due_date: '2999-01-01' } });
  });
});
