import { useEffect, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { ActionButton } from '../../components/ui/ActionButton';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { useSettings } from '../../context/AppContext';
import { saveReportCsv } from '../../services/reports.service';
import { sellerReturnsSummary } from '../../services/sellerReports.service';
import type { ReturnsSummary, ReturnsSummaryRow } from '../../types/sellerReports';
import type { ActionResult } from '../../hooks/useAction';
import { errorMessage } from '../../utils/audit';
import { todayInTimeZone } from '../../utils/debts';
import { fileName } from '../../utils/fileNames';
import { formatMoney } from '../../utils/format';
import { sellerReasonLabel } from '../../utils/returns';
import { summaryToCsv } from '../../utils/sellerReports';
import './SellerReports.css';

type Dimension = 'by_worker' | 'by_product' | 'by_reason';

const SECTIONS: { key: Dimension; title: string; column: string }[] = [
  { key: 'by_worker', title: 'Por trabajador', column: 'Trabajador' },
  { key: 'by_product', title: 'Por producto', column: 'Producto' },
  { key: 'by_reason', title: 'Por motivo', column: 'Motivo' },
];

const labelOf = (dimension: Dimension, row: ReturnsSummaryRow): string =>
  dimension === 'by_reason' ? (sellerReasonLabel(row.key) || row.label) : row.label;

/** Informe de devoluciones que declaran los vendedores: pendientes de validar frente a validadas. */
export function ReturnsSummaryPanel() {
  const { settings } = useSettings();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState({ from: '', to: '' });
  const [data, setData] = useState<ReturnsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const invalid = !!from && !!to && from > to;

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    sellerReturnsSummary({ date_from: applied.from || undefined, date_to: applied.to || undefined })
      .then(result => { if (id === request.current) setData(result); })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [applied]);

  /** Lanza si falla: el ActionButton muestra el motivo junto al botón (y suena). */
  const exportCsv = async (section: (typeof SECTIONS)[number]): Promise<ActionResult> => {
    if (!data) return { message: 'No hay datos para exportar', silent: true };
    const path = await save({
      defaultPath: fileName('Devoluciones-vendedores', todayInTimeZone(settings.timezone), 'csv', section.key),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (!path) return { message: 'Guardado cancelado', silent: true };
    await saveReportCsv(path, summaryToCsv(section.column, data[section.key], row => labelOf(section.key, row)));
    return 'CSV guardado.';
  };

  const total = data?.total;
  return (
    <section aria-label="Informe de devoluciones de vendedores">
      {error && <div className="returns-error" role="alert">{error}</div>}
      <form className="returns-filters" onSubmit={e => { e.preventDefault(); if (!invalid) { setApplied({ from, to }); } }}>
        <div className="returns-field">
          <label htmlFor="rs-from">Desde</label>
          <input id="rs-from" type="date" className="form-input" value={from} onChange={e => setFrom(e.target.value)} />
        </div>
        <div className="returns-field">
          <label htmlFor="rs-to">Hasta</label>
          <input id="rs-to" type="date" className="form-input" value={to} onChange={e => setTo(e.target.value)} />
        </div>
        <div className="returns-filter-actions">
          <button type="submit" className="btn btn-primary" disabled={invalid}>Filtrar</button>
          <button type="button" className="btn" onClick={() => { setFrom(''); setTo(''); setApplied({ from: '', to: '' }); }}>Limpiar</button>
        </div>
        {invalid && <span className="returns-error-inline">La fecha inicial no puede ser posterior a la final.</span>}
      </form>

      {loading && !data ? (
        <Skeleton rows={5} label="Cargando informe…" />
      ) : !total || total.reports === 0 ? (
        <EmptyState icon="📊" title="Sin devoluciones declaradas en este periodo"
          text="Cuando los vendedores declaren devoluciones desde el celular, aquí verás cuánto se declaró, cuánto falta validar y cuánto volvió al inventario." />
      ) : (
        <>
          <div className="returns-summary-cards">
            <div className="returns-summary-card"><span>Informes</span><strong>{total.reports}</strong></div>
            <div className="returns-summary-card"><span>Unidades declaradas</span><strong>{total.declared_units}</strong><span>{formatMoney(total.declared_value)}</span></div>
            <div className={`returns-summary-card ${total.pending_units > 0 ? 'returns-summary-card--warn' : ''}`}>
              <span>Por validar</span><strong>{total.pending_units}</strong><span>{formatMoney(total.pending_value)}</span>
            </div>
            <div className="returns-summary-card"><span>Aceptadas (al inventario)</span><strong>{total.accepted_units}</strong><span>{formatMoney(total.accepted_value)}</span></div>
            <div className="returns-summary-card"><span>Rechazadas o recortadas</span><strong>{total.rejected_units}</strong></div>
          </div>
          {total.unmapped_units > 0 && (
            <p className="returns-muted">
              {total.unmapped_units} unidades son de productos sin equivalencia en el inventario: no suman valor.
              El valor usa el precio de venta actual.
            </p>
          )}
          {SECTIONS.map(section => (
            <div className="returns-card" key={section.key} style={{ marginBottom: 'var(--space-4)' }}>
              <div className="seller-reports-actions" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ fontSize: 'var(--text-md)' }}>{section.title}</h2>
                <ActionButton className="btn" pendingLabel="Exportando…" errorPrefix="No se pudo guardar el CSV" action={() => exportCsv(section)}>Exportar CSV</ActionButton>
              </div>
              <table className="returns-table">
                <thead>
                  <tr>
                    <th>{section.column}</th><th className="num">Informes</th><th className="num">Declaradas</th>
                    <th className="num">Por validar</th><th className="num">Aceptadas</th><th className="num">Rechazadas</th>
                    <th className="num">Valor declarado</th><th className="num">Valor aceptado</th>
                  </tr>
                </thead>
                <tbody>
                  {data[section.key].map(row => (
                    <tr key={row.key}>
                      <td>{labelOf(section.key, row)}</td>
                      <td className="num">{row.reports}</td>
                      <td className="num">{row.declared_units}</td>
                      <td className="num">{row.pending_units}</td>
                      <td className="num">{row.accepted_units}</td>
                      <td className="num">{row.rejected_units}</td>
                      <td className="num">{formatMoney(row.declared_value)}</td>
                      <td className="num">{formatMoney(row.accepted_value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
