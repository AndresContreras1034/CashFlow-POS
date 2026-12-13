import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getSupplier, setSupplierActive } from '../../services/suppliers.service';
import type { SupplierOverview } from '../../types/suppliers';
import { errorMessage } from '../../utils/audit';
import { formatDate } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import {
  callNumber,
  contactActions,
  type ContactAction,
} from '../../utils/callPanel';
import {
  pluralize,
  priorityBadgeClass,
  priorityLabel,
  supplierInitials,
} from '../../utils/suppliers';
import { SupplierCategoriesTab } from './SupplierCategoriesTab';
import { SupplierProductsTab } from './SupplierProductsTab';
import { SupplierRestockTab } from './SupplierRestockTab';
import { SupplierPayablesTab } from './SupplierPayablesTab';
import './SuppliersBase.css';
import './SupplierDetail.css';

const TABS = [
  { key: 'info', label: 'Datos' },
  { key: 'categories', label: 'Categorías' },
  { key: 'products', label: 'Productos' },
  { key: 'restock', label: 'Reposición' },
  { key: 'payables', label: 'Deudas' },
] as const;

type TabKey = typeof TABS[number]['key'];

const CHANNEL_ICONS: Record<string, string> = {
  call: '☎',
  phone: '☎',
  whatsapp: '✆',
  email: '✉',
};

const InfoRow: React.FC<{ label: string; value: string | null | undefined }> = ({ label, value }) => (
  <>
    <dt>{label}</dt>
    <dd>
      {value && value.trim() ? value : <span className="supplier-info-empty">Sin registrar</span>}
    </dd>
  </>
);
type InitialTab = 'data' | 'categories' | 'products' | 'restock' | 'payables';

interface SupplierDetailProps {
  supplierId: number;
  reloadKey?: number;
  initialTab?: InitialTab;
  businessName: string;
  onEdit: (supplier: SupplierOverview) => void;
  onChanged: () => void;
  onNotify: (message: string, type?: 'success' | 'error') => void;
  onAction: (action: ContactAction) => void;
  onCopy: (text: string, what: string) => void;
}

