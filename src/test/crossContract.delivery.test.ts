/**
 * D9: contrato cruzado del ENTREGADOR con el PC REAL. Los archivos de `cross-fixtures/pc-a-movil/` (`agenda-deliveryDetail-*`,
 * `workday-partial-results`) los publicó el código real del PC (`cross_contract_delivery.rs`, rama `feat/pc-rol-por-dia`,
 * commit 503d102). Aquí el parser REAL del celular los lee y el celular arma parciales que el PC acepta o rechaza igual.
 * Las claves del JSON del PC vienen en orden alfabético; nada de esto depende del orden.
 */
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAgenda, type AgendaEntry } from '../utils/agenda';
import { deliveredMilliOf, missingNote, orderedMilli, partialBlockReason, telUrl, mapsUrl, toPartialItems, validatePartial } from '../utils/deliveryDetail';
import { toExportDelivery, type DeliveryPartialItem, type DeliveryResultExport } from '../utils/deliveryResults';
import { parseCapabilities } from '../utils/pcCapabilities';

const DIR = new URL('./cross-fixtures/pc-a-movil/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8') as string;
const entryOf = (parsed: ReturnType<typeof parseAgenda>, day: string, saleId: string) =>
  parsed.agenda.weeks[day].find(item => item.saleId === saleId) as AgendaEntry;

describe('PC real → celular: agenda con deliveryDetail APAGADA (off)', () => {
  const raw = JSON.parse(read('agenda-deliveryDetail-off.json'));
  const parsed = parseAgenda(read('agenda-deliveryDetail-off.json'), undefined);
  it('la capacidad no viaja y queda apagada; el rol y los días se leen como siempre', () => {
    expect('deliveryDetail' in raw.capabilities).toBe(false);
    expect(parsed.agenda.capabilities?.deliveryDetail).toBe(false);
    expect(parsed.agenda.capabilities?.rolePerDay).toBe(false);
    expect(parsed.agenda.role).toBe('deliverer');
    expect(parsed.skipped).toBe(0);
    expect(parsed.trimmed).toBe(0);
  });
  it('comportamiento idéntico al actual: cada entrada sale tal cual, sin renglones ni campos nuevos', () => {
    expect(parsed.agenda.weeks).toEqual(raw.weeks);
    for (const list of Object.values(parsed.agenda.weeks)) {
      for (const entry of list) {
        expect(Object.keys(entry).sort()).toEqual(['amountDue', 'id', 'kind', 'position', 'saleId', 'saleRef', 'storeId', 'storeName']);
        expect(partialBlockReason(entry, parsed.agenda.capabilities!.deliveryDetail)).toMatch(/aún no admite la entrega parcial/);
      }
    }
    expect('dayRoles' in parsed.agenda).toBe(false);
  });
});

describe('PC real → celular: agenda con deliveryDetail ENCENDIDA (on)', () => {
  const text = read('agenda-deliveryDetail-on.json');
  const raw = JSON.parse(text);
  const parsed = parseAgenda(text);
  const capabilityOn = parsed.agenda.capabilities!.deliveryDetail;

  it('capacidad encendida y nada se descarta ni se recorta', () => {
    expect(capabilityOn).toBe(true);
    expect(parseCapabilities(raw.capabilities).deliveryDetail).toBe(true);
    expect(parsed.skipped).toBe(0);
    expect(parsed.trimmed).toBe(0);
  });
  it('lo que el celular lee es lo que el PC publicó (renglones, teléfono, dirección y coordenadas), sin perder nada', () => {
    // El parser no inventa ni pierde campos: salvo `quantityMilli` entero (que se descarta a propósito) todo coincide.
    expect(parsed.agenda.weeks).toEqual(raw.weeks);
  });
  it('pedido normal: renglones, teléfono, dirección y coordenadas; la fracción manda sobre la cantidad entera', () => {
    const entry = entryOf(parsed, '2', '1');
    expect(entry).toMatchObject({ phone: '3000000001', address: 'Calle 1 # 2-01, Centro, Zona Demo', latitude: 4.60971, longitude: -74.08175, amountDue: 90000 });
    expect(entry.items).toEqual([
      { lineId: '1', productId: '1', name: 'Arroz (caja x24)', quantity: 3 },
      { lineId: '2', productId: '2', name: 'Aceite (1 L)', quantity: 3, quantityMilli: 2500 },
    ]);
    expect(entry.itemsTruncated).toBeUndefined();
    expect(entry.itemsInvalid).toBeUndefined();
    expect([entry.items![0], entry.items![1]].map(orderedMilli)).toEqual([3000, 2500]);
    expect(partialBlockReason(entry, capabilityOn)).toBeNull();
    expect(telUrl(entry.phone)).toBe('tel:3000000001');
    expect(mapsUrl(entry)).toContain('destination=4.609710,-74.081750');
  });
  it('pedido de 61 renglones: llegan 60 + itemsTruncated:true y el parcial queda bloqueado', () => {
    const entry = entryOf(parsed, '2', '6');
    expect(entry.itemsTruncated).toBe(true);
    expect(entry.items).toHaveLength(60);
    expect(new Set(entry.items!.map(line => line.lineId)).size).toBe(60);
    expect(entry.itemsInvalid).toBeUndefined();
    expect(partialBlockReason(entry, capabilityOn)).toMatch(/demasiados renglones/);
  });
  it('tienda sin coordenadas: solo dirección (Maps por texto, sin Llamar); tienda sin datos: sin botones', () => {
    const noMap = entryOf(parsed, '2', '2');
    expect(noMap.latitude).toBeUndefined();
    expect(noMap.longitude).toBeUndefined();
    expect(noMap.phone).toBeUndefined();
    expect(telUrl(noMap.phone)).toBeNull();
    expect(mapsUrl(noMap)).toContain('/maps/search/?api=1&query=');
    const bare = entryOf(parsed, '2', '3');
    expect([bare.phone, bare.address, bare.latitude]).toEqual([undefined, undefined, undefined]);
    expect(mapsUrl(bare)).toBeNull();
    expect(bare.items).toEqual([{ lineId: '4', productId: '1', name: 'Arroz (caja x24)', quantity: 1 }]);
  });
  it('el orden alfabético de las claves no importa: reordenar las claves da el mismo resultado', () => {
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as object).sort(([a], [b]) => b.localeCompare(a)).map(([k, v]) => [k, reorder(v)])) : value;
    expect(parseAgenda(JSON.stringify(reorder(raw))).agenda).toEqual(parsed.agenda);
  });
});

