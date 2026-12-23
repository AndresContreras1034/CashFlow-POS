import { useEffect, useMemo, useState } from 'react';
import { fileName } from '../../utils/fileNames';
import { useAction } from '../../hooks/useAction';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { save } from '@tauri-apps/plugin-dialog';
import type { PaymentMethod } from '../../types';
import type { WorkerProfile, WorkdayExport } from '../../types/workforce';
import { useSettings } from '../../context/AppContext';
import { listRouteStores, loadWorkdayDay } from '../../services/fieldTeam.service';
import { savePurchasePdf } from '../../services/purchases.service';
import { errorMessage } from '../../utils/audit';
import { dailyTotals } from '../../utils/dailySales';
import { withCustomerData } from '../../utils/invoiceCustomers';
import { formatMoney } from '../../utils/format';
import { UNSPECIFIED_PAYMENT_LABEL } from '../../utils/salePayments';
import { getWorkerRouteColor } from '../../utils/routes';
import { clockTime, mergeByWorker, consolidate, formatDuration, formatPercent } from '../../utils/workday';
import {
  collectWorkdayInvoices, type WorkdayInvoice,
} from '../../utils/workdayInvoices';
import { summarizeShift, type AssignedStore } from '../../utils/shiftSummary';
import type { SyncState } from '../../utils/workdaySync';
import { WorkdayRouteSummary } from './WorkdayRouteSummary';
import { WorkdayCashCard } from './WorkdayCashCard';
import { listWorkdayCash } from '../../services/workdayImport.service';
import type { WorkdayCashRow } from '../../utils/workdayCash';
import './DailySales.css';

const METHODS: { id: PaymentMethod; label: string; color: string }[] = [
  { id: 'cash', label: 'Efectivo', color: '#2a78d6' },
  { id: 'transfer', label: 'Transferencia', color: '#1baf7a' },
  { id: 'card', label: 'Tarjeta', color: '#eda100' },
];
const REASONS: Record<string, string> = {
  closed: 'Local cerrado',
  has_stock: 'Todavía tenía inventario',
  price: 'Le pareció caro',
  owner_absent: 'No estaba el dueño',
  other: 'Otro motivo',
  unknown: 'Sin motivo anotado',
};
const INVOICE_PREVIEW = 6;

