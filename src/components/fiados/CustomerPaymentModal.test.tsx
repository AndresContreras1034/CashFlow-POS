import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.mock('../../services/fiados.service', () => ({
  previewCustomerFiadoPayment: vi.fn(),
  registerCustomerFiadoPayment: vi.fn(),
}));

import { allocationText, CustomerPaymentModal } from './CustomerPaymentModal';

describe('ADM-09 · abono por cliente', () => {
  it('explica que se paga al fiado más viejo y no deja registrar sin ver el reparto', () => {
    const html = renderToStaticMarkup(
      <CustomerPaymentModal customerId={1} customerName="Tienda Sol" balance={100000} decimals={0} onClose={() => undefined} onApplied={() => undefined} />,
    );
    expect(html).toContain('Abono de Tienda Sol');
    expect(html).toContain('fiado más viejo primero');
    expect(html).toContain('Ver reparto');
    expect(html).toMatch(/<button[^>]*disabled[^>]*><span>Registrar abono<\/span><\/button>/);
  });

  it('cada línea del reparto dice si saldó el fiado o cuánto queda', () => {
    const base = { fiado_id: 3, credit_date: '2026-12-05', balance_before: 50000, applied: 50000, balance_after: 0, payment_id: null };
    expect(allocationText(base)).toContain('se salda');
    expect(allocationText({ ...base, applied: 40001, balance_after: 9999 })).toContain('queda en');
  });
});
