import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: vi.fn() }));

import { SyncSettings } from './SyncSettings';

describe('SyncSettings', () => {
  const html = renderToStaticMarkup(<SyncSettings onToast={() => undefined} />);

  it('ofrece los tres transportes con Drive como predeterminado', () => {
    expect(html).toContain('Google Drive (predeterminado)');
    expect(html).toContain('Relé en internet');
    expect(html).toContain('Drive y relé a la vez');
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).toMatch(/type="radio"[^>]*checked/);
  });

  it('pide solo https y no muestra ni guarda claves', () => {
    expect(html).toContain('placeholder="https://mi-rele.onrender.com"');
    expect(html).toContain('Solo https');
    expect(html).toContain('Probar conexión');
    expect(html).not.toMatch(/value="[^"]{20,}"/);
  });

  it('todos los botones son type=button (viven dentro del formulario de Ajustes)', () => {
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button).toContain('type="button"');
  });
});
