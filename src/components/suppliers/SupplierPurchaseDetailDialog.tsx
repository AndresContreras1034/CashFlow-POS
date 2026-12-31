import { useEffect, useRef, useState } from 'react';
import {
  getSupplierPurchase,
  voidSupplierPurchase,
} from '../../services/supplierPurchases.service';
import type { SupplierPurchaseDetail } from '../../types/supplierPurchases';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatDateShort, formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { describePurchasedItem, nounFromName, paymentLabel } from '../../utils/supplierPurchase';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import './SuppliersBase.css';
import './SupplierPurchaseDialog.css';

interface Props {
  purchaseId: number;
  onClose: () => void;
  onVoided: (detail: SupplierPurchaseDetail) => void;
}

const dateOnly = (iso: string): string => formatDateShort(`${iso}T12:00:00`);

export const SupplierPurchaseDetailDialog: React.FC<Props> = ({ purchaseId, onClose, onVoided }) => {
  const [detail, setDetail] = useState<SupplierPurchaseDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const voided = useRef<SupplierPurchaseDetail | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getSupplierPurchase(purchaseId)
      .then(found => { if (!cancelled) setDetail(found); })
      .catch(cause => { if (!cancelled) setLoadError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, [purchaseId]);

  const confirmVoid = async (): Promise<string> => {
    if (submitting.current || reason.trim() === '') throw new Error('Escribe el motivo de la anulación');
    submitting.current = true;
    setSaving(true);
    try {
      voided.current = await voidSupplierPurchase(
        purchaseId,
        { reason: reason.trim(), ...actorField('voided_by') },
      );
      return `Compra #${purchaseId} anulada`;
    } catch (cause) {
      submitting.current = false;
      setSaving(false);
      throw cause;
    }
  };

  const purchase = detail?.purchase;

  return (
    <Modal title={purchase ? `Compra #${purchase.id}` : 'Compra'} onClose={() => { if (!saving) onClose(); }} width={820}>
      <div className="supplier-purchase">
        {loadError && <div className="supplier-purchase-error" role="alert">{loadError}</div>}
        {!detail && !loadError && <Skeleton label="Cargando compra…" rows={4} />}
        {detail && purchase && (
          <>
            <dl className="supplier-purchase-grid">
              <div><dt className="supplier-purchase-hint">Proveedor</dt><dd>{purchase.supplier_name}</dd></div>
              <div><dt className="supplier-purchase-hint">Fecha</dt><dd>{dateOnly(purchase.purchased_on)}</dd></div>
              <div><dt className="supplier-purchase-hint">Factura</dt><dd>{purchase.invoice_number ?? 'Sin número'}</dd></div>
              <div>
                <dt className="supplier-purchase-hint">Pago</dt>
                <dd>
                  {paymentLabel(purchase.payment_status)}
                  {purchase.due_on && purchase.payment_status === 'pending' && ` · vence ${dateOnly(purchase.due_on)}`}
                  {purchase.debt_id !== null && ` · deuda #${purchase.debt_id}`}
                </dd>
              </div>
              <div><dt className="supplier-purchase-hint">Total</dt><dd><strong>{formatMoney(purchase.total)}</strong></dd></div>
              <div><dt className="supplier-purchase-hint">Registrada por</dt><dd>{purchase.created_by}</dd></div>
            </dl>
            {purchase.notes && <p className="supplier-purchase-intro">Notas: {purchase.notes}</p>}
            {purchase.status === 'voided' && (
              <div className="supplier-purchase-error" role="status">
                Compra anulada{purchase.voided_by ? ` por ${purchase.voided_by}` : ''}.
                {purchase.void_reason ? ` Motivo: ${purchase.void_reason}` : ''}
              </div>
            )}

            <div className="supplier-purchase-table-wrap">
              <table className="supplier-purchase-table">
                <caption className="suppliers-sr-only">Productos de la compra</caption>
                <thead>
                  <tr>
                    <th scope="col">Producto</th>
                    <th className="suppliers-num" scope="col">Cantidad (unidades)</th>
                    <th className="suppliers-num" scope="col">Costo por unidad</th>
                    <th className="suppliers-num" scope="col">Subtotal</th>
                    <th className="suppliers-num" scope="col">Costo del producto</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.items.map(item => (
                    <tr key={item.id}>
                      <td>
                        <span className="supplier-purchase-product">{item.product_name}</span>
                        {formatAttributes(item.attributes) && (
                          <span className="supplier-purchase-hint">{formatAttributes(item.attributes)}</span>
                        )}
                        {(item.packs?.length ?? 0) > 0 && (
                          <>
                            <span className="supplier-purchase-item-packs">{describePurchasedItem(item)}</span>
                            {item.packs!.map(pack => (
                              <span key={pack.presentation_id} className="supplier-purchase-item-packs">
                                {pack.packs} {nounFromName(pack.presentation_name, pack.packs)} a {formatMoney(pack.pack_cost)} cada una = {formatMoney(pack.line_total)}
                              </span>
                            ))}
                          </>
                        )}
                      </td>
                      <td className="suppliers-num">{item.quantity}</td>
                      <td className="suppliers-num">{formatMoney(item.unit_cost)}</td>
                      <td className="suppliers-num">{formatMoney(item.line_total)}</td>
                      <td className="suppliers-num">
                        {item.cost_before === item.cost_after
                          ? formatMoney(item.cost_after)
                          : `${formatMoney(item.cost_before)} → ${formatMoney(item.cost_after)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {voiding && purchase.status === 'confirmed' && (
              <div className="supplier-purchase" role="group" aria-label="Anular compra">
                <p className="supplier-purchase-intro">
                  Se descontarán del inventario las unidades de esta compra y, si estaba pendiente,
                  se anulará su deuda. Si ya se vendió parte de lo comprado, no se podrá anular. Revisa después el costo
                  de esos productos: si hubo compras posteriores, puede quedar promediado.
                </p>
                <label className="supplier-purchase-field">
                  <span>Motivo de la anulación</span>
                  <input
                    className="suppliers-input"
                    type="text"
                    maxLength={500}
                    value={reason}
                    disabled={saving}
                    onChange={event => setReason(event.target.value)}
                  />
                </label>
              </div>
            )}

            <div className="supplier-purchase-actions">
              <button type="button" className="suppliers-btn" disabled={saving} onClick={onClose}>
                Cerrar
              </button>
              {purchase.status === 'confirmed' && !voiding && (
                <button type="button" className="suppliers-btn suppliers-btn-danger" onClick={() => setVoiding(true)}>
                  Anular compra
                </button>
              )}
              {purchase.status === 'confirmed' && voiding && (
                <ActionButton
                  className="suppliers-btn suppliers-btn-danger"
                  disabled={saving || reason.trim() === ''}
                  pendingLabel="Anulando…"
                  errorPrefix="No se pudo anular la compra"
                  action={confirmVoid}
                  onSuccess={() => { if (voided.current) onVoided(voided.current); }}
                >Confirmar anulación</ActionButton>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
};
