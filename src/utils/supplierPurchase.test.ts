import { describe, expect, it } from 'vitest';
import {
  addDays,
  catalogToRow,
  describeLineUnits,
  describePurchasedItem,
  divideToCurrency,
  nextFreePresentation,
  parsePurchaseQuantity,
  proposedCost,
  removeDecision,
  removeDraftRow,
  restoreDraftRow,
  rowHasData,
  summaryText,
  validateDraft,
  type DraftLine,
} from './supplierPurchase';
import type { CatalogRow, SupplierPurchaseItem } from '../types/supplierPurchases';

const BOX = { presentation_id: 10, name: 'Caja ×12', kind: 'caja' as const, units: 12 };
const HALF = { presentation_id: 11, name: 'Media caja ×6', kind: 'media' as const, units: 6 };

let seq = 0;
const row = (over: Partial<DraftLine> = {}): DraftLine => ({
  key: `r${seq++}`,
  packs: [],
  presentationId: null,
  variantId: 1,
  name: 'Gomitas',
  detail: '',
  stock: 0,
  quantity: '3',
  unitCost: '1500',
  ...over,
});

describe('parsePurchaseQuantity', () => {
  it('acepta enteros de 1 a 100000', () => {
    expect(parsePurchaseQuantity('1')).toBe(1);
    expect(parsePurchaseQuantity(' 100000 ')).toBe(100000);
  });
  it('rechaza cero, negativos, decimales y texto', () => {
    for (const bad of ['0', '-1', '2.5', '', 'abc', '100001']) {
      expect(parsePurchaseQuantity(bad)).toBeNull();
    }
  });
});

describe('validateDraft', () => {
  it('calcula unidades y total en centésimas', () => {
    const result = validateDraft(
      [row({ variantId: 1 }), row({ variantId: 2, quantity: '2', unitCost: '250' })],
      0,
    );
    expect(result.formError).toBeNull();
    expect(result.units).toBe(5);
    expect(result.total).toBe(3 * 150_000 + 2 * 25_000);
    expect(result.lines).toEqual([
      { variant_id: 1, quantity: 3, unit_cost: 150_000 },
      { variant_id: 2, quantity: 2, unit_cost: 25_000 },
    ]);
  });

  it('respeta los decimales de la moneda sin errores de flotante', () => {
    const result = validateDraft([row({ quantity: '3', unitCost: '0.10' })], 2);
    expect(result.total).toBe(30);
    expect(validateDraft([row({ unitCost: '0.105' })], 2).lines).toBeNull();
    expect(validateDraft([row({ unitCost: '10.5' })], 0).lines).toBeNull();
  });

  it('permite costo 0 (bonificación) pero no vacío ni negativo', () => {
    expect(validateDraft([row({ unitCost: '0' })], 0).lines).not.toBeNull();
    const empty = row({ unitCost: '' });
    expect(validateDraft([empty], 0).errors[empty.key]?.unitCost).toBeDefined();
    expect(validateDraft([row({ unitCost: '-5' })], 0).lines).toBeNull();
  });

  it('marca la fila con cantidad inválida y no entrega líneas', () => {
    const bad = row({ quantity: '0' });
    const result = validateDraft([bad], 0);
    expect(result.errors[bad.key]?.quantity).toBeDefined();
    expect(result.lines).toBeNull();
  });

  it('exige al menos un producto', () => {
    const result = validateDraft([], 0);
    expect(result.formError).toBe('Agrega al menos un producto');
    expect(result.lines).toBeNull();
  });
});

describe('addDays', () => {
  it('suma días cruzando mes y año', () => {
    expect(addDays('2026-12-20', 15)).toBe('2027-01-04');
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2026-12-01', 0)).toBe('2026-12-01');
  });
});

describe('divideToCurrency (un solo redondeo, como el servidor)', () => {
  it('coincide con los casos de money.rs', () => {
    expect(divideToCurrency(10_100, 2, 0)).toBe(5_100);
    expect(divideToCurrency(-10_100, 2, 0)).toBe(-5_100);
    expect(divideToCurrency(10_100, 2, 2)).toBe(5_050);
    expect(divideToCurrency(10_000, 0, 2)).toBe(0);
  });
});

