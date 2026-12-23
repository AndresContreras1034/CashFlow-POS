import { describe, expect, it } from 'vitest';
import { MOCK_CATALOG, MOCK_INITIAL_WORKDAYS } from './testing/workdayFixtures';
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

describe('validateWorkday: cobro (pagado + fiado = total, pago sin método)', () => {
  const first = () => {
    const workday = structuredClone(MOCK_INITIAL_WORKDAYS[0]);
    const sale = workday.sales.find(item => item.status === 'completed')!;
    return { workday, sale };
  };
  const credit = (saleId: string, amount: number, id = `c-${saleId}`) => ({
    id, saleId, storeId: null, storeName: 'Tienda La Esquina', date: '2026-12-04', dueDate: null, amount, note: null,
  });
  const noSumErrors = (errors: string[]) => errors.filter(message => message.includes('los pagos no suman'));

  it('keeps rejecting a sale whose payments do not add up when there is no credit', () => {
    const { workday, sale } = first();
    sale.payments = [{ method: 'cash', amount: sale.total - 1 }];
    const result = validateWorkday(workday);
    expect(result.workday).toBeNull();
    expect(noSumErrors(result.errors)).toHaveLength(1);
  });

  it('accepts a mixed sale: paid now + creditSales for that sale = total', () => {
    const { workday, sale } = first();
    const paid = Math.floor(sale.total / 3);
    sale.payments = [{ method: 'cash', amount: paid, declared: false }];
    workday.creditSales = [credit(sale.id, sale.total - paid)];
    const result = validateWorkday(workday);
    expect(result.errors).toEqual([]);
    expect(result.workday).not.toBeNull();
    // El fiado viaja con el archivo hasta quien lo importa.
    expect(result.workday?.creditSales).toHaveLength(1);
  });

  it('accepts a sale entirely on credit with no payments', () => {
    const { workday, sale } = first();
    sale.payments = [];
    workday.creditSales = [credit(sale.id, sale.total)];
    expect(validateWorkday(workday).errors).toEqual([]);
  });

  it('adds up several credits of the same sale', () => {
    const { workday, sale } = first();
    sale.payments = [];
    const half = Math.floor(sale.total / 2);
    workday.creditSales = [credit(sale.id, half, 'c-a'), credit(sale.id, sale.total - half, 'c-b')];
    expect(validateWorkday(workday).errors).toEqual([]);
  });

  it('rejects when paid + credit is not the total, or the credit belongs to another sale', () => {
    const { workday, sale } = first();
    sale.payments = [{ method: 'cash', amount: 1000 }];
    workday.creditSales = [credit(sale.id, sale.total - 999)];
    expect(noSumErrors(validateWorkday(structuredClone(workday)).errors)).toHaveLength(1);

    workday.creditSales = [credit('otra-venta', sale.total - 1000)];
    expect(noSumErrors(validateWorkday(structuredClone(workday)).errors)).toHaveLength(1);

    sale.payments = [];
    workday.creditSales = [];
    expect(noSumErrors(validateWorkday(structuredClone(workday)).errors)).toHaveLength(1);
  });

  it('ignores malformed credit entries instead of throwing', () => {
    const { workday, sale } = first();
    workday.creditSales = [null, 'x', { saleId: sale.id, amount: -5 }, { saleId: 3, amount: 5 }] as never;
    expect(() => validateWorkday(structuredClone(workday))).not.toThrow();
    expect(validateWorkday(structuredClone(workday)).errors).toEqual([]);
  });

  it('tolerates payments without a method and counts them apart from cash', () => {
    const { workday, sale } = first();
    sale.payments = [{ amount: sale.total } as never];
    const result = validateWorkday(workday);
    expect(result.errors).toEqual([]);
    const withNull = structuredClone(workday);
    withNull.sales.find(item => item.id === sale.id)!.payments = [{ method: null, amount: sale.total }];
    expect(validateWorkday(withNull).errors).toEqual([]);
    const stats = computeWorkdayStats(result.workday!);
    // Sin método: va a «Pagado (sin método)», NO al efectivo esperado.
    expect(stats.undeclared).toBeGreaterThanOrEqual(sale.total);
  });

  it('keeps declared and undeclared payments apart in the day stats and the consolidated stats', () => {
    const { workday, sale } = first();
    const other = workday.sales.find(item => item.status === 'completed' && item.id !== sale.id)!;
    sale.payments = [{ method: 'cash', amount: sale.total, declared: false }];
    other.payments = [{ method: 'cash', amount: other.total }];
    const stats = computeWorkdayStats(workday);
    expect(stats.undeclared).toBeGreaterThanOrEqual(sale.total);
    expect(stats.byMethod.cash).toBeGreaterThanOrEqual(other.total);
    // Nada se pierde ni se duplica: efectivo + tarjeta + transferencia + sin método = lo pagado.
    const collected = stats.byMethod.cash + stats.byMethod.card + stats.byMethod.transfer + stats.undeclared;
    const paidInFile = workday.sales
      .filter(item => item.status === 'completed')
      .flatMap(item => item.payments)
      .reduce((sum, payment) => sum + payment.amount, 0);
    expect(collected).toBe(paidInFile);
    expect(consolidate([workday]).undeclared).toBe(stats.undeclared);
  });

  it('still rejects an unknown payment method', () => {
    const { workday, sale } = first();
    sale.payments = [{ method: 'bitcoin', amount: sale.total } as never];
    const result = validateWorkday(workday);
    expect(result.workday).toBeNull();
    expect(result.errors.some(message => message.includes('method'))).toBe(true);
  });

  it('accepts the new optional sale and payment fields without effect', () => {
    const { workday, sale } = first();
    sale.local_id = 118;
    sale.payments = [{ method: 'cash', amount: sale.total, declared: false }];
    expect(validateWorkday(workday).errors).toEqual([]);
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
