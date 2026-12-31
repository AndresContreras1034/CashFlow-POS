import { renderToString } from 'react-dom/server';
import type React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { MyDayCardView } from './MyDayCard';
import { TodaySection } from './TodaySection';
import type { MyDay } from '../../utils/myDay';

const day: MyDay = {
  sales: 3, total: 300_000, collected: 250_000, credit: 50_000, abonosCount: 2, deliveryCollected: 0, abonosTotal: 40_000, expectedCash: 290_000,
  pending: { sales: 1, abonos: 1, reports: 0, returnReports: 0, deliveryResults: 0, unconfirmedWorkdays: 2 },
};

const render = (node: React.ReactElement) => renderToString(node).replace(/<!-- -->/g, '');

describe('tarjeta Mi día', () => {
  it('muestra ventas, dinero esperado, fiado, abonos y pendientes de envío', () => {
    const html = render(<MyDayCardView day={day} />);
    expect(html).toContain('Mi día');
    expect(html).toContain('3 ventas hoy');
    expect(html).toContain('Dinero que debes tener');
    expect(html).toContain('Fiado hoy');
    expect(html).toContain('2 abonos');
    expect(html).toContain('Por enviar: 1 venta, 1 abono');
    expect(html).toContain('2 jornadas enviadas esperan');
    expect(html).toContain('el celular no pregunta el método');
  });
  it('con todo enviado lo dice', () => {
    const html = render(<MyDayCardView day={{ ...day, pending: { ...day.pending, sales: 0, abonos: 0, unconfirmedWorkdays: 0 } }} />);
    expect(html).toContain('Todo lo de hoy ya salió del celular');
    expect(html).not.toContain('esperan la confirmación');
  });
  it('Hoy sigue pintando sin datos aún (la tarjeta carga aparte)', () => {
    const html = renderToString(<MemoryRouter><TodaySection stores={[{ id: 'T1', name: 'La Esquina', address: 'x', municipality: 'y' } as never]} status={new Map()} sold={{ count: 0, total: 0 }} workerId="V001" /></MemoryRouter>);
    expect(html).toContain('Avance de hoy');
  });
});
