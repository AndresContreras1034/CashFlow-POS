// Devoluciones en fracciones (celular): lógica pura del campo decimal con tope en milésimas, contra los mismos vectores
// compartidos con el PC (`vectores.json`). Sin flotantes: todo en milésimas enteras; el importe sale de `lineAmount` (cart.ts).
// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lineGross } from './cart';
import {
  addReturnMilli, chipReturn, commitReturnText, firstReturnMilli, isDecimalReturn, itemMilli, limitMilli, setItemMilli,
  estimateReturnAmount, stepReturn, toReturnLine, type ReturnItem,
} from './returnFraction';
import { qtyErrorMessage } from './qtyMessages';
import { allocateProportionally, netPerLine } from './returnNet';
import { returnableByProduct, validateReturnDraft, type ReturnLimit, type ReturnReportRecord, type SaleOption } from './returnReports';

/* eslint-disable @typescript-eslint/no-explicit-any */
const DOC: any = JSON.parse(
  readFileSync(new URL('../../src-tauri/tests/data/cross/fraccion/vectores.json', import.meta.url), 'utf8') as string,
);

const item = (quantity = 1, quantity_milli?: number): ReturnItem => ({
  productId: 'Q', name: 'Queso', quantity, ...(quantity_milli !== undefined ? { quantity_milli } : {}),
});
const limit = (maxMilli: number, unitPrice = 333_300): ReturnLimit => ({
  name: 'Queso', max: Math.floor(maxMilli / 1000), maxMilli, fractional: true, unitPrice,
});
const WIDE = 100_000_000;

