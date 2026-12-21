import { describe, expect, it } from 'vitest';
import { buildLiveDay } from './liveDay';

describe('lo de hoy en vivo', () => {
  it('solo lleva lo de hoy en Colombia, con el nombre de la tienda', () => {
    const sale = (created_at: string, status = 'completed') => ({
      created_at, status, store_id: '1', total: 500000, items: [{ quantity: 2 }, { quantity: 1 }],
    });
    const live = buildLiveDay(
      'V001',
      // 02:00 UTC del 22 todavía es el 21 en Colombia.
      [sale('2026-12-22T02:00:00Z'), sale('2026-12-20T15:00:00Z'), sale('2026-12-21T15:00:00Z', 'voided')] as never,
      [{ report_date: '2026-12-21', submitted_at: '2026-12-21T16:00:00Z', store_id: '1', outcome: 'closed' }] as never,
      [{ id: '1', name: 'La Esquina' }] as never,
      new Date('2026-12-22T03:00:00Z'),
    );
    expect(live.day).toBe('2026-12-21');
    expect(live.sales).toEqual([{ at: '2026-12-22T02:00:00Z', store: 'La Esquina', total: 500000, items: 3 }]);
    expect(live.visits).toHaveLength(1);
  });
});
