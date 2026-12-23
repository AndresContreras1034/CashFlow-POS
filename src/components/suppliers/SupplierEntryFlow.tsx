import { useState } from 'react';
import type { SupplierPurchaseDetail } from '../../types/supplierPurchases';
import { formatMoney } from '../../utils/format';
import { purchaseCreatedNotice } from '../../utils/supplierPurchase';
import { SupplierPurchaseDetailDialog } from './SupplierPurchaseDetailDialog';
import { SupplierPurchaseDialog } from './SupplierPurchaseDialog';

interface Props {
  today: string;
  currencyDecimals: number;
  /** Avisa al usuario (toast). Los errores los muestra el propio diálogo. */
  notify: (message: string, type: 'success' | 'error') => void;
  /** Hay que recargar lo que dependa del stock (compra registrada o anulada). */
  onStockChanged: () => void;
}

/**
 * Inventario → «Entrada por proveedor» (U-01). Es solo un segundo PUNTO DE ENTRADA: abre el
 * mismo `SupplierPurchaseDialog` que Proveedores → «Nueva compra» (proveedor primero y luego sus
 * productos) y registra con el mismo comando `createSupplierPurchase`. No hay otro camino de
 * ingreso de stock aquí.
 */
export const SupplierEntryFlow = ({ today, currencyDecimals, notify, onStockChanged }: Props) => {
  const [open, setOpen] = useState(false);
  const [viewId, setViewId] = useState<number | null>(null);

  const created = (detail: SupplierPurchaseDetail) => {
    setOpen(false);
    notify(purchaseCreatedNotice(detail, formatMoney), 'success');
    setViewId(detail.purchase.id);
    onStockChanged();
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost"
        data-testid="supplier-entry-open"
        title="Elige el proveedor y registra lo que llegó como una factura de compra: sube el stock y, si queda pendiente, crea la deuda."
        onClick={() => setOpen(true)}
      >
        Entrada por proveedor
      </button>
      {open && (
        <SupplierPurchaseDialog
          mode="inventory"
          today={today}
          currencyDecimals={currencyDecimals}
          onClose={() => setOpen(false)}
          onCreated={created}
        />
      )}
      {viewId !== null && (
        <SupplierPurchaseDetailDialog
          purchaseId={viewId}
          onClose={() => setViewId(null)}
          onVoided={detail => {
            setViewId(null);
            notify(`Compra #${detail.purchase.id} anulada y stock revertido`, 'success');
            onStockChanged();
          }}
        />
      )}
    </>
  );
};
