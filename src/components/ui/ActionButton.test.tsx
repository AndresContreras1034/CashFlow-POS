import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ActionButton, ActionButtonView } from './ActionButton';
import { FeedbackSoundSetting } from '../layout/FeedbackSoundSetting';

const view = (state: 'idle' | 'pending' | 'success' | 'error', message: string | null = null, extra = {}) =>
  renderToString(<ActionButtonView state={state} message={message} label="Sincronizar ahora" pendingLabel="Sincronizando…" onClick={vi.fn()} onRetry={vi.fn()} {...extra} />);

describe('ActionButton', () => {
  it('reposo: botón activo y región aria-live vacía', () => {
    const html = view('idle');
    expect(html).toContain('Sincronizar ahora');
    expect(html).not.toContain('disabled');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('action-feedback__msg');
  });
  it('pending: deshabilitado, con anillo y «Sincronizando…»', () => {
    const html = view('pending');
    expect(html).toContain('disabled');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('action-btn__spinner');
    expect(html).toContain('Sincronizando…');
    expect(html).not.toContain('>Sincronizar ahora<');
  });
  it('éxito: ✓ y el resultado concreto', () => {
    const html = view('success', 'Sincronizado: 3 ventas enviadas, 334 productos recibidos');
    expect(html).toContain('✓');
    expect(html).toContain('Sincronizado: 3 ventas enviadas, 334 productos recibidos');
    expect(html).not.toContain('Reintentar');
  });
  it('error: motivo, role=alert y botón Reintentar', () => {
    const html = view('error', 'Sin internet');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Sin internet');
    expect(html).toContain('Reintentar');
  });
  it('sin región propia cuando inlineMessage=false', () => {
    expect(view('success', 'Listo', { inlineMessage: false })).not.toContain('aria-live');
  });
  it('ActionButton en reposo y respeta disabled', () => {
    const html = renderToString(<ActionButton label="Guardar" disabled onAction={async () => 'ok'} />);
    expect(html).toContain('disabled');
  });
  it('el ajuste de sonido muestra Activados / Silencio (activado por defecto)', () => {
    const html = renderToString(<FeedbackSoundSetting />);
    expect(html).toContain('Activados');
    expect(html).toContain('Silencio');
    expect(html).toMatch(/aria-checked="true"[^>]*>Activados/);
  });
});
