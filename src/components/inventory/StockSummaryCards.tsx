import React from 'react';
import type { InventoryValueDto } from '../../types';
import { formatMoney } from '../../utils/format';
import { pesosInWords } from '../../utils/moneyWords';
import './StockSummaryCards.css';

interface StockSummaryCardsProps {
  value: InventoryValueDto | null;
  lowCount: number;
  outCount: number;
  selected: '' | 'ok' | 'low' | 'out_of_stock';
  onSelect: (filter: '' | 'low' | 'out_of_stock') => void;
}

export const StockSummaryCards: React.FC<StockSummaryCardsProps> = ({
  value,
  lowCount,
  outCount,
  selected,
  onSelect,
}) => {
  const dash = '—';

  return (
    <div className="stock-summary">
      <div className="stock-card stock-card--primary">
        <span className="stock-card-label">Valor del inventario</span>
        <span className="stock-card-value">
          {value ? formatMoney(value.value_at_cost) : dash}
          {value && <small> {pesosInWords(value.value_at_cost)}</small>}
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
          {value && <small> {pesosInWords(value.potential_sale_value)}</small>}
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

      {([
        { key: 'low', label: 'Bajo el mínimo', count: lowCount, tone: 'low' },
        { key: 'out_of_stock', label: 'Agotados', count: outCount, tone: 'out' },
      ] as const).map(card => (
        <button
          type="button"
          key={card.key}
          className={`stock-card stock-card--action ${card.count > 0 ? `stock-card--${card.tone}` : ''}`}
          aria-pressed={selected === card.key}
          onClick={() => onSelect(selected === card.key ? '' : card.key)}
        >
          <span className="stock-card-label">{card.label}</span>
          <span className="stock-card-value">{card.count}</span>
          <span className="stock-card-sub">
            {selected === card.key ? 'Mostrando · toca para quitar' : 'Toca para verlos'}
          </span>
        </button>
      ))}
    </div>
  );
};
