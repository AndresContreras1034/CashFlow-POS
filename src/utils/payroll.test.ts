import { describe, expect, it } from 'vitest';
import {
  bpsToPercentText, closeWarnings, parsePercentToBps, payrollCsv, payrollCsvReport, payrollNotices, payrollPeriodLabel, settlementsCsv,
  type PayrollLine, type PayrollPreview, type Settlement,
} from './payroll';

const line = (over: Partial<PayrollLine> = {}): PayrollLine => ({
  worker_id: 'w1', name: 'Ana Pérez', role: 'Vendedor de ruta', is_active: true, configured: true,
  base_salary: 150_000_000, salary_period: 'monthly', proration_num: 1, proration_den: 1, proration_method: 'commercial', base_amount: 150_000_000,
  sales_count: 3, sales_total: 123_456_700, returns_total: 0, commission_base: 123_456_700, receives_commission: true,
  commission_bps: 150, own_commission: false, commission_amount: 1_851_900, total_pay: 151_851_900, pending_workdays: 0,
  edit_adjustments_total: 0, edit_adjustments: [], credit_pending: 0,
  commission_on_credit: 0, advance_reserve_bps: 0, advance_reserve: 0, net_to_pay_now: 151_851_900,
  formula: 'Sueldo base ...', settlement: null, ...over,
});

const preview = (lines: PayrollLine[], over: Partial<PayrollPreview> = {}): PayrollPreview => ({
  period_kind: 'monthly', period_start: '2026-11-01', period_end: '2026-11-30', today: '2026-12-02', in_progress: false,
  currency_decimals: 0, default_commission_bps: 150, cycle_mode: 'calendar', overlap_warnings: [], proration: { method: 'commercial', weekly: 7, biweekly: 15, monthly: 30 },
  unattributed_count: 0, unattributed_total: 0, lines, ...over,
});

describe('porcentajes', () => {
  it('convierte texto a puntos básicos sin flotantes', () => {
    expect(parsePercentToBps('1,5')).toBe(150);
    expect(parsePercentToBps('1.5')).toBe(150);
    expect(parsePercentToBps(' 1,25 % ')).toBe(125);
    expect(parsePercentToBps('0')).toBe(0);
    expect(parsePercentToBps('100')).toBe(10_000);
    expect(parsePercentToBps('0,07')).toBe(7);
    // 1,15 * 100 en flotante daría 114,99999…: aquí es exacto.
    expect(parsePercentToBps('1,15')).toBe(115);
  });

  it('rechaza lo que no es un porcentaje de 0 a 100', () => {
    for (const bad of ['', 'abc', '-1', '100,01', '101', '1,234', '1,', ',5', '1,5,5']) expect(parsePercentToBps(bad)).toBeNull();
  });

  it('muestra los puntos básicos como porcentaje', () => {
    expect(bpsToPercentText(150)).toBe('1,5');
    expect(bpsToPercentText(125)).toBe('1,25');
    expect(bpsToPercentText(200)).toBe('2');
    expect(bpsToPercentText(5)).toBe('0,05');
    expect(bpsToPercentText(0)).toBe('0');
    expect(bpsToPercentText(10_000)).toBe('100');
  });
});

