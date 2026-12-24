import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/inventory.service', () => ({ generateInternalBarcode: vi.fn() }));
vi.mock('./VariantPresentations', () => ({ VariantPresentations: () => null }));

import { VariantForm } from './VariantForm';
import type { ProductVariant } from '../../types';

const noop = () => undefined;
const onSubmit = async () => undefined;

const variant = (extra: Partial<ProductVariant> = {}): ProductVariant => ({
  id: 1,
  product_id: 1,
  attributes: { Tamaño: 'Caja' },
  price: 200000,
  cost: 120000,
  stock: 2,
  stock_min: 1,
  allow_negative: true,
  is_active: true,
  created_at: '',
  updated_at: '',
  ...extra,
});

describe('formulario de variante: casilla «Caja»', () => {
  it('variante nueva: «Caja» apagada y con su texto de ayuda', () => {
    const html = renderToString(<VariantForm productId={1} onSubmit={onSubmit} onCancel={noop} />);
    expect(html).toContain('id="variant-fractional"');
    expect(html).not.toMatch(/id="variant-fractional"[^>]*checked/);
    expect(html).toContain('Permite vender fracciones');
  });

  it('variante «Caja»: casilla encendida y stock exacto con coma decimal', () => {
    const html = renderToString(
      <VariantForm productId={1} variant={variant({ fractional: true, stock: 2, stock_milli: 2500 })} onSubmit={onSubmit} onCancel={noop} />,
    );
    expect(html).toMatch(/id="variant-fractional"[^>]*checked/);
    expect(html).toContain('value="2,5"');
    expect(html).toContain('no se puede volver a unidades enteras');
  });

  it('API anterior sin los campos nuevos: se comporta como variante normal', () => {
    const html = renderToString(<VariantForm productId={1} variant={variant()} onSubmit={onSubmit} onCancel={noop} />);
    expect(html).not.toMatch(/id="variant-fractional"[^>]*checked/);
    expect(html).toContain('value="2"');
  });
});

describe('formulario de variante: accesibilidad', () => {
  it('cada etiqueta con «for» apunta a un control que existe y cada campo de texto tiene etiqueta', () => {
    const html = renderToString(<VariantForm productId={1} variant={variant()} onSubmit={onSubmit} onCancel={noop} />);
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
    const targets = [...html.matchAll(/<label[^>]*for="([^"]+)"/g)].map(match => match[1]);
    expect(targets.length).toBeGreaterThanOrEqual(8);
    for (const target of targets) expect(ids.has(target), target).toBe(true);
    for (const id of ['variant-sku', 'variant-barcode', 'variant-price', 'variant-cost', 'variant-stock', 'variant-stock_min', 'variant-attributes', 'variant-allow-negative', 'variant-active']) {
      expect(html, id).toContain(`for="${id}"`);
    }
  });
});
