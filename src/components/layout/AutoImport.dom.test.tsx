// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../../services/autoImport', () => ({ runAutoImport: vi.fn(), trustDevice: vi.fn() }));

import { runAutoImport } from '../../services/autoImport';
import { AutoImport } from './AutoImport';

setupDom();

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search + l.hash}</output>; };
const entry = (key: string, over = {}) => ({ key, workerName: 'V004', date: '2026-12-22', imported: 41, unresolved: 2, ...over });
const result = (received: unknown[], problems: string[] = []) => ({ saved: 0, received, blocked: [], problems }) as never;
const mount = () => render(<MemoryRouter><AutoImport /><Where /></MemoryRouter>);

beforeEach(() => { vi.mocked(runAutoImport).mockResolvedValue(result([entry('d|1')])); });

describe('AutoImport: resumen de recepción persistente', () => {
  it('muestra «V004 · mar 22: 41 ventas, 2 por resolver» y «Ver detalle» lleva al registro', async () => {
    const u = user();
    mount();
    expect(await screen.findByText('V004 · mar 22: 41 ventas, 2 por resolver')).toBeInTheDocument();
    expect(screen.getByText(/2 por resolver/, { selector: 'div' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Ver detalle' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/workers?seccion=sync#registro-recepcion');
  });
  it('acumula entre vueltas sin duplicar y persiste tras volver a montar', async () => {
    const u = user();
    const { unmount } = mount();
    await screen.findByText(/41 ventas/);
    unmount();
    vi.mocked(runAutoImport).mockResolvedValue(result([entry('d|1'), entry('d|2', { workerName: 'V007', imported: 3, unresolved: 0 })]));
    mount();
    expect(await screen.findByText('V007 · mar 22: 3 ventas')).toBeInTheDocument();
    expect(screen.getAllByText(/V004 · mar 22/)).toHaveLength(1);
    expect(screen.getByText(/44 venta\(s\)/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByLabelText('Resumen de recepción')).not.toBeInTheDocument();
    expect(globalThis.localStorage.getItem('cashflow-reception-summary')).toBeNull();
  });
  it('un problema sale en su propio aviso y sin jornadas nuevas no hay resumen', async () => {
    vi.mocked(runAutoImport).mockResolvedValue(result([], ['Ana: algo falló']));
    mount();
    expect(await screen.findByText('Ana: algo falló')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Resumen de recepción')).not.toBeInTheDocument());
  });
});