describe('avisos de datos parciales', () => {
  it('un período cerrado y completo no avisa de nada parcial', () => {
    const notices = payrollNotices(preview([line()]), {});
    expect(notices.some(text => /por importar|por resolver|en curso/.test(text))).toBe(false);
  });

  it('un período en curso no parece final', () => {
    expect(payrollNotices(preview([line()], { in_progress: true }), {})[0]).toContain('sigue en curso');
  });

  it('avisa de jornadas por resolver y por importar, por persona', () => {
    const notices = payrollNotices(preview([line({ pending_workdays: 2 })]), { w1: ['2026-11-03', '2026-11-04'] });
    expect(notices.some(text => text.includes('Ana Pérez: 2 jornadas tienen ventas por resolver'))).toBe(true);
    expect(notices.some(text => text.includes('faltan 2 jornadas por importar (03/11, 04/11)'))).toBe(true);
  });

  it('una liquidación ya cerrada no vuelve a avisar de lo que pasó antes', () => {
    const closed = line({ pending_workdays: 1, settlement: { id: 1 } as Settlement });
    expect(payrollNotices(preview([closed]), { w1: ['2026-11-03'] })).toEqual([]);
  });

  it('ya no dice que las devoluciones faltan por descontar', () => {
    expect(payrollNotices(preview([line()]), {}).some(text => text.includes('devoluciones'))).toBe(false);
  });

  it('avisa con la cifra de las ventas sin trabajador asignado', () => {
    const notices = payrollNotices(preview([line()], { unattributed_count: 3, unattributed_total: 4_500_000 }), {});
    expect(notices.some(text => text.includes('3 ventas') && text.includes('no tienen trabajador asignado') && text.includes('45.000'))).toBe(true);
    expect(payrollNotices(preview([line()], { unattributed_count: 1, unattributed_total: 100 }), {})[0]).toContain('1 venta ');
  });
});

describe('exportación', () => {
  it('el CSV usa «;», BOM, importes de la moneda y marca la cifra parcial', () => {
    const data = preview([line(), line({ worker_id: 'w2', name: 'Luis', sales_count: 0, sales_total: 0, commission_base: 0, commission_amount: 0, base_amount: 0, total_pay: 0, configured: false })]);
    const notices = ['Aviso de prueba'];
    const csv = payrollCsv(data, notices);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const rows = csv.split('\r\n');
    expect(rows[0]).toContain('Persona;Cargo;Sueldo base configurado');
    // Pesos sin decimales: 1.851.900 centésimas → 18519.
    expect(rows[1]).toContain(';1500000;');
    expect(rows[1]).toContain(';18519;');
    expect(rows[1]).toContain(';1518519;');
    expect(rows[1]).toContain(';1,5;');
    expect(rows[2]).toContain('Sin sueldo ni comisión configurados');
    expect(rows[3]).toMatch(/^Total;/);
    expect(rows[3]).toContain(';Parcial');
    expect(csv).toContain('Aviso;Aviso de prueba');
    expect(payrollCsvReport(data, []).filename).toBe('pago-personal-2026-11-01-al-2026-11-30.csv');
  });

  it('con dos decimales exporta con coma decimal', () => {
    const data = preview([line({ total_pay: 12_345 })], { currency_decimals: 2 });
    expect(payrollCsv(data, [])).toContain(';123,45;');
  });

  it('neutraliza fórmulas en nombres', () => {
    const csv = payrollCsv(preview([line({ name: '=HYPERLINK("x")' })]), []);
    expect(csv).toContain("'=HYPERLINK");
  });

  it('el historial incluye fórmula, pago y nota', () => {
    const item = {
      id: 1, worker_name: 'Ana', period_start: '2026-11-01', period_end: '2026-11-30', currency_decimals: 0, base_amount: 150_000_000,
      sales_count: 2, sales_total: 1_000_000, returns_total: 0, receives_commission: true, commission_bps: 150, commission_amount: 15_000,
      total_pay: 150_015_000, closed_at: '2026-12-01 09:00', paid_on: '2026-12-02', paid_note: 'Transferencia', formula: 'F',
    } as Settlement;
    const csv = settlementsCsv([item]);
    expect(csv).toContain('Ana;2026-11-01;2026-11-30;1500000;2;10000;0;1,5;150;1500150;');
    expect(csv).toContain('2026-12-02;Transferencia;F');
  });

  it('etiqueta el período con día/mes/año', () => {
    expect(payrollPeriodLabel('2025-12-29', '2026-01-04')).toBe('29/12/2025 al 04/01/2026');
  });

  it('el CSV y los avisos llevan los ajustes por edición con su referencia', () => {
    const adjusted = line({
      edit_adjustments_total: -601_998,
      credit_pending: 300_000,
      edit_adjustments: [
        { id: 1, sale_id: 12, invoice: 'F-118', edit_id: 'e1', revision: 2, delta: -601_998, applied_on: '2026-11-03', counted: true },
        { id: 2, sale_id: 13, invoice: 'F-119', edit_id: 'e9', revision: 1, delta: 500_000, applied_on: '2026-11-04', counted: false },
      ],
    });
    const data = preview([adjusted]);
    const notices = payrollNotices(data, {});
    expect(notices.some(text => text.includes('1 ajuste no cuenta porque la venta fue anulada'))).toBe(true);
    const csv = payrollCsv(data, notices);
    const rows = csv.split('\r\n');
    expect(rows[0]).toContain(';Ajustes de períodos liquidados;Fiado pendiente (informativo);Reserva para anticipos;A pagar ahora');
    expect(rows[1]).toContain(';-6020;3000;');
    expect(csv).toContain('Ajuste por edición: F-118 (venta #12), edición e1 rev. 2, registrada 2026-11-03: -6020');
    expect(csv).toContain('F-119 (venta #13), edición e9 rev. 1, registrada 2026-11-04: +5000 (venta anulada: no cuenta)');
  });

  it('avisa cuando los ajustes dejarían la base bajo cero y cuando no hay comisión', () => {
    const over = line({ sales_total: 100, returns_total: 0, edit_adjustments_total: -500, edit_adjustments: [
      { id: 1, sale_id: 1, invoice: null, edit_id: 'e', revision: 1, delta: -500, applied_on: '2026-11-03', counted: true },
    ] });
    expect(payrollNotices(preview([over]), {}).some(text => text.includes('por debajo de 0'))).toBe(true);
    const none = line({ receives_commission: false, edit_adjustments: [
      { id: 1, sale_id: 1, invoice: null, edit_id: 'e', revision: 1, delta: 5, applied_on: '2026-11-03', counted: true },
    ] });
    expect(payrollNotices(preview([none]), {}).some(text => text.includes('no recibe comisión'))).toBe(true);
  });
});

