// @ts-expect-error El proyecto no incluye los tipos de Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  QTY_MAX_MILLI,
  QTY_SCALE,
  boxesAvailable,
  formatQty,
  lineAmount,
  lineAmountChecked,
  netAmount,
  parseQty,
  presentationConsumedMilli,
  prorateAmount,
  returnValue,
} from './quantity';

/* eslint-disable @typescript-eslint/no-explicit-any */
const DOC: any = JSON.parse(
  readFileSync(new URL('../../src-tauri/tests/data/cross/fraccion/vectores.json', import.meta.url), 'utf8') as string,
);

const ok = (r: any): number => {
  expect(r.error, JSON.stringify(r)).toBeUndefined();
  return r.milli ?? r.amount;
};

function runSub(id: string, sub: any) {
  const ctx = `caso ${id}: ${JSON.stringify(sub)}`;
  switch (sub.tipo) {
    case 'parse': {
      const r: any = parseQty(sub.texto, sub.caja);
      if (sub.error) {
        expect(r.error, ctx).toBe(sub.error);
      } else {
        expect(ok(r), ctx).toBe(sub.qty_milli);
        if (sub.formato !== undefined) expect(formatQty(r.milli), ctx).toBe(sub.formato);
      }
      break;
    }
    case 'linea': {
      const milli = ok(parseQty(sub.texto_cantidad, sub.caja));
      expect(milli, ctx).toBe(sub.qty_milli);
      const r: any = lineAmountChecked(sub.precio_centimas, milli, sub.decimals);
      if (sub.error) expect(r.error, ctx).toBe(sub.error);
      else expect(ok(r), ctx).toBe(sub.importe_centimas);
      break;
    }
    case 'suma_lineas': {
      const amounts = sub.lineas.map((l: any) =>
        ok(lineAmountChecked(l.precio_centimas, ok(parseQty(l.texto_cantidad, true)), sub.decimals)),
      );
      expect(amounts, ctx).toEqual(sub.importes_centimas);
      const total = amounts.reduce((a: number, b: number) => a + b, 0);
      expect(total, ctx).toBe(sub.total_centimas);
      if (sub.equivalente_entero_centimas !== undefined) expect(total, ctx).toBe(sub.equivalente_entero_centimas);
      // `solo_pc` (IVA incluido y reparto del descuento global) lo calcula el servidor: se verifica en Rust.
      if (sub.solo_pc) expect(Object.keys(sub.solo_pc).length, ctx).toBeGreaterThan(0);
      break;
    }
    case 'pagos': {
      const sum = sub.pagos_centimas.reduce((a: number, b: number) => a + b, 0);
      expect(sum === sub.total_centimas, ctx).toBe(sub.cuadra);
      break;
    }
    case 'descuento': {
      const gross = ok(lineAmountChecked(sub.precio_centimas, ok(parseQty(sub.texto_cantidad, true)), sub.decimals));
      const r: any = netAmount(gross, sub.descuento_centimas);
      if (sub.error) expect(r.error, ctx).toBe(sub.error);
      else expect(ok(r), ctx).toBe(sub.neto_centimas);
      break;
    }
    case 'edicion': {
      const a = ok(parseQty(sub.antes, true));
      const d = ok(parseQty(sub.despues, true));
      const ia = ok(lineAmountChecked(sub.precio_centimas, a, sub.decimals));
      const id2 = ok(lineAmountChecked(sub.precio_centimas, d, sub.decimals));
      expect(ia, ctx).toBe(sub.importe_antes_centimas);
      expect(id2, ctx).toBe(sub.importe_despues_centimas);
      expect(id2 - ia, ctx).toBe(sub.delta_importe_centimas);
      expect(-(d - a), ctx).toBe(sub.delta_stock_milli);
      break;
    }
    case 'devolucion': {
      let already = 0;
      const values: number[] = [];
      sub.devoluciones_milli.forEach((now: number, i: number) => {
        const r: any = returnValue(sub.neto_centimas, sub.vendido_milli, already, now, sub.decimals);
        if (i < sub.valores_centimas.length) {
          values.push(ok(r));
          already += now;
        } else {
          expect(r.error, ctx).toBe(sub.error);
          expect(r.quedanMilli, ctx).toBe(sub.quedan_milli);
        }
      });
      expect(values, ctx).toEqual(sub.valores_centimas);
      if (sub.suma_centimas !== undefined) expect(values.reduce((a, b) => a + b, 0), ctx).toBe(sub.suma_centimas);
      break;
    }
    case 'prorrata':
      expect(prorateAmount(sub.total_centimas, sub.parte_milli, sub.todo_milli, sub.decimals), ctx).toBe(sub.esperado_centimas);
      break;
    case 'stock': {
      let stock = ok(parseQty(sub.inicial, true));
      const saldos: number[] = [];
      for (const op of sub.ops) {
        const m = ok(parseQty(op.texto, true));
        if (op.op === 'venta') stock -= m;
        else if (op.op === 'entrada') stock += m;
        else throw new Error(`op desconocida ${op.op}`);
        saldos.push(stock);
      }
      expect(saldos, ctx).toEqual(sub.saldos_milli);
      expect(saldos.map((m) => formatQty(m)), ctx).toEqual(sub.saldos_formato);
      break;
    }
    case 'fusion': {
      const ms = sub.textos.map((t: string) => ok(parseQty(t, true)));
      const merged = ms.reduce((a: number, b: number) => a + b, 0);
      expect(merged, ctx).toBe(sub.fusionado_milli);
      expect(lineAmount(sub.precio_centimas, merged, sub.decimals), ctx).toBe(sub.fusionado_importe_centimas);
      const separate = ms.map((m: number) => lineAmount(sub.precio_centimas, m, sub.decimals) as number).reduce((a: number, b: number) => a + b, 0);
      expect(separate, ctx).toBe(sub.sin_fusionar_total_centimas);
      break;
    }
    case 'presentacion': {
      const stock = ok(parseQty(sub.stock_inicial, true));
      const qty = ok(parseQty(sub.cantidad, true));
      const consumed = presentationConsumedMilli(qty, sub.unidades) as number;
      expect(consumed, ctx).toBe(sub.consumido_milli);
      expect(stock - consumed, ctx).toBe(sub.stock_final_milli);
      expect(boxesAvailable(stock - consumed, sub.unidades), ctx).toBe(sub.cajas_visibles);
      break;
    }
    case 'margen': {
      const m = ok(parseQty(sub.texto_cantidad, true));
      const venta = ok(lineAmountChecked(sub.precio_centimas, m, sub.decimals));
      const costo = ok(lineAmountChecked(sub.costo_centimas, m, sub.decimals));
      expect(venta, ctx).toBe(sub.venta_centimas);
      expect(costo, ctx).toBe(sub.costo_total_centimas);
      expect(venta - costo, ctx).toBe(sub.margen_centimas);
      break;
    }
    case 'contrato':
      expect(sub.paso && sub.nota, ctx).toBeTruthy();
      break;
    default:
      throw new Error(`tipo de subcaso desconocido: ${sub.tipo}`);
  }
}

