import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AgendaBody, AgendaSection, type AgendaData } from './AgendaSection';
import { InformesTabs, parseInformesSection, sectionsForRole } from './InformesTabs';
import { makeProgress, visitMark, type Agenda } from '../../utils/agenda';
import { agendaQualityText } from '../../utils/agendaStatus';

const plain = (html: string) => html.replace(/<!-- -->/g, '');
const store = (id: string, name: string) => ({ id, name, address: 'Calle 1', municipality: 'Cota', coordinates: [4.8, -74.1] as [number, number] });
const stores = [store('s1', 'La Esquina'), store('s2', 'El Parque')];
const none = { visitMarks: new Set<string>(), taskMarks: new Set<string>(), deliveries: [] };

const agenda = (role: Agenda['role']): Agenda => ({
  version: 1, workerId: 'w1', role, updatedAt: '2026-12-21T10:00:00-05:00',
  weeks: {
    '1': [{ id: 'v1', kind: 'visit', storeId: 's1', position: 1 }],
    '2': [
      { id: 'v2', kind: 'visit', storeId: 's2', storeName: 'El Parque', position: 2 },
      { id: 't1', kind: 'task', text: 'Cobrar <b>cartera</b>', position: 1 },
      { id: 'd1', kind: 'delivery', saleId: 'sale-1', saleRef: 'F-100', storeName: 'La Esquina', amountDue: 1250000, position: 3 },
    ],
    '3': [{ id: 'v3', kind: 'visit', storeId: 's1', position: 1 }], '4': [], '5': [], '6': [], '7': [],
  },
});
const data = (role: Agenda['role'], marks: string[] = []): AgendaData => ({
  agenda: agenda(role), firstDay: '2026-12-21', deliveries: [],
  progress: makeProgress({ ...none, visitMarks: new Set(marks) }),
});
const render = (value: AgendaData | null, selected = '2026-12-22') => plain(renderToString(
  <MemoryRouter>
    <AgendaBody data={value} today="2026-12-22" selected={selected} onSelect={() => undefined} stores={stores} workerId="w1" onTask={() => undefined} />
  </MemoryRouter>,
));

describe('Agenda del trabajador', () => {
  it('H-21: avisa cuántas entradas dañadas se omitieron', () => {
    const html = plain(renderToString(
      <MemoryRouter>
        <AgendaBody data={data('seller')} today="2026-12-22" selected="2026-12-22" onSelect={() => undefined} stores={stores} workerId="w1" onTask={() => undefined} qualityNote={agendaQualityText({ skipped: 3, trimmed: 0 })} />
      </MemoryRouter>,
    ));
    expect(html).toContain('3 entradas de agenda dañadas omitidas');
    expect(render(data('seller'))).not.toContain('dañadas omitidas');
  });

  it('H-05: una entrega que el PC rechazó muestra el motivo, no dice «Enviado» y se puede marcar de nuevo', () => {
    const delivered = {
      id: 'r-1', workerId: 'w1', saleId: 'sale-1', entryDay: '2026-12-22', status: 'delivered' as const, at: '2026-12-22T15:00:00.000Z', sentExportId: 'exp-1',
    };
    const withState = (pcStates?: AgendaData['pcStates']) => plain(renderToString(
      <MemoryRouter>
        <AgendaBody data={{ ...data('deliverer'), deliveries: [delivered], pcStates }} today="2026-12-22" selected="2026-12-22" onSelect={() => undefined} stores={stores} workerId="w1" onTask={() => undefined} />
      </MemoryRouter>,
    ));
    const rejected = withState({ 'r-1': { resultId: 'r-1', status: 'rejected', note: 'La venta no existe o está anulada' } });
    expect(rejected).toContain('El PC no pudo guardar esta entrega: La venta no existe o está anulada');
    expect(rejected).toContain('Marcar de nuevo');
    expect(rejected).not.toContain('Enviado a la oficina');
    // Sin marca (PC viejo o resuelta): igual que hoy.
    const normal = withState(undefined);
    expect(normal).toContain('Enviado a la oficina');
    expect(normal).not.toContain('El PC no pudo');
  });

  it('sin agenda publicada: estado vacío honesto', () => {
    expect(render(null)).toContain('Tu oficina aún no te asignó agenda');
  });

  it('vendedor: Hoy ordenado por position, Atrasado, Mañana y los siete días', () => {
    const html = render(data('seller'));
    expect(html).toContain('aria-label="Atrasado"');
    expect(html).toContain('La Esquina'); // visita del lunes (atrasada) con el nombre de la tienda asignada
    expect(html).toContain('Mañana');
    expect(html.indexOf('Cobrar')).toBeLessThan(html.indexOf('El Parque')); // position 1 antes que 2
    for (const day of ['Lunes', 'Martes', 'Domingo']) expect(html).toContain(day);
    // iniciar la venta de esa tienda con el flujo actual
    expect(html).toContain('href="/sales?store=s1"');
  });

  it('el texto de la oficina se muestra como texto plano (escapado)', () => {
    const html = render(data('seller'));
    expect(html).toContain('Cobrar &lt;b&gt;cartera&lt;/b&gt;');
    expect(html).not.toContain('<b>cartera</b>');
  });

  it('lo ya vendido hoy sale como Hecha y lo del lunes cumplido deja de estar atrasado', () => {
    const html = render(data('seller', [visitMark('2026-12-22', 's2'), visitMark('2026-12-21', 's1')]));
    expect(html).toContain('Hecha');
    expect(html).not.toContain('aria-label="Atrasado"');
    expect(html).toContain('Faltan 2 de 3');
  });

  it('un cliente en varios días aparece en cada uno', () => {
    const lunes = render(data('seller'), '2026-12-21');
    const miercoles = render(data('seller'), '2026-12-23');
    expect(lunes).toContain('La Esquina');
    expect(miercoles).toContain('La Esquina');
    expect(miercoles).toContain('Volver a hoy');
  });

  it('entregador: botones Entregado / No entregado, referencia y monto a cobrar', () => {
    const html = render(data('deliverer'));
    expect(html).toContain('Entregado');
    expect(html).toContain('No entregado');
    expect(html).toContain('Pedido F-100');
    expect(html).toContain('A cobrar');
    expect(html).toContain('12.500');
    // el entregador no inicia ventas desde su agenda
    expect(html).not.toContain('/sales?store=');
  });

  it('vendedor no ve el modo entregador (sin botones de entrega)', () => {
    const html = render(data('seller'));
    expect(html).not.toContain('>Entregado<');
    expect(html).toContain('F-100');
  });

  it('fuera del celular dice que es del celular, sin datos inventados', () => {
    const html = renderToString(<MemoryRouter><AgendaSection worker={{ id: 'w1', name: 'A' }} stores={[]} /></MemoryRouter>);
    expect(html).toContain('Disponible en la app del celular');
  });

  it('las pestañas: el vendedor ve todas; el entregador solo Agenda y Devoluciones', () => {
    expect(sectionsForRole('seller').map(section => section.key)).toEqual(['resumen', 'agenda', 'hoy', 'semana', 'devoluciones', 'visita']);
    expect(sectionsForRole('deliverer').map(section => section.key)).toEqual(['agenda', 'devoluciones']);
    expect(parseInformesSection('visita', 'deliverer')).toBe('agenda');
    expect(parseInformesSection('agenda', 'seller')).toBe('agenda');
    expect(parseInformesSection('nada')).toBe('resumen');
    const html = renderToString(<MemoryRouter><InformesTabs active="agenda" role="deliverer" /></MemoryRouter>);
    expect(html).toContain('Agenda');
    expect(html).not.toContain('Visitas');
  });
});
