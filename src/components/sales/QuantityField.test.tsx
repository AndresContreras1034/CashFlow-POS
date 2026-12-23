import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CartLine } from '../../utils/cart';
import { formatMoney } from '../../utils/format';
import { QuantityFieldView } from './QuantityField';

const line: CartLine = {
  variant_id: 7, product_name: 'Queso', attributes: {}, unit_price: 333300, quantity: 1, qty_milli: 500, discount: 0,
  stock: 2, stock_milli: 2500, fractional: true,
};
const view = (extra: { text?: string; error?: string | null; disabled?: boolean } = {}) => renderToString(
  <QuantityFieldView line={line} text={extra.text ?? '0,5'} error={extra.error ?? null} disabled={extra.disabled}
    onText={vi.fn()} onCommit={vi.fn()} onStep={vi.fn()} onChip={vi.fn()} />,
);

describe('campo de cantidad decimal (pantalla)', () => {
  it('es un campo de texto con teclado decimal, no un number', () => {
    const html = view();
    expect(html).toContain('inputMode="decimal"');
    expect(html).toContain('type="text"');
    expect(html).not.toContain('type="number"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('value="0,5"');
    expect(html).toContain('Cantidad de Queso');
  });
  it('tiene los atajos ½ ¼ ⅛ 1 como botones con feedback (ActionButton) y accesibles', () => {
    const html = view();
    for (const glyph of ['½', '¼', '⅛']) expect(html).toContain(`<span>${glyph}</span>`);
    for (const aria of ['Poner 0,5', 'Poner 0,25', 'Poner 0,125', 'Poner 1']) expect(html).toContain(`aria-label="${aria}"`);
    expect(html).toContain('role="group"');
    // − + ½ ¼ ⅛ 1 = 6 botones, todos con la clase del botón de acción.
    expect((html.match(/action-btn action-btn--idle/g) ?? []).length).toBe(6);
  });
  it('muestra siempre el importe de la línea y, con error, un mensaje visible con role=alert', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(view())).toContain(plain(`0,5 × ${formatMoney(333300)} = ${formatMoney(166700)}`));
    const html = view({ text: '0,0001', error: 'Máximo 3 decimales: la cantidad mínima es 0,001.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Máximo 3 decimales: la cantidad mínima es 0,001.');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('qty-field__input--error');
    expect(view()).not.toContain('role="alert"');
  });
  it('deshabilitado, bloquea el campo y los botones', () => {
    const html = view({ disabled: true });
    expect(html).toContain('disabled=""');
  });
});
