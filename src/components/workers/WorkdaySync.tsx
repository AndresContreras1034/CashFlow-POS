import { knownSalesNotice } from '../../utils/pendingSales';
import { useSettings } from '../../context/AppContext';
import { fileMoment, fileName } from '../../utils/fileNames';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { pageLog, RECEPTION_PAGE } from '../../utils/receptionSummary';
import {
  getInventorySnapshot, importWorkdaySales, inspectWorkdayFile, pairWorkdayDevice,
  type InventorySnapshot, type PriceWarning, type UnitsWarning, type SignatureInspection, type SignedWorkdayFile,
} from '../../services/workdayImport.service';
import { PRICE_REFERENCE_LABEL, unwrapSignedFiles } from '../../utils/workdaySignature';
import { trustDevice } from '../../services/autoImport';
import { WorkdayDevices } from './WorkdayDevices';
import { ActionButton, ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { DriveSyncPanel } from './DriveSyncPanel';
import { SyncHealthCard } from './SyncHealthCard';
import type { SyncSection } from '../../utils/syncHealth';
import {
  ackDriveFiles, buildAcks, fetchDriveFiles, resultOfError, resultOfReport,
  toImportFiles, unresolvedExports, type DriveFile, type DriveScanOutcome, type DriveStatus, type ExportResult,
} from '../../services/driveSync.service';
import type { ImportPreview, WorkerProfile } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { computeWorkdayStats, previewImport, type ImportFile } from '../../utils/workday';
import {
  buildCoverage, dayKey, expandBundles, workdayDate,
  type DayCell, type DayStatus, type SyncState,
} from '../../utils/workdaySync';
import type { WorkdayExport } from '../../types/workforce';
import { RestockPanel } from './RestockPanel';
import { saleEditCountsByExport } from '../../services/saleEdits.service';
import type { ExportEditCounts } from '../../types/saleEdits';
import { needsAttention } from '../../utils/saleEdits';
import { priceProduct } from '../../utils/priceWarning';
import { buildRestockRows, summarizeRestock, type RestockRow, type RestockSummary } from '../../utils/restockOrder';
import './WorkdaySync.css';
import './SaleEditsPanel.css';

const STATUS: Record<DayStatus, { label: string; mark: string }> = {
  on_time: { label: 'Recibida', mark: '✓' },
  late: { label: 'Llegó tarde', mark: '✓' },
  missing: { label: 'Falta', mark: '!' },
  excused: { label: 'No trabajó', mark: '—' },
  off: { label: 'Domingo', mark: '·' },
  today: { label: 'Hoy, en curso', mark: '…' },
};
const PREVIEW_LABEL = { ready: 'Lista', duplicate: 'Ya estaba', invalid: 'Con errores' } as const;

const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const weekday = (date: string) => new Intl.DateTimeFormat('es-CO', { weekday: 'short', timeZone: 'UTC' })
  .format(new Date(`${date}T12:00:00Z`));

/** Marca de ediciones de ventas en una jornada recibida: aplicadas, en revisión, rechazadas. */
function EditChips({ counts }: { counts?: ExportEditCounts }) {
  if (!counts) return null;
  const chips: { key: string; text: string; tone: string }[] = [];
  if (counts.folded > 0) chips.push({ key: 'folded', text: `${counts.folded} editada${counts.folded === 1 ? '' : 's'} antes de enviar`, tone: '' });
  if (counts.applied > 0) chips.push({ key: 'applied', text: `${counts.applied} edición${counts.applied === 1 ? '' : 'es'} aplicada${counts.applied === 1 ? '' : 's'}`, tone: 'ok' });
  if (counts.en_revision + counts.orphan > 0) chips.push({ key: 'open', text: `${counts.en_revision + counts.orphan} en revisión`, tone: 'warn' });
  if (counts.rejected > 0) chips.push({ key: 'rejected', text: `${counts.rejected} rechazada${counts.rejected === 1 ? '' : 's'}`, tone: 'bad' });
  if (chips.length === 0) return null;
  return (
    <span className="sync-edits" title={needsAttention(counts) > 0 ? 'Hay ediciones que revisar en «Ediciones de ventas»' : undefined}>
      {chips.map(chip => (
        <span key={chip.key} className={`sync-edits__chip${chip.tone ? ` sync-edits__chip--${chip.tone}` : ''}`}>{chip.text}</span>
      ))}
    </span>
  );
}

interface Props {
  workers: WorkerProfile[];
  /** IDs de todo el equipo, incluidos los dados de baja. */
  registeredIds: string[];
  workdays: WorkdayExport[];
  state: SyncState;
  onReload: () => Promise<void>;
  onToggleAbsence: (workerId: string, date: string) => void;
  onOpenDay: (workerId: string, date: string) => void;
  /** Estado de la conexión con Drive y cómo refrescarlo (lo maneja Trabajadores). */
  drive: DriveStatus | null;
  onDriveChange: (status: DriveStatus | null) => void;
  onDriveScan: () => Promise<DriveScanOutcome | void>;
  /** Cambia de sección en Trabajadores (ventas por resolver, ediciones…). */
  onGoTo?: (section: SyncSection) => void;
}

export function WorkdaySync({ workers, registeredIds, workdays, state, onReload, onToggleAbsence, onOpenDay, drive, onDriveChange, onDriveScan, onGoTo }: Props) {
  const { settings } = useSettings();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  // Feedback de acciones: celulares (aceptar/vincular), importar jornada y descargar inventario.
  const deviceAction = useAction();
  const importAction = useAction();
  // Archivo firmado original por export_id, y lo que dijo el PC de cada firma.
  const [signedFiles, setSignedFiles] = useState<Map<string, SignedWorkdayFile>>(new Map());
  const [signatures, setSignatures] = useState<Record<string, SignatureInspection>>({});
  const [priceNotes, setPriceNotes] = useState<string[]>([]);
  const [restock, setRestock] = useState<{ rows: RestockRow[]; summary: RestockSummary } | null>(null);
  const [devicesVersion, setDevicesVersion] = useState(0);
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
  const [inventory, setInventory] = useState<InventorySnapshot | null>(null);
  // Ediciones de ventas por jornada: qué se editó, qué quedó en revisión o rechazado.
  const [editCounts, setEditCounts] = useState<Map<string, ExportEditCounts>>(new Map());
  const [editCountsFailed, setEditCountsFailed] = useState(false);
  useEffect(() => {
    void saleEditCountsByExport()
      .then(list => { setEditCounts(new Map(list.map(item => [`${item.device_id}|${item.export_id}`, item]))); setEditCountsFailed(false); })
      .catch(() => setEditCountsFailed(true));
  }, [workdays]);
  const loadInventory = useCallback(async () => {
    try {
      setInventory(await getInventorySnapshot());
    } catch (cause) {
      setProblems([`No se pudo leer el inventario: ${String(cause)}`]);
    }
  }, []);
  useEffect(() => { void loadInventory(); }, [loadInventory]);

  const rows = useMemo(() => buildCoverage(workers, workdays, state, state.today), [workers, workdays, state]);
  const catalog = inventory?.products ?? [];
  const cells = rows.flatMap(row => row.cells);
  const received = cells.filter(cell => cell.status === 'on_time' || cell.status === 'late').length;
  const late = cells.filter(cell => cell.status === 'late').length;
  const pending = rows.flatMap(row => row.missing.map(date => ({ worker: row.worker, date })))
    .sort((a, b) => a.date.localeCompare(b.date));
  const expected = received + pending.length;
  const log = state.imported
    .map(workday => ({ workday, receipt: state.receipts[workday.shift.id] }))
    .reverse();
  const [logWorker, setLogWorker] = useState('');
  const [logLimit, setLogLimit] = useState(RECEPTION_PAGE);
  const logPage = pageLog(log, logWorker || null, logLimit);
  // «Ver detalle» del resumen de recepción llega con #registro-recepcion: se baja hasta el registro.
  const logRef = useRef<HTMLElement | null>(null);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === '#registro-recepcion') logRef.current?.scrollIntoView?.({ block: 'start' });
  }, [hash, log.length]);

  const readFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsReading(true);
    setNotice(null);
    try {
      const loaded: ImportFile[] = await Promise.all(Array.from(files).map(async file => {
        try {
          return { fileName: file.name, raw: JSON.parse(await file.text()) as unknown };
        } catch (cause) {
          return { fileName: file.name, raw: undefined, parseError: cause instanceof Error ? cause.message : String(cause) };
        }
      }));
      await openImportFiles(loaded);
    } finally {
      setIsReading(false);
    }
  };

  const loadFromDrive = async (): Promise<string> => {
    setIsReading(true);
    setNotice(null);
    setProblems([]);
    try {
      await onDriveScan();
      const fetched = await fetchDriveFiles();
      if (fetched.length === 0) {
        setNotice('No hay archivos nuevos en Drive.');
        return 'Sin novedades: no hay archivos nuevos';
      }
      await openImportFiles(toImportFiles(fetched));
      setDriveFiles(fetched);
      return `${fetched.length} archivo(s) listos para revisar`;
    } finally {
      setIsReading(false);
    }
  };

  const openImportFiles = async (loaded: ImportFile[]) => {
    setDriveFiles([]);
    {
      const { files: opened, signedByExportId } = unwrapSignedFiles(expandBundles(loaded));
      // Un vendedor nuevo no se rechaza: queda registrado al guardar su jornada.
      const nextPreview = previewImport(opened, workdays, catalog, { registeredWorkerIds: registeredIds, baseId: inventory?.base_id });
      setSignedFiles(signedByExportId);
      setSignatures({});
      setPreview(nextPreview);
      await inspectSignatures(nextPreview.accepted, signedByExportId);
    }
  };

  const inspectSignatures = async (
    accepted: WorkdayExport[],
    signed: Map<string, SignedWorkdayFile> = signedFiles,
  ) => {
    const entries = await Promise.all(accepted.map(async workday => {
      try {
        return [workday.export_id, await inspectWorkdayFile(signed.get(workday.export_id) ?? workday)] as const;
      } catch (cause) {
        return [workday.export_id, {
          signed: signed.has(workday.export_id), device_id: null, fingerprint: null, public_key: null,
          device_status: null, require_signature: false, accepted: false, message: String(cause),
        } satisfies SignatureInspection] as const;
      }
    }));
    setSignatures(Object.fromEntries(entries));
  };

  const pairDevice = async (workday: WorkdayExport, inspection: SignatureInspection) => {
    if (!inspection.device_id || !inspection.public_key || !preview) return;
    await pairWorkdayDevice({
      device_id: inspection.device_id,
      public_key: inspection.public_key,
      label: `Celular de ${workday.worker.name}`,
    });
    setDevicesVersion(version => version + 1);
    await inspectSignatures(preview.accepted);
    return `Celular de ${workday.worker.name} vinculado (huella ${inspection.fingerprint})`;
  };

  /** El celular cambió de clave (reinstalado): se reemplaza la anterior. */
  const acceptDevice = async (workday: WorkdayExport, inspection: SignatureInspection) => {
    if (!preview) return;
    await trustDevice(inspection, workday.worker.name);
    setDevicesVersion(version => version + 1);
    await inspectSignatures(preview.accepted);
    return `Celular aceptado (huella ${inspection.fingerprint})`;
  };

  const describePrice = (warning: PriceWarning, reference: string | null) => {
    const product = priceProduct(warning);
    const against = PRICE_REFERENCE_LABEL[reference ?? ''] ?? 'el precio de referencia';
    return warning.expected_price === null
      ? `Factura ${warning.source_invoice}: ${product} no estaba en ${against}; se vendió a ${formatMoney(warning.received_price)}.`
      : `Factura ${warning.source_invoice}: ${product} × ${warning.quantity} a ${formatMoney(warning.received_price)}; según ${against} era ${formatMoney(warning.expected_price)}.`;
  };

  const describeUnits = (warning: UnitsWarning) =>
    `Factura ${warning.source_invoice}: ${warning.barcode} × ${warning.quantity} se descontó con ${warning.current_units} unidades por presentación, pero antes se vendía con ${warning.previous_units}. Revisa el inventario.`;

  const confirm = async (): Promise<string | void> => {
    if (!preview || preview.accepted.length === 0) return;
    setProblems([]);
    setNotice(null);
    setIsSaving(true);
    setPriceNotes([]);
    setRestock(null);
    const failures: string[] = [];
    const notes: string[] = [];
    let saved = 0;
    const belowZero = new Map<string, { barcode: string; name: string; stock: number }>();
    const outcomes = new Map<string, ExportResult>();
    const known: { reason: string }[] = [];
    for (const workday of preview.accepted) {
      const label = `${workday.worker.name} · ${shortDate(workdayDate(workday))}`;
      try {
        const report = await importWorkdaySales(signedFiles.get(workday.export_id) ?? workday);
        outcomes.set(workday.export_id, resultOfReport(report));
        saved += report.replayed ? 0 : report.imported.length;
        if (!report.replayed) {
          known.push(...report.skipped);
          report.negative_stock.forEach(item => belowZero.set(item.barcode, item));
        }
        if (!report.replayed) {
          notes.push(...report.price_warnings.map(warning => `${label} · ${describePrice(warning, report.price_reference)}`));
          notes.push(...(report.units_warnings ?? []).map(warning => `${label} · ${describeUnits(warning)}`));
          notes.push(...(report.credit?.warnings ?? []).map(([, id, text]) => `${label} · fiado ${id}: ${text}`));
        }
        // Un abono o fiado que no se pudo registrar es plata que el vendedor tiene: no puede pasar sin aviso.
        if (!report.replayed) {
          failures.push(...(report.credit?.rejected ?? []).map(([kind, id, reason]) =>
            `${label}: ${kind === 'payment' ? 'abono NO registrado (revisa el dinero con el vendedor)' : 'fiado NO registrado'} ${id}: ${reason}`));
        }
        failures.push(...report.rejected.map(item =>
          `${label}: ${item.reason}${item.retryable ? '' : ' (dato inválido en el archivo: corrígelo en el celular)'}`));
      } catch (cause) {
        failures.push(`${label}: ${String(cause)}`);
        outcomes.set(workday.export_id, resultOfError(cause));
      }
    }
    // Las que tuvieron problemas siguen pendientes, para poder cargarlas de nuevo.
    await onReload();
    await loadInventory();
    if (driveFiles.length > 0) {
      try {
        await ackDriveFiles(buildAcks(driveFiles, preview.items, outcomes, await unresolvedExports(preview.items)));
      } catch (cause) {
        failures.push(`No se pudo confirmar en Drive: ${String(cause)}`);
      }
      setDriveFiles([]);
      await onDriveScan();
    }
    setProblems(failures);
    setPriceNotes(notes);
    const restockRows = buildRestockRows([...belowZero.values()], preview.stockImpact);
    setRestock(restockRows.length > 0
      ? { rows: restockRows, summary: summarizeRestock(restockRows, saved, preview.accepted.map(workdayDate)) }
      : null);
    setNotice(`${saved} venta(s) guardada(s) en la base de datos. ${knownSalesNotice(known)}${failures.length > 0 ? ' Lo pendiente queda en la pestaña «Ventas por resolver».' : ''}`);
    setPreview(null);
    setIsSaving(false);
    if (saved === 0 && failures.length > 0) {
      throw new Error(`No se guardó ninguna venta; ${failures.length} problema(s) (quedan en «Ventas por resolver»)`);
    }
    return `${saved} venta(s) guardada(s)${failures.length > 0 ? `; ${failures.length} problema(s) quedan por resolver` : ''}`;
  };

  const blockedBySignature = preview !== null && preview.accepted.some(workday => {
    const inspection = signatures[workday.export_id];
    return !inspection || !inspection.accepted;
  });

  const clickCell = (workerId: string, cell: DayCell) => {
    if (cell.workdays.length > 0) onOpenDay(workerId, cell.date);
    else if (cell.status === 'excused') onToggleAbsence(workerId, cell.date);
  };

  const downloadInventory = async (): Promise<string> => {
    setProblems([]);
    const snapshot = await getInventorySnapshot();
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    const name = fileName('Inventario', fileMoment(), 'json', settings?.business_name);
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    const skipped = snapshot.skipped_without_barcode;
    setNotice(`Se generó ${name}. Envíalo a tus trabajadores.${skipped ? ` ${skipped} producto(s) sin código de barras no se incluyeron.` : ''}`);
    return `Inventario descargado: ${snapshot.products.length} producto(s)${skipped ? `, ${skipped} sin código omitidos` : ''}`;
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragging(false);
    void readFiles(event.dataTransfer.files);
  };

  return (
    <div className="sync">
      <div className="sync-stats">
        <article title="Jornadas recibidas sobre las esperadas en los últimos 10 días (no cuenta hoy ni domingos ni días marcados como no trabajados)"><span>Al día (últimos 10 días)</span><strong>{expected > 0 ? Math.round((received / expected) * 100) : 100}%</strong><small>{received} de {expected} jornadas esperadas</small></article>
        <article className={pending.length > 0 ? 'sync-stat--alert' : ''}><span>Pendientes</span><strong>{pending.length}</strong><small>días sin archivo</small></article>
        <article><span>Llegaron tarde</span><strong>{late}</strong><small>recibidas después del día siguiente</small></article>
      </div>

      <SyncHealthCard
        drive={drive}
        inventory={inventory}
        workers={workers}
        state={state}
        workdays={workdays}
        onGoTo={section => onGoTo?.(section)}
        onScan={onDriveScan}
      />

      <DriveSyncPanel
        status={drive}
        busy={isReading}
        onChange={onDriveChange}
        onScan={onDriveScan}
        onLoad={loadFromDrive}
      />


      <ActionStatus state={importAction.state} message={importAction.message} />
      {notice && <p className="sync-notice" role="status">{notice}</p>}
      {restock && <RestockPanel rows={restock.rows} summary={restock.summary} businessName={settings?.business_name} />}
      {priceNotes.length > 0 && (
        <section className="sync-card">
          <header><div><h2>Precios distintos a los de referencia</h2><p>Las ventas se guardaron. Revisa si el precio fue autorizado.</p></div></header>
          <ul className="sync-list">
            {priceNotes.map(note => <li key={note}><small className="sync-warning">{note}</small></li>)}
          </ul>
        </section>
      )}
      {problems.length > 0 && (
        <ul className="sync-list" role="alert">
          {problems.map(problem => <li key={problem}><small className="sync-error">{problem}</small></li>)}
        </ul>
      )}

      {preview && (
        <section className="sync-card">
          <header><div><h2>Revisa antes de agregar</h2><p>Se pueden agregar {preview.accepted.length} de {preview.items.length}</p></div></header>
          <ul className="sync-list">
            {preview.items.map((item, index) => (
              <li key={`${item.fileName}-${index}`}>
                <span className={`sync-pill sync-pill--${item.status}`}>{PREVIEW_LABEL[item.status]}</span>
                <div>
                  <strong>{item.workday ? `${item.workday.worker.name} · ${shortDate(workdayDate(item.workday))}` : item.fileName}</strong>
                  <small>{item.fileName}{item.stats ? ` · ${item.stats.visits} visitas · ${formatMoney(item.stats.salesTotal)}` : ''}</small>
                  {item.reason && <small>{item.reason}</small>}
                  {item.errors.slice(0, 3).map(message => <small className="sync-error" key={message}>{message}</small>)}
                  {item.warnings.slice(0, 3).map(message => <small className="sync-warning" key={message}>{message}</small>)}
                  {item.workday && signatures[item.workday.export_id] && (() => {
                    const workday = item.workday;
                    const inspection = signatures[workday.export_id];
                    const tone = !inspection.accepted ? 'sync-error' : inspection.signed ? 'sync-ok' : 'sync-warning';
                    return (
                      <>
                        <small className={tone}>{inspection.signed ? '🔒 ' : ''}{inspection.message}</small>
                        {inspection.device_status === 'key_mismatch' && (
                          <button type="button" className="workers-button workers-button--primary action-btn" disabled={deviceAction.pending} aria-busy={deviceAction.pending}
                            onClick={() => void deviceAction.run(() => acceptDevice(workday, inspection), { errorPrefix: 'No se pudo aceptar el celular' })}>
                            {deviceAction.pending && <ActionSpinner />}
                            <span>{deviceAction.pending ? 'Aceptando…' : `Aceptar este celular (huella ${inspection.fingerprint})`}</span>
                          </button>
                        )}
                        {(inspection.device_status === 'unpaired' || inspection.device_status === 'revoked') && (
                          <button type="button" className="workers-button action-btn" disabled={deviceAction.pending} aria-busy={deviceAction.pending}
                            onClick={() => void deviceAction.run(() => pairDevice(workday, inspection), { errorPrefix: 'No se pudo vincular el celular' })}>
                            {deviceAction.pending && <ActionSpinner />}
                            <span>{deviceAction.pending ? 'Vinculando…' : `Vincular este celular (huella ${inspection.fingerprint})`}</span>
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              </li>
            ))}
          </ul>
          <ActionStatus state={deviceAction.state} message={deviceAction.message} />
          {preview.stockImpact.length > 0 && (
            <p className="sync-impact">
              Inventario: {preview.stockImpact.map(row => `${row.name} −${row.quantity}${row.negative ? ' (queda en negativo)' : ''}`).join(' · ')}
            </p>
          )}
          <div className="sync-actions">
            <button type="button" className="workers-button workers-button--primary action-btn" disabled={isSaving || importAction.pending || preview.accepted.length === 0 || blockedBySignature} aria-busy={isSaving}
              onClick={() => void importAction.run(async () => { try { return await confirm(); } finally { setIsSaving(false); } }, { errorPrefix: 'No se pudo importar' })}>
              {(isSaving || importAction.pending) && <ActionSpinner />}
              <span>{isSaving || importAction.pending ? 'Guardando…' : `Agregar ${preview.accepted.length} jornada(s)`}</span>
            </button>
            <button type="button" className="workers-button" onClick={() => { setPreview(null); setDriveFiles([]); }}>Cancelar</button>
          </div>
        </section>
      )}

      <section className="sync-card">
        <header>
          <div><h2>Seguimiento por día</h2><p>Últimos 10 días. Toca un día recibido para ver su recorrido y ventas.</p></div>
          <div className="sync-legend">
            {(['on_time', 'late', 'missing', 'excused'] as const).map(status => (
              <span key={status}><i className={`sync-day--${status}`} />{STATUS[status].label}</span>
            ))}
          </div>
        </header>
        <div className="sync-grid-wrap">
          <table className="sync-grid">
            <thead>
              <tr><th>Trabajador</th>{rows[0]?.cells.map(cell => <th key={cell.date}><small>{weekday(cell.date)}</small>{shortDate(cell.date)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map(({ worker, cells: days }) => (
                <tr key={worker.id}>
                  <th scope="row">{worker.name}</th>
                  {days.map(cell => {
                    const total = cell.workdays.reduce((sum, item) => sum + computeWorkdayStats(item).salesTotal, 0);
                    const description = `${worker.name}, ${shortDate(cell.date)}: ${STATUS[cell.status].label}${total ? `, ${formatMoney(total)}` : ''}`;
                    return (
                      <td key={cell.date}>
                        <button
                          type="button"
                          className={`sync-day sync-day--${cell.status}`}
                          title={description}
                          aria-label={description}
                          disabled={cell.workdays.length === 0 && cell.status !== 'excused'}
                          onClick={() => clickCell(worker.id, cell)}
                        >
                          {STATUS[cell.status].mark}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="sync-columns">
        <section className="sync-card">
          <header><div><h2>Pendientes</h2><p>Pide el archivo, o marca que ese día no trabajó.</p></div></header>
          {pending.length === 0 ? <p className="sync-empty">Todo el equipo está al día.</p> : (
            <ul className="sync-list">
              {pending.map(({ worker, date }) => (
                <li key={dayKey(worker.id, date)}>
                  <span className="sync-pill sync-pill--invalid">{weekday(date)} {shortDate(date)}</span>
                  <div><strong>{worker.name}</strong></div>
                  <button type="button" className="workers-link-button" onClick={() => onToggleAbsence(worker.id, date)}>No trabajó</button>
                </li>
              ))}
            </ul>
          )}
        </section>

      </div>

      {log.length > 0 && (
        <section className="sync-card" id="registro-recepcion" ref={logRef}>
          <header>
            <div><h2>Registro de recepción</h2><p>Qué jornada llegó, de qué día y cuándo.</p></div>
            <label className="sync-log-filter">
              Vendedor{' '}
              <select value={logWorker} onChange={event => { setLogWorker(event.target.value); setLogLimit(RECEPTION_PAGE); }}>
                <option value="">Todos</option>
                {workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
              </select>
            </label>
          </header>
          {editCountsFailed && <p className="read-error" role="status">No se pudo leer las ediciones de cada jornada; las marcas de edición pueden faltar.</p>}
          {logPage.rows.length === 0 ? <p className="sync-empty">Este vendedor no tiene jornadas recibidas.</p> : (
            <ul className="sync-list">
              {logPage.rows.map(({ workday, receipt }) => (
                <li key={workday.shift.id}>
                  <span className="sync-pill sync-pill--ready">{shortDate(workdayDate(workday))}</span>
                  <div>
                    <strong>{workday.worker.name}</strong>
                    <small>Recibida el {receipt ? shortDate(receipt.receivedOn) : '—'}</small>
                    <EditChips counts={editCounts.get(`${workday.source.device_id}|${workday.export_id}`)} />
                  </div>
                  <button type="button" className="workers-link-button" onClick={() => onOpenDay(workday.worker.id, workdayDate(workday))}>Ver día</button>
                </li>
              ))}
            </ul>
          )}
          {logPage.total > logPage.rows.length && (
            <div className="sync-actions">
              <button type="button" className="workers-button" onClick={() => setLogLimit(limit => limit + RECEPTION_PAGE)}>
                Mostrar más ({logPage.total - logPage.rows.length} restantes)
              </button>
            </div>
          )}
        </section>
      )}

      <details className="sync-more sync-card">
        <summary>Importar a mano (solo si la recepción automática falló): archivos, inventario y celulares</summary>
      <label
        className={`sync-drop ${isDragging ? 'sync-drop--active' : ''}`}
        onDragOver={event => { event.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={drop}
      >
        <strong>{isReading ? 'Leyendo archivos…' : 'Arrastra aquí los archivos JSON, o haz clic para elegirlos'}</strong>
        <span>De cualquier trabajador y de cualquier fecha, varios a la vez. El sistema los ubica en su día y no duplica los repetidos.</span>
        <input
          type="file"
          accept=".json,application/json"
          multiple
          disabled={isReading}
          onChange={event => { void readFiles(event.target.files); event.target.value = ''; }}
        />
      </label>
        <section className="sync-card">
          <header><div><h2>Enviar inventario</h2><p>El camino de vuelta: un archivo con las existencias actuales.</p></div></header>
          <ul className="sync-stock">
            {catalog.map(item => (
              <li key={item.barcode}><span>{item.name}</span><strong className={item.stock < 0 ? 'sync-error' : ''}>{item.stock} u</strong></li>
            ))}
          </ul>
          {pending.length > 0 && <p className="sync-impact">Ojo: faltan {pending.length} jornada(s), así que el stock real puede ser menor.</p>}
          <div className="sync-actions">
            <ActionButton className="workers-button workers-button--primary" action={downloadInventory} pendingLabel="Generando…" errorPrefix="No se pudo generar el inventario">Descargar inventario (JSON)</ActionButton>
          </div>
        </section>
      <WorkdayDevices version={devicesVersion} />
      </details>
    </div>
  );
}
