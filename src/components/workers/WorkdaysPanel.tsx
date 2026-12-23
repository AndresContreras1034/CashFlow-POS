import { useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { ActionButton } from '../ui/ActionButton';
import { playFeedback } from '../../utils/actionFeedback';
import type { PaymentMethodStat } from '../../types/reports';
import { PaymentMethodChart } from '../reports/PaymentMethodChart';
import { WorkerPerformanceChart, type WorkerTrendPoint } from '../reports/WorkerPerformanceChart';
import { WorkdayRouteSummary } from './WorkdayRouteSummary';
import '../../components/reports/ReportsComponents.css';
import { savePurchasePdf } from '../../services/purchases.service';
import { getSettings } from '../../services/settings.service';
import { errorMessage } from '../../utils/audit';
import { formatMoney, MONEY_DEFAULTS } from '../../utils/format';
import {
  clockTime,
  computeWorkdayStats,
  consolidate,
  formatDuration,
  formatPercent,
  previewImport,
  type ImportFile,
} from '../../utils/workday';
import {
  collectWorkdayInvoices,
  createWorkdayInvoicesPdf,
  invoiceFileName,
  type InvoiceOrientation,
  type WorkdayInvoice,
} from '../../utils/workdayInvoicePdf';
import type { ImportPreview, WorkerProfile, WorkdayExport } from '../../types/workforce';
import { loadWorkdays, saveWorkdays } from '../../utils/workdayStorage';
import { importWorkdays, isWorkdayReceived, summarizeImport, type ImportOutcome } from '../../services/workdayImport.service';

/** El inventario real lo descuenta el sistema al importar; la vista previa no usa un catálogo local. */
const NO_LOCAL_CATALOG: never[] = [];

const REASON_LABEL: Record<string, string> = {
  closed: 'Local cerrado',
  has_stock: 'Tiene inventario',
  price: 'Precio',
  owner_absent: 'Dueño ausente',
  other: 'Otro',
  unknown: 'Sin motivo',
};
const OUTCOME_LABEL: Record<string, string> = {
  invoiced: 'Facturada',
  closed: 'Cerrado',
  no_sale: 'Sin venta',
  not_found: 'No encontrado',
  rescheduled: 'Reprogramada',
};
const METHOD_LABEL: Record<PaymentMethodStat['method'], string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
};
const STATUS_LABEL = { ready: 'Listo para importar', duplicate: 'Duplicado', invalid: 'Inválido' } as const;

interface WorkdaysPanelProps {
  workers: WorkerProfile[];
  selectedWorker: WorkerProfile | null;
  onSelectWorker: (workerId: string | null) => void;
}

function getPaymentStats(workdays: WorkdayExport[], totals: Record<PaymentMethodStat['method'], number>): PaymentMethodStat[] {
  const totalAmount = Object.values(totals).reduce((total, amount) => total + amount, 0);
  return (['cash', 'card', 'transfer'] as const).map(method => ({
    method,
    amount: totals[method],
    tickets: workdays.flatMap(workday => workday.sales)
      .filter(sale => sale.status === 'completed' && sale.payments.some(payment => payment.method === method)).length,
    share_bps: totalAmount > 0 ? Math.round((totals[method] / totalAmount) * 10_000) : 0,
  })).filter(item => item.amount > 0);
}

function getWorkerTrend(workdays: WorkdayExport[]): WorkerTrendPoint[] {
  const dates = [...new Set(workdays.map(workday => workday.shift.opened_at.slice(0, 10)))].sort();
  const workers = new Map<string, string>();
  workdays.forEach(workday => workers.set(workday.worker.id, workday.worker.name));
  return dates.map(date => ({
    label: new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: 'short', timeZone: 'UTC' })
      .format(new Date(`${date}T12:00:00Z`)),
    series: [...workers.entries()].map(([id, name]) => ({
      id,
      name,
      value: workdays
        .filter(workday => workday.worker.id === id && workday.shift.opened_at.slice(0, 10) === date)
        .flatMap(workday => workday.sales)
        .filter(sale => sale.status === 'completed')
        .reduce((total, sale) => total + sale.total, 0),
    })),
  }));
}

function dateLabel(date: string): string {
  const [year, month, day] = date.split('-');
  return year && month && day ? `${day}/${month}/${year}` : date;
}

