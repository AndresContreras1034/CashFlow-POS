import { describe, expect, it } from 'vitest';
import { knownSalesNotice, pendingAdvice } from './pendingSales';

describe('qué hacer con una venta por resolver', () => {
  it('manda al celular lo que no se puede reintentar', () => {
    expect(pendingAdvice('Los pagos no suman el total de la venta', false)).toContain('se corrige en el celular');
  });

  it('indica el paso según el motivo', () => {
    expect(pendingAdvice('Producto inexistente para el código 770', true)).toContain('Crea el producto');
    expect(pendingAdvice('El código 770 identifica más de una variante', true)).toContain('una sola variante');
    expect(pendingAdvice('El cliente NIT:1 no está registrado', true)).toContain('Reintentar');
  });
});

describe('aviso de ventas ya conocidas', () => {
  it('dice cuántas y con qué factura', () => {
    expect(knownSalesNotice([
      { reason: 'Ya recibida en otra jornada (factura W1-1-1): no se importa dos veces' },
      { reason: 'Ya recibida en otra jornada (factura W1-1-2): no se importa dos veces' },
      { reason: 'Descartada en el computador: repetida' },
      { reason: 'Anulada en el celular: no se importa' },
    ])).toBe('2 ya recibida(s) (factura W1-1-1, W1-1-2): no se guardaron otra vez. 1 descartada(s) antes: no se guardaron.');
    expect(knownSalesNotice([])).toBe('');
  });
});