const atNoon = (date: string) => new Date(`${date}T12:00:00Z`);
const weekday = (date: string) => new Intl.DateTimeFormat('es-CO', { weekday: 'short', timeZone: 'UTC' }).format(atNoon(date));
const longDate = (date: string) => {
  const text = new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(atNoon(date));
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
/** Los importes vienen en centésimas, igual que en formatMoney. */
const compactMoney = (minor: number) => {
  const value = minor / 100;
  return value >= 1_000_000
    ? `$${(value / 1_000_000).toLocaleString('es-CO', { maximumFractionDigits: 1 })} M`
    : `$${Math.round(value / 1_000)} mil`;
};

export interface SalesView { date: string | null; workerId: string | null }

interface Props {
  workers: WorkerProfile[];
  workdays: WorkdayExport[];
  state: SyncState;
  view: SalesView;
  onViewChange: (view: SalesView) => void;
  onGoToReception: () => void;
}

export function DailySales({ workers, workdays, state, view, onViewChange, onGoToReception }: Props) {
  const { settings } = useSettings();
  const [showAllInvoices, setShowAllInvoices] = useState(false);
  const pdfAct = useAction({ errorPrefix: 'No se pudo guardar el PDF' });
  const isSavingPdf = pdfAct.pending;

  const worker = workers.find(item => item.id === view.workerId) ?? null;
  const scope = useMemo(() => worker ? [worker] : workers, [worker, workers]);
  const days = useMemo(() => dailyTotals(scope, workdays, state), [scope, workdays, state]);
  const latest = [...days].reverse().find(day => day.workdays > 0)?.date ?? days[days.length - 1].date;
  const date = days.some(day => day.date === view.date) ? view.date! : latest;
  const day = days.find(item => item.date === date)!;
  const peak = Math.max(...days.map(item => item.total), 1);

  // El panel trae las jornadas resumidas; el detalle se pide al abrir cada día.
  const [detail, setDetail] = useState<{ date: string; workdays: WorkdayExport[] } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setDetailError(null);
    loadWorkdayDay(date).then(
      loaded => { if (current) setDetail({ date, workdays: loaded }); },
      cause => { if (current) setDetailError(`No se pudo leer el detalle del día: ${errorMessage(cause)}`); },
    );
    return () => { current = false; };
  }, [date, workdays]);
  const isLoadingDay = detail?.date !== date;

  // Caja del día (apertura, esperado, contado y diferencia) que el PC guardó al importar.
  const [cash, setCash] = useState<{ date: string; rows: WorkdayCashRow[] } | null>(null);
  const [cashError, setCashError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setCashError(null);
    listWorkdayCash(date, date).then(
      rows => { if (current) setCash({ date, rows }); },
      cause => { if (current) setCashError(`No se pudo leer la caja del día: ${errorMessage(cause)}`); },
    );
    return () => { current = false; };
  }, [date, workdays]);

  const dayWorkdays = useMemo(
    () => isLoadingDay ? [] : mergeByWorker(detail!.workdays.filter(item => scope.some(person => person.id === item.worker.id))),
    [detail, isLoadingDay, scope],
  );
  const totals = useMemo(() => consolidate(dayWorkdays), [dayWorkdays]);
  const cashRows = useMemo(
    () => cash?.date === date ? cash.rows.filter(row => scope.some(person => person.id === row.worker_id)) : [],
    [cash, date, scope],
  );
  const withoutCash = useMemo(
    () => cash?.date === date
      ? dayWorkdays.filter(item => !cashRows.some(row => row.worker_id === item.worker.id)).map(item => item.worker.name)
      : [],
    [cash, date, dayWorkdays, cashRows],
  );
  const invoices = useMemo(() => collectWorkdayInvoices(dayWorkdays), [dayWorkdays]);
  const selected = worker ? dayWorkdays[0] ?? null : null;
  const [stores, setStores] = useState<AssignedStore[]>([]);
  useEffect(() => {
    let current = true;
    // Sin las tiendas solo faltan la ruta cumplida y algunas ubicaciones.
    listRouteStores().then(loaded => { if (current) setStores(loaded); }, () => undefined);
    return () => { current = false; };
  }, []);
  const summary = useMemo(() => selected ? summarizeShift(selected, stores) : null, [selected, stores]);
  const topProducts = totals.topProducts.slice(0, 5);
  const reasons = Object.entries(totals.noSaleReasons).sort((a, b) => b[1] - a[1]);
  // «Pagado (sin método)» va como categoría propia: no es efectivo y no entra al cuadre de efectivo.
  const paid: { id: string; label: string; color: string; amount: number }[] = [
    ...METHODS.map(method => ({ ...method, amount: totals.byMethod[method.id] })),
    { id: 'undeclared', label: UNSPECIFIED_PAYMENT_LABEL, color: '#98a2b3', amount: totals.undeclared },
  ].filter(method => method.amount > 0);
  const paidTotal = paid.reduce((sum, method) => sum + method.amount, 0);

  const select = (next: Partial<SalesView>) => {
    setShowAllInvoices(false);
    pdfAct.reset();
    onViewChange({ date, workerId: worker?.id ?? null, ...next });
  };

  const customerName = ({ workday, sale }: WorkdayInvoice) =>
    workday.visits.find(visit => visit.id === sale.visit_id)?.customer_name
    ?? workday.customers_registered.find(customer => customer.key === sale.customer_key)?.name
    ?? 'Consumidor final';

  const downloadPdf = async (documents: WorkdayInvoice[], name: string) => {
    if (documents.length === 0 || isSavingPdf) return;
    await pdfAct.run(async () => {
      const { createWorkdayInvoicesPdf } = await import('../../utils/workdayInvoicePdf');
      documents = await withCustomerData(documents);
      const bytes = new Uint8Array(createWorkdayInvoicesPdf(documents, 'portrait', settings).output('arraybuffer'));
      if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) throw new Error('El PDF está vacío o supera el límite de 20 MB.');
      const path = await save({ defaultPath: name, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (!path) return { message: 'Guardado cancelado', silent: true };
      await savePurchasePdf(/\.pdf$/i.test(path) ? path : `${path}.pdf`, Array.from(bytes));
      return 'PDF guardado';
    });
  };

  return (
    <div className="sales">
      <div className="sales-people" role="group" aria-label="Filtrar por trabajador">
        <button type="button" aria-pressed={!worker} onClick={() => select({ workerId: null })}>Todo el equipo</button>
        {workers.map((person, index) => (
          <button type="button" key={person.id} aria-pressed={worker?.id === person.id} onClick={() => select({ workerId: person.id })}>
            <i style={{ backgroundColor: getWorkerRouteColor(person, index) }} />{person.name}
          </button>
        ))}
      </div>

      <section className="sales-card">
        <header>
          <div><h2>Ventas de los últimos 10 días</h2><p>Toca un día para ver su detalle.</p></div>
          {days.some(item => item.missing.length > 0) && <span className="sales-key"><i />Día incompleto: faltan jornadas</span>}
        </header>
        <div className="sales-chart">
          {days.map(item => {
            const description = `${longDate(item.date)}: ${item.workdays > 0 ? formatMoney(item.total) : 'sin datos'}${item.credit > 0 ? ` (fiado ${formatMoney(item.credit)})` : ''}${item.missing.length > 0 ? `, falta ${item.missing.map(person => person.name).join(' y ')}` : ''}`;
            return (
              <button
                type="button"
                key={item.date}
                className={`sales-bar ${item.date === date ? 'sales-bar--selected' : ''} ${item.missing.length > 0 ? 'sales-bar--partial' : ''}`}
                aria-pressed={item.date === date}
                aria-label={description}
                title={description}
                onClick={() => select({ date: item.date })}
              >
                <span className="sales-bar-value">{item.workdays > 0 ? compactMoney(item.total) : '—'}</span>
                <span className="sales-bar-track"><span style={{ height: `${(item.total / peak) * 100}%` }} /></span>
                <span className="sales-bar-day">{weekday(item.date)}<b>{shortDate(item.date)}</b></span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="sales-title">
        <h2>{longDate(date)}{worker ? ` · ${worker.name}` : ''}</h2>
        {day.missing.length > 0 && (
          <p className="sales-warning">
            Falta la jornada de {day.missing.map(person => person.name).join(' y ')}.
            <button type="button" onClick={onGoToReception}>Agregarla</button>
          </p>
        )}
      </div>

      {isLoadingDay ? (
        <div className="sales-card sales-empty">
          {detailError
            ? <p className="workers-form-error" role="alert">{detailError}</p>
            : <span role="status">Cargando el día…</span>}
        </div>
      ) : dayWorkdays.length === 0 ? (
        <div className="sales-card sales-empty">
          <strong>No hay jornadas de este día.</strong>
          <span>Elige otro día en la gráfica, o agrega el archivo cuando llegue.</span>
        </div>
      ) : (
        <>
          <div className="sales-kpis">
            <article className="sales-kpi--hero"><span>Vendido</span><strong>{formatMoney(totals.salesTotal)}</strong><small>{totals.salesCount} facturas · promedio {formatMoney(totals.avgTicket)}</small><small>Cobrado {formatMoney(totals.salesTotal - totals.creditTotal)} + Fiado {formatMoney(totals.creditTotal)}</small></article>
            <article><span>Visitas</span><strong>{totals.visits}</strong><small>{totals.invoicedVisits} compraron ({formatPercent(totals.conversion)})</small></article>
            <article><span>Clientes nuevos</span><strong>{totals.newCustomers}</strong><small>registrados en la calle</small></article>
          </div>

          {cashError
            ? <p className="workers-form-error" role="alert">{cashError}</p>
            : cash?.date === date && <WorkdayCashCard title="Caja del día" rows={cashRows} withoutCash={withoutCash} />}

          {!worker && (
            <section className="sales-card">
              <header><div><h3>Quién vendió</h3><p>Toca a una persona para ver su recorrido en el mapa.</p></div></header>
              <ul className="sales-team">
                {totals.byWorker.map(row => {
                  const index = workers.findIndex(person => person.id === row.workerId);
                  const person = workers[index];
                  return (
                    <li key={row.workerId}>
                      <button type="button" onClick={() => select({ workerId: row.workerId })}>
                        <strong>{row.name}</strong>
                        <span className="sales-meter"><span style={{ width: `${(row.salesTotal / Math.max(...totals.byWorker.map(item => item.salesTotal), 1)) * 100}%`, backgroundColor: person ? getWorkerRouteColor(person, index) : undefined }} /></span>
                        <b>{formatMoney(row.salesTotal)}</b>
                        <small>{row.visits} visitas · {formatPercent(row.conversion)} compraron · cobrado {formatMoney(row.salesTotal - row.creditTotal)} · fiado {formatMoney(row.creditTotal)}</small>
                        <em aria-hidden="true">›</em>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {selected && summary && (
            <>
              <dl className="sales-shift">
                <div><dt>Horario</dt><dd>{clockTime(selected.shift.opened_at)} – {clockTime(selected.shift.closed_at)}</dd></div>
                <div><dt>Tiendas visitadas</dt><dd>{summary.storesVisited}</dd></div>
                {summary.timed ? (
                  <>
                    <div><dt>En tiendas</dt><dd>{formatDuration(summary.stats.inStoreMs)}</dd></div>
                    <div><dt>En camino</dt><dd>{formatDuration(summary.stats.travelMs)}</dd></div>
                  </>
                ) : (
                  <div title="De la llegada a una tienda hasta la llegada a la siguiente">
                    <dt>Entre una tienda y otra</dt><dd>{summary.avgBetweenMs === null ? '—' : formatDuration(summary.avgBetweenMs)}</dd>
                  </div>
                )}
                <div><dt>Distancia aprox.</dt><dd>{summary.distanceKm === null ? '—' : `${summary.distanceKm.toLocaleString('es-CO')} km`}</dd></div>
                <div><dt>Ruta cumplida</dt><dd>{summary.route ? `${summary.route.visited} de ${summary.route.total}` : '—'}</dd></div>
              </dl>
              <WorkdayRouteSummary key={selected.shift.id} workday={selected} />
            </>
          )}

          <div className="sales-columns">
            <section className="sales-card">
              <header><div><h3>Productos más vendidos</h3></div></header>
              <ol className="sales-products">
                {topProducts.map(product => (
                  <li key={product.barcode}>
                    <div><span>{product.name}</span><b>{formatMoney(product.revenue)}</b></div>
                    <span className="sales-meter"><span style={{ width: `${(product.revenue / topProducts[0].revenue) * 100}%` }} /></span>
                    <small>{product.quantity} unidades</small>
                  </li>
                ))}
              </ol>
            </section>

            <div className="sales-stack">
              <section className="sales-card">
                <header><div><h3>Cómo pagaron</h3></div></header>
                <div className="sales-split" aria-hidden="true">
                  {paid.map(method => <span key={method.id} style={{ flexGrow: method.amount, backgroundColor: method.color }} />)}
                </div>
                <ul className="sales-legend">
                  {paid.map(method => (
                    <li key={method.id}><i style={{ backgroundColor: method.color }} /><span>{method.label}</span><b>{formatMoney(method.amount)}</b><small>{Math.round((method.amount / paidTotal) * 100)}%</small></li>
                  ))}
                </ul>
              </section>
              {reasons.length > 0 && (
                <section className="sales-card">
                  <header><div><h3>Por qué no compraron</h3></div></header>
                  <ul className="sales-reasons">
                    {reasons.map(([reason, count]) => <li key={reason}><span>{REASONS[reason] ?? reason}</span><b>{count} {count === 1 ? 'tienda' : 'tiendas'}</b></li>)}
                  </ul>
                </section>
              )}
            </div>
          </div>

          <section className="sales-card">
            <header>
              <div><h3>Facturas</h3><p>{invoices.length} del día</p></div>
              <label className="sales-invoice-scope">
                <span>De quién</span>
                <select value={worker?.id ?? ''} onChange={event => select({ workerId: event.target.value || null })}>
                  <option value="">Todo el equipo</option>
                  {workers.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
                </select>
              </label>
              <button type="button" className="workers-button workers-button--primary" disabled={isSavingPdf || invoices.length === 0} onClick={() => void downloadPdf(invoices, fileName('Facturas', date, 'pdf', worker?.name ?? 'Equipo'))}>
                {isSavingPdf ? <><ActionSpinner /> Guardando…</> : `Descargar PDF de ${worker?.name ?? 'todo el equipo'}`}
              </button>
            </header>
            <ActionStatus state={pdfAct.state} message={pdfAct.message} banner pendingText="Generando PDF…" />
            <div className="sales-table-wrap">
              <table className="sales-table">
                <thead><tr><th>Hora</th><th>Cliente</th>{!worker && <th>Vendedor</th>}<th>Factura</th><th>Total</th><th><span className="sales-hidden">PDF</span></th></tr></thead>
                <tbody>
                  {(showAllInvoices ? invoices : invoices.slice(0, INVOICE_PREVIEW)).map(document => (
                    <tr key={`${document.workday.shift.id}-${document.sale.id}`}>
                      <td>{clockTime(document.sale.created_at)}</td>
                      <td><strong>{customerName(document)}</strong></td>
                      {!worker && <td>{document.workday.worker.name}</td>}
                      <td className="sales-muted">{document.sale.invoice}</td>
                      <td><strong>{formatMoney(document.sale.total)}</strong></td>
                      <td><button type="button" className="workers-link-button" disabled={isSavingPdf} aria-label={`PDF de la factura ${document.sale.invoice}`} onClick={() => void downloadPdf([document], fileName('Factura', date, 'pdf', customerName(document), document.sale.invoice))}>PDF</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {invoices.length > INVOICE_PREVIEW && (
              <button type="button" className="sales-more" onClick={() => setShowAllInvoices(value => !value)}>
                {showAllInvoices ? 'Ver menos' : `Ver las ${invoices.length} facturas`}
              </button>
            )}
          </section>
        </>
      )}
    </div>
  );
}
