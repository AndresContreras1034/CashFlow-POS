import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { SupplierDetail } from '../../components/suppliers/SupplierDetail';
import { SupplierForm } from '../../components/suppliers/SupplierForm';
import { SupplierImportDialog } from '../../components/suppliers/SupplierImportDialog';
import { SupplierCallPanel } from '../../components/suppliers/SupplierCallPanel';
import { PurchasePanel } from '../../components/suppliers/PurchasePanel';
import { SupplierCsvButton } from '../../components/suppliers/SupplierCsvButton';
import {
  SuppliersSummaryCards,
  type RestockSummaryData,
} from '../../components/suppliers/SuppliersSummaryCards';
import { Modal } from '../../components/ui/Modal';
import { ToastContainer, type ToastData, type ToastType } from '../../components/ui/Toast';
import { useDebounce } from '../../hooks/useDebounce';
import { useSettings } from '../../context/AppContext';
import {
  getRestockOverview,
  listSuppliers,
} from '../../services/suppliers.service';
import type { PaginatedResponse } from '../../types';
import type {
  SupplierOverview,
  SupplierPriority,
} from '../../types/suppliers';
import type { ContactAction } from '../../utils/callPanel';
import { buildSuppliersCsv, supplierExportFileName } from '../../utils/supplierExport';
import type { SupplierCsvReport } from '../../components/suppliers/SupplierCsvButton';
import { todayInTimeZone } from '../../utils/debts';
import { openExternal } from '../../utils/openExternal';
import { errorMessage } from '../../utils/audit';
import {
  formatSupplierConditions,
  pluralize,
  priorityBadgeClass,
  priorityLabel,
  supplierInitials,
} from '../../utils/suppliers';
import './Suppliers.css';

const PAGE_SIZE = 20;
type ActiveFilter = 'active' | 'inactive' | 'all';
type SupplierView = 'directory' | 'call' | 'purchases';

const ACTIVE_OPTIONS: { value: ActiveFilter; label: string }[] = [
  { value: 'active', label: 'Activos' },
  { value: 'inactive', label: 'Inactivos' },
  { value: 'all', label: 'Todos' },
];

const PRIORITY_OPTIONS: { value: SupplierPriority | ''; label: string }[] = [
  { value: '', label: 'Todas' },
  { value: 'urgent', label: 'Urgente' },
  { value: 'preferred', label: 'Preferido' },
  { value: 'normal', label: 'Normal' },
];

type Dialog =
  | { kind: 'none' }
  | { kind: 'create' }
  | { kind: 'import' }
  | {
      kind: 'detail';
      id: number;
      initialTab?: 'data' | 'categories' | 'products' | 'restock' | 'payables';
      fromCallPanel?: boolean;
    }
  | { kind: 'edit'; supplier: SupplierOverview };

