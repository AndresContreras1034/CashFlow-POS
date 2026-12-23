import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeliveryResultRejection } from '../../services/deliveryResults.service';
import { rejectionAdvice } from '../../utils/deliveryResults';
import { DeliveryResultsView } from './UnresolvedDeliveryResults';

const item = (over: Partial<DeliveryResultRejection> = {}): DeliveryResultRejection => ({
  id: 3, worker_id: 'e1', worker_name: 'Luis Gómez', export_id: 'exp-9', result_key: '6f1c0c3e-9d1e-4c0b-8a2f-1b5a7c0d9e11',
  sale_id: 41, status: 'delivered', reason: 'La venta no existe o está anulada', result_at: '2026-12-22T15:00:00Z',
  received_at: '2026-12-23T13:20:00Z', resolved_at: null, resolution_note: null, ...over,
});

describe('«Resultados por resolver»', () => {
  it('muestra quién, qué venta, el motivo y qué hacer', () => {
    const html = renderToString(<DeliveryResultsView items={[item()]} />);
    expect(html).toContain('Resultados por resolver');
    expect(html).toContain('Luis Gómez');
    expect(html).toContain('Entregado');
    expect(html).toContain('venta #41');
    expect(html).toContain('La venta no existe o está anulada');
    expect(html).toContain('Dar por resuelto');
  });

  it('sin pendientes lo dice', () => {
    expect(renderToString(<DeliveryResultsView items={[]} />)).toContain('No hay resultados de entrega por resolver');
  });

  it('el consejo depende del motivo', () => {
    expect(rejectionAdvice('La fecha del resultado está en el futuro')).toContain('reloj');
    expect(rejectionAdvice('El id del resultado no es un UUID válido')).toContain('mal formado');
  });
});
