import { AssignSupplierDialog } from '../../components/inventory/AssignSupplierDialog';
import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Modal } from '../../components/ui/Modal';
import { ToastContainer, ToastData } from '../../components/ui/Toast';
import { StockBadge } from '../../components/inventory/StockBadge';
import { KardexTable } from '../../components/inventory/KardexTable';
import { VariantForm } from '../../components/inventory/VariantForm';
import { StockMoveForm } from '../../components/inventory/StockMoveForm';
import { LabelPrintForm } from '../../components/inventory/LabelPrintForm';
import { listPresentationsForVariants, savePresentation } from '../../services/presentations.service';
import {
  describeStock, groupByVariant, presentationChip, type PresentationSummary,
} from '../../utils/presentations';
import {
  ProductWithCategory,
  ProductVariant,
  MovementWithDetails,
  CreateVariantDto,
  UpdateVariantDto,
  StockEntryDto,
  StockOutDto,
  StockAdjustmentDto,
} from '../../types';
import { calcMargin, formatMargin, formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import {
  getProduct,
  listVariants,
  getKardex,
  createVariant,
  updateVariant,
  registerManualEntry,
  registerManualOut,
  adjustStock,
  printVariantLabels,
} from '../../services/inventory.service';
import './ProductDetail.css';
import { Skeleton } from '../../components/ui/Skeleton';

const errorMessage = (error: unknown): string =>
  typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Error desconocido';

const KARDEX_PAGE_SIZE = 50;

export const ProductDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const productId = Number(id);
  const [product, setProduct] = useState<ProductWithCategory | null>(null);
  const [variants, setVariants] = useState<ProductVariant[]>([]);
  const [movements, setMovements] = useState<MovementWithDetails[]>([]);
  const [movementsTotal, setMovementsTotal] = useState(0);
  const [kardexPage, setKardexPage] = useState(1);
  const [kardexTotalPages, setKardexTotalPages] = useState(1);
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const [activeTab, setActiveTab] = useState<'variants' | 'kardex'>('variants');
  const [presentations, setPresentations] = useState<PresentationSummary[]>([]);
  const [showCreateVar, setShowCreateVar] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [editVariant, setEditVariant] = useState<ProductVariant | null>(null);
  const [labelVariant, setLabelVariant] = useState<ProductVariant | null>(null);
  const [stockModal, setStockModal] = useState<{ mode: 'entry' | 'out' | 'adjustment'; variantId: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const addToast = useCallback((message: string, type: ToastData['type']) => {
    setToasts(t => [...t, { id: Math.random().toString(36).slice(2), message, type }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts(t => t.filter(x => x.id !== id));
  }, []);

  useEffect(() => {
    const load = async () => {
      if (Number.isNaN(productId)) {
        setNotFound(true);
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        const [productRes, variantsRes] = await Promise.all([
          getProduct(productId),
          listVariants(productId),
        ]);

        setProduct(productRes);
        setVariants(variantsRes);
      } catch (error) {
        setNotFound(true);
        addToast('No se pudo cargar el producto', 'error');
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [productId, addToast]);

  const loadKardex = useCallback(async (page: number) => {
    try {
      const kardexRes = await getKardex({
        product_id: productId,
        page,
        page_size: KARDEX_PAGE_SIZE,
      });
      setMovements(kardexRes.data);
      setMovementsTotal(kardexRes.total);
      setKardexTotalPages(Math.max(kardexRes.total_pages, 1));
      if (page > kardexRes.total_pages) {
        setKardexPage(Math.max(kardexRes.total_pages, 1));
      }
    } catch (error) {
      addToast(`No se pudo cargar el kardex: ${errorMessage(error)}`, 'error');
    }
  }, [productId, addToast]);

  useEffect(() => {
    void loadKardex(kardexPage);
  }, [loadKardex, kardexPage]);

  const refreshMovements = useCallback(async () => {
    await loadKardex(kardexPage);
  }, [loadKardex, kardexPage]);

  // Presentaciones activas de todas las variantes en UNA consulta (chips y «96 u · 8 cajas»).
  const variantIdsKey = variants.map(v => v.id).join(',');
  const loadPresentations = useCallback(async () => {
    const ids = variantIdsKey ? variantIdsKey.split(',').map(Number) : [];
    try {
      setPresentations(await listPresentationsForVariants(ids));
    } catch (error) {
      addToast(`No se pudieron cargar las presentaciones: ${errorMessage(error)}`, 'error');
    }
  }, [variantIdsKey, addToast]);

  useEffect(() => { void loadPresentations(); }, [loadPresentations]);

  const handleCreateVariant = async (dto: CreateVariantDto | UpdateVariantDto, extras?: { packUnits?: number }) => {
    if (Number.isNaN(productId)) return;
    setSaving(true);
    try {
      const newVar = await createVariant({ ...(dto as CreateVariantDto), product_id: productId });
      setVariants(prev => [newVar, ...prev]);
      setShowCreateVar(false);
      addToast('Variante creada', 'success');
      if (extras?.packUnits) {
        // La variante ya existe: si la caja falla, no se pierde nada; se avisa y se agrega al editar.
        try {
          const saved = await savePresentation({
            variant_id: newVar.id, name: `Caja ×${extras.packUnits}`, kind: 'caja', units: extras.packUnits,
            price_rule: 'unidad', adjust_bps: 0, rounding_step: 1,
            for_purchase: true, for_sale: true, ...actorField('performed_by'),
          });
          addToast(
            saved.barcode ? `Caja ×${extras.packUnits} creada (código ${saved.barcode})` : `Caja ×${extras.packUnits} creada`,
            'success',
          );
          await loadPresentations();
        } catch (error) {
          addToast(`La variante se creó, pero la caja no: ${errorMessage(error)}. Agrégala al editar la variante.`, 'error');
        }
      }
    } catch (error) {
      addToast(`No se pudo crear la variante: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleEditVariant = async (dto: CreateVariantDto | UpdateVariantDto) => {
    if (!editVariant) return;
    setSaving(true);
    try {
      const updated = await updateVariant(editVariant.id, dto as UpdateVariantDto);
      setVariants(prev => prev.map(v => v.id === updated.id ? updated : v));
      setEditVariant(null);
      addToast('Variante actualizada', 'success');
    } catch (error) {
      addToast(`No se pudo actualizar la variante: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleStockMove = async (data: StockEntryDto | StockOutDto | StockAdjustmentDto) => {
    if (!stockModal) return;
    setSaving(true);
    try {
      const dto = { ...data, ...actorField('created_by') };
      let updatedVariant: ProductVariant;
      if (stockModal.mode === 'entry') {
        updatedVariant = await registerManualEntry(dto as StockEntryDto);
      } else if (stockModal.mode === 'out') {
        updatedVariant = await registerManualOut(dto as StockOutDto);
      } else {
        updatedVariant = await adjustStock(dto as StockAdjustmentDto);
      }

      setVariants(prev => prev.map(v => v.id === updatedVariant.id ? updatedVariant : v));
      setStockModal(null);
      addToast(
        stockModal.mode === 'entry' ? 'Entrada registrada' :
        stockModal.mode === 'out' ? 'Salida registrada' : 'Stock ajustado',
        'success'
      );
      await refreshMovements();
    } catch (error) {
      addToast(`No se pudo registrar el movimiento: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePrintLabels = async (copies: number) => {
    if (!labelVariant) return;
    setSaving(true);
    try {
      await printVariantLabels(labelVariant.id, copies);
      setLabelVariant(null);
      addToast(
        `${copies} etiqueta${copies !== 1 ? 's' : ''} enviada${copies !== 1 ? 's' : ''} a la impresora`,
        'success'
      );
    } catch (error) {
      addToast(`No se pudo imprimir: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="detail-page">
        <div className="detail-loading"><Skeleton label="Cargando detalles del producto" rows={6} /></div>
      </div>
    );
  }

  if (notFound || !product) {
    return (
      <div className="detail-not-found">
        <p>Producto no encontrado</p>
        <button className="btn btn-ghost" onClick={() => navigate('/inventory')}>← Volver</button>
      </div>
    );
  }

  const stockModalVariant = stockModal ? variants.find(v => v.id === stockModal.variantId) : null;
  const stockModalTitle = stockModal
    ? { entry: 'Registrar entrada', out: 'Registrar salida', adjustment: 'Ajustar stock' }[stockModal.mode]
    : '';

  const presentationsByVariant = groupByVariant(presentations);
  const totalStock = variants.reduce((s, v) => s + v.stock, 0);
  const activeVariants = variants.filter(v => v.is_active).length;

  return (
    <div className="detail-page">
      <button className="detail-back" onClick={() => navigate('/inventory')}>
        ← Inventario
      </button>

      <div className="detail-hero">
        <div className="detail-hero-left">
          <div className="detail-avatar">
            {product.image_url
              ? <img src={product.image_url} alt={product.name} />
              : <span>📦</span>
            }
          </div>
          <div className="detail-hero-info">
            <div className="detail-hero-meta">
              <span className="detail-category">{product.category_name}</span>
              <span className={`status-dot ${product.is_active ? 'status-dot--active' : 'status-dot--inactive'}`}>
                {product.is_active ? 'Activo' : 'Inactivo'}
              </span>
            </div>
            <h1 className="detail-title">{product.name}</h1>
            {product.brand && <p className="detail-brand">{product.brand}</p>}
            {product.description && <p className="detail-description">{product.description}</p>}
          </div>
        </div>

        <div className="detail-stats">
          <div className="stat-card">
            <span className="stat-label">Stock total</span>
            <span className="stat-value tabular">{totalStock}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Variantes activas</span>
            <span className="stat-value tabular">{activeVariants}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Precio desde</span>
            <span className="stat-value tabular">
              {variants.length ? formatMoney(Math.min(...variants.map(v => v.price))) : '—'}
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Movimientos</span>
            <span className="stat-value tabular">{movementsTotal}</span>
          </div>
        </div>
      </div>

      <div className="detail-tabs">
        <button
          className={`detail-tab ${activeTab === 'variants' ? 'detail-tab--active' : ''}`}
          onClick={() => setActiveTab('variants')}
        >
          Variantes <span className="tab-count">{variants.length}</span>
        </button>
        <button
          className={`detail-tab ${activeTab === 'kardex' ? 'detail-tab--active' : ''}`}
          onClick={() => setActiveTab('kardex')}
        >
          Kardex <span className="tab-count">{movementsTotal}</span>
        </button>
      </div>

      {activeTab === 'variants' && (
        <div className="detail-section">
          <div className="section-header">
            <h2 className="section-title">Variantes</h2>
            {variants.some(v => v.is_active) && (
              <button className="btn btn-ghost" onClick={() => setAssignOpen(true)}>Asignar proveedor</button>
            )}
            <button className="btn btn-primary" onClick={() => setShowCreateVar(true)}>
              + Nueva variante
            </button>
          </div>

          {variants.length === 0 ? (
            <div className="section-empty">
              <span style={{ fontSize: '2rem', opacity: 0.25 }}>📦</span>
              <p>Sin variantes. Agrega la primera.</p>
            </div>
          ) : (
            <div className="variants-grid">
              {variants.map(v => (
                <div key={v.id} className={`variant-card ${!v.is_active ? 'variant-card--inactive' : ''}`}>
                  <div className="variant-card-top">
                    <div className="variant-attrs">
                      {Object.keys(v.attributes).length > 0
                        ? Object.entries(v.attributes).map(([k, val]) => (
                            <span key={k} className="attr-tag"><span className="attr-key">{k}</span>{val}</span>
                          ))
                        : <span className="attr-tag">Variante única</span>
                      }
                    </div>
                    <div className="variant-card-status">
                      <span className={`status-dot ${v.is_active ? 'status-dot--active' : 'status-dot--inactive'}`}>
                        {v.is_active ? 'Activo' : 'Inactivo'}
                      </span>
                      <StockBadge stock={v.stock} stockMin={v.stock_min} />
                    </div>
                  </div>

                  <div className="variant-prices">
                    <div className="price-row">
                      <span className="price-label">Precio</span>
                      <span className="price-value tabular">{formatMoney(v.price)}</span>
                    </div>
                    <div className="price-row">
                      <span className="price-label">Costo</span>
                      <span className="price-value price-cost tabular">
                        {v.cost > 0 ? formatMoney(v.cost) : 'Sin costo'}
                      </span>
                    </div>
                    <div className="price-row">
                      <span className="price-label">Margen</span>
                      <span className="price-value price-margin tabular">
                        {formatMargin(calcMargin(v.price, v.cost))}
                      </span>
                    </div>
                  </div>

                  <div className="variant-pres">
                    <span className="variant-pres-stock tabular">
                      {describeStock(v.stock, presentationsByVariant.get(v.id) ?? []).short}
                    </span>
                    {(presentationsByVariant.get(v.id) ?? []).map(p => (
                      <span key={p.id} className="variant-pres-chip" title={describeStock(v.stock, [p]).equivalents[0]}>
                        {presentationChip(p)}
                      </span>
                    ))}
                  </div>

                  {(v.sku || v.barcode) && (
                    <div className="variant-codes">
                      {/* El SKU automático no le dice nada al tendero: solo se muestra el que él escribió. */}
                      {v.sku && !/^SKU-\d+$/.test(v.sku) && <span className="code-chip">SKU: {v.sku}</span>}
                      {v.barcode && <span className="code-chip">EAN: {v.barcode}</span>}
                    </div>
                  )}

                  <div className="variant-actions">
                    <button className="vaction-btn vaction-btn--in" onClick={() => setStockModal({ mode: 'entry', variantId: v.id })}>↑ Entrada</button>
                    <button className="vaction-btn vaction-btn--out" onClick={() => setStockModal({ mode: 'out', variantId: v.id })}>↓ Salida</button>
                    <button className="vaction-btn vaction-btn--adj" onClick={() => setStockModal({ mode: 'adjustment', variantId: v.id })}>⊕ Ajuste</button>
                    <button className="vaction-btn" title="Imprimir etiquetas" onClick={() => setLabelVariant(v)}>Etiqueta</button>
                    <button className="vaction-btn vaction-btn--edit" onClick={() => setEditVariant(v)}>✎ Editar variante</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {assignOpen && product && (
        <AssignSupplierDialog product={product} onClose={() => setAssignOpen(false)} onAssigned={() => {}} addToast={addToast} />
      )}

      {activeTab === 'kardex' && (
        <div className="detail-section">
          <div className="section-header">
            <h2 className="section-title">Kardex de movimientos</h2>
          </div>
          <KardexTable movements={movements} />
          {movementsTotal > KARDEX_PAGE_SIZE && (
            <nav className="kardex-pagination" aria-label="Paginación del kardex">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={kardexPage <= 1}
                onClick={() => setKardexPage(page => Math.max(1, page - 1))}
              >
                Anterior
              </button>
              <span>
                Página <strong>{kardexPage}</strong> de <strong>{kardexTotalPages}</strong>
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={kardexPage >= kardexTotalPages}
                onClick={() => setKardexPage(page => Math.min(kardexTotalPages, page + 1))}
              >
                Siguiente
              </button>
            </nav>
          )}
        </div>
      )}

      {showCreateVar && (
        <Modal title="Nueva variante" onClose={() => setShowCreateVar(false)} width={600}>
          <VariantForm
            productId={productId}
            onSubmit={handleCreateVariant}
            onCancel={() => setShowCreateVar(false)}
            loading={saving}
          />
        </Modal>
      )}

      {editVariant && (
        <Modal title="Editar variante" onClose={() => setEditVariant(null)} width={600}>
          <VariantForm
            productId={productId}
            variant={editVariant}
            onSubmit={handleEditVariant}
            onPresentationsChanged={() => void loadPresentations()}
            onCancel={() => setEditVariant(null)}
            loading={saving}
          />
        </Modal>
      )}

      {labelVariant && product && (
        <Modal title="Imprimir etiquetas" onClose={() => setLabelVariant(null)} width={440}>
          <LabelPrintForm
            productName={product.name}
            variant={labelVariant}
            onPrint={handlePrintLabels}
            onCancel={() => setLabelVariant(null)}
            loading={saving}
          />
        </Modal>
      )}

      {stockModal && stockModalVariant && (
        <Modal title={stockModalTitle} onClose={() => setStockModal(null)} width={440}>
          <StockMoveForm
            mode={stockModal.mode}
            variant={stockModalVariant}
            onSubmit={handleStockMove}
            onCancel={() => setStockModal(null)}
            loading={saving}
          />
        </Modal>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};
