// F-10: los 34 casos de dinero de `vectores.json` (DISENO-VENTA-FRACCIONADA §9) pasados por el CARRITO (`cart.ts`), por la
// jornada (`toWorkdaySale`), por la edición (`buildEditedSale`), por las devoluciones (`returnReports`) y por el aviso de
// sobreventa. Es el mismo archivo que prueba el PC en Rust. Sin flotantes ni redondeos propios: todo sale de `quantity.ts`.
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import {
  addMilliToCart, cartAmountError, cartHasInvalidDiscount, collectionPayments, computeCheckout, computeCollection,
  lineAmountError, lineGross, lineNet, setLineText, withMilli, type CartLine,
} from './cart';
import { toWorkdaySale } from './mobileWorkday';
import { oversellQuestion } from './oversell';
import { QTY_SCALE, boxesAvailable, formatQty, parseQty, presentationConsumedMilli, prorateAmount, returnValue } from './quantity';
import { qtyErrorMessage } from './qtyMessages';
import { returnableByProduct, validateReturnDraft, type SaleOption } from './returnReports';
import { buildEditedSale } from './saleEdit';

/* eslint-disable @typescript-eslint/no-explicit-any */
const DOC: any = JSON.parse(
  readFileSync(new URL('../../src-tauri/tests/data/cross/fraccion/vectores.json', import.meta.url), 'utf8') as string,
);

const line = (price: number, decimals: number, fractional = true, extra: Partial<CartLine> = {}): CartLine => ({
  variant_id: 7, product_name: 'Queso', attributes: {}, unit_price: price, quantity: 1, discount: 0, stock: 100,
  fractional, decimals, ...extra,
});

/** Texto del vendedor → línea del carrito; falla la prueba si el texto no es válido. */
const typed = (price: number, decimals: number, text: string, fractional = true, extra: Partial<CartLine> = {}): CartLine => {
  const result: any = setLineText(line(price, decimals, fractional, extra), text);
  expect(result.error, `«${text}»`).toBeUndefined();
  return result.line;
};

const saleOf = (lines: CartLine[], discount = 0): SaleDetail => {
  const gross = lines.reduce((sum, l) => sum + lineGross(l), 0);
  const items = lines.map((l, index) => ({
    id: index + 1, sale_id: 1, variant_id: l.variant_id + index, quantity: l.quantity,
    ...(l.qty_milli !== undefined ? { qty_milli: l.qty_milli } : {}),
    unit_price: l.unit_price, unit_cost: 0, discount: l.discount, tax: 0, subtotal: lineNet(l),
  }));
  return {
    id: 1, store_id: null, customer_id: null, subtotal: gross, tax: 0, discount: discount + lines.reduce((s, l) => s + l.discount, 0),
    total: gross - discount - lines.reduce((s, l) => s + l.discount, 0), status: 'completed', notes: null, courtesy_reason: null,
    cash_received: null, change_given: null, created_by: 'Andrés', created_at: '2026-12-22T15:00:00.000Z',
    voided_at: null, void_reason: null, voided_by: null, items,
    payments: [], item_names: items.map(i => ({ item_id: i.id, product_name: 'Queso', sku: null, attributes: {} })),
  } as SaleDetail;
};

const wire = (sale: SaleDetail) => toWorkdaySale({ sale, barcodes: { 7: 'A', 8: 'B' } }, 'shift-1', null);

