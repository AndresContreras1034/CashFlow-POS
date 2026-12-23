import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { Collapsible, rememberOpen, resetOpenStateForTests } from './Collapsible';
import { SummaryView } from './SummarySection';
import { summarizePeriod } from '../../utils/periodReport';

const text = (html: string) => html.replace(/<!-- -->/g, '');
const noop = () => undefined;
const empty = summarizePeriod([], [], () => undefined, { from: 'a', to: 'b' });

describe('Informes › Resumen', () => {
  beforeEach(resetOpenStateForTests);

  it('estado vacío claro, con los tres filtros en una fila', () => {
    const html = text(renderToString(<SummaryView period="semana" onPeriod={noop} summary={empty} />));
    expect(html).toContain('Sin ventas ni devoluciones esta semana');
    for (const label of ['Hoy', 'Semana', 'Mes']) expect(html).toContain(`>${label}</button>`);
    expect(html).toMatch(/is-active[^>]*aria-pressed="true"[^>]*>Semana|aria-pressed="true"[^>]*>Semana/);
  });

  it('con datos: cuatro cifras y secciones plegadas (detalle oculto)', () => {
    const summary = { ...empty, sales: 2, total: 15_000, collected: 12_000, credit: 3_000, returnReports: 1, returnUnits: 2,
      products: [{ name: 'Arequipe', quantity: 4, total: 15_000 }], methods: [{ label: 'Pagado', amount: 12_000 }, { label: 'Fiado', amount: 3_000 }] };
    const html = text(renderToString(<SummaryView period="hoy" onPeriod={noop} summary={summary} />));
    for (const label of ['Ventas', 'Cobrado', 'Fiado', 'Devoluciones']) expect(html).toContain(`<span>${label}</span>`);
    for (const title of ['Por producto', 'Por tienda', 'Fiados', 'Cómo se cobró']) expect(html).toContain(title);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Arequipe');
    expect(html).not.toContain('Efectivo');
  });

  it('plegar/desplegar: el estado se recuerda en la sesión', () => {
    const closed = renderToString(<Collapsible id="x" title="T"><p>detalle</p></Collapsible>);
    expect(closed).not.toContain('detalle');
    rememberOpen('x', true);
    const open = renderToString(<Collapsible id="x" title="T"><p>detalle</p></Collapsible>);
    expect(open).toContain('detalle');
    expect(open).toContain('aria-expanded="true"');
  });
});
