import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileNav } from './MobileNav';
import { NavModeSetting } from './NavModeSetting';
import { allowedPathsFor, mobileTabs } from './mobileTabs';
import { NAV_MODE_KEY, getNavMode, parseNavMode, setNavMode } from '../../utils/navPreference';

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, v),
    removeItem: (k: string) => void memory.delete(k),
  });
});

const html = (path: string, tabs = mobileTabs, mode: 'bottom' | 'side' = 'side') =>
  renderToString(<MemoryRouter initialEntries={[path]}><MobileNav tabs={tabs} mode={mode} /></MemoryRouter>);
const links = (out: string) => out.match(/<a /g)?.length ?? 0;
/** Etiqueta de la pestaña activa (sin la activa, null). */
const active = (out: string) => out.match(/<a [^>]*is-active[^>]*>.*?<span>([^<]+)<\/span>/)?.[1] ?? null;

describe('preferencia de la barra', () => {
  it('sin ajuste, o con valor raro o roto, es la barra inferior', () => {
    expect(getNavMode()).toBe('bottom');
    memory.set(NAV_MODE_KEY, '"cualquiera"');
    expect(getNavMode()).toBe('bottom');
    memory.set(NAV_MODE_KEY, '{roto');
    expect(getNavMode()).toBe('bottom');
    expect(parseNavMode(undefined)).toBe('bottom');
  });
  it('guarda y lee cada valor', () => {
    setNavMode('side');
    expect(getNavMode()).toBe('side');
    setNavMode('bottom');
    expect(getNavMode()).toBe('bottom');
  });
  it('el selector marca el valor guardado (por defecto Inferior)', () => {
    const def = renderToString(<NavModeSetting />);
    expect(def).toMatch(/aria-checked="true"[^>]*>Inferior/);
    setNavMode('side');
    expect(renderToString(<NavModeSetting />)).toMatch(/aria-checked="true"[^>]*>Lateral/);
  });
});

describe('MobileNav', () => {
  it('marca la pestaña activa por ruta', () => {
    expect(active(html('/inventory'))).toBe('Inventario');
    expect(active(html('/worker-json'))).toBe('Hoy');
  });
  it('una ruta desconocida no activa ninguna', () => {
    expect(active(html('/otra'))).toBeNull();
  });
  it('lateral y inferior comparten pestañas; solo cambia la clase', () => {
    const side = html('/sales', mobileTabs, 'side');
    const bottom = html('/sales', mobileTabs, 'bottom');
    expect(side).toContain('mobile-layout__tabs--rail');
    expect(bottom).not.toContain('--rail');
    expect(links(side)).toBe(mobileTabs.length);
    expect(links(bottom)).toBe(mobileTabs.length);
    expect(side).toContain('aria-label="Navegación principal"');
  });
  it('acepta otro número de pestañas (con o sin módulos)', () => {
    expect(links(html('/sales', mobileTabs.slice(0, 3)))).toBe(3);
    expect(links(html('/sales', [...mobileTabs, { to: '/extra', label: 'Extra', icon: 'home' }]))).toBe(7);
    expect(links(html('/sales', []))).toBe(0);
  });
  it('las rutas permitidas incluyen las pestañas y las extra', () => {
    const allowed = allowedPathsFor(mobileTabs.slice(0, 2));
    expect(allowed.has('/workers') && allowed.has('/training')).toBe(true);
    expect(allowed.has('/inventory')).toBe(false);
  });
});
