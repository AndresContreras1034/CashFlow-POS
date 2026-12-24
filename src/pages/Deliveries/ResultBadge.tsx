import type { DeliveryResult } from '../../services/agenda.service';
import { partialMissing, resultLabel, resultMoment, resultTone } from '../../utils/agenda';
import { formatMoney } from '../../utils/format';

/** Estado de una entrega en «Entregas de la semana»: entregada, no entregada (motivo) o pendiente. */
export function ResultBadge({ result }: { result: DeliveryResult | undefined }) {
  const when = result ? resultMoment(result.at) : '';
  return (
    <span className="deliveries-result">
      <span className={`agenda-chip agenda-chip--${resultTone(result)}`}>{resultLabel(result)}</span>
      {result && (
        <small className="deliveries-note">
          {result.worker_name}{when && ` · ${when}`}
          {result.collected ? ` · cobró ${formatMoney(result.collected)}` : ''}
          {result.partial && ` · ${partialMissing(result) || 'parcial'} (solo registro: no movió inventario ni deuda)`}
          {result.note ? ` · ${result.note}` : ''}
        </small>
      )}
    </span>
  );
}
