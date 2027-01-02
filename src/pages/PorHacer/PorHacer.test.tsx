import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { EMPTY_TODO_COUNTS, type TodoCounts } from '../../utils/todoInbox';
import { TodoInboxView } from './PorHacer';

const zero = Object.fromEntries(Object.keys(EMPTY_TODO_COUNTS).map(key => [key, 0])) as TodoCounts;
const view = (props: Partial<Parameters<typeof TodoInboxView>[0]>) => renderToString(
  <MemoryRouter><TodoInboxView counts={zero} loaded {...props} /></MemoryRouter>,
);

describe('página «Por hacer»', () => {
  it('sin nada pendiente dice que todo está al día', () => {
    expect(view({})).toContain('Todo al día');
  });
  it('lista cada pendiente con su cantidad y un enlace a donde se resuelve', () => {
    const html = view({ counts: { ...zero, saleEdits: 2, returnReports: 1 } });
    expect(html).toContain('Ediciones de ventas por decidir');
    expect(html).toContain('href="/workers?seccion=saleEdits"');
    expect(html).toContain('href="/returns?seccion=informes"');
    expect(html).toContain('Hay 3 cosas esperando tu atención.');
    expect(html).not.toContain('Fiados vencidos');
  });
  it('avisa lo que no se pudo consultar', () => {
    const html = view({ counts: { ...zero, saleEdits: null }, failed: ['saleEdits'] });
    expect(html).toContain('No se pudo consultar');
    expect(html).toContain('puede estar incompleto');
  });
  it('mientras carga no afirma que todo está al día', () => {
    const html = view({ loaded: false });
    expect(html).not.toContain('Todo al día');
    expect(html).toContain('Revisando');
  });
  it('el respaldo aparece primero entre lo urgente, con cada motivo', () => {
    const html = view({ counts: { ...zero, workdaysToImport: 4, backups: 2 }, details: { backups: ['Llevas 5 días sin un backup bueno.', 'La última restauración de prueba falló: x.'] } });
    expect(html).toContain('Respaldo de tus datos por revisar');
    expect(html).toContain('Llevas 5 días sin un backup bueno.');
    expect(html).toContain('href="/settings"');
    expect(html.indexOf('Respaldo de tus datos')).toBeLessThan(html.indexOf('Jornadas por importar'));
  });
});