export default function Suppliers() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewParam = searchParams.get('view');
  const view: SupplierView = viewParam === 'call' || viewParam === 'purchases'
    ? viewParam
    : 'directory';
  const parsedListId = Number(searchParams.get('list'));
  const activeListId = Number.isSafeInteger(parsedListId) && parsedListId > 0
    ? parsedListId
    : null;
  const { settings } = useSettings();
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 400);
  const [activeFilter, setActiveFilter] = useState<ActiveFilter>('active');
  const [priorityFilter, setPriorityFilter] = useState<SupplierPriority | ''>('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedResponse<SupplierOverview> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const requestRef = useRef(0);

  const [activeCount, setActiveCount] = useState<number | null>(null);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [restockSummary, setRestockSummary] = useState<RestockSummaryData | null>(null);
  const [restockError, setRestockError] = useState<string | null>(null);

  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [detailReload, setDetailReload] = useState(0);
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const [initialOnlyUrgent, setInitialOnlyUrgent] = useState(false);
  const [callPanelReload, setCallPanelReload] = useState(0);
  const [callPanelOpenToken, setCallPanelOpenToken] = useState(0);

  const refresh = useCallback(() => setReloadToken(token => token + 1), []);
  const closeDialog = useCallback(() => {
    if (dialog.kind === 'detail' && dialog.fromCallPanel) {
      setCallPanelReload(token => token + 1);
    }
    setDialog({ kind: 'none' });
  }, [dialog]);

  const changeView = useCallback((nextView: SupplierView) => {
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      if (nextView === 'directory') next.delete('view');
      else next.set('view', nextView);
      return next;
    });
  }, [setSearchParams]);

  const changeList = useCallback((id: number | null) => {
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      if (id === null) next.delete('list');
      else next.set('list', String(id));
      return next;
    });
  }, [setSearchParams]);

  const openCallPanel = useCallback((onlyUrgent: boolean) => {
    setInitialOnlyUrgent(onlyUrgent);
    setCallPanelOpenToken(token => token + 1);
    changeView('call');
  }, [changeView]);

  const handleViewTabKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    let nextView: SupplierView | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const views: SupplierView[] = ['directory', 'call', 'purchases'];
      const index = views.indexOf(view);
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      nextView = views[(index + offset + views.length) % views.length];
    } else if (event.key === 'Home') {
      nextView = 'directory';
    } else if (event.key === 'End') {
      nextView = 'purchases';
    }
    if (!nextView) return;
    event.preventDefault();
    changeView(nextView);
    document.getElementById(`suppliers-view-${nextView}`)?.focus();
  }, [changeView, view]);

  const dismissToast = useCallback(
    (id: string) => setToasts(current => current.filter(toast => toast.id !== id)),
    [],
  );

  const notify = useCallback((message: string, type: ToastType = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts(current => [...current, { id, message, type }]);
  }, []);

  const handleAction = useCallback(async (action: ContactAction) => {
    if (action.url === null) return;
    const result = await openExternal(action.url);
    if (!result.ok) notify(`No se pudo abrir ${action.label}: ${result.error}`, 'error');
  }, [notify]);

  const handleCopy = useCallback(async (text: string, what: string) => {
    try {
      if (!navigator.clipboard) throw new Error('El portapapeles no está disponible');
      await navigator.clipboard.writeText(text);
      notify(`${what} copiado`);
    } catch {
      notify('No se pudo copiar', 'error');
    }
  }, [notify]);

  const buildDirectoryExport = useCallback(async (): Promise<SupplierCsvReport> => {
    const filter = {
      search: searchInput.trim() || undefined,
      is_active: activeFilter === 'all' ? undefined : activeFilter === 'active',
      priority: priorityFilter || undefined,
    };
    const firstPage = await listSuppliers({ ...filter, page: 1, page_size: 100 });
    const suppliers = [...firstPage.data];
    const maxRows = 5000;
    const pagesToLoad = Math.min(firstPage.total_pages, Math.ceil(maxRows / 100));

    for (let currentPage = 2; currentPage <= pagesToLoad && suppliers.length < maxRows; currentPage += 1) {
      const pageResult = await listSuppliers({
        ...filter,
        page: currentPage,
        page_size: 100,
      });
      suppliers.push(...pageResult.data.slice(0, maxRows - suppliers.length));
    }

    const exceededLimit = firstPage.total > maxRows;
    return {
      table: buildSuppliersCsv(suppliers),
      ...(exceededLimit
        ? { notice: `CSV exportado con los primeros ${maxRows.toLocaleString('es-CO')} de ${firstPage.total.toLocaleString('es-CO')} proveedores (límite de seguridad).` }
        : {}),
    };
  }, [activeFilter, priorityFilter, searchInput]);

  const directoryExportFilename = supplierExportFileName(
    'directorio',
    todayInTimeZone(settings.timezone),
  );

  const loadActiveCount = useCallback(async () => {
    setActiveError(null);
    try {
      const activeRes = await listSuppliers({ is_active: true, page_size: 1 });
      setActiveCount(activeRes.total);
    } catch (cause) {
      setActiveError(errorMessage(cause));
    }
  }, []);

  const loadRestockSummary = useCallback(async () => {
    setRestockError(null);
    try {
      const restockRes = await getRestockOverview({});
      setRestockSummary({
        suppliersToContact: restockRes.summary.suppliers_to_contact,
        urgentCount:
          restockRes.summary.out_of_stock_count + restockRes.summary.critical_count,
        unassignedCount: restockRes.summary.unassigned_count,
      });
    } catch (cause) {
      setRestockError(errorMessage(cause));
    }
  }, []);

  const loadSummary = useCallback(() => {
    void loadActiveCount();
    void loadRestockSummary();
  }, [loadActiveCount, loadRestockSummary]);

  // Cargar resumen de tarjetas independientemente
  useEffect(() => {
    loadSummary();
  }, [loadSummary, reloadToken]);

  // Reset de página al cambiar filtros
  useEffect(() => {
    setPage(1);
  }, [search, activeFilter, priorityFilter]);

  // Carga de la lista de proveedores con protección contra respuestas obsoletas
  useEffect(() => {
    if (view !== 'directory') {
      setLoading(false);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);

    listSuppliers({
      search: search || undefined,
      is_active: activeFilter === 'all' ? undefined : activeFilter === 'active',
      priority: priorityFilter || undefined,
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
  }, [search, activeFilter, priorityFilter, page, reloadToken, view]);

  const suppliers = result?.data ?? [];
  const totalPages = Math.max(result?.total_pages ?? 0, 1);
  const filtersActive =
    search !== '' || activeFilter !== 'active' || priorityFilter !== '';

  let statusText = '';
  if (loading) statusText = 'Cargando proveedores…';
  else if (error) statusText = 'No se pudieron cargar los proveedores';
  else if (result) {
    statusText = `${result.total.toLocaleString('es-CO')} proveedor${
      result.total !== 1 ? 'es' : ''
    }`;
  }

  const handleClearFilters = () => {
    setSearchInput('');
    setActiveFilter('active');
    setPriorityFilter('');
  };

  return (
    <div className="suppliers-page">
      <header className="suppliers-header">
        <div>
          <h1 className="suppliers-title">Proveedores</h1>
          <p className="suppliers-subtitle">
            Directorio de proveedores y reposición de stock
          </p>
        </div>
        <div className="suppliers-header-actions">
          <button type="button" className="suppliers-btn" onClick={() => navigate('/suppliers/purchases')}>
            Facturas de compra
          </button>
          <button type="button" className="suppliers-btn" onClick={() => setDialog({ kind: 'import' })}>
            Importar proveedores
          </button>
          <button
            type="button"
            className="suppliers-btn suppliers-btn-primary"
            onClick={() => setDialog({ kind: 'create' })}
          >
            + Nuevo proveedor
          </button>
        </div>
      </header>

      <SuppliersSummaryCards
        activeCount={activeCount}
        activeError={activeError}
        onRetryActive={loadActiveCount}
        restockSummary={restockSummary}
        restockError={restockError}
        onRetryRestock={loadRestockSummary}
        onOpenCallPanel={openCallPanel}
      />

      <div
        className="suppliers-view-tabs"
        role="tablist"
        aria-label="Vista de proveedores"
        onKeyDown={handleViewTabKeyDown}
      >
        <button
          type="button"
          role="tab"
          id="suppliers-view-directory"
          aria-selected={view === 'directory'}
          aria-controls="suppliers-view-panel"
          tabIndex={view === 'directory' ? 0 : -1}
          className="suppliers-view-tab"
          onClick={() => changeView('directory')}
        >
          Directorio
        </button>
        <button
          type="button"
          role="tab"
          id="suppliers-view-call"
          aria-selected={view === 'call'}
          aria-controls="suppliers-view-panel"
          tabIndex={view === 'call' ? 0 : -1}
          className="suppliers-view-tab"
          onClick={() => changeView('call')}
        >
          Para llamar
        </button>
        <button
          type="button"
          role="tab"
          id="suppliers-view-purchases"
          aria-selected={view === 'purchases'}
          aria-controls="suppliers-view-panel"
          tabIndex={view === 'purchases' ? 0 : -1}
          className="suppliers-view-tab"
          onClick={() => changeView('purchases')}
        >
          Compras
        </button>
      </div>

      {view === 'purchases' ? (
        <div
          id="suppliers-view-panel"
          role="tabpanel"
          aria-labelledby="suppliers-view-purchases"
        >
          <PurchasePanel
            listId={activeListId}
            onSelectList={changeList}
            timezone={settings.timezone}
            businessName={settings.business_name}
            currencyDecimals={settings.currency_decimals}
            onAction={action => void handleAction(action)}
            onCopy={(text, what) => void handleCopy(text, what)}
            onNotify={notify}
          />
        </div>
      ) : view === 'call' ? (
        <div
          id="suppliers-view-panel"
          role="tabpanel"
          aria-labelledby="suppliers-view-call"
        >
          <SupplierCallPanel
            key={callPanelOpenToken}
            initialOnlyUrgent={initialOnlyUrgent}
            reloadToken={callPanelReload}
            businessName={settings.business_name}
            timezone={settings.timezone}
            currencyDecimals={settings.currency_decimals}
            onAction={handleAction}
            onCopy={handleCopy}
            onOpenSupplier={id => setDialog({
              kind: 'detail',
              id,
              initialTab: 'restock',
              fromCallPanel: true,
            })}
            onNotify={(message, type = 'success') => notify(message, type)}
          />
        </div>
      ) : (
      <div
        id="suppliers-view-panel"
        role="tabpanel"
        aria-labelledby="suppliers-view-directory"
        className="suppliers-directory"
      >
      <section className="suppliers-toolbar" aria-label="Filtros de proveedores">
        <div className="suppliers-search">
          <span className="suppliers-search-icon" aria-hidden="true">⌕</span>
          <input
            id="suppliers-search"
            className="suppliers-search-input"
            type="search"
            maxLength={100}
            aria-label="Buscar proveedores"
            placeholder="Buscar por nombre, contacto, documento, teléfono o email…"
            value={searchInput}
            onChange={event => setSearchInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && searchInput) {
                event.stopPropagation();
                setSearchInput('');
              }
            }}
          />
          {searchInput && (
            <button
              type="button"
              className="suppliers-search-clear"
              aria-label="Borrar búsqueda"
              onClick={() => setSearchInput('')}
            >
              ×
            </button>
          )}
        </div>

        <div className="suppliers-segmented" role="group" aria-label="Estado">
          {ACTIVE_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              className="suppliers-segment"
              aria-pressed={activeFilter === option.value}
              onClick={() => setActiveFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="suppliers-pills" role="group" aria-label="Prioridad">
          {PRIORITY_OPTIONS.map(option => (
            <button
              key={option.value || 'all'}
              type="button"
              className={`suppliers-pill suppliers-pill--${option.value || 'all'}`}
              aria-pressed={priorityFilter === option.value}
              onClick={() => setPriorityFilter(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="suppliers-toolbar-end">
          <SupplierCsvButton
            disabled={loading || error !== null || result === null || result.total === 0}
            filename={directoryExportFilename}
            buildReport={buildDirectoryExport}
            onSuccess={notice =>
              notify(notice ?? 'CSV del directorio exportado', notice ? 'warning' : 'success')
            }
            onError={(message) => notify(message, 'error')}
          />
        </div>
      </section>

      <div className="suppliers-status-row">
        <p className="suppliers-status" role="status" aria-live="polite">
          {statusText}
        </p>
        {filtersActive && (
          <button type="button" className="suppliers-clear-link" onClick={handleClearFilters}>
            Limpiar filtros
          </button>
        )}
      </div>

      {error && (
        <div className="suppliers-error" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="suppliers-btn suppliers-btn-primary"
            onClick={refresh}
          >
            Reintentar
          </button>
        </div>
      )}

      {loading && !result && !error && (
        <div className="suppliers-table-wrap suppliers-skeleton" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="suppliers-skeleton-row">
              <span className="suppliers-skeleton-avatar" />
              <span style={{ width: '28%' }} />
              <span style={{ width: '18%' }} />
              <span style={{ width: '12%' }} />
              <span style={{ flex: 1 }} />
            </div>
          ))}
        </div>
      )}

      {!error && !loading && suppliers.length === 0 && (
        <div className="suppliers-empty">
          <span className="suppliers-empty-icon" aria-hidden="true">🚚</span>
          {filtersActive ? (
            <>
              <p className="suppliers-empty-title">Ningún proveedor coincide con los filtros</p>
              <p className="suppliers-empty-text">Prueba con otra búsqueda o quita algún filtro.</p>
              <button type="button" className="suppliers-btn" onClick={handleClearFilters}>
                Limpiar filtros
              </button>
            </>
          ) : (
            <>
              <p className="suppliers-empty-title">Aún no hay proveedores registrados</p>
              <p className="suppliers-empty-text">
                Registra a quién le compras para saber a quién llamar cuando algo se agote.
              </p>
              <button
                type="button"
                className="suppliers-btn suppliers-btn-primary"
                onClick={() => setDialog({ kind: 'create' })}
              >
                + Registrar el primer proveedor
              </button>
            </>
          )}
        </div>
      )}

      {suppliers.length > 0 && (
        <div
          className={
            loading
              ? 'suppliers-results suppliers-results--loading'
              : 'suppliers-results'
          }
          aria-busy={loading}
        >
          <div className="suppliers-table-wrap">
            <table className="suppliers-table">
              <thead>
                <tr>
                  <th scope="col">Proveedor</th>
                  <th scope="col">Contacto</th>
                  <th scope="col">Catálogo</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Condiciones</th>
                  <th scope="col"><span className="suppliers-sr-only">Abrir</span></th>
                </tr>
              </thead>
              <tbody>
                {suppliers.map(supplier => {
                  const subContactParts: string[] = [];
                  if (supplier.email) subContactParts.push(supplier.email);
                  if (supplier.city) subContactParts.push(supplier.city);
                  const subContact = subContactParts.join(' · ');
                  const conditions = formatSupplierConditions(
                    supplier.lead_time_days,
                    supplier.payment_terms_days,
                  );
                  const hasCatalog = supplier.variant_count > 0 || supplier.category_count > 0;
                  const hasStockAlerts =
                    supplier.out_of_stock_count > 0 || supplier.low_stock_count > 0;
                  const subName = [
                    supplier.contact_name,
                    supplier.document_type && supplier.document_number
                      ? `${supplier.document_type} ${supplier.document_number}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <tr
                      key={supplier.id}
                      className={
                        supplier.is_active
                          ? 'suppliers-row'
                          : 'suppliers-row suppliers-row--inactive'
                      }
                      onClick={() => setDialog({ kind: 'detail', id: supplier.id })}
                    >
                      <td>
                        <div className="suppliers-identity">
                          <span
                            className={`suppliers-avatar suppliers-avatar--${supplier.priority}`}
                            aria-hidden="true"
                          >
                            {supplierInitials(supplier.name)}
                          </span>
                          <div className="suppliers-identity-text">
                            <div className="suppliers-name-line">
                              <button
                                type="button"
                                className="suppliers-link"
                                onClick={event => {
                                  event.stopPropagation();
                                  setDialog({ kind: 'detail', id: supplier.id });
                                }}
                              >
                                {supplier.name}
                              </button>
                              {supplier.priority !== 'normal' && (
                                <span className={priorityBadgeClass(supplier.priority)}>
                                  {priorityLabel(supplier.priority)}
                                </span>
                              )}
                              {!supplier.is_active && (
                                <span className="suppliers-badge">Inactivo</span>
                              )}
                            </div>
                            {subName && <span className="suppliers-sub">{subName}</span>}
                          </div>
                        </div>
                      </td>

                      <td>
                        {supplier.phone ? (
                          <span className="suppliers-phone">{supplier.phone}</span>
                        ) : (
                          <span className="suppliers-none">Sin teléfono</span>
                        )}
                        {subContact && (
                          <span className="suppliers-sub suppliers-ellipsis" title={subContact}>
                            {subContact}
                          </span>
                        )}
                      </td>

                      <td>
                        {hasCatalog ? (
                          <>
                            {pluralize(supplier.variant_count, 'producto', 'productos')}
                            <span className="suppliers-sub">
                              {pluralize(supplier.category_count, 'categoría', 'categorías')}
                            </span>
                          </>
                        ) : (
                          <span className="suppliers-none">Sin productos vinculados</span>
                        )}
                      </td>

                      <td>
                        {hasStockAlerts ? (
                          <div className="suppliers-stock-chips">
                            {supplier.out_of_stock_count > 0 && (
                              <span className="suppliers-badge suppliers-badge-out">
                                {supplier.out_of_stock_count}{' '}
                                {supplier.out_of_stock_count === 1 ? 'agotado' : 'agotados'}
                              </span>
                            )}
                            {supplier.low_stock_count > 0 && (
                              <span className="suppliers-badge suppliers-badge-low">
                                {supplier.low_stock_count}{' '}
                                {supplier.low_stock_count === 1 ? 'bajo' : 'bajos'}
                              </span>
                            )}
                          </div>
                        ) : hasCatalog ? (
                          <span className="suppliers-ok">✓ Al día</span>
                        ) : (
                          <span className="suppliers-none">—</span>
                        )}
                      </td>

                      <td>
                        {conditions && conditions !== '—' ? (
                          conditions
                        ) : (
                          <span className="suppliers-none">Sin definir</span>
                        )}
                      </td>

                      <td className="suppliers-chevron" aria-hidden="true">›</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result && totalPages > 1 && (
        <nav className="suppliers-pagination" aria-label="Paginación">
          <button
            type="button"
            className="suppliers-btn"
            disabled={loading || page <= 1}
            onClick={() => setPage(current => current - 1)}
          >
            ← Anterior
          </button>
          <span>
            Página {page} de {totalPages}
          </span>
          <button
            type="button"
            className="suppliers-btn"
            disabled={loading || page >= totalPages}
            onClick={() => setPage(current => current + 1)}
          >
            Siguiente →
          </button>
        </nav>
      )}
      </div>
      )}

      {dialog.kind === 'import' && (
        <SupplierImportDialog
          onClose={closeDialog}
          onApplied={result => {
            refresh();
            void loadSummary();
            notify(`Importación aplicada: ${result.suppliers_created} proveedores y ${result.links_created} vínculos creados`);
          }}
        />
      )}

      {dialog.kind === 'create' && (
        <Modal title="Nuevo proveedor" onClose={closeDialog} width={720}>
          <SupplierForm
            initial={null}
            onCancel={closeDialog}
            onSaved={saved => {
              closeDialog();
              refresh();
              void loadSummary();
              notify(`Proveedor «${saved.name}» registrado`);
            }}
          />
        </Modal>
      )}

      {dialog.kind === 'edit' && (
        <Modal
          title={`Editar «${dialog.supplier.name}»`}
          onClose={closeDialog}
          width={720}
        >
          <SupplierForm
            initial={dialog.supplier}
            onCancel={() => setDialog({ kind: 'detail', id: dialog.supplier.id })}
            onSaved={saved => {
              refresh();
              void loadSummary();
              setDetailReload(token => token + 1);
              notify(`Proveedor «${saved.name}» actualizado`);
              setDialog({ kind: 'detail', id: saved.id });
            }}
          />
        </Modal>
      )}

      {dialog.kind === 'detail' && (
        <Modal
          title="Detalle del proveedor"
          onClose={closeDialog}
          width={960}
        >
          <SupplierDetail
            key={dialog.id}
            supplierId={dialog.id}
            reloadKey={detailReload}
            initialTab={dialog.initialTab}
            businessName={settings.business_name}
            onEdit={supplier => setDialog({ kind: 'edit', supplier })}
            onChanged={() => {
              refresh();
              void loadSummary();
              if (dialog.fromCallPanel) setCallPanelReload(token => token + 1);
            }}
            onNotify={notify}
            onAction={action => void handleAction(action)}
            onCopy={(text, what) => void handleCopy(text, what)}
          />
        </Modal>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
