// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import { EMPTY_TODO_COUNTS } from '../../utils/todoInbox';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0 } }),
}));
vi.mock('../../services/todoInbox.service', () => ({ loadTodoSnapshot: vi.fn() }));

import { loadTodoSnapshot } from '../../services/todoInbox.service';
import PorHacer from './PorHacer';

setupDom();

// EMPTY_TODO_COUNTS es «sin consultar» (null): una consulta que respondió «cero» debe ser 0.
const ZEROS = Object.fromEntries(Object.keys(EMPTY_TODO_COUNTS).map(key => [key, 0]));
const snap = (counts: Partial<typeof EMPTY_TODO_COUNTS>, over: { failed?: never[]; truncated?: object } = {}) =>
  ({ counts: { ...ZEROS, ...counts }, truncated: {}, failed: [], ...over }) as never;

const mount = () => render(<MemoryRouter><PorHacer /></MemoryRouter>);

beforeEach(() => { vi.mocked(loadTodoSnapshot).mockReset(); });

// El estado de la bandeja es compartido entre pruebas del mismo archivo (módulo); cada prueba termina en un estado propio.
describe('bandeja «Por hacer» (interacción real)', () => {
  it('muestra el total, ordena lo urgente primero y cada fila lleva un enlace «Resolver»', async () => {
    vi.mocked(loadTodoSnapshot).mockResolvedValue(snap({ saleEdits: 2, pendingSales: 5, shortages: 9, overdueFiados: 1 }));
    mount();
    expect(await screen.findByText('Hay 8 cosas esperando tu atención.')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    const titles = items.map(item => item.querySelector('strong')!.textContent);
    expect(titles[0]).toBe('Ventas por resolver');
    expect(titles).not.toContain('Productos faltantes');
    const links = screen.getAllByRole('link', { name: 'Resolver' });
    expect(links).toHaveLength(3);
    expect(links.map(link => link.getAttribute('href'))).toContain('/cuentas/cobrar');
  });

  it('«Actualizar» vuelve a consultar, da feedback y refleja el cambio', async () => {
    const u = user();
    vi.mocked(loadTodoSnapshot).mockResolvedValue(snap({ pendingSales: 1 }));
    mount();
    expect(await screen.findByText('Hay 1 cosa esperando tu atención.')).toBeInTheDocument();
    const before = vi.mocked(loadTodoSnapshot).mock.calls.length;
    vi.mocked(loadTodoSnapshot).mockResolvedValue(snap({ pendingSales: 3 }));
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText('Lista actualizada')).toBeInTheDocument();
    expect(await screen.findByText('Hay 3 cosas esperando tu atención.')).toBeInTheDocument();
    expect(vi.mocked(loadTodoSnapshot).mock.calls.length).toBe(before + 1);
  });

  it('si una consulta falla lo dice con role=alert y la fila aparece como «No se pudo consultar» (no como cero)', async () => {
    vi.mocked(loadTodoSnapshot).mockResolvedValue(snap({ workdaysToImport: null as never, pendingSales: 2 }, { failed: ['workdaysToImport'] as never }));
    const u = user();
    mount();
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No se pudo consultar: Jornadas por importar');
    expect(screen.getAllByText('No se pudo consultar')).toHaveLength(1);
  });

  it('sin pendientes muestra «Todo al día»', async () => {
    vi.mocked(loadTodoSnapshot).mockResolvedValue(snap({}));
    const u = user();
    mount();
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(screen.getByText('Todo al día')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Resolver' })).not.toBeInTheDocument();
  });
});
