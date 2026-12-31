// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupDom, user } from '../../test/dom';

vi.mock('../../utils/sound', () => ({ playSound: vi.fn() }));

import { playSound } from '../../utils/sound';
import { ActionButton } from './ActionButton';

setupDom();

describe('ActionButton: feedback y sin doble clic (interacción real)', () => {
  it('un doble clic ejecuta la acción UNA sola vez, se deshabilita y luego muestra el resultado', async () => {
    const u = user();
    let finish!: (text: string) => void;
    const action = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    render(<ActionButton action={action} pendingLabel="Guardando…" minPendingMs={0}>Guardar</ActionButton>);
    const button = screen.getByRole('button', { name: 'Guardar' });
    await u.dblClick(button);
    expect(action).toHaveBeenCalledTimes(1);
    const busy = await screen.findByRole('button', { name: 'Guardando…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    finish('Venta guardada');
    expect(await screen.findByText('Venta guardada')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
    expect(playSound).toHaveBeenCalledWith('success');
  });

  it('si la acción falla muestra el motivo con prefijo, suena el error y deja reintentar', async () => {
    const u = user();
    const action = vi.fn().mockRejectedValueOnce(new Error('Sin conexión')).mockResolvedValueOnce('Listo de nuevo');
    render(<ActionButton action={action} minPendingMs={0} errorPrefix="No se pudo guardar">Guardar</ActionButton>);
    await u.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('No se pudo guardar: Sin conexión. Puedes reintentar.')).toBeInTheDocument();
    expect(playSound).toHaveBeenCalledWith('error');
    await u.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Listo de nuevo')).toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('con confirmación previa (beforeRun): si se rechaza no hace nada; si se acepta, hace la acción', async () => {
    const u = user();
    const action = vi.fn().mockResolvedValue('Cierre guardado');
    const beforeRun = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ActionButton action={action} beforeRun={beforeRun} minPendingMs={0}>Cerrar</ActionButton>);
    await u.click(screen.getByRole('button', { name: 'Cerrar' }));
    await waitFor(() => expect(beforeRun).toHaveBeenCalledTimes(1));
    expect(action).not.toHaveBeenCalled();
    await u.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(await screen.findByText('Cierre guardado')).toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('activarlo con el teclado (Enter y Espacio) también cuenta una sola vez mientras trabaja', async () => {
    const u = user();
    // La acción termina cuando la prueba quiere: con un reloj, un equipo lento la terminaba antes de la segunda tecla.
    let finish: (value: string) => void = () => {};
    const action = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    render(<ActionButton action={action} minPendingMs={0}>Enviar</ActionButton>);
    await u.tab();
    expect(screen.getByRole('button', { name: 'Enviar' })).toHaveFocus();
    await u.keyboard('{Enter}');
    await u.keyboard(' ');
    expect(action).toHaveBeenCalledTimes(1);
    finish('ok');
    expect(await screen.findByText('ok')).toBeInTheDocument();
  });
});
