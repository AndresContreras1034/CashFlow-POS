import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FiadosView, PaymentForm, filterCredits } from './Fiados';
import { buildCreditRows, type CreditPaymentRecord, type CreditRow } from '../../utils/credits';
import type { SaleDetail } from '../../types';

const sale = (id: number, creditId: string, amount: number, due: string | null, store = 'T1'): SaleDetail => ({
  id, store_id: store, status: 'completed', created_at: '2026-12-20T15:00:00.000Z', items: [], payments: [], item_names: [],
  credit: { id: creditId, amount, due_date: due, note: null },
} as unknown as SaleDetail);
const payment: CreditPaymentRecord = {
  id: 'p1', creditId: 'c1', saleId: 1, workerId: 'w', amount: 100_000, method: 'cash', paidAt: '2026-12-21T15:00:00.000Z',
  note: 'en tienda', createdAt: '2026-12-21T15:00:00.000Z', sentExportId: null,
};
const rows: CreditRow[] = buildCreditRows(
  [sale(1, 'c1', 500_000, '2026-12-30'), sale(2, 'c2', 200_000, '2026-12-01', 'T2'), sale(3, 'c3', 50_000, null)],
  [payment, { ...payment, id: 'p9', creditId: 'c3', saleId: 3, amount: 50_000 }], '2026-12-22',
);
const view = (overrides: Partial<Parameters<typeof FiadosView>[0]> = {}) => renderToString(
  <FiadosView
    rows={rows} storeName={id => (id === 'T1' ? 'La Esquina' : 'El Faro')} canPay today="2026-12-22" filter="open"
    onFilter={vi.fn()} openId={null} onOpen={vi.fn()} onPay={vi.fn()} {...overrides}
  />,
);

describe('panel Fiados', () => {
  it('lista por tienda con saldo, vencimiento y estado; separado de Deudas', () => {
    const html = view();
    expect(html).toContain('La Esquina');
    expect(html).toContain('El Faro');
    expect(html).toContain('Vencido');
    expect(html).toContain('Al día');
    expect(html).toContain('vence 30/12/2026');
    expect(html).not.toContain('Deudas');
    expect(html).not.toContain('El PC aún no admite fiado');
  });
  it('filtros: con saldo oculta los pagados; pagados los muestra', () => {
    expect(filterCredits(rows, 'open').map(r => r.creditId).sort()).toEqual(['c1', 'c2']);
    expect(filterCredits(rows, 'paid').map(r => r.creditId)).toEqual(['c3']);
    expect(filterCredits(rows, 'overdue').map(r => r.creditId)).toEqual(['c2']);
    expect(filterCredits(rows, 'all')).toHaveLength(3);
  });
  it('el detalle muestra los abonos y el formulario con «Registrar abono»', () => {
    const html = view({ openId: 'c1' });
    expect(html).toContain('en tienda');
    expect(html).toContain('Pendiente de envío');
    expect(html).toContain('Registrar abono');
    expect(html).toContain('action-btn');
  });
  it('sin la capacidad fiados: aviso y NO ofrece abonar', () => {
    const html = view({ canPay: false, openId: 'c1' });
    expect(html).toContain('El PC aún no admite fiado');
    expect(html).not.toContain('Registrar abono');
  });
  it('un fiado pagado no ofrece abonar', () => {
    const html = view({ filter: 'paid', openId: 'c3' });
    expect(html).not.toContain('Registrar abono');
    expect(html).toContain('Pagado');
  });
  it('sin fiados: estado vacío', () => {
    expect(view({ rows: [] })).toContain('No hay fiados aquí');
  });
  it('el formulario trae la fecha de hoy limitada entre el fiado y hoy', () => {
    const html = renderToString(<PaymentForm row={rows.find(r => r.creditId === 'c1')!} today="2026-12-22" onPay={vi.fn()} />);
    expect(html).toContain('value="2026-12-22"');
    expect(html).toContain('min="2026-12-20"');
    expect(html).toContain('max="2026-12-22"');
  });
});

describe('búsqueda de tienda en Fiados', () => {
  it('muestra el buscador cuando hay fiados', () => {
    expect(view()).toContain('aria-label="Buscar tienda, teléfono o barrio"');
  });
  it('sin fiados no muestra buscador', () => {
    expect(view({ rows: [] })).not.toContain('aria-label="Buscar tienda, teléfono o barrio"');
  });
});
