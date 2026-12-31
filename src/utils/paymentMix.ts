import type { MixTotals, PaymentMix } from '../services/receivables.service';
import { formatCsvAmount } from './csv';
import { percentText } from './collections';
import type { ReportCsv } from './reportExport';

export const MIX_PARTS = [
  { key: 'cash', label: 'Efectivo o sin método', color: '#2e7d32' },
  { key: 'transfer', label: 'Transferencia', color: '#1565c0' },
  { key: 'card', label: 'Tarjeta', color: '#6a1b9a' },
  { key: 'credit', label: 'Fiado', color: '#ef6c00' },
] as const;

/** Reparto en décimas de porcentaje que siempre suma 1000 (el resto va a la parte más grande). */
export function mixShares(totals: MixTotals): Record<(typeof MIX_PARTS)[number]['key'], number> {
  const base = totals.cash + totals.card + totals.transfer + totals.credit;
  const out = { cash: 0, transfer: 0, card: 0, credit: 0 };
  if (base <= 0) return out;
  let biggest: keyof typeof out = 'cash';
  let used = 0;
  MIX_PARTS.forEach(({ key }) => {
    out[key] = Math.floor((totals[key] * 1000) / base);
    used += out[key];
    if (totals[key] > totals[biggest]) biggest = key;
  });
  out[biggest] += 1000 - used;
  return out;
}

/** La frase de arriba: cuánto se fía y si subió. */
export function creditSentence(mix: PaymentMix): string {
  if (mix.credit_bps === null) return 'No hay ventas en este período.';
  const base = `El ${percentText(mix.credit_bps)} de lo vendido quedó fiado`;
  if (mix.credit_change_bps === null || Math.abs(mix.credit_change_bps) < 50) return `${base}.`;
  const points = percentText(Math.abs(mix.credit_change_bps));
  return mix.credit_change_bps > 0 ? `${base}: ${points.replace(' %', '')} puntos más que el período anterior.` : `${base}: ${points.replace(' %', '')} puntos menos que el período anterior.`;
}

export const creditAlert = (mix: PaymentMix): boolean => (mix.credit_change_bps ?? 0) > 300;

export function paymentMixCsv(mix: PaymentMix, decimals: number): ReportCsv {
  const money = (value: number) => formatCsvAmount(value, decimals);
  return {
    filename: `mezcla-de-pago-${mix.date_from}_${mix.date_to}.csv`,
    headers: ['Mes', 'Ventas', 'Efectivo', 'Transferencia', 'Tarjeta', 'Fiado', '% fiado'],
    rows: [
      ...mix.months.map(m => [m.month.slice(0, 7), money(m.totals.sales), money(m.totals.cash), money(m.totals.transfer), money(m.totals.card), money(m.totals.credit), m.credit_bps === null ? '' : formatCsvAmount(m.credit_bps, 2)]),
      ['Total', money(mix.totals.sales), money(mix.totals.cash), money(mix.totals.transfer), money(mix.totals.card), money(mix.totals.credit), mix.credit_bps === null ? '' : formatCsvAmount(mix.credit_bps, 2)],
    ],
  };
}
