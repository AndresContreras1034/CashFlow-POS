// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';
import { BatchBar } from './BatchBar';

setupDom();

const words = {
  one: 'edición', many: 'ediciones', approvedOne: 'edición aplicada', approvedMany: 'ediciones aplicadas',
  rejectedOne: 'edición rechazada', rejectedMany: 'ediciones rechazadas',
};
const items = ['A', 'B', 'C'];
const mount = (perform: Parameters<typeof BatchBar<string>>[0]['perform'], onFinished = vi.fn()) => {
  render(
    <BatchBar<string>
      words={words} approveLabel="Aprobar seleccionadas" rejectLabel="Rechazar seleccionadas" rejectNeedsReason
      visible={3} workers={[{ id: 'w1', name: 'Ana' }]} workerId="" items={items} labelOf={item => `Edición ${item}`}
      perform={perform} onFinished={onFinished}
      onWorker={() => undefined} onSelectAll={() => undefined} onClear={() => undefined}
    />,
  );
  return onFinished;
};

describe('BatchBar + runBatch (interacción real)', () => {
  it('aceptar en lote: pide confirmación, llama a cada elemento en orden y resume', async () => {
    const u = user();
    const perform = vi.fn().mockResolvedValue(undefined);
    const onFinished = mount(perform);
    await u.click(screen.getByRole('button', { name: 'Aprobar seleccionadas (3)' }));
    expect(perform).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog', { name: 'Confirmar acción en lote' });
    expect(dialog).toHaveTextContent('Vas a aprobar 3 ediciones');
    await u.click(within(dialog).getByRole('button', { name: 'Sí, aprobar 3 ediciones' }));
    expect(await screen.findByText('Listo: 3 ediciones aplicadas.')).toBeInTheDocument();
    expect(perform.mock.calls.map(call => [call[0], call[1]])).toEqual([['A', 'approve'], ['B', 'approve'], ['C', 'approve']]);
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onFinished.mock.calls[0][0].done).toEqual(items);
    await u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.getByRole('button', { name: 'Aprobar seleccionadas (3)' })).toBeEnabled();
  });

  it('un error en un elemento (lanzado o devuelto) NO tumba a los demás y se nombra al final', async () => {
    const u = user();
    const perform = vi.fn(async (item: string) => {
      if (item === 'A') throw new Error('Período liquidado');
      if (item === 'B') return { error: 'Ya aplicada' };
      return undefined;
    });
    const onFinished = mount(perform);
    await u.click(screen.getByRole('button', { name: 'Aprobar seleccionadas (3)' }));
    await u.click(screen.getByRole('button', { name: 'Sí, aprobar 3 ediciones' }));
    expect(await screen.findByText(/1 edición aplicada y 2 fallaron/)).toBeInTheDocument();
    expect(perform).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Edición A')).toBeInTheDocument();
    expect(screen.getByText(/Período liquidado/)).toBeInTheDocument();
    expect(screen.getByText('Edición B')).toBeInTheDocument();
    expect(screen.getByText(/Ya aplicada/)).toBeInTheDocument();
    expect(onFinished.mock.calls[0][0].failed.map((f: { item: string }) => f.item)).toEqual(['A', 'B']);
  });

  it('rechazar exige motivo (botón apagado hasta escribirlo) y lo manda a cada elemento', async () => {
    const u = user();
    const perform = vi.fn().mockResolvedValue(undefined);
    mount(perform);
    await u.click(screen.getByRole('button', { name: 'Rechazar seleccionadas (3)' }));
    const confirm = screen.getByRole('button', { name: 'Sí, rechazar 3 ediciones' });
    expect(confirm).toBeDisabled();
    await u.type(screen.getByLabelText(/Motivo para todas/), '  Duplicadas ');
    expect(confirm).toBeEnabled();
    await u.click(confirm);
    expect(await screen.findByText('Listo: 3 ediciones rechazadas.')).toBeInTheDocument();
    expect(perform.mock.calls.map(call => call[2])).toEqual(['Duplicadas', 'Duplicadas', 'Duplicadas']);
  });

  it('Cancelar vuelve a reposo sin llamar a nada; durante el proceso los botones de la barra se bloquean', async () => {
    const u = user();
    let release!: () => void;
    const perform = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    mount(perform);
    await u.click(screen.getByRole('button', { name: 'Aprobar seleccionadas (3)' }));
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(perform).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Aprobar seleccionadas (3)' }));
    await u.click(screen.getByRole('button', { name: 'Sí, aprobar 3 ediciones' }));
    expect(await screen.findByText(/Procesando 1 de 3/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quitar selección' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Sí, aprobar/ })).not.toBeInTheDocument();
    release();
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(2));
    release();
    await waitFor(() => expect(perform).toHaveBeenCalledTimes(3));
    release();
    expect(await screen.findByText('Listo: 3 ediciones aplicadas.')).toBeInTheDocument();
  });
});