describe('celular → PC real: parciales que el celular arma frente a workday-partial-results.json', () => {
  const file = JSON.parse(read('workday-partial-results.json')) as { deliveryResults: Array<DeliveryResultExport & { partial?: true; items?: DeliveryPartialItem[] }> };
  const agenda = parseAgenda(read('agenda-deliveryDetail-on.json')).agenda;
  const sale1 = agenda.weeks['2'].find(item => item.saleId === '1')!;
  const lines = sale1.items!; // lineId 1 (pide 3) y lineId 2 (pide 2,5)
  const [ok, tooMany, foreign, complete, notDelivered] = file.deliveryResults;
  const mapOf = (items: DeliveryPartialItem[]) => Object.fromEntries(items.map(item => [item.lineId, deliveredMilliOf(item)]));

  it('el archivo trae los 5 casos del PC (2 aceptados, 3 rechazados)', () => {
    expect(file.deliveryResults.map(item => item.id.slice(-4))).toEqual(['abcd', 'abc1', 'abc2', 'abc3', 'abc4']);
  });
  it('aceptado (abcd): el celular arma EXACTAMENTE esos renglones (la fracción manda sobre `delivered`)', () => {
    const delivered = { '1': 2000, '2': 1500 };
    expect(validatePartial(lines, delivered)).toBeNull();
    const mine = toPartialItems(lines, delivered);
    // Mismas claves por renglón y misma cantidad efectiva; con fracción el PC lee `deliveredMilli` y no mira `delivered`.
    expect(mine.map(item => item.lineId)).toEqual(ok.items!.map(item => item.lineId));
    expect(mine.map(item => deliveredMilliOf(item))).toEqual(ok.items!.map(item => deliveredMilliOf(item)));
    expect(mine.map(item => Object.keys(item).sort())).toEqual(ok.items!.map(item => Object.keys(item).sort()));
    expect(mine[0]).toEqual(ok.items![0]);
    expect(mine[1].deliveredMilli).toBe(ok.items![1].deliveredMilli);
    // Y el sobre completo (toExportDelivery) tiene las mismas claves que el del PC, con y sin nota y cobro.
    const exported = toExportDelivery({ id: ok.id, saleId: '1', status: 'delivered', partial: true, items: mine, note: missingNote(lines, delivered), at: ok.at, collected: ok.collected }, { partial: true });
    expect(Object.keys(exported).sort()).toEqual(Object.keys(ok).sort());
    expect(exported).toMatchObject({ id: ok.id, saleId: '1', status: 'delivered', partial: true, collected: 12000, at: ok.at });
    expect(exported.note).toBe('Faltó: 1 Arroz (caja x24); 1 Aceite (1 L)');
    expect(exported.note).toBe(ok.note);
  });
  it('rechazado «más de lo pedido» (abc1): el celular lo detiene antes de enviar', () => {
    expect(validatePartial(lines, { '1': 4000, '2': 0 })).toMatch(/más de lo pedido/);
    expect(validatePartial(lines.slice(0, 1), mapOf(tooMany.items!))).toMatch(/más de lo pedido/);
  });
  it('rechazado «renglón que no existe» (abc2): el celular solo arma renglones del pedido que tiene', () => {
    const known = new Set(lines.map(line => line.lineId));
    expect(known.has(foreign.items![0].lineId)).toBe(false);
    expect(toPartialItems(lines, { '1': 0, '2': 0 }).every(item => known.has(item.lineId))).toBe(true);
  });
  it('rechazado «sin faltantes» (abc3): el celular lo detiene (no falta nada = entrega completa)', () => {
    expect(validatePartial(lines, mapOf(complete.items!))).toMatch(/No falta nada/);
  });
  it('aceptado como NO parcial (abc4, not_delivered con partial:true): el celular ni siquiera lo envía como parcial', () => {
    expect(notDelivered.status).toBe('not_delivered');
    const exported = toExportDelivery({ ...notDelivered, partial: true, items: notDelivered.items }, { partial: true });
    expect('partial' in exported).toBe(false);
    expect('items' in exported).toBe(false);
    expect(exported).toEqual({ id: notDelivered.id, saleId: '1', status: 'not_delivered', reason: 'closed', at: notDelivered.at });
  });
  it('sin la capacidad el parcial nunca viaja (PC viejo lo guardaría como entrega completa)', () => {
    const exported = toExportDelivery({ id: ok.id, saleId: '1', status: 'delivered', partial: true, items: toPartialItems(lines, { '1': 2000, '2': 1500 }), at: ok.at }, { partial: false });
    expect('partial' in exported).toBe(false);
    expect('items' in exported).toBe(false);
  });
});
