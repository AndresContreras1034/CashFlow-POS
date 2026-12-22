import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { GeoPoint, WorkdayExport, WorkdaySale, WorkdayVisit } from '../../types/workforce';
import { clockTime } from '../../utils/workday';
import { formatMoney } from '../../utils/format';
import { listRouteStores } from '../../services/fieldTeam.service';

interface RouteStop {
  visit: WorkdayVisit;
  location: GeoPoint | null;
  /** Una parada puede tener varias facturas. */
  sales: WorkdaySale[];
  name: string;
  outcome: string;
  markerColor: string;
}

function getOutcome(visit: WorkdayVisit, sales: WorkdaySale[]): { label: string; color: string } {
  if (sales.length > 0) {
    return { label: sales.length === 1 ? `Factura ${sales[0].invoice}` : `${sales.length} facturas`, color: '#15803d' };
  }
  if (visit.outcome === 'invoiced') return { label: 'Facturada', color: '#15803d' };
  if (visit.outcome === 'closed') return { label: 'Cerrada', color: '#d97706' };
  if (visit.outcome === 'not_found') return { label: 'No encontrada', color: '#64748b' };
  if (visit.outcome === 'rescheduled') return { label: 'Reprogramada', color: '#2563eb' };
  if (visit.no_sale_reason === 'price') return { label: 'No interesado', color: '#dc2626' };
  if (visit.no_sale_reason === 'has_stock') return { label: 'Tiene inventario', color: '#dc2626' };
  if (visit.no_sale_reason === 'owner_absent') return { label: 'Encargado ausente', color: '#dc2626' };
  return { label: 'Sin venta', color: '#dc2626' };
}

function getStops(workday: WorkdayExport, known: ReadonlyMap<string, GeoPoint>): RouteStop[] {
  return [...workday.visits]
    .sort((a, b) => a.sequence - b.sequence)
    .map(visit => {
      const plannedStop = workday.route?.stops.find(stop => stop.sequence === visit.planned_stop);
      const sales = workday.sales.filter(item => item.visit_id === visit.id && item.status === 'completed');
      const outcome = getOutcome(visit, sales);
      return {
        visit,
        // Sin coordenadas en la visita se usan las de la tienda guardada en el PC.
        location: visit.location ?? plannedStop?.location ?? known.get(visit.customer_key ?? '') ?? null,
        sales,
        name: visit.customer_name ?? plannedStop?.customer_name ?? `Tienda ${visit.sequence}`,
        outcome: outcome.label,
        markerColor: outcome.color,
      };
    });
}

function hasLocation(stop: RouteStop): stop is RouteStop & { location: GeoPoint } {
  return stop.location !== null;
}

export function WorkdayRouteSummary({ workday }: { workday: WorkdayExport }) {
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef(new Map<string, L.Marker>());
  const [activeStop, setActiveStop] = useState<string | null>(null);
  const [known, setKnown] = useState<ReadonlyMap<string, GeoPoint>>(new Map());
  useEffect(() => {
    let current = true;
    void listRouteStores().then(stores => {
      if (!current) return;
      setKnown(new Map(stores.flatMap(store => store.coordinates
        ? [[`TDA:${store.id}`, { latitude: store.coordinates[0], longitude: store.coordinates[1] }] as const]
        : [])));
    }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  const stops = useMemo(() => getStops(workday, known), [workday, known]);

  const focusStop = (visitId: string) => {
    const marker = markersRef.current.get(visitId);
    setActiveStop(visitId);
    if (!marker || !mapRef.current) return;
    mapRef.current.setView(marker.getLatLng(), 17, { animate: false });
    marker.setZIndexOffset(1000).openPopup();
  };

  useEffect(() => {
    if (!mapElement.current) return;

    const map = L.map(mapElement.current, { scrollWheelZoom: false }).setView([4.59, -74.49], 10);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    mapRef.current = map;
    markersRef.current.clear();

    const locatedStops = stops.filter(hasLocation);
    const points = locatedStops.map(stop => L.latLng(stop.location.latitude, stop.location.longitude));
    if (points.length > 1) {
      L.polyline(points, { color: '#334155', opacity: 0.65, weight: 3, dashArray: '6 6' }).addTo(map);
      map.fitBounds(L.latLngBounds(points).pad(0.2), { maxZoom: 14 });
    } else if (points.length === 1) {
      map.setView(points[0], 14);
    }

    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(mapElement.current);

    locatedStops.forEach(stop => {
      const icon = L.divIcon({
        className: 'workers-route-marker-shell',
        html: `<span class="workers-route-marker" style="--route-stop-color:${stop.markerColor}">${stop.visit.sequence}</span>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      const popup = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = `${stop.visit.sequence}. ${stop.name}`;
      const outcome = document.createElement('div');
      outcome.textContent = stop.outcome;
      const time = document.createElement('div');
      time.textContent = `Llegada ${clockTime(stop.visit.arrived_at)}`;
      popup.append(title, outcome, time);
      const marker = L.marker([stop.location.latitude, stop.location.longitude], { icon })
        .bindPopup(popup)
        .on('click', () => setActiveStop(stop.visit.id))
        .addTo(map);
      markersRef.current.set(stop.visit.id, marker);
    });

    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [stops]);

  return (
    <section className="workers-route-summary" aria-label={`Resumen de ruta de ${workday.worker.name}`}>
      <div className="workers-route-map-wrap">
        <div className="workers-section-heading">
          <div><h4>Recorrido en el mapa</h4><p>Verde compró, naranja cerrada, rojo no compró.</p></div>
        </div>
        <div ref={mapElement} className="workers-route-map" role="application" aria-label="Mapa de visitas de la jornada" />
        {stops.every(stop => !stop.location) && <p className="workers-muted">Esta jornada no incluye coordenadas para sus paradas.</p>}
      </div>
      <div className="workers-route-stops">
        <div className="workers-section-heading">
          <div><h4>Paso a paso</h4><p>{stops.length} paradas. Toca una para ubicarla.</p></div>
        </div>
        {stops.length === 0 ? (
          <p className="workers-muted">No se registraron visitas en esta jornada.</p>
        ) : (
          <ol>
            {stops.map(stop => (
              <li key={stop.visit.id}>
                <button type="button" aria-pressed={activeStop === stop.visit.id} onClick={() => focusStop(stop.visit.id)}>
                <span className="workers-route-stop-number" style={{ backgroundColor: stop.markerColor }}>{stop.visit.sequence}</span>
                <span className="workers-route-stop-body">
                  <strong>{stop.name}</strong>
                  <span>{stop.outcome}{stop.sales.length > 0 ? ` · ${formatMoney(stop.sales.reduce((sum, sale) => sum + sale.total, 0))}` : ''}</span>
                  <small>{clockTime(stop.visit.arrived_at)}{stop.visit.departed_at ? `–${clockTime(stop.visit.departed_at)}` : ' · sin hora de salida'}</small>
                  {stop.visit.notes && <small>{stop.visit.notes}</small>}
                </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
