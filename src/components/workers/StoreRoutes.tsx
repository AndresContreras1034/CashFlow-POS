import type { PhoneLink } from '../../services/fieldTeam.service';
import { useMemo, useState } from 'react';
import type { WorkerProfile, WorkdayExport } from '../../types/workforce';
import { lastVisitByStore } from '../../utils/dailySales';
import { formatMoney } from '../../utils/format';
import { getWorkerRouteColor, UNASSIGNED_COLOR, type RouteStore } from '../../utils/routes';
import { WorkerStoresMap } from './WorkerStoresMap';
import './StoreRoutes.css';

/** `all`, `none` (sin vendedor) o el ID de un trabajador. */
export type StoreFilter = string;

interface Props {
  workers: WorkerProfile[];
  workdays: WorkdayExport[];
  stores: RouteStore[];
  phones: PhoneLink[];
  onAssign: (storeId: string, workerId: string | null) => void;
  filter: StoreFilter;
  onFilterChange: (filter: StoreFilter) => void;
}

const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function StoreRoutes({ workers, workdays, stores, phones, onAssign, filter, onFilterChange }: Props) {
  const [query, setQuery] = useState('');
  const [onlyFollowUp, setOnlyFollowUp] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const visits = useMemo(() => lastVisitByStore(stores, workdays), [stores, workdays]);
  const ownerOf = (storeId: string) => workers.find(
    worker => worker.id === stores.find(store => store.id === storeId)?.workerId,
  );
  const needsFollowUp = (storeId: string) => !visits.get(storeId)?.bought;

  const inFilter = useMemo(
    () => stores.filter(store => {
      const owner = workers.find(worker => worker.id === store.workerId);
      return filter === 'all' || (filter === 'none' ? !owner : owner?.id === filter);
    }),
    [stores, filter, workers],
  );
  const visible = useMemo(() => {
    const text = normalize(query.trim());
    return inFilter
      .filter(store => !text || normalize(`${store.name} ${store.municipality} ${store.address}`).includes(text))
      .filter(store => !onlyFollowUp || !visits.get(store.id)?.bought)
      .sort((a, b) => a.municipality.localeCompare(b.municipality, 'es') || a.name.localeCompare(b.name, 'es'));
  }, [inFilter, onlyFollowUp, query, visits]);

  const followUps = inFilter.filter(store => needsFollowUp(store.id)).length;
  const unassigned = stores.filter(store => !ownerOf(store.id)).length;
  const chips = [
    { id: 'all', label: 'Todas', count: stores.length, color: null },
    ...workers.map((worker, index) => ({
      id: worker.id,
      label: worker.name,
      count: stores.filter(store => store.workerId === worker.id).length,
      color: getWorkerRouteColor(worker, index),
    })),
    { id: 'none', label: 'Sin vendedor', count: unassigned, color: UNASSIGNED_COLOR },
  ];

  const choose = (next: StoreFilter) => {
    setSelectedId(null);
    onFilterChange(next);
  };

  return (
    <div className="routes">
      <div className="routes-chips" role="group" aria-label="Filtrar tiendas por vendedor">
        {chips.map(chip => (
          <button type="button" key={chip.id} aria-pressed={filter === chip.id} onClick={() => choose(chip.id)}>
            {chip.color && <i style={{ backgroundColor: chip.color }} />}
            {chip.label}<b>{chip.count}</b>
          </button>
        ))}
      </div>

      <div className="routes-layout">
        <section className="routes-list" aria-label="Lista de tiendas">
          <div className="routes-search">
            <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar tienda o municipio" aria-label="Buscar tienda o municipio" />
            <label>
              <input type="checkbox" checked={onlyFollowUp} onChange={event => setOnlyFollowUp(event.target.checked)} />
              Solo por recuperar <b>{followUps}</b>
            </label>
          </div>
          {visible.length === 0 ? <p className="routes-empty">No hay tiendas con ese filtro.</p> : (
            <ul>
              {visible.map(store => {
                const visit = visits.get(store.id);
                const owner = ownerOf(store.id);
                const isSelected = selectedId === store.id;
                const index = workers.findIndex(worker => worker.id === owner?.id);
                return (
                  <li key={store.id} className={isSelected ? 'routes-item routes-item--selected' : 'routes-item'}>
                    <button type="button" aria-expanded={isSelected} onClick={() => setSelectedId(isSelected ? null : store.id)}>
                      <i style={{ backgroundColor: owner ? getWorkerRouteColor(owner, index) : '#64748b' }} />
                      <span>
                        <strong>{store.name}</strong>
                        <small>{store.address || 'Sin dirección'}</small>
                      </span>
                      <em className={!visit ? 'routes-tag' : visit.bought ? 'routes-tag routes-tag--ok' : 'routes-tag routes-tag--warn'}>
                        {!visit ? 'Sin visitas' : visit.bought ? 'Compró' : visit.outcome}
                      </em>
                    </button>
                    {isSelected && (
                      <div className="routes-detail">
                        <p>
                          {visit
                            ? `Última visita el ${shortDate(visit.date)} por ${visit.workerName}${visit.bought ? `: compró ${formatMoney(visit.total)}.` : '.'}`
                            : 'Todavía no aparece en ninguna jornada recibida.'}
                        </p>
                        <label>
                          Vendedor encargado
                          <select value={owner?.id ?? ''} onChange={event => onAssign(store.id, event.target.value || null)}>
                            <option value="">Sin vendedor</option>
                            {workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
                          </select>
                        </label>
                        {store.coordinates && (
                          <a href={`https://www.google.com/maps/search/?api=1&query=${store.coordinates[0]},${store.coordinates[1]}`} target="_blank" rel="noreferrer">Abrir en Google Maps</a>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="routes-map-wrap">
          <WorkerStoresMap phones={phones} stores={visible} workers={workers} selectedId={selectedId} onSelect={setSelectedId} />
          <small>{visible.filter(store => store.coordinates).length} de {stores.length} tiendas en el mapa. Las tiendas salen de Clientes; el punto redondo es dónde estaba cada vendedor con la app abierta.</small>
        </div>
      </div>
    </div>
  );
}