describe('devolución fraccionaria: campo decimal con tope en milésimas', () => {
  it('devolver 0,25 de 0,75 (venta fraccionaria): cantidad exacta, techo en `quantity` e importe de lineAmount', () => {
    const lim = limit(750);
    const result = commitReturnText(item(1, 750), lim, 0, 0, '0,25');
    expect(result.error).toBeUndefined();
    expect(result.item).toEqual({ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 250 });
    expect(result.text).toBe('0,25');
    // 333.300 × 0,25 = 83.325 centésimas → $833 (mitad hacia afuera, un solo redondeo).
    expect(lineGross(toReturnLine(result.item, lim, 0, 0))).toBe(83_300);
  });

  it('acepta coma o punto y normaliza el texto («0.125» → «0,125»)', () => {
    for (const text of ['0.125', '0,125', '.125', '0,1250']) {
      const result = commitReturnText(item(1, 750), limit(750), 0, 0, text);
      expect(result.item.quantity_milli, text).toBe(125);
      expect(result.text, text).toBe('0,125');
    }
  });

  it('intentar devolver más de lo que queda: error en español con el máximo y el renglón NO cambia', () => {
    const before = item(1, 750);
    const result = commitReturnText(before, limit(750), 0, 0, '0,8');
    expect(result.error).toBe('De «Queso» solo se pueden devolver 0,75 de esa venta.');
    expect(result.item).toBe(before);
    expect(result.text).toBe('0,75'); // vuelve a la cantidad vigente
  });

  it('el tope descuenta lo ya devuelto en otros informes (en milésimas)', () => {
    const sale: SaleOption = { saleLocalId: 5, createdAt: '', total: 0, lines: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750, unitPrice: 333_300, fractional: true }] };
    const prior = [{ id: 'p', saleLocalId: 5, items: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 250 }] }] as unknown as ReturnReportRecord[];
    const lim = returnableByProduct(sale, prior).get('Q')!;
    expect(lim).toMatchObject({ maxMilli: 500, fractional: true, unitPrice: 333_300 });
    expect(commitReturnText(item(1, 250), lim, 0, 0, '0,5').error).toBeUndefined();
    expect(commitReturnText(item(1, 250), lim, 0, 0, '0,501').error).toContain('solo se pueden devolver 0,5 de esa venta');
    // Editar el propio informe no se cuenta contra sí mismo.
    expect(returnableByProduct(sale, [{ ...prior[0], id: 'mio' } as ReturnReportRecord], 'mio').get('Q')!.maxMilli).toBe(750);
  });

  it('sin nada por devolver: «ya no queda nada»', () => {
    const result = commitReturnText(item(1, 250), limit(0), 0, 0, '0,25');
    expect(result.error).toBe('De «Queso» ya no queda nada por devolver de esa venta.');
  });

  it('devolver todo: el máximo exacto se acepta, y un múltiplo de 1000 deja el renglón ENTERO (sin quantity_milli)', () => {
    expect(commitReturnText(item(1, 250), limit(750), 0, 0, '0,75').item).toEqual({ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750 });
    const whole = commitReturnText(item(1, 500), limit(2000), 0, 0, '2');
    expect(whole.item).toEqual({ productId: 'Q', name: 'Queso', quantity: 2 });
    expect(whole.item.quantity_milli).toBeUndefined();
  });

  it('errores del campo: más de 3 decimales, cero, vacío, texto — mensajes en español y renglón intacto', () => {
    const before = item(1, 500);
    const cases: [string, string][] = [['0,0001', 'mas_de_3_decimales'], ['0', 'cantidad_cero'], ['', 'vacio'], ['1e2', 'caracter_invalido'], ['1,5,2', 'dos_separadores']];
    for (const [text, code] of cases) {
      const result = commitReturnText(before, limit(WIDE), 0, 0, text);
      expect(result.error, text).toBe(qtyErrorMessage(code as any));
      expect(result.item, text).toBe(before);
    }
  });

  it('importe: una devolución cuyo importe redondea a $0 se rechaza igual que la venta', () => {
    const result = commitReturnText(item(1, 500), limit(WIDE, 33_300), 0, 0, '0,001');
    expect(result.error).toBe(qtyErrorMessage('importe_cero'));
  });

  it('atajos ½ ¼ ⅛ 1 PONEN la cantidad y respetan el tope', () => {
    expect(chipReturn(item(1, 750), limit(750), 0, 0, 250).item.quantity_milli).toBe(250);
    expect(chipReturn(item(1, 750), limit(750), 0, 0, 125).item.quantity_milli).toBe(125);
    const over = chipReturn(item(1, 250), limit(500), 0, 0, 1000);
    expect(over.error).toBe('De «Queso» solo se pueden devolver 0,5 de esa venta.');
    expect(over.item.quantity_milli).toBe(250);
  });

  it('«+» y «−» mueven una unidad entera; no pasan del tope ni bajan de cero', () => {
    expect(stepReturn(item(2), limit(3500), 0, 0, 1).item).toEqual({ productId: 'Q', name: 'Queso', quantity: 3 });
    expect(stepReturn(item(1, 500), limit(1500), 0, 0, 1).item.quantity_milli).toBe(1500);
    expect(stepReturn(item(1, 500), limit(900), 0, 0, 1).error).toContain('solo se pueden devolver 0,9');
    expect(stepReturn(item(1, 500), limit(900), 0, 0, -1).error).toContain('no puede bajar de cero');
  });

  it('agregar un renglón: empieza en una unidad o en lo que quede; volver a tocarlo suma sin pasar del tope', () => {
    expect(firstReturnMilli(limit(750))).toBe(750);
    expect(firstReturnMilli(limit(5000))).toBe(1000);
    expect(addReturnMilli(setItemMilli(item(), 750), limit(2000)).quantity_milli).toBe(1750);
    expect(addReturnMilli(setItemMilli(item(), 1750), limit(2000))).toMatchObject({ quantity: 2 });
    expect(addReturnMilli(setItemMilli(item(), 1750), limit(2000)).quantity_milli).toBeUndefined();
    expect(itemMilli(addReturnMilli(setItemMilli(item(), 1750), limit(2000)))).toBe(2000);
  });

  it('dos candados: solo con la capacidad `fractionalSales` Y una línea fraccionaria / variante «Caja»', () => {
    expect(isDecimalReturn(limit(750), true)).toBe(true);
    expect(isDecimalReturn(limit(750), false)).toBe(false);
    expect(isDecimalReturn({ name: 'G', max: 5, maxMilli: 5000 }, true)).toBe(false);
    expect(isDecimalReturn(undefined, true)).toBe(false);
    expect(limitMilli(undefined, 10_000)).toBe(10_000_000);
  });

  it('lo que guarda el borrador pasa la validación del informe (ni más de lo vendido ni más de lo declarado)', () => {
    const sale: SaleOption = { saleLocalId: 5, createdAt: '', total: 0, lines: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750, fractional: true }] };
    const returnable = returnableByProduct(sale, []);
    const draft = (items: ReturnItem[]) => ({ reportDate: '2026-12-23', storeId: 's', storeName: 'T', reason: 'damaged' as const, note: '', saleLocalId: 5, items });
    expect(validateReturnDraft(draft([item(1, 250)]), '2026-12-23', returnable)).toBeNull();
    expect(validateReturnDraft(draft([item(1, 750)]), '2026-12-23', returnable)).toBeNull();
    expect(validateReturnDraft(draft([item(1, 250), item(1, 250), item(1, 500)]), '2026-12-23', returnable))
      .toBe('De «Queso» solo se pueden devolver 0,75 de esa venta.');
  });

  it('vectores.json: cada línea fraccionaria del contrato, escrita en el campo de devolución, da la misma cantidad e importe (o el mismo error)', () => {
    let checked = 0;
    for (const caso of DOC.casos) {
      for (const sub of caso.subcasos) {
        if (sub.tipo !== 'linea' || sub.caja !== true) continue;
        const lim = { ...limit(WIDE, sub.precio_centimas) };
        const result = commitReturnText(item(1), lim, sub.decimals, 0, sub.texto_cantidad);
        const ctx = `caso ${caso.id}: ${JSON.stringify(sub)}`;
        if (sub.error) {
          expect(result.error, ctx).toBe(qtyErrorMessage(sub.error));
        } else {
          expect(result.error, ctx).toBeUndefined();
          expect(itemMilli(result.item), ctx).toBe(sub.qty_milli);
          expect(lineGross(toReturnLine(result.item, lim, sub.decimals, 0)), ctx).toBe(sub.importe_centimas);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('vectores.json (devolución U/V): el tope en milésimas coincide con «quedan»', () => {
    for (const caso of DOC.casos) {
      for (const sub of caso.subcasos) {
        if (sub.tipo !== 'devolucion') continue;
        const sale: SaleOption = { saleLocalId: 1, createdAt: '', total: 0, lines: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: sub.vendido_milli, fractional: true }] };
        const [first, second] = sub.devoluciones_milli as number[];
        const prior = [{ id: 'p', saleLocalId: 1, items: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: first }] }] as unknown as ReturnReportRecord[];
        const lim = returnableByProduct(sale, prior).get('Q')!;
        expect(lim.maxMilli, caso.id).toBe(sub.vendido_milli - first);
        const typed = String(second / 1000).replace('.', ',');
        const result = commitReturnText(item(1), lim, sub.decimals, 0, typed);
        if (sub.error) expect(result.error, caso.id).toContain(`solo se pueden devolver ${String((sub.vendido_milli - first) / 1000).replace('.', ',')}`);
        else expect(itemMilli(result.item), caso.id).toBe(second);
      }
    }
  });
});

