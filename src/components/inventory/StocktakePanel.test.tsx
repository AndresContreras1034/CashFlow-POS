import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ confirm: async () => true }));

import { StocktakePanel } from './StocktakePanel';
import { countedText, differenceText, lineLabel, parseCount, progressText } from '../../utils/stocktake';

describe('conteo físico guiado', () => {
  it('muestra «Cargando» hasta saber si hay un conteo abierto', () => {
    expect(renderToStaticMarkup(<StocktakePanel />)).toContain('Cargando conteo');
  });

  it('dice el avance en palabras', () => {
    expect(progressText({ total_lines: 40, counted_lines: 10 })).toBe('10 de 40 contados (25 %)');
    expect(progressText({ total_lines: 0, counted_lines: 0 })).toBe('Sin productos para contar');
  });

  it('solo las variantes «Caja» admiten decimales y no acepta negativos ni texto', () => {
    expect(parseCount('12', false)).toEqual({ ok: true, milli: 12000 });
    expect(parseCount('2,5', true)).toEqual({ ok: true, milli: 2500 });
    expect(parseCount('2,5', false).ok).toBe(false);
    expect(parseCount('-1', false).ok).toBe(false);
    expect(parseCount('', false).ok).toBe(false);
    expect(parseCount('abc', true).ok).toBe(false);
    expect(parseCount('0', false)).toEqual({ ok: true, milli: 0 });
  });

  it('redacta sobrantes, faltantes y lo ya contado', () => {
    expect(differenceText({ difference: 2, difference_milli: 2000 })).toBe('Sobran 2');
    expect(differenceText({ difference: -3 })).toBe('Faltan 3');
    expect(differenceText({ difference: 0, difference_milli: 0 })).toBe('Sin diferencia');
    expect(differenceText({ difference: 0, difference_milli: -1500 })).toBe('Faltan 1,5');
    expect(countedText({ counted_stock: null, counted_stock_milli: null })).toBe('');
    expect(countedText({ counted_stock: 4, counted_stock_milli: 4000 })).toBe('4');
    expect(lineLabel({ product_name: 'Aretes', attributes: {} })).toBe('Aretes');
  });
});
