import { describe, expect, it } from 'vitest';
import { MOCK_CATALOG, MOCK_INITIAL_WORKDAYS } from '../test/fixtures';
import {
  computeWorkdayStats,
  consolidate,
  previewImport,
  travelGaps,
  validateWorkday,
} from './workday';

const MIN = 60_000;

describe('validateWorkday', () => {
  it('includes the bundled December 6 journeys for both permanent mock workers', () => {
    expect(MOCK_INITIAL_WORKDAYS).toHaveLength(2);
    expect(MOCK_INITIAL_WORKDAYS.map(workday => [workday.worker.id, workday.worker.name, workday.export_id])).toEqual([
      ['w2', 'Laura Méndez', 'exp-20261206-w2-001'],
      ['w1', 'Andrés Rojas', 'exp-20261206-w1-001'],
    ]);
    for (const workday of MOCK_INITIAL_WORKDAYS) {
      expect(validateWorkday(workday).errors).toEqual([]);
      expect(workday.sales).toHaveLength(14);
      expect(workday.sales.every(sale => sale.items.length >= 2)).toBe(true);
    }
  });

  it('accepts each sample workday', () => {
    for (const workday of MOCK_INITIAL_WORKDAYS) {
      expect(validateWorkday(structuredClone(workday)).errors).toEqual([]);
    }
  });

  it('accepts optional invoice delivery and contact details', () => {
    const workday = structuredClone(MOCK_INITIAL_WORKDAYS[0]);
    workday.worker.phone = '3001234567';
    workday.customers_registered[0].city = 'El Colegio';
    workday.sales[0].delivery_date = '2026-12-05T09:00:00-05:00';
    workday.sales[0].observations = 'Entregar en recepción.';
    expect(validateWorkday(workday).errors).toEqual([]);
  });

  it('rejects a sale whose total does not add up', () => {
    const broken = structuredClone(MOCK_INITIAL_WORKDAYS[0]);
    broken.sales[0].total += 1;
    const result = validateWorkday(broken);
    expect(result.workday).toBeNull();
    expect(result.errors.some(message => message.includes('total'))).toBe(true);
  });

  it('rejects unknown versions and malformed nested rows without throwing', () => {
    expect(validateWorkday({ schema_version: 2 }).workday).toBeNull();
    const broken = structuredClone(MOCK_INITIAL_WORKDAYS[0]) as unknown as Record<string, unknown>;
    broken.visits = [null];
    expect(() => validateWorkday(broken)).not.toThrow();
    expect(validateWorkday(broken).workday).toBeNull();
  });

  it('warns about a visit without a departure time', () => {
    const workday = structuredClone(MOCK_INITIAL_WORKDAYS[0]);
    workday.visits[0].departed_at = null;
    const result = validateWorkday(workday);
    expect(result.warnings.some(message => message.includes('sin hora de salida'))).toBe(true);
  });
});

describe('travelGaps', () => {
  it('subtracts overlapping breaks from the time between visits', () => {
    const gaps = travelGaps(
      [
        { arrived_at: '2026-12-04T09:00:00-05:00', departed_at: '2026-12-04T09:30:00-05:00' },
        { arrived_at: '2026-12-04T10:30:00-05:00', departed_at: '2026-12-04T11:00:00-05:00' },
      ],
      [{ kind: 'lunch', started_at: '2026-12-04T09:45:00-05:00', ended_at: '2026-12-04T10:15:00-05:00' }],
    );
    expect(gaps).toEqual([30 * MIN]);
  });

  it('omits a travel gap when the prior visit has no departure time', () => {
    expect(travelGaps([
      { arrived_at: '2026-12-04T09:00:00-05:00', departed_at: null },
      { arrived_at: '2026-12-04T10:00:00-05:00', departed_at: null },
    ], [])).toEqual([]);
  });
});

describe('computeWorkdayStats and consolidate', () => {
  it('calculates visits, conversion, travel, sales and cash difference', () => {
    const stats = computeWorkdayStats(MOCK_INITIAL_WORKDAYS[1]);
    expect(stats).toMatchObject({
      visits: 18,
      invoicedVisits: 14,
      conversion: 14 / 18,
      salesTotal: 2_181_772,
      salesCount: 14,
      cashDifference: -2_000,
    });
    expect(stats.plan).toMatchObject({ planned: 18, visitedPlanned: 18, outOfRoute: 0, adherence: 1 });
    expect(stats.travelGapsMs).toHaveLength(17);
    expect(stats.visitStats[0].timeToSaleMs).toBe(9 * MIN);

    const consolidated = consolidate(MOCK_INITIAL_WORKDAYS);
    expect(consolidated.workdays).toBe(2);
    expect(consolidated.workers).toBe(2);
    expect(consolidated.salesCount).toBe(28);
    expect(consolidated.byHour).toHaveLength(24);
  });
});

