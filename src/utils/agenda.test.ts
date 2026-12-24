import { describe, expect, it } from 'vitest';
import type { AgendaDay, AgendaEntry } from '../services/agenda.service';
import { checkTask, milliText, partialMissing, reorder, resultLabel, resultTone, summarizeDay, toInput } from './agenda';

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

describe('entrega parcial (QOE-10)', () => {
  const lines = [
    { lineId: '1', name: 'Arroz', ordered_milli: 3000, delivered_milli: 2000 },
    { lineId: '2', name: 'Aceite', ordered_milli: 2500, delivered_milli: 0 },
    { lineId: '3', name: 'Sal', ordered_milli: 1000, delivered_milli: 1000 },
  ];

  it('la etiqueta distingue parcial de completa', () => {
    expect(resultLabel({ status: 'delivered', reason: null, partial: true })).toBe('Entrega parcial');
    expect(resultLabel({ status: 'delivered', reason: null })).toBe('Entregada');
  });

  it('lista solo lo que faltó, con fracciones exactas', () => {
    expect(partialMissing({ partial: true, partial_items: lines })).toBe('Faltó: 1 Arroz; 2,5 Aceite');
    expect(partialMissing({ partial: false, partial_items: lines })).toBe('');
    expect(partialMissing({ partial: true, partial_items: null })).toBe('');
    expect(milliText(1500)).toBe('1,5');
    expect(milliText(1050)).toBe('1,05');
    expect(milliText(3000)).toBe('3');
  });
});

