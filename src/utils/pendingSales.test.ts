import { describe, expect, it } from 'vitest';
import { pendingAdvice } from './pendingSales';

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
