import {
  MapShared,
  createBaseTileLayers,
  createEntityKey,
  getViewportZoomPolicy,
} from '../../frontend/src/components/map-shared';
import type * as Leaflet from 'leaflet';

function setGlobalLeaflet(mock: unknown): () => void {
  const holder = globalThis as unknown as { L?: typeof Leaflet };
  const previous = holder.L;
  holder.L = mock as typeof Leaflet;
  return () => {
    holder.L = previous;
  };
}

describe('MapShared identities', () => {
  test('builds type-prefixed stable entity keys', () => {
    expect(createEntityKey('atlas', 'ch:1:sloid:1')).toBe('atlas:ch:1:sloid:1');
    expect(createEntityKey('osm', 123)).toBe('osm:123');
    expect(createEntityKey('gtfs', '8500:0:1')).toBe('gtfs:8500:0:1');
  });

  test('returns null instead of creating an unstable key', () => {
    expect(createEntityKey('gtfs', null)).toBeNull();
    expect(createEntityKey('unknown', 3)).toBeNull();
  });

  test('exposes the shared helpers on the frozen MapShared namespace', () => {
    expect(Object.isFrozen(MapShared)).toBe(true);
    expect(MapShared.createEntityKey).toBe(createEntityKey);
    expect(MapShared.getViewportZoomPolicy).toBe(getViewportZoomPolicy);
    expect(MapShared.createBaseTileLayers).toBe(createBaseTileLayers);
  });

  test('creates OSM, transport, and satellite base tile layers', () => {
    const tileLayer = jest.fn((url: string, options: L.TileLayerOptions) => ({ url, options }));
    const restore = setGlobalLeaflet({ tileLayer });
    try {
      const layers = createBaseTileLayers();
      expect(tileLayer).toHaveBeenCalledTimes(3);
      expect(layers.osm).toBeDefined();
      expect(layers.transport).toBeDefined();
      expect(layers.satellite).toBeDefined();
    } finally {
      restore();
    }
  });

  test.each<[number, 'overview' | 'limited' | 'full', boolean, boolean, number | null]>([
    [12, 'overview', true, false, 1800],
    [13, 'limited', false, false, 1800],
    [14, 'limited', false, false, 1800],
    [15, 'full', false, true, null],
  ])(
    'uses the shared viewport policy at zoom %s',
    (zoom, mode, isOverview, isFullDetail, limit) => {
      expect(getViewportZoomPolicy(zoom)).toEqual(
        expect.objectContaining({
          mode,
          isOverview,
          isFullDetail,
          shouldShowBanner: !isFullDetail,
          limit,
        }),
      );
    },
  );
});
