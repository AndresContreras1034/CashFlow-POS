import { describe, expect, it } from 'vitest';
import {
  AgendaError, buildAgendaView, entriesOfDay, makeProgress, parseAgenda, taskMark, visitMark, weekdayNumber,
  type Agenda, type AgendaEntry,
} from './agenda';
import { colombiaDay } from './liveDay';

const entry = (id: string, patch: Partial<AgendaEntry> & Pick<AgendaEntry, 'kind' | 'position'>): AgendaEntry => ({ id, ...patch });
const file = (patch: Record<string, unknown> = {}, weeks: Record<string, unknown[]> = {}) => JSON.stringify({
  version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-21T10:00:00-05:00', weeks, ...patch,
});
const none = { visitMarks: new Set<string>(), taskMarks: new Set<string>(), deliveries: [] };

describe('parseAgenda', () => {
  it('acepta una agenda válida y ordena por position al leerla', () => {
    const { agenda, skipped } = parseAgenda(file({}, { '1': [
      { id: 'b', kind: 'task', text: 'Cobrar cartera', position: 2 },
      { id: 'a', kind: 'visit', storeId: 's1', storeName: 'La Esquina', position: 1 },
    ] }));
    expect(skipped).toBe(0);
    expect(agenda.role).toBe('seller');
    expect(agenda.weeks['3']).toEqual([]);
    expect(entriesOfDay(agenda, '2026-12-21').map(item => item.id)).toEqual(['a', 'b']);
  });

  it('rechaza versión, rol, fecha, trabajador y formas inválidas con mensaje en español', () => {
    expect(() => parseAgenda(file({ version: 2 }))).toThrow(AgendaError);
    expect(() => parseAgenda(file({ version: 2 }))).toThrow(/versión/);
    expect(() => parseAgenda(file({ role: 'admin' }))).toThrow(/vendedor o entregador/);
    expect(() => parseAgenda(file({ updatedAt: 'ayer' }))).toThrow(/fecha/);
    expect(() => parseAgenda(file({ workerId: '' }))).toThrow(/trabajador/);
    expect(() => parseAgenda('no es json')).toThrow(/JSON/);
    expect(() => parseAgenda('[]')).toThrow(/formato/);
    expect(() => parseAgenda(file({ weeks: [] }))).toThrow(/días/);
    expect(() => parseAgenda(file({}, { '1': 'x' as unknown as unknown[] }))).toThrow(/lista/);
    expect(() => parseAgenda(file(), 'otro')).toThrow(/otro trabajador/);
  });

  it('omite entradas dañadas sin tumbar el resto y cuenta cuántas', () => {
    const { agenda, skipped } = parseAgenda(file({}, { '2': [
      { id: 'ok', kind: 'task', text: 'Llamar', position: 1 },
      { id: 'sin-texto', kind: 'task', position: 2 },
      { id: 'visita-vacia', kind: 'visit', position: 3 },
      { id: 'entrega-sin-venta', kind: 'delivery', position: 4 },
      { id: 'tipo', kind: 'otro', position: 5 },
      { id: 'monto', kind: 'delivery', saleId: 'v1', amountDue: 10.5, position: 6 },
      { id: 'neg', kind: 'delivery', saleId: 'v1', amountDue: -1, position: 7 },
      { id: 'pos', kind: 'task', text: 'x', position: -1 },
      { id: 'largo', kind: 'task', text: 'x'.repeat(501), position: 8 },
      { id: 'ok', kind: 'task', text: 'duplicado', position: 9 },
      'basura', null,
    ] }));
    expect(agenda.weeks['2'].map(item => item.id)).toEqual(['ok']);
    expect(skipped).toBe(11);
  });

  it('H-21: pasarse de 200 entradas en un día NO rechaza la agenda: se queda con las primeras y avisa cuántas sobraron', () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ id: `t${index}`, kind: 'task', text: 'x', position: 250 - index }));
    const { agenda, trimmed, skipped } = parseAgenda(file({}, { '1': many, '2': [{ id: 'ok', kind: 'task', text: 'otro día', position: 1 }] }));
    expect(agenda.weeks['1']).toHaveLength(200);
    expect(agenda.weeks['1'][0].position).toBe(1); // se quedan las de menor posición
    expect(agenda.weeks['2']).toHaveLength(1); // los demás días siguen igual
    expect(trimmed).toBe(50);
    expect(skipped).toBe(0);
  });

  it('H-21: el máximo total (1000) también recorta en vez de rechazar', () => {
    const day = (prefix: string) => Array.from({ length: 200 }, (_, index) => ({ id: `${prefix}${index}`, kind: 'task', text: 'x', position: index }));
    const { agenda, trimmed } = parseAgenda(file({}, { '1': day('a'), '2': day('b'), '3': day('c'), '4': day('d'), '5': day('e'), '6': day('f') }));
    expect(Object.values(agenda.weeks).reduce((sum, list) => sum + list.length, 0)).toBe(1000);
    expect(trimmed).toBe(200);
  });

  it('respeta el tamaño máximo del archivo', () => {
    expect(() => parseAgenda(' '.repeat(600 * 1024))).toThrow(/grande/);
  });

  it('H-21: las dañadas se cuentan aparte de las sobrantes', () => {
    const { skipped, trimmed } = parseAgenda(file({}, { '1': [{ id: 'a', kind: 'task', text: 'x', position: 1 }, { kind: 'task' }, 'basura'] }));
    expect({ skipped, trimmed }).toEqual({ skipped: 2, trimmed: 0 });
  });

  it('H-05: lee deliveryResultStates (rejected/resolved) y descarta lo dañado sin tumbar la agenda; ausente = sin campo', () => {
    const states = [
      { resultId: '11111111-1111-4111-8111-111111111111', saleId: 41, status: 'rejected', note: 'La venta no existe o está anulada', at: '2026-12-23T13:20:00Z' },
      { resultId: '22222222-2222-4222-8222-222222222222', status: 'resolved', note: 'Se registró a mano' },
      { resultId: '33333333-3333-4333-8333-333333333333', status: 'otra' },
      { status: 'rejected' },
      'basura',
    ];
    const { agenda } = parseAgenda(file({ deliveryResultStates: states }, {}));
    expect(agenda.deliveryResultStates).toEqual([
      { resultId: '11111111-1111-4111-8111-111111111111', saleId: '41', status: 'rejected', note: 'La venta no existe o está anulada', at: '2026-12-23T13:20:00Z' },
      { resultId: '22222222-2222-4222-8222-222222222222', status: 'resolved', note: 'Se registró a mano' },
    ]);
    expect(parseAgenda(file({}, {})).agenda.deliveryResultStates).toBeUndefined();
    expect(parseAgenda(file({ deliveryResultStates: 'no es lista' }, {})).agenda.deliveryResultStates).toBeUndefined();
  });

  it('el texto es plano: solo se limpian caracteres de control; nada se ejecuta', () => {
    const { agenda } = parseAgenda(file({}, { '1': [{ id: 'x', kind: 'task', text: '<img src=x onerror=alert(1)>\n\u0007hola', position: 1 }] }));
    expect(agenda.weeks['1'][0].text).toBe('<img src=x onerror=alert(1)> hola');
  });

  it('acepta entrega con monto en centavos', () => {
    const { agenda } = parseAgenda(file({ role: 'deliverer' }, { '5': [{ id: 'd', kind: 'delivery', saleId: 'v9', saleRef: 'F-100', storeName: 'Tienda', amountDue: 1250000, position: 0 }] }));
    expect(agenda.weeks['5'][0]).toMatchObject({ kind: 'delivery', saleId: 'v9', amountDue: 1250000, saleRef: 'F-100' });
  });
});

