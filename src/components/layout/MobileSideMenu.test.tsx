import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MobileSideMenu, SIDE_MENU_ID } from './MobileSideMenu';
import { MobileTabBar } from './MobileTabBar';
import { SIDE_MENU_ITEMS, isCloseSwipe, menuOpenAfterNavigate, syncSummary, trapTabTarget } from './sideMenu';

const render = (open: boolean, url = '/sales') =>
  renderToString(
    <MemoryRouter initialEntries={[url]}>
      <MobileSideMenu open={open} onClose={() => undefined} triggerRef={{ current: null }} workerName="Ana Pérez" />
      <MobileTabBar />
    </MemoryRouter>,
  );

describe('menú lateral push / curtain drop', () => {
  it('cerrado: oculto a lectores y sin foco (inert)', () => {
    const html = render(false);
    expect(html).toContain(`id="${SIDE_MENU_ID}"`);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toMatch(/<aside[^>]*inert/);
  });

  it('abierto: visible para lectores, con nombre, destinos y ruta activa', () => {
    const html = render(true);
    expect(html).not.toMatch(/<aside[^>]*inert/);
    expect(html).toMatch(/<aside[^>]*aria-hidden="false"/);
    expect(html).toContain('Ana Pérez');
    for (const item of SIDE_MENU_ITEMS) expect(html).toContain(`href="${item.to}"`);
    expect(html).toMatch(/side-menu__link is-active/);
  });

  it('no inventa destinos y cabe la cascada (máx. 8)', () => {
    expect(SIDE_MENU_ITEMS.length).toBeLessThanOrEqual(8);
    expect(SIDE_MENU_ITEMS.map(i => i.to)).toContain('/training');
  });

  it('la barra de píldora sigue funcionando junto al menú', () => {
    const html = render(true, '/inventory');
    expect(html).toContain('aria-label="Navegación principal"');
    expect(html).toContain('data-testid="pill-indicator"');
  });

  it('Tab no sale del panel', () => {
    expect(trapTabTarget(7, 8, false)).toBe(0);
    expect(trapTabTarget(0, 8, true)).toBe(7);
    expect(trapTabTarget(3, 8, false)).toBeNull();
    expect(trapTabTarget(-1, 8, true)).toBe(7);
  });

  it('el gesto de cierre es deslizar a la izquierda, sobre todo horizontal', () => {
    expect(isCloseSwipe(-90, 10)).toBe(true);
    expect(isCloseSwipe(-30, 0)).toBe(false);
    expect(isCloseSwipe(-90, 80)).toBe(false);
    expect(isCloseSwipe(90, 0)).toBe(false);
  });

  it('al navegar se cierra', () => {
    expect(menuOpenAfterNavigate(true)).toBe(false);
  });

  it('resume la sincronización', () => {
    const base = { lastDownloadAt: null, lastError: null, lastDownloadError: null };
    expect(syncSummary(base, 0).tone).toBe('idle');
    expect(syncSummary({ ...base, lastDownloadAt: 'x' }, 0).tone).toBe('ok');
    expect(syncSummary({ ...base, lastDownloadAt: 'x' }, 2)).toEqual({ tone: 'pending', text: '2 pendiente(s) por enviar' });
    expect(syncSummary({ ...base, lastError: 'e' }, 2).tone).toBe('error');
  });
});
