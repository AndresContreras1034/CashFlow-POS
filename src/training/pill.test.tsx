import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import TrainingCenter from './TrainingCenter';

describe('pestañas en píldora', () => {
  it('conservan role=tablist, aria-selected y la clase pill-tabs', () => {
    const html = renderToString(<MemoryRouter initialEntries={['/training']}><TrainingCenter /></MemoryRouter>);
    expect(html).toMatch(/class="training-tabs pill-tabs"[^>]*role="tablist"|role="tablist"[^>]*class="training-tabs pill-tabs"/);
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
  });
});
