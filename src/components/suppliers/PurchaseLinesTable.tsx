import { formatMoney, moneyStep, parseMoneyInput } from '../../utils/format';
import { presentationChip } from '../../utils/presentations';
import {
  costToInput,
  describeLineUnits,
  divideToCurrency,
  MAX_PURCHASE_QUANTITY,
  parsePurchaseQuantity,
  proposedCost,
  unitsPerPack,
  type DraftLine,
  type DraftValidation,
} from '../../utils/supplierPurchase';

interface Props {
  /** Filas a mostrar (ya filtradas); `allRows` sirve para saber qué presentaciones están usadas. */
  rows: readonly DraftLine[];
  allRows: readonly DraftLine[];
  validation: DraftValidation;
  decimals: number;
  disabled: boolean;
  mode: 'purchase' | 'inventory';
  onChange: (key: string, patch: Partial<DraftLine>) => void;
  onRemove: (key: string) => void;
  onAddPresentation: (key: string) => void;
}

/** Filas de la compra: una por (producto, presentación). Cantidad y costo van en la presentación. */
export const PurchaseLinesTable: React.FC<Props> = ({
  rows, allRows, validation, decimals, disabled, mode, onChange, onRemove, onAddPresentation,
}) => {
  const inventory = mode === 'inventory';

  const choosePresentation = (row: DraftLine, value: string) => {
    const presentationId = value === '' ? null : Number(value);
    onChange(row.key, {
      presentationId,
      unitCost: costToInput(proposedCost(row, presentationId), decimals),
    });
  };

  return (
    <div className="supplier-purchase-table-wrap">
      <table className="supplier-purchase-table">
        <caption className="suppliers-sr-only">Productos de la compra</caption>
        <thead>
          <tr>
            <th scope="col">Producto</th>
            <th className="suppliers-num" scope="col">{inventory ? 'Stock / mínimo' : 'Stock actual'}</th>
            <th scope="col">Comprar en</th>
            <th className="suppliers-num" scope="col">Cantidad</th>
            <th className="suppliers-num" scope="col">Costo (por presentación)</th>
            <th className="suppliers-num" scope="col">Subtotal</th>
            <th scope="col"><span className="suppliers-sr-only">Acciones</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const errors = validation.errors[row.key];
            const quantity = parsePurchaseQuantity(row.quantity);
            const cost = row.unitCost.trim() === '' ? null : parseMoneyInput(row.unitCost, decimals);
            const each = unitsPerPack(row);
            const lineTotal = !errors && quantity !== null && cost !== null ? quantity * cost : null;
            const usedByOthers = new Set(
              allRows
                .filter(other => other.variantId === row.variantId && other.key !== row.key)
                .map(other => other.presentationId),
            );
            const firstOfVariant = allRows.find(other => other.variantId === row.variantId)?.key === row.key;
            const removable = !inventory || row.origin === 'added' || !firstOfVariant;
            const low = row.stockMin !== undefined && row.stock <= row.stockMin;
            return (
              <tr key={row.key}>
                <td>
                  <span className="supplier-purchase-product">{row.name}</span>
                  {row.detail && <span className="supplier-purchase-hint">{row.detail}</span>}
                </td>
                <td className="suppliers-num">
                  <span className={low ? 'supplier-purchase-low' : undefined}>{row.stock}</span>
                  {row.stockMin !== undefined && (
                    <span className="supplier-purchase-hint">mín. {row.stockMin}{low ? ' · bajo' : ''}</span>
                  )}
                </td>
                <td>
                  {row.packs.length > 0 ? (
                    <select
                      className="suppliers-input supplier-purchase-pack"
                      aria-label={`Presentación de ${row.name}`}
                      value={row.presentationId ?? ''}
                      disabled={disabled}
                      onChange={event => choosePresentation(row, event.target.value)}
                    >
                      <option value="" disabled={usedByOthers.has(null)}>Unidad</option>
                      {row.packs.map(pack => (
                        <option
                          key={pack.presentation_id}
                          value={pack.presentation_id}
                          disabled={usedByOthers.has(pack.presentation_id)}
                        >{presentationChip(pack)}</option>
                      ))}
                    </select>
                  ) : (
                    <span className="supplier-purchase-hint">Unidad</span>
                  )}
                </td>
                <td>
                  <input
                    className="suppliers-input supplier-purchase-qty"
                    type="number"
                    min={1}
                    max={MAX_PURCHASE_QUANTITY}
                    step={1}
                    inputMode="numeric"
                    placeholder={inventory ? '0' : undefined}
                    aria-label={`Cantidad de ${row.name}${row.presentationId === null ? '' : ' (presentación)'}`}
                    aria-invalid={errors?.quantity ? true : undefined}
                    value={row.quantity}
                    disabled={disabled}
                    onChange={event => onChange(row.key, { quantity: event.target.value })}
                  />
                  {errors?.quantity && (
                    <span className="supplier-purchase-field-error" role="alert">{errors.quantity}</span>
                  )}
                  {!errors?.quantity && quantity !== null && each > 0 && (row.presentationId !== null) && (
                    <span className="supplier-purchase-hint supplier-purchase-equiv">
                      {describeLineUnits(row, quantity)}
                    </span>
                  )}
                </td>
                <td>
                  <input
                    className="suppliers-input supplier-purchase-cost"
                    type="number"
                    min={0}
                    step={moneyStep(decimals)}
                    inputMode="decimal"
                    aria-label={`Costo ${row.presentationId === null ? 'unitario' : 'de la presentación'} de ${row.name}`}
                    aria-invalid={errors?.unitCost ? true : undefined}
                    value={row.unitCost}
                    disabled={disabled}
                    onChange={event => onChange(row.key, { unitCost: event.target.value })}
                  />
                  {errors?.unitCost && (
                    <span className="supplier-purchase-field-error" role="alert">{errors.unitCost}</span>
                  )}
                  {row.presentationId !== null && each > 0 && row.unitCost.trim() !== '' && !errors?.unitCost && (
                    <span className="supplier-purchase-hint">
                      {lineTotal !== null && quantity !== null
                        ? `≈ ${formatMoney(divideToCurrency(lineTotal, quantity * each, decimals))} por unidad`
                        : 'por presentación'}
                    </span>
                  )}
                </td>
                <td className="suppliers-num">{lineTotal !== null ? formatMoney(lineTotal) : '—'}</td>
                <td className="supplier-purchase-row-actions">
                  {row.packs.length > 0 && (
                    <button
                      type="button"
                      className="suppliers-btn"
                      disabled={disabled}
                      onClick={() => onAddPresentation(row.key)}
                    >+ otra presentación</button>
                  )}
                  {removable && (
                    <button
                      type="button"
                      className="suppliers-btn"
                      aria-label={`Quitar ${row.name}`}
                      disabled={disabled}
                      onClick={() => onRemove(row.key)}
                    >Quitar</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
