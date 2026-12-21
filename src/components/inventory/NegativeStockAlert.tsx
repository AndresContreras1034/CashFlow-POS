import React from 'react';
import type { LowStockItemDto } from '../../types';
import { summarizeNegativeStock } from '../../utils/negativeStock';
import './NegativeStockAlert.css';

interface Props {
  items: LowStockItemDto[];
  /** Filtra la lista de productos por agotados (donde aparecen estos). */
  onShow: () => void;
}

/**
 * Aviso visible cuando hay productos con stock negativo: las jornadas del celular
 * pueden vender sin existencias, y el administrador necesita enterarse para
 * corregir el inventario (compra sin cargar, conteo pendiente, etc.).
 */
export const NegativeStockAlert: React.FC<Props> = ({ items, onShow }) => {
  const summary = summarizeNegativeStock(items);
  if (!summary) return null;

  return (
    <div className="negative-stock-alert" role="alert">
      <div>
        <strong>
          {summary.count} producto{summary.count === 1 ? '' : 's'} con stock negativo
        </strong>
        <span className="negative-stock-detail">
          {' '}
          — se vendió más de lo que había registrado. Revisa si falta cargar una compra o haz un conteo.
        </span>
        <ul>
          {summary.names.map(name => (
            <li key={name}>{name}</li>
          ))}
          {summary.more > 0 && <li>y {summary.more} más</li>}
        </ul>
      </div>
      <button type="button" className="btn btn-ghost" onClick={onShow}>
        Ver agotados
      </button>
    </div>
  );
};
