import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgendaDay, AgendaView } from '../../services/agenda.service';
import { DayCard } from './AgendaTab';
import type { RouteStore } from '../../utils/routes';
import { ResultBadge } from './ResultBadge';

const view = (over: Partial<AgendaView> = {}): AgendaView => ({
  worker_id: 'ana', driver_id: null, name: 'Ana', role: 'seller', publishable: true, days: [],
  assignable_stores: [{ customer_id: 1, name: 'Tienda Uno', address: null }, { customer_id: 2, name: 'Tienda Dos', address: null }],
  ...over,
});

const day = (over: Partial<AgendaDay> = {}): AgendaDay => ({ weekday: 1, items: [], deliveries: [], ...over });

const html = (d: AgendaDay, v = view()) => renderToString(<DayCard day={d} view={v} busy={false} onSave={() => {}} onCopy={() => {}} />);

describe('agenda por día', () => {
  it('un día vacío lo dice sin inventar nada', () => {
    const out = html(day());
    expect(out).toContain('Lunes');
    expect(out).toContain('Sin nada asignado');
    expect(out).toContain('Nada asignado este día.');
    expect(out).not.toContain('Copiar a…');
  });

  it('muestra visitas, pendientes y entregas con su estado, sin IVA', () => {
    const out = html(day({
      items: [
        { id: 'a', kind: 'visit', store_id: 1, store_name: 'Tienda Uno', text: null, active: true },
        { id: 'b', kind: 'task', store_id: null, store_name: null, text: 'cobrar factura a X', active: true },
      ],
      deliveries: [{
        sale_id: 9, date: '2026-12-22', store_id: 2, store_name: 'Tienda Dos', sale_ref: '#9', amount_due: 25000,
        route_name: 'Norte', result_status: 'not_delivered',
      }],
    }));
    expect(out).toContain('1 visita · 1 pendiente · 1 entrega');
    expect(out).toContain('cobrar factura a X');
    expect(out).toContain('#9');
    expect(out).toContain('No entregada');
    expect(out).toContain('Copiar a…');
    expect(out).not.toMatch(/IVA/i);
    // Tienda Uno ya está este día: no se ofrece otra vez.
    expect(out).not.toContain('<option value="1">Tienda Uno</option>');
    expect(out).toContain('<option value="2">Tienda Dos</option>');
  });

  it('un entregador sin celular solo ve sus entregas y no puede editar', () => {
    const out = html(day(), view({ publishable: false, worker_id: null, driver_id: 3, role: 'deliverer' }));
    expect(out).toContain('Sin entregas programadas este día.');
    expect(out).not.toContain('＋ Visita');
  });

  it('el estado de una entrega: pendiente, entregada y no entregada con motivo', () => {
    expect(renderToString(<ResultBadge result={undefined} />)).toContain('Pendiente');
    const done = renderToString(<ResultBadge result={{ sale_id: 1, status: 'delivered', reason: null, note: null, at: '2026-12-22T15:30:00Z', collected: 5000, worker_name: 'Beto' }} />);
    expect(done).toContain('Entregada');
    expect(done).toContain('Beto');
    const failed = renderToString(<ResultBadge result={{ sale_id: 1, status: 'not_delivered', reason: 'closed', note: '<b>x</b>', at: '2026-12-22T15:30:00Z', collected: null, worker_name: 'Beto' }} />);
    expect(failed).toContain('No entregada: Tienda cerrada');
    expect(failed).not.toContain('<b>x</b>');
  });
});

describe('Agregar tiendas al día (R-2)', () => {
  const store = (id: number, workerId: string | null): RouteStore =>
    ({ id: String(id), name: `T${id}`, address: '', municipality: 'Girardot', coordinates: null, workerId });
  const withPicker = (stores: RouteStore[]) => renderToString(
    <DayCard day={day()} view={view()} busy={false} onSave={() => {}} onCopy={() => {}} onAddStores={() => {}} allStores={stores} />,
  );

  it('ofrece el botón cuando hay tiendas propias o libres', () => {
    expect(withPicker([store(1, 'ana'), store(2, 'luis')])).toContain('Agregar tiendas al día…');
  });

  it('sin tiendas por agregar (solo de otro trabajador) lo dice y lo deshabilita', () => {
    const out = withPicker([store(2, 'luis')]);
    expect(out).toContain('No hay tiendas por agregar');
    expect(out).toContain('disabled');
  });

  it('sin la nueva función el día se ve como antes', () => {
    expect(html(day())).not.toContain('Agregar tiendas al día');
  });
});

describe('qué hace cada día (ROL-02)', () => {
  const withRole = (d: AgendaDay, v = view()) =>
    renderToString(<DayCard day={d} view={v} busy={false} onSave={() => {}} onCopy={() => {}} onRole={() => {}} />);

  it('ofrece vendedor, entregador y ambos; los de reparto exigen vínculo', () => {
    const out = withRole(day());
    expect(out).toContain('Hoy trabaja como');
    expect(out).toContain('Como siempre (Vendedor)');
    expect(out).toMatch(/<option value="deliverer" disabled="">Entregador<\/option>/);
    const linked = withRole(day(), view({ driver_id: 3 }));
    expect(linked).toContain('Como siempre (Entregador)');
    expect(linked).not.toMatch(/<option value="deliverer" disabled/);
  });

  it('muestra el aviso cuando el rol no cuadra con las entregas', () => {
    const out = withRole(
      day({ deliveries: [{ sale_id: 1, date: '2026-12-21', store_id: 1, store_name: 'T', sale_ref: '#1', amount_due: 0, route_name: 'N', result_status: null }] }),
      view({ driver_id: 3, day_roles: { '1': 'seller' } }),
    );
    expect(out).toContain('Vendedor con 1 entrega');
  });

  it('sin onRole (pantallas viejas) no aparece el selector', () => {
    expect(html(day())).not.toContain('Hoy trabaja como');
  });
});
