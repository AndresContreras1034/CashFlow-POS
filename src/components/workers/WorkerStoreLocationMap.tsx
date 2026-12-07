import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MockStore } from '../../utils/mockStores';

export function WorkerStoreLocationMap({ store }: { store: MockStore }) {
  const mapElement = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: false })
      .setView(store.coordinates, 17);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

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

    L.circleMarker(store.coordinates, {
      radius: 9,
      color: '#ffffff',
      weight: 2,
      fillColor: '#2563eb',
      fillOpacity: 0.95,
    }).bindPopup(popup).addTo(map).openPopup();

    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(mapElement.current);
    map.invalidateSize();

    return () => {
      resizeObserver.disconnect();
      map.remove();
    };
  }, [store]);

  return (
    <div
      ref={mapElement}
      className="worker-store-location-map"
      role="application"
      aria-label={`Mapa de ${store.name}, ${store.municipality}`}
    />
  );
}
