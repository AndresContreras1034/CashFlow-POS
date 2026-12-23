import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }));
vi.mock('../../services/reports.service', () => ({ saveReportCsv: vi.fn() }));

import { ReportCsvButton } from './ReportCsvButton';

describe('ReportCsvButton (ActionButton)', () => {
  it('muestra «Exportar CSV» con región aria-live para el resultado y sin deshabilitar', () => {
    const html = renderToStaticMarkup(<ReportCsvButton disabled={false} buildReport={() => null} />);
    expect(html).toContain('Exportar CSV');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-busy="false"');
    expect(html).not.toContain('disabled');
  });

  it('deshabilitado desde fuera se respeta', () => {
    const html = renderToStaticMarkup(<ReportCsvButton disabled buildReport={() => null} />);
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});
