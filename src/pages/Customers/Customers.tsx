import { useCallback, useEffect, useRef, useState } from 'react';
import { CustomerDetail } from '../../components/customers/CustomerDetail';
import { CustomerImportDialog } from '../../components/customers/CustomerImportDialog';
import { CustomerDuplicatesDialog } from '../../components/customers/CustomerDuplicatesDialog';
import { CustomerForm } from '../../components/customers/CustomerForm';
import { UnifyMunicipalities } from '../../components/customers/UnifyMunicipalities';
import { CustomersMap } from '../../components/customers/CustomersMap';
import { Modal } from '../../components/ui/Modal';
import { ToastContainer, type ToastData, type ToastType } from '../../components/ui/Toast';
import { useDebounce } from '../../hooks/useDebounce';
import { listCustomers } from '../../services/customers.service';
import type { PaginatedResponse } from '../../types';
import type { CustomerOverview } from '../../types/customers';
import { errorMessage } from '../../utils/audit';
import { resultMessage } from '../../utils/customerImport';
import { formatDate, formatMoney } from '../../utils/format';
import './Customers.css';
import { EmptyState } from '../../components/ui/EmptyState';

const PAGE_SIZE = 20;
type ActiveFilter = 'active' | 'inactive' | 'all';
type CustomersSection = 'directory' | 'map';

type Dialog =
  | { kind: 'none' }
  | { kind: 'create' }
  | { kind: 'unify' }
  | { kind: 'import' }
  | { kind: 'duplicates' }
  | { kind: 'detail'; id: number }
  | { kind: 'edit'; customer: CustomerOverview };

