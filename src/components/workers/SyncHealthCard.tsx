import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import { listDeliveryResultRejections } from '../../services/deliveryResults.service';
import { getRelayStatus, type RelayStatus } from '../../services/relay.service';
import { listSaleEdits } from '../../services/saleEdits.service';
import { getAppliedProgress, listPendingSales, type DeviceProgress, type InventorySnapshot, type PendingSale } from '../../services/workdayImport.service';
import { appliedLines } from '../../utils/appliedProgress';
import type { DriveScanOutcome, DriveStatus } from '../../services/driveSync.service';
import type { WorkdayExport } from '../../types/workforce';
import type { SyncState } from '../../utils/workdaySync';
import {
  buildSyncOverview, LIGHT_LABEL, type Light, type OverviewInput, type Overview, type Row, type SyncSection,
} from '../../utils/syncHealth';
import './SyncHealthCard.css';

interface Extra {
  relay: RelayStatus | null;
  pending: PendingSale[];
  results: { workerId: string }[];
  edits: { workerId: string | null }[];
  applied: DeviceProgress[];
  /** Lecturas que fallaron en la última revisión. */
  unread: string[];
}

const NO_EXTRA: Extra = { relay: null, pending: [], results: [], edits: [], applied: [], unread: [] };

export interface SyncHealthProps {
  drive: DriveStatus | null;
  inventory: InventorySnapshot | null;
  workers: { id: string; name: string }[];
  state: SyncState;
  workdays: WorkdayExport[];
  onGoTo: (section: SyncSection) => void;
  onScan: () => Promise<DriveScanOutcome | void>;
}

function LightDot({ light }: { light: Light }) {
  return <span className={`sync-light sync-light--${light}`} role="img" aria-label={LIGHT_LABEL[light]} title={LIGHT_LABEL[light]} />;
}

function RowView({ row, onGoTo }: { row: Row; onGoTo: (section: SyncSection) => void }) {
  return (
    <li className="sync-health__row">
      <LightDot light={row.light} />
      <div>
        <strong>{row.label}</strong>
        <p>{row.summary}</p>
        {row.details.length > 0 && (
          <details>
            <summary>Ver detalle</summary>
            <ul>{row.details.map(line => <li key={line}>{line}</li>)}</ul>
          </details>
        )}
      </div>
      {row.goTo && (
        <button type="button" className="workers-link-button" onClick={() => onGoTo(row.goTo!.section)}>{row.goTo.label}</button>
      )}
    </li>
  );
}

