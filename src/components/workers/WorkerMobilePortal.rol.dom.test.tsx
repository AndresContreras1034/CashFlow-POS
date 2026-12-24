// @vitest-environment jsdom
// ROL-04: el rol de HOY decide qué ve la persona en Inicio; apagada o sin dayRoles = lo de siempre.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
const role = vi.hoisted(() => ({ value: 'seller' as 'seller' | 'deliverer' | 'both' | undefined }));
vi.mock('../../context/StoreAssignments', () => ({
  useStoreAssignments: () => ({ assignments: {}, stores: [], addStore: vi.fn(), updateStore: vi.fn(), setAssignments: vi.fn(), workers: [], setWorkers: vi.fn() }),
}));
vi.mock('../../context/AppContext', () => ({ useSettings: () => ({ settings: { business_name: 'Mundo' } }) }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listReports: vi.fn(async () => []), countReports: vi.fn(async () => 0), saveReports: vi.fn(),
  getPendingSummary: vi.fn(async () => ({ unconfirmed: [] })), listSales: vi.fn(async () => ({ data: [] })),
}));
vi.mock('../../utils/workerProfile', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/workerProfile')>()),
  getWorkerProfile: () => ({ id: 'w1', name: 'Vendedor Uno', role: 'Vendedor de ruta' }),
}));
vi.mock('./WorkerStoreLocationMap', () => ({ WorkerStoreLocationMap: () => null }));
vi.mock('./WorkerDayPanel', () => ({ WorkerDayPanel: () => null }));
vi.mock('./useToday', () => ({ useToday: () => ({ total: 0, count: 0 }) }));
vi.mock('./MobileBackupCard', () => ({ MobileBackupCard: () => null }));
vi.mock('./SyncDot', () => ({ SyncDot: () => null }));
vi.mock('../../hooks/useRouteOrder', () => ({ useRouteOrder: () => [] }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()), playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));
// El portal usa un rol simulado; el hook REAL se prueba en `informes/useTodayRole.dom.test.tsx`.
vi.mock('../informes/useTodayRole', () => ({ useTodayRole: () => role.value }));

import WorkerMobilePortal from './WorkerMobilePortal';

vi.setConfig({ testTimeout: 20000 });
setupDom();
beforeEach(() => { actAsAndroid(); });

const home = () => render(<MemoryRouter initialEntries={['/worker']}><WorkerMobilePortal /></MemoryRouter>);
const links = () => ({
  sale: screen.queryByRole('link', { name: '+ Nueva venta' }),
  deliveries: screen.queryByRole('link', { name: 'Mis entregas de hoy' }),
  visit: screen.queryByRole('link', { name: /Registrar visita/ }),
});

describe('Inicio según el rol de hoy', () => {
  it('seller: Nueva venta y Registrar visita; sin «Mis entregas de hoy»', async () => {
    role.value = 'seller';
    home();
    await screen.findByText(/Hola, Vendedor/);
    const { sale, deliveries, visit } = links();
    expect([!!sale, !!deliveries, !!visit]).toEqual([true, false, true]);
  });
  it('deliverer: Mis entregas de hoy; sin Nueva venta ni Registrar visita', async () => {
    role.value = 'deliverer';
    home();
    await screen.findByText(/Hola, Vendedor/);
    const { sale, deliveries, visit } = links();
    expect([!!sale, !!deliveries, !!visit]).toEqual([false, true, false]);
  });
  it('both: las dos cosas, sin ocultar Registrar visita', async () => {
    role.value = 'both';
    home();
    await screen.findByText(/Hola, Vendedor/);
    const { sale, deliveries, visit } = links();
    expect([!!sale, !!deliveries, !!visit]).toEqual([true, true, true]);
  });
  it('sin agenda (undefined): como vendedor de siempre', async () => {
    role.value = undefined;
    home();
    await screen.findByText(/Hola, Vendedor/);
    const { sale, deliveries, visit } = links();
    expect([!!sale, !!deliveries, !!visit]).toEqual([true, false, true]);
  });
});