describe('compra por cajas', () => {
  const packs = [BOX, HALF];

  it('3 cajas ×12 a $10.000: 36 unidades, total exacto y costo unitario redondeado una vez', () => {
    const r = row({ packs, presentationId: 10, quantity: '3', unitCost: '10000' });
    const result = validateDraft([r], 0);
    expect(result.lines).toEqual([{ variant_id: 1, quantity: 3, unit_cost: 1_000_000, presentation_id: 10 }]);
    expect(result.units).toBe(36);
    expect(result.packCount).toBe(3);
    expect(result.total).toBe(3_000_000);
    // 3.000.000 / 36 = 83.333,33 centésimas → $833 con moneda sin decimales
    expect(result.groups[0].unitCost).toBe(83_300);
  });

  it('nunca manda unidades de la caja', () => {
    const r = row({ packs, presentationId: 10, quantity: '1', unitCost: '5' });
    expect(JSON.stringify(validateDraft([r], 0).lines)).not.toContain('units');
  });

  it('13 cajas + 1 media caja + 2 sueltas del mismo producto = 164 unidades en 3 líneas', () => {
    const rows = [
      row({ packs, presentationId: 10, quantity: '13', unitCost: '10000' }),
      row({ packs, presentationId: 11, quantity: '1', unitCost: '5000' }),
      row({ packs, presentationId: null, quantity: '2', unitCost: '900' }),
    ];
    const result = validateDraft(rows, 0);
    expect(result.lines).toHaveLength(3);
    expect(result.units).toBe(13 * 12 + 6 + 2);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].looseUnits).toBe(2);
    expect(result.total).toBe(13 * 1_000_000 + 500_000 + 2 * 90_000);
    // un solo redondeo sobre el total de la producto
    expect(result.groups[0].unitCost).toBe(divideToCurrency(result.total, 164, 0));
    expect(result.packCount).toBe(14);
  });

  it('el redondeo es sobre el total, no por línea (7 cajas ×3 a $100.000)', () => {
    const r = row({ packs: [{ ...BOX, units: 3 }], presentationId: 10, quantity: '7', unitCost: '100000' });
    const result = validateDraft([r], 0);
    expect(result.total).toBe(70_000_000);
    expect(result.units).toBe(21);
    expect(result.groups[0].unitCost).toBe(3_333_300);
  });

  it('rechaza repetir la misma presentación del mismo producto', () => {
    const a = row({ packs, presentationId: 10 });
    const b = row({ packs, presentationId: 10 });
    const result = validateDraft([a, b], 0);
    expect(result.errors[b.key]?.quantity).toBeDefined();
    expect(result.lines).toBeNull();
  });

  it('rechaza una presentación que ya no existe y más de 100000 unidades por producto', () => {
    const gone = row({ packs, presentationId: 99 });
    expect(validateDraft([gone], 0).errors[gone.key]?.quantity).toBeDefined();
    const huge = row({ packs, presentationId: 10, quantity: '9000' });
    expect(validateDraft([huge], 0).lines).toBeNull();
  });

  it('con 2 decimales redondea a la centésima de la moneda', () => {
    const r = row({ packs, presentationId: 10, quantity: '1', unitCost: '100.00' });
    expect(validateDraft([r], 2).groups[0].unitCost).toBe(833);
  });
});

describe('entrada por proveedor (skipEmpty)', () => {
  it('ignora filas con cantidad vacía y no las marca como error', () => {
    const empty = row({ variantId: 1, quantity: '' });
    const full = row({ variantId: 2, quantity: '4', unitCost: '100' });
    const result = validateDraft([empty, full], 0, { skipEmpty: true });
    expect(result.errors).toEqual({});
    expect(result.lines).toEqual([{ variant_id: 2, quantity: 4, unit_cost: 10_000 }]);
    expect(result.lineCount).toBe(1);
  });
  it('sin ninguna cantidad no hay nada que confirmar', () => {
    const result = validateDraft([row({ quantity: '' })], 0, { skipEmpty: true });
    expect(result.formError).toBe('Agrega al menos un producto');
    expect(result.lines).toBeNull();
  });
});