describe('valor estimado = el del PC (return_amounts_milli)', () => {
  // Venta del PC: 0,75 de $311.200 (31.120.000 centésimas) = $233.400; descuento global $5.400 → neto $228.000.
  const PRICE = 31_120_000;
  const sale = (extra: Partial<SaleOption['lines'][number]> = {}): SaleOption => {
    const gross = 23_340_000;
    const nets = netPerLine({ discount: 540_000, total: gross - 540_000 }, [{ discount: 0, subtotal: gross }])!;
    return { saleLocalId: 9, createdAt: '', total: gross - 540_000, lines: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 750, unitPrice: PRICE, netValue: nets[0], fractional: true, ...extra }] };
  };
  const lim = (reports: ReturnReportRecord[] = []) => returnableByProduct(sale(), reports).get('Q')!;

  it('0,25 de una venta de 0,75 con descuento global vale $76.000 (no $77.800)', () => {
    expect(estimateReturnAmount(item(1, 250), lim(), 0)).toBe(7_600_000);
    // El cálculo viejo (precio × cantidad, sin descuento) daba 77.800.
    expect(lineGross(toReturnLine(item(1, 250), lim(), 0, 0))).toBe(7_780_000);
  });

  it('tres partes (0,25 + 0,25 + 0,25) suman EXACTAMENTE lo cobrado, con cualquier decimal de moneda', () => {
    for (const decimals of [0, 1, 2]) {
      let value = 0;
      const reports: ReturnReportRecord[] = [];
      for (let part = 0; part < 3; part += 1) {
        const limit = lim(reports);
        expect(limit.maxMilli).toBe(750 - 250 * part);
        value += estimateReturnAmount(item(1, 250), limit, decimals)!;
        reports.push({ id: `r${part}`, saleLocalId: 9, items: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: 250 }] } as unknown as ReturnReportRecord);
      }
      expect(value, `decimales ${decimals}`).toBe(22_800_000);
    }
  });

  it('tres partes desiguales (0,1 + 0,333 + 0,317) suman el todo', () => {
    const parts = [100, 333, 317];
    let value = 0;
    const reports: ReturnReportRecord[] = [];
    parts.forEach((milli, index) => {
      value += estimateReturnAmount(item(1, milli), lim(reports), 0)!;
      reports.push({ id: `r${index}`, saleLocalId: 9, items: [{ productId: 'Q', name: 'Queso', quantity: 1, quantity_milli: milli }] } as unknown as ReturnReportRecord);
    });
    expect(value).toBe(22_800_000);
  });

  it('devolver todo vale exactamente el neto de la línea', () => {
    expect(estimateReturnAmount(item(1, 750), lim(), 0)).toBe(22_800_000);
  });

  it('varias líneas del mismo producto: no se inventa un valor', () => {
    const base = sale().lines[0];
    const two: SaleOption = { ...sale(), lines: [base, { ...base, quantity_milli: 500 }] };
    const limit = returnableByProduct(two, []).get('Q')!;
    expect(limit.noEstimate).toBe(true);
    expect(estimateReturnAmount(item(1, 250), limit, 0)).toBeNull();
  });

  it('sin neto (venta antigua) usa precio × cantidad; sin precio, nada', () => {
    expect(estimateReturnAmount(item(1, 250), limit(750), 0)).toBe(lineGross(toReturnLine(item(1, 250), limit(750), 0, 0)));
    expect(estimateReturnAmount(item(1, 250), { ...limit(750), unitPrice: undefined }, 0)).toBeNull();
  });
});

describe('netPerLine (espejo de net_per_line del PC)', () => {
  it('sin descuento global el neto es el subtotal', () => {
    expect(netPerLine({ discount: 500, total: 3000 }, [{ discount: 500, subtotal: 2000 }, { discount: 0, subtotal: 1000 }])).toEqual([2000, 1000]);
  });
  it('el global se reparte como la venta (vector de calc.rs: 9999 y 1 con 100 → 9899 y 1)', () => {
    expect(netPerLine({ discount: 100, total: 9900 }, [{ discount: 0, subtotal: 9999 }, { discount: 0, subtotal: 1 }])).toEqual([9899, 1]);
  });
  it('descuento incoherente o total que no cuadra → null', () => {
    expect(netPerLine({ discount: 100, total: 1500 }, [{ discount: 500, subtotal: 2000 }])).toBeNull();
    expect(netPerLine({ discount: 0, total: 1 }, [{ discount: 0, subtotal: 2000 }])).toBeNull();
  });
  it('el reparto suma exacto y da el resto a los mayores residuos', () => {
    const shares = allocateProportionally(10, [1, 1, 1]);
    expect(shares).toEqual([4, 3, 3]);
    expect(allocateProportionally(0, [1, 2])).toEqual([0, 0]);
  });
});
