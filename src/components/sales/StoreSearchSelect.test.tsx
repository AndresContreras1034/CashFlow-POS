import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RouteStore } from '../../utils/routeStores';
import { pickStores } from '../../utils/storePicker';
import { MAX_SHOWN, StoreSearchSelect } from './StoreSearchSelect';

const store = (id: string, name: string, municipality = 'Cota'): RouteStore =>
  ({ id, name, address: 'Calle 1', municipality, coordinates: [4.8, -74.1] });

describe('StoreSearchSelect', () => {
  it('sin elegir muestra buscador y las tiendas por nombre', () => {
    const html = renderToString(<StoreSearchSelect stores={[store('2', 'Zeta'), store('1', 'Álamo')]} value="" onChange={() => undefined} />);
    expect(html).toContain('type="search"');
    expect(html.indexOf('Álamo')).toBeLessThan(html.indexOf('Zeta'));
    expect(html).not.toContain('<select');
  });
  it('con tienda elegida muestra su nombre y «Cambiar»', () => {
    const html = renderToString(<StoreSearchSelect stores={[store('1', 'La Esquina')]} value="1" onChange={() => undefined} />);
    expect(html).toContain('La Esquina');
    expect(html).toContain('Cambiar');
    expect(html).not.toContain('type="search"');
  });
  it('sin tiendas explica qué pasa', () => {
    expect(renderToString(<StoreSearchSelect stores={[]} value="" onChange={() => undefined} emptyText="Aún no tienes tiendas." />)).toContain('Aún no tienes tiendas.');
  });
  it('con 60 tiendas dibuja solo las primeras y lo dice', () => {
    const many = Array.from({ length: 60 }, (_, index) => store(String(index), `Tienda ${String(index).padStart(2, '0')}`));
    const html = renderToString(<StoreSearchSelect stores={many} value="" onChange={() => undefined} />);
    expect((html.match(/<li/g) ?? []).length).toBe(MAX_SHOWN);
    expect(html).toContain('escribe más para acotar');
  });
  it('la búsqueda ignora tildes y exige todas las palabras', () => {
    const list = [store('1', 'José Pérez', 'Cota'), store('2', 'Jose Gómez', 'Chía')];
    expect(pickStores(list, { query: 'jose perez', municipality: '', visited: new Set() }).map(item => item.id)).toEqual(['1']);
  });
  it('busca por teléfono y barrio (sin tildes) además del nombre', () => {
    const rich: RouteStore[] = [
      { ...store('1', 'La Esquina'), phone: '300 123 4567', neighborhood: 'Santa Íñez' },
      store('2', 'El Faro'),
    ];
    const ids = (query: string) => pickStores(rich, { query, municipality: '', visited: new Set() }).map(item => item.id);
    expect(ids('3001234567')).toEqual(['1']);
    expect(ids('santa inez')).toEqual(['1']);
  });
});
