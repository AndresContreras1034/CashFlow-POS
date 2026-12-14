import { describe, expect, it } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import { staleWorkdays } from './unconfirmed';

const closed = (id: string, closedAt: string) =>
  ({ export_id: id, exported_at: closedAt, shift: { closed_at: closedAt } }) as unknown as WorkdayExport;

describe('staleWorkdays', () => {
  it('avisa solo de las jornadas cerradas hace 3 días o más', () => {
    const now = new Date('2026-12-14T12:00:00-05:00');
    const list = [closed('vieja', '2026-12-11T12:00:00-05:00'), closed('reciente', '2026-12-11T12:00:01-05:00')];

    expect(staleWorkdays(list, now).map(item => item.export_id)).toEqual(['vieja']);
    expect(staleWorkdays([], now)).toEqual([]);
  });
});
