import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SupplierPurchaseDetailDialog } from '../../components/suppliers/SupplierPurchaseDetailDialog';
import { SupplierPurchaseDialog } from '../../components/suppliers/SupplierPurchaseDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { ToastContainer, type ToastData, type ToastType } from '../../components/ui/Toast';
import { useSettings } from '../../context/AppContext';
import { listSuppliers } from '../../services/suppliers.service';
import { listSupplierPurchases } from '../../services/supplierPurchases.service';
import type { PaginatedResponse } from '../../types';
import type { SupplierOverview } from '../../types/suppliers';
import type {
  PurchaseStatus,
  SupplierPurchase,
  SupplierPurchaseDetail,
} from '../../types/supplierPurchases';
import { errorMessage } from '../../utils/audit';
import { todayInTimeZone } from '../../utils/debts';
import { formatDateShort, formatMoney } from '../../utils/format';
import { paymentLabel } from '../../utils/supplierPurchase';
import '../../components/suppliers/SuppliersBase.css';
import '../Suppliers/Suppliers.css';

const PAGE_SIZE = 20;
const dateOnly = (iso: string): string => formatDateShort(`${iso}T12:00:00`);

export default function SupplierPurchases() {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const today = todayInTimeZone(settings.timezone);

  const [suppliers, setSuppliers] = useState<SupplierOverview[]>([]);
  const [supplierFilter, setSupplierFilter] = useState<number | ''>('');
  const [statusFilter, setStatusFilter] = useState<PurchaseStatus | ''>('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedResponse<SupplierPurchase> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [toasts, setToasts] = useState<ToastData[]>([]);

  const notify = useCallback((message: string, type: ToastType = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts(current => [...current, { id, message, type }]);
  }, []);
  const dismissToast = useCallback(
    (id: string) => setToasts(current => current.filter(toast => toast.id !== id)),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    // Si falla, el filtro por proveedor simplemente queda vacío; la lista sigue funcionando.
    listSuppliers({ page_size: 100 })
      .then(found => { if (!cancelled) setSuppliers(found.data); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listSupplierPurchases({
      supplier_id: supplierFilter === '' ? undefined : supplierFilter,
      status: statusFilter === '' ? undefined : statusFilter,
      page,
      page_size: PAGE_SIZE,
    })
      .then(found => { if (!cancelled) { setResult(found); setError(null); } })
      .catch(cause => { if (!cancelled) setError(errorMessage(cause)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [supplierFilter, statusFilter, page, reloadToken]);

  const refresh = () => setReloadToken(token => token + 1);

  const handleCreated = (detail: SupplierPurchaseDetail) => {
    setCreating(false);
    refresh();
    notify(
      detail.already_registered
        ? `La compra #${detail.purchase.id} ya estaba registrada; no se sumó stock otra vez`
        : `Compra #${detail.purchase.id} registrada: el inventario ya se actualizó`,
    );
  };

  const handleVoided = (detail: SupplierPurchaseDetail) => {
    setOpenId(null);
    refresh();
    notify(`Compra #${detail.purchase.id} anulada y stock revertido`);
  };

  const totalPages = result?.total_pages ?? 0;

  return (
    <div className="suppliers-page">
      <header className="suppliers-header">
        <div>
          <h1 className="suppliers-title">Compras a proveedores</h1>
          <p className="suppliers-subtitle">
            Facturas de compra: suben el inventario y quedan en el historial de cada proveedor
          </p>
        </div>
        <div className="suppliers-header-actions">
          <button type="button" className="suppliers-btn" onClick={() => navigate('/suppliers')}>
            ← Proveedores
          </button>
          <button
            type="button"
            className="suppliers-btn suppliers-btn-primary"
            onClick={() => setCreating(true)}
          >
            + Nueva compra
          </button>
        </div>
      </header>

      <div className="suppliers-toolbar">
        <label>
          <span className="suppliers-sr-only">Proveedor</span>
          <select
            className="suppliers-input"
            value={supplierFilter}
            onChange={event => {
              setSupplierFilter(event.target.value === '' ? '' : Number(event.target.value));
              setPage(1);
            }}
          >
            <option value="">Todos los proveedores</option>
            {suppliers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>
          <span className="suppliers-sr-only">Estado</span>
          <select
            className="suppliers-input"
            value={statusFilter}
            onChange={event => {
              setStatusFilter(event.target.value as PurchaseStatus | '');
              setPage(1);
            }}
          >
            <option value="">Todas</option>
            <option value="confirmed">Vigentes</option>
            <option value="voided">Anuladas</option>
          </select>
        </label>
      </div>

      {error && (
        <div className="suppliers-error" role="alert">
          {error}{' '}
          <button type="button" className="suppliers-btn" onClick={refresh}>Reintentar</button>
        </div>
      )}

      {loading && !result && <Skeleton label="Cargando compras…" rows={6} />}

      {result && result.data.length === 0 && !error && (
        <EmptyState
          icon="🧾"
          title={supplierFilter !== '' || statusFilter !== ''
            ? 'No hay compras con esos filtros'
            : 'Aún no has registrado compras'}
          text="Cuando registres una factura de compra, el inventario sube y aparece aquí."
          action={(
            <button type="button" className="suppliers-btn suppliers-btn-primary" onClick={() => setCreating(true)}>
              + Nueva compra
            </button>
          )}
        />
      )}

      {result && result.data.length > 0 && (
        <div className="suppliers-table-wrap">
          <table className="suppliers-table">
            <caption className="suppliers-sr-only">Historial de compras</caption>
            <thead>
              <tr>
                <th scope="col">N.º</th>
                <th scope="col">Fecha</th>
                <th scope="col">Proveedor</th>
                <th scope="col">Factura</th>
                <th className="suppliers-num" scope="col">Productos</th>
                <th className="suppliers-num" scope="col">Total</th>
                <th scope="col">Pago</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {result.data.map(purchase => (
                <tr
                  key={purchase.id}
                  className={`suppliers-row${purchase.status === 'voided' ? ' suppliers-row--inactive' : ''}`}
                >
                  <td>
                    <button type="button" className="suppliers-clear-link" onClick={() => setOpenId(purchase.id)}>
                      #{purchase.id}
                    </button>
                  </td>
                  <td>{dateOnly(purchase.purchased_on)}</td>
                  <td>{purchase.supplier_name}</td>
                  <td>{purchase.invoice_number ?? <span className="suppliers-none">—</span>}</td>
                  <td className="suppliers-num">{purchase.line_count}</td>
                  <td className="suppliers-num">{formatMoney(purchase.total)}</td>
                  <td>{paymentLabel(purchase.payment_status)}</td>
                  <td>{purchase.status === 'voided' ? 'Anulada' : 'Vigente'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result && totalPages > 1 && (
        <nav className="suppliers-pagination" aria-label="Paginación">
          <button type="button" className="suppliers-btn" disabled={loading || page <= 1}
            onClick={() => setPage(current => current - 1)}>← Anterior</button>
          <span>Página {page} de {totalPages}</span>
          <button type="button" className="suppliers-btn" disabled={loading || page >= totalPages}
            onClick={() => setPage(current => current + 1)}>Siguiente →</button>
        </nav>
      )}

      {creating && (
        <SupplierPurchaseDialog
          today={today}
          currencyDecimals={settings.currency_decimals}
          initialSupplierId={supplierFilter === '' ? undefined : supplierFilter}
          onClose={() => setCreating(false)}
          onCreated={handleCreated}
        />
      )}
      {openId !== null && (
        <SupplierPurchaseDetailDialog
          purchaseId={openId}
          onClose={() => setOpenId(null)}
          onVoided={handleVoided}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
