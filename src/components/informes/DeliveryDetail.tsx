import type { AgendaEntry, AgendaItem } from '../../utils/agenda';
import { ActionButton } from '../ui/ActionButton';
import type { ActionResult } from '../../utils/actionRunner';
import { openExternal } from '../../utils/openExternal';
import { formatMilli, mapsUrl, orderedMilli, telUrl } from '../../utils/deliveryDetail';
import { computeTruckLoad } from '../../utils/truckLoad';
import { computeCloseSummary } from '../../utils/closeSummary';
import { DELIVERY_REASON_LABEL, DELIVERY_REASONS, type DeliveryResultRecord } from '../../utils/deliveryResults';
import { formatMoney } from '../../utils/format';

/** Abre un enlace ya validado por `isAllowedContactUrl` (dentro de `openExternal`) y devuelve el resultado para el botón. */
const openLink = (url: string, done: string) => async (): Promise<ActionResult> => {
  const result = await openExternal(url);
  return result.ok ? done : { message: result.error, failed: true };
};

/** Renglones del pedido, «Llamar» y «Abrir en Maps». Solo se dibuja con la capacidad `deliveryDetail` encendida. */
export function DeliveryDetail({ entry }: { entry: AgendaEntry }) {
  const tel = telUrl(entry.phone);
  const maps = mapsUrl(entry);
  const lines = entry.items ?? [];
  if (!tel && !maps && lines.length === 0 && !entry.itemsTruncated && !entry.itemsInvalid) {
    return <small className="informes-hint">Detalle del pedido: se carga el día antes.</small>;
  }
  return (
    <div className="agenda-detail">
      {entry.address && <small>{entry.address}</small>}
      {lines.length > 0 && (
        <ul className="agenda-detail__lines" aria-label="Renglones del pedido">
          {lines.map(line => <li key={line.lineId}><b className="informes-num">{formatMilli(orderedMilli(line))}</b> {line.name}</li>)}
        </ul>
      )}
      {entry.itemsTruncated && <small className="informes-hint" role="status">Pedido con muchos renglones: ve el pedido completo en el PC.</small>}
      {!!entry.itemsInvalid && <small className="informes-hint" role="status">{entry.itemsInvalid} renglones no legibles.</small>}
      {(tel || maps) && (
        <div className="agenda-detail__links">
          {tel && <ActionButton className="informes-btn agenda-btn" label="Llamar" pendingLabel="Abriendo…" onAction={openLink(tel, 'Abriendo el teléfono')} />}
          {maps && <ActionButton className="informes-btn agenda-btn" label="Abrir en Maps" pendingLabel="Abriendo…" onAction={openLink(maps, 'Abriendo el mapa')} />}
        </div>
      )}
    </div>
  );
}

/** Carga total del camión de hoy, calculada en el celular. */
export function TruckLoadCard({ items, results }: { items: readonly AgendaItem[]; results: readonly DeliveryResultRecord[] }) {
  const load = computeTruckLoad(items, results);
  if (load.orders === 0) return null;
  return (
    <section className="informes-card agenda-summary" aria-label="Carga del camión">
      <h2>Carga del camión</h2>
      {load.lines.length === 0
        ? <p className="informes-hint">El detalle de los pedidos aún no llegó a este celular.</p>
        : (
          <dl>
            {load.lines.map(line => (
              <div key={line.key} style={{ display: 'contents' }}>
                <dt>{line.name}</dt>
                <dd className="informes-num">{formatMilli(line.onTruck)}{line.onTruck !== line.total ? ` de ${formatMilli(line.total)}` : ''}</dd>
              </div>
            ))}
          </dl>
        )}
      {load.withoutDetail > 0 && (
        <p className="informes-note informes-note--warn" role="status">
          Carga incompleta: faltan {load.withoutDetail} {load.withoutDetail === 1 ? 'pedido' : 'pedidos'} sin detalle.
        </p>
      )}
      {load.partialDetail > 0 && <p className="informes-hint">Hay pedidos con renglones que no se pudieron leer o recortados.</p>}
    </section>
  );
}

/** Resumen de cierre del día del entregador. */
export function CloseSummaryCard({ items, results }: { items: readonly AgendaItem[]; results: readonly DeliveryResultRecord[] }) {
  const summary = computeCloseSummary(items, results);
  if (summary.total === 0) return null;
  return (
    <section className="informes-card agenda-summary" aria-label="Resumen del día">
      <h2>Resumen del día</h2>
      <dl>
        <dt>Entregas</dt><dd className="informes-num">{summary.total}</dd>
        <dt>Entregadas</dt><dd className="informes-num">{summary.delivered}</dd>
        {summary.partial > 0 && <><dt>— con faltantes</dt><dd className="informes-num">{summary.partial}</dd></>}
        <dt>No entregadas</dt><dd className="informes-num">{summary.notDelivered}</dd>
        {DELIVERY_REASONS.filter(reason => summary.byReason[reason]).map(reason => (
          <div key={reason} style={{ display: 'contents' }}><dt>— {DELIVERY_REASON_LABEL[reason]}</dt><dd className="informes-num">{summary.byReason[reason]}</dd></div>
        ))}
        <dt>Pendientes</dt><dd className="informes-num">{summary.pending}</dd>
        <dt>Cobrado</dt><dd className="informes-num">{formatMoney(summary.collected)}</dd>
        <dt>Por cobrar de lo entregado</dt><dd className="informes-num">{formatMoney(summary.toCollect)}</dd>
        {summary.overCollected > 0 && <><dt>Cobrado de más</dt><dd className="informes-num">{formatMoney(summary.overCollected)}</dd></>}
      </dl>
    </section>
  );
}
