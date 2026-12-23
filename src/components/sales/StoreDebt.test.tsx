import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StoreDebtChip, StoreDebtPanelView } from './StoreDebt';
import { buildCreditRows } from '../../utils/credits';
import { debtByStore } from '../../utils/storeDebt';
import type { SaleDetail } from '../../types';

const sale = (id: number, creditId: string, amount: number, due: string): SaleDetail => ({
  id, store_id: 'T1', status: 'completed', created_at: '2026-12-10T15:00:00.000Z', items: [], payments: [], item_names: [],
  credit: { id: creditId, amount, due_date: due, note: null },
} as unknown as SaleDetail);
const debt = debtByStore(buildCreditRows([sale(1, 'c1', 24_000_000, '2026-12-14'), sale(2, 'c2', 100_000, '2026-12-30')], [], '2026-12-23')).get('T1')!;

describe('deuda del negocio en pantalla', () => {
  it('chip con deuda y días vencidos', () => {
    const html = renderToString(<StoreDebtChip debt={debt} />);
    expect(html).toContain('Debe');
    expect(html).toContain('vencido 9 d');
    expect(html).toContain('store-debt-chip--overdue');
  });
  it('botón «Cobrar abono» y, abierto, el formulario con «Registrar abono»', () => {
    const closed = renderToString(<StoreDebtPanelView debt={debt} open={false} onToggle={vi.fn()} canPay today="2026-12-23" onPay={vi.fn()} />);
    expect(closed).toContain('Cobrar abono');
    expect(closed).not.toContain('Registrar abono');
    const open = renderToString(<StoreDebtPanelView debt={debt} open onToggle={vi.fn()} canPay today="2026-12-23" onPay={vi.fn()} />);
    expect(open).toContain('Registrar abono');
    expect(open).toContain('fiado más viejo primero');
  });
  it('sin capacidad fiados: aviso y sin botón', () => {
    const html = renderToString(<StoreDebtPanelView debt={debt} open={false} onToggle={vi.fn()} canPay={false} today="2026-12-23" onPay={vi.fn()} />);
    expect(html).toContain('El PC aún no admite fiado');
    expect(html).not.toContain('Cobrar abono');
  });
});
