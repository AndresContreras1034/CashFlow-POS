// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { PayrollDueNotice, PayrollLine, PayrollPreview, PayrollProfile, PayrollSettings } from '../../utils/payroll';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../../context/AppContext', () => ({ useSettings: () => ({ settings: { currency_decimals: 2 } }) }));
vi.mock('../../services/payroll.service', () => ({
  getPayrollDueNotice: vi.fn(), savePayrollCycle: vi.fn(), savePayrollAdvanceReserve: vi.fn(), savePayrollProfile: vi.fn(),
}));

import { getPayrollDueNotice, savePayrollAdvanceReserve, savePayrollCycle, savePayrollProfile } from '../../services/payroll.service';
import { PayrollCycleFields, PayrollDueBanner } from './PayrollCycle';
import { PayrollView, ProfileRow } from './Payroll';

setupDom();

const rules = (over: Partial<PayrollSettings> = {}): PayrollSettings => ({
  period_kind: 'biweekly', default_commission_bps: 150, proration_method: 'commercial', days_weekly: 7, days_biweekly: 15, days_monthly: 30,
  cycle_mode: 'calendar', cycle_days: null, cycle_anchor: null, cycle_pay_day: null, ...over,
});
const notice = (days_left: number): PayrollDueNotice => ({ pay_date: '2026-12-28', days_left, cycle_start: '2026-12-14', cycle_end: '2026-12-28', people_unsettled: 2 });

