// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));
vi.mock('../../services/workdayImport.service', () => ({
  retryWorkdayImport: vi.fn(), dismissWorkdaySale: vi.fn(), listPendingSales: vi.fn(),
}));

import { dismissWorkdaySale, retryWorkdayImport, type PendingSale, type WorkdayImportReport } from '../../services/workdayImport.service';
import { PendingSales } from './PendingSales';

setupDom();

const sale = (id: string, exportId: string, over: Partial<PendingSale> = {}): PendingSale => ({
  device_id: 'dev1', export_id: exportId, source_sale_id: id, invoice: `F-${id}`, worker_name: 'Carla',
  created_at: '2026-12-20T15:00:00.000Z', store_name: 'Tienda Sol', total: 120_000, items: ['Chocolatina x2'],
  reason: 'Producto inexistente: 7701', retryable: true, ...over,
});
const report = (rejectedIds: string[] = []): WorkdayImportReport => ({
  export_id: 'x', device_id: 'dev1', imported: [], replayed: false, signed: true, device_fingerprint: null, price_reference: null,
  price_warnings: [], negative_stock: [], skipped: [],
  rejected: rejectedIds.map(id => ({ source_sale_id: id, reason: 'Sigue sin producto', retryable: true })),
} as unknown as WorkdayImportReport);

const SALES = [sale('s1', 'E1'), sale('s2', 'E1'), sale('s3', 'E2', { worker_name: 'Beto' })];

beforeEach(() => {
  vi.mocked(retryWorkdayImport).mockResolvedValue(report());
  vi.mocked(dismissWorkdaySale).mockResolvedValue(undefined);
});