export default function Customers() {
  const [activeSection, setActiveSection] = useState<CustomersSection>('directory');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 400);
  const [activeFilter, setActiveFilter] = useState<ActiveFilter>('active');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedResponse<CustomerOverview> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const requestRef = useRef(0);
  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [detailReload, setDetailReload] = useState(0);
  const [toasts, setToasts] = useState<ToastData[]>([]);

  const refresh = useCallback(() => setReloadToken(token => token + 1), []);
  const closeDialog = useCallback(() => setDialog({ kind: 'none' }), []);
  const dismissToast = useCallback(
    (id: string) => setToasts(current => current.filter(toast => toast.id !== id)),
    [],
  );
  const notify = useCallback((message: string, type: ToastType = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts(current => [...current, { id, message, type }]);
  }, []);

  useEffect(() => {
    setPage(1);
  }, [search, activeFilter]);

  useEffect(() => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    listCustomers({
      search: search || undefined,
      is_active: activeFilter === 'all' ? undefined : activeFilter === 'active',
      page,
      page_size: PAGE_SIZE,
    })
      .then(response => {
        if (requestId !== requestRef.current) return;
        if (response.data.length === 0 && page > 1 && page > response.total_pages) {
          setPage(Math.max(response.total_pages, 1));
          return;
        }
        setResult(response);
        setLoading(false);
      })
      .catch(cause => {
        if (requestId !== requestRef.current) return;
        setResult(null);
        setError(errorMessage(cause));
        setLoading(false);
      });
    return () => {
      requestRef.current += 1;
    };
  }, [search, activeFilter, page, reloadToken]);

  const customers = result?.data ?? [];
  const totalPages = Math.max(result?.total_pages ?? 0, 1);
  const filtersActive = search !== '' || activeFilter !== 'active';

  let status = '';
  if (loading) status = 'Cargando…';
  else if (error) status = 'No se pudieron cargar los clientes';
  else if (result) {
    status = `${result.total.toLocaleString('es-CO')} cliente${result.total !== 1 ? 's' : ''}`;
  }

  return (
    <div className="customers-page">
      <header className="customers-header">
        <div>
          <h1 className="customers-title">Clientes</h1>
          <p className="customers-subtitle">Directorio y compras por cliente</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="customers-btn" onClick={() => setDialog({ kind: 'import' })}>
            Importar tiendas
          </button>
          <button type="button" className="customers-btn" onClick={() => setDialog({ kind: 'duplicates' })}>
            Revisar duplicados
          </button>
          <button type="button" className="customers-btn" onClick={() => setDialog({ kind: 'unify' })}>
            Unificar municipios
          </button>
          <button
            type="button"
            className="customers-btn customers-btn-primary"
            onClick={() => setDialog({ kind: 'create' })}
          >
            Nuevo cliente
          </button>
        </div>
      </header>

      <nav className="customers-section-nav" aria-label="Secciones de clientes">
        <button
          type="button"
          className={activeSection === 'directory' ? 'customers-section-tab customers-section-tab--active' : 'customers-section-tab'}
          aria-pressed={activeSection === 'directory'}
          onClick={() => setActiveSection('directory')}
        >
          Directorio
        </button>
        <button
          type="button"
          className={activeSection === 'map' ? 'customers-section-tab customers-section-tab--active' : 'customers-section-tab'}
          aria-pressed={activeSection === 'map'}
          onClick={() => setActiveSection('map')}
        >
          Mapa y zonas
        </button>
      </nav>

      {activeSection === 'directory' ? (
        <section className="customers-directory" aria-label="Directorio de clientes">
          <section className="customers-filters" aria-label="Filtros de clientes">
            <div className="customers-field customers-field-grow">
              <label htmlFor="customers-search">Buscar</label>
              <input
                id="customers-search"
                className="customers-input"
                type="text"
                maxLength={100}
                placeholder="Nombre, documento, teléfono o email…"
                value={searchInput}
                onChange={event => setSearchInput(event.target.value)}
              />
            </div>
            <div className="customers-field">
              <label htmlFor="customers-active">Estado</label>
              <select
                id="customers-active"
                className="customers-input"
                value={activeFilter}
                onChange={event => setActiveFilter(event.target.value as ActiveFilter)}
              >
                <option value="active">Activos</option>
                <option value="inactive">Inactivos</option>
                <option value="all">Todos</option>
              </select>
            </div>
            <button
              type="button"
              className="customers-btn"
              disabled={!filtersActive}
              onClick={() => {
                setSearchInput('');
                setActiveFilter('active');
              }}
            >
              Limpiar
            </button>
          </section>

          <div className="customers-results-meta">
            <span className="customers-status" role="status" aria-live="polite">{status}</span>
            {result && !loading && <span>Página {page} de {totalPages}</span>}
          </div>

          {error && (
            <div className="customers-error" role="alert">
              <p>{error}</p>
              <button type="button" className="customers-btn customers-btn-primary" onClick={refresh}>
                Reintentar
              </button>
            </div>
          )}

          {!error && !loading && customers.length === 0 && (
            <div className="customers-empty">
              {filtersActive ? (
                <EmptyState icon="🔎" title="Ningún cliente coincide con los filtros." text="Prueba con otra búsqueda o quita algún filtro." />
              ) : (
                <EmptyState
                  icon="👥"
                  title="Aún no hay clientes registrados."
                  text="Registra clientes para llevar sus compras, deudas y ubicación en el mapa."
                  action={
                    <button
                      type="button"
                      className="customers-btn customers-btn-primary"
                      onClick={() => setDialog({ kind: 'create' })}
                    >
                      Registrar el primer cliente
                    </button>
                  }
                />
              )}
            </div>
          )}

          {customers.length > 0 && (
            <div className={loading ? 'customers-results customers-results--loading' : 'customers-results'}>
              <div className="customers-table-wrap">
                <table className="customers-table">
                  <thead>
                    <tr>
                      <th>Cliente</th>
                      <th>Contacto</th>
                      <th className="customers-num">Compras</th>
                      <th className="customers-num">Total comprado</th>
                      <th>Última compra</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {customers.map(customer => (
                      <tr
                        key={customer.id}
                        className={
                          customer.is_active
                            ? 'customers-row'
                            : 'customers-row customers-row--inactive'
                        }
                        onClick={() => setDialog({ kind: 'detail', id: customer.id })}
                      >
                        <td>
                          <button
                            type="button"
                            className="customers-link"
                            onClick={event => {
                              event.stopPropagation();
                              setDialog({ kind: 'detail', id: customer.id });
                            }}
                          >
                            {customer.name}
                          </button>
                          {customer.document_type && customer.document_number && (
                            <span className="customers-sub">
                              {customer.document_type} {customer.document_number}
                            </span>
                          )}
                        </td>
                        <td>
                          {customer.phone ?? '—'}
                          {customer.email && <span className="customers-sub">{customer.email}</span>}
                        </td>
                        <td className="customers-num">{customer.sales_count}</td>
                        <td className="customers-num">{formatMoney(customer.total_spent)}</td>
                        <td>
                          {customer.last_purchase_at ? formatDate(customer.last_purchase_at) : '—'}
                        </td>
                        <td>
                          <span
                            className={
                              customer.is_active
                                ? 'customers-badge customers-badge-ok'
                                : 'customers-badge'
                            }
                          >
                            {customer.is_active ? 'Activo' : 'Inactivo'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <nav className="customers-pagination" aria-label="Paginación">
            <button
              type="button"
              className="customers-btn"
              disabled={loading || page <= 1}
              onClick={() => setPage(current => current - 1)}
            >
              ← Anterior
            </button>
            <span>Página {page} de {totalPages}</span>
            <button
              type="button"
              className="customers-btn"
              disabled={loading || !result || page >= totalPages}
              onClick={() => setPage(current => current + 1)}
            >
              Siguiente →
            </button>
          </nav>
        </section>
      ) : (
        <CustomersMap onSelectCustomer={id => setDialog({ kind: 'detail', id })} />
      )}

      {dialog.kind === 'create' && (
        <Modal title="Nuevo cliente" onClose={closeDialog} width={640}>
          <CustomerForm
            initial={null}
            onCancel={closeDialog}
            onSaved={saved => {
              closeDialog();
              refresh();
              notify(`Cliente «${saved.name}» registrado`);
            }}
          />
        </Modal>
      )}

      {dialog.kind === 'import' && (
        <CustomerImportDialog
          onClose={closeDialog}
          onApplied={outcome => { refresh(); notify(resultMessage(outcome)); }}
        />
      )}

      {dialog.kind === 'duplicates' && (
        <CustomerDuplicatesDialog
          onClose={closeDialog}
          onMerged={message => { refresh(); notify(message); }}
        />
      )}

      {dialog.kind === 'unify' && (
        <Modal title="Unificar municipios" onClose={closeDialog} width={760}>
          <UnifyMunicipalities
            onClose={closeDialog}
            onDone={changed => {
              closeDialog();
              refresh();
              notify(changed === 1 ? '1 dirección unificada' : `${changed} direcciones unificadas`);
            }}
          />
        </Modal>
      )}

      {dialog.kind === 'edit' && (
        <Modal title={`Editar cliente #${dialog.customer.id}`} onClose={closeDialog} width={640}>
          <CustomerForm
            initial={dialog.customer}
            onCancel={() => setDialog({ kind: 'detail', id: dialog.customer.id })}
            onSaved={saved => {
              refresh();
              setDetailReload(token => token + 1);
              notify(`Cliente «${saved.name}» actualizado`);
              setDialog({ kind: 'detail', id: saved.id });
            }}
          />
        </Modal>
      )}

      {dialog.kind === 'detail' && (
        <Modal title={`Cliente #${dialog.id}`} onClose={closeDialog} width={820}>
          <CustomerDetail
            key={dialog.id}
            customerId={dialog.id}
            reloadKey={detailReload}
            onEdit={customer => setDialog({ kind: 'edit', customer })}
            onChanged={refresh}
            onNotify={notify}
          />
        </Modal>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
