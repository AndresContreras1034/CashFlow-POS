import React from 'react';
import type { InventoryValueDto } from '../../types';
import { formatMoney } from '../../utils/format';
import './StockSummaryCards.css';

export type StockCardFilter = 'low' | 'out_of_stock';

interface StockSummaryCardsProps {
  value: InventoryValueDto | null;
  lowCount: number;
  outCount: number;
  showFinancialValues?: boolean;
  /** Con esto las tarjetas «Stock bajo» y «Agotados» se pueden pulsar. */
  onSelect?: (filter: StockCardFilter) => void;
  /** Tarjeta activa (la que filtra la lista ahora). */
  active?: '' | 'ok' | StockCardFilter;
  /** Lo que se cuenta: en el celular son productos; en el PC, variantes. */
  unit?: 'productos' | 'variantes';
}

export const StockSummaryCards: React.FC<StockSummaryCardsProps> = ({
  value,
  lowCount,
  outCount,
  showFinancialValues = true,
  onSelect,
  active = '',
  unit = 'variantes',
}) => {
  const dash = '—';

  return (
    <div className="stock-summary">
      {showFinancialValues && (
        <>
          <div className="stock-card stock-card--primary">
            <span className="stock-card-label">Valor del inventario</span>
            <span className="stock-card-value">
              {value ? formatMoney(value.value_at_cost) : dash}
            </span>
            <span className="stock-card-sub">a costo</span>
            {value && value.variants_without_cost > 0 && (
              <span className="stock-card-warn">
                ⚠ {value.variants_without_cost} variante
                {value.variants_without_cost !== 1 ? 's' : ''} sin costo (no incluida
                {value.variants_without_cost !== 1 ? 's' : ''})
              </span>
            )}
          </div>

          <div className="stock-card">
            <span className="stock-card-label">Valor potencial de venta</span>
            <span className="stock-card-value">
              {value ? formatMoney(value.potential_sale_value) : dash}
            </span>
            <span className="stock-card-sub">
              {value ? `${value.variants_valued} variantes valoradas` : ' '}
            </span>
            {value && value.negative_stock_variants > 0 && (
              <span className="stock-card-warn">
                {value.negative_stock_variants} con stock negativo (aportan $0)
              </span>
            )}
          </div>
        </>
      )}

      <StockCountCard label="Stock bajo" count={lowCount} unit={unit} filter="low" active={active} onSelect={onSelect} />
      <StockCountCard label="Agotados" count={outCount} unit={unit} filter="out_of_stock" active={active} onSelect={onSelect} />
    </div>
  );
};

/** Un solo producto/variante se escribe en singular: «1 producto», «3 productos». */
export const countLabel = (count: number, unit: 'productos' | 'variantes'): string =>
  count === 1 ? unit.slice(0, -1) : unit;

function StockCountCard({ label, count, unit, filter, active, onSelect }: {
  label: string;
  count: number;
  unit: 'productos' | 'variantes';
  filter: StockCardFilter;
  active: StockCardFilterOrNone;
  onSelect?: (filter: StockCardFilter) => void;
}) {
  const body = (
    <>
      <span className="stock-card-label">{label}</span>
      <span className="stock-card-value">{count}</span>
      <span className="stock-card-sub">{countLabel(count, unit)}</span>
      {onSelect && (
        <span className="stock-card-hint">{active === filter ? 'Viendo la lista' : 'Toca para ver cuáles'}</span>
      )}
    </>
  );
  if (!onSelect) return <div className="stock-card">{body}</div>;
  const isActive = active === filter;
  return (
    <button
      type="button"
      className={`stock-card stock-card--button stock-card--${filter}${isActive ? ' stock-card--active' : ''}`}
      aria-pressed={isActive}
      aria-label={`${label}: ${count} ${countLabel(count, unit)}. ${isActive ? 'Quitar filtro' : 'Ver cuáles son'}`}
      onClick={() => onSelect(filter)}
    >
      {body}
    </button>
  );
}

type StockCardFilterOrNone = '' | 'ok' | StockCardFilter;
