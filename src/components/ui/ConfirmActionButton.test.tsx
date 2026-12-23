import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmActionButton } from './ConfirmActionButton';
import { ActionButtonView } from './ActionButton';
import { runAction, type ActionSnapshot } from '../../utils/actionRunner';

const states = async (action: () => Promise<string | { message: string; failed?: boolean }>) => {
  const seen: ActionSnapshot[] = [];
  await runAction(action, snapshot => seen.push(snapshot), { minMs: 0 });
  return seen;
};

describe('segunda pasada de feedback: marcado y resultados', () => {
  it('ConfirmActionButton en reposo: botón activo con su etiqueta y región aria-live', () => {
    const html = renderToString(<ConfirmActionButton label="Eliminar" confirm={() => true} onAction={async () => 'Eliminado'} />);
    expect(html).toContain('Eliminar');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('disabled');
  });
  it('ConfirmActionButton respeta disabled', () => {
    expect(renderToString(<ConfirmActionButton label="Eliminar" disabled confirm={() => true} onAction={async () => 'x'} />)).toContain('disabled');
  });
  it('Eliminar: «Eliminando…» deshabilitado y luego el resultado concreto', () => {
    const view = (state: 'pending' | 'success', message: string | null) => renderToString(
      <ActionButtonView state={state} message={message} label="Eliminar" pendingLabel="Eliminando…" onClick={vi.fn()} />,
    );
    const pending = view('pending', null);
    expect(pending).toContain('Eliminando…');
    expect(pending).toContain('disabled');
    expect(view('success', 'Informe de Tienda Sol eliminado.')).toContain('Informe de Tienda Sol eliminado.');
  });
  it('Descargar facturas: el resultado dice cuántas', async () => {
    const seen = await states(async () => '3 facturas guardadas en un PDF.');
    expect(seen.map(item => item.state)).toEqual(['pending', 'success']);
    expect(seen[1].message).toBe('3 facturas guardadas en un PDF.');
  });
  it('Compartir sin poder compartir: queda como error con su motivo (no «Listo»)', async () => {
    const seen = await states(async () => ({ message: 'No se pudo compartir en este equipo.', failed: true }));
    expect(seen[1]).toEqual({ state: 'error', message: 'No se pudo compartir en este equipo.' });
  });
  it('Cerrar sesión que falla: error con motivo y Reintentar', async () => {
    const seen = await states(async () => { throw new Error('Sin conexión con el servidor'); });
    expect(seen[1].state).toBe('error');
    const html = renderToString(
      <ActionButtonView state="error" message={seen[1].message} label="Cerrar sesión" onClick={vi.fn()} onRetry={vi.fn()} />,
    );
    expect(html).toContain('Sin conexión con el servidor');
    expect(html).toContain('Reintentar');
    expect(html).toContain('role="alert"');
  });
});
