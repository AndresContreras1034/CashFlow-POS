import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { listCustomers } from '../../services/customers.service';
import { listFieldWorkers, listRouteStores, type FieldWorker } from '../../services/fieldTeam.service';
import type { CustomerOverview } from '../../types/customers';
import { errorMessage } from '../../utils/audit';
import { getWorkerRouteColor, storesOf, type RouteStore } from '../../utils/routes';

interface CustomersMapProps {
  onSelectCustomer: (customerId: number) => void;
}

export function CustomersMap({ onSelectCustomer }: CustomersMapProps) {
  const mapElement = useRef<HTMLDivElement>(null);
  const [workers, setWorkers] = useState<FieldWorker[]>([]);
  const [stores, setStores] = useState<RouteStore[]>([]);
  const [customers, setCustomers] = useState<CustomerOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const located = customers.filter(customer => customer.latitude != null && customer.longitude != null);

  useEffect(() => {
    let active = true;
    (async () => {
      // El servidor entrega de a 100: se recorren todas las páginas para no dejar clientes sin punto.
      const all: CustomerOverview[] = [];
      for (let page = 1; ; page += 1) {
        const result = await listCustomers({ is_active: true, page, page_size: 100 });
        all.push(...result.data);
        if (!(page < result.total_pages)) break;
      }
      return all;
    })()
      .then(rows => {
        if (active) setCustomers(rows);
      })
      .catch(cause => {
        if (active) setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listFieldWorkers(), listRouteStores()])
      .then(([team, route]) => {
        if (!active) return;
        setWorkers(team.filter(worker => worker.is_active));
        setStores(route);
      })
      .catch(cause => {
        if (active) setError(errorMessage(cause));
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: true }).setView([4.61, -74.08], 6);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const bounds: Array<[number, number]> = [];

    located.forEach(customer => {
      const position: [number, number] = [customer.latitude as number, customer.longitude as number];
      bounds.push(position);
      const popup = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = customer.name;
      const address = document.createElement('div');
      address.textContent = customer.address ?? '';
      popup.append(title, address);
      L.circleMarker(position, {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: '#f59e0b',
        fillOpacity: 0.95,
      })
        .bindPopup(popup)
        .on('click', () => onSelectCustomer(customer.id))
        .addTo(map);
    });

    workers.forEach((worker, workerIndex) => {
      const color = getWorkerRouteColor(worker, workerIndex);
      const route = storesOf(stores, worker.id)
        .flatMap(store => (store.coordinates ? [{ ...store, coordinates: store.coordinates }] : []));
      route.forEach(store => bounds.push(store.coordinates));
      if (route.length > 1) {
        L.polyline(route.map(store => store.coordinates), {
          color,
          opacity: 0.75,
          weight: 3,
          dashArray: '7 6',
        }).addTo(map);
      }

      route.forEach(store => {
        const popup = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = store.name;
        const address = document.createElement('div');
        address.textContent = store.address;
        const owner = document.createElement('div');
        owner.textContent = `Asignada a ${worker.name}`;
        popup.append(title, address, owner);

        L.circleMarker(store.coordinates, {
          radius: 9,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 0.98,
        }).bindPopup(popup).addTo(map);
      });
    });

    if (bounds.length > 0) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });

    return () => {
      map.remove();
    };
    // onSelectCustomer es estable en la página; el mapa se redibuja solo si cambian los datos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, stores, workers]);

  const unlocated = customers.filter(customer => customer.latitude == null || customer.longitude == null);

  return (
    <section className="customers-map-panel" aria-label="Mapa de clientes">
      <div className="customers-map-heading">
        <div>
          <h2>Mapa de clientes</h2>
          <p>Los puntos naranja son clientes con ubicación; el color de cada ruta identifica al vendedor.</p>
        </div>
      </div>
      <div
        ref={mapElement}
        className="customers-map"
        role="application"
        aria-label="Mapa con la ubicación de los clientes"
      />
      <div className="customers-map-legend" aria-label="Leyenda del mapa">
        <span><i style={{ backgroundColor: '#f59e0b' }} />Cliente</span>
        {workers.map((worker, index) => (
          <span key={worker.id}>
            <i style={{ backgroundColor: getWorkerRouteColor(worker, index) }} />
            {worker.name}
          </span>
        ))}
      </div>
      {loading && <p className="customers-map-hint">Cargando clientes…</p>}
      {!loading && unlocated.length > 0 && (
        <div className="customers-map-hint" role="alert">
          <strong>{unlocated.length} cliente(s) sin ubicación.</strong> El vendedor no sabrá a dónde ir. Ábrelos para marcarlos en el mapa o dejar una nota:
          <ul>
            {unlocated.map(customer => (
              <li key={customer.id}>
                <button type="button" className="customers-btn" onClick={() => onSelectCustomer(customer.id)}>
                  {customer.name}
                </button>
                {customer.notes?.trim() ? <small> · Nota: {customer.notes}</small> : <small> · sin nota</small>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!loading && unlocated.length === 0 && (
        <p className="customers-map-hint">Selecciona un punto para abrir la ficha del cliente.</p>
      )}
      {!loading && error && <p className="customers-map-error" role="alert">No se pudieron cargar los clientes: {error}</p>}
    </section>
  );
}
