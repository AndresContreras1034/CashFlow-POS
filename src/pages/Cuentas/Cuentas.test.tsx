import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.mock('../../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0 } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('../../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null }));

import Cuentas from './Cuentas';
import { CuentasSummary } from './CuentasSummary';
import Fiados from '../Fiados/Fiados';
import { Debts } from '../Debts/Debts';

const totals = {
  receivable: 150000, receivableOverdue: 40000, receivableOverdueCount: 2,
  payable: 90000, payableOverdue: 0, payableOverdueCount: 0,
};

describe('página Cuentas', () => {
  const page = (url: string) =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/cuentas/:tab?" element={<Cuentas />} /></Routes>
      </MemoryRouter>,
    );

  it('muestra el título, las dos pestañas y marca «Por cobrar» en /cuentas/cobrar', () => {
    const html = page('/cuentas/cobrar');
    expect(html).toContain('>Cuentas<');
    expect(html).toContain('Por cobrar · Fiados');
    expect(html).toContain('Por pagar · Deudas');
    expect(html).toMatch(/id="cuentas-tab-cobrar"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="cuentas-tab-pagar"[^>]*aria-selected="false"/);
    expect(html).toContain('Mostrando: Por cobrar · Fiados');
  });

  it('en /cuentas/pagar la pestaña activa es «Por pagar»', () => {
    const html = page('/cuentas/pagar?q=Dulces');
    expect(html).toMatch(/id="cuentas-tab-pagar"[^>]*aria-selected="true"/);
    expect(html).toContain('Mostrando: Por pagar · Deudas');
  });

  it('el resumen muestra «Me deben» y «Debo» por separado, con lo vencido en rojo', () => {
    const html = renderToStaticMarkup(
      <CuentasSummary totals={totals} error={null} loading={false} activeTab="cobrar" onSelect={() => undefined} onRetry={() => undefined} />,
    );
    expect(html).toContain('Me deben');
    expect(html).toContain('Debo');
    expect(html).toContain('cuentas-card--cobrar');
    expect(html).toContain('cuentas-card--pagar');
    expect(html).toContain('cuentas-card-overdue--danger'); // los fiados tienen vencidos
    expect(html).toContain('Nada vencido'); // las deudas no
  });

  it('el resumen ofrece reintentar si falla', () => {
    const html = renderToStaticMarkup(
      <CuentasSummary totals={null} error="sin conexión" loading={false} activeTab="pagar" onSelect={() => undefined} onRetry={() => undefined} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Reintentar');
  });
});

describe('contenido de cada pestaña (componentes reutilizados)', () => {
  const wrap = (el: React.ReactElement) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);

  it('«Por cobrar · Fiados» conserva su cabecera, exportación y botón de alta', () => {
    const html = wrap(<Fiados />);
    expect(html).toContain('Por cobrar · Fiados');
    expect(html).toContain('Exportar CSV');
    expect(html).toContain('Nuevo fiado');
    expect(html).toContain('Saldo por cobrar');
  });

  it('«Por pagar · Deudas» conserva su cabecera y botón de alta', () => {
    const html = wrap(<Debts />);
    expect(html).toContain('Por pagar · Deudas');
    expect(html).toContain('Nueva deuda');
  });
});

const sources = import.meta.glob<string>('/src/**/*.{ts,tsx,css}', { query: '?raw', import: 'default', eager: true });

describe('enlaces y rutas', () => {
  it('ninguna navegación interna usa ya /debts ni /fiados (solo el router, la tabla de redirección y la migración de atajos)', () => {
    const allowed = ['utils/cuentas.ts', 'utils/shortcuts.ts', 'routes/AppRouter.tsx'];
    const offenders = Object.entries(sources)
      .filter(([file]) => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file))
      .filter(([file]) => !allowed.some(a => file.endsWith(a)))
      .filter(([, text]) => /['"`](\/debts|\/fiados)\b/.test(text))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('el router conserva /debts y /fiados como redirecciones y declara /cuentas/:tab?', () => {
    const router = sources['/src/routes/AppRouter.tsx'];
    expect(router).toContain('path="/cuentas/:tab?"');
    expect(router).toMatch(/path="\/debts" element=\{<LegacyCuentasRedirect/);
    expect(router).toMatch(/path="\/fiados" element=\{<LegacyCuentasRedirect/);
  });

  it('los totales de «Me deben» salen de la suma en la base, no de la lista cortada en 2.000', () => {
    const page = sources['/src/pages/Cuentas/Cuentas.tsx'];
    expect(page).toContain('getFiadoTotals');
    expect(page).not.toContain('listFiados');
    expect(page).not.toMatch(/summarize\(/);
    expect(sources['/src/services/fiados.service.ts']).toContain("invoke('get_fiado_totals'");
  });

  it('el CSS de la página usa rem para el texto', () => {
    expect(sources['/src/pages/Cuentas/Cuentas.css']).not.toMatch(/font-size:[^;]*px/);
  });
});
