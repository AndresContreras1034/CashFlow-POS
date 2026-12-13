import { describe, expect, it } from 'vitest';
import { isWorkdayReceived } from './workdayImport.service';

const rejected = (retryable: boolean) => ({ source_sale_id: 's1', reason: 'x', retryable });

describe('isWorkdayReceived', () => {
  it('recibe la jornada sin rechazos', () => {
    expect(isWorkdayReceived({ rejected: [] })).toBe(true);
  });

  it('recibe la jornada si solo quedan rechazos definitivos', () => {
    expect(isWorkdayReceived({ rejected: [rejected(false)] })).toBe(true);
  });

  it('no la recibe si queda algo que se puede arreglar y reimportar', () => {
    expect(isWorkdayReceived({ rejected: [rejected(false), rejected(true)] })).toBe(false);
  });
});