describe('ciclo de corte', () => {
  it('cada N días envía días y fecha de inicio como los espera el comando', async () => {
    vi.mocked(savePayrollCycle).mockResolvedValue(rules());
    const onSaved = vi.fn();
    const u = user();
    render(<PayrollCycleFields rules={rules()} onSaved={onSaved} />);
    await u.selectOptions(screen.getByLabelText('Ciclo de corte'), 'every_n_days');
    const days = screen.getByLabelText('Días del ciclo');
    await u.clear(days); await u.type(days, '10');
    await u.type(screen.getByLabelText('Fecha de inicio del ciclo'), '2026-12-01');
    await u.click(screen.getByRole('button', { name: 'Guardar ciclo' }));
    await waitFor(() => expect(savePayrollCycle).toHaveBeenCalledTimes(1));
    expect(savePayrollCycle).toHaveBeenCalledWith({ mode: 'every_n_days', days: 10, anchor: '2026-12-01', pay_day: null });
    expect(await screen.findByText(/Ciclo guardado/)).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('día de pago envía solo pay_day y calendario envía todo vacío', async () => {
    vi.mocked(savePayrollCycle).mockResolvedValue(rules());
    const u = user();
    render(<PayrollCycleFields rules={rules()} onSaved={vi.fn()} />);
    await u.selectOptions(screen.getByLabelText('Ciclo de corte'), 'pay_day');
    const day = screen.getByLabelText('Día de pago');
    await u.clear(day); await u.type(day, '28');
    await u.click(screen.getByRole('button', { name: 'Guardar ciclo' }));
    await waitFor(() => expect(savePayrollCycle).toHaveBeenLastCalledWith({ mode: 'pay_day', days: null, anchor: null, pay_day: 28 }));
    await screen.findByText(/Ciclo guardado/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar ciclo' })).toBeEnabled());
    await u.selectOptions(screen.getByLabelText('Ciclo de corte'), 'calendar');
    await u.click(screen.getByRole('button', { name: 'Guardar ciclo' }));
    await waitFor(() => expect(savePayrollCycle).toHaveBeenLastCalledWith({ mode: 'calendar', days: null, anchor: null, pay_day: null }));
  });

  it('valida como Rust: día de pago 29 y 0 días se rechazan sin llamar al comando, con mensaje visible', async () => {
    const u = user();
    render(<PayrollCycleFields rules={rules({ cycle_mode: 'pay_day', cycle_pay_day: 29 })} onSaved={vi.fn()} />);
    await u.click(screen.getByRole('button', { name: 'Guardar ciclo' }));
    expect(await screen.findByText(/entre 1 y 28/)).toBeInTheDocument();
    await u.selectOptions(screen.getByLabelText('Ciclo de corte'), 'every_n_days');
    const days = screen.getByLabelText('Días del ciclo');
    await u.clear(days); await u.type(days, '0');
    await u.click(screen.getByRole('button', { name: 'Guardar ciclo' }));
    expect(await screen.findByText(/entre 1 y 31/)).toBeInTheDocument();
    expect(savePayrollCycle).not.toHaveBeenCalled();
  });

  it('doble clic mientras guarda no duplica la llamada', async () => {
    let finish: (value: PayrollSettings) => void = () => undefined;
    vi.mocked(savePayrollCycle).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const u = user();
    render(<PayrollCycleFields rules={rules()} onSaved={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Guardar ciclo' });
    await u.dblClick(button);
    expect(screen.getByRole('button', { name: /Guardando/ })).toBeDisabled();
    finish(rules());
    await screen.findByText(/Ciclo guardado/);
    expect(savePayrollCycle).toHaveBeenCalledTimes(1);
  });
});

describe('aviso de pago próximo', () => {
  it.each([0, 3, 5])('aparece con %i días', async days => {
    vi.mocked(getPayrollDueNotice).mockResolvedValue(notice(days));
    render(<PayrollDueBanner refreshKey={0} />);
    expect(await screen.findByRole('status', { name: 'Aviso de pago próximo' })).toHaveTextContent('2 personas sin liquidar');
  });
  it('no aparece cuando el backend devuelve null (calendario o faltan más de 5 días)', async () => {
    vi.mocked(getPayrollDueNotice).mockResolvedValue(null);
    render(<PayrollDueBanner refreshKey={0} />);
    await waitFor(() => expect(getPayrollDueNotice).toHaveBeenCalled());
    expect(screen.queryByRole('status', { name: 'Aviso de pago próximo' })).toBeNull();
  });
});

const line = (over: Partial<PayrollLine> = {}): PayrollLine => ({
  worker_id: 'w1', name: 'Ana Pérez', role: 'Vendedor', is_active: true, configured: true,
  base_salary: 0, salary_period: 'monthly', proration_num: 1, proration_den: 1, proration_method: 'commercial', base_amount: 0,
  sales_count: 3, sales_total: 1_000_000, returns_total: 0, commission_base: 1_000_000, receives_commission: true,
  commission_bps: 1000, own_commission: true, commission_amount: 100_000, total_pay: 100_000, pending_workdays: 0,
  edit_adjustments_total: 0, edit_adjustments: [], credit_pending: 400_000, commission_on_credit: 40_000,
  advance_reserve_bps: 2500, advance_reserve: 25_000, net_to_pay_now: 75_000, formula: 'f', settlement: null, ...over,
});
const preview = (lines: PayrollLine[]): PayrollPreview => ({
  period_kind: 'biweekly', period_start: '2026-12-01', period_end: '2026-12-15', today: '2026-12-20', in_progress: false,
  currency_decimals: 2, default_commission_bps: 150, cycle_mode: 'calendar', overlap_warnings: [],
  proration: { method: 'commercial', weekly: 7, biweekly: 15, monthly: 30 }, unattributed_count: 0, unattributed_total: 0, lines,
});

describe('liquidación con fiado y reserva', () => {
  it('muestra lo que devuelve el backend: comisión sobre fiado, reserva y a pagar ahora', () => {
    render(<PayrollView preview={preview([line()])} notices={[]} />);
    expect(screen.getByText(/corresponde a fiado pendiente \(se paga sobre lo vendido; el negocio absorbe el fiado impago\)/)).toBeInTheDocument();
    expect(screen.getByText(/de la comisión, .*400.* corresponde/)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Reserva para anticipos' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'A pagar ahora' })).toBeInTheDocument();
    expect(screen.getByText('25 % del total')).toBeInTheDocument();
  });
  it('sin fiado no hay nota', () => {
    render(<PayrollView preview={preview([line({ commission_on_credit: 0 })])} notices={[]} />);
    expect(screen.queryByText(/corresponde a fiado pendiente/)).toBeNull();
  });
});

describe('reserva para anticipos por perfil', () => {
  const profile: PayrollProfile = {
    worker_id: 'w1', name: 'Ana Pérez', role: 'Vendedor', is_active: true, base_salary: 0, salary_period: 'monthly',
    receives_commission: true, commission_bps: null, advance_reserve_bps: 0,
  };
  const renderRow = (over: Partial<PayrollProfile> = {}) => render(
    <table><tbody><ProfileRow profile={{ ...profile, ...over }} decimals={2} defaultBps={150} onSaved={vi.fn()} /></tbody></table>,
  );

  it('convierte % a puntos básicos, guarda una sola vez con doble clic y da feedback', async () => {
    vi.mocked(savePayrollProfile).mockResolvedValue(profile);
    vi.mocked(savePayrollAdvanceReserve).mockResolvedValue(profile);
    const u = user();
    renderRow();
    const input = screen.getByLabelText('Porcentaje reservado para anticipos de Ana Pérez');
    await u.type(input, '12,5');
    await u.dblClick(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/Condiciones de Ana Pérez guardadas/)).toBeInTheDocument();
    expect(savePayrollAdvanceReserve).toHaveBeenCalledTimes(1);
    expect(savePayrollAdvanceReserve).toHaveBeenCalledWith('w1', 1250);
    expect(savePayrollProfile).toHaveBeenCalledTimes(1);
  });

  it('un porcentaje fuera de rango da error visible y no guarda nada', async () => {
    const u = user();
    renderRow();
    await u.type(screen.getByLabelText('Porcentaje reservado para anticipos de Ana Pérez'), '101');
    await u.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/entre 0 y 100/)).toBeInTheDocument();
    expect(savePayrollProfile).not.toHaveBeenCalled();
    expect(savePayrollAdvanceReserve).not.toHaveBeenCalled();
  });

  it('el valor guardado se muestra en %', () => {
    renderRow({ advance_reserve_bps: 2500 });
    expect(screen.getByLabelText('Porcentaje reservado para anticipos de Ana Pérez')).toHaveValue('25');
  });
});
