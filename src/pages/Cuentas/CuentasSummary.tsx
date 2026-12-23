import React from 'react';
import { formatMoney } from '../../utils/format';
import type { CuentasTab } from '../../utils/cuentas';

/** Totales ya calculados por el backend / utils (esta pieza solo los muestra). */
export interface CuentasTotals {
  /** Lo que los clientes le deben al negocio (fiados con saldo). */
  receivable: number;
  receivableOverdue: number;
  receivableOverdueCount: number;
  /** Lo que el negocio debe (deudas activas). */
  payable: number;
  payableOverdue: number;
  payableOverdueCount: number;
}

interface Props {
  totals: CuentasTotals | null;
  error: string | null;
  loading: boolean;
  activeTab: CuentasTab;
  onSelect: (tab: CuentasTab) => void;
  onRetry: () => void;
}

const dash = '—';

/**
 * Dos totales SIN mezclar el sentido del dinero: «Me deben» (verde, entra) y
 * «Debo» (ámbar, sale). Cada tarjeta lleva su vencido en rojo y abre su pestaña.
 */
export const CuentasSummary: React.FC<Props> = ({ totals, error, loading, activeTab, onSelect, onRetry }) => {
  const card = (
    tab: CuentasTab,
    label: string,
    sub: string,
    value: number | undefined,
    overdue: number | undefined,
    overdueCount: number | undefined,
  ) => {
    const hasOverdue = (overdueCount ?? 0) > 0;
    return (
      <button
        type="button"
        className={`cuentas-card cuentas-card--${tab}${activeTab === tab ? ' cuentas-card--active' : ''}`}
        aria-pressed={activeTab === tab}
        onClick={() => onSelect(tab)}
      >
        <span className="cuentas-card-label">{label}</span>
        <span className="cuentas-card-value tabular">{value === undefined ? dash : formatMoney(value)}</span>
        <span className="cuentas-card-sub">{sub}</span>
        <span className={`cuentas-card-overdue${hasOverdue ? ' cuentas-card-overdue--danger' : ''}`}>
          {overdue === undefined
            ? dash
            : hasOverdue
              ? `Vencido ${formatMoney(overdue)} · ${overdueCount}`
              : 'Nada vencido'}
        </span>
      </button>
    );
  };

  return (
    <section className="cuentas-summary" aria-label="Resumen de cuentas" aria-busy={loading}>
      {card('cobrar', 'Me deben', 'Fiados de clientes con saldo', totals?.receivable, totals?.receivableOverdue, totals?.receivableOverdueCount)}
      {card('pagar', 'Debo', 'Deudas del negocio por pagar', totals?.payable, totals?.payableOverdue, totals?.payableOverdueCount)}
      {error && (
        <div className="cuentas-summary-error" role="alert">
          <span>No se pudo calcular el resumen: {error}</span>
          <button type="button" className="btn btn-primary" onClick={onRetry}>Reintentar</button>
        </div>
      )}
    </section>
  );
};