describe('ventas por resolver: lote y botones (interacción real)', () => {
  it('«Reintentar» una venta pide su jornada, recarga y avisa «Resuelta.»; el doble clic no la repite', async () => {
    const u = user();
    const onReload = vi.fn().mockResolvedValue(undefined);
    render(<PendingSales sales={[SALES[0]]} onReload={onReload} />);
    await u.dblClick(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Resuelta.')).toBeInTheDocument();
    expect(retryWorkdayImport).toHaveBeenCalledTimes(1);
    expect(retryWorkdayImport).toHaveBeenCalledWith('dev1', 'E1');
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('si el reintento sigue fallando lo dice con el motivo (no lo da por resuelto)', async () => {
    const u = user();
    vi.mocked(retryWorkdayImport).mockResolvedValue(report(['s1']));
    render(<PendingSales sales={[SALES[0]]} onReload={vi.fn()} />);
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Sigue pendiente: Sigue sin producto')).toBeInTheDocument();
  });

  it('lote «Reintentar seleccionadas»: una jornada se pide UNA vez aunque tenga 2 ventas, y la que sigue mal se nombra sin frenar a las demás', async () => {
    const u = user();
    vi.mocked(retryWorkdayImport).mockImplementation(async (_d, exportId) => (exportId === 'E1' ? report(['s2']) : report()));
    const onReload = vi.fn().mockResolvedValue(undefined);
    render(<PendingSales sales={SALES} onReload={onReload} />);
    await u.click(screen.getByRole('button', { name: /Seleccionar las 3 de la lista/ }));
    await u.click(screen.getByRole('button', { name: 'Reintentar seleccionadas (3)' }));
    await u.click(screen.getByRole('button', { name: /Sí, reintentar 3 ventas/ }));
    expect(await screen.findByText(/2 ventas resueltas y 1 falló/)).toBeInTheDocument();
    expect(retryWorkdayImport).toHaveBeenCalledTimes(2);
    expect(vi.mocked(retryWorkdayImport).mock.calls.map(call => call[1])).toEqual(['E1', 'E2']);
    const summary = screen.getByText(/2 ventas resueltas y 1 falló/).closest('div')!;
    expect(within(summary).getByText(/Carla · F-s2/)).toBeInTheDocument();
    expect(within(summary).getByText(/Sigue pendiente: Sigue sin producto/)).toBeInTheDocument();
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('lote «Descartar seleccionadas»: exige motivo y, si una falla, las demás se descartan igual', async () => {
    const u = user();
    vi.mocked(dismissWorkdaySale).mockImplementation(async (_d, _e, id) => { if (id === 's2') throw new Error('Ya descartada'); });
    render(<PendingSales sales={SALES} onReload={vi.fn().mockResolvedValue(undefined)} />);
    await u.click(screen.getByRole('button', { name: /Seleccionar las 3 de la lista/ }));
    await u.click(screen.getByRole('button', { name: 'Descartar seleccionadas (3)' }));
    const confirm = screen.getByRole('button', { name: /Sí, descartar 3 ventas/ });
    expect(confirm).toBeDisabled();
    await u.type(screen.getByLabelText(/Motivo para todas/), 'Producto retirado');
    await u.click(confirm);
    expect(await screen.findByText(/2 ventas descartadas y 1 falló/)).toBeInTheDocument();
    expect(vi.mocked(dismissWorkdaySale).mock.calls.map(call => [call[2], call[3]])).toEqual([
      ['s1', 'Producto retirado'], ['s2', 'Producto retirado'], ['s3', 'Producto retirado'],
    ]);
    expect(screen.getByText(/Ya descartada/)).toBeInTheDocument();
  });

  it('filtrar por vendedor limita «Seleccionar las N de la lista» a ese vendedor', async () => {
    const u = user();
    render(<PendingSales sales={SALES} onReload={vi.fn()} />);
    await u.selectOptions(screen.getByLabelText('Vendedor'), 'Beto');
    await u.click(screen.getByRole('button', { name: /Seleccionar las 1 de la lista/ }));
    expect(screen.getByRole('button', { name: 'Reintentar seleccionadas (1)' })).toBeEnabled();
    expect(screen.queryByText(/F-s1/)).not.toBeInTheDocument();
  });

  it('«Descartar…» pide motivo obligatorio, da feedback y llama una sola vez', async () => {
    const u = user();
    const onReload = vi.fn().mockResolvedValue(undefined);
    render(<PendingSales sales={[SALES[0]]} onReload={onReload} />);
    await u.click(screen.getByRole('button', { name: 'Descartar…' }));
    const go = screen.getByRole('button', { name: 'Descartar venta' });
    expect(go).toBeDisabled();
    await u.type(screen.getByLabelText('Motivo para descartar'), 'Duplicada');
    await u.dblClick(go);
    expect(await screen.findByText('Venta descartada. Quedó registrada en Auditoría.')).toBeInTheDocument();
    expect(dismissWorkdaySale).toHaveBeenCalledTimes(1);
    expect(dismissWorkdaySale).toHaveBeenCalledWith('dev1', 'E1', 's1', 'Duplicada');
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  });

  it('una venta con dato inválido no ofrece «Reintentar» y el lote lo avisa en la confirmación', async () => {
    const u = user();
    render(<PendingSales sales={[sale('bad', 'E9', { retryable: false })]} onReload={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('checkbox', { name: /Elegir para el lote/ }));
    await u.click(screen.getByRole('button', { name: 'Reintentar seleccionadas (1)' }));
    expect(screen.getByText(/1 de ellas traen un dato inválido/)).toBeInTheDocument();
  });
  it('atajos: A sin tarjeta elegida no hace nada; J + A reintenta con el mismo aviso que el botón', async () => {
    const u = user();
    render(<PendingSales sales={SALES} onReload={vi.fn().mockResolvedValue(undefined)} />);
    await u.keyboard('a');
    expect(retryWorkdayImport).not.toHaveBeenCalled();
    await u.keyboard('j');
    await u.keyboard('a');
    expect(await screen.findByText('Resuelta.')).toBeInTheDocument();
    expect(retryWorkdayImport).toHaveBeenCalledTimes(1);
    expect(retryWorkdayImport).toHaveBeenCalledWith('dev1', 'E1');
  });

  it('atajos: R solo abre «Descartar…» (sigue pidiendo el motivo); escribiendo en un campo no actúan', async () => {
    const u = user();
    render(<PendingSales sales={[SALES[0], SALES[2]]} onReload={vi.fn().mockResolvedValue(undefined)} />);
    await u.keyboard('j');
    await u.keyboard('r');
    expect(dismissWorkdaySale).not.toHaveBeenCalled();
    const reason = screen.getByLabelText('Motivo para descartar');
    expect(screen.getByRole('button', { name: 'Descartar venta' })).toBeDisabled();
    await u.type(reason, 'jaar');
    expect(reason).toHaveValue('jaar');
    expect(retryWorkdayImport).not.toHaveBeenCalled();
    expect(dismissWorkdaySale).not.toHaveBeenCalled();
  });

  it('«?» (botón o tecla) muestra y oculta la ayuda de atajos', async () => {
    const u = user();
    render(<PendingSales sales={[SALES[0]]} onReload={vi.fn()} />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Ayuda de atajos de teclado' }));
    expect(screen.getByRole('note')).toHaveTextContent('mismo botón');
    await u.keyboard('?');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
