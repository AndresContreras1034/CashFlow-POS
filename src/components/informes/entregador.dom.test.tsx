import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AgendaBody, type AgendaData } from './AgendaSection';
import { makeProgress, type Agenda, type AgendaEntry } from '../../utils/agenda';
import type { DeliveryResultRecord } from '../../utils/deliveryResults';

// Datos escritos a mano según el contrato QOE-10; no vienen del PC real.
const plain = (html: string) => html.replace(/<!-- -->/g, '');
const TODAY = '2026-12-24'; // jueves = día 4
const entry = (id: string, extra: Partial<AgendaEntry> = {}): AgendaEntry => ({ id, kind: 'delivery', saleId: `s-${id}`, storeName: `Tienda ${id}`, position: 1, amountDue: 1_000_000, ...extra });
const detailed = entry('a', {
  phone: '3000000001', address: 'Calle 1 # 2-01', latitude: 4.6, longitude: -74.08,
  items: [{ lineId: 'l1', name: 'Arroz 500 g', quantity: 3 }, { lineId: 'l2', name: 'Aceite 1 L', quantity: 2, quantityMilli: 2500 }],
});
const agenda = (entries: AgendaEntry[]): Agenda => ({
  version: 1, workerId: 'w1', role: 'deliverer', updatedAt: '2026-12-23T10:00:00-05:00',
  weeks: { '1': [], '2': [], '3': [], '4': entries, '5': [], '6': [], '7': [] },
});
const data = (entries: AgendaEntry[], extra: Partial<AgendaData> = {}): AgendaData => ({
  agenda: agenda(entries), firstDay: '2026-12-21', deliveries: [],
  progress: makeProgress({ visitMarks: new Set(), taskMarks: new Set(), deliveries: [] }), ...extra,
});
const render = (value: AgendaData) => plain(renderToString(
  <MemoryRouter><AgendaBody data={value} today={TODAY} selected={TODAY} onSelect={() => undefined} stores={[]} workerId="w1" onTask={() => undefined} /></MemoryRouter>,
));
const done = (patch: Partial<DeliveryResultRecord>): DeliveryResultRecord => ({
  id: 'r1', workerId: 'w1', saleId: 's-a', entryDay: TODAY, status: 'delivered', at: '2026-12-24T15:00:00Z', sentExportId: null, ...patch,
});

describe('pantalla de entregas con deliveryDetail', () => {
  it('capacidad apagada (o ausente): idéntica a hoy, aunque la agenda traiga detalle', () => {
    const absent = render(data([detailed]));
    const off = render(data([detailed], { detailOn: false }));
    expect(absent).toBe(off);
    for (const text of ['Llamar', 'Abrir en Maps', 'Arroz 500 g', 'Entrega parcial', 'Carga del camión']) expect(absent).not.toContain(text);
    expect(absent).toContain('Entregado');
    expect(absent).toContain('Resumen del día');
  });
  it('encendida: renglones, Llamar, Maps, parcial y carga del camión', () => {
    const html = render(data([detailed], { detailOn: true }));
    expect(html).toContain('Arroz 500 g');
    expect(html).toContain('2,5');
    expect(html).toContain('Llamar');
    expect(html).toContain('Abrir en Maps');
    expect(html).toContain('Entrega parcial');
    expect(html).toContain('Carga del camión');
    expect(html).toContain('Calle 1 # 2-01');
  });
  it('sin teléfono ni coordenadas: sin botones; con dirección sí hay mapa', () => {
    const html = render(data([entry('b', { address: 'Carrera 5 # 6-07', items: [{ lineId: 'x', name: 'Panela', quantity: 1 }] })], { detailOn: true }));
    expect(html).not.toContain('Llamar');
    expect(html).toContain('Abrir en Maps');
    const bare = render(data([entry('c', { items: [{ lineId: 'x', name: 'Panela', quantity: 1 }] })], { detailOn: true }));
    expect(bare).not.toContain('Llamar');
    expect(bare).not.toContain('Abrir en Maps');
  });
  it('sin renglones: «se carga el día antes» y carga incompleta', () => {
    const html = render(data([entry('d')], { detailOn: true }));
    expect(html).toContain('se carga el día antes');
    expect(html).toContain('aún no llegó');
    const mixed = render(data([detailed, entry('d')], { detailOn: true }));
    expect(mixed).toContain('Carga incompleta: faltan 1 pedido sin detalle');
  });
  it('pedido truncado o con renglones rotos: aviso y sin botón de parcial', () => {
    const truncated = render(data([{ ...detailed, itemsTruncated: true }], { detailOn: true }));
    expect(truncated).toContain('ve el pedido completo en el PC');
    expect(truncated).not.toContain('>Entrega parcial<');
    const broken = render(data([{ ...detailed, itemsInvalid: 2 }], { detailOn: true }));
    expect(broken).toContain('2 renglones no legibles');
  });
  it('una entrega parcial guardada se ve como «Entrega parcial» con lo que falta', () => {
    const html = render(data([detailed], {
      detailOn: true, deliveries: [done({ partial: true, items: [{ lineId: 'l1', delivered: 3 }, { lineId: 'l2', delivered: 0 }], note: 'Faltó: 2,5 Aceite 1 L', collected: 500_000 })],
    }));
    expect(html).toContain('Entrega parcial');
    expect(html).toContain('Parcial: faltan 1 de 2 renglones');
    expect(html).toContain('Faltó: 2,5 Aceite 1 L');
  });
  it('el resumen del día cuenta lo entregado y lo cobrado', () => {
    const html = render(data([detailed, entry('e')], { deliveries: [done({ collected: 1_000_000 })] }));
    expect(html).toContain('Resumen del día');
    expect(html).toContain('Entregadas');
  });
  it('quien vende y además tiene entregas ese día ve la carga y el resumen', () => {
    // El PC solo manda entregas a quien está vinculado como entregador, aunque su rol base sea vendedor.
    const seller: AgendaData = { ...data([detailed], { detailOn: true }), agenda: { ...agenda([detailed]), role: 'seller' } };
    const html = render(seller);
    expect(html).toContain('Resumen del día');
    expect(html).toContain('Carga del camión');
  });
});
