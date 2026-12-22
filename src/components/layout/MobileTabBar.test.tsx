import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MobileTabBar, MOBILE_TABS } from './MobileTabBar';

const render = (url: string) => renderToString(<MemoryRouter initialEntries={[url]}><MobileTabBar /></MemoryRouter>);

describe('barra inferior píldora líquida', () => {
  it('marca solo la pestaña de la ruta actual con aria-current', () => {
    const html = render('/inventory');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/href="\/inventory"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/inventory"/);
    expect(html.match(/is-active/g)).toHaveLength(1);
  });

  it('tiene el indicador oculto a lectores y la etiqueta de navegación', () => {
    const html = render('/sales');
    expect(html).toContain('aria-label="Navegación principal"');
    expect(html).toMatch(/<span class="pill-indicator"[^>]*aria-hidden="true"/);
  });

  it('conserva una pestaña por ruta con su texto', () => {
    const html = render('/workers');
    for (const tab of MOBILE_TABS) {
      expect(html).toContain(`href="${tab.to}"`);
      expect(html).toContain(`>${tab.label}</span>`);
    }
  });
});