describe('avisos antes de cerrar la liquidación', () => {
  const cashRow = (difference: number) => ({
    device_id: 'm1', shift_id: `s${difference}`, worker_id: 'w1', worker_name: 'Ana Pérez', workday: '2026-11-03',
    opening_amount: 0, closing_expected: 1_000, closing_counted: 1_000 + difference, difference, notes: null,
  });

  it('sin nada pendiente y con la caja cuadrada no advierte', () => {
    expect(closeWarnings({ openEdits: 0, pendingReturnReports: 0, cash: [cashRow(0)] })).toEqual([]);
    expect(closeWarnings({ openEdits: 0, pendingReturnReports: 0, cash: [] })).toEqual([]);
  });

  it('avisa de ediciones abiertas, informes por validar y faltante de caja, cada uno por separado', () => {
    const warnings = closeWarnings({ openEdits: 2, pendingReturnReports: 1, cash: [cashRow(-480_000)] });
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('2 ediciones de ventas abiertas');
    expect(warnings[1]).toContain('1 informe de devolución por validar');
    expect(warnings[2]).toContain('Caja: 1 turno no cuadra');
    expect(warnings[2]).toContain('faltan');
  });

  it('singular y plural de las ediciones', () => {
    expect(closeWarnings({ openEdits: 1, pendingReturnReports: 0, cash: [] })[0]).toContain('1 edición de venta abierta');
  });

  it('si no pudo consultar algo, lo dice en vez de darlo por bueno', () => {
    const warnings = closeWarnings({ openEdits: null, pendingReturnReports: null, cash: null });
    expect(warnings).toHaveLength(3);
    expect(warnings.every(text => text.startsWith('No se pudo comprobar'))).toBe(true);
  });
});
