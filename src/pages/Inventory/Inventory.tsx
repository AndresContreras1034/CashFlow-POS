import React, { useState, useEffect, useCallback } from 'react';
import { useImportTick } from '../../hooks/useImportTick';
import { useSettings } from '../../context/AppContext';
import { fileMoment, fileName } from '../../utils/fileNames';
import { useNavigate } from 'react-router-dom';
import { save } from '@tauri-apps/plugin-dialog';
import { Modal } from '../../components/ui/Modal';
import { ToastContainer, ToastData } from '../../components/ui/Toast';
import { ProductForm } from '../../components/inventory/ProductForm';
import { SupplierEntryFlow } from '../../components/suppliers/SupplierEntryFlow';
import { InventoryGuide } from '../../components/inventory/InventoryGuide';
import { todayInTimeZone } from '../../utils/debts';
import { formatMoney } from '../../utils/format';
import { ImportInventoryModal } from '../../components/inventory/ImportInventoryModal';
import { CategoryManager } from '../../components/inventory/CategoryManager';
import { AssignSupplierDialog } from '../../components/inventory/AssignSupplierDialog';
import {
  Category,
  ProductWithCategory,
  CreateProductDto,
  UpdateProductDto,
  LowStockItemDto,
  InventoryValueDto,
  ProductFilterDto,
} from '../../types';
import { InactiveStockPanel } from '../../components/inventory/InactiveStockPanel';
import { StocktakePanel } from '../../components/inventory/StocktakePanel';
import { StockSummaryCards } from '../../components/inventory/StockSummaryCards';
import { RestockAlert } from '../../components/inventory/RestockAlert';
import { ShortagesPanel } from '../../components/inventory/ShortagesPanel';
import {
  listCategories,
  listProducts,
  getLowStock,
  getInventoryValue,
  getProductStockStats,
  exportInventory,
  createProduct,
  updateProduct,
} from '../../services/inventory.service';
import './Inventory.css';
import { Skeleton } from '../../components/ui/Skeleton';

type VariantStats = {
  count: number;
  total: number;
  minPrice: number;
  maxPrice: number;
  low: number;
  out: number;
  noSupplier: number;
};

const DEFAULT_PAGE_SIZE = 20;
type StockFilter = '' | 'ok' | 'low' | 'out_of_stock';
type SortOption =
  | 'name:asc' | 'name:desc'
  | 'brand:asc'
  | 'category:asc'
  | 'created_at:desc' | 'created_at:asc';

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'name:asc', label: 'Nombre (A–Z)' },
  { value: 'name:desc', label: 'Nombre (Z–A)' },
  { value: 'brand:asc', label: 'Marca (A–Z)' },
  { value: 'category:asc', label: 'Categoría (A–Z)' },
  { value: 'created_at:desc', label: 'Más recientes' },
  { value: 'created_at:asc', label: 'Más antiguos' },
];

