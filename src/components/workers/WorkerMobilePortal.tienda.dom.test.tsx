// @vitest-environment jsdom
// TIENDA-01: «Crear y asignar a mi ruta» pide teléfono (obligatorio) y datos opcionales; un doble toque crea una sola tienda.
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));
const addStore = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../context/StoreAssignments', () => ({
  useStoreAssignments: () => ({ assignments: {}, stores: [], addStore, updateStore: vi.fn(), setAssignments: vi.fn(), workers: [], setWorkers: vi.fn() }),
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
vi.mock('./WorkerStoreLocationMap', () => ({
  WorkerStoreLocationMap: ({ onLocationSelect }: { onLocationSelect?: (c: [number, number]) => void }) => (
    <button type="button" onClick={() => onLocationSelect?.([4.6, -74.1])}>Marcar ubicación</button>
  ),
}));
vi.mock('./WorkerDayPanel', () => ({ WorkerDayPanel: () => null }));
vi.mock('./useToday', () => ({ useToday: () => ({}) }));
vi.mock('./MobileBackupCard', () => ({ MobileBackupCard: () => null }));
vi.mock('./SyncDot', () => ({ SyncDot: () => null }));
vi.mock('../informes/InformesTabs', () => ({ InformesTabs: () => null, parseInformesSection: () => 'visita' }));
vi.mock('../informes/useAgendaRole', () => ({ useAgendaRole: () => 'seller' }));
vi.mock('../../hooks/useRouteOrder', () => ({ useRouteOrder: () => [] }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()), playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));

import WorkerMobilePortal from './WorkerMobilePortal';

// El portal completo es pesado en jsdom: con la maquina cargada 5 s no alcanzan (fallo por tiempo, no por logica).
vi.setConfig({ testTimeout: 20000 });

setupDom();
beforeEach(() => { actAsAndroid(); addStore.mockClear(); });

async function openForm() {
  render(<MemoryRouter initialEntries={['/worker-report?s=visita']}><WorkerMobilePortal /></MemoryRouter>);
  const u = user();
  await u.click(await screen.findByRole('button', { name: '+ Crear tienda' }));
  return u;
}
async function fill(u: ReturnType<typeof user>, phone: string) {
  await u.type(screen.getByLabelText('Nombre'), 'Tienda Nueva');
  await u.type(screen.getByLabelText('Dirección'), 'Calle 5 # 3-2');
  if (phone) await u.type(screen.getByLabelText(/Teléfono del cliente/), phone);
  await u.click(screen.getByRole('button', { name: 'Marcar ubicación' }));
}
const create = () => screen.getByRole('button', { name: 'Crear y asignar a mi ruta' });

describe('crear tienda desde el celular', () => {
  it('sin teléfono es rechazada con mensaje y no se crea nada', async () => {
    const u = await openForm();
    await fill(u, '');
    await u.click(create());
    expect(await screen.findByText(/Escribe el teléfono del cliente/)).toBeInTheDocument();
    expect(addStore).not.toHaveBeenCalled();
  });

  it('con un teléfono inválido es rechazada', async () => {
    const u = await openForm();
    await fill(u, '12345');
    await u.click(create());
    expect(await screen.findByText(/El número no es válido/)).toBeInTheDocument();
    expect(addStore).not.toHaveBeenCalled();
  });

  it('con teléfono y datos opcionales guarda la tienda con todos los campos y el teléfono normalizado', async () => {
    const u = await openForm();
    await fill(u, '(314) 280-2480');
    await u.type(screen.getByLabelText(/Nombre del contacto/), 'Rosa');
    await u.type(screen.getByLabelText(/Barrio o punto/), 'Frente al parque');
    await u.selectOptions(screen.getByLabelText(/Tipo de negocio/), 'Panadería');
    await u.click(create());
    await waitFor(() => expect(addStore).toHaveBeenCalledTimes(1));
    expect(addStore).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Tienda Nueva', address: 'Calle 5 # 3-2', phone: '+573142802480',
      contactName: 'Rosa', neighborhood: 'Frente al parque', businessType: 'Panadería',
    }), 'w1');
  });

  it('sin opcionales no manda campos vacíos y el doble toque crea una sola tienda', async () => {
    const u = await openForm();
    await fill(u, '+57 314 280 2480');
    await Promise.all([u.click(create()), u.click(create())]);
    await waitFor(() => expect(addStore).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(addStore).toHaveBeenCalledTimes(1);
    const store = (addStore.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(store.phone).toBe('+573142802480');
    expect('contactName' in store || 'neighborhood' in store || 'businessType' in store).toBe(false);
  });
});
