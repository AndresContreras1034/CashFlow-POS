import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';
import { EmptyState } from './EmptyState';

describe('estados de carga y vacío', () => {
  it('el esqueleto pinta las filas pedidas y se anuncia como estado', () => {
    const html = renderToString(<Skeleton rows={3} label="Cargando ventas" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Cargando ventas"');
    expect(html.match(/ui-skeleton__row/g)).toHaveLength(3);
  });

  it('el estado vacío muestra título, ayuda y acción', () => {
    const html = renderToString(<EmptyState icon="📦" title="Sin productos" hint="Prueba otra búsqueda."><button>Limpiar</button></EmptyState>);
    expect(html).toContain('Sin productos');
    expect(html).toContain('Prueba otra búsqueda.');
    expect(html).toContain('Limpiar');
  });
});
