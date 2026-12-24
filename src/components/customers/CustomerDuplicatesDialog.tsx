import { useCallback, useEffect, useState } from 'react';
import { findDuplicateCustomers, mergeCustomers, type CustomerBrief, type DuplicateReport } from '../../services/customers.service';
import { errorMessage } from '../../utils/audit';
import { askConfirm } from '../../utils/confirm';
import { mergeSummary, reasonText, suggestKeep } from '../../utils/customerDuplicates';
import { actorField } from '../../utils/preferences';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';

interface Props {
  onClose: () => void;
  /** Tras una fusión (para refrescar la lista). */
  onMerged: (message: string) => void;
}

/**
 * ADM-14: clientes que parecen el mismo negocio (mismo teléfono o mismo nombre en el mismo municipio).
 * Fusionar pasa las ventas, los fiados y la ruta del duplicado al cliente que se conserva; nada se borra.
 */
export function CustomerDuplicatesDialog({ onClose, onMerged }: Props) {
  const [onlyNew, setOnlyNew] = useState(true);
  const [report, setReport] = useState<DuplicateReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState<Record<number, number>>({});

  const load = useCallback(() => {
    setError(null);
    findDuplicateCustomers(onlyNew ? 7 : null)
      .then(found => {
        setReport(found);
        const picks: Record<number, number> = {};
        found.groups.forEach((group, index) => {
          picks[index] = suggestKeep(found.customers.filter(c => group.members.includes(c.id)));
        });
        setKeep(picks);
      })
      .catch(cause => setError(errorMessage(cause)));
  }, [onlyNew]);
  useEffect(load, [load]);

  const byId = (id: number): CustomerBrief | undefined => report?.customers.find(c => c.id === id);

  const merge = async (groupIndex: number, dropId: number): Promise<string> => {
    const keepId = keep[groupIndex];
    const kept = byId(keepId);
    const dropped = byId(dropId);
    if (!kept || !dropped) throw new Error('No se encontró el cliente.');
    if (!(await askConfirm(`¿Fusionar «${dropped.name}» en «${kept.name}»? Sus ventas y fiados pasan a «${kept.name}» y «${dropped.name}» queda inactivo.`))) {
      return 'Fusión cancelada';
    }
    const result = await mergeCustomers({ keep_id: keepId, drop_id: dropId, ...actorField('performed_by') });
    const message = mergeSummary(result);
    onMerged(message);
    load();
    return message;
  };

  return (
    <Modal title="Clientes duplicados" onClose={onClose} width={900}>
      <div className="customers-duplicates">
        <p className="form-hint">
          Agrupa clientes con el mismo teléfono o el mismo nombre en el mismo municipio. Elige cuál conservar:
          al fusionar, sus ventas y fiados se juntan en ese cliente y el otro queda inactivo (nada se borra).
        </p>
        <label className="deliveries-inline">
          <input type="checkbox" checked={onlyNew} onChange={event => setOnlyNew(event.target.checked)} />
          {' '}Solo grupos con un cliente nuevo de esta semana
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        {report && report.groups.length === 0 && <p role="status">No hay clientes duplicados{onlyNew ? ' esta semana' : ''}.</p>}
        {report?.groups.map((group, index) => (
          <section key={group.members.join('-')} className="customers-duplicates-group" aria-label={`Grupo ${index + 1}`}>
            <strong>{`Grupo ${index + 1}`}</strong> <small>({reasonText(group)})</small>
            <ul className="agenda-list">
              {group.members.map(id => {
                const customer = byId(id);
                if (!customer) return null;
                return (
                  <li key={id}>
                    <label className="deliveries-inline">
                      <input type="radio" name={`keep-${index}`} checked={keep[index] === id}
                        onChange={() => setKeep(current => ({ ...current, [index]: id }))} />
                      {' '}<strong>{customer.name}</strong>
                      <small> · {customer.phone ?? 'sin teléfono'} · {customer.address ?? 'sin dirección'} · {customer.sales_count} ventas · {customer.fiados_count} fiados · creado {customer.created_at.slice(0, 10)} por {customer.created_by}</small>
                    </label>
                    {keep[index] !== id && (
                      <ActionButton className="btn" pendingLabel="Fusionando…" errorPrefix="No se pudo fusionar" action={() => merge(index, id)}>
                        Fusionar en el elegido
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <div className="deliveries-actions"><button type="button" className="btn" onClick={onClose}>Cerrar</button></div>
      </div>
    </Modal>
  );
}
