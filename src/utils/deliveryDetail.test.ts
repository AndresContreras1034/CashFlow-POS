// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanPhone, parseAgenda, type AgendaEntry, type AgendaLine } from './agenda';
import { isAllowedContactUrl } from './callPanel';
import {
  formatMilli, mapsUrl, missingNote, orderedMilli, parseMilli, partialBlockReason, telUrl, toPartialItems, validatePartial,
} from './deliveryDetail';
import { toExportDelivery, type DeliveryResultRecord } from './deliveryResults';
import { ALL_CAPABILITIES, NO_CAPABILITIES, parseCapabilities } from './pcCapabilities';

// Los fixtures están ESCRITOS A MANO según el contrato; NO vienen del PC real todavía (ver su README).
const DIR = new URL('../test/cross-fixtures/entregador-escrito-a-mano/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8') as string;
const entryOf = (parsed: ReturnType<typeof parseAgenda>, day: string, id: string) => parsed.agenda.weeks[day].find(item => item.id === id) as AgendaEntry;

const lines: AgendaLine[] = [
  { lineId: '1', name: 'Arroz', quantity: 3 },
  { lineId: '2', name: 'Aceite', quantity: 2, quantityMilli: 2500 },
];

describe('capacidad deliveryDetail', () => {
  it('apagada por defecto; solo 1/true la enciende', () => {
    expect(NO_CAPABILITIES.deliveryDetail).toBe(false);
    expect(ALL_CAPABILITIES.deliveryDetail).toBe(false);
    expect(parseCapabilities({}).deliveryDetail).toBe(false);
    expect(parseCapabilities({ deliveryDetail: 1 }).deliveryDetail).toBe(true);
    expect(parseCapabilities({ deliveryDetail: true }).deliveryDetail).toBe(true);
    for (const value of ['1', 0, 2, null, 'true', {}, [1]]) expect(parseCapabilities({ deliveryDetail: value }).deliveryDetail).toBe(false);
  });
});