export function WorkdaysPanel({ workers, selectedWorker, onSelectWorker }: WorkdaysPanelProps) {
  const [workdays, setWorkdays] = useState<WorkdayExport[]>(loadWorkdays);
  useEffect(() => saveWorkdays(workdays), [workdays]);
  const [isImporting, setIsImporting] = useState(false);
  const [importOutcomes, setImportOutcomes] = useState<ImportOutcome[] | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selectedShift, setSelectedShift] = useState<string | null>(null);
  const [consolidationMode, setConsolidationMode] = useState<'general' | 'person'>('general');
  const [reportDateInput, setReportDateInput] = useState('');
  const [isReading, setIsReading] = useState(false);
  const [invoiceOrientation, setInvoiceOrientation] = useState<InvoiceOrientation>('portrait');
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [isSavingPdf, setIsSavingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const profileWorkdays = useMemo(
    () => selectedWorker
      ? workdays.filter(workday => workday.worker.id === selectedWorker.id)
      : workdays,
    [selectedWorker, workdays],
  );
  const reportScopeWorkdays = consolidationMode === 'person' && selectedWorker ? profileWorkdays : workdays;
  const reportDates = useMemo(
    () => [...new Set(reportScopeWorkdays.map(workday => workday.shift.opened_at.slice(0, 10)))].sort().reverse(),
    [reportScopeWorkdays],
  );
  const reportDate = reportDates.includes(reportDateInput) ? reportDateInput : reportDates[0] ?? '';
  const reportWorkdays = useMemo(
    () => workdays.filter(workday =>
      workday.shift.opened_at.slice(0, 10) === reportDate
      && (consolidationMode === 'general' || workday.worker.id === selectedWorker?.id),
    ),
    [consolidationMode, reportDate, selectedWorker?.id, workdays],
  );
  const consolidated = useMemo(() => consolidate(reportWorkdays), [reportWorkdays]);
  const selected = reportWorkdays.find(workday => workday.shift.id === selectedShift)
    ?? (consolidationMode === 'person' ? reportWorkdays[0] ?? null : null);
  const selectedStats = useMemo(() => selected ? computeWorkdayStats(selected) : null, [selected]);
  const dayInvoices = useMemo(() => collectWorkdayInvoices(reportWorkdays), [reportWorkdays]);
  const paymentStats = useMemo(() => getPaymentStats(reportWorkdays, consolidated.byMethod), [reportWorkdays, consolidated.byMethod]);
  const workerTrend = useMemo(() => getWorkerTrend(reportWorkdays), [reportWorkdays]);

  useEffect(() => {
    setPreview(null);
    setSelectedShift(null);
  }, [selectedWorker?.id]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReading(true);
    try {
      const loaded: ImportFile[] = await Promise.all(Array.from(files).map(async file => {
        try {
          return { fileName: file.name, raw: JSON.parse(await file.text()) as unknown };
        } catch (cause) {
          return { fileName: file.name, raw: undefined, parseError: cause instanceof Error ? cause.message : String(cause) };
        }
      }));
      setPreview(previewImport(loaded, workdays, NO_LOCAL_CATALOG, {
        expectedWorkerId: selectedWorker?.id,
        knownWorkerIds: workers.map(worker => worker.id),
      }));
    } finally {
      setIsReading(false);
    }
  };

  /** Registra las ventas en la base de datos (descuenta inventario y deja auditoría). */
  const confirmImport = async (): Promise<string | undefined> => {
    if (!preview || preview.accepted.length === 0 || isImporting) return undefined;
    setIsImporting(true);
    try {
      const outcomes = await importWorkdays(preview.accepted);
      // Una jornada con rechazos reintentables (p. ej. faltaba stock) no se da
      // por recibida: se vuelve a cargar el mismo archivo y el servidor
      // reintenta solo esas ventas.
      const saved = new Set(outcomes
        .filter(outcome => outcome.report && isWorkdayReceived(outcome.report))
        .map(outcome => outcome.exportId));
      setWorkdays(current => [...current, ...preview.accepted.filter(workday => saved.has(workday.export_id))]);
      setImportOutcomes(outcomes);
      setPreview(null);
      // El botón desaparece al importar (queda el panel de resultado): el sonido se da aquí.
      const summary = summarizeImport(outcomes);
      playFeedback(summary.failed > 0 || summary.rejected > 0 ? 'error' : 'success');
      return `${summary.imported} venta(s) registradas`;
    } finally {
      setIsImporting(false);
    }
  };

  const downloadInvoices = async (documents: WorkdayInvoice[], fileName: string): Promise<string | { message: string; failed: boolean } | undefined> => {
    if (documents.length === 0 || isSavingPdf) return undefined;
    setIsSavingPdf(true);
    setPdfError(null);
    setPdfNotice(null);
    try {
      const pdf = createWorkdayInvoicesPdf(documents, invoiceOrientation, await getSettings());
      const bytes = new Uint8Array(pdf.output('arraybuffer'));
      if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) {
        throw new Error('El PDF está vacío o supera el límite de 20 MB.');
      }
      const path = await save({
        defaultPath: `${invoiceFileName(fileName)}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!path) {
        const cancelled = 'Guardado cancelado: no se creó ningún archivo.';
        setPdfNotice(cancelled);
        return cancelled;
      }
      const pdfPath = /\.pdf$/i.test(path) ? path : `${path}.pdf`;
      await savePurchasePdf(pdfPath, Array.from(bytes));
      const done = `${documents.length === 1 ? '1 factura guardada' : `${documents.length} facturas guardadas`} en un PDF.`;
      setPdfNotice(done);
      return done;
    } catch (cause) {
      const message = `No se pudo guardar el PDF: ${errorMessage(cause)}`;
      setPdfError(message);
      return { message, failed: true };
    } finally {
      setIsSavingPdf(false);
    }
  };

  return (
    <section className="workers-panel workers-workdays" aria-label="Jornadas y facturas de trabajadores">
      <div className="workers-panel-heading workers-workdays-heading">
        <div>
          <h2>{selectedWorker ? `Perfil · ${selectedWorker.name}` : 'Jornadas de campo'}</h2>
          <p>{selectedWorker
            ? `Agrega los JSON de este trabajador. El día se asigna desde la fecha de apertura de cada jornada.`
            : 'Consolidado de jornadas, visitas y facturas importadas.'}</p>
        </div>
        {selectedWorker && (
          <label className={`workers-import-button ${isReading ? 'workers-import-button--loading' : ''}`}>
            <span>{isReading ? 'Leyendo archivos…' : '＋ Agregar jornada'}</span>
            <input
              type="file"
              accept=".json,application/json"
              multiple
              disabled={isReading}
              onChange={event => {
                void handleFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </label>
        )}
      </div>
      <p className="workers-demo-note">
        <span aria-hidden="true">ⓘ</span>
        Las ventas importadas quedan guardadas en la base de datos. La lista de jornadas de abajo se guarda en este equipo.
      </p>

      <section className="workers-daily-report" aria-label="Consolidado diario">
        <div className="workers-section-heading">
          <div><h3>Consolidado diario</h3><p>Consulta el resultado de un día completo o de una persona.</p></div>
        </div>
        <div className="workers-report-controls">
          <label>
            <span>Tipo de consolidado</span>
            <select value={consolidationMode} onChange={event => {
              setConsolidationMode(event.target.value as 'general' | 'person');
              setSelectedShift(null);
            }}>
              <option value="general">General · todo el equipo</option>
              <option value="person">Por persona</option>
            </select>
          </label>
          {consolidationMode === 'person' && (
            <label>
              <span>Trabajador</span>
              <select value={selectedWorker?.id ?? ''} onChange={event => onSelectWorker(event.target.value || null)}>
                <option value="">Selecciona un trabajador</option>
                {workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
              </select>
            </label>
          )}
          <label>
            <span>Día</span>
            <select value={reportDate} onChange={event => {
              setReportDateInput(event.target.value);
              setSelectedShift(null);
            }} disabled={reportDates.length === 0}>
              {reportDates.length === 0
                ? <option value="">No hay días disponibles</option>
                : reportDates.map(date => <option key={date} value={date}>{dateLabel(date)}</option>)}
            </select>
          </label>
        </div>
      </section>

      {selectedWorker && (
        <details className="workers-profile-workdays workers-accordion" aria-label={`Jornadas de ${selectedWorker.name}`}>
          <summary>Historial de jornadas de {selectedWorker.name}<small>{profileWorkdays.length} día(s)</small></summary>
          {profileWorkdays.length === 0 ? (
            <div className="workers-empty">Este perfil aún no tiene jornadas. Usa “Agregar jornada” para importar el primer JSON.</div>
          ) : (
            <div className="workers-table-wrap">
              <table className="workers-table">
                <thead><tr><th>Día</th><th>Jornada</th><th>Ruta</th><th className="workers-number">Visitas</th><th className="workers-number">Facturas</th><th className="workers-number">Total vendido</th><th /></tr></thead>
                <tbody>
                  {[...profileWorkdays].sort((a, b) => b.shift.opened_at.localeCompare(a.shift.opened_at)).map(workday => {
                    const stats = computeWorkdayStats(workday);
                    return (
                      <tr key={workday.shift.id}>
                        <td><strong>{stats.date}</strong></td>
                        <td>{workday.shift.id}</td>
                        <td>{workday.route?.name ?? 'Sin ruta'}</td>
                        <td className="workers-number">{stats.visits}</td>
                        <td className="workers-number">{stats.salesCount}</td>
                        <td className="workers-number">{formatMoney(stats.salesTotal)}</td>
                        <td><button type="button" className="workers-link-button" onClick={() => {
                          setConsolidationMode('person');
                          setReportDateInput(stats.date);
                          setSelectedShift(workday.shift.id);
                        }}>Ver este día</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </details>
      )}

      {preview && (
        <div className="workers-import-preview">
          <div className="workers-section-heading">
            <div>
              <h3>Revisar antes de importar</h3>
              <p>{preview.accepted.length} jornada(s) lista(s) · los duplicados e inválidos no se aplicarán</p>
            </div>
            <button type="button" className="workers-close" onClick={() => setPreview(null)}>Cerrar</button>
          </div>
          <div className="workers-table-wrap">
            <table className="workers-table">
              <thead><tr><th>Archivo</th><th>Trabajador</th><th>Jornada</th><th>Estado</th><th>Validación</th></tr></thead>
              <tbody>
                {preview.items.map((item, index) => (
                  <tr key={`${item.fileName}-${index}`}>
                    <td>{item.fileName}</td>
                    <td>{item.workday?.worker.name ?? '—'}</td>
                    <td>{item.stats ? `${item.stats.date} · ${item.stats.visits} visitas · ${formatMoney(item.stats.salesTotal)}` : '—'}</td>
                    <td><span className={`workers-import-status workers-import-status--${item.status}`}>{STATUS_LABEL[item.status]}</span></td>
                    <td className="workers-validation-messages">
                      {item.reason && <span>{item.reason}</span>}
                      {item.errors.map((message, messageIndex) => <span className="workers-validation-error" key={`e-${messageIndex}`}>{message}</span>)}
                      {item.warnings.map((message, messageIndex) => <span className="workers-validation-warning" key={`w-${messageIndex}`}>{message}</span>)}
                      {item.newCustomers > 0 && <span>{item.newCustomers} cliente(s) nuevo(s)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="workers-demo-note">
            <span aria-hidden="true">ⓘ</span>
            Al importar, las ventas se registran en el sistema y descuentan el inventario real. Si una jornada ya se importó, no se duplica.
          </p>
          <div className="workers-import-actions">
            <ActionButton
              className="workers-button workers-button--primary"
              onAction={confirmImport}
              disabled={preview.accepted.length === 0 || isImporting}
              label={`Importar ${preview.accepted.length} jornada(s)`}
              pendingLabel="Importando…"
            />
            <button type="button" className="workers-button" onClick={() => setPreview(null)}>Cancelar</button>
          </div>
        </div>
      )}

      {importOutcomes && (
        <ImportResult outcomes={importOutcomes} onClose={() => setImportOutcomes(null)} />
      )}

      <div className="workers-section-heading workers-consolidated-heading">
        <div>
          <h3>{consolidationMode === 'general' ? 'Consolidado general' : `Consolidado · ${selectedWorker?.name ?? 'por persona'}`}</h3>
          <p>{reportDate ? `${dateLabel(reportDate)} · ${consolidated.workdays} jornada(s) · ${consolidated.workers} trabajador(es)` : 'Selecciona un día para consultar el consolidado.'}</p>
        </div>
      </div>
      {reportWorkdays.length === 0 ? (
        <div className="workers-empty">
          {consolidationMode === 'person' && !selectedWorker
            ? 'Selecciona un trabajador para ver su consolidado diario.'
            : 'No hay jornadas registradas para este día.'}
        </div>
      ) : (
        <>
          <div className="workers-detail-stats workers-workday-kpis">
            <article><span>Ventas completadas</span><strong>{formatMoney(consolidated.salesTotal)}</strong><small>{consolidated.salesCount} facturas · ticket {formatMoney(consolidated.avgTicket)}</small></article>
            <article><span>Visitas</span><strong>{consolidated.visits}</strong><small>conversión {formatPercent(consolidated.conversion)}</small></article>
            <article><span>Clientes nuevos</span><strong>{consolidated.newCustomers}</strong><small>diferencia de caja {formatMoney(consolidated.cashDifference)}</small></article>
            <article><span>Duración promedio</span><strong>{formatDuration(consolidated.avgVisitMs)}</strong><small>trayecto {formatDuration(consolidated.avgTravelMs)}</small></article>
          </div>

          {consolidationMode === 'person' && selected && <WorkdayRouteSummary workday={selected} />}

          {consolidationMode === 'general' && (
            <section className="workers-daily-worker-table">
              <div className="workers-section-heading"><div><h4>Resumen por trabajador</h4><p>Ventas y visitas del día seleccionado.</p></div></div>
              <div className="workers-table-wrap">
                <table className="workers-table">
                  <thead><tr><th>Trabajador</th><th className="workers-number">Visitas</th><th className="workers-number">Facturas</th><th className="workers-number">Total vendido</th><th className="workers-number">Conversión</th><th className="workers-number">Caja</th></tr></thead>
                  <tbody>{consolidated.byWorker.map(row => (
                    <tr key={row.workerId}>
                      <td><strong>{row.name}</strong><small className="workers-cell-note">ID · {row.workerId}</small></td>
                      <td className="workers-number">{row.visits}</td>
                      <td className="workers-number">{row.salesCount}</td>
                      <td className="workers-number">{formatMoney(row.salesTotal)}</td>
                      <td className="workers-number">{formatPercent(row.conversion)}</td>
                      <td className="workers-number">{formatMoney(row.cashDifference)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </section>
          )}

          <details className="workers-accordion">
            <summary>Más indicadores del día<small>Métodos de pago, tendencias y productos</small></summary>
            <div className="workers-chart-grid">
              {consolidationMode === 'general' && (
                <section className="workers-chart-card">
                  <div className="workers-section-heading"><div><h4>Ventas por trabajador</h4><p>Solo el día seleccionado</p></div></div>
                  <WorkerPerformanceChart data={workerTrend} />
                </section>
              )}
              <section className="workers-chart-card">
                <div className="workers-section-heading"><div><h4>Métodos de pago</h4><p>Distribución del día</p></div></div>
                <PaymentMethodChart
                  data={paymentStats}
                  currency={MONEY_DEFAULTS.currency}
                  decimals={MONEY_DEFAULTS.decimals}
                />
              </section>
              <section className="workers-insights">
                <h4>Motivos de no venta</h4>
                {Object.keys(consolidated.noSaleReasons).length === 0
                  ? <p className="workers-muted">No se registraron motivos de no venta.</p>
                  : <ul>{Object.entries(consolidated.noSaleReasons).map(([reason, count]) => <li key={reason}>{REASON_LABEL[reason] ?? reason}<strong>{count}</strong></li>)}</ul>}
                <p className="workers-insight-label">Productos más vendidos</p>
                {consolidated.topProducts.length === 0
                  ? <p className="workers-muted">No hay ventas completadas.</p>
                  : <ol>{consolidated.topProducts.slice(0, 5).map(product => <li key={product.barcode}><span>{product.name}<small>{product.barcode}</small></span><strong>{product.quantity} u · {formatMoney(product.revenue)}</strong></li>)}</ol>}
              </section>
            </div>
          </details>

          <details className="workers-accordion">
            <summary>Historial completo de jornadas<small>{workdays.length} jornada(s)</small></summary>
            <section className="workers-imported-list">
              <div className="workers-table-wrap">
                <table className="workers-table">
                  <thead><tr><th>Fecha</th><th>Trabajador</th><th>Ruta</th><th className="workers-number">Visitas</th><th className="workers-number">Facturas</th><th className="workers-number">Ventas</th><th /></tr></thead>
                  <tbody>
                    {[...workdays].sort((a, b) => b.shift.opened_at.localeCompare(a.shift.opened_at)).map(workday => {
                      const stats = computeWorkdayStats(workday);
                      const isSelected = selectedShift === workday.shift.id;
                      return (
                        <tr key={workday.shift.id} className={isSelected ? 'workers-row--selected' : ''}>
                          <td>{dateLabel(stats.date)}</td>
                          <td>{workday.worker.name}</td>
                          <td>{workday.route?.name ?? 'Sin ruta'}</td>
                          <td className="workers-number">{stats.visits}</td>
                          <td className="workers-number">{stats.salesCount}</td>
                          <td className="workers-number">{formatMoney(stats.salesTotal)}</td>
                          <td><button type="button" className="workers-link-button" aria-expanded={isSelected} onClick={() => {
                            setConsolidationMode('person');
                            onSelectWorker(workday.worker.id);
                            setReportDateInput(workday.shift.opened_at.slice(0, 10));
                            setSelectedShift(workday.shift.id);
                          }}>Ver este día</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </details>
        </>
      )}

      {selected && selectedStats && (
        <details className="workers-selected-detail workers-accordion">
          <summary>Detalle completo de {selected.worker.name} · {dateLabel(selectedStats.date)}<small>Visitas, caja, facturas y clientes nuevos</small></summary>
          <section className="workers-selected-content" aria-live="polite">
          <div className="workers-section-heading">
            <div><h3>{selected.worker.name} · {selectedStats.date}</h3><p>{selected.route?.name ?? 'Jornada sin ruta asignada'} · ID {selected.shift.id}</p></div>
            <button type="button" className="workers-close" onClick={() => setSelectedShift(null)}>Cerrar detalle</button>
          </div>
          <div className="workers-detail-stats workers-workday-kpis">
            <article><span>Duración de jornada</span><strong>{formatDuration(selectedStats.shiftMs)}</strong><small>descanso {formatDuration(selectedStats.breakMs)}</small></article>
            <article><span>Tiempo en tienda</span><strong>{formatDuration(selectedStats.inStoreMs)}</strong><small>promedio {formatDuration(selectedStats.avgVisitMs)}</small></article>
            <article><span>Tiempo entre visitas</span><strong>{formatDuration(selectedStats.travelMs)}</strong><small>distancia aproximada {selectedStats.distanceKm} km</small></article>
            <article><span>Ventas por hora de campo</span><strong>{formatMoney(selectedStats.salesPerFieldHour)}</strong><small>conversión {formatPercent(selectedStats.conversion)}</small></article>
            <article><span>Ruta completada</span><strong>{formatPercent(selectedStats.plan.adherence)}</strong><small>{selectedStats.plan.visitedPlanned}/{selectedStats.plan.planned} paradas · {selectedStats.plan.outOfRoute} fuera de ruta</small></article>
            <article><span>Diferencia de caja</span><strong>{selectedStats.cashDifference === null ? '—' : formatMoney(selectedStats.cashDifference)}</strong><small>arqueo contra esperado</small></article>
          </div>
          {selectedStats.plan.missedStops.length > 0 && <p className="workers-inline-warning">Paradas sin visitar: {selectedStats.plan.missedStops.map(stop => stop.customer_name).join(', ')}</p>}
          {selectedStats.incompleteVisits > 0 && <p className="workers-inline-warning">{selectedStats.incompleteVisits} visita(s) sin hora de salida; no se incluyen en los promedios de duración.</p>}

          <h4>Visitas de la jornada</h4>
          <div className="workers-table-wrap">
            <table className="workers-table">
              <thead><tr><th>#</th><th>Cliente</th><th>Llegada</th><th>Salida</th><th className="workers-number">Duración</th><th className="workers-number">Trayecto previo</th><th>Resultado</th><th className="workers-number">Hasta la venta</th><th className="workers-number">Total</th></tr></thead>
              <tbody>
                {selectedStats.visitStats.map(visit => (
                  <tr key={visit.visitId}>
                    <td>{visit.sequence}</td>
                    <td>{visit.customerName}{visit.plannedStop === null && <small className="workers-cell-note">Fuera de ruta</small>}</td>
                    <td>{clockTime(visit.arrivedAt)}</td>
                    <td>{visit.departedAt ? clockTime(visit.departedAt) : '—'}</td>
                    <td className="workers-number">{formatDuration(visit.durationMs)}</td>
                    <td className="workers-number">{formatDuration(visit.travelBeforeMs)}</td>
                    <td>{OUTCOME_LABEL[visit.outcome]}{visit.noSaleReason ? ` · ${REASON_LABEL[visit.noSaleReason]}` : ''}</td>
                    <td className="workers-number">{formatDuration(visit.timeToSaleMs)}</td>
                    <td className="workers-number">{visit.saleTotal > 0 ? formatMoney(visit.saleTotal) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h4>Facturas</h4>
          {selected.sales.length === 0 ? <p className="workers-muted">Esta jornada no tiene facturas registradas.</p> : (
            <div className="workers-table-wrap">
              <table className="workers-table">
                <thead><tr><th>Factura</th><th>Hora</th><th>Cliente</th><th>Productos</th><th>Métodos de pago</th><th className="workers-number">Total</th></tr></thead>
                <tbody>{selected.sales.map(sale => (
                  <tr key={sale.id}>
                    <td><strong>{sale.invoice}</strong><small className="workers-cell-note">{sale.status}</small></td>
                    <td>{clockTime(sale.created_at)}</td>
                    <td>{sale.customer_key ?? 'Consumidor final'}</td>
                    <td>{sale.items.reduce((quantity, item) => quantity + item.quantity, 0)} unidades</td>
                    <td>{[...new Set(sale.payments.map(payment => METHOD_LABEL[payment.method]))].join(', ') || '—'}</td>
                    <td className="workers-number">{formatMoney(sale.total)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <h4>Clientes nuevos</h4>
          {selected.customers_registered.length === 0 ? <p className="workers-muted">No se registraron clientes nuevos.</p> : (
            <div className="workers-table-wrap">
              <table className="workers-table">
                <thead><tr><th>Cliente</th><th>Documento</th><th>Dirección</th><th>Coordenadas</th><th>Registro</th></tr></thead>
                <tbody>{selected.customers_registered.map(customer => (
                  <tr key={customer.key}>
                    <td><strong>{customer.name}</strong><small className="workers-cell-note">{customer.key}</small></td>
                    <td>{customer.document_type && customer.document_number ? `${customer.document_type} ${customer.document_number}` : '—'}</td>
                    <td>{customer.address ?? '—'}</td>
                    <td>{customer.location ? `${customer.location.latitude.toFixed(5)}, ${customer.location.longitude.toFixed(5)}` : '—'}</td>
                    <td>{clockTime(customer.registered_at)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          </section>
        </details>
      )}

      <details className="workers-invoice-accordion workers-accordion">
        <summary>Facturas del día{reportDate ? ` · ${dateLabel(reportDate)}` : ''}<small>{dayInvoices.length} factura(s) completada(s)</small></summary>
      <section className="workers-invoice-section" aria-label="Facturas del día seleccionado">
        <div className="workers-section-heading workers-invoice-heading">
          <div>
            <h3>{consolidationMode === 'person' ? `Facturas · ${selectedWorker?.name ?? 'por persona'}` : 'Facturas del equipo'}</h3>
            <p>{reportDate ? `Facturas completadas de ${dateLabel(reportDate)}. Cada documento ocupa una página del PDF.` : 'Selecciona un día para consultar sus facturas.'}</p>
          </div>
          <div className="workers-invoice-actions">
            <label className="workers-orientation-select">
              <span>Orientación</span>
              <select value={invoiceOrientation} disabled={isSavingPdf} onChange={event => setInvoiceOrientation(event.target.value as InvoiceOrientation)}>
                <option value="portrait">Vertical · A4</option>
                <option value="landscape">Horizontal · A4</option>
              </select>
            </label>
            <ActionButton
              className="workers-button workers-button--primary"
              disabled={isSavingPdf || dayInvoices.length === 0}
              inlineMessage={false}
              pendingLabel="Guardando PDF…"
              label={consolidationMode === 'person' ? 'Crear PDF de esta persona' : 'Fusionar facturas del día'}
              onAction={() => downloadInvoices(
                dayInvoices,
                `${consolidationMode === 'person' && selectedWorker ? `facturas-${selectedWorker.id}` : 'facturas-todos-los-trabajadores'}${reportDate ? `-${reportDate}` : ''}`,
              )}
            />
          </div>
        </div>
        {pdfError && <p className="workers-form-error" role="alert">{pdfError}</p>}
        {pdfNotice && !pdfError && <p className="workers-demo-note" role="status"><span aria-hidden="true">✓ </span>{pdfNotice}</p>}
        {dayInvoices.length === 0 ? (
          <div className="workers-empty">{reportDate ? `No hay facturas completadas para el ${dateLabel(reportDate)}.` : 'Selecciona un día para consultar las facturas.'}</div>
        ) : (
          <div className="workers-invoice-groups">
            {(consolidationMode === 'person' && selectedWorker ? [selectedWorker] : workers).map(worker => {
              const documents = dayInvoices.filter(document => document.workday.worker.id === worker.id);
              if (documents.length === 0) return null;
              return (
                <section className="workers-invoice-group" key={worker.id}>
                  <div className="workers-invoice-group-heading">
                    <div><strong>{worker.name}</strong><small>ID · {worker.id} · {documents.length} factura(s)</small></div>
                    {consolidationMode === 'person' && selectedWorker && (
                      <ActionButton
                        className="workers-link-button"
                        disabled={isSavingPdf}
                        inlineMessage={false}
                        label="Descargar facturas"
                        pendingLabel="Guardando PDF…"
                        onAction={() => downloadInvoices(documents, `facturas-${worker.id}`)}
                      />
                    )}
                  </div>
                  <div className="workers-table-wrap">
                    <table className="workers-table">
                      <thead><tr><th>Factura</th><th>Fecha</th><th>Cliente</th><th>Trabajador</th><th className="workers-number">Total</th><th /></tr></thead>
                      <tbody>{documents.map(({ workday, sale }) => (
                        <tr key={`${workday.shift.id}-${sale.id}`}>
                          <td><strong>{sale.invoice}</strong><small className="workers-cell-note">Jornada {computeWorkdayStats(workday).date}</small></td>
                          <td>{sale.created_at.slice(0, 10)} · {clockTime(sale.created_at)}</td>
                          <td>{workday.customers_registered.find(customer => customer.key === sale.customer_key)?.name
                            ?? workday.visits.find(visit => visit.id === sale.visit_id)?.customer_name
                            ?? workday.route?.stops.find(stop => stop.customer_key === sale.customer_key)?.customer_name
                            ?? sale.customer_key
                            ?? 'Consumidor final'}</td>
                          <td>{workday.worker.name}</td>
                          <td className="workers-number">{formatMoney(sale.total)}</td>
                          <td>
                            <ActionButton
                              className="workers-link-button"
                              disabled={isSavingPdf}
                              inlineMessage={false}
                              label="Crear PDF"
                              pendingLabel="Guardando…"
                              onAction={() => downloadInvoices([{ workday, sale }], `factura-${sale.invoice}-${workday.worker.id}`)}
                            />
                          </td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </section>
      </details>
    </section>
  );
}

function ImportResult({ outcomes, onClose }: { outcomes: ImportOutcome[]; onClose: () => void }) {
  const summary = summarizeImport(outcomes);
  const hasProblems = summary.failed > 0 || summary.rejected > 0;
  return (
    <section className="workers-import-result" role={hasProblems ? 'alert' : 'status'} aria-label="Resultado de la importación">
      <div className="workers-section-heading">
        <div>
          <h4>{hasProblems ? 'Importación con avisos' : 'Importación terminada'}</h4>
          <p>
            {summary.imported} venta(s) registradas
            {summary.replayed > 0 && ` · ${summary.replayed} jornada(s) ya estaban importadas (no se duplicó nada)`}
            {summary.rejected > 0 && ` · ${summary.rejected} venta(s) rechazadas`}
            {summary.skipped > 0 && ` · ${summary.skipped} anulada(s) en el celular (no se importan)`}
            {summary.failed > 0 && ` · ${summary.failed} jornada(s) con error`}
          </p>
          {summary.retryable > 0 && (
            <p>
              Corrige la causa (por ejemplo, carga el stock que faltaba) y vuelve a agregar el mismo
              archivo: solo se reintentan las ventas pendientes, sin duplicar las demás.
            </p>
          )}
          {summary.rejected > summary.retryable && (
            <p>
              Algunas ventas traen datos inválidos desde el celular y no se pueden importar
              reintentando: revísalas con el vendedor.
            </p>
          )}
        </div>
        <button type="button" className="workers-button" onClick={onClose}>Cerrar</button>
      </div>
      <ul>
        {outcomes.map(outcome => (
          <li key={outcome.exportId}>
            <strong>{outcome.workerName}</strong>
            {outcome.error && <span className="workers-import-status workers-import-status--invalid">No se importó: {outcome.error}</span>}
            {outcome.report?.replayed && <span className="workers-import-status workers-import-status--warning">Ya estaba importada</span>}
            {outcome.report && !outcome.report.replayed && (
              <span>{outcome.report.imported.length} importada(s)</span>
            )}
            {outcome.report?.rejected.map(item => (
              <small key={item.source_sale_id} className="workers-cell-note">
                Venta {item.source_sale_id} {item.retryable ? 'pendiente' : 'rechazada'}: {item.reason}
              </small>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
