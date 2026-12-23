import React from 'react';
import { formatMoney } from '../../utils/format';
import {
  STATE_LABEL, describeStock, emptyMessage, formatQuantity, rowState, visibleVariants, classifyStock,
  type InventoryRow, type StockFilterValue,
} from '../../utils/inventoryView';
import { countLabel } from './StockSummaryCards';
import { EmptyState } from '../ui/EmptyState';
import './MobileInventoryList.css';

const STATE_CLASS = { out_of_stock: 'out', low: 'low', ok: 'ok' } as const;

const FILTER_NAME: Record<'low' | 'out_of_stock', string> = { low: 'Stock bajo', out_of_stock: 'Agotados' };

interface Props {
  rows: InventoryRow[];
  /** Cuántos productos hay en total con el filtro y la búsqueda de ahora (la tarjeta dice lo mismo). */
  total: number;
  filter: StockFilterValue;
  searching: boolean;
  expandedId: number | null;
  onToggle: (id: number) => void;
  onClearFilter: () => void;
}

/** La lista del vendedor: una fila por producto, sin «Variante única», mínimos, SKU ni códigos. */
export const MobileInventoryList: React.FC<Props> = ({
  rows, total, filter, searching, expandedId, onToggle, onClearFilter,
}) => {
  const filtering = filter === 'low' || filter === 'out_of_stock';
  return (
    <div className="mi-list">
      {filtering && (
        <div className="mi-filterbar" role="status">
          <span>
            <strong>{FILTER_NAME[filter]}</strong>{`: ${total} ${countLabel(total, 'productos')}`}
          </span>
          <button type="button" className="btn btn-ghost mi-clear" onClick={onClearFilter}>Quitar filtro</button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="mi-empty">
          <EmptyState icon="📦" role="status" {...emptyMessage(filter, searching)} />
          {filtering && (
            <button type="button" className="btn btn-ghost mi-clear" onClick={onClearFilter}>Quitar filtro</button>
          )}
        </div>
      ) : (
        <ul className="mi-rows">
          {rows.map(row => <ProductRow key={row.id} row={row} filter={filter} open={expandedId === row.id} onToggle={onToggle} />)}
        </ul>
      )}
    </div>
  );
};

const ProductRow: React.FC<{
  row: InventoryRow; filter: StockFilterValue; open: boolean; onToggle: (id: number) => void;
}> = ({ row, filter, open, onToggle }) => {
  const state = rowState(row);
  const text = describeStock(row);
  const variants = row.variants.length > 1;
  const body = (
    <>
      <div className="mi-head">
        <strong className="mi-name">{row.name}</strong>
        <span className={`mi-chip mi-chip--${STATE_CLASS[state]}`}>{STATE_LABEL[state]}</span>
      </div>
      <div className="mi-meta">
        <span className="mi-stock">{text.main}</span>
        <span className="mi-price">{formatMoney(row.price)}</span>
      </div>
      {text.boxes && <span className="mi-boxes">{text.boxes}</span>}
      {variants && <span className="mi-more">{open ? 'Ocultar opciones' : `Ver ${row.variants.length} opciones`}</span>}
    </>
  );
  return (
    <li className={`mi-row mi-row--${STATE_CLASS[state]}`}>
      {variants ? (
        <button type="button" className="mi-body mi-body--button" aria-expanded={open} onClick={() => onToggle(row.id)}>
          {body}
        </button>
      ) : (
        <div className="mi-body">{body}</div>
      )}
      {variants && open && (
        <ul className="mi-variants">
          {visibleVariants(row, filter).map(variant => {
            const variantState = classifyStock(variant.stock, variant.min);
            return (
              <li key={variant.id} className="mi-variant">
                <strong>{variant.title}</strong>
                <span className={`mi-chip mi-chip--${STATE_CLASS[variantState]}`}>{STATE_LABEL[variantState]}</span>
                <span>{formatQuantity(Math.max(0, variant.stock))} {variant.stock === 1 ? 'unidad' : 'unidades'}</span>
                <span className="mi-price">{formatMoney(variant.price)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
};
