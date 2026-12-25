import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PayrollLine, PayrollPreview } from '../../utils/payroll';
import { PayrollView } from './Payroll';

const line = (over: Partial<PayrollLine> = {}): PayrollLine => ({
  worker_id: 'w1', name: 'Ana Pérez', role: 'Vendedor de ruta', is_active: true, configured: true,
  base_salary: 75_000_000, salary_period: 'monthly', proration_num: 15, proration_den: 30, proration_method: 'commercial', base_amount: 75_000_000,
  sales_count: 3, sales_total: 100_000_000, returns_total: 0, commission_base: 100_000_000, receives_commission: true,
  commission_bps: 150, own_commission: false, commission_amount: 1_500_000, total_pay: 76_500_000, pending_workdays: 0,
  edit_adjustments_total: 0, edit_adjustments: [], credit_pending: 0, commission_on_credit: 0, advance_reserve_bps: 0, advance_reserve: 0, net_to_pay_now: 76_500_000,
  formula: 'f', settlement: null, ...over,
});
const preview = (lines: PayrollLine[]): PayrollPreview => ({
  period_kind: 'biweekly', period_start: '2026-11-01', period_end: '2026-11-15', today: '2026-11-20', in_progress: false,
  currency_decimals: 0, default_commission_bps: 150, cycle_mode: 'calendar', overlap_warnings: [], proration: { method: 'commercial', weekly: 7, biweekly: 15, monthly: 30 },
  unattributed_count: 0, unattributed_total: 0, lines,
});

describe('pestaña Pago al personal', () => {
  it('sin personas dice la verdad y no pinta una tabla de ceros', () => {
    const html = renderToString(<PayrollView preview={preview([])} notices={[]} />);
    expect(html).toContain('Sin personas en el equipo');
    expect(html).not.toContain('<table');
  });

  it('muestra por persona sueldo, ventas, %, comisión y total, y el total del período', () => {
    const html = renderToString(<PayrollView preview={preview([line()])} notices={[]} />);
    expect(html).toContain('Ana Pérez');
    expect(html).toContain('15/30 del sueldo');
    expect(html).toContain('1,5 % (general)');
    expect(html).toContain('Total a pagar');
    expect(html).toContain('Final');
  });

  it('con avisos marca la cifra como parcial', () => {
    const html = renderToString(<PayrollView preview={preview([line({ pending_workdays: 1 })])} notices={['Ana Pérez: faltan 1 jornada por importar']} />);
    expect(html).toContain('payroll-notices');
    expect(html).toContain('Parcial');
    expect(html).toContain('payroll-row--warn');
  });

  it('una persona sin configurar se ve apagada y sin total inventado', () => {
    const html = renderToString(<PayrollView preview={preview([line({ configured: false, receives_commission: false, base_amount: 0, commission_amount: 0, total_pay: 0 })])} notices={[]} />);
    expect(html).toContain('Sin sueldo ni comisión configurados');
    expect(html).toContain('No recibe');
  });

  it('muestra el ajuste por edición con su venta y edición de referencia, y el fiado pendiente informativo', () => {
    const adjusted = line({
      edit_adjustments_total: -601_998,
      credit_pending: 500_000,
      edit_adjustments: [
        { id: 1, sale_id: 12, invoice: 'F-118', edit_id: 'e5b0c3a1-2222', revision: 2, delta: -601_998, applied_on: '2026-11-03', counted: true },
        { id: 1, kind: 'return_void', return_id: 7, sale_id: 14, invoice: 'F-120', edit_id: '', revision: 0, delta: 300, applied_on: '2026-11-03', counted: true },
        { id: 2, sale_id: 13, invoice: null, edit_id: 'zzz', revision: 1, delta: 100, applied_on: '2026-11-03', counted: false },
      ],
    });
    const html = renderToString(<PayrollView preview={preview([adjusted])} notices={[]} />);
    expect(html).toContain('Ajustes de períodos liquidados');
    expect(html).toContain('F-118');
    expect(html).toContain('edición e5b0c3a1 rev. 2');
    expect(html).toContain('F-120 · devolución #7 anulada');
    expect(html).toContain('venta anulada, no cuenta');
    expect(html).toContain('de lo cual fiado pendiente');
    const calm = renderToString(<PayrollView preview={preview([line()])} notices={[]} />);
    expect(calm).not.toContain('fiado pendiente');
  });
});
