import { describe, expect, it, vi } from 'vitest';
import { buildCreditRows, type CreditRow } from './credits';
import { debtByStore, debtChipText, payStoreDebt, planStoreAbono } from './storeDebt';
import type { SaleDetail } from '../types';

const sale = (id: number, creditId: string, amount: number, due: string | null, store: string, created: string): SaleDetail => ({
  id, store_id: store, status: 'completed', created_at: created, items: [], payments: [], item_names: [],
  credit: { id: creditId, amount, due_date: due, note: null },
} as unknown as SaleDetail);

const TODAY = '2026-12-23';
const rows = (): CreditRow[] => buildCreditRows([
  sale(3, 'c3', 70_000, '2026-12-30', 'T1', '2026-12-20T15:00:00.000Z'),
  sale(1, 'c1', 100_000, '2026-12-14', 'T1', '2026-12-10T15:00:00.000Z'),
  sale(2, 'c2', 50_001, '2026-12-25', 'T1', '2026-12-15T15:00:00.000Z'),
  sale(4, 'c4', 999_000, '2026-12-01', 'T2', '2026-11-20T15:00:00.000Z'),
], [], TODAY);

describe('deuda por negocio', () => {
  it('suma saldos, cuenta fiados y toma los días del más vencido', () => {
    const debt = debtByStore(rows()).get('T1')!;
    expect(debt.balance).toBe(220_001);
    expect(debt.openCount).toBe(3);
    expect(debt.overdueBalance).toBe(100_000);
    expect(debt.maxDaysOverdue).toBe(9);
    expect(debt.open.map(r => r.creditId)).toEqual(['c1', 'c2', 'c3']);
  });
  it('ignora pagados y fiados sin tienda', () => {
    const paid = buildCreditRows([sale(9, 'c9', 100, null, 'T1', '2026-12-10T15:00:00.000Z')],
      [{ id: 'p', creditId: 'c9', saleId: 9, workerId: 'w', amount: 100, method: 'cash', paidAt: '2026-12-11T15:00:00.000Z', createdAt: '2026-12-11T15:00:00.000Z', sentExportId: null }], TODAY);
    expect(debtByStore(paid).size).toBe(0);
    expect(debtByStore([{ ...rows()[0], storeId: null }]).size).toBe(0);
  });
  it('texto del chip', () => {
    expect(debtChipText({ balance: 24_000_000, maxDaysOverdue: 9 })).toContain('vencido 9 d');
    expect(debtChipText({ balance: 5_000, maxDaysOverdue: 0 })).not.toContain('vencido');
  });
});

describe('reparto del abono (más viejo primero)', () => {
  const open = debtByStore(rows()).get('T1')!.open;
  it('cubre el más viejo y pasa el resto al siguiente, con enteros exactos', () => {
    expect(planStoreAbono(open, 120_001)).toEqual([{ creditId: 'c1', amount: 100_000 }, { creditId: 'c2', amount: 20_001 }]);
    expect(planStoreAbono(open, 30)).toEqual([{ creditId: 'c1', amount: 30 }]);
  });
  it('la suma de las partes es siempre igual al abono; el total exacto cubre todo', () => {
    for (const amount of [1, 99_999, 100_000, 100_001, 150_001, 220_000, 220_001]) {
      const parts = planStoreAbono(open, amount);
      expect(parts.reduce((s, p) => s + p.amount, 0)).toBe(amount);
      parts.forEach(p => expect(Number.isInteger(p.amount) && p.amount > 0).toBe(true));
    }
    expect(planStoreAbono(open, 220_001)).toHaveLength(3);
  });
  it('nunca supera lo adeudado ni acepta montos inválidos', () => {
    expect(() => planStoreAbono(open, 220_002)).toThrow(/mayor que lo que debe/);
    for (const bad of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) expect(() => planStoreAbono(open, bad)).toThrow();
    expect(() => planStoreAbono([], 10)).toThrow(/no tiene fiados/);
  });
  it('no muta las filas recibidas', () => {
    const copy = JSON.stringify(open);
    planStoreAbono(open, 150_000);
    expect(JSON.stringify(open)).toBe(copy);
  });
});

describe('payStoreDebt (reutiliza el registro de abonos de Fiados)', () => {
  /** Base falsa: aplica los abonos al saldo, como `registerCreditPayment`. */
  const fake = () => {
    const state = rows();
    const register = vi.fn(async (input: { creditId: string; amount: number }) => {
      const row = state.find(r => r.creditId === input.creditId)!;
      if (input.amount > row.balance) throw new Error('El abono no puede ser mayor que el saldo del fiado.');
      row.balance -= input.amount;
    });
    return { state, register, deps: { listCredits: async () => state.map(r => ({ ...r })), registerPayment: register } };
  };
  it('registra una parte por fiado, del más viejo al más nuevo', async () => {
    const { register, deps, state } = fake();
    const result = await payStoreDebt(deps, { storeId: 'T1', amount: 150_001 });
    expect(register.mock.calls.map(c => [c[0].creditId, c[0].amount])).toEqual([['c1', 100_000], ['c2', 50_001]]);
    expect(result.total).toBe(150_001);
    expect(state.find(r => r.creditId === 'c3')!.balance).toBe(70_000);
  });
  it('doble toque simultáneo = un solo abono', async () => {
    const { register, deps } = fake();
    const [a, b] = await Promise.all([
      payStoreDebt(deps, { storeId: 'T1', amount: 100_000 }), payStoreDebt(deps, { storeId: 'T1', amount: 100_000 }),
    ]);
    expect(a).toBe(b);
    expect(register).toHaveBeenCalledTimes(1);
  });
  it('repetirlo después de pagado no cobra de más: se planifica con el saldo actual', async () => {
    const { deps } = fake();
    await payStoreDebt(deps, { storeId: 'T1', amount: 220_001 });
    await expect(payStoreDebt(deps, { storeId: 'T1', amount: 220_001 })).rejects.toThrow(/no tiene fiados/);
  });
  it('si falla un pago intermedio avisa cuánto se guardó y el reintento no repite lo hecho', async () => {
    const { deps, register, state } = fake();
    register.mockImplementationOnce(async input => {
      state.find(r => r.creditId === input.creditId)!.balance -= input.amount;
    }).mockImplementationOnce(async () => { throw new Error('Disco lleno'); });
    await expect(payStoreDebt(deps, { storeId: 'T1', amount: 150_000 })).rejects.toThrow(/Se registró .* de .*Disco lleno/);
    // Reintento por lo que faltaba: el primer fiado ya está pagado y no se toca.
    register.mockClear();
    await payStoreDebt(deps, { storeId: 'T1', amount: 50_000 });
    expect(register.mock.calls.map(c => c[0].creditId)).toEqual(['c2']);
  });
  it('error en el primer pago: no queda nada a medias y se propaga el motivo', async () => {
    const { deps, register } = fake();
    register.mockRejectedValueOnce(new Error('El PC aún no admite fiado'));
    await expect(payStoreDebt(deps, { storeId: 'T1', amount: 10 })).rejects.toThrow('El PC aún no admite fiado');
  });
});