describe('textos y propuestas', () => {
  const packs = [BOX, HALF];
  it('describe «3 cajas × 12 = 36 unidades»', () => {
    expect(describeLineUnits({ packs, presentationId: 10 }, 3)).toBe('3 cajas × 12 = 36 unidades');
    expect(describeLineUnits({ packs, presentationId: 10 }, 1)).toBe('1 caja × 12 = 12 unidades');
    expect(describeLineUnits({ packs, presentationId: null }, 1)).toBe('1 unidad');
  });
  it('propone el último costo de caja o costo × unidades', () => {
    const base = { baseCost: 80_000, lastCost: 75_000 };
    const withLast = [{ ...BOX, lastPackCost: 950_000 }, HALF];
    expect(proposedCost({ ...base, packs: withLast }, null)).toBe(75_000);
    expect(proposedCost({ ...base, packs: withLast }, 10)).toBe(950_000);
    expect(proposedCost({ ...base, packs: withLast }, 11)).toBe(480_000);
  });
  it('elige la siguiente presentación libre para «otra presentación»', () => {
    const a = row({ packs: [BOX, HALF], presentationId: 10 });
    expect(nextFreePresentation([a], 1)).toEqual({ ok: true, presentationId: 11 });
    const b = row({ packs: [BOX, HALF], presentationId: 11 });
    const c = row({ packs: [BOX, HALF], presentationId: null });
    expect(nextFreePresentation([a, b], 1)).toEqual({ ok: true, presentationId: null });
    expect(nextFreePresentation([a, b, c], 1).ok).toBe(false);
  });
  it('describe una línea de factura con cajas y sueltas', () => {
    const item = {
      quantity: 38,
      packs: [{ presentation_id: 10, presentation_name: 'Caja ×12', packs: 3, units_each: 12, pack_cost: 1, line_total: 3 }],
      loose_units: 2,
    } as SupplierPurchaseItem;
    expect(describePurchasedItem(item)).toBe('3 cajas × 12 = 36 u + 2 sueltas → 38 unidades');
    expect(describePurchasedItem({ quantity: 1 } as SupplierPurchaseItem)).toBe('1 unidad');
  });
  it('pie con unidades y cajas', () => {
    expect(summaryText(3, 164, 14)).toBe('3 productos · 164 unidades (14 cajas/paquetes)');
    expect(summaryText(1, 1, 0)).toBe('1 producto · 1 unidad');
  });
  it('convierte una fila del catálogo en fila vacía con costo precargado', () => {
    const entry = {
      variant_id: 5, product_name: 'Gomitas', attributes: {}, sku: null, barcode: null, stock: 3,
      stock_min: 10, cost: 80_000, last_cost: 75_000, supplier_sku: null, is_preferred: true,
      packs: [{ ...BOX, last_pack_cost: null }],
    } as CatalogRow;
    const r = catalogToRow(entry, 'k', '', 0);
    expect(r.quantity).toBe('');
    expect(r.unitCost).toBe('750');
    expect(r.packs[0].lastPackCost).toBeNull();
    expect(r.stockMin).toBe(10);
  });
});