/** Vista pura (se prueba sin Tauri). */
export function SyncHealthView({ overview, onGoTo, onRefresh, appliedNotes = [] }: {
  overview: Overview; onGoTo: (section: SyncSection) => void; onRefresh?: () => Promise<string>; appliedNotes?: string[];
}) {
  const { storage } = overview;
  return (
    <section className="sync-card sync-health" aria-label="Estado de sincronización">
      <div className="sync-health__top">
        <div className="sync-health__headline" role="status">
          <LightDot light={overview.light} />
          <span>{overview.headline}</span>
        </div>
        {onRefresh && (
          <ActionButton className="workers-button" action={onRefresh} pendingLabel="Revisando…" errorPrefix="No se pudo revisar">Revisar ahora</ActionButton>
        )}
      </div>
      <h3>Canales</h3>
      <ul className="sync-health__rows">{overview.channels.map(row => <RowView key={row.key} row={row} onGoTo={onGoTo} />)}</ul>
      {storage && (
        <div>
          <div className={`sync-health__bar${storage.critical ? ' sync-health__bar--critical' : storage.warn ? ' sync-health__bar--warn' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={storage.pct} aria-label="Almacenamiento del relé">
            <span style={{ width: `${storage.pct}%` }} />
          </div>
          <p className="sync-health__note">{storage.text}</p>
        </div>
      )}
      <h3>Inventario</h3>
      <ul className="sync-health__rows"><RowView row={overview.inventory} onGoTo={onGoTo} /></ul>
      <p className="sync-health__publish" role="status" aria-label="Confirmación de inventario publicado">
        <strong>{overview.publication.line ?? 'Aún no se ha publicado el inventario'}</strong>
        <span className="sync-health__note"> · {overview.publication.applied}</span>
      </p>
      {appliedNotes.length > 0 && (
        <ul className="sync-health__caps" aria-label="Ventas incluidas en el inventario">
          {appliedNotes.map(line => <li key={line}>{line}</li>)}
        </ul>
      )}
      <h3>Por vendedor</h3>
      {overview.workers.length === 0
        ? <p className="sync-health__note">No hay vendedores registrados.</p>
        : <ul className="sync-health__rows">{overview.workers.map(row => <RowView key={row.key} row={row} onGoTo={onGoTo} />)}</ul>}
      <h3>Qué funciones admite este PC</h3>
      <ul className="sync-health__caps">
        {overview.capabilities.map(cap => (
          <li key={cap.key}>{cap.label}: {cap.state === 'on' ? 'sí' : cap.state === 'off' ? 'no' : 'no disponible'}</li>
        ))}
      </ul>
      <p className="sync-health__note">
        Datos que hoy no llegan a esta pantalla (pendiente de backend): funciones del PC, almacenamiento del relé y qué versión del inventario aplicó cada celular.
      </p>
    </section>
  );
}

/** Tarjeta «Estado de sincronización»: reúne lo que ya existe y lo pinta como semáforo. */
export function SyncHealthCard({ drive, inventory, workers, state, workdays, onGoTo, onScan }: SyncHealthProps) {
  const [extra, setExtra] = useState<Extra>(NO_EXTRA);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (relayActive: boolean) => {
    const unread: string[] = [];
    const read = <T,>(promise: Promise<T[]>, label: string): Promise<T[]> =>
      promise.catch(() => { unread.push(label); return []; });
    const [relay, pending, results, edits, applied] = await Promise.all([
      relayActive ? getRelayStatus().catch(() => null) : Promise.resolve(null),
      read(listPendingSales(), 'ventas por resolver'),
      read(listDeliveryResultRejections(false), 'resultados de entrega'),
      read(listSaleEdits({ status: 'open', limit: 500 }), 'ediciones de ventas'),
      getAppliedProgress().catch(() => [] as DeviceProgress[]),
    ]);
    setExtra({
      relay, pending,
      results: results.map(item => ({ workerId: item.worker_id })),
      edits: edits.map(item => ({ workerId: item.worker_id })),
      applied,
      unread,
    });
    setNow(Date.now());
  }, []);

  const relayActive = drive?.relayActive === true;
  useEffect(() => { void load(relayActive); }, [load, relayActive, workdays]);

  const overview = useMemo(() => {
    const input: OverviewInput = {
      now,
      today: state.today,
      drive,
      relay: extra.relay,
      inventory: inventory ? {
        products: inventory.products.length,
        generatedOn: inventory.generated_on ?? null,
        skippedWithoutBarcode: inventory.skipped_without_barcode,
        snapshotSeq: inventory.snapshot_seq ?? null,
        generatedAt: inventory.generated_at ?? null,
      } : null,
      workers: workers.map(worker => ({ id: worker.id, name: worker.name })),
      workdays: workdays.map(day => ({
        workerId: day.worker.id, deviceId: day.source.device_id, exportId: day.export_id, date: day.shift.opened_at.slice(0, 10),
        receivedOn: state.receipts[day.shift.id]?.receivedOn ?? null,
      })),
      pendingSales: extra.pending.map(sale => ({
        deviceId: sale.device_id, exportId: sale.export_id, workerName: sale.worker_name, retryable: sale.retryable,
      })),
      deliveryRejections: extra.results,
      openEdits: extra.edits,
      unread: extra.unread,
      // Ningún comando entrega hoy las capacidades que declara el PC a la pantalla: «no disponible».
      capabilities: null,
    };
    return buildSyncOverview(input);
  }, [now, state, drive, extra, inventory, workers, workdays]);

  const refresh = async () => {
    const outcome = await onScan();
    if (outcome?.error) throw new Error(outcome.error);
    await load(relayActive);
    return 'Estado actualizado';
  };

  const appliedNotes = useMemo(() => appliedLines(extra.applied, workers), [extra.applied, workers]);

  return <SyncHealthView overview={overview} onGoTo={onGoTo} onRefresh={refresh} appliedNotes={appliedNotes} />;
}