describe('agenda.json con detalle de entrega (fixtures a mano)', () => {
  it('lee renglones, teléfono, dirección y coordenadas', () => {
    const parsed = parseAgenda(read('agenda-deliveryDetail-on.json'), 'w1');
    expect(parsed.skipped).toBe(0);
    expect(parsed.agenda.capabilities?.deliveryDetail).toBe(true);
    const full = entryOf(parsed, '4', '5b8f3a1e-6c1d-5d7a-9a3e-0c1f2b3a4d5e');
    expect(full).toMatchObject({ phone: '3000000001', address: 'Calle 1 # 2-01, Centro, Zona Demo', latitude: 4.60971, longitude: -74.08175, amountDue: 18500000 });
    expect(full.items).toEqual([
      { lineId: '9911', productId: '47', name: 'Arroz 500 g (caja x24)', quantity: 3 },
      { lineId: '9912', productId: '52', name: 'Aceite 1 L', quantity: 2, quantityMilli: 2500 },
    ]);
    expect(orderedMilli(full.items![1])).toBe(2500);
    expect(orderedMilli(full.items![0])).toBe(3000);
  });
  it('sin teléfono ni coordenadas: solo dirección; sin detalle: entrada de siempre', () => {
    const parsed = parseAgenda(read('agenda-deliveryDetail-on.json'), 'w1');
    const noPhone = entryOf(parsed, '4', '7c9a4b2f-7d2e-5e8b-8b4f-1d2a3c4b5e6f');
    expect(noPhone.phone).toBeUndefined();
    expect(noPhone.latitude).toBeUndefined();
    const bare = entryOf(parsed, '4', '8d0b5c3a-8e3f-5f9c-9c50-2e3b4d5c6f70');
    expect(bare).toEqual({ id: '8d0b5c3a-8e3f-5f9c-9c50-2e3b4d5c6f70', kind: 'delivery', storeId: '114', storeName: 'Tienda Sin Detalle', saleId: '4823', saleRef: 'F-000314', amountDue: 1000000, position: 5 });
  });
  it('itemsTruncated se conserva y se aplica el teléfono con +', () => {
    const entry = entryOf(parseAgenda(read('agenda-deliveryDetail-on.json'), 'w1'), '5', '9e1c6d4b-9f40-5a0d-8d61-3f4c5e6d7081');
    expect(entry.itemsTruncated).toBe(true);
    expect(entry.phone).toBe('+573000000002');
    expect(partialBlockReason(entry, true)).toMatch(/demasiados renglones/);
  });
  it('agenda de PC viejo: sin campos nuevos y sin capabilities (idéntico a hoy)', () => {
    const parsed = parseAgenda(read('agenda-old.json'), 'w1');
    expect('capabilities' in parsed.agenda).toBe(false);
    const [entry] = parsed.agenda.weeks['4'];
    expect(Object.keys(entry).sort()).toEqual(['amountDue', 'id', 'kind', 'position', 'saleId', 'saleRef', 'storeId', 'storeName']);
  });
  it('campos rotos: la agenda y la entrada sobreviven; lo roto se descarta', () => {
    const parsed = parseAgenda(read('agenda-campos-rotos.json'), 'w1');
    expect(parsed.skipped).toBe(0);
    const [a1, a2, a3] = parsed.agenda.weeks['4'];
    // a1: teléfono numérico, dirección numérica, latitud como texto, items que no es lista.
    expect(a1).toEqual({ id: 'a1', kind: 'delivery', saleId: '1', position: 1 });
    // a2: teléfono inválido, latitud fuera de rango (no se publican a medias), renglones: solo sirve uno.
    expect(a2.phone).toBeUndefined();
    expect(a2.latitude).toBeUndefined();
    expect(a2.longitude).toBeUndefined();
    expect(a2.items).toEqual([{ lineId: '6', name: 'Bueno', quantity: 2 }]);
    expect(a2.itemsInvalid).toBe(8);
    expect(partialBlockReason(a2, true)).toMatch(/8 renglones no legibles/);
    // a3: una sola coordenada = ninguna; items vacío = sin detalle; campo desconocido ignorado.
    expect(a3).toEqual({ id: 'a3', kind: 'delivery', saleId: '3', position: 3 });
  });
  it('más de 60 renglones: se recorta y se marca; el resto de la agenda sigue', () => {
    const items = Array.from({ length: 75 }, (_, index) => ({ lineId: String(index), name: `P${index}`, quantity: 1 }));
    const text = JSON.stringify({ version: 1, workerId: 'w1', role: 'deliverer', updatedAt: '2026-12-23T08:00:00Z', weeks: { '4': [{ id: 'x', kind: 'delivery', saleId: 's', position: 1, items }] } });
    const [entry] = parseAgenda(text).agenda.weeks['4'];
    expect(entry.items).toHaveLength(60);
    expect(entry.itemsTruncated).toBe(true);
  });
  it('cantidad 0 solo vale con fracción; milésimas enteras se descartan; cantidades gigantes no pasan', () => {
    const entry = (item: unknown) => parseAgenda(JSON.stringify({ version: 1, workerId: 'w1', role: 'deliverer', updatedAt: '2026-12-23T08:00:00Z', weeks: { '4': [{ id: 'x', kind: 'delivery', saleId: 's', position: 1, items: [item] }] } })).agenda.weeks['4'][0];
    expect(entry({ lineId: 'a', name: 'Medio', quantity: 0, quantityMilli: 500 }).items).toEqual([{ lineId: 'a', name: 'Medio', quantity: 0, quantityMilli: 500 }]);
    expect(entry({ lineId: 'a', name: 'Cero', quantity: 0 }).items).toBeUndefined();
    expect(entry({ lineId: 'a', name: 'Entero', quantity: 3, quantityMilli: 3000 }).items).toEqual([{ lineId: 'a', name: 'Entero', quantity: 3 }]);
    expect(entry({ lineId: 'a', name: 'Enorme', quantity: 1_000_001 }).items).toBeUndefined();
  });
  it('parsea ~350 entradas con 10 renglones (lo que cabe en 512 KB) rápido', () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ lineId: String(index), productId: String(index), name: `Producto ${index}`, quantity: index + 1 }));
    const day = (offset: number) => Array.from({ length: 117 }, (_, index) => ({ id: `e${offset}-${index}`, kind: 'delivery', saleId: `s${offset}-${index}`, position: index, phone: '3000000001', address: 'Calle 1', latitude: 4.6, longitude: -74.1, items }));
    const text = JSON.stringify({ version: 1, workerId: 'w1', role: 'deliverer', updatedAt: '2026-12-23T08:00:00Z', weeks: { '1': day(1), '2': day(2), '3': day(3) } });
    expect(text.length).toBeLessThan(512 * 1024);
    const started = Date.now();
    const parsed = parseAgenda(text);
    expect(parsed.agenda.weeks['1']).toHaveLength(117);
    expect(parsed.agenda.weeks['3'][0].items).toHaveLength(10);
    expect(Date.now() - started).toBeLessThan(500);
  });
  it('más de 512 KB lanza AgendaError', () => {
    expect(() => parseAgenda(' '.repeat(512 * 1024 + 1))).toThrow('demasiado grande');
  });
});

