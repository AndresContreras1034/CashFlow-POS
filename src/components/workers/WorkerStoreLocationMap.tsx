import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { RouteStore } from '../../utils/routeStores';

interface WorkerStoreLocationMapProps {
  store: RouteStore;
  onLocationSelect?: (coordinates: [number, number]) => void;
}

export function WorkerStoreLocationMap({
  store,
  onLocationSelect,
}: WorkerStoreLocationMapProps) {
  const mapElement = useRef<HTMLDivElement>(null);
  const onLocationSelectRef = useRef(onLocationSelect);
  onLocationSelectRef.current = onLocationSelect;
  const isLocationPicker = onLocationSelect !== undefined;

  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: false })
      .setView(store.coordinates, isLocationPicker ? 12 : 17);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const marker = L.circleMarker(store.coordinates, {
      radius: 9,
      color: '#ffffff',
      weight: 2,
      fillColor: '#2563eb',
      fillOpacity: 0.95,
    }).addTo(map);

    if (isLocationPicker) {
      map.getContainer().style.cursor = 'crosshair';
      map.on('click', event => {
        const coordinates: [number, number] = [event.latlng.lat, event.latlng.lng];
        marker.setLatLng(coordinates);
        onLocationSelectRef.current?.(coordinates);
      });
    } else {
      const popup = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = store.name;
      const address = document.createElement('div');
      address.textContent = `${store.address}, ${store.municipality}`;
      const precision = document.createElement('div');
      precision.textContent = `${store.approximate ? 'Coordenadas aproximadas' : 'Coordenadas'}: ${store.coordinates[0].toFixed(6)}, ${store.coordinates[1].toFixed(6)}`;
      popup.append(title, address, precision);
      if (store.osmUrl) {
        const source = document.createElement('a');
        source.href = store.osmUrl;
        source.target = '_blank';
        source.rel = 'noreferrer';
        source.textContent = 'Abrir fuente en OpenStreetMap';
        popup.append(source);
      }
      marker.bindPopup(popup).openPopup();
    }

    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(mapElement.current);
    map.invalidateSize();

    return () => {
      resizeObserver.disconnect();
      map.remove();
    };
  }, [store, isLocationPicker]);

  return (
    <div
      ref={mapElement}
      className={`worker-store-location-map${isLocationPicker ? ' is-selectable' : ''}`}
      role={isLocationPicker ? 'application' : undefined}
      aria-label={isLocationPicker
        ? 'Mapa para marcar la ubicación de la tienda'
        : `Mapa de ${store.name}, ${store.municipality}`}
    />
  );
}
