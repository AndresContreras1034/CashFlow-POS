// Humo de las pantallas más usadas que no tenían prueba: se dibujan sin romper (primer pintado, sin datos),
// muestran lo esencial y TODO botón es type="button" (nunca envía un formulario por accidente ni dobla una acción).
// Los clics y el doble clic reales necesitan un DOM (jsdom + testing-library): no están en las dependencias y no se
// agregan; el «sin doble clic» de las acciones lo prueba `utils/actionRunner.test.ts` (una acción en curso no se repite).
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.mock('../context/AppContext', () => ({
  useSettings: () => ({ settings: { timezone: 'America/Bogota', currency_decimals: 0, currency_code: 'COP', business_name: 'Tienda' } }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => null, open: async () => null }));
vi.mock('../components/customers/CustomerPicker', () => ({ CustomerPicker: () => null }));
// Leaflet toca `window` al importarse: los mapas no hacen falta para el primer pintado.
vi.mock('../components/customers/CustomersMap', () => ({ default: () => null, CustomersMap: () => null }));
vi.mock('../components/customers/LocationPicker', () => ({ default: () => null, LocationPicker: () => null }));
vi.mock('../components/workers/WorkdayRouteSummary', () => ({ default: () => null, WorkdayRouteSummary: () => null }));
vi.mock('../components/workers/WorkerStoresMap', () => ({ default: () => null, WorkerStoresMap: () => null }));

import SalesHistory from './SalesHistory/SalesHistory';
import { Inventory } from './Inventory/Inventory';
import Customers from './Customers/Customers';
import Suppliers from './Suppliers/Suppliers';
import SupplierPurchases from './SupplierPurchases/SupplierPurchases';
import Returns from './Returns/Returns';
import { Audit } from './Audit/Audit';
import Workers from './Workers/Workers';

const render = (page: React.ReactElement) =>
  renderToStaticMarkup(<MemoryRouter initialEntries={['/']}>{page}</MemoryRouter>);

/** Botones sin `type`: en un formulario enviarían la página (y un doble clic repetiría la acción). */
function buttonsWithoutType(html: string): string[] {
  return (html.match(/<button\b[^>]*>/g) ?? []).filter(tag => !/\stype="(button|submit|reset)"/.test(tag));
}

const PAGES: Array<[string, () => React.ReactElement, string]> = [
  ['Historial de ventas', () => <SalesHistory />, 'Historial de ventas'],
  ['Inventario', () => <Inventory />, 'inv-page'],
  ['Clientes', () => <Customers />, 'Clientes'],
  ['Proveedores', () => <Suppliers />, 'Proveedores'],
  ['Compras', () => <SupplierPurchases />, 'Compras'],
  ['Devoluciones', () => <Returns />, 'Devoluciones'],
  ['Auditoría', () => <Audit />, 'Auditor'],
  ['Equipo', () => <Workers />, 'Equipo'],
];

describe('pantallas principales: primer pintado', () => {
  for (const [name, page, title] of PAGES) {
    it(`${name}: se dibuja, lleva su título y ningún botón queda sin type`, () => {
      const html = render(page());
      expect(html.length).toBeGreaterThan(200);
      expect(html).toContain(title);
      expect(buttonsWithoutType(html)).toEqual([]);
      // Nada de textos de error de programación a la vista en el primer pintado.
      expect(html).not.toMatch(/undefined|\[object Object\]|NaN/);
    });
  }
});