describe('vectores compartidos con el PC (venta fraccionada)', () => {
  it('trae los 34 casos A–AH en orden', () => {
    expect(DOC.escala).toBe(QTY_SCALE);
    expect(DOC.max_milli).toBe(QTY_MAX_MILLI);
    const expected = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].concat([...'ABCDEFGH'].map((c) => `A${c}`));
    expect(DOC.casos.map((c: any) => c.id)).toEqual(expected);
    expect(DOC.casos).toHaveLength(34);
  });

  const ids = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].concat([...'ABCDEFGH'].map((c) => `A${c}`));
  it.each(ids)('caso %s', (id) => {
    const caso = DOC.casos.find((c: any) => c.id === id);
    expect(caso.subcasos.length).toBeGreaterThan(0);
    for (const sub of caso.subcasos) runSub(id, sub);
  });
});

describe('parseQty / formatQty', () => {
  it('acepta coma y punto y rechaza lo ambiguo', () => {
    expect(parseQty('0,5')).toEqual({ milli: 500 });
    expect(parseQty('0.125')).toEqual({ milli: 125 });
    expect(parseQty('1.000')).toEqual({ milli: 1000 });
    expect(parseQty('0,5', false)).toEqual({ error: 'solo_enteros' });
    expect(parseQty('0,0001')).toEqual({ error: 'mas_de_3_decimales' });
    expect(parseQty('100000,001')).toEqual({ error: 'fuera_de_rango' });
    expect(parseQty('1e2')).toEqual({ error: 'caracter_invalido' });
  });

  it('propiedad: parse(format(x)) = x para todas las milésimas 1..20000 y el borde superior', () => {
    const values: number[] = [];
    for (let m = 1; m <= 20_000; m++) values.push(m);
    for (let i = 0; i <= 1000; i++) values.push(QTY_MAX_MILLI - i);
    values.push(1000, 99_999_999, 100_000_000, 12_345_678);
    for (const m of values) {
      expect(parseQty(formatQty(m)), `milli ${m}`).toEqual({ milli: m });
      expect(parseQty(formatQty(m).replace(',', '.')), `milli ${m}`).toEqual({ milli: m });
    }
    expect(formatQty(0)).toBe('0');
    expect(formatQty(-1)).toBe('-0,001');
    expect(formatQty(-1500)).toBe('-1,5');
  });

  it('glifos solo cuando se piden y con parte entera', () => {
    expect(formatQty(500, { glyph: true })).toBe('½');
    expect(formatQty(1500, { glyph: true })).toBe('1½');
    expect(formatQty(125, { glyph: true })).toBe('⅛');
    expect(formatQty(333, { glyph: true })).toBe('0,333');
    expect(formatQty(500)).toBe('0,5');
  });
});

