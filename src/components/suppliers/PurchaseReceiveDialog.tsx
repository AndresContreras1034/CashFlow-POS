import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  PurchaseItem,
  PendingLine,
  PurchaseList,
  PurchaseReceipt,
  ReceiveResult,
} from '../../types/purchases';
import { getPurchaseReceiving, receivePurchaseList, receivePurchasePartial } from '../../services/purchases.service';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatMoney, moneyStep } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { groupBySupplier } from '../../utils/purchaseList';
import {
  initialReceiveRows,
  validateReceive,
  type ReceiveRow,
} from '../../utils/purchaseReceive';
import { Modal } from '../ui/Modal';
import './SuppliersBase.css';
import './PurchaseReceiveDialog.css';

interface PurchaseReceiveDialogProps {
  list: PurchaseList;
  items: readonly PurchaseItem[];
  currencyDecimals: number;
  onClose: () => void;
  onReceived: (result: ReceiveResult) => void;
}

export const PurchaseReceiveDialog: React.FC<PurchaseReceiveDialogProps> = ({
  list,
  items,
  currencyDecimals,
  onClose,
  onReceived,
}) => {
  const [rows, setRows] = useState<ReceiveRow[]>(() => initialReceiveRows(items, currencyDecimals));
  const [confirming, setConfirming] = useState(false);
  // ADM-12: entregas parciales. Con entregas anteriores, solo se puede seguir por partes.
  const [partial, setPartial] = useState(false);
  const [pending, setPending] = useState<Map<number, PendingLine> | null>(null);
  const [receipts, setReceipts] = useState<PurchaseReceipt[]>([]);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  // Aparte de `serverError`, que se borra al escribir: mientras no se sepa qué ya llegó, no se puede recibir.
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkRound, setCheckRound] = useState(0);
  const submittingRef = useRef(false);
  const validation = useMemo(
    () => validateReceive(rows, currencyDecimals),
    [rows, currencyDecimals],
  );
  const groups = useMemo(() => groupBySupplier(items), [items]);

  useEffect(() => {
    let alive = true;
    setCheckError(null);
    getPurchaseReceiving(list.id).then(([lines, done]) => {
      if (!alive) return;
      setReceipts(done);
      setPending(new Map(lines.map(line => [line.item_id, line])));
      if (done.length > 0) {
        setPartial(true);
        // Lo que falta, no lo pedido: cada renglón parte de su pendiente.
        const left = new Map(lines.map(line => [line.item_id, line.pending]));
        setRows(current => current.map(row => ({ ...row, quantity: String(left.get(row.itemId) ?? 0) })));
      }
    }).catch(cause => {
      // Sin saber qué ya llegó, el diálogo ofrecería recibir todo otra vez: se avisa en vez de callar.
      if (alive) setCheckError(errorMessage(cause));
    });
    return () => { alive = false; };
  }, [list.id, checkRound]);

  const close = () => {
    if (!submittingRef.current) onClose();
  };

  const updateRow = (itemId: number, patch: Partial<ReceiveRow>) => {
    setRows(current => current.map(row => row.itemId === itemId ? { ...row, ...patch } : row));
    setServerError(null);
  };

  const confirm = async (closeList = false) => {
    const lines = closeList ? validation.closingLines : validation.lines;
    if (submittingRef.current || pending === null || lines === null) return;
    submittingRef.current = true;
    setSaving(true);
    setServerError(null);
    try {
      if (partial) {
        const done = await receivePurchasePartial(list.id, {
          lines: lines.filter(line => line.quantity > 0),
          close: closeList,
          ...actorField('updated_by'),
        });
        onReceived({
          list: done.list,
          received_lines: validation.receivedLines,
          skipped_lines: 0,
          units: done.units,
          total_cost: done.total_cost,
          cost_changes: done.cost_changes,
        });
        return;
      }
      const result = await receivePurchaseList(list.id, {
        lines,
        ...actorField('updated_by'),
      });
      onReceived(result);
    } catch (cause) {
      setServerError(errorMessage(cause));
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const rowMap = new Map(rows.map(row => [row.itemId, row]));

  return (
    <Modal
      title="Registrar compra recibida"
      onClose={close}
      width={900}
    >
      <div className="purchase-receive">
        <p className="purchase-receive-intro">
          Indica lo que realmente llegó. La cantidad parte de lo pedido; pon 0 en lo que no llegó.
          El costo parte del costo actual del inventario: corrígelo con lo que pagaste.
          Recibir aquí no anota ninguna deuda (si quedó a crédito, créala en Deudas) y no registres otra compra por lo mismo.
        </p>

        <label className="purchase-receive-partial">
          <input
            type="checkbox"
            checked={partial}
            disabled={saving || receipts.length > 0}
            onChange={event => setPartial(event.target.checked)}
          />
          {' '}Es una entrega parcial: lo que no llegó queda pendiente y la lista sigue abierta
        </label>
        {receipts.length > 0 && (
          <p className="purchase-receive-intro" role="note">
            {`Esta lista ya tuvo ${receipts.length} ${receipts.length === 1 ? 'entrega' : 'entregas'}`}
            {`: ${receipts.reduce((sum, receipt) => sum + receipt.units, 0)} unidades recibidas. La cantidad de cada producto parte de lo que falta.`}
          </p>
        )}

        {checkError && (
          <div className="purchase-receive-error" role="alert">
            No se pudo comprobar lo que ya recibiste de esta lista, y sin eso no se puede registrar. ({checkError}){' '}
            <button type="button" className="suppliers-btn" onClick={() => setCheckRound(round => round + 1)}>Reintentar</button>
          </div>
        )}
        {serverError && <div className="purchase-receive-error" role="alert">{serverError}</div>}

        <div className="purchase-receive-table-wrap">
          {groups.map(group => (
            <section className="purchase-receive-group" key={group.key ?? 'sin-proveedor'}>
              <h3>{group.supplier?.name ?? 'Sin proveedor'}</h3>
              <table className="purchase-receive-table">
                <caption className="purchase-receive-sr-only">
                  Recepción de productos de {group.supplier?.name ?? 'Sin proveedor'}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Producto</th>
                    <th className="suppliers-num" scope="col">Stock actual</th>
                    <th className="suppliers-num" scope="col">{pending ? 'Pedido (recibido)' : 'Pedido'}</th>
                    <th className="suppliers-num" scope="col">Recibido</th>
                    <th className="suppliers-num" scope="col">Costo unitario pagado</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map(item => {
                    const row = rowMap.get(item.item_id);
                    const errors = validation.errors[item.item_id];
                    if (!row) return null;
                    return (
                      <tr key={item.item_id}>
                        <td>
                          <span className="purchase-receive-product">{item.product_name}</span>
                          {formatAttributes(item.attributes) && (
                            <span className="purchase-receive-sub">
                              {formatAttributes(item.attributes)}
                            </span>
                          )}
                        </td>
                        <td className="suppliers-num">{item.stock}</td>
                        <td className="suppliers-num">{pending?.has(item.item_id) && pending.get(item.item_id)!.received > 0 ? `${item.quantity} (${pending.get(item.item_id)!.received})` : item.quantity}</td>
                        <td>
                          <input
                            className="suppliers-input purchase-receive-quantity"
                            type="number"
                            min={0}
                            max={100_000}
                            step={1}
                            inputMode="numeric"
                            aria-label={`Cantidad recibida de ${item.product_name}`}
                            aria-invalid={errors?.quantity ? true : undefined}
                            aria-describedby={errors?.quantity
                              ? `purchase-receive-quantity-error-${item.item_id}`
                              : undefined}
                            value={row.quantity}
                            disabled={saving}
                            onChange={event => updateRow(item.item_id, { quantity: event.target.value })}
                          />
                          {errors?.quantity && (
                            <span
                              id={`purchase-receive-quantity-error-${item.item_id}`}
                              className="purchase-receive-field-error"
                              role="alert"
                            >{errors.quantity}</span>
                          )}
                        </td>
                        <td>
                          <input
                            className="suppliers-input purchase-receive-cost"
                            type="number"
                            min={0}
                            step={moneyStep(currencyDecimals)}
                            inputMode="decimal"
                            aria-label={`Costo unitario pagado de ${item.product_name}`}
                            aria-invalid={errors?.unitCost ? true : undefined}
                            aria-describedby={errors?.unitCost
                              ? `purchase-receive-cost-error-${item.item_id}`
                              : undefined}
                            value={row.unitCost}
                            disabled={saving}
                            onChange={event => updateRow(item.item_id, { unitCost: event.target.value })}
                          />
                          {errors?.unitCost && (
                            <span
                              id={`purchase-receive-cost-error-${item.item_id}`}
                              className="purchase-receive-field-error"
                              role="alert"
                            >{errors.unitCost}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          ))}
        </div>

        <div className="purchase-receive-summary" aria-live="polite">
          <strong>
            {validation.receivedLines} {validation.receivedLines === 1 ? 'producto' : 'productos'}
            {' · '}{validation.units} {validation.units === 1 ? 'unidad' : 'unidades'}
            {' · '}Total aproximado {formatMoney(validation.estimatedTotal)}
          </strong>
          {validation.formError && (
            <span className="purchase-receive-field-error" role="alert">{validation.formError}</span>
          )}
        </div>

        {confirming && (
          <div className="purchase-receive-confirm" role="status">
            <p>
              Se sumarán {validation.units} {validation.units === 1 ? 'unidad' : 'unidades'} al
              inventario y se actualizará el costo de los productos con costo informado. Esta
              acción no se puede deshacer.
            </p>
            <div className="purchase-receive-actions">
              <button
                type="button"
                className="suppliers-btn"
                disabled={saving}
                onClick={() => setConfirming(false)}
              >Volver</button>
              <button
                type="button"
                className="suppliers-btn suppliers-btn-primary"
                disabled={saving || validation.lines === null}
                onClick={() => void confirm()}
              >{saving ? 'Registrando…' : partial ? 'Confirmar entrega parcial' : 'Confirmar recepción'}</button>
              {partial && (
                <button
                  type="button"
                  className="suppliers-btn"
                  disabled={saving || validation.closingLines === null}
                  onClick={() => void confirm(true)}
                >Confirmar y cerrar (lo pendiente no llega)</button>
              )}
            </div>
          </div>
        )}

        <div className="purchase-receive-actions">
          {!confirming ? (
            <>
              <button type="button" className="suppliers-btn" disabled={saving} onClick={close}>
                Cancelar
              </button>
              <button
                type="button"
                className="suppliers-btn suppliers-btn-primary"
                disabled={saving || pending === null || (partial ? validation.closingLines : validation.lines) === null}
                onClick={() => setConfirming(true)}
              >{pending === null && !checkError ? 'Comprobando…' : 'Revisar'}</button>
            </>
          ) : (
            <button type="button" className="suppliers-btn" disabled={saving} onClick={close}>
              Cancelar
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
};