describe('previewImport', () => {
  it('detects existing and repeated files in the same batch', () => {
    const duplicate = previewImport(
      [{ fileName: 'a.json', raw: MOCK_INITIAL_WORKDAYS[0] }],
      MOCK_INITIAL_WORKDAYS,
      MOCK_CATALOG,
    );
    expect(duplicate.items[0].status).toBe('duplicate');

    const batch = previewImport(
      [{ fileName: 'a.json', raw: MOCK_INITIAL_WORKDAYS[0] }, { fileName: 'b.json', raw: MOCK_INITIAL_WORKDAYS[0] }],
      [],
      MOCK_CATALOG,
    );
    expect(batch.items.map(item => item.status)).toEqual(['ready', 'duplicate']);
  });

  it('allows negative stock, flags it, and identifies unknown barcodes', () => {
    const workday = structuredClone(MOCK_INITIAL_WORKDAYS[1]);
    const sale = workday.sales[0];
    sale.items = [
      { barcode: '7700000000043', name: 'Galletas x12', quantity: 18, unit_price: 100, discount: 0, tax: 0, subtotal: 1_800 },
      { barcode: '9999999999999', name: 'Producto fuera del catálogo', quantity: 1, unit_price: 200, discount: 0, tax: 0, subtotal: 200 },
    ];
    sale.subtotal = 2_000;
    sale.total = 2_000;
    sale.payments = [{ method: 'cash', amount: 2_000 }];
    workday.sales = [sale];
    workday.summary = { visits_count: workday.visits.length, sales_count: 1, sales_total: sale.total };
    const preview = previewImport(
      [{ fileName: 'jornada-con-producto-desconocido.json', raw: workday }],
      [],
      MOCK_CATALOG,
    );
    expect(preview.stockImpact.find(row => row.barcode === '7700000000043'))
      .toMatchObject({ quantity: 18, before: 10, after: -8, negative: true });
    expect(preview.stockImpact.some(row => !row.known)).toBe(true);
    expect(preview.accepted).toHaveLength(1);
  });

  it('reports invalid JSON without accepting it', () => {
    const result = previewImport(
      [{ fileName: 'broken.json', raw: undefined, parseError: 'Unexpected token' }],
      [],
      MOCK_CATALOG,
    );
    expect(result.items[0].status).toBe('invalid');
    expect(result.accepted).toHaveLength(0);
  });

  it('rejects a valid file when it belongs to a different profile', () => {
    const result = previewImport(
      [{ fileName: 'otra-jornada.json', raw: MOCK_INITIAL_WORKDAYS[1] }],
      [],
      MOCK_CATALOG,
      { expectedWorkerId: 'w2', knownWorkerIds: ['w1', 'w2'] },
    );
    expect(result.items[0]).toMatchObject({
      status: 'invalid',
      reason: 'El JSON pertenece a otro trabajador',
    });
    expect(result.accepted).toHaveLength(0);
  });
});

describe('M3: cuadre con ventas fiadas, mixtas y viejas', () => {
  const base = () => {
    const workday = structuredClone(MOCK_INITIAL_WORKDAYS[0]);
    workday.cash = null;
    workday.summary = undefined;
    const sale = workday.sales.find(item => item.status === 'completed')!;
    return { workday, sale };
  };
  const credit = (saleId: string, amount: number) => ({ id: `c-${saleId}`, saleId, storeId: 'TDA:1', storeName: 'T', date: '2026-12-06', amount });

  it('venta fiada: sin pagos y creditSales = total', () => {
    const { workday, sale } = base();
    sale.payments = [];
    workday.creditSales = [credit(sale.id, sale.total)];
    expect(validateWorkday(workday).errors).toEqual([]);
  });
  it('venta mixta: pagado sin método + fiado = total', () => {
    const { workday, sale } = base();
    const paid = Math.floor(sale.total / 2);
    sale.payments = [{ method: 'cash', amount: paid, declared: false }];
    workday.creditSales = [credit(sale.id, sale.total - paid)];
    expect(validateWorkday(workday).errors).toEqual([]);
  });
  it('pagos sin método (campo ausente) se toleran', () => {
    const { workday, sale } = base();
    sale.payments = [{ amount: sale.total } as never];
    const result = validateWorkday(workday);
    expect(result.errors).toEqual([]);
    expect(computeWorkdayStats(result.workday!).byMethod.cash).toBeGreaterThanOrEqual(sale.total);
  });
  it('venta vieja con método elegido sigue validando', () => {
    const { workday } = base();
    expect(validateWorkday(workday).errors).toEqual([]);
  });
  it('si pagado + fiado no suman el total sigue rechazando', () => {
    const { workday, sale } = base();
    sale.payments = [{ method: 'cash', amount: 1, declared: false }];
    workday.creditSales = [credit(sale.id, sale.total - 2)];
    expect(validateWorkday(workday).errors.some(message => message.includes('los pagos no suman'))).toBe(true);
    workday.creditSales = [credit('otra-venta', sale.total - 1)];
    expect(validateWorkday(workday).errors.some(message => message.includes('los pagos no suman'))).toBe(true);
  });
});
