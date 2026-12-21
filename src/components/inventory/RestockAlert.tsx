import React from 'react';
import type { LowStockItemDto } from '../../types';
import { summarizeNegativeStock } from '../../utils/negativeStock';
import { summarizeRestock } from '../../utils/restock';
import './RestockAlert.css';

interface Props {
  items: LowStockItemDto[];
  /** Falso cuando ya se está en la pestaña Faltantes. */
  showAction: boolean;
  onShow: () => void;
}

/**
 * Advertencia intermedia (ámbar) con todo lo que hay por reponer. Los negativos
 * se nombran: las jornadas del celular pueden vender sin existencias y el
 * administrador necesita enterarse.
 */
export const RestockAlert: React.FC<Props> = ({ items, showAction, onShow }) => {
  const summary = summarizeRestock(items);
  if (!summary) return null;
  const negative = summarizeNegativeStock(items, 3);
  const parts = [
    summary.negative > 0 ? `${summary.negative} en negativo` : null,
    summary.zero > 0 ? `${summary.zero} en cero` : null,
    summary.low > 0 ? `${summary.low} bajo el mínimo` : null,
  ].filter(Boolean);

  return (
    <div className="restock-alert" role="status">
      <span className="restock-alert-icon" aria-hidden="true">⚠</span>
      <div className="restock-alert-body">
        <strong>
          {summary.total === 1 ? 'Hay 1 producto por reponer' : `Hay ${summary.total} productos por reponer`}
        </strong>
        <span>{parts.join(' · ')}</span>
        {negative && (
          <span className="restock-alert-names">
            Vendido sin existencias: {negative.names.join(', ')}
            {negative.more > 0 ? ` y ${negative.more} más` : ''}
          </span>
        )}
      </div>
      {showAction && (
        <button type="button" className="btn btn-ghost" onClick={onShow}>
          Ver en Faltantes
        </button>
      )}
    </div>
  );
};
