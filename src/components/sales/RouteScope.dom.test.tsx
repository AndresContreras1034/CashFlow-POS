// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom } from '../../test/dom';
import type { RouteStore } from '../../utils/routeStores';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
const agendaMock = vi.hoisted(() => ({ weeks: {} as Record<string, { id: string; kind: string; storeId: string; position: number }[]> | null }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listSales: vi.fn(),
  listReports: vi.fn(),
  listCredits: vi.fn(),
  getAgenda: vi.fn(async () => (agendaMock.weeks ? { agenda: { weeks: agendaMock.weeks } } : null)),
}));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()),
  playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));

import { listCredits, listReports, listSales } from '../../services/mobileApp.service';
import { StorePicker } from './StorePicker';

setupDom();

const store = (id: string, name: string): RouteStore => ({ id, name, address: `Calle ${id}`, municipality: 'Cali', coordinates: [0, 0] });
const stores = [store('A', 'Tienda Ana'), store('B', 'Tienda Beto'), store('C', 'Tienda Carla'), store('D', 'Tienda Dora')];
const visit = (storeId: string, position: number) => ({ id: `v-${storeId}`, kind: 'visit', storeId, position });
// 2026-12-21 = lunes (1), 2026-12-22 = martes (2). Mediodía en Colombia = 17:00 UTC.
const MONDAY = '2026-12-21T17:00:00Z';
const TUESDAY = '2026-12-22T17:00:00Z';

beforeEach(() => {
  actAsAndroid();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(MONDAY));
  agendaMock.weeks = {
    '1': [visit('B', 2), visit('A', 1)],
    '2': [visit('C', 1), visit('D', 2)],
  };
  vi.mocked(listSales).mockResolvedValue({ data: [], total_pages: 1 } as never);
  vi.mocked(listReports).mockResolvedValue([]);
  vi.mocked(listCredits).mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

const mount = () => render(<StorePicker stores={stores} workerId="w1" onSelect={vi.fn()} />);
const names = () => screen.getAllByRole('listitem').map(li => within(li).getByText(/^Tienda/).textContent);

describe('«Hoy / Todas» en el selector de tienda', () => {
  it('lunes y martes muestran tiendas distintas, en el orden de la ruta', async () => {
    const monday = mount();
    await screen.findByText('Ruta de hoy: 2 tiendas');
    expect(names()).toEqual(['Tienda Ana', 'Tienda Beto']); // position 1 = A, 2 = B
    monday.unmount();

    vi.setSystemTime(new Date(TUESDAY));
    mount();
    await screen.findByText('Ruta de hoy: 2 tiendas');
    expect(names()).toEqual(['Tienda Carla', 'Tienda Dora']);
  });

  it('«Todas» muestra todas con la ruta de hoy primero y «Hoy» vuelve a filtrar', async () => {
    mount();
    await screen.findByText('Ruta de hoy: 2 tiendas');
    const today = screen.getByRole('button', { name: 'Hoy (2)' });
    const all = screen.getByRole('button', { name: 'Todas (4)' });
    expect(today).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(all);
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(today).toHaveAttribute('aria-pressed', 'false');
    expect(names()).toEqual(['Tienda Ana', 'Tienda Beto', 'Tienda Carla', 'Tienda Dora']);
    expect(screen.getByText('Todas tus tiendas: 4')).toBeInTheDocument();
    fireEvent.click(today);
    expect(names()).toEqual(['Tienda Ana', 'Tienda Beto']);
  });

  it('una tienda de hoy ya visitada se marca «Atendida» igual que siempre', async () => {
    vi.mocked(listSales).mockResolvedValue({ data: [{ store_id: 'A', created_at: new Date().toISOString() }], total_pages: 1 } as never);
    mount();
    await screen.findByText('1 atendidas hoy', { exact: false });
    const first = screen.getAllByRole('listitem').find(li => li.textContent?.includes('Tienda Ana'))!;
    expect(within(first).getByText('Atendida')).toBeInTheDocument();
    expect(screen.queryByText('Tienda Carla')).not.toBeInTheDocument();
  });

  it('sin tiendas hoy (domingo) cae en «Todas» con aviso y sin conmutador', async () => {
    vi.setSystemTime(new Date('2026-12-27T17:00:00Z')); // domingo = 7, sin visitas
    mount();
    expect(await screen.findByText('No tienes tiendas asignadas para hoy')).toBeInTheDocument();
    expect(names()).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /^Hoy/ })).not.toBeInTheDocument();
  });

  it('sin agenda también cae en «Todas» con aviso', async () => {
    agendaMock.weeks = null;
    mount();
    expect(await screen.findByText('No tienes tiendas asignadas para hoy')).toBeInTheDocument();
    expect(names()).toHaveLength(4);
  });

  it('una visita a una tienda que ya no es del vendedor no cuenta', async () => {
    agendaMock.weeks = { '1': [visit('ZZZ', 1), visit('B', 2)] };
    mount();
    await screen.findByText('Ruta de hoy: 1 tienda');
    expect(names()).toEqual(['Tienda Beto']);
  });

  it('recuerda la elección durante el día (al volver a abrir)', async () => {
    const first = mount();
    await screen.findByText('Ruta de hoy: 2 tiendas');
    fireEvent.click(screen.getByRole('button', { name: 'Todas (4)' }));
    first.unmount();
    mount();
    await screen.findByText('Todas tus tiendas: 4');
    expect(screen.getByRole('button', { name: 'Todas (4)' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('al cambiar el día (reloj simulado) se refresca la ruta y la elección de ayer se descarta', async () => {
    mount();
    await screen.findByText('Ruta de hoy: 2 tiendas');
    fireEvent.click(screen.getByRole('button', { name: 'Todas (4)' }));
    expect(names()).toHaveLength(4);

    vi.setSystemTime(new Date(TUESDAY));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(names()).toEqual(['Tienda Carla', 'Tienda Dora']));
    expect(screen.getByRole('button', { name: 'Hoy (2)' })).toHaveAttribute('aria-pressed', 'true');
  });
});
