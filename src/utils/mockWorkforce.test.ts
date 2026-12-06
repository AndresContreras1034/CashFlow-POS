import { describe, expect, it } from 'vitest';
import { getMockWorkersForMonth, MOCK_WORKER_MONTHS } from './mockWorkforce';

describe('monthly mock workforce', () => {
  it('provides a consistent worker roster for every month of 2026', () => {
    expect(MOCK_WORKER_MONTHS).toHaveLength(12);
    const workerIds = getMockWorkersForMonth(MOCK_WORKER_MONTHS[0].id).map(worker => worker.id);
    for (const month of MOCK_WORKER_MONTHS) {
      expect(getMockWorkersForMonth(month.id).map(worker => worker.id)).toEqual(workerIds);
    }
  });

  it('marks December as a partial reporting period', () => {
    const december = MOCK_WORKER_MONTHS[11];
    expect(december.label).toContain('al día 6');
    expect(december.salesFactor).toBeLessThan(0.25);
  });
});
