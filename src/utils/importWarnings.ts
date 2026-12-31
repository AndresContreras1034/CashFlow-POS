/** Alertas de una jornada importada, en palabras del administrador. */
import type { PriceWarning, UnitsWarning, WorkdayImportReport } from '../services/workdayImport.service';
import { formatMoney } from './format';
import { priceProduct } from './priceWarning';
import { PRICE_REFERENCE_LABEL } from './workdaySignature';

export const describePrice = (warning: PriceWarning, reference: string | null): string => {
  const product = priceProduct(warning);
  const against = PRICE_REFERENCE_LABEL[reference ?? ''] ?? 'el precio de referencia';
  return warning.expected_price === null
    ? `Factura ${warning.source_invoice}: ${product} no estaba en ${against}; se vendió a ${formatMoney(warning.received_price)}.`
    : `Factura ${warning.source_invoice}: ${product} × ${warning.quantity} a ${formatMoney(warning.received_price)}; según ${against} era ${formatMoney(warning.expected_price)}.`;
};

export const describeUnits = (warning: UnitsWarning): string =>
  `Factura ${warning.source_invoice}: ${warning.barcode} × ${warning.quantity} se descontó con ${warning.current_units} unidades por presentación, pero antes se vendía con ${warning.previous_units}. Revisa el inventario.`;

/** Lo que el administrador debe mirar aunque la jornada haya entrado. */
export const importNotes = (report: WorkdayImportReport): string[] => [
  ...(report.price_warnings ?? []).map(warning => describePrice(warning, report.price_reference)),
  ...(report.units_warnings ?? []).map(describeUnits),
  ...(report.credit?.warnings ?? []).map(([, id, text]) => `fiado ${id}: ${text}`),
  ...(report.credit?.rejected ?? []).map(([kind, id, reason]) =>
    `${kind === 'payment' ? 'abono NO registrado (revisa el dinero con el vendedor)' : 'fiado NO registrado'} ${id}: ${reason}`),
];
