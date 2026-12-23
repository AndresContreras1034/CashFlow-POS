import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InventoryNoticeView } from './InventoryNotice';

describe('InventoryNoticeView', () => {
  it('sin cambios no dibuja nada', () => {
    expect(renderToString(<InventoryNoticeView changes={null} onDismiss={() => undefined} />)).toBe('');
  });
  it('muestra el resumen, la lista abreviada y los botones', () => {
    const item = (id: number, name: string) => ({ id, name, from: 0, to: 3 });
    const html = renderToString(<InventoryNoticeView
      changes={{ risen: [item(1, 'A'), item(2, 'B'), item(3, 'C'), item(4, 'D'), item(5, 'E')], soldOut: [item(6, 'Leche')] }}
      onDismiss={() => undefined}
    />);
    expect(html).toContain('Llegó mercancía: 5 productos subieron / 1 se agotó');
    expect(html).toContain('Subieron: A, B, C y 2 más');
    expect(html).toContain('Se agotaron: Leche');
    expect(html).toContain('Ver lista');
    expect(html).toContain('Entendido');
  });
});