export const SupplierDetail: React.FC<SupplierDetailProps> = ({
  supplierId,
  reloadKey = 0,
  initialTab = 'data',
  businessName,
  onEdit,
  onChanged,
  onNotify,
  onAction,
  onCopy,
}) => {
  const [supplier, setSupplier] = useState<SupplierOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmingToggle, setConfirmingToggle] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>(
    initialTab === 'data' ? 'info' : initialTab,
  );
  const requestRef = useRef(0);
  const tabListRef = useRef<HTMLDivElement>(null);

  const loadSupplier = useCallback(() => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    getSupplier(supplierId)
      .then(data => {
        if (requestId !== requestRef.current) return;
        setSupplier(data);
        setLoading(false);
      })
      .catch(cause => {
        if (requestId !== requestRef.current) return;
        setError(errorMessage(cause));
        setLoading(false);
      });
  }, [supplierId]);

  useEffect(() => {
    loadSupplier();
    return () => {
      requestRef.current += 1;
    };
  }, [loadSupplier, reloadKey]);

  const handleToggleActive = async () => {
    if (!supplier || toggling) return;
    setToggling(true);
    try {
      await setSupplierActive(supplier.id, {
        is_active: !supplier.is_active,
        ...actorField('updated_by'),
      });
      setConfirmingToggle(false);
      loadSupplier();
      onChanged();
      onNotify(
        supplier.is_active ? 'Proveedor desactivado' : 'Proveedor reactivado',
        'success',
      );
    } catch (cause) {
      onNotify(errorMessage(cause), 'error');
    } finally {
      setToggling(false);
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent) => {
    const currentIndex = TABS.findIndex(t => t.key === activeTab);
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const nextIndex = (currentIndex + 1) % TABS.length;
      setActiveTab(TABS[nextIndex].key);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prevIndex = (currentIndex - 1 + TABS.length) % TABS.length;
      setActiveTab(TABS[prevIndex].key);
    }
  };

  if (error) {
    return (
      <div className="supplier-detail-error" role="alert">
        {error}
      </div>
    );
  }

  if (loading || !supplier) {
    return <p className="supplier-detail-muted">Cargando proveedor…</p>;
  }

  const documentText =
    supplier.document_type && supplier.document_number
      ? `${supplier.document_type} ${supplier.document_number}`
      : supplier.document_number;

  const paymentText =
    supplier.payment_terms_days !== null
      ? supplier.payment_terms_days === 0
        ? '0 días (contado)'
        : `${supplier.payment_terms_days} días`
      : null;

  const leadText =
    supplier.lead_time_days !== null ? `${supplier.lead_time_days} días` : null;
  const quickActions = contactActions(supplier, '', businessName);
  const number = callNumber(supplier);
  const headline = [supplier.contact_name, supplier.city].filter(Boolean).join(' · ');

  return (
    <div className="supplier-detail">
      <div className="supplier-detail-head">
        <span
          className={`suppliers-avatar suppliers-avatar--${supplier.priority} supplier-detail-avatar`}
          aria-hidden="true"
        >
          {supplierInitials(supplier.name)}
        </span>
        <div className="supplier-detail-title-wrap">
          <h3>{supplier.name}</h3>
          <div className="supplier-detail-badges">
            {supplier.priority !== 'normal' && (
              <span className={priorityBadgeClass(supplier.priority)}>
                {priorityLabel(supplier.priority)}
              </span>
            )}
            <span
              className={
                supplier.is_active
                  ? 'suppliers-badge suppliers-badge-ok'
                  : 'suppliers-badge'
              }
            >
              {supplier.is_active ? 'Activo' : 'Inactivo'}
            </span>
            {headline && <span className="supplier-detail-headline">{headline}</span>}
          </div>
        </div>
        <div className="supplier-contact-actions" aria-label="Acciones de contacto">
          {quickActions.map(action => (
            <button
              key={action.channel}
              type="button"
              className="suppliers-btn supplier-contact-btn"
              disabled={action.url === null}
              title={action.disabledReason ?? undefined}
              aria-label={`${action.label} a ${supplier.name}`}
              onClick={() => onAction(action)}
            >
              <span aria-hidden="true">{CHANNEL_ICONS[action.channel] ?? '•'}</span>
              {action.label}
            </button>
          ))}
          {number && (
            <button
              type="button"
              className="suppliers-btn supplier-contact-btn"
              title="Copiar número"
              aria-label={`Copiar número de ${supplier.name}`}
              onClick={() => onCopy(number, 'Número')}
            >
              <span aria-hidden="true">⧉</span>
              Copiar
            </button>
          )}
        </div>
      </div>

      {/* Pestañas accesibles */}
      <div
        ref={tabListRef}
        className="supplier-detail-tabs"
        role="tablist"
        aria-label="Pestañas de detalle del proveedor"
        onKeyDown={handleTabKeyDown}
      >
        {TABS.map(tab => {
          const isSelected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              id={`supplier-tab-${tab.key}`}
              type="button"
              role="tab"
              className="supplier-tab-btn"
              aria-selected={isSelected}
              aria-controls={`supplier-tabpanel-${tab.key}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
              {tab.key === 'categories' && supplier.category_count > 0 && (
                <span className="supplier-tab-count">{supplier.category_count}</span>
              )}
              {tab.key === 'products' && supplier.variant_count > 0 && (
                <span className="supplier-tab-count">{supplier.variant_count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Pestaña: Datos */}
      {activeTab === 'info' && (
        <div
          id="supplier-tabpanel-info"
          role="tabpanel"
          aria-labelledby="supplier-tab-info"
          className="supplier-tab-panel"
        >
          <div className="supplier-info-grid">
            <section className="supplier-info-card" aria-labelledby="supplier-info-contact">
              <h4 id="supplier-info-contact">Contacto</h4>
              <dl className="supplier-detail-dl">
                <InfoRow label="Persona de contacto" value={supplier.contact_name} />
                <InfoRow label="Teléfono" value={supplier.phone} />
                <InfoRow label="WhatsApp" value={supplier.whatsapp} />
                <InfoRow label="Email" value={supplier.email} />
                <InfoRow label="Dirección" value={supplier.address} />
                <InfoRow label="Ciudad" value={supplier.city} />
              </dl>
            </section>

            <section className="supplier-info-card" aria-labelledby="supplier-info-terms">
              <h4 id="supplier-info-terms">Condiciones comerciales</h4>
              <dl className="supplier-detail-dl">
                <InfoRow label="Documento" value={documentText} />
                <InfoRow label="Plazo de pago" value={paymentText} />
                <InfoRow label="Tiempo de entrega" value={leadText} />
                <InfoRow label="Días de visita o pedido" value={supplier.visit_days} />
                <InfoRow
                  label="Catálogo"
                  value={`${pluralize(supplier.variant_count, 'producto', 'productos')} · ${pluralize(supplier.category_count, 'categoría', 'categorías')}`}
                />
              </dl>
            </section>

            {supplier.notes && (
              <section className="supplier-info-card supplier-info-card--wide" aria-labelledby="supplier-info-notes">
                <h4 id="supplier-info-notes">Notas</h4>
                <p className="supplier-info-notes">{supplier.notes}</p>
              </section>
            )}
          </div>

          <p className="supplier-detail-registry">
            Registrado el {formatDate(supplier.created_at)}
            {supplier.created_by ? ` por ${supplier.created_by}` : ''}
          </p>

          <div className="supplier-detail-actions">
            <button
              type="button"
              className="suppliers-btn"
              onClick={() => onEdit(supplier)}
            >
              Editar
            </button>

            {!confirmingToggle ? (
              <button
                type="button"
                className={
                  supplier.is_active
                    ? 'suppliers-btn suppliers-btn-danger'
                    : 'suppliers-btn'
                }
                onClick={() => setConfirmingToggle(true)}
              >
                {supplier.is_active ? 'Desactivar' : 'Reactivar'}
              </button>
            ) : (
              <div className="supplier-detail-confirm">
                <span className="supplier-detail-confirm-text">
                  {supplier.is_active
                    ? 'Dejará de aparecer en reposición. Su historial y enlaces se conservan.'
                    : '¿Reactivar este proveedor?'}
                </span>
                <div className="supplier-detail-confirm-btns">
                  <button
                    type="button"
                    className="suppliers-btn"
                    onClick={() => setConfirmingToggle(false)}
                    disabled={toggling}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className={
                      supplier.is_active
                        ? 'suppliers-btn suppliers-btn-danger'
                        : 'suppliers-btn suppliers-btn-primary'
                    }
                    onClick={() => void handleToggleActive()}
                    disabled={toggling}
                  >
                    {toggling
                      ? 'Procesando…'
                      : supplier.is_active
                      ? 'Confirmar desactivación'
                      : 'Reactivar'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pestaña: Categorías */}
      {activeTab === 'categories' && (
        <div
          id="supplier-tabpanel-categories"
          role="tabpanel"
          aria-labelledby="supplier-tab-categories"
          className="supplier-tab-panel"
        >
          <SupplierCategoriesTab
            supplierId={supplier.id}
            isActive={supplier.is_active}
            onChanged={() => {
              loadSupplier();
              onChanged();
            }}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* Pestaña: Productos */}
      {activeTab === 'products' && (
        <div
          id="supplier-tabpanel-products"
          role="tabpanel"
          aria-labelledby="supplier-tab-products"
          className="supplier-tab-panel"
        >
          <SupplierProductsTab
            supplierId={supplier.id}
            isActive={supplier.is_active}
            onChanged={() => {
              loadSupplier();
              onChanged();
            }}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* Pestaña: Reposición */}
      {activeTab === 'restock' && (
        <div
          id="supplier-tabpanel-restock"
          role="tabpanel"
          aria-labelledby="supplier-tab-restock"
          className="supplier-tab-panel"
        >
          <SupplierRestockTab
            supplierId={supplier.id}
            isActive={supplier.is_active}
            supplier={supplier}
            businessName={businessName}
            onAction={onAction}
            onCopy={onCopy}
          />
        </div>
      )}

      {activeTab === 'payables' && (
        <div
          id="supplier-tabpanel-payables"
          role="tabpanel"
          aria-labelledby="supplier-tab-payables"
          className="supplier-tab-panel"
        >
          <SupplierPayablesTab supplierId={supplier.id} />
        </div>
      )}
    </div>
  );
};
