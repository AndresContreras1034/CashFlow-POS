import { knownSalesNotice } from '../../utils/pendingSales';
import { useSettings } from '../../context/AppContext';
import { fileMoment, fileName } from '../../utils/fileNames';
import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import {
  getInventorySnapshot, importWorkdaySales, inspectWorkdayFile, pairWorkdayDevice,
  type InventorySnapshot, type PriceWarning, type UnitsWarning, type SignatureInspection, type SignedWorkdayFile,
} from '../../services/workdayImport.service';
import { PRICE_REFERENCE_LABEL, unwrapSignedFiles } from '../../utils/workdaySignature';
import { trustDevice } from '../../services/autoImport';
import { WorkdayDevices } from './WorkdayDevices';
import { DriveSyncPanel } from './DriveSyncPanel';
import {
  ackDriveFiles, buildAcks, fetchDriveFiles, resultOfError, resultOfReport,
  toImportFiles, type DriveFile, type DriveStatus, type ExportResult,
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
import { buildRestockRows, summarizeRestock, type RestockRow, type RestockSummary } from '../../utils/restockOrder';
import './WorkdaySync.css';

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
  onDriveScan: () => Promise<void>;
}

export function WorkdaySync({ workers, registeredIds, workdays, state, onReload, onToggleAbsence, onOpenDay, drive, onDriveChange, onDriveScan }: Props) {
  const { settings } = useSettings();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [isReading, setIsReading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  // Archivo firmado original por export_id, y lo que dijo el PC de cada firma.
  const [signedFiles, setSignedFiles] = useState<Map<string, SignedWorkdayFile>>(new Map());
  const [signatures, setSignatures] = useState<Record<string, SignatureInspection>>({});
  const [priceNotes, setPriceNotes] = useState<string[]>([]);
  const [restock, setRestock] = useState<{ rows: RestockRow[]; summary: RestockSummary } | null>(null);
  const [devicesVersion, setDevicesVersion] = useState(0);
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
  const [inventory, setInventory] = useState<InventorySnapshot | null>(null);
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

  const loadFromDrive = async () => {
    setIsReading(true);
    setNotice(null);
    try {
      await onDriveScan();
      const fetched = await fetchDriveFiles();
      if (fetched.length === 0) {
        setNotice('No hay archivos nuevos en Drive.');
        return;
      }
      await openImportFiles(toImportFiles(fetched));
      setDriveFiles(fetched);
    } catch (cause) {
      setProblems([`No se pudo traer de Drive: ${String(cause)}`]);
    } finally {
      setIsReading(false);
    }
  };

  const openImportFiles = async (loaded: ImportFile[]) => {
    setDriveFiles([]);
    {
      const { files: opened, signedByExportId } = unwrapSignedFiles(expandBundles(loaded));
      // Un vendedor nuevo no se rechaza: queda registrado al guardar su jornada.
      const nextPreview = previewImport(opened, workdays, catalog, { registeredWorkerIds: registeredIds });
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
    try {
      await pairWorkdayDevice({
        device_id: inspection.device_id,
        public_key: inspection.public_key,
        label: `Celular de ${workday.worker.name}`,
      });
      setDevicesVersion(version => version + 1);
      await inspectSignatures(preview.accepted);
    } catch (cause) {
      setProblems([`No se pudo vincular el celular: ${String(cause)}`]);
    }
  };

  /** El celular cambió de clave (reinstalado): se reemplaza la anterior. */
  const acceptDevice = async (workday: WorkdayExport, inspection: SignatureInspection) => {
    if (!preview) return;
    try {
      await trustDevice(inspection, workday.worker.name);
      setDevicesVersion(version => version + 1);
      await inspectSignatures(preview.accepted);
    } catch (cause) {
      setProblems([`No se pudo aceptar el celular: ${String(cause)}`]);
    }
  };

  const describePrice = (warning: PriceWarning, reference: string | null) => {
    const against = PRICE_REFERENCE_LABEL[reference ?? ''] ?? 'el precio de referencia';
    return warning.expected_price === null
      ? `Factura ${warning.source_invoice}: ${warning.barcode} no estaba en ${against}; se vendió a ${formatMoney(warning.received_price)}.`
      : `Factura ${warning.source_invoice}: ${warning.barcode} × ${warning.quantity} a ${formatMoney(warning.received_price)}; según ${against} era ${formatMoney(warning.expected_price)}.`;
  };

  const describeUnits = (warning: UnitsWarning) =>
    `Factura ${warning.source_invoice}: ${warning.barcode} × ${warning.quantity} se descontó con ${warning.current_units} unidades por presentación, pero antes se vendía con ${warning.previous_units}. Revisa el inventario.`;

  const confirm = async () => {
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
        await ackDriveFiles(buildAcks(driveFiles, preview.items, outcomes));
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
  };

  const blockedBySignature = preview !== null && preview.accepted.some(workday => {
    const inspection = signatures[workday.export_id];
    return !inspection || !inspection.accepted;
  });

  const clickCell = (workerId: string, cell: DayCell) => {
    if (cell.workdays.length > 0) onOpenDay(workerId, cell.date);
    else if (cell.status === 'excused') onToggleAbsence(workerId, cell.date);
  };

  const downloadInventory = async () => {
    setProblems([]);
    let snapshot;
    try {
      snapshot = await getInventorySnapshot();
    } catch (cause) {
      setProblems([`No se pudo generar el inventario: ${String(cause)}`]);
      return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    const name = fileName('Inventario', fileMoment(), 'json', settings?.business_name);
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    const skipped = snapshot.skipped_without_barcode;
    setNotice(`Se generó ${name}. Envíalo a tus trabajadores.${skipped ? ` ${skipped} producto(s) sin código de barras no se incluyeron.` : ''}`);
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragging(false);
    void readFiles(event.dataTransfer.files);
  };

  return (
    <div className="sync">
      <div className="sync-stats">
        <article><span>Al día</span><strong>{expected > 0 ? Math.round((received / expected) * 100) : 100}%</strong><small>{received} de {expected} jornadas esperadas</small></article>
        <article className={pending.length > 0 ? 'sync-stat--alert' : ''}><span>Pendientes</span><strong>{pending.length}</strong><small>días sin archivo</small></article>
        <article><span>Llegaron tarde</span><strong>{late}</strong><small>recibidas después del día siguiente</small></article>
      </div>

      <DriveSyncPanel
        status={drive}
        busy={isReading}
        onChange={onDriveChange}
        onScan={onDriveScan}
        onLoad={() => void loadFromDrive()}
      />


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
                          <button type="button" className="workers-button workers-button--primary" onClick={() => void acceptDevice(workday, inspection)}>
                            Aceptar este celular (huella {inspection.fingerprint})
                          </button>
                        )}
                        {(inspection.device_status === 'unpaired' || inspection.device_status === 'revoked') && (
                          <button type="button" className="workers-button" onClick={() => void pairDevice(workday, inspection)}>
                            Vincular este celular (huella {inspection.fingerprint})
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>
              </li>
            ))}
          </ul>
          {preview.stockImpact.length > 0 && (
            <p className="sync-impact">
              Inventario: {preview.stockImpact.map(row => `${row.name} −${row.quantity}${row.negative ? ' (queda en negativo)' : ''}`).join(' · ')}
            </p>
          )}
          <div className="sync-actions">
            <button type="button" className="workers-button workers-button--primary" disabled={isSaving || preview.accepted.length === 0 || blockedBySignature} onClick={() => void confirm()}>{isSaving ? 'Guardando…' : `Agregar ${preview.accepted.length} jornada(s)`}</button>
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

      <details className="sync-more sync-card">
        <summary>Herramientas manuales: archivos a mano, inventario, celulares y registro</summary>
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
            <button type="button" className="workers-button workers-button--primary" onClick={() => void downloadInventory()}>Descargar inventario (JSON)</button>
          </div>
        </section>
      {log.length > 0 && (
        <section className="sync-card">
          <header>
            <div><h2>Registro de recepción</h2><p>Qué jornada llegó, de qué día y cuándo.</p></div>
          </header>
          <ul className="sync-list">
            {log.map(({ workday, receipt }) => (
              <li key={workday.shift.id}>
                <span className="sync-pill sync-pill--ready">{shortDate(workdayDate(workday))}</span>
                <div><strong>{workday.worker.name}</strong><small>Recibida el {receipt ? shortDate(receipt.receivedOn) : '—'}</small></div>
                <button type="button" className="workers-link-button" onClick={() => onOpenDay(workday.worker.id, workdayDate(workday))}>Ver día</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <WorkdayDevices version={devicesVersion} />
      </details>
    </div>
  );
}