function runSub(id: string, sub: any) {
  const ctx = `caso ${id}: ${JSON.stringify(sub)}`;
  switch (sub.tipo) {
    case 'parse': {
      const result: any = setLineText(line(100, 0, sub.caja), sub.texto);
      if (sub.error) {
        expect(result.error, ctx).toBe(sub.error);
        expect(qtyErrorMessage(sub.error).length, ctx).toBeGreaterThan(10); // todo código estable tiene mensaje en español
      } else {
        expect(result.error, ctx).toBeUndefined();
        expect(result.line.qty_milli ?? result.line.quantity * QTY_SCALE, ctx).toBe(sub.qty_milli);
        // Una cantidad entera deja la línea ENTERA (sin `qty_milli`).
        if (sub.qty_milli % QTY_SCALE === 0) expect(result.line.qty_milli, ctx).toBeUndefined();
      }
      break;
    }
    case 'linea': {
      const l = typed(sub.precio_centimas, sub.decimals, sub.texto_cantidad, sub.caja);
      if (sub.error) {
        expect(lineAmountError(l), ctx).toBe(sub.error);
        expect(cartAmountError([l])?.code, ctx).toBe(sub.error);
        break;
      }
      expect(lineAmountError(l), ctx).toBeNull();
      expect(lineGross(l), ctx).toBe(sub.importe_centimas);
      // Por la jornada: el bruto viaja SIN recalcular, y una línea entera sale como siempre.
      const item = wire(saleOf([l])).items[0];
      expect(item.subtotal, ctx).toBe(sub.importe_centimas);
      if (sub.qty_milli % QTY_SCALE === 0) {
        expect(item.quantity, ctx).toBe(sub.qty_milli / QTY_SCALE);
        expect('quantity_milli' in item, ctx).toBe(false);
      } else {
        expect(item.quantity, ctx).toBe(0);
        expect(item.quantity_milli, ctx).toBe(sub.qty_milli);
      }
      break;
    }
    case 'suma_lineas': {
      const lines = sub.lineas.map((l: any, i: number) => typed(l.precio_centimas, sub.decimals, l.texto_cantidad, true, { variant_id: 7 + i }));
      expect(lines.map(lineGross), ctx).toEqual(sub.importes_centimas);
      const totals = computeCheckout({ lines, payments: [], isCourtesyFlag: false, cashReceived: null });
      expect(totals.subtotal, ctx).toBe(sub.total_centimas);
      const w = wire(saleOf(lines));
      expect(w.total, ctx).toBe(sub.total_centimas);
      expect(w.subtotal, ctx).toBe(sub.total_centimas);
      expect(w.items.map(i => i.subtotal), ctx).toEqual(sub.importes_centimas);
      if (sub.equivalente_entero_centimas !== undefined) expect(totals.total, ctx).toBe(sub.equivalente_entero_centimas);
      break;
    }
    case 'pagos': {
      // El cobro del celular: lo pagado ahora + lo fiado debe sumar el total, o se rechaza el registro.
      const paid = sub.pagos_centimas[0];
      const sum = sub.pagos_centimas.reduce((a: number, b: number) => a + b, 0);
      expect(sum === sub.total_centimas, ctx).toBe(sub.cuadra);
      const collection = computeCollection(sub.total_centimas, 'credit', paid);
      expect(collection.error, ctx).toBeNull();
      expect(collection.paidAmount + collection.creditAmount, ctx).toBe(sub.total_centimas);
      expect(collectionPayments(collection).reduce((a, p) => a + p.amount, 0) + collection.creditAmount, ctx).toBe(sub.total_centimas);
      break;
    }
    case 'descuento': {
      const l = typed(sub.precio_centimas, sub.decimals, sub.texto_cantidad, true, { discount: sub.descuento_centimas });
      if (sub.error) {
        expect(cartHasInvalidDiscount([l]), ctx).toBe(true);
        expect(sub.error, ctx).toBe('descuento_excede');
      } else {
        expect(cartHasInvalidDiscount([l]), ctx).toBe(false);
        expect(lineNet(l), ctx).toBe(sub.neto_centimas);
        expect(wire(saleOf([l])).items[0].subtotal, ctx).toBe(sub.neto_centimas);
      }
      break;
    }
    case 'edicion': {
      const before = typed(sub.precio_centimas, sub.decimals, sub.antes);
      const sale = saleOf([before]);
      const milli = (parseQty(sub.despues) as { milli: number }).milli;
      const { next, deltaMilli, delta } = buildEditedSale(
        sale, { items: [{ variant_id: 7, quantity: Math.ceil(milli / QTY_SCALE), qty_milli: milli }], reason: 'error' },
        [{ id: 7, name: 'Queso', price: sub.precio_centimas, stock: 100, fractional: true }],
        { allowFractional: true, decimals: sub.decimals, newCreditId: () => 'c' },
      );
      expect(next.total, ctx).toBe(sub.importe_despues_centimas);
      expect(sale.total, ctx).toBe(sub.importe_antes_centimas);
      expect(next.total - sale.total, ctx).toBe(sub.delta_importe_centimas);
      // Δ de stock: una sola salida/entrada exacta en milésimas (negativo del vector = baja el stock = sube lo vendido).
      expect(deltaMilli['7'], ctx).toBe(-sub.delta_stock_milli);
      expect(Math.abs(delta['7']), ctx).toBe(1); // lectores viejos: 0,25 → 1 (hacia afuera de cero)
      // La edición viaja con `quantity_milli` y el centinela; `next` conserva `qty_milli`.
      expect(next.items[0].qty_milli, ctx).toBe(milli);
      break;
    }
    case 'devolucion': {
      const sold = sub.vendido_milli;
      const values: number[] = [];
      let already = 0;
      let failure: any = null;
      for (const now of sub.devoluciones_milli) {
        const r: any = returnValue(sub.neto_centimas, sold, already, now, sub.decimals);
        if (r.error) { failure = r; break; }
        values.push(r.amount);
        already += now;
      }
      if (sub.error) {
        expect(failure?.error, ctx).toBe(sub.error);
        expect(failure.quedanMilli, ctx).toBe(sub.quedan_milli);
        expect(values, ctx).toEqual(sub.valores_centimas);
        // Por las devoluciones del celular: el tope por venta también lo rechaza, con el mensaje de «quedan».
        const option: SaleOption = { saleLocalId: 1, createdAt: '', total: sub.neto_centimas, lines: [{ productId: 'A', name: 'Queso', quantity: 1, quantity_milli: sold }] };
        const prior: any = [{ id: 'p', saleLocalId: 1, items: [{ productId: 'A', name: 'Queso', quantity: 1, quantity_milli: sub.devoluciones_milli[0] }] }];
        const draft: any = {
          reportDate: '2026-12-22', storeId: 's', storeName: 'T', reason: 'damaged', note: '', saleLocalId: 1,
          items: [{ productId: 'A', name: 'Queso', quantity: 1, quantity_milli: sub.devoluciones_milli[1] }],
        };
        expect(validateReturnDraft(draft, '2026-12-22', returnableByProduct(option, prior)), ctx)
          .toMatch(new RegExp(`solo se pueden devolver ${formatQty(sub.quedan_milli).replace(',', ',')}`));
      } else {
        expect(failure, ctx).toBeNull();
        expect(values, ctx).toEqual(sub.valores_centimas);
        expect(values.reduce((a, b) => a + b, 0), ctx).toBe(sub.suma_centimas);
        expect(sub.suma_centimas, ctx).toBe(sub.neto_centimas);
      }
      break;
    }
    case 'prorrata':
      expect(prorateAmount(sub.total_centimas, sub.parte_milli, sub.todo_milli, sub.decimals), ctx).toBe(sub.esperado_centimas);
      break;
    case 'stock': {
      let stock = (parseQty(sub.inicial) as { milli: number }).milli;
      const balances: number[] = [];
      for (const op of sub.ops) {
        const milli = (parseQty(op.texto) as { milli: number }).milli;
        // La venta que deja el stock corto pregunta (sobreventa) con decimales; no la rechaza el cálculo.
        if (op.op === 'venta' && milli > stock) {
          const question = oversellQuestion([{ variant_id: 7, product_name: 'Queso', quantity: 1, qty_milli: milli, stock: Math.floor(stock / QTY_SCALE), stock_milli: stock }]);
          expect(question, ctx).toContain(formatQty(stock));
          expect(question, ctx).toContain(formatQty(milli));
        } else {
          expect(oversellQuestion([{ variant_id: 7, product_name: 'Queso', quantity: 1, qty_milli: milli, stock: Math.floor(stock / QTY_SCALE), stock_milli: stock }]), ctx).toBeNull();
        }
        stock += op.op === 'venta' ? -milli : milli;
        balances.push(stock);
      }
      expect(balances, ctx).toEqual(sub.saldos_milli);
      expect(balances.map(b => formatQty(b)), ctx).toEqual(sub.saldos_formato);
      break;
    }
    case 'fusion': {
      let cart: CartLine[] = [];
      for (const text of sub.textos) {
        const milli = (parseQty(text) as { milli: number }).milli;
        cart = addMilliToCart(cart, line(sub.precio_centimas, sub.decimals), milli);
      }
      expect(cart.length, ctx).toBe(1); // se fusiona por variante
      expect(cart[0].qty_milli ?? cart[0].quantity * QTY_SCALE, ctx).toBe(sub.fusionado_milli);
      expect(lineGross(cart[0]), ctx).toBe(sub.fusionado_importe_centimas);
      // Sin fusionar cada mitad redondea por su lado y el total se corre un peso.
      const separate = sub.textos.map((t: string) => lineGross(typed(sub.precio_centimas, sub.decimals, t))).reduce((a: number, b: number) => a + b, 0);
      expect(separate, ctx).toBe(sub.sin_fusionar_total_centimas);
      break;
    }
    case 'presentacion': {
      const stock = (parseQty(sub.stock_inicial) as { milli: number }).milli;
      const qty = (parseQty(sub.cantidad) as { milli: number }).milli;
      const consumed = presentationConsumedMilli(qty, sub.unidades);
      expect(consumed, ctx).toBe(sub.consumido_milli);
      expect(stock - consumed!, ctx).toBe(sub.stock_final_milli);
      expect(boxesAvailable(sub.stock_final_milli, sub.unidades), ctx).toBe(sub.cajas_visibles);
      break;
    }
    case 'margen': {
      const l = typed(sub.precio_centimas, sub.decimals, sub.texto_cantidad);
      expect(lineGross(l), ctx).toBe(sub.venta_centimas);
      const cost = lineGross({ ...l, unit_price: sub.costo_centimas });
      expect(cost, ctx).toBe(sub.costo_total_centimas);
      expect(lineGross(l) - cost, ctx).toBe(sub.margen_centimas);
      break;
    }
    case 'contrato':
      // AF (capacidad apagada) se prueba en `fraccion.apagada.test.ts`; AG (reimportar) es del PC.
      expect(typeof sub.nota).toBe('string');
      break;
    default:
      throw new Error(`tipo de vector sin probar: ${sub.tipo} (caso ${id})`);
  }
}

describe('vectores.json por el carrito, la jornada, la edición y las devoluciones', () => {
  it('trae los 34 casos del diseño', () => {
    expect(DOC.casos).toHaveLength(34);
    expect(DOC.escala).toBe(1000);
  });
  for (const caso of DOC.casos) {
    it(`caso ${caso.id}: ${caso.descripcion}`, () => {
      expect(caso.subcasos.length).toBeGreaterThan(0);
      for (const sub of caso.subcasos) runSub(caso.id, sub);
    });
  }
  it('withMilli normaliza: un múltiplo de 1000 deja la línea entera', () => {
    const base = line(100, 0);
    expect(withMilli(base, 2000)).toEqual({ ...base, quantity: 2 });
    expect(withMilli(base, 2500)).toEqual({ ...base, quantity: 3, qty_milli: 2500 });
    expect(withMilli(withMilli(base, 2500), 3000).qty_milli).toBeUndefined();
  });
});
