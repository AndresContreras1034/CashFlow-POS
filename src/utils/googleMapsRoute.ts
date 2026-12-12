import type { RouteStore } from './routeStores';

const MAX_MOBILE_WAYPOINTS = 3;

export interface GoogleMapsRouteSegment {
  origin: Pick<RouteStore, 'name' | 'coordinates'> | null;
  destination: Pick<RouteStore, 'name' | 'coordinates'>;
  stores: Pick<RouteStore, 'name' | 'coordinates'>[];
  url: string;
}

function isValidCoordinates([latitude, longitude]: [number, number]): boolean {
  return Number.isFinite(latitude)
    && Number.isFinite(longitude)
    && latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180;
}

function formatCoordinates([latitude, longitude]: [number, number]): string {
  return `${latitude},${longitude}`;
}

export function buildGoogleMapsRouteSegments(
  stores: Pick<RouteStore, 'name' | 'coordinates'>[],
): GoogleMapsRouteSegment[] {
  if (stores.length === 0 || stores.some(store => !isValidCoordinates(store.coordinates))) {
    return [];
  }

  const segments: GoogleMapsRouteSegment[] = [];
  let startIndex = 0;

  while (startIndex < stores.length) {
    const origin = startIndex === 0 ? null : stores[startIndex];
    const destinationIndex = Math.min(
      startIndex + MAX_MOBILE_WAYPOINTS + (origin ? 1 : 0),
      stores.length - 1,
    );
    const destination = stores[destinationIndex];
    const visits = stores.slice(origin ? startIndex + 1 : startIndex, destinationIndex + 1);
    const waypoints = visits.slice(0, -1);
    const url = new URL('https://www.google.com/maps/dir/');
    url.searchParams.set('api', '1');
    url.searchParams.set('destination', formatCoordinates(destination.coordinates));
    url.searchParams.set('travelmode', 'driving');
    if (origin) url.searchParams.set('origin', formatCoordinates(origin.coordinates));
    if (waypoints.length > 0) {
      url.searchParams.set('waypoints', waypoints.map(store => formatCoordinates(store.coordinates)).join('|'));
    }

    segments.push({ origin, destination, stores: visits, url: url.toString() });
    if (destinationIndex === stores.length - 1) break;
    startIndex = destinationIndex;
  }

  return segments;
}
