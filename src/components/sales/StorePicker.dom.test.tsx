// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsAndroid, setupDom, user } from '../../test/dom';
import type { RouteStore } from '../../utils/routeStores';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('../../services/mobileApp.service', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/mobileApp.service')>()),
  listSales: vi.fn(),
  listReports: vi.fn(),
  listCredits: vi.fn(),
}));
const routeOrder = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('../../hooks/useRouteOrder', () => ({ useRouteOrder: () => routeOrder.ids }));
vi.mock('../../utils/actionFeedback', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/actionFeedback')>()),
  playFeedback: vi.fn(), primeFeedback: vi.fn(),
}));

import { listCredits, listReports, listSales } from '../../services/mobileApp.service';
import { playFeedback } from '../../utils/actionFeedback';
import { arrive, readVisits } from '../../utils/visitLog';
import { StorePicker } from './StorePicker';

setupDom();

const store = (id: string, name: string, municipality = 'Cali', address = `Calle ${id}`): RouteStore =>
  ({ id, name, address, municipality, coordinates: [0, 0] });
const three = [store('A', 'Tienda Ana'), store('B', 'Tienda Beto'), store('C', 'Tienda Carla')];

beforeEach(() => {
  actAsAndroid();
  routeOrder.ids = ['B', 'A', 'C'];
  vi.mocked(listSales).mockResolvedValue({ data: [], total_pages: 1 } as never);
  vi.mocked(listReports).mockResolvedValue([]);
  vi.mocked(listCredits).mockResolvedValue([]);
});

const mount = (stores = three) => {
  const onSelect = vi.fn();
  render(<StorePicker stores={stores} workerId="w1" onSelect={onSelect} />);
  return onSelect;
};

describe('StorePicker con ruta (interacción real)', () => {
  it('«Siguiente negocio» propone el primero de la ruta y al tocarlo lo abre y registra la llegada', async () => {
    const u = user();
    const onSelect = mount();
    const next = await screen.findByRole('button', { name: 'Siguiente negocio: Tienda Beto' });
    await u.click(next);
    expect(onSelect).toHaveBeenCalledWith('B');
    expect(readVisits().map(v => [v.storeId, v.departedAt])).toEqual([['B', null]]);
    // Feedback del botón (sin mensaje propio: el padre cambia de pantalla): marca de éxito.
    await waitFor(() => expect(next).toHaveClass('action-btn--success'));
  });

  it('salta los negocios ya atendidos hoy (con venta en el día)', async () => {
    vi.mocked(listSales).mockResolvedValue({ data: [{ store_id: 'B', created_at: new Date().toISOString() }], total_pages: 1 } as never);
    mount();
    expect(await screen.findByRole('button', { name: 'Siguiente negocio: Tienda Ana' })).toBeInTheDocument();
    expect(screen.getByText('1 atendidas hoy', { exact: false })).toBeInTheDocument();
  });

  it('tocar una tienda de la lista también la elige', async () => {
    const u = user();
    const onSelect = mount();
    await u.click(await screen.findByRole('button', { name: /Tienda Carla/ }));
    expect(onSelect).toHaveBeenCalledWith('C');
  });

  it('sin ruta no ofrece «Siguiente negocio»', async () => {
    routeOrder.ids = [];
    mount();
    await screen.findByText('3 tiendas');
    expect(screen.queryByRole('button', { name: /Siguiente negocio/ })).not.toBeInTheDocument();
  });

  it('con 6+ tiendas aparece el buscador y filtra al teclear (sin tildes ni mayúsculas)', async () => {
    const u = user();
    routeOrder.ids = []; // sin ruta de hoy se ven todas (con ruta, «Hoy» filtra: ver RouteScope.dom.test)
    mount([...three, store('D', 'José Mario', 'Palmira'), store('E', 'Don Pepe'), store('F', 'La Esquina')]);
    const search = await screen.findByRole('searchbox', { name: 'Buscar tienda, teléfono o barrio' });
    await u.type(search, 'jose');
    expect(screen.getByText('1 de 6')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /José Mario/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tienda Ana/ })).not.toBeInTheDocument();
    await u.clear(search);
    await u.type(search, 'zzz');
    expect(screen.getByText('No hay tiendas con esa búsqueda.')).toBeInTheDocument();
    await u.clear(search);
    await u.click(screen.getByRole('button', { name: 'Palmira' }));
    expect(screen.getByText('1 de 6')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Todos' }));
    expect(screen.getByText('6 tiendas')).toBeInTheDocument();
  });
});

describe('«Ya salí» y chips de «sin venta» (interacción real)', () => {
  it('sin venta ni informe: pregunta el motivo, el chip lo guarda en la visita y ya no pregunta', async () => {
    const u = user();
    arrive('B');
    mount();
    await u.click(await screen.findByRole('button', { name: 'Ya salí' }));
    expect(await screen.findByText('Saliste de Tienda Beto: sin venta.')).toBeInTheDocument();
    expect(playFeedback).toHaveBeenCalledWith('success');
    const group = screen.getByRole('group', { name: 'Motivo de la visita sin venta' });
    expect(group).toHaveTextContent('¿Por qué no hubo venta en Tienda Beto?');
    expect(['Cerrado', 'Tiene stock', 'Precio', 'Dueño ausente', 'Otro'].every(name => screen.queryByRole('button', { name }))).toBe(true);
    expect(readVisits()[0]).toMatchObject({ storeId: 'B', outcome: 'no_sale', noSaleReason: 'other' }); // por omisión

    await u.click(screen.getByRole('button', { name: 'Precio' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Motivo de la visita sin venta' })).not.toBeInTheDocument());
    expect(readVisits()[0].noSaleReason).toBe('price');
    expect(screen.getByRole('status')).toHaveTextContent('Motivo: Precio.');
    // «Siguiente negocio» ya no vuelve a la que se acaba de dejar.
    expect(screen.getByRole('button', { name: 'Siguiente negocio: Tienda Ana' })).toBeInTheDocument();
  });

  it('con una venta hecha en la visita: sale «con venta» y no pregunta el motivo', async () => {
    const u = user();
    arrive('B');
    vi.mocked(listSales).mockResolvedValue({ data: [{ store_id: 'B', created_at: new Date(Date.now() + 60_000).toISOString() }], total_pages: 1 } as never);
    mount();
    await u.click(await screen.findByRole('button', { name: 'Ya salí' }));
    expect(await screen.findByText('Saliste de Tienda Beto: con venta.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Motivo de la visita sin venta' })).not.toBeInTheDocument();
    expect(readVisits()[0]).toMatchObject({ outcome: 'invoiced' });
  });

  it('si la visita ya se envió, el chip avisa que no se pudo guardar el motivo', async () => {
    const u = user();
    arrive('B');
    mount();
    await u.click(await screen.findByRole('button', { name: 'Ya salí' }));
    await screen.findByRole('group', { name: 'Motivo de la visita sin venta' });
    globalThis.localStorage.setItem('cashflow.mobile.visits', JSON.stringify(readVisits().map(v => ({ ...v, sent: true }))));
    await u.click(screen.getByRole('button', { name: 'Cerrado' }));
    expect(await screen.findByText('No se pudo guardar el motivo: la visita ya se envió.')).toBeInTheDocument();
  });
});
