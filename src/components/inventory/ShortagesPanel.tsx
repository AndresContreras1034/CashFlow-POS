import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getShortages, registerShortageOrder } from '../../services/suppliers.service';
import type { LowStockItemDto } from '../../types';
import type { ShortageOverview } from '../../types/suppliers';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatMoney } from '../../utils/format';
import { daysSince, orderLines, sinceLabel, TREND_LABELS } from '../../utils/shortages';
import './ShortagesPanel.css';
import { ActionSpinner } from '../ui/ActionButton';

interface Props {
  addToast: (message: string, type: 'success' | 'error' | 'info') => void;
  /** Se avisa al registrar un pedido para que el resto de la pantalla se refresque. */
  onChanged?: () => void;
  /** En cero o bajo el mínimo: por reponer, aunque todavía no se deba nada. */
  pending?: LowStockItemDto[];
}

/**
 * Faltantes: lo que se vendió sin tener. No hay un día fijo de surtido, así que
 * el negativo se ve como una deuda que crece; aquí se decide cuánto pedir.
 * «Registrar pedido» NO sube el stock: este sube al recibir la mercancía.
 */
export const ShortagesPanel: React.FC<Props> = ({ addToast, onChanged, pending = [] }) => {
  const [coverDays, setCoverDays] = useState(14);
  const [data, setData] = useState<ShortageOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [quantities, setQuantities] = useState<Record<number, number>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await getShortages(30, coverDays);
      setData(result);
      // Por defecto se marca lo que todavía necesita pedido.
      setSelected(new Set(result.items.filter(i => i.recommended > 0).map(i => i.variant_id)));
      setQuantities({});
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [coverDays]);

  useEffect(() => { void load(); }, [load]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const lines = useMemo(() => orderLines(items, selected, quantities), [items, selected, quantities]);

  const toggle = (id: number) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const markOrdered = async () => {
    if (lines.length === 0 || saving) return;
    setSaving(true);
    try {
      const result = await registerShortageOrder({ items: lines });
      addToast(
        `Pedido #${result.list_id} registrado (${result.items} producto${result.items === 1 ? '' : 's'}). El stock no cambia hasta recibirlo.`,
        'success',
      );
      onChanged?.();
      await load();
    } catch (cause) {
      addToast(`No se pudo registrar el pedido: ${errorMessage(cause)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <p className="shortages-muted">Calculando faltantes…</p>;
  if (error) {
    return (
      <div className="shortages-error" role="alert">
        <span>No se pudieron cargar los faltantes: {error}</span>
        <button type="button" className="btn btn-primary" onClick={() => void load()}>Reintentar</button>
      </div>
    );
  }
  const summary = data?.summary;
  const upcoming = pending.length > 0 && (
    <section className="shortages-upcoming" aria-label="Por reponer sin stock negativo">
      <h2>En cero o bajo el mínimo ({pending.length})</h2>
      <p className="shortages-note">
        Todavía no se debe nada de estos, pero conviene reponerlos. Se piden desde Proveedores.
      </p>
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr>
              <th>Producto</th>
              <th className="col-right">Existencias</th>
              <th className="col-right">Mínimo</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {pending.map(item => {
              const attrs = formatAttributes(item.attributes);
              return (
                <tr key={item.variant_id}>
                  <td>
                    <strong>{item.product_name}</strong>
                    {attrs && <small className="shortages-sub">{attrs}</small>}
                  </td>
                  <td className="col-right">{item.stock.toLocaleString('es-CO')}</td>
                  <td className="col-right">{item.stock_min.toLocaleString('es-CO')}</td>
                  <td>
                    <span className={`inv-tag ${item.stock <= 0 ? 'inv-tag--out' : 'inv-tag--low'}`}>
                      {item.stock <= 0 ? 'Agotado' : 'Bajo mínimo'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );

  if (!summary || items.length === 0) {
    return (
      <>
        <p className="shortages-muted">No hay productos con stock negativo: no se le debe nada a nadie.</p>
        {upcoming}
      </>
    );
  }

  return (
    <section className="shortages" aria-label="Faltantes por surtir">
      <div className="shortages-cards">
        <article><span>Productos en negativo</span><strong>{summary.products}</strong></article>
        <article><span>Unidades que se deben</span><strong>{summary.owed_units.toLocaleString('es-CO')}</strong></article>
        <article className={summary.growing > 0 ? 'shortages-card--alert' : ''}>
          <span>Creciendo esta semana</span><strong>{summary.growing}</strong>
        </article>
        <article><span>Ya pedido, sin llegar</span><strong>{summary.on_order_units.toLocaleString('es-CO')}</strong></article>
        <article>
          <span>Falta por pedir</span>
          <strong>{summary.to_order_units.toLocaleString('es-CO')}</strong>
          <small>
            {summary.estimated_cost > 0 ? `≈ ${formatMoney(summary.estimated_cost)}` : ''}
            {summary.items_without_cost > 0 ? ` · ${summary.items_without_cost} sin costo` : ''}
          </small>
        </article>
      </div>

      <div className="shortages-bar">
        <label>
          Cubrir además las ventas de{' '}
          <select className="filter-select" value={coverDays} onChange={e => setCoverDays(Number(e.target.value))}>
            <option value={7}>7 días</option>
            <option value={14}>14 días</option>
            <option value={30}>30 días</option>
          </select>
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={lines.length === 0 || saving}
          onClick={() => void markOrdered()}
        >
          {saving ? <><ActionSpinner /> Registrando…</> : `Registrar pedido · no suma stock (${lines.length})`}
        </button>
      </div>
      <p className="shortages-note">
        «Registrar pedido» solo anota lo que pediste al proveedor: <strong>no sube el stock</strong>. Este sube cuando recibes la mercancía
        en Proveedores → Compras. Lo ya pedido se descuenta de lo recomendado.
      </p>

      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr>
              <th aria-label="Elegir" />
              <th>Producto</th>
              <th>Se debe</th>
              <th>En negativo desde</th>
              <th>Tendencia</th>
              <th>Ya pedido</th>
              <th>Pedir</th>
              <th>Proveedor</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => {
              const attrs = formatAttributes(item.attributes);
              return (
                <tr key={item.variant_id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Incluir ${item.product_name} en el pedido`}
                      checked={selected.has(item.variant_id)}
                      onChange={() => toggle(item.variant_id)}
                    />
                  </td>
                  <td>
                    <strong>{item.product_name}</strong>
                    {attrs && <small className="shortages-sub"> · {attrs}</small>}
                    <small className="shortages-sub">{item.category_name}</small>
                  </td>
                  <td><strong className="shortages-owed">{item.owed.toLocaleString('es-CO')} u</strong></td>
                  <td>{sinceLabel(daysSince(item.negative_since))}</td>
                  <td>
                    <span className={`shortages-trend shortages-trend--${item.trend}`}>{TREND_LABELS[item.trend]}</span>
                    <small className="shortages-sub">{item.sold_7d} esta semana · {item.sold_prev_7d} la anterior</small>
                  </td>
                  <td>
                    {item.on_order > 0
                      ? <>{item.on_order.toLocaleString('es-CO')} u<small className="shortages-sub">pedido #{item.order_list_ids.join(', #')}</small></>
                      : '—'}
                  </td>
                  <td>
                    <input
                      className="shortages-qty"
                      type="number"
                      min={0}
                      max={100000}
                      aria-label={`Cantidad a pedir de ${item.product_name}`}
                      value={quantities[item.variant_id] ?? item.recommended}
                      onChange={e => setQuantities(prev => ({ ...prev, [item.variant_id]: Number(e.target.value) }))}
                    />
                  </td>
                  <td>{item.supplier_name ?? <small className="shortages-sub">Sin proveedor</small>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {upcoming}
    </section>
  );
};
