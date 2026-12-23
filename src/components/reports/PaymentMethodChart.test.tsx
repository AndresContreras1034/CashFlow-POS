import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PaymentMethodStat } from '../../types/reports';
import { PaymentMethodChart } from './PaymentMethodChart';

const stat = (over: Partial<PaymentMethodStat>): PaymentMethodStat => ({
  method: 'cash', tickets: 1, amount: 100_000, share_bps: 5_000, ...over,
});
const zero = (method: PaymentMethodStat['method']) => stat({ method, amount: 0, tickets: 0, share_bps: 0 });
const render = (data: PaymentMethodStat[]) =>
  renderToStaticMarkup(<PaymentMethodChart currency="COP" decimals={2} data={data} />);
const rows = (html: string) => (html.match(/class="reports-payment-row/g) ?? []).length;

describe('PaymentMethodChart', () => {
  it('shows «Pagado (sin método)» as its own row, apart from declared cash', () => {
    const html = render([
      stat({ method: 'cash' }),
      zero('card'),
      zero('transfer'),
      stat({ method: 'cash', unspecified: true }),
    ]);
    expect(rows(html)).toBe(4);
    expect(html).toContain('Efectivo');
    expect(html).toContain('Pagado (sin método)');
    expect(html).toContain('reports-payment-row--unspecified');
    expect(html).toContain('aria-label="Pagado (sin método): ');
  });

  it('keeps the three classic rows when there is nothing without method (old reports)', () => {
    const html = render([stat({ method: 'cash' }), zero('card'), zero('transfer')]);
    expect(rows(html)).toBe(3);
    expect(html).not.toContain('Pagado (sin método)');
    expect(html).not.toContain('reports-payment-row--unspecified');
  });

  it('shows the empty message with no data', () => {
    expect(render([])).toContain('Sin pagos en este rango.');
  });
});
