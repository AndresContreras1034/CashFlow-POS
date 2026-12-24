import type { Stocktake, StocktakeCountLineDto, StocktakeReviewLineDto } from '../types';
import { formatAttributes } from './format';
import { formatQty, parseQtyInput, qtyErrorMessage } from './quantity';

export const lineLabel = (line: Pick<StocktakeCountLineDto, 'product_name' | 'attributes'>): string => {
  const attributes = formatAttributes(line.attributes);
  return attributes ? `${line.product_name} (${attributes})` : line.product_name;
};

export const progressText = (stocktake: Pick<Stocktake, 'total_lines' | 'counted_lines'>): string => {
  const { total_lines: total, counted_lines: counted } = stocktake;
  if (total === 0) return 'Sin productos para contar';
  const percent = Math.floor((counted * 100) / total);
  return `${counted} de ${total} contados (${percent} %)`;
};

/** Lo contado, ya escrito en la caja del conteo; vacío si aún no se cuenta. */
export const countedText = (line: Pick<StocktakeCountLineDto, 'counted_stock' | 'counted_stock_milli'>): string => {
  if (line.counted_stock_milli != null) return formatQty(line.counted_stock_milli);
  return line.counted_stock == null ? '' : String(line.counted_stock);
};

export type CountParse = { ok: true; milli: number } | { ok: false; message: string };

/** Lee lo que escribió la persona. Solo las variantes «Caja» admiten decimales. */
export const parseCount = (text: string, fractional: boolean): CountParse => {
  const parsed = parseQtyInput(text, fractional);
  return parsed.ok ? { ok: true, milli: parsed.milli } : { ok: false, message: qtyErrorMessage(parsed.error) };
};

/** «Sobran 2», «Faltan 3», «Sin diferencia». */
export const differenceText = (line: Pick<StocktakeReviewLineDto, 'difference' | 'difference_milli'>): string => {
  const milli = line.difference_milli ?? line.difference * 1000;
  if (milli === 0) return 'Sin diferencia';
  return milli > 0 ? `Sobran ${formatQty(milli)}` : `Faltan ${formatQty(-milli)}`;
};