describe('teléfono y mapas (enlaces permitidos)', () => {
  it('cleanPhone: limpia formato libre y rechaza lo que no sirve', () => {
    expect(cleanPhone('(300) 000-0001')).toBe('3000000001');
    expect(cleanPhone('+57 300 000 0001')).toBe('+573000000001');
    for (const bad of [undefined, null, 3000000001, '', '12', 'abc', '300x000y0001', '1'.repeat(21), '+'.concat('1'.repeat(25))]) expect(cleanPhone(bad)).toBeUndefined();
  });
  it('telUrl pasa isAllowedContactUrl; teléfono > 15 dígitos no tiene botón', () => {
    expect(telUrl('3000000001')).toBe('tel:3000000001');
    expect(isAllowedContactUrl(telUrl('+573000000001')!)).toBe(true);
    expect(telUrl('1'.repeat(16))).toBeNull();
    expect(telUrl(undefined)).toBeNull();
  });
  it('mapsUrl: coordenadas, si no dirección, si no nada; siempre permitido', () => {
    const byCoords = mapsUrl({ latitude: 4.60971, longitude: -74.08175, address: 'x' })!;
    expect(byCoords).toBe('https://www.google.com/maps/dir/?api=1&destination=4.609710,-74.081750&travelmode=driving');
    expect(isAllowedContactUrl(byCoords)).toBe(true);
    const byAddress = mapsUrl({ address: 'Calle 1 # 2-01, Centro (Zona) "Demo" ñ & <b>' })!;
    expect(byAddress.startsWith('https://www.google.com/maps/search/?api=1&query=')).toBe(true);
    expect(isAllowedContactUrl(byAddress)).toBe(true);
    expect(mapsUrl({})).toBeNull();
    expect(isAllowedContactUrl(mapsUrl({ latitude: 0, longitude: 0 })!)).toBe(true);
    expect(isAllowedContactUrl(mapsUrl({ latitude: -4.5, longitude: 170.123456 })!)).toBe(true);
  });
});

describe('cantidades en milésimas', () => {
  it('formatMilli', () => {
    expect([0, 500, 1000, 2500, 3000, 1234, 12005].map(formatMilli)).toEqual(['0', '0,5', '1', '2,5', '3', '1,234', '12,005']);
  });
  it('parseMilli acepta coma y punto, hasta 3 decimales; lo demás = null', () => {
    expect(parseMilli('2')).toBe(2000);
    expect(parseMilli('2,5')).toBe(2500);
    expect(parseMilli(' 0.125 ')).toBe(125);
    expect(parseMilli('0,05')).toBe(50);
    for (const bad of ['', ' ', '-1', '1e3', '2,5555', 'a', '1,', ',5', '1.2.3', '99999999']) expect(parseMilli(bad), bad).toBeNull();
  });
});