describe('F-02 · quitar una fila de la compra', () => {
  it('fila precargada o sin tocar: se quita directo (sin preguntar)', () => {
    // cantidad inicial «1» de una fila recién agregada y costo propuesto: nada escrito por la persona
    expect(removeDecision(row({ quantity: '1', unitCost: '1500' }))).toBe('direct');
    // «Entrada por proveedor»: cantidad vacía, costo precargado
    expect(removeDecision(row({ quantity: '', unitCost: '750', origin: 'catalog' }))).toBe('direct');
  });

  it('fila con cantidad o costo escritos: pide confirmación', () => {
    expect(removeDecision(row({ quantity: '4', edited: true }))).toBe('confirm');
    expect(removeDecision(row({ quantity: '', unitCost: '900', edited: true }))).toBe('confirm');
    expect(rowHasData(row({ quantity: '2', unitCost: '', edited: true }))).toBe(true);
  });

  it('tocada pero en 0 o vacía: quita directo', () => {
    expect(removeDecision(row({ quantity: '0', unitCost: '', edited: true }))).toBe('direct');
    expect(removeDecision(row({ quantity: '', unitCost: '0', edited: true }))).toBe('direct');
    expect(removeDecision(row({ quantity: ' ', unitCost: ' ', edited: true }))).toBe('direct');
  });

  it('quitar es solo local: recalcula el total y la fila quitada no se envía', () => {
    const gomitas = row({ variantId: 1, quantity: '2', unitCost: '1000', key: 'a', edited: true });
    const chocolates = row({ variantId: 2, quantity: '3', unitCost: '500', key: 'b', edited: true });
    const rows = [gomitas, chocolates];
    const before = validateDraft(rows, 0);
    expect(before.total).toBe(2 * 100_000 + 3 * 50_000);
    expect(before.lines).toHaveLength(2);

    const { rows: after, removed, index } = removeDraftRow(rows, 'a');
    expect(removed).toBe(gomitas);
    expect(index).toBe(0);
    expect(after).toEqual([chocolates]);
    expect(rows).toHaveLength(2); // no muta lo anterior
    const validation = validateDraft(after, 0);
    expect(validation.total).toBe(3 * 50_000);
    expect(validation.lines).toEqual([{ variant_id: 2, quantity: 3, unit_cost: 50_000 }]);
    expect(validation.lines!.some(line => line.variant_id === 1)).toBe(false);
  });

  it('quitar una fila con error de validación habilita registrar el resto', () => {
    const bad = row({ variantId: 1, key: 'bad', quantity: '', unitCost: '1000' });
    const good = row({ variantId: 2, key: 'good', quantity: '1', unitCost: '1000' });
    expect(validateDraft([bad, good], 0).lines).toBeNull();
    expect(validateDraft(removeDraftRow([bad, good], 'bad').rows, 0).lines).not.toBeNull();
  });

  it('quitar la última fila deja la compra vacía (no se puede registrar)', () => {
    const only = row({ key: 'only' });
    const validation = validateDraft(removeDraftRow([only], 'only').rows, 0);
    expect(validation.lines).toBeNull();
    expect(validation.formError).toBe('Agrega al menos un producto');
    expect(validation.total).toBe(0);
  });

  it('en «Entrada por proveedor» una fila vacía quitada no cambia el total ni lo enviado', () => {
    const filled = row({ variantId: 1, key: 'f', quantity: '2', unitCost: '1000', edited: true });
    const empty = row({ variantId: 2, key: 'e', quantity: '', unitCost: '500', origin: 'catalog' });
    const withEmpty = validateDraft([filled, empty], 0, { skipEmpty: true });
    const without = validateDraft(removeDraftRow([filled, empty], 'e').rows, 0, { skipEmpty: true });
    expect(without.total).toBe(withEmpty.total);
    expect(without.lines).toEqual(withEmpty.lines);
  });

  it('quitar una clave inexistente no cambia nada', () => {
    const rows = [row({ key: 'a' })];
    const result = removeDraftRow(rows, 'zzz');
    expect(result.removed).toBeNull();
    expect(result.rows).toEqual(rows);
  });

  it('el producto quitado puede volver a agregarse; deshacer lo devuelve a su sitio', () => {
    const a = row({ variantId: 1, key: 'a' });
    const b = row({ variantId: 2, key: 'b' });
    const c = row({ variantId: 3, key: 'c' });
    const { rows, removed, index } = removeDraftRow([a, b, c], 'b');
    expect(rows.map(r => r.key)).toEqual(['a', 'c']);
    expect(restoreDraftRow(rows, removed!, index).map(r => r.key)).toEqual(['a', 'b', 'c']);
    // Si ya se volvió a agregar el mismo producto a mano, deshacer no lo duplica.
    const readded = [...rows, row({ variantId: 2, key: 'again' })];
    expect(restoreDraftRow(readded, removed!, index)).toHaveLength(3);
    // Volver a agregar con una fila nueva es posible porque ya no está en la lista.
    expect(rows.some(r => r.variantId === 2)).toBe(false);
  });

  it('quitar solo la fila de una presentación deja la otra presentación del producto', () => {
    const loose = row({ variantId: 1, key: 'loose', presentationId: null, packs: [BOX] });
    const box = row({ variantId: 1, key: 'box', presentationId: 10, packs: [BOX], quantity: '2', unitCost: '12000', edited: true });
    const after = removeDraftRow([loose, box], 'loose').rows;
    expect(after.map(r => r.key)).toEqual(['box']);
    expect(validateDraft(after, 0).lines).toEqual([
      { variant_id: 1, quantity: 2, unit_cost: 1_200_000, presentation_id: 10 },
    ]);
  });
});