describe('día de la semana en Bogotá', () => {
  it('1 = lunes … 7 = domingo', () => {
    expect(weekdayNumber('2026-12-21')).toBe(1);
    expect(weekdayNumber('2026-12-27')).toBe(7);
    expect(weekdayNumber('2026-12-28')).toBe(1);
  });
  it('domingo 23:30 en Bogotá sigue siendo domingo; lunes 00:30 ya es lunes', () => {
    expect(weekdayNumber(colombiaDay(new Date('2026-12-28T04:30:00Z').getTime()))).toBe(7); // dom 27, 23:30 Bogotá
    expect(weekdayNumber(colombiaDay(new Date('2026-12-28T05:30:00Z').getTime()))).toBe(1); // lun 28, 00:30 Bogotá
  });
});

describe('vista de la agenda', () => {
  const agenda: Agenda = {
    version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-21T10:00:00-05:00',
    weeks: {
      '1': [entry('v-lun', { kind: 'visit', storeId: 's1', storeName: 'Esquina', position: 2 }), entry('t-lun', { kind: 'task', text: 'Cobrar', position: 1 })],
      '2': [entry('v-mar', { kind: 'visit', storeId: 's1', storeName: 'Esquina', position: 1 }), entry('v-mar2', { kind: 'visit', storeId: 's2', storeName: 'Parque', position: 3 })],
      '3': [entry('d-mie', { kind: 'delivery', saleId: 'sale-1', position: 1 }), entry('v-mie', { kind: 'visit', storeId: 's3', position: 0 })],
      '4': [entry('v-jue', { kind: 'visit', storeId: 's2', storeName: 'Parque', position: 1 })],
      '5': [], '6': [], '7': [],
    },
  };

  it('hoy ordena por position y marca hecho lo ya vendido o visitado hoy', () => {
    const progress = makeProgress({ ...none, visitMarks: new Set([visitMark('2026-12-22', 's2')]) });
    const view = buildAgendaView(agenda, '2026-12-22', progress, '2026-12-21');
    expect(view.today.map(item => [item.entry.id, item.done])).toEqual([['v-mar', false], ['v-mar2', true]]);
  });

  it('atrasado: solo visitas y entregas de días anteriores de esta semana sin cumplir (las tareas no)', () => {
    const progress = makeProgress(none);
    const view = buildAgendaView(agenda, '2026-12-23', progress, '2026-12-21');
    expect(view.overdue.map(item => item.entry.id)).toEqual(['v-lun', 'v-mar', 'v-mar2']);
    expect(view.today.map(item => item.entry.id)).toEqual(['v-mie', 'd-mie']);
    // lo cumplido ese día deja de estar atrasado
    const done = makeProgress({ ...none, visitMarks: new Set([visitMark('2026-12-21', 's1'), visitMark('2026-12-22', 's2')]) });
    expect(buildAgendaView(agenda, '2026-12-23', done, '2026-12-21').overdue.map(item => item.entry.id)).toEqual(['v-mar']);
  });

  it('no reclama como atrasado lo anterior al primer día con agenda', () => {
    const view = buildAgendaView(agenda, '2026-12-23', makeProgress(none), '2026-12-23');
    expect(view.overdue).toEqual([]);
  });

  it('un cliente en varios días aparece en cada uno, sin deduplicar', () => {
    const view = buildAgendaView(agenda, '2026-12-22', makeProgress(none), '2026-12-21');
    expect(view.today.some(item => item.entry.storeId === 's1')).toBe(true);
    expect(view.overdue.some(item => item.entry.storeId === 's1' && item.day === '2026-12-21')).toBe(true);
    // la venta del martes a s1 no tacha la visita del lunes ni al revés
    const progress = makeProgress({ ...none, visitMarks: new Set([visitMark('2026-12-22', 's1')]) });
    const next = buildAgendaView(agenda, '2026-12-22', progress, '2026-12-21');
    expect(next.today[0].done).toBe(true);
    expect(next.overdue.map(item => item.entry.id)).toEqual(['v-lun']);
  });

  it('mañana es vista previa y el domingo mira al lunes siguiente', () => {
    const view = buildAgendaView(agenda, '2026-12-22', makeProgress(none), '2026-12-21');
    expect(view.tomorrow.map(item => item.entry.id)).toEqual(['v-mie', 'd-mie']);
    expect(view.tomorrow.every(item => !item.done)).toBe(true);
    const sunday = buildAgendaView(agenda, '2026-12-27', makeProgress(none), '2026-12-21');
    expect(sunday.tomorrowDay).toBe('2026-12-28');
    expect(sunday.tomorrow.map(item => item.entry.id)).toEqual(['t-lun', 'v-lun']);
  });

  it('las tareas se marcan por día y entrega: entregada vale siempre, no entregada solo ese día', () => {
    const progress = makeProgress({
      ...none, taskMarks: new Set([taskMark('t-lun', '2026-12-21')]),
      deliveries: [{ saleId: 'sale-1', status: 'not_delivered', entryDay: '2026-12-23' }],
    });
    expect(progress.taskDone('t-lun', '2026-12-21')).toBe(true);
    expect(progress.taskDone('t-lun', '2026-12-28')).toBe(false);
    expect(progress.deliveryDone('sale-1', '2026-12-23')).toBe(true);
    expect(progress.deliveryDone('sale-1', '2026-12-24')).toBe(false);
    const delivered = makeProgress({ ...none, deliveries: [{ saleId: 'sale-1', status: 'delivered', entryDay: '2026-12-23' }] });
    expect(delivered.deliveryDone('sale-1', '2026-12-30')).toBe(true);
  });
});
