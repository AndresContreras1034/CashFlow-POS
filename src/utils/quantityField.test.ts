// F-11: lógica del campo de cantidad decimal (puro). Los textos de error son los del diseño §7.1.
import { describe, expect, it } from 'vitest';
import type { CartLine } from './cart';
import { lineGross, lineMilli } from './cart';
import { formatMoney } from './format';
import { QTY_CHIPS, amountText, applyChip, commitText, stepLine, stockText, usesDecimalField } from './quantityField';

const line = (extra: Partial<CartLine> = {}): CartLine => ({
  variant_id: 1, product_name: 'Queso', attributes: {}, unit_price: 333300, quantity: 1, discount: 0, stock: 2, stock_milli: 2500,
  fractional: true, ...extra,
});

describe('campo decimal: lo que escribe el vendedor', () => {
  it.each([['0,5'], ['0.5'], [',5'], ['.5'], ['0,500']])('«%s» es media unidad', text => {
    const result = commitText(line(), text);
    expect(result.error).toBeUndefined();
    expect(lineMilli(result.line)).toBe(500);
    expect(result.line.qty_milli).toBe(500);
    expect(result.text).toBe('0,5'); // normalizado a coma
  });

  it('0,125 y 0.125 valen lo mismo; $3.333 × 0,125 = $417 (caso B)', () => {
    for (const text of ['0,125', '0.125']) {
      const result = commitText(line(), text);
      expect(lineMilli(result.line)).toBe(125);
      expect(lineGross(result.line)).toBe(41700);
      expect(result.text).toBe('0,125');
    }
  });

  it('un entero deja la línea entera (sin qty_milli) y conserva «3»', () => {
    const result = commitText(line(), '3');
    expect(result.line.quantity).toBe(3);
    expect(result.line.qty_milli).toBeUndefined();
    expect(result.text).toBe('3');
  });

  it.each([
    ['', 'Escribe una cantidad, por ejemplo 0,5 o 0.125.'],
    ['0,0001', 'Máximo 3 decimales: la cantidad mínima es 0,001.'],
    ['0', 'Escribe una cantidad mayor que cero.'],
    ['1,5,2', 'Escribe solo un separador decimal: 0,5 o 0.5'],
    ['100000,001', 'Máximo 100.000 por línea.'],
    ['-1', 'Escribe solo números, con coma o punto para los decimales: 0,5 o 0.125.'],
    ['1/2', 'Escribe solo números, con coma o punto para los decimales: 0,5 o 0.125.'],
    ['1e2', 'Escribe solo números, con coma o punto para los decimales: 0,5 o 0.125.'],
  ])('«%s» se rechaza: %s, y la línea conserva la cantidad previa', (text, message) => {
    const before = line({ quantity: 2 });
    const result = commitText(before, text);
    expect(result.error).toBe(message);
    expect(result.line).toBe(before);
  });

  it('una cantidad que cuesta menos de $1 se rechaza (caso F) y no cambia la línea', () => {
    const before = line({ unit_price: 33300 });
    const result = commitText(before, '0,001');
    expect(result.error).toBe('Esa cantidad cuesta menos de $1: sube la cantidad.');
    expect(result.line).toBe(before);
    expect(commitText(line({ unit_price: 99900 }), '0,001').error).toBeUndefined(); // caso G → $1
  });

  it('con los decimales del PC en 2 el paso es de un centavo (caso AH)', () => {
    const result = commitText(line({ unit_price: 333, decimals: 2 }), '0,125');
    expect(lineGross(result.line)).toBe(42);
  });
});

describe('atajos ½ ¼ ⅛ 1 y botones − / +', () => {
  it('los atajos PONEN la cantidad (no suman) y los textos accesibles llevan el decimal', () => {
    expect(QTY_CHIPS.map(chip => chip.glyph)).toEqual(['½', '¼', '⅛', '1']);
    expect(QTY_CHIPS.map(chip => chip.aria)).toEqual(['Poner 0,5', 'Poner 0,25', 'Poner 0,125', 'Poner 1']);
    let current = line({ quantity: 3 });
    for (const chip of QTY_CHIPS) {
      const result = applyChip(current, chip.milli);
      expect(result.error).toBeUndefined();
      expect(lineMilli(result.line)).toBe(chip.milli);
      current = result.line;
    }
    expect(current.qty_milli).toBeUndefined(); // el «1» final deja la línea entera
    expect(applyChip(line(), 500).text).toBe('0,5');
  });

  it('un atajo que no alcanza a $1 se rechaza con mensaje', () => {
    const result = applyChip(line({ unit_price: 100 }), 125);
    expect(result.error).toBe('Esa cantidad cuesta menos de $1: sube la cantidad.');
  });

  it('+ / − mueven una unidad; − no baja de cero', () => {
    const half = line({ quantity: 1, qty_milli: 500 });
    expect(lineMilli(stepLine(half, 1).line)).toBe(1500);
    expect(stepLine(half, 1).text).toBe('1,5');
    const down = stepLine(half, -1);
    expect(down.error).toBe('La cantidad no puede bajar de cero: para quitar el producto usa ✕.');
    expect(down.line).toBe(half);
    expect(stepLine(line({ quantity: 3 }), -1).line.quantity).toBe(2);
    expect(stepLine(line({ quantity: 100000 }), 1).error).toBe('Máximo 100.000 por línea.');
  });
});

describe('importe y stock a la vista', () => {
  it('siempre se ve «cantidad × precio = importe» con el importe que se cobra', () => {
    const half = commitText(line(), '0,5').line;
    expect(amountText(half)).toBe(`0,5 × ${formatMoney(333300)} = ${formatMoney(166700)}`);
    expect(amountText(line())).toBe(`1 × ${formatMoney(333300)} = ${formatMoney(333300)}`);
  });
  it('el campo decimal solo existe con la capacidad y una variante «Caja»', () => {
    expect(usesDecimalField(line(), true)).toBe(true);
    expect(usesDecimalField(line(), false)).toBe(false);
    expect(usesDecimalField(line({ fractional: false }), true)).toBe(false);
    const { fractional: _drop, ...plain } = line();
    expect(usesDecimalField(plain as CartLine, true)).toBe(false);
  });
  it('stock: «2,5» en una «Caja» con la capacidad; el entero de siempre en lo demás', () => {
    expect(stockText(line(), true)).toBe('2,5');
    expect(stockText(line(), false)).toBe('2');
    expect(stockText(line({ fractional: false }), true)).toBe('2');
  });
});
