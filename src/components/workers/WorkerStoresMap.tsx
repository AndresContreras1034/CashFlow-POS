import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { WorkerProfile } from '../../types/workforce';
import type { PhoneLink } from '../../services/fieldTeam.service';
import { getWorkerRouteColor, UNASSIGNED_COLOR, type RouteStore } from '../../utils/routes';

interface WorkerStoresMapProps {
  stores: RouteStore[];
  workers: WorkerProfile[];
  selectedId: string | null;
  onSelect: (storeId: string) => void;
  phones?: PhoneLink[];
}

const ALL = 'all';
/** A partir de este zoom los nombres caben junto a los pines. */
const LABEL_ZOOM = 15.5;

type Located = RouteStore & { coordinates: [number, number] };

const townsOf = (stores: RouteStore[]) => {
  const counts = new Map<string, number>();
  stores.forEach(store => counts.set(store.municipality, (counts.get(store.municipality) ?? 0) + 1));
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'));
};

export function WorkerStoresMap({ stores: all, workers, selectedId, onSelect, phones = [] }: WorkerStoresMapProps) {
  const stores = useMemo(() => all.filter((store): store is Located => store.coordinates !== null), [all]);
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef(new Map<string, L.Marker>());
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [town, setTown] = useState(ALL);
  const towns = townsOf(stores);
  // Vendedores que se ven en este mapa y ya mandaron dónde están.
  const located = phones.flatMap(phone => {
    const index = workers.findIndex(worker => worker.id === phone.worker_id);
    return index >= 0 && phone.location
      ? [{ worker: workers[index], index, location: phone.location, at: [phone.location.latitude, phone.location.longitude] as [number, number] }]
      : [];
  });

  const showWorker = (at: [number, number]) => {
    setTown('');
    mapRef.current?.setView(at, 17, { animate: false });
  };
  // Solo se reencuadra cuando cambia el conjunto de tiendas, no al reasignar una.
  const visibleKey = stores.map(store => store.id).join('|');

  const showTown = (name: string) => {
    const map = mapRef.current;
    const inside = name === ALL ? stores : stores.filter(store => store.municipality === name);
    const points = [...inside.map(store => store.coordinates), ...(name === ALL ? located.map(item => item.at) : [])];
    setTown(name);
    if (!map || points.length === 0) return;
    map.fitBounds(L.latLngBounds(points), {
      paddingTopLeft: [60, 100],
      paddingBottomRight: [60, 60],
      maxZoom: 17.5,
      animate: false,
    });
  };

  useEffect(() => {
    if (!mapElement.current) return;
    const element = mapElement.current;
    const map = L.map(element, { zoomControl: false, zoomSnap: 0.5 }).setView([4.57, -74.49], 11);
    L.control.zoom({ position: 'bottomright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    map.on('zoomend', () => element.classList.toggle('routes-map--labels', map.getZoom() >= LABEL_ZOOM));
    mapRef.current = map;
    layersRef.current = L.layerGroup().addTo(map);
    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(element);
    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layers = layersRef.current;
    if (!layers) return;
    layers.clearLayers();
    markersRef.current.clear();
    stores.forEach(store => {
      const index = workers.findIndex(worker => worker.id === store.workerId);
      const owner = workers[index];
      const pin = document.createElement('div');
      pin.style.setProperty('--pin', owner ? getWorkerRouteColor(owner, index) : UNASSIGNED_COLOR);
      const head = document.createElement('i');
      const initial = document.createElement('b');
      initial.textContent = owner?.name.charAt(0) ?? '?';
      head.append(initial);
      const label = document.createElement('span');
      label.textContent = store.name;
      pin.append(head, label);
      const marker = L.marker(store.coordinates, {
        icon: L.divIcon({ html: pin, className: 'routes-pin', iconSize: [34, 42], iconAnchor: [17, 42] }),
        title: `${store.name} · ${store.municipality} · ${owner?.name ?? 'Sin vendedor'}`,
        riseOnHover: true,
      })
        .on('click', () => onSelectRef.current(store.id))
        .addTo(layers);
      markersRef.current.set(store.id, marker);
    });
  }, [stores, workers]);

  const phoneLayerRef = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    phoneLayerRef.current?.remove();
    const layer = L.layerGroup().addTo(map);
    phoneLayerRef.current = layer;
    phones.forEach(phone => {
      const index = workers.findIndex(worker => worker.id === phone.worker_id);
      if (!phone.location || index < 0) return;
      const color = getWorkerRouteColor(workers[index], index);
      const tip = document.createElement('span');
      tip.textContent = `${workers[index].name} · ${new Date(phone.location.captured_at_ms).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}`;
      L.circleMarker([phone.location.latitude, phone.location.longitude], {
        radius: 9, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1,
      }).bindTooltip(tip, { permanent: true, direction: 'top', offset: [0, -10] }).addTo(layer);
    });
  }, [phones, workers]);

  // Arranca acercado al municipio con más tiendas, para que se vean las calles.
  useEffect(() => {
    showTown(towns[0]?.[0] ?? ALL);
  }, [visibleKey]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = selectedId ? markersRef.current.get(selectedId) : undefined;
    const store = stores.find(item => item.id === selectedId);
    if (!map || !marker || !store) return;
    setTown(store.municipality);
    map.setView(marker.getLatLng(), 18, { animate: false });
    marker.getElement()?.classList.add('routes-pin--selected');
    marker.setZIndexOffset(1000);
    return () => {
      marker.getElement()?.classList.remove('routes-pin--selected');
      marker.setZIndexOffset(0);
    };
  }, [selectedId, stores, visibleKey]);

  return (
    <div className="routes-map-frame">
      <div ref={mapElement} className="routes-map" role="application" aria-label="Mapa de tiendas por vendedor" />
      <div className="routes-towns" role="group" aria-label="Acercar a un municipio">
        {towns.map(([name, count]) => (
          <button type="button" key={name} aria-pressed={town === name} onClick={() => showTown(name)}>
            {name}<b>{count}</b>
          </button>
        ))}
        <button type="button" aria-pressed={town === ALL} onClick={() => showTown(ALL)}>Ver todo</button>
        {located.map(item => (
          <button type="button" key={item.worker.id} className="routes-towns__worker" onClick={() => showWorker(item.at)}>
            <i style={{ backgroundColor: getWorkerRouteColor(item.worker, item.index) }} />Ver a {item.worker.name}
          </button>
        ))}
      </div>
    </div>
  );
}
