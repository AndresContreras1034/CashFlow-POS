import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { InformesTabs, parseInformesSection } from './InformesTabs';
import { ReturnsSection } from './ReturnsSection';
import { TodaySection } from './TodaySection';
import { WeekSection } from './WeekSection';

const store = (id: string, name: string) => ({ id, name, address: 'Calle 1', municipality: 'Cota', coordinates: [4.8, -74.1] as [number, number] });

describe('pestaña Informes', () => {
  it('muestra las cuatro secciones y marca la activa', () => {
    const html = renderToString(<MemoryRouter><InformesTabs active="semana" /></MemoryRouter>);
    for (const label of ['Hoy', 'Mi semana', 'Devoluciones', 'Visitas']) expect(html).toContain(label);
    expect(html).toMatch(/is-active[^>]*aria-current="page"[^>]*>Mi semana|aria-current="page"[^>]*>Mi semana/);
    expect(parseInformesSection('nada')).toBe('resumen');
    expect(parseInformesSection('visita')).toBe('visita');
  });

  it('«Hoy» cuenta tiendas atendidas y lista las pendientes', () => {
    const stores = [store('1', 'La Esquina'), store('2', 'El Parque')];
    const status = new Map([['1', { label: 'Venta hoy', tone: 'done' as const }], ['2', { label: 'Pendiente', tone: 'pending' as const }]]);
    const html = renderToString(<MemoryRouter><TodaySection stores={stores} status={status} sold={{ count: 2, total: 150_000 }} /></MemoryRouter>);
    expect(html.replace(/<!-- -->/g, '')).toContain('1 de 2');
    expect(html).toContain('Faltan 1');
    expect(html).toContain('El Parque');
    expect(html).toContain('role="progressbar"');
  });

  it('«Hoy» sin tiendas explica qué hacer en vez de mostrar ceros', () => {
    const html = renderToString(<MemoryRouter><TodaySection stores={[]} status={new Map()} sold={{ count: 0, total: 0 }} /></MemoryRouter>);
    expect(html).toContain('Aún no tienes tiendas en tu ruta');
  });

  it('fuera del celular, devoluciones y semana dicen que son del celular (sin datos inventados)', () => {
    const returns = renderToString(<ReturnsSection worker={{ id: 'w1', name: 'A' }} stores={[]} />);
    const week = renderToString(<MemoryRouter><WeekSection workerId="w1" /></MemoryRouter>);
    expect(returns).toContain('Disponible en la app del celular');
    expect(week).toContain('Disponible en la app del celular');
  });
});
