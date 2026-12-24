import { useEffect, useState } from 'react';
import { QuantityFieldView } from '../sales/QuantityField';
import { formatQty } from '../../utils/quantity';
import { formatMoney } from '../../utils/format';
import type { ReturnLimit } from '../../utils/returnReports';
import {
  chipReturn, commitReturnText, estimateReturnAmount, itemMilli, stepReturn, toReturnLine, type ReturnFieldResult, type ReturnItem,
} from '../../utils/returnFraction';

/**
 * Cantidad a devolver con el campo decimal del carrito (0,25 de 0,75…), con tope en milésimas y el importe a precio de venta.
 * Solo se monta con la capacidad `fractionalSales` y una línea fraccionaria o variante «Caja».
 */
export function ReturnQuantityField({ item, index, limit, decimals, onChange }: {
  item: ReturnItem; index: number; limit: ReturnLimit | undefined; decimals: number; onChange: (item: ReturnItem) => void;
}) {
  const milli = itemMilli(item);
  const [text, setText] = useState(formatQty(milli));
  const [error, setError] = useState<string | null>(null);
  // Un cambio desde fuera (volver a tocar el producto en la lista) reemplaza el texto.
  useEffect(() => { setText(formatQty(milli)); setError(null); }, [milli]);

  const settle = (result: ReturnFieldResult): string | { message: string; failed: boolean } => {
    setText(result.text);
    if (result.error) { setError(result.error); return { message: result.error, failed: true }; }
    setError(null);
    onChange(result.item);
    return `Cantidad a devolver: ${result.text}`;
  };

  const estimate = estimateReturnAmount(item, limit, decimals);
  return (
    <QuantityFieldView
      line={toReturnLine(item, limit, decimals, index)}
      text={text}
      error={error}
      hideAmount={estimate === null}
      amountLabel={estimate === null || limit?.net === undefined ? undefined : `${formatQty(milli)} → valor estimado ${formatMoney(estimate)}`}
      onText={value => { setText(value); setError(null); }}
      onCommit={() => { settle(commitReturnText(item, limit, decimals, index, text)); }}
      onStep={delta => settle(stepReturn(item, limit, decimals, index, delta))}
      onChip={value => settle(chipReturn(item, limit, decimals, index, value))}
    />
  );
}
