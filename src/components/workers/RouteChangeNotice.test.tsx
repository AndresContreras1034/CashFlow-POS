import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RouteChangeNoticeView } from './RouteChangeNotice';

describe('RouteChangeNoticeView', () => {
  it('sin cambio no dibuja nada', () => {
    expect(renderToString(<RouteChangeNoticeView notice={null} debts={[]} onDismiss={() => undefined} onSeeCredits={() => undefined} />)).toBe('');
  });
  it('lista las tiendas anteriores con fiado y ofrece verlas', () => {
    const html = renderToString(<RouteChangeNoticeView
      notice={{ addedCount: 3, removedIds: ['a'], at: 1 }}
      debts={[{ storeId: 'a', name: 'Don Pepe', balance: 24_000_000, maxDaysOverdue: 9 }]}
      onDismiss={() => undefined} onSeeCredits={() => undefined}
    />);
    expect(html).toContain('Tu ruta cambió: 3 tiendas nuevas');
    expect(html).toContain('Don Pepe');
    expect(html).toContain('Ver fiados para cobrar');
  });
  it('sin fiado dice que no hay y no ofrece fiados', () => {
    const html = renderToString(<RouteChangeNoticeView
      notice={{ addedCount: 1, removedIds: ['a'], at: 1 }} debts={[]} onDismiss={() => undefined} onSeeCredits={() => undefined}
    />);
    expect(html).toContain('No tienes fiado abierto');
    expect(html).not.toContain('Ver fiados para cobrar');
  });
});
