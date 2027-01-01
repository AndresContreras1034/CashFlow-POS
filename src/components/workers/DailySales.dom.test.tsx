// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import type { WorkdayExport } from '../../types/workforce';
import { FIXTURE_TODAY, MOCK_WORKER_PROFILES, SEED_HISTORY } from '../../utils/testing/workdayFixtures';
import { EMPTY_SYNC_STATE, workdayDate } from '../../utils/workdaySync';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../../context/AppContext', () => ({ useSettings: () => ({ settings: {} }) }));
vi.mock('./WorkdayRouteSummary', () => ({ WorkdayRouteSummary: () => null }));
vi.mock('../../services/purchases.service', () => ({ savePurchasePdf: vi.fn() }));
vi.mock('../../services/fieldTeam.service', () => ({ listRouteStores: vi.fn().mockResolvedValue([]), loadWorkdayDay: vi.fn() }));
vi.mock('../../services/workdayImport.service', () => ({ listWorkdayCash: vi.fn().mockResolvedValue([]) }));

import { loadWorkdayDay } from '../../services/fieldTeam.service';
import { listWorkdayCash } from '../../services/workdayImport.service';
import { DailySales } from './DailySales';

setupDom();

const base = SEED_HISTORY.find(item => item.sales.filter(sale => sale.status === 'completed').length >= 2)!;
const [first] = base.sales.filter(sale => sale.status === 'completed');
const day: WorkdayExport = { ...base, creditSales: [{ id: 'c1', saleId: first.id, storeName: 'T', date: workdayDate(base), amount: 3_000 }] };

const hero = () => document.querySelector('.sales-kpi--hero')!.textContent;
const rows = () => document.querySelectorAll('.invoice-browser tbody tr').length;

describe('DailySales con el buscador de facturas (ADM-08)', () => {
  it('buscar y filtrar facturas no cambia Vendido/Cobrado/Fiado ni la tarjeta de caja', async () => {
    vi.mocked(loadWorkdayDay).mockResolvedValue([day]);
    vi.mocked(listWorkdayCash).mockResolvedValueOnce([{
      device_id: 'm1', shift_id: 's1', worker_id: day.worker.id, worker_name: day.worker.name, workday: workdayDate(day),
      opening_amount: 0, closing_expected: 900, closing_counted: 900, difference: 0, notes: null,
    }]);
    const u = user();
    render(
      <DailySales
        workers={MOCK_WORKER_PROFILES} workdays={[day]} state={{ ...EMPTY_SYNC_STATE, today: FIXTURE_TODAY }}
        view={{ date: workdayDate(day), workerId: null }} onViewChange={vi.fn()} onGoToReception={vi.fn()}
      />,
    );
    await screen.findByText('Facturas');
    const all = rows();
    expect(all).toBeGreaterThanOrEqual(2);
    const before = { hero: hero(), cash: screen.getByRole('region', { name: 'Caja del día' }).textContent };
    expect(before.hero).toMatch(/Cobrado .* \+ Fiado/);

    await u.selectOptions(screen.getByLabelText('Forma de cobro'), 'credit');
    expect(rows()).toBe(1);
    await u.type(screen.getByLabelText('Buscar factura'), 'zzzz-no-existe');
    expect(rows()).toBe(0);
    expect(screen.getByText(/Ninguna factura coincide/)).toBeInTheDocument();

    expect(hero()).toBe(before.hero);
    expect(screen.getByRole('region', { name: 'Caja del día' }).textContent).toBe(before.cash);
    within(document.querySelector('.sales-kpi--hero') as HTMLElement).getByText(/Fiado/);
  });
  it('la distancia aproximada queda tras «Ver detalle técnico» (ADM-20)', async () => {
    vi.mocked(loadWorkdayDay).mockResolvedValue([day]);
    render(
      <DailySales
        workers={MOCK_WORKER_PROFILES} workdays={[day]} state={{ ...EMPTY_SYNC_STATE, today: FIXTURE_TODAY }}
        view={{ date: workdayDate(day), workerId: day.worker.id }} onViewChange={vi.fn()} onGoToReception={vi.fn()}
      />,
    );
    await screen.findByText('Facturas');
    const distance = screen.getByText(/Distancia aprox\./);
    const details = distance.closest('details')!;
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Ver detalle técnico')).toBeInTheDocument();
  });
});
