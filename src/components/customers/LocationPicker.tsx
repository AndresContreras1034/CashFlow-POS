import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface LatLng {
  lat: number;
  lng: number;
}

interface LocationPickerProps {
  value: LatLng | null;
  /** Punto a centrar cuando se busca una dirección. */
  focus?: LatLng | null;
  onChange: (point: LatLng | null) => void;
}

const DEFAULT_CENTER: [number, number] = [4.61, -74.08];

/** Mapa para marcar la ubicación del cliente: un clic coloca (o mueve) el punto. */
export function LocationPicker({ value, focus, onChange }: LocationPickerProps) {
  const element = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!element.current) return;
    const map = L.map(element.current, { scrollWheelZoom: true })
      .setView(value ? [value.lat, value.lng] : DEFAULT_CENTER, value ? 16 : 6);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    map.on('click', event => onChangeRef.current({ lat: event.latlng.lat, lng: event.latlng.lng }));
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // El mapa se crea una sola vez; el punto se sincroniza en el efecto de abajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!value) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (markerRef.current) {
      markerRef.current.setLatLng([value.lat, value.lng]);
    } else {
      markerRef.current = L.circleMarker([value.lat, value.lng], {
        radius: 9,
        color: '#ffffff',
        weight: 2,
        fillColor: '#dc2626',
        fillOpacity: 0.95,
      }).addTo(map);
    }
  }, [value]);

  useEffect(() => {
    if (focus && mapRef.current) mapRef.current.setView([focus.lat, focus.lng], 17);
  }, [focus]);

  return (
    <div
      ref={element}
      role="application"
      aria-label="Mapa para marcar la ubicación del cliente"
      style={{ height: 280, width: '100%', borderRadius: 8, overflow: 'hidden' }}
    />
  );
}
