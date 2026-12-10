import { describe, expect, it } from 'vitest';
import { buildGoogleMapsRouteSegments } from './googleMapsRoute';

const stores = Array.from({ length: 15 }, (_, index) => ({
  name: `Tienda ${index + 1}`,
  coordinates: [4 + index / 100, -74 - index / 100] as [number, number],
}));

describe('buildGoogleMapsRouteSegments', () => {
  it('splits a long route into Google Maps mobile links without dropping any stores', () => {
    const segments = buildGoogleMapsRouteSegments(stores);
    const visitedStores = segments.flatMap(segment => {
      const url = new URL(segment.url);
      const waypoints = url.searchParams.get('waypoints')?.split('|') ?? [];
      expect(waypoints.length).toBeLessThanOrEqual(3);
      expect(segment.url.length).toBeLessThan(2048);
      return [...waypoints, url.searchParams.get('destination')];
    });

    expect(segments).toHaveLength(4);
    expect(segments[0].origin).toBeNull();
    expect(segments[1].origin).toEqual(stores[3]);
    expect(visitedStores).toEqual(stores.map(store => store.coordinates.join(',')));
  });

  it('returns no route when there are no stores or a location is invalid', () => {
    expect(buildGoogleMapsRouteSegments([])).toEqual([]);
    expect(buildGoogleMapsRouteSegments([
      { name: 'Ubicación inválida', coordinates: [120, -74] },
    ])).toEqual([]);
  });
});
