import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../context/AppContext', () => ({ useSettings: () => ({ settings: { timezone: 'America/Bogota' } }) }));
vi.mock('../auth/AuthGate', () => ({
  useAuth: () => ({ user: { display_name: 'Ana Pérez', username: 'ana' }, logout: async () => undefined }),
}));
vi.mock('../backup/BackupStatusBadge', () => ({ BackupStatusBadge: () => null }));
vi.mock('./Notifications', () => ({ Notifications: () => null }));
vi.mock('./SyncStatusBadge', () => ({ SyncStatusBadge: () => <span className="sync-badge-stub">Sincronizado</span> }));
vi.mock('../auth/AuthGate.css', () => ({}));

import { Sidebar } from './Sidebar';
import type { SidebarLayout } from './sidebarLayout';

const layout = (patch: Partial<SidebarLayout> = {}): SidebarLayout => ({
  narrow: false, collapsed: false, drawerOpen: false, toggle: () => undefined, closeDrawer: () => undefined, ...patch,
});
const render = (l: SidebarLayout, url = '/inventory') =>
  renderToString(<MemoryRouter initialEntries={[url]}><Sidebar layout={l} /></MemoryRouter>);

describe('Sidebar píldora', () => {
  it('marca el destino activo con aria-current y conserva los destinos y el distintivo', () => {
    const html = render(layout());
    expect(html).toMatch(/aria-current="page"[^>]*>|<a[^>]*aria-current="page"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('href="/inventory"');
    expect(html).toContain('href="/training"');
    expect(html).toContain('sync-badge-stub');
    expect(html).toContain('aria-label="Navegación principal"');
  });

  it('expandido: botón con aria-expanded=true y aria-controls al panel', () => {
    const html = render(layout());
    expect(html).toContain('aria-label="Contraer menú"');
    expect(html).toMatch(/aria-expanded="true"[^>]*aria-controls="sidebar-panel"|aria-controls="sidebar-panel"[^>]*aria-expanded="true"/);
    expect(html).toContain('data-collapsed="false"');
    expect(html).toContain('id="sidebar-panel"');
  });

  it('colapsado: marca el modo y da título a los iconos', () => {
    const html = render(layout({ collapsed: true }));
    expect(html).toContain('data-collapsed="true"');
    expect(html).toContain('aria-label="Expandir menú"');
    expect(html).toContain('title="Capacitación"');
  });

  it('modo cajón cerrado: panel inerte y botón de menú con aria-expanded=false', () => {
    const html = render(layout({ narrow: true }));
    expect(html).toContain('data-narrow="true"');
    expect(html).toContain('aria-label="Abrir menú"');
    expect(html).toMatch(/inert/);
    expect(html).toMatch(/aria-label="Abrir menú"[^>]*>|aria-expanded="false"[^>]*aria-label="Abrir menú"/);
  });

  it('modo cajón abierto: sin inert y con botón de cierre', () => {
    const html = render(layout({ narrow: true, drawerOpen: true }));
    expect(html).toContain('data-open="true"');
    expect(html).not.toMatch(/<div[^>]*id="sidebar-panel"[^>]*inert/);
    expect(html).toContain('aria-label="Cerrar menú"');
  });

  it('menú de usuario: disparador con aria-expanded/aria-controls y cortina oculta', () => {
    const html = render(layout());
    expect(html).toContain('sidebar-user-trigger');
    expect(html).toMatch(/aria-haspopup="true"/);
    expect(html).toContain('Cerrar sesión');
    expect(html).toMatch(/class="sidebar-curtain"[^>]*hidden|hidden=""[^>]*class="sidebar-curtain"|sidebar-curtain[^>]*hidden/);
  });
});
