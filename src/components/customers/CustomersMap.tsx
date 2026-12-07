import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { listCustomers } from '../../services/customers.service';
import { useMockStoreAssignments } from '../../context/MockStoreAssignments';
import type { CustomerOverview } from '../../types/customers';
import { errorMessage } from '../../utils/audit';
import { formatDate, formatMoney } from '../../utils/format';
import { MOCK_WORKER_PROFILES } from '../../utils/mockWorkforce';
import { getAssignedStores, getWorkerRouteColor, MOCK_STORES } from '../../utils/mockStores';

const LOCATIONS = [
  { id: 'san-antonio', name: 'San Antonio del Tequendama', position: [4.616, -74.353] as [number, number] },
  { id: 'la-mesa', name: 'La Mesa', position: [4.632, -74.462] as [number, number] },
  { id: 'el-colegio', name: 'El Colegio', position: [4.582, -74.443] as [number, number] },
  { id: 'anapoima', name: 'Anapoima', position: [4.551, -74.536] as [number, number] },
  { id: 'tena', name: 'Tena', position: [4.655, -74.393] as [number, number] },
];
const STORE_LOCATION_IDS: Record<string, string> = {
  'La Mesa': 'la-mesa',
  'El Colegio': 'el-colegio',
  Anapoima: 'anapoima',
};

interface CustomersMapProps {
  onSelectCustomer: (customerId: number) => void;
}

export function CustomersMap({ onSelectCustomer }: CustomersMapProps) {
  const mapElement = useRef<HTMLDivElement>(null);
  const { assignments } = useMockStoreAssignments();
  const [customers, setCustomers] = useState<CustomerOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);

  const customersByLocation = useMemo(() => LOCATIONS.map(location => ({
    ...location,
    customers: customers.filter(customer =>
      customer.address?.toLocaleLowerCase('es-CO').includes(location.name.toLocaleLowerCase('es-CO')),
    ),
  })), [customers]);
  const selectedLocation = customersByLocation.find(location => location.id === selectedLocationId);

  useEffect(() => {
    let active = true;
    listCustomers({ is_active: true, page: 1, page_size: 100 })
      .then(result => {
        if (active) setCustomers(result.data);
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
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: false }).setView([4.61, -74.43], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    customersByLocation.forEach(location => {
      const marker = L.circleMarker(location.position, {
        radius: 8,
        color: '#ffffff',
        weight: 2,
        fillColor: '#0f766e',
        fillOpacity: 0.95,
      }).bindPopup(`<strong>${location.name}</strong><br>${location.customers.length} clientes`);
      marker.on('click', () => setSelectedLocationId(location.id));
      marker.addTo(map);
    });

    MOCK_WORKER_PROFILES.forEach((worker, workerIndex) => {
      const color = getWorkerRouteColor(worker, workerIndex);
      const route = getAssignedStores(MOCK_STORES, assignments, worker.id);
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
        address.textContent = `${store.address}, ${store.municipality}`;
        const owner = document.createElement('div');
        owner.textContent = `Asignada a ${worker.name}`;
        if (store.osmUrl) {
          const source = document.createElement('a');
          source.href = store.osmUrl;
          source.target = '_blank';
          source.rel = 'noreferrer';
          source.textContent = 'Ver en OpenStreetMap';
          popup.append(source);
        } else {
          const source = document.createElement('div');
          source.textContent = 'Ubicación de demostración aproximada';
          popup.append(source);
        }
        popup.prepend(title, address, owner);

        const marker = L.circleMarker(store.coordinates, {
          radius: 9,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 0.98,
        }).bindPopup(popup);
        const locationId = STORE_LOCATION_IDS[store.municipality];
        marker.on('click', () => {
          if (locationId) setSelectedLocationId(locationId);
        });
        marker.addTo(map);
      });
    });

    return () => {
      map.remove();
    };
  }, [assignments, customersByLocation]);

  return (
    <section className="customers-map-panel" aria-label="Mapa de clientes">
      <div className="customers-map-heading">
        <div>
          <h2>Tiendas y clientes por zona</h2>
          <p>30 tiendas de ruta en el Tequendama; el color identifica al trabajador asignado.</p>
        </div>
      </div>
      <div
        ref={mapElement}
        className="customers-map"
        role="application"
        aria-label="Selecciona una tienda o municipio para ver los clientes de la zona"
      />
      <div className="customers-map-legend" aria-label="Leyenda del mapa">
        <span><i className="customers-map-zone-marker" />Zona</span>
        {MOCK_WORKER_PROFILES.map((worker, index) => (
          <span key={worker.id}>
            <i style={{ backgroundColor: getWorkerRouteColor(worker, index) }} />
            {worker.name}
          </span>
        ))}
      </div>

      {selectedLocation ? (
        <section className="customers-city-panel" aria-live="polite">
          <div className="customers-city-heading">
            <div>
              <h3>{selectedLocation.name}</h3>
              <p>{selectedLocation.customers.length} clientes · selecciona uno para abrir su ficha completa</p>
            </div>
            <span className="customers-city-total">
              {formatMoney(selectedLocation.customers.reduce((sum, customer) => sum + customer.total_spent, 0))}
              <small>ventas acumuladas</small>
            </span>
          </div>
          {loading && <p className="customers-map-hint">Cargando clientes…</p>}
          {!loading && !error && selectedLocation.customers.length === 0 && (
            <p className="customers-map-hint">No hay clientes registrados para este municipio.</p>
          )}
          {selectedLocation.customers.length > 0 && (
            <div className="customers-city-list">
              {selectedLocation.customers.map(customer => (
                <button
                  type="button"
                  className="customers-city-client"
                  key={customer.id}
                  onClick={() => onSelectCustomer(customer.id)}
                >
                  <span className="customers-city-client-name">
                    <strong>{customer.name}</strong>
                    <small>{customer.address ?? 'Dirección no registrada'}</small>
                  </span>
                  <span className="customers-city-client-stat">
                    <strong>{customer.sales_count} ventas</strong>
                    <small>{formatMoney(customer.total_spent)} acumulado</small>
                  </span>
                  <span className="customers-city-client-last">
                    {customer.last_purchase_at ? formatDate(customer.last_purchase_at) : 'Sin compras'}
                  </span>
                  <span className="customers-city-expand" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
          )}
        </section>
      ) : (
        <p className="customers-map-hint">
          {loading ? 'Cargando clientes…' : 'Selecciona un punto para consultar sus clientes y su trazabilidad.'}
        </p>
      )}
      {!loading && error && <p className="customers-map-error" role="alert">No se pudieron cargar los clientes: {error}</p>}
    </section>
  );
}
