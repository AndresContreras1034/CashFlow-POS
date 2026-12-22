import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyState } from './EmptyState';
import { Skeleton } from './Skeleton';

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('Skeleton', () => {
  it('anuncia la carga y dibuja las filas pedidas', () => {
    const html = renderToString(<Skeleton label="Cargando inventario" rows={3} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Cargando inventario"');
    expect(count(html, 'ui-skeleton--line')).toBe(3);
  });

  it('usa bloques para tarjetas', () => {
    const html = renderToString(<Skeleton variant="blocks" rows={2} />);
    expect(count(html, 'ui-skeleton--block')).toBe(2);
  });
});

describe('EmptyState', () => {
  it('muestra título, explicación y acción', () => {
    const html = renderToString(
      <EmptyState title="Sin clientes" text="Aún no hay clientes." action={<button>Agregar</button>} />,
    );
    expect(html).toContain('Sin clientes');
    expect(html).toContain('Aún no hay clientes.');
    expect(html).toContain('<button>Agregar</button>');
  });

  it('no dibuja texto ni acción si no se dan', () => {
    const html = renderToString(<EmptyState title="Vacío" />);
    expect(html).not.toContain('ui-empty__text');
    expect(html).not.toContain('ui-empty__action');
  });
});
