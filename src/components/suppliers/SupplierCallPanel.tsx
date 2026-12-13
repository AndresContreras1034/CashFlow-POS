import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listCategories } from '../../services/inventory.service';
import { getRestockOverview } from '../../services/suppliers.service';
import type { Category } from '../../types';
import type { RestockGroup, RestockOverview } from '../../types/suppliers';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { useDebounce } from '../../hooks/useDebounce';
import { buildRestockCsv, supplierExportFileName } from '../../utils/supplierExport';
import { todayInTimeZone } from '../../utils/debts';
import { SupplierCallCard } from './SupplierCallCard';
import { SupplierCsvButton } from './SupplierCsvButton';
import type { ContactAction } from '../../utils/callPanel';
import './SuppliersBase.css';
import './SupplierCallPanel.css';

interface SupplierCallPanelProps {
  initialOnlyUrgent: boolean;
  reloadToken: number;
  businessName: string;
  timezone: string;
  currencyDecimals: number;
  onAction: (action: ContactAction, group: RestockGroup) => void;
  onCopy: (text: string, what: string) => void;
  onOpenSupplier: (supplierId: number) => void;
  onNotify: (message: string, type?: 'success' | 'error' | 'warning') => void;
}

export const SupplierCallPanel: React.FC<SupplierCallPanelProps> = ({
  initialOnlyUrgent,
  reloadToken,
  businessName,
  timezone,
  currencyDecimals,
  onAction,
  onCopy,
  onOpenSupplier,
  onNotify,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounce(searchInput.trim(), 400);
  const [categoryId, setCategoryId] = useState('');
  const [onlyUrgent, setOnlyUrgent] = useState(initialOnlyUrgent);
  const [windowDays, setWindowDays] = useState(30);
  const [coverDays, setCoverDays] = useState(14);
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [overview, setOverview] = useState<RestockOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    setOnlyUrgent(initialOnlyUrgent);
  }, [initialOnlyUrgent]);

  const loadCategories = useCallback(async () => {
    setCategoryError(null);
    try {
      setCategories((await listCategories()).filter(category => category.is_active));
    } catch (cause) {
      setCategoryError(errorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  const loadOverview = useCallback(() => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    getRestockOverview({
      only_urgent: onlyUrgent,
      category_id: categoryId ? Number(categoryId) : undefined,
      search: search || undefined,
      window_days: windowDays,
      cover_days: coverDays,
    })
      .then(result => {
        if (requestId !== requestRef.current) return;
        setOverview(result);
        setLoading(false);
      })
      .catch(cause => {
        if (requestId !== requestRef.current) return;
        setOverview(null);
        setError(errorMessage(cause));
        setLoading(false);
      });
  }, [categoryId, coverDays, onlyUrgent, search, windowDays]);

  useEffect(() => {
    loadOverview();
    return () => {
      requestRef.current += 1;
    };
  }, [loadOverview, reloadToken]);

  const hasFilters =
    search !== '' ||
    categoryId !== '' ||
    onlyUrgent ||
    windowDays !== 30 ||
    coverDays !== 14;
  const summary = overview?.summary;
  const groups = overview?.groups ?? [];
  const restockRows = groups.reduce((count, group) => count + group.items.length, 0);
  const filename = supplierExportFileName('reposicion', todayInTimeZone(timezone));

  return (
    <section className="supplier-call-panel" aria-label="Proveedores por contactar">
      <div className="supplier-call-filters">
        <div className="suppliers-search supplier-call-search">
          <span className="suppliers-search-icon" aria-hidden="true">⌕</span>
          <input
            id="supplier-call-search"
            className="suppliers-search-input"
            type="search"
            maxLength={100}
            aria-label="Buscar producto, variante o SKU"
            value={searchInput}
            onChange={event => setSearchInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && searchInput) {
                event.stopPropagation();
                setSearchInput('');
              }
            }}
            placeholder="Buscar producto, variante o SKU…"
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

        <select
          id="supplier-call-category"
          className="suppliers-input supplier-call-select"
          aria-label="Categoría"
          value={categoryId}
          onChange={event => setCategoryId(event.target.value)}
        >
          <option value="">Todas las categorías</option>
          {categories.map(category => (
            <option key={category.id} value={category.id}>{category.name}</option>
          ))}
        </select>

        <button
          type="button"
          className="suppliers-pill suppliers-pill--urgent"
          aria-pressed={onlyUrgent}
          title="Solo productos agotados o en nivel crítico"
          onClick={() => setOnlyUrgent(!onlyUrgent)}
        >
          Solo urgentes
        </button>

        <div className="supplier-call-toolbar-end">
          <button
            type="button"
            className="suppliers-btn"
            onClick={loadOverview}
            disabled={loading}
            title="Volver a calcular"
          >
            ↻ Actualizar
          </button>
          <SupplierCsvButton
            disabled={loading || restockRows === 0}
            filename={filename}
            buildReport={() => ({
              table: buildRestockCsv(groups, currencyDecimals),
            })}
            onSuccess={notice =>
              onNotify(notice ?? 'CSV de reposición exportado', notice ? 'warning' : 'success')
            }
            onError={message => onNotify(message, 'error')}
          />
        </div>
      </div>

      <p className="supplier-call-basis">
        Sugerencia calculada con las ventas de los últimos{' '}
        <select
          id="supplier-call-window"
          className="supplier-call-inline-select"
          aria-label="Días de ventas a considerar"
          value={windowDays}
          onChange={event => setWindowDays(Number(event.target.value))}
        >
          <option value={30}>30 días</option>
          <option value={60}>60 días</option>
          <option value={90}>90 días</option>
        </select>{' '}
        para cubrir{' '}
        <select
          id="supplier-call-cover"
          className="supplier-call-inline-select"
          aria-label="Días de stock a cubrir"
          value={coverDays}
          onChange={event => setCoverDays(Number(event.target.value))}
        >
          <option value={7}>7 días</option>
          <option value={14}>14 días</option>
          <option value={30}>30 días</option>
        </select>{' '}
        de stock.
      </p>

      {categoryError && (
        <div className="supplier-call-error" role="alert">
          <span>No se pudieron cargar las categorías: {categoryError}</span>
          <button type="button" className="suppliers-btn" onClick={() => void loadCategories()}>
            Reintentar
          </button>
        </div>
      )}

      {loading ? (
        <p className="supplier-call-status" role="status">Calculando qué hay que reponer…</p>
      ) : error ? (
        <div className="supplier-call-error" role="alert">
          <span>No se pudo cargar el panel: {error}</span>
          <button type="button" className="suppliers-btn suppliers-btn-primary" onClick={loadOverview}>
            Reintentar
          </button>
        </div>
      ) : (
        <>
          {summary && (
            <div className="supplier-call-stats" role="status" aria-live="polite">
              <span className="supplier-call-stat">
                <strong>{summary.suppliers_to_contact}</strong> por contactar
              </span>
              <span className={`supplier-call-stat ${summary.out_of_stock_count > 0 ? 'supplier-call-stat--out' : ''}`}>
                <strong>{summary.out_of_stock_count}</strong> agotados
              </span>
              <span className={`supplier-call-stat ${summary.critical_count > 0 ? 'supplier-call-stat--low' : ''}`}>
                <strong>{summary.critical_count}</strong> críticos
              </span>
              <span className={`supplier-call-stat ${summary.unassigned_count > 0 ? 'supplier-call-stat--low' : ''}`}>
                <strong>{summary.unassigned_count}</strong> sin proveedor
              </span>
              <span className="supplier-call-stat supplier-call-stat--money">
                Pedido estimado <strong>{formatMoney(summary.estimated_cost)}</strong>
                {summary.items_without_cost > 0 && (
                  <span className="supplier-call-stat-note"> · {summary.items_without_cost} sin costo</span>
                )}
              </span>
            </div>
          )}

          {groups.length === 0 ? (
            <div className="supplier-call-empty">
              <span className="supplier-call-empty-icon" aria-hidden="true">
                {hasFilters ? '⌕' : '✓'}
              </span>
              <p className="supplier-call-empty-title">
                {hasFilters ? 'Ningún resultado con estos filtros' : 'Todo en orden'}
              </p>
              <p className="supplier-call-empty-text">
                {hasFilters
                  ? 'Prueba con otra búsqueda, otra categoría o quita «Solo urgentes».'
                  : 'No hay productos agotados ni por debajo del mínimo. No hace falta llamar a nadie por ahora.'}
              </p>
              {hasFilters && (
                <button
                  type="button"
                  className="suppliers-btn"
                  onClick={() => {
                    setSearchInput('');
                    setCategoryId('');
                    setOnlyUrgent(false);
                    setWindowDays(30);
                    setCoverDays(14);
                  }}
                >
                  Limpiar filtros
                </button>
              )}
            </div>
          ) : (
            <div className="supplier-call-groups">
              {groups.map((group, index) => (
                <SupplierCallCard
                  key={group.supplier?.id ?? `unassigned-${index}`}
                  group={group}
                  businessName={businessName}
                  onAction={onAction}
                  onCopy={onCopy}
                  onOpenSupplier={onOpenSupplier}
                />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
};
