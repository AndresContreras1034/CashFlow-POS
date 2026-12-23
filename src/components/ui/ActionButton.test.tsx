import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });

import { ActionButton, ActionStatus } from './ActionButton';
import { SoundSettings } from '../settings/SoundSettings';

describe('ActionButton', () => {
  it('estado inicial: botón type=button habilitado con su texto y región aria-live vacía', () => {
    const html = renderToStaticMarkup(<ActionButton action={() => 'ok'} pendingLabel="Sincronizando…" className="btn">Sincronizar</ActionButton>);
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).not.toContain('disabled');
    expect(html).toContain('Sincronizar');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-busy="false"');
  });

  it('el mensaje de éxito lleva ✓ y el de error ✕', () => {
    expect(renderToStaticMarkup(<ActionStatus state="success" message="Celular aceptado" />)).toContain('✓');
    const err = renderToStaticMarkup(<ActionStatus state="error" message="Sin conexión. Puedes reintentar." />);
    expect(err).toContain('✕');
    expect(err).toContain('action-msg--error');
  });

  it('ActionStatus en pending muestra spinner y texto «trabajando» si se pide', () => {
    const html = renderToStaticMarkup(<ActionStatus state="pending" message={null} pendingText="Guardando…" />);
    expect(html).toContain('action-spinner');
    expect(html).toContain('Guardando…');
    expect(renderToStaticMarkup(<ActionStatus state="pending" message={null} />)).not.toContain('action-spinner');
  });

  it('el CSS respeta reduced-motion y no usa px en tamaños de texto ni zoom', async () => {
    const fsName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (path: URL, enc: string) => string };
    const css = fs.readFileSync(new URL('./ActionButton.css', import.meta.url), 'utf8');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).not.toMatch(/font-size:[^;]*px/);
    expect(css).not.toMatch(/zoom|scale\(/);
  });
});

describe('SoundSettings', () => {
  it('ofrece Activados / Silencio, con Activados marcado por defecto', () => {
    const html = renderToStaticMarkup(<SoundSettings />);
    expect(html).toContain('Activados');
    expect(html).toContain('Silencio');
    expect(html).toMatch(/aria-checked="true"[^>]*>Activados/);
  });
});
