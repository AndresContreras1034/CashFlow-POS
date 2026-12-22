import { describe, expect, it } from 'vitest';
import type { AgendaDay, AgendaEntry } from '../services/agenda.service';
import { checkTask, reorder, resultLabel, resultTone, summarizeDay, toInput } from './agenda';

const entry = (kind: 'visit' | 'task', n: number): AgendaEntry => ({
  id: `id-${n}`, kind, store_id: kind === 'visit' ? n : null, store_name: null, text: kind === 'task' ? 't' : null, active: true,
});

describe('agenda', () => {
  it('valida el texto de un pendiente', () => {
    expect(checkTask('   ')).toEqual({ error: 'Escribe el pendiente.' });
    expect(checkTask('  cobrar   factura a X ')).toEqual({ text: 'cobrar factura a X' });
    expect('error' in checkTask('x'.repeat(301))).toBe(true);
  });

  it('reordena sin mutar y con límites', () => {
    const base = ['a', 'b', 'c'];
    expect(reorder(base, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(reorder(base, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(reorder(base, 1, 1)).toEqual(base);
    expect(reorder(base, 5, 0)).toEqual(base);
    expect(base).toEqual(['a', 'b', 'c']);
  });

  it('resume el día', () => {
    const day: AgendaDay = { weekday: 1, items: [entry('visit', 1), entry('visit', 2), entry('task', 3)], deliveries: [] };
    expect(summarizeDay(day)).toBe('2 visitas · 1 pendiente');
    expect(summarizeDay({ weekday: 2, items: [], deliveries: [] })).toBe('Sin nada asignado');
    expect(summarizeDay({ ...day, items: [], deliveries: [{} as never] })).toBe('1 entrega');
  });

  it('conserva el id al guardar', () => {
    expect(toInput(entry('visit', 4))).toEqual({ id: 'id-4', kind: 'visit', store_id: 4, text: null, active: true });
  });

  it('nombra el estado de una entrega', () => {
    expect(resultLabel(null)).toBe('Pendiente');
    expect(resultLabel({ status: 'delivered', reason: null })).toBe('Entregada');
    expect(resultLabel({ status: 'not_delivered', reason: 'closed' })).toBe('No entregada: Tienda cerrada');
    expect(resultLabel({ status: 'not_delivered', reason: null })).toBe('No entregada');
    expect(resultTone(null)).toBe('wait');
    expect(resultTone({ status: 'delivered' })).toBe('ok');
    expect(resultTone({ status: 'not_delivered' })).toBe('bad');
  });
});