describe('lineAmount', () => {
  it('entero sin redondeo, fracción half-away, entradas inválidas', () => {
    expect(lineAmount(333, 2000, 0)).toBe(666);
    expect(lineAmount(1000, 50, 0)).toBe(100);
    expect(lineAmount(1000, 49, 0)).toBe(0);
    expect(lineAmount(150, 500, 2)).toBe(75);
    expect(lineAmount(151, 500, 2)).toBe(76);
    expect(lineAmount(-1, 500, 0)).toBeNull();
    expect(lineAmount(100, 0, 0)).toBeNull();
    expect(lineAmount(100, QTY_MAX_MILLI + 1, 0)).toBeNull();
    expect(lineAmount(1.5, 500, 0)).toBeNull();
    expect(lineAmountChecked(0, 1, 0)).toEqual({ amount: 0 });
    expect(lineAmountChecked(33300, 1, 0)).toEqual({ error: 'importe_cero' });
  });

  it('precio × milli sobre 2^53 sigue exacto (BigInt)', () => {
    const price = 999_999_999;
    const milli = 99_999_999;
    const exact = BigInt(price) * BigInt(milli);
    const expected = Number(((exact + 50_000n) / 100_000n) * 100n);
    expect(Number(exact)).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
    expect(lineAmount(price, milli, 0)).toBe(expected);
  });

  it('resultado que no cabe en entero seguro → null', () => {
    expect(lineAmount(Number.MAX_SAFE_INTEGER, 2000, 0)).toBeNull();
  });

  it('las sumas de milésimas son exactas', () => {
    expect(ok(parseQty('0,1')) + ok(parseQty('0,2'))).toBe(ok(parseQty('0,3')));
  });
});

describe('devolución acumulada y presentaciones', () => {
  it('cualquier partición devuelve exactamente el neto', () => {
    let already = 0;
    let sum = 0;
    for (const now of [1, 7, 333, 999, 1, 1659]) {
      sum += ok(returnValue(166_700, 3000, already, now, 0));
      already += now;
    }
    expect(already).toBe(3000);
    expect(sum).toBe(166_700);
    expect(returnValue(166_700, 3000, already, 1, 0)).toEqual({ error: 'supera_lo_vendido', quedanMilli: 0 });
    expect(returnValue(166_700, 3000, 0, 0, 0)).toEqual({ error: 'cantidad_cero' });
  });

  it('presentaciones', () => {
    expect(presentationConsumedMilli(2000, 6)).toBe(12_000);
    expect(presentationConsumedMilli(1, 0)).toBeNull();
    expect(boxesAvailable(6000, 6)).toBe(1);
    expect(boxesAvailable(5999, 6)).toBe(0);
    expect(boxesAvailable(-5, 6)).toBe(0);
  });
});
