import { useEffect, useState } from 'react';
import { listCustomers, updateCustomer } from '../../services/customers.service';
import type { CustomerOverview } from '../../types/customers';
import { errorMessage } from '../../utils/audit';
import { cargarExtras, planUnificar, type CambioMunicipio } from '../../utils/municipios';
import { actorField } from '../../utils/preferences';

interface Props {
  onClose: () => void;
  onDone: (changed: number) => void;
}

/** Vista previa de «Unificar municipios»: nada se guarda hasta pulsar «Aplicar». */
export function UnifyMunicipalities({ onClose, onDone }: Props) {
  const [customers, setCustomers] = useState<CustomerOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const all: CustomerOverview[] = [];
      for (let page = 1; ; page += 1) {
        const response = await listCustomers({ page, page_size: 100 });
        all.push(...response.data);
        if (page >= response.total_pages) break;
      }
      if (!cancelled) setCustomers(all);
    })().catch(cause => { if (!cancelled) setError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, []);

  const changes: CambioMunicipio[] = customers ? planUnificar(customers, cargarExtras()) : [];
  const nameOf = (id: number) => customers?.find(customer => customer.id === id)?.name ?? `#${id}`;

  const apply = async () => {
    if (!customers || applying) return;
    setApplying(true);
    setError(null);
    let done = 0;
    try {
      for (const change of changes) {
        const c = customers.find(customer => customer.id === change.id);
        if (!c) continue;
        await updateCustomer(c.id, {
          name: c.name, document_type: c.document_type, document_number: c.document_number,
          phone: c.phone, email: c.email, address: change.despues,
          latitude: c.latitude, longitude: c.longitude, notes: c.notes,
          ...actorField('updated_by'),
        });
        done += 1;
      }
      onDone(done);
    } catch (cause) {
      setError(`Se aplicaron ${done} de ${changes.length}. ${errorMessage(cause)}`);
      setApplying(false);
    }
  };

  return (
    <div className="customer-form">
      {error && <div className="customer-form-error" role="alert">{error}</div>}
      {!customers && !error && <p role="status">Revisando clientes…</p>}
      {customers && changes.length === 0 && (
        <p role="status">Todos los municipios ya están escritos igual. No hay nada que unificar.</p>
      )}
      {customers && changes.length > 0 && (
        <>
          <p>
            Estas {changes.length} direcciones cambiarían a la forma estándar del municipio.
            Las que no tienen municipio o tienen uno desconocido no se tocan.
          </p>
          <table className="customers-table" aria-label="Cambios propuestos">
            <thead><tr><th>Cliente</th><th>Ahora</th><th>Quedaría</th></tr></thead>
            <tbody>
              {changes.map(change => (
                <tr key={change.id}>
                  <td>{nameOf(change.id)}</td><td>{change.antes}</td><td>{change.despues}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <div className="customer-form-actions">
        <button type="button" className="customers-btn" onClick={onClose} disabled={applying}>
          {changes.length > 0 ? 'Cancelar' : 'Cerrar'}
        </button>
        {changes.length > 0 && (
          <button type="button" className="customers-btn customers-btn-primary" onClick={() => void apply()} disabled={applying}>
            {applying ? 'Aplicando…' : `Aplicar ${changes.length} cambios`}
          </button>
        )}
      </div>
    </div>
  );
}
