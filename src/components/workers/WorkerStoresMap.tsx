import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { WorkerProfile } from '../../types/workforce';
import {
  getAssignedStores,
  getWorkerRouteColor,
  type MockStore,
  type StoreAssignments,
} from '../../utils/mockStores';

interface WorkerStoresMapProps {
  stores: MockStore[];
  workers: WorkerProfile[];
  assignments: StoreAssignments;
}

export function WorkerStoresMap({ stores, workers, assignments }: WorkerStoresMapProps) {
  const mapElement = useRef<HTMLDivElement>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: false }).setView([4.59, -74.49], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);
    const layers = L.layerGroup().addTo(map);
    layersRef.current = layers;
    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(mapElement.current);

    return () => {
      resizeObserver.disconnect();
      map.remove();
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layers = layersRef.current;
    if (!layers) return;
    layers.clearLayers();

    workers.forEach((worker, index) => {
      const color = getWorkerRouteColor(worker, index);
      const route = getAssignedStores(stores, assignments, worker.id);
      if (route.length > 1) {
        L.polyline(route.map(store => store.coordinates), {
          color,
          opacity: 0.75,
          weight: 3,
          dashArray: '7 6',
        }).addTo(layers);
      }
    });

    stores.forEach(store => {
      const workerIndex = workers.findIndex(worker => worker.id === assignments[store.id]);
      const worker = workers[workerIndex];
      const color = worker ? getWorkerRouteColor(worker, workerIndex) : '#64748b';
      const popup = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = store.name;
      const address = document.createElement('div');
      address.textContent = `${store.address}, ${store.municipality}`;
      const owner = document.createElement('div');
      owner.textContent = worker ? `Asignada a ${worker.name}` : 'Sin trabajador asignado';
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

      L.circleMarker(store.coordinates, {
        radius: 8,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      }).bindPopup(popup).addTo(layers);
    });
  }, [assignments, stores, workers]);

  return (
    <details className="workers-panel workers-stores-map-panel workers-accordion workers-page-accordion" aria-label="Mapa de tiendas asignadas">
      <summary>Mapa y rutas asignadas<small>{stores.length} tiendas · {workers.length} trabajadores</small></summary>
      <div className="workers-collapsible-content">
        <div ref={mapElement} className="workers-stores-map" role="application" aria-label="Mapa de tiendas por trabajador" />
        <div className="workers-store-map-legend" aria-label="Leyenda del mapa">
          {workers.map((worker, index) => (
            <span key={worker.id}>
              <i style={{ backgroundColor: getWorkerRouteColor(worker, index) }} />
              {worker.name} · {getAssignedStores(stores, assignments, worker.id).length} tiendas
            </span>
          ))}
          <span><i className="workers-store-unassigned-dot" />Sin asignar</span>
        </div>
        <small className="workers-map-attribution">7 ubicaciones verificadas en OpenStreetMap y 23 de demostración aproximadas. El mapa base es © OpenStreetMap contributors; las líneas no son rutas viales.</small>
      </div>
    </details>
  );
}