describe('entrega parcial: validación', () => {
  it('ok con faltante', () => expect(validatePartial(lines, { '1': 2000, '2': 0 })).toBeNull());
  it('exceso, cantidad vacía, negativa y fracción no entera se rechazan', () => {
    expect(validatePartial(lines, { '1': 3001, '2': 0 })).toMatch(/más de lo pedido/);
    expect(validatePartial(lines, { '1': 1000 })).toMatch(/Escribe cuánto/);
    expect(validatePartial(lines, { '1': -1, '2': 0 })).toMatch(/Escribe cuánto/);
    expect(validatePartial(lines, { '1': 1.5, '2': 0 })).toMatch(/Escribe cuánto/);
  });
  it('sin faltantes no es parcial', () => expect(validatePartial(lines, { '1': 3000, '2': 2500 })).toMatch(/No falta nada/));
  it('sin renglones o más de 60', () => {
    expect(validatePartial([], {})).toMatch(/sin renglones/);
    const many = Array.from({ length: 61 }, (_, index) => ({ lineId: String(index), name: 'p', quantity: 1 }));
    expect(validatePartial(many, {})).toMatch(/sin renglones/);
  });
  it('toPartialItems: unidades enteras y milésimas solo si hay fracción', () => {
    expect(toPartialItems(lines, { '1': 2000, '2': 1500 })).toEqual([{ lineId: '1', delivered: 2 }, { lineId: '2', delivered: 1, deliveredMilli: 1500 }]);
    expect(toPartialItems(lines, { '1': 0, '2': 0 })).toEqual([{ lineId: '1', delivered: 0 }, { lineId: '2', delivered: 0 }]);
  });
  it('nota «Faltó: …» en español y con tope de largo', () => {
    expect(missingNote(lines, { '1': 2000, '2': 0 })).toBe('Faltó: 1 Arroz; 2,5 Aceite');
    const long = [{ lineId: 'x', name: 'N'.repeat(120), quantity: 5 }, { lineId: 'y', name: 'M'.repeat(120), quantity: 5 }, { lineId: 'z', name: 'K'.repeat(120), quantity: 5 }];
    const note = missingNote(long, { x: 0, y: 0, z: 0 });
    expect(note.length).toBeLessThanOrEqual(300);
    expect(note.endsWith('…')).toBe(true);
  });
  it('partialBlockReason: capacidad apagada, sin detalle, ok', () => {
    const entry: AgendaEntry = { id: 'e', kind: 'delivery', saleId: 's', position: 1, items: lines };
    expect(partialBlockReason(entry, false)).toMatch(/PC aún no admite/);
    expect(partialBlockReason({ ...entry, items: undefined }, true)).toMatch(/aún no está/);
    expect(partialBlockReason(entry, true)).toBeNull();
  });
});

describe('toExportDelivery: parcial solo con la capacidad (contrato §4)', () => {
  const record: DeliveryResultRecord = {
    id: '0d7c1f2e-0000-4000-8000-00000000abcd', workerId: 'w1', saleId: '4821', entryDay: '2026-12-24', status: 'delivered',
    note: 'Faltó: 1 Arroz 500 g (caja x24); 2,5 Aceite 1 L', at: '2026-12-24T15:02:11Z', collected: 12000000, sentExportId: null,
    partial: true, items: [{ lineId: '9911', delivered: 2 }, { lineId: '9912', delivered: 0 }],
  };
  it('con la capacidad: coincide con el fixture del contrato', () => {
    const fixture = JSON.parse(read('jornada-parcial.json'));
    expect([toExportDelivery(record, { partial: true })]).toEqual(fixture);
  });
  it('sin la capacidad (o sin opciones): sale como entrega normal, sin partial ni items, con la nota', () => {
    for (const exported of [toExportDelivery(record), toExportDelivery(record, { partial: false })]) {
      expect('partial' in exported).toBe(false);
      expect('items' in exported).toBe(false);
      expect(exported.note).toContain('Faltó');
      expect(exported.status).toBe('delivered');
    }
  });
  it('no entregada nunca lleva partial; items vacíos o de más tampoco', () => {
    expect('partial' in toExportDelivery({ ...record, status: 'not_delivered', reason: 'absent', collected: undefined }, { partial: true })).toBe(false);
    expect('partial' in toExportDelivery({ ...record, items: [] }, { partial: true })).toBe(false);
    const sixtyOne = Array.from({ length: 61 }, (_, index) => ({ lineId: String(index), delivered: 0 }));
    expect('partial' in toExportDelivery({ ...record, items: sixtyOne }, { partial: true })).toBe(false);
  });
  it('un resultado normal exporta exactamente lo de siempre', () => {
    const plain: DeliveryResultRecord = { id: 'a', workerId: 'w1', saleId: 's', entryDay: '2026-12-24', status: 'delivered', at: '2026-12-24T15:00:00Z', collected: 500, sentExportId: null };
    expect(toExportDelivery(plain, { partial: true })).toEqual({ id: 'a', saleId: 's', status: 'delivered', at: '2026-12-24T15:00:00Z', collected: 500 });
  });
});
