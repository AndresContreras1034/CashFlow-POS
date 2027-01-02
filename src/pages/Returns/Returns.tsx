import { useCallback, useEffect, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { useSettings } from '../../context/AppContext';
import { saveReportCsv } from '../../services/reports.service';
import { savePurchasePdf } from '../../services/purchases.service';
import {
  listDeliverersForReturns,
  listRoutesForReturns,
  listSaleReturns,
} from '../../services/returns.service';
import type {
  OptionsResult,
  ReturnFilter,
  ReturnListResponse,
  ReturnReason,
  ReturnStatus,
} from '../../types/returns';
import { errorMessage } from '../../utils/audit';
import { todayInTimeZone } from '../../utils/debts';
import { fileName } from '../../utils/fileNames';
import { formatMoney } from '../../utils/format';
import {
  REASON_CODES,
  REASON_LABELS,
  STATUS_LABELS,
  deliveryLabel,
  registeredOnNote,
  returnsToCsv,
} from '../../utils/returns';
import { countPendingSellerReturnReports } from '../../services/sellerReports.service';
import { NewReturnModal } from './NewReturnModal';
import { SellerReportsPanel } from './SellerReportsPanel';
import { ReturnsSummaryPanel } from './ReturnsSummaryPanel';
import { ReturnDetailModal } from './ReturnDetailModal';
import './Returns.css';
import { useLocation } from 'react-router-dom';
import { ActionSpinner } from '../../components/ui/ActionButton';
import { playSound } from '../../utils/sound';

const PAGE_SIZE = 20;
const EXPORT_PAGE_SIZE = 100;
const EXPORT_MAX_PAGES = 50;
const EMPTY_OPTIONS: OptionsResult = { options: [], notice: null };

interface Applied {
  dateFrom: string;
  dateTo: string;
  routeId: string;
  delivererId: string;
  reason: '' | ReturnReason;
  status: '' | ReturnStatus;
}

const EMPTY_FILTER: Applied = {
  dateFrom: '', dateTo: '', routeId: '', delivererId: '', reason: '', status: '',
};

const toFilter = (applied: Applied): ReturnFilter => ({
  date_from: applied.dateFrom || undefined,
  date_to: applied.dateTo || undefined,
  route_id: applied.routeId ? Number(applied.routeId) : undefined,
  deliverer_id: applied.delivererId ? Number(applied.delivererId) : undefined,
  reason_code: applied.reason || undefined,
  status: applied.status || undefined,
});

export default function Returns() {
  const { settings } = useSettings();
  const [draft, setDraft] = useState<Applied>(EMPTY_FILTER);
  const [applied, setApplied] = useState<Applied>(EMPTY_FILTER);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ReturnListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [refundNote, setRefundNote] = useState<string | null>(null);
  const [routes, setRoutes] = useState<OptionsResult>(EMPTY_OPTIONS);
  const [deliverers, setDeliverers] = useState<OptionsResult>(EMPTY_OPTIONS);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef(0);
  const [tab, setTab] = useState<'devoluciones' | 'informes' | 'resumen'>('devoluciones');
  // «Por hacer» enlaza con `?seccion=informes`: abre directo lo que hay que validar.
  const location = useLocation();
  useEffect(() => {
    if (new URLSearchParams(location.search).get('seccion') === 'informes') setTab('informes');
  }, [location.search, location.key]);
  // `null` = no se pudo contar: se muestra «?», no se oculta como si no hubiera nada.
  const [pendingReports, setPendingReports] = useState<number | null>(0);

  useEffect(() => {
    listRoutesForReturns().then(setRoutes).catch(cause => setError(errorMessage(cause)));
    listDeliverersForReturns().then(setDeliverers).catch(cause => setError(errorMessage(cause)));
  }, []);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    listSaleReturns({ ...toFilter(applied), page, page_size: PAGE_SIZE })
      .then(response => { if (id === request.current) setResult(response); })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [applied, page, reload]);

  const refresh = useCallback(() => setReload(value => value + 1), []);

  useEffect(() => {
    countPendingSellerReturnReports().then(setPendingReports).catch(() => setPendingReports(null));
  }, []);

  const tabsBar = (
    <div className="returns-tabs" role="tablist" aria-label="Secciones de devoluciones">
      <button type="button" role="tab" className="returns-tab" aria-selected={tab === 'devoluciones'}
        onClick={() => setTab('devoluciones')}>Devoluciones</button>
      <button type="button" role="tab" className="returns-tab" aria-selected={tab === 'informes'}
        onClick={() => setTab('informes')}>
        Devoluciones por validar
        {pendingReports === null && (
          <span className="returns-tab-count" aria-label="No se pudo contar cuántas faltan por validar" title="No se pudo contar cuántas faltan por validar">?</span>
        )}
        {pendingReports !== null && pendingReports > 0 && (
          <span className="returns-tab-count" aria-label={`${pendingReports} por validar`}>{pendingReports}</span>
        )}
      </button>
      <button type="button" role="tab" className="returns-tab" aria-selected={tab === 'resumen'}
        onClick={() => setTab('resumen')}>Informe de vendedores</button>
    </div>
  );

  const rangeInvalid = !!draft.dateFrom && !!draft.dateTo && draft.dateFrom > draft.dateTo;

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    if (rangeInvalid) return;
    setPage(1);
    setApplied(draft);
  };

  const clear = () => {
    setDraft(EMPTY_FILTER);
    setApplied(EMPTY_FILTER);
    setPage(1);
  };

  const rangeLabel = (): string => {
    const { dateFrom, dateTo } = applied;
    if (dateFrom && dateTo) return `Del ${dateFrom} al ${dateTo}`;
    if (dateFrom) return `Desde ${dateFrom}`;
    if (dateTo) return `Hasta ${dateTo}`;
    return 'Todas las fechas';
  };

  /** Trae TODAS las filas del filtro actual (no solo la página visible). */
  const fetchAll = async () => {
    const rows = [];
    let totals = result?.totals ?? { count: 0, units: 0, value: 0, tax: 0 };
    for (let current = 1; current <= EXPORT_MAX_PAGES; current += 1) {
      const response = await listSaleReturns({
        ...toFilter(applied), page: current, page_size: EXPORT_PAGE_SIZE,
      });
      rows.push(...response.data);
      totals = response.totals;
      if (current >= response.total_pages) return { rows, totals, truncated: false };
    }
    return { rows, totals, truncated: true };
  };

  const exportFile = async (kind: 'csv' | 'pdf') => {
    setExporting(kind);
    setError(null);
    setNotice(null);
    try {
      const { rows, totals, truncated } = await fetchAll();
      const day = todayInTimeZone(settings.timezone);
      const path = await save({
        defaultPath: fileName('Devoluciones', day, kind),
        filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
      });
      if (!path) return;
      if (kind === 'csv') {
        await saveReportCsv(path, returnsToCsv(rows, settings.currency_decimals));
      } else {
        const { createReturnsPdf } = await import('../../utils/returnsPdf');
        const bytes = new Uint8Array(
          createReturnsPdf(rows, totals, rangeLabel(), settings.business_name).output('arraybuffer'),
        );
        await savePurchasePdf(/\.pdf$/i.test(path) ? path : `${path}.pdf`, Array.from(bytes));
      }
      setNotice(
        truncated
          ? `Archivo guardado con las primeras ${rows.length} devoluciones; afina los filtros para el resto.`
          : `${kind.toUpperCase()} guardado.`,
      );
      playSound('success');
    } catch (cause) {
      setError(`No se pudo guardar el ${kind.toUpperCase()}: ${errorMessage(cause)}`);
      playSound('error');
    } finally {
      setExporting(null);
    }
  };

  const hasFilters = JSON.stringify(applied) !== JSON.stringify(EMPTY_FILTER);
  const totals = result?.totals;

  if (tab === 'resumen') {
    return (
      <div className="returns-page">
        <header className="returns-header"><h1>Devoluciones</h1></header>
        {tabsBar}
        <ReturnsSummaryPanel />
      </div>
    );
  }

  if (tab === 'informes') {
    return (
      <div className="returns-page">
        <header className="returns-header"><h1>Devoluciones</h1></header>
        {tabsBar}
        <SellerReportsPanel onPendingChange={setPendingReports} onReturnCreated={refresh} />
      </div>
    );
  }

  return (
    <div className="returns-page">
      {refundNote && (
        <div className="returns-suggestion" role="alert">
          <strong>{refundNote}</strong>
          <button type="button" className="btn" onClick={() => setRefundNote(null)}>Entendido</button>
        </div>
      )}

      <header className="returns-header">
        <h1>Devoluciones</h1>
        <div className="returns-header-actions">
          <button type="button" className="btn" disabled={exporting !== null || !result?.total}
            onClick={() => void exportFile('csv')}>
            {exporting === 'csv' ? <><ActionSpinner /> Exportando…</> : 'Exportar CSV'}
          </button>
          <button type="button" className="btn" disabled={exporting !== null || !result?.total}
            onClick={() => void exportFile('pdf')}>
            {exporting === 'pdf' ? <><ActionSpinner /> Exportando…</> : 'Exportar PDF'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            Nueva devolución
          </button>
        </div>
      </header>

      {tabsBar}
      {error && <div className="returns-error" role="alert">{error}</div>}
      {notice && <div className="returns-ok" role="status">{notice}</div>}

      <form className="returns-filters" onSubmit={apply}>
        <div className="returns-field">
          <label htmlFor="rf-from">Desde</label>
          <input id="rf-from" type="date" className="form-input" value={draft.dateFrom}
            onChange={e => setDraft({ ...draft, dateFrom: e.target.value })} />
        </div>
        <div className="returns-field">
          <label htmlFor="rf-to">Hasta</label>
          <input id="rf-to" type="date" className="form-input" value={draft.dateTo}
            onChange={e => setDraft({ ...draft, dateTo: e.target.value })} />
        </div>
        <div className="returns-field">
          <label htmlFor="rf-route">Ruta</label>
          <select id="rf-route" className="form-input" value={draft.routeId}
            disabled={routes.options.length === 0}
            onChange={e => setDraft({ ...draft, routeId: e.target.value })}>
            <option value="">Todas</option>
            {routes.options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          {routes.notice && <span className="returns-muted">{routes.notice}</span>}
        </div>
        {deliverers.options.length > 0 && (
          <div className="returns-field">
            <label htmlFor="rf-deliverer">Entregador</label>
            <select id="rf-deliverer" className="form-input" value={draft.delivererId}
              disabled={deliverers.options.length === 0}
              onChange={e => setDraft({ ...draft, delivererId: e.target.value })}>
              <option value="">Todos</option>
              {deliverers.options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            {deliverers.notice && <span className="returns-muted">{deliverers.notice}</span>}
          </div>
        )}
        <div className="returns-field">
          <label htmlFor="rf-reason">Motivo</label>
          <select id="rf-reason" className="form-input" value={draft.reason}
            onChange={e => setDraft({ ...draft, reason: e.target.value as Applied['reason'] })}>
            <option value="">Todos</option>
            {REASON_CODES.map(code => <option key={code} value={code}>{REASON_LABELS[code]}</option>)}
          </select>
        </div>
        <div className="returns-field">
          <label htmlFor="rf-status">Estado</label>
          <select id="rf-status" className="form-input" value={draft.status}
            onChange={e => setDraft({ ...draft, status: e.target.value as Applied['status'] })}>
            <option value="">Todos</option>
            <option value="confirmed">{STATUS_LABELS.confirmed}</option>
            <option value="voided">{STATUS_LABELS.voided}</option>
          </select>
        </div>
        <div className="returns-filter-actions">
          <button type="submit" className="btn btn-primary" disabled={rangeInvalid}>Filtrar</button>
          <button type="button" className="btn" onClick={clear}>Limpiar</button>
        </div>
        {rangeInvalid && (
          <span className="returns-error-inline">La fecha inicial no puede ser posterior a la final.</span>
        )}
      </form>

      {totals && (
        <div className="returns-totals" aria-label="Totales de devoluciones confirmadas">
          <div><span>Devoluciones confirmadas</span><strong>{totals.count}</strong></div>
          <div><span>Unidades</span><strong>{totals.units}</strong></div>
          <div><span>Valor devuelto</span><strong>{formatMoney(totals.value)}</strong></div>
        </div>
      )}

      <div className="returns-card">
        {loading && !result ? (
          <Skeleton rows={6} label="Cargando devoluciones…" />
        ) : result && result.data.length === 0 ? (
          <EmptyState
            icon="↩️"
            title={hasFilters ? 'Ninguna devolución cumple esos filtros' : 'Aún no hay devoluciones'}
            text={hasFilters
              ? 'Prueba con otro rango de fechas o quita algún filtro.'
              : 'Cuando registres una devolución de una venta aparecerá aquí.'}
          />
        ) : (
          result && (
            <>
              <table className="returns-table returns-list">
                <thead>
                  <tr>
                    <th>N.º</th><th>Fecha</th><th>Venta</th><th>Cliente</th><th>Entregador</th>
                    <th>Motivo</th><th>Estado</th><th className="num">Unid.</th><th className="num">Valor</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.map(row => (
                    <tr key={row.id} className="returns-row" tabIndex={0}
                      onClick={() => setOpenId(row.id)}
                      onKeyDown={e => { if (e.key === 'Enter') setOpenId(row.id); }}>
                      <td>#{row.id}</td>
                      <td>
                        {row.return_date}
                        {registeredOnNote(row.return_date, row.created_at, settings.timezone) && (
                          <small className="returns-registered"> · {registeredOnNote(row.return_date, row.created_at, settings.timezone)}</small>
                        )}
                      </td>
                      <td>#{row.sale_id}</td>
                      <td>{row.customer_name ?? 'Consumidor final'}</td>
                      <td>{deliveryLabel(row)}</td>
                      <td>{REASON_LABELS[row.reason_code]}</td>
                      <td>
                        <span className={`returns-status returns-status--${row.status}`}>
                          {STATUS_LABELS[row.status]}
                        </span>
                      </td>
                      <td className="num">{row.total_units}</td>
                      <td className="num">{formatMoney(row.total_value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="returns-pagination">
                <button type="button" className="btn" disabled={page <= 1 || loading}
                  onClick={() => setPage(page - 1)}>Anterior</button>
                <span>Página {result.page} de {Math.max(result.total_pages, 1)} · {result.total} en total</span>
                <button type="button" className="btn" disabled={page >= result.total_pages || loading}
                  onClick={() => setPage(page + 1)}>Siguiente</button>
              </div>
            </>
          )
        )}
      </div>

      {creating && (
        <NewReturnModal
          onClose={() => setCreating(false)}
          onCreated={(created, exchangeNote) => {
            setCreating(false);
            const off = created?.credit_applied ?? 0;
            // Venta fiada: entregar todo en efectivo además de bajar la deuda sería pagar dos veces.
            setRefundNote(exchangeNote ?? (created && off > 0
              ? `Venta fiada: se descontaron ${formatMoney(off)} de la deuda. Dinero a devolver al cliente: ${formatMoney(created.total_value - off)}.`
              : null));
            refresh();
          }}
        />
      )}
      {openId !== null && (
        <ReturnDetailModal id={openId} onClose={() => setOpenId(null)} onChanged={refresh} />
      )}
    </div>
  );
}