export const Inventory: React.FC = () => {
  const navigate = useNavigate();
  const { settings } = useSettings();

  const [products, setProducts] = useState<ProductWithCategory[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [variantStats, setVariantStats] = useState<Record<number, VariantStats>>({});
  const [lowStock, setLowStock] = useState<LowStockItemDto[]>([]);
  const [inventoryValue, setInventoryValue] = useState<InventoryValueDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [toasts, setToasts] = useState<ToastData[]>([]);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterCat, setFilterCat] = useState<number | ''>('');
  const [filterActive, setFilterActive] = useState<'all' | 'active' | 'inactive'>('active');
  const [filterStock, setFilterStock] = useState<StockFilter>('');
  const [onlyNoSupplier, setOnlyNoSupplier] = useState(false);
  const [assignFor, setAssignFor] = useState<ProductWithCategory | null>(null);
  const [sort, setSort] = useState<SortOption>('name:asc');

  // Antes esto se filtraba en React sobre solo los primeros 20 productos.
  // Ahora se manda al backend y PostgreSQL filtra sobre TODO el inventario.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);

  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [view, setView] = useState<'products' | 'shortages' | 'inactive' | 'count'>('products');
  const negativeCount = lowStock.filter(item => item.stock < 0).length;
  const [showCategories, setShowCategories] = useState(false);
  const [editProduct, setEditProduct] = useState<ProductWithCategory | null>(null);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);

  const addToast = useCallback((message: string, type: ToastData['type']) => {
    setToasts(t => [...t, { id: Math.random().toString(36).slice(2), message, type }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts(t => t.filter(x => x.id !== id));
  }, []);

  // Debounce simple: espera 300ms de silencio antes de buscar en el backend.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Si cambia cualquier filtro, volvemos a página 1.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filterCat, filterActive, filterStock, onlyNoSupplier, sort, pageSize]);

  const refreshVariantStats = useCallback(async (productList: ProductWithCategory[]) => {
    if (productList.length === 0) {
      setVariantStats({});
      return;
    }
    try {
      const stats = await getProductStockStats(productList.map(product => product.id));
      const byProduct: Record<number, VariantStats> = {};
      for (const stat of stats) {
        byProduct[stat.product_id] = {
          count: stat.variant_count,
          total: stat.total_stock,
          minPrice: stat.min_price,
          maxPrice: stat.max_price,
          low: stat.low_variants,
          out: stat.out_variants,
          noSupplier: stat.without_supplier,
        };
      }
      for (const product of productList) {
        byProduct[product.id] ??= { count: 0, total: 0, minPrice: 0, maxPrice: 0, low: 0, out: 0, noSupplier: 0 };
      }
      setVariantStats(byProduct);
    } catch (error) {
      addToast('No se pudo obtener el inventario de variantes', 'error');
    }
  }, [addToast]);

  const loadProducts = useCallback(async () => {
    try {
      setLoading(true);
      const [sortBy, sortDir] = sort.split(':') as [
        NonNullable<ProductFilterDto['sort_by']>,
        NonNullable<ProductFilterDto['sort_dir']>,
      ];
      const res = await listProducts({
        search: debouncedSearch || undefined,
        category_id: filterCat === '' ? undefined : filterCat,
        is_active: filterActive === 'all' ? undefined : filterActive === 'active',
        stock_status: filterStock || undefined,
        without_supplier: onlyNoSupplier || undefined,
        sort_by: sortBy,
        sort_dir: sortDir,
        page,
        page_size: pageSize,
      });
      setProducts(res.data);
      setTotal(res.total);
      setTotalPages(res.total_pages);
      await refreshVariantStats(res.data);
    } catch (error) {
      addToast('Error cargando los productos del inventario', 'error');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, filterCat, filterActive, filterStock, onlyNoSupplier, sort, page, pageSize, refreshVariantStats, addToast]);

  const loadCategories = useCallback(async () => {
    try {
      setCategories(await listCategories());
    } catch (error) {
      addToast('No se pudieron cargar las categorías', 'error');
    }
  }, [addToast]);

  const loadLowStock = useCallback(async () => {
    try {
      setLowStock(await getLowStock());
    } catch (error) {
      addToast('No se pudo cargar el stock bajo', 'error');
    }
  }, [addToast]);

  const loadInventoryValue = useCallback(async () => {
    try {
      setInventoryValue(await getInventoryValue());
    } catch (error) {
      addToast('No se pudo calcular el valor del inventario', 'error');
    }
  }, [addToast]);

  // Para recargar todo después de importar un Excel, por ejemplo.
  const loadAll = useCallback(async () => {
    setPage(1);
    await Promise.all([loadCategories(), loadLowStock(), loadInventoryValue(), loadProducts()]);
  }, [loadCategories, loadLowStock, loadInventoryValue, loadProducts]);

  const importTick = useImportTick();
  useEffect(() => {
    loadCategories();
    loadLowStock();
    loadInventoryValue();
  }, [loadCategories, loadLowStock, loadInventoryValue, importTick]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts, importTick]);

  const handleCreate = async (dto: CreateProductDto | UpdateProductDto) => {
    setSaving(true);
    try {
      await createProduct(dto as CreateProductDto);
      setShowCreate(false);
      addToast('Producto creado correctamente', 'success');
      // Recargamos desde el backend: paginación, total y avisos de reposición.
      await Promise.all([loadProducts(), loadLowStock(), loadInventoryValue()]);
    } catch (error) {
      addToast('No se pudo crear el producto', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = async (dto: CreateProductDto | UpdateProductDto) => {
    if (!editProduct) return;
    setSaving(true);
    try {
      await updateProduct(editProduct.id, dto as UpdateProductDto);
      setEditProduct(null);
      addToast('Producto actualizado', 'success');
      await Promise.all([loadProducts(), loadLowStock(), loadInventoryValue()]);
    } catch (error) {
      addToast('No se pudo actualizar el producto', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const path = await save({
        defaultPath: fileName('Inventario', fileMoment(), 'xlsx', settings?.business_name),
        filters: [{ name: 'Excel', extensions: ['xlsx'] }],
      });
      if (!path) return;

      const result = await exportInventory(path);
      addToast(
        `Exportado: ${result.active_rows} variantes activas, ${result.inactive_rows} inactivas, ${result.low_stock_rows} con stock bajo`,
        'success'
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      addToast(`No se pudo exportar: ${message}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setFilterCat('');
    setFilterActive('active');
    setFilterStock('');
    setOnlyNoSupplier(false);
    setSort('name:asc');
  };

  const outCount = lowStock.filter(item => item.stock_status === 'out_of_stock').length;
  const lowCount = lowStock.length - outCount;
  const hasFilters = Boolean(search) || filterCat !== '' || filterActive !== 'active' || filterStock !== '' || onlyNoSupplier;
  const firstItem = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, total);

  if (loading && products.length === 0) {
    return (
      <div className="inv-page">
        <div className="inv-loading"><Skeleton label="Cargando inventario" rows={8} /></div>
      </div>
    );
  }

  return (
    <div className="inv-page">
      <div className="inv-header">
        <div>
          <h1 className="inv-title">Inventario</h1>
          <p className="inv-subtitle">
            {total.toLocaleString('es-CO')} producto{total === 1 ? '' : 's'}
            {hasFilters ? ' con estos filtros' : ''}
          </p>
        </div>
        <div className="inv-header-actions">
          <button className="btn btn-ghost" onClick={() => setShowCategories(true)}>
            Categorías
          </button>
          <button className="btn btn-ghost" onClick={handleExport} disabled={exporting}>
            {exporting ? 'Exportando…' : 'Exportar a Excel'}
          </button>
          <button className="btn btn-ghost" onClick={() => setShowImport(true)}>
            Importar desde Excel
          </button>
          <SupplierEntryFlow
            today={todayInTimeZone(settings.timezone)}
            currencyDecimals={settings.currency_decimals}
            notify={addToast}
            onStockChanged={() => void loadAll()}
          />
          <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Nuevo producto
          </button>
        </div>
      </div>

      <RestockAlert items={lowStock} showAction={view !== 'shortages'} onShow={() => setView('shortages')} />

      <div className="filter-tabs inv-view-tabs" role="tablist" aria-label="Vista del inventario">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'products'}
          className={`filter-tab ${view === 'products' ? 'filter-tab--active' : ''}`}
          onClick={() => setView('products')}
        >
          Productos
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'shortages'}
          className={`filter-tab ${view === 'shortages' ? 'filter-tab--active' : ''}`}
          onClick={() => setView('shortages')}
        >
          Faltantes{negativeCount > 0 ? ` (${negativeCount})` : ''}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'inactive'}
          className={`filter-tab ${view === 'inactive' ? 'filter-tab--active' : ''}`}
          onClick={() => setView('inactive')}
        >
          Inactivos con stock
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'count'}
          className={`filter-tab ${view === 'count' ? 'filter-tab--active' : ''}`}
          onClick={() => setView('count')}
        >
          Conteo físico
        </button>
      </div>

      {view === 'count' ? (
        <StocktakePanel onApplied={loadAll} />
      ) : view === 'inactive' ? (
        <InactiveStockPanel />
      ) : view === 'shortages' ? (
        <ShortagesPanel
          addToast={addToast}
          onChanged={loadAll}
          pending={lowStock.filter(item => item.stock >= 0)}
        />
      ) : (
      <>
      <InventoryGuide />

      <StockSummaryCards
        value={inventoryValue}
        lowCount={lowCount}
        outCount={outCount}
        selected={filterStock}
        onSelect={setFilterStock}
      />

      <div className="inv-filters">
        <div className="search-wrap">
          <span className="search-icon">⌕</span>
          <input
            className="search-input"
            placeholder="Buscar por nombre, marca, SKU o código de barras…"
            aria-label="Buscar productos"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && <button className="search-clear" aria-label="Borrar búsqueda" onClick={() => setSearch('')}>×</button>}
        </div>

        <select
          className="filter-select"
          aria-label="Ordenar"
          value={sort}
          onChange={e => setSort(e.target.value as SortOption)}
        >
          {SORT_OPTIONS.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>

        <div className="filter-tabs">
          {(['active', 'inactive', 'all'] as const).map(opt => (
            <button
              key={opt}
              className={`filter-tab ${filterActive === opt ? 'filter-tab--active' : ''}`}
              aria-pressed={filterActive === opt}
              onClick={() => setFilterActive(opt)}
            >
              {{ all: 'Todos', active: 'Activos', inactive: 'Inactivos' }[opt]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`filter-tab ${onlyNoSupplier ? 'filter-tab--active' : ''}`}
          aria-pressed={onlyNoSupplier}
          onClick={() => setOnlyNoSupplier(value => !value)}
        >
          Sin proveedor
        </button>

        {hasFilters && <button className="inv-clear" onClick={clearFilters}>Limpiar filtros</button>}
      </div>

      <div className="inv-categories" role="group" aria-label="Filtrar por categoría">
        <button type="button" aria-pressed={filterCat === ''} onClick={() => setFilterCat('')}>Todas</button>
        {categories.map(category => (
          <button
            type="button"
            key={category.id}
            aria-pressed={filterCat === category.id}
            onClick={() => setFilterCat(filterCat === category.id ? '' : category.id)}
          >
            {category.name}
          </button>
        ))}
      </div>

      {products.length === 0 ? (
        <div className="inv-empty">
          <span style={{ fontSize: '2.25rem', opacity: 0.25 }}>📦</span>
          <p>No se encontraron productos</p>
          {hasFilters && (
            <button className="btn btn-ghost" onClick={clearFilters}>Limpiar filtros</button>
          )}
        </div>
      ) : (
        <>
          <div className={loading ? 'inv-table-wrap inv-table-wrap--loading' : 'inv-table-wrap'} aria-busy={loading}>
            <table className="inv-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Categoría</th>
                  <th className="col-right">Precio</th>
                  <th className="col-right">Existencias</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {products.map(product => {
                  const stats = variantStats[product.id];
                  const detail = [
                    product.brand,
                    stats && stats.count > 1 ? `${stats.count} presentaciones` : null,
                  ].filter(Boolean).join(' · ');
                  return (
                    <tr
                      key={product.id}
                      className="inv-row"
                      tabIndex={0}
                      onClick={() => navigate(`/inventory/${product.id}`)}
                      onKeyDown={event => {
                        if (event.key === 'Enter' && event.target === event.currentTarget) {
                          navigate(`/inventory/${product.id}`);
                        }
                      }}
                    >
                      <td>
                        <div className="cell-product">
                          <div className="product-avatar" aria-hidden="true">
                            {product.image_url
                              ? <img src={product.image_url} alt="" className="product-img" />
                              : <span className="product-initial">{product.name.charAt(0).toUpperCase()}</span>
                            }
                          </div>
                          <div className="product-info">
                            <span className="product-name">
                              {product.name}
                              {!product.is_active && <em className="inv-tag">Inactivo</em>}
                            </span>
                            {detail && <span className="product-brand">{detail}</span>}
                            {product.is_active && stats && stats.noSupplier > 0 && (
                              <button
                                type="button"
                                className="inv-no-supplier"
                                onClick={event => {
                                  event.stopPropagation();
                                  setAssignFor(product);
                                }}
                              >
                                Producto sin proveedor (asignar proveedor)
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                      <td><span className="cat-chip">{product.category_name}</span></td>
                      <td className="col-right inv-price">
                        {!stats || stats.maxPrice === 0
                          ? <span className="inv-none">—</span>
                          : stats.minPrice === stats.maxPrice
                            ? formatMoney(stats.minPrice)
                            : <><small>desde </small>{formatMoney(stats.minPrice)}</>
                        }
                      </td>
                      <td className="col-right">
                        {!stats || stats.count === 0 ? <span className="inv-none">Sin variantes</span> : (
                          <div className="inv-stock">
                            {stats.out > 0 && (
                              <em className="inv-tag inv-tag--out">
                                {stats.count > 1 ? `${stats.out} agotada${stats.out === 1 ? '' : 's'}` : 'Agotado'}
                              </em>
                            )}
                            {stats.low > 0 && (
                              <em className="inv-tag inv-tag--low">
                                {stats.count > 1 ? `${stats.low} bajo mínimo` : 'Bajo mínimo'}
                              </em>
                            )}
                            <strong>{stats.total.toLocaleString('es-CO')}</strong>
                          </div>
                        )}
                      </td>
                      <td className="cell-actions" onClick={e => e.stopPropagation()}>
                        <button className="action-btn" onClick={() => setEditProduct(product)}>Editar</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="inv-pagination">
            <span className="inv-pagination-info">
              Mostrando <strong>{firstItem.toLocaleString()}</strong>–<strong>{lastItem.toLocaleString()}</strong> de <strong>{total.toLocaleString()}</strong>
            </span>

            <div className="inv-pagination-controls">
              <button
                className="btn btn-ghost"
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
              >
                ← Anterior
              </button>
              <span className="inv-pagination-page">
                Página <strong>{page}</strong> de <strong>{Math.max(totalPages, 1)}</strong>
              </span>
              <button
                className="btn btn-ghost"
                onClick={() => setPage(p => (totalPages === 0 || p >= totalPages ? p : p + 1))}
                disabled={loading || totalPages === 0 || page >= totalPages}
              >
                Siguiente →
              </button>
            </div>

            <div className="inv-pagination-size">
              <span>Mostrar</span>
              <select
                className="filter-select"
                value={pageSize}
                onChange={e => setPageSize(Number(e.target.value))}
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <span>por página</span>
            </div>
          </div>
        </>
      )}
      </>
      )}

      {showCreate && (
        <Modal title="Nuevo producto" onClose={() => setShowCreate(false)}>
          <ProductForm
            categories={categories}
            onSubmit={handleCreate}
            onCancel={() => setShowCreate(false)}
            loading={saving}
          />
        </Modal>
      )}

      {editProduct && (
        <Modal title="Editar producto" onClose={() => setEditProduct(null)}>
          <ProductForm
            categories={categories}
            product={editProduct}
            onSubmit={handleEdit}
            onCancel={() => setEditProduct(null)}
            loading={saving}
          />
        </Modal>
      )}

      {showCategories && (
        <CategoryManager
          categories={categories}
          onClose={() => setShowCategories(false)}
          onChanged={async () => { await Promise.all([loadCategories(), loadProducts()]); }}
          onShow={categoryId => {
            setFilterCat(categoryId);
            setShowCategories(false);
          }}
        />
      )}

      {assignFor && (
        <AssignSupplierDialog
          product={assignFor}
          addToast={addToast}
          onClose={() => setAssignFor(null)}
          onAssigned={() => void loadProducts()}
        />
      )}

      {showImport && (
        <ImportInventoryModal
          onClose={() => setShowImport(false)}
          onImported={loadAll}
          addToast={addToast}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};