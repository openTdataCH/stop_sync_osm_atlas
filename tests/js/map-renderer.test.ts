import type * as Leaflet from 'leaflet';
import { AppConstants } from '../../frontend/src/shared/constants';
import { MapEntityAdapters } from '../../frontend/src/components/map-entity-adapters';
import { MapLayerRegistry } from '../../frontend/src/components/map-layer-registry';
import {
  MapRenderer,
  MarkerClusterManager,
  createEntityMarker,
  createPopupWithOptions,
  getEntityRenderSignature,
  getEntityStyle,
  layoutEntities,
  renderEntitiesBatched,
  type ClusterProjectionMap,
  type EntityRenderDescriptor,
} from '../../frontend/src/components/map-renderer';
import { MapShared, type EntityType } from '../../frontend/src/components/map-shared';

interface MockCircleMarker {
  position: [number, number];
  options: Record<string, unknown>;
  setLatLng?: jest.Mock;
  _openPopup?: (event: unknown) => void;
  _popup?: { _source: MockCircleMarker };
  closePopup?: jest.Mock;
  isPopupOpen?: jest.Mock;
}

describe('MapRenderer production component', () => {
  let circleMarkerMock: jest.Mock;
  let markerMock: jest.Mock;
  let divIconMock: jest.Mock;
  let popupMock: jest.Mock;
  let domEventStopMock: jest.Mock;
  let previousLeaflet: typeof Leaflet | undefined;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    circleMarkerMock = jest.fn(
      (position: [number, number], options: Record<string, unknown>): MockCircleMarker => ({
        position,
        options,
      }),
    );
    markerMock = jest.fn((position: [number, number], options: Record<string, unknown>) => ({
      position,
      options,
    }));
    divIconMock = jest.fn((options: L.DivIconOptions) => options);
    popupMock = jest.fn((options: L.PopupOptions) => ({
      options,
      setContent: jest.fn().mockReturnThis(),
    }));
    domEventStopMock = jest.fn();
    holder.L = {
      circleMarker: circleMarkerMock,
      marker: markerMock,
      divIcon: divIconMock,
      popup: popupMock,
      DomEvent: { stop: domEventStopMock },
    } as unknown as typeof Leaflet;
  });

  afterEach(() => {
    (globalThis as unknown as { L?: typeof Leaflet }).L = previousLeaflet;
    delete (window as unknown as { map?: unknown }).map;
  });

  test('reconciles adapter output through the real marker registry and updates its display position', () => {
    const group = { addLayer: jest.fn(), removeLayer: jest.fn() };
    const registry = MapLayerRegistry.create<EntityRenderDescriptor, L.Marker | L.CircleMarker>({
      layerGroup: group,
      create: createEntityMarker,
    });
    function descriptors(lat: number) {
      const snapshot = MapEntityAdapters.stops([
        {
          id: 1,
          sloid: 'source:1',
          stop_type: 'atlas_unmatched',
          atlas_lat: lat,
          atlas_lon: 6.6,
        },
      ]);
      return layoutEntities(snapshot.entities, { zoom: 14 }).descriptors;
    }

    expect(registry.reconcile(descriptors(46.5)).created).toEqual(['atlas:source:1']);
    const marker = registry.get('atlas:source:1') as unknown as MockCircleMarker;
    expect(marker.position).toEqual([46.5, 6.6]);
    marker.setLatLng = jest.fn();
    expect(registry.reconcile(descriptors(46.6)).updated).toEqual(['atlas:source:1']);
    expect(marker.setLatLng).toHaveBeenCalledWith([46.6, 6.6]);
    expect(group.addLayer).toHaveBeenCalledTimes(1);
  });

  test('uses the explicit zoom instead of ambient window.map state', () => {
    (window as unknown as { map?: unknown }).map = { getZoom: () => 4 };

    createEntityMarker({
      entity: MapShared.createEntity('atlas', '1', [46.5, 6.6], {
        status: 'matched',
        label: 'D',
      })!,
      displayPosition: [46.5, 6.6],
      zoom: 18,
    });

    expect(markerMock).toHaveBeenCalledTimes(1);
    expect(circleMarkerMock).not.toHaveBeenCalled();
  });

  test('switches labeled markers to circles below the label threshold', () => {
    createEntityMarker({
      entity: MapShared.createEntity('osm', '1', [46.5, 6.6], {
        status: 'matched',
        label: 'P',
      })!,
      displayPosition: [46.5, 6.6],
      zoom: 17,
    });

    expect(circleMarkerMock).toHaveBeenCalledTimes(1);
    expect(markerMock).not.toHaveBeenCalled();
  });

  test('a labeled icon is as wide as the circle it replaces, its whole stroke included', () => {
    const entity = MapShared.createEntity('osm', '1', [46.5, 6.6], {
      status: 'disused',
      label: 'U',
    })!;
    const { radius, weight } = getEntityStyle(entity);
    createEntityMarker({ entity, displayPosition: [46.5, 6.6], zoom: 18 });

    // A circle marker's stroke is centred on its edge: it is drawn 2r + weight wide.
    const width = 2 * radius + weight;
    const icon = (markerMock.mock.calls[0]?.[1] as { icon: L.DivIconOptions }).icon;
    expect(icon.iconSize).toEqual([width, width]);
    expect(icon.iconAnchor).toEqual([width / 2, width / 2]);
    expect(icon.html).toContain(`viewBox="0 0 ${width} ${width}"`);
    expect(icon.html).toContain(`<circle cx="${width / 2}" cy="${width / 2}" r="${radius}"`);
  });

  test('a circle marker closes its open popup on a second click, as icon markers do', () => {
    const leafletOpenPopup = jest.fn();
    const isPopupOpen = jest.fn(() => false);
    const closePopup = jest.fn();
    const circle: MockCircleMarker = {
      position: [46.5, 6.6],
      options: {},
      _openPopup: leafletOpenPopup,
      closePopup,
      isPopupOpen,
    };
    circle._popup = { _source: circle };
    circleMarkerMock.mockImplementationOnce(() => circle);

    const marker = createEntityMarker({
      entity: MapShared.createEntity('atlas', '1', [46.5, 6.6], { status: 'matched' })!,
      displayPosition: [46.5, 6.6],
      zoom: 17,
    }) as unknown as MockCircleMarker;
    const click = { type: 'click' };

    marker._openPopup!(click);
    expect(leafletOpenPopup).toHaveBeenCalledWith(click);

    isPopupOpen.mockReturnValue(true);
    marker._openPopup!(click);
    expect(closePopup).toHaveBeenCalledTimes(1);
    expect(domEventStopMock).toHaveBeenCalledWith(click);
    expect(leafletOpenPopup).toHaveBeenCalledTimes(1);
  });

  test('calculates deterministic overlap offsets at the reference zoom', () => {
    const project = jest.fn(([lat, lon]: [number, number]) => ({ x: lon * 100, y: lat * 100 }));
    const unproject = jest.fn((point: L.Point) => ({ lat: point.y / 100, lng: point.x / 100 }));
    const map: ClusterProjectionMap = {
      getMaxZoom: jest.fn(() => 20),
      project,
      unproject,
    };
    const manager = new MarkerClusterManager({ map, zoom: 18 });
    manager.addMarker(46.5, 6.6, { key: 'osm:2', entityType: 'osm' });
    manager.addMarker(46.5, 6.6, { key: 'atlas:1', entityType: 'atlas' });

    const entries = manager.getClusteredData();

    expect(entries.map((entry) => entry.markerData.key)).toEqual(['atlas:1', 'osm:2']);
    expect(entries[0]!.lon).toBeCloseTo(6.65);
    expect(entries[1]!.lon).toBeCloseTo(6.55);
    expect(project).toHaveBeenCalledWith([46.5, 6.6], 20);
    expect(unproject).toHaveBeenCalledTimes(2);
  });

  test('keeps display coordinates fixed while their visible offset shrinks at lower zooms', () => {
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project: ([lat, lon], zoom = 20) => {
        const scale = 2 ** (zoom - 20);
        return { x: lon * scale, y: lat * scale };
      },
      unproject: (point, zoom = 20) => {
        const scale = 2 ** (zoom - 20);
        return { lat: point.y / scale, lng: point.x / scale };
      },
    };
    function positionsAt(currentZoom: number) {
      const manager = new MarkerClusterManager({ map, zoom: currentZoom });
      manager.addMarker(46.5, 6.6, { key: 'atlas:1', entityType: 'atlas' });
      manager.addMarker(46.5, 6.6, { key: 'osm:2', entityType: 'osm' });
      return manager.getClusteredData();
    }

    const atZoom17 = positionsAt(17);
    const atZoom20 = positionsAt(20);
    expect(atZoom17.map((entry) => [entry.lat, entry.lon])).toEqual(
      atZoom20.map((entry) => [entry.lat, entry.lon]),
    );

    const sourceAt19 = map.project!([46.5, 6.6], 19);
    const displayAt19 = map.project!([atZoom20[0]!.lat, atZoom20[0]!.lon], 19);
    expect(Math.abs(displayAt19.x - sourceAt19.x)).toBeCloseTo(2.5);

    const sourceAt18 = map.project!([46.5, 6.6], 18);
    const displayAt18 = map.project!([atZoom20[0]!.lat, atZoom20[0]!.lon], 18);
    expect(Math.abs(displayAt18.x - sourceAt18.x)).toBeCloseTo(1.25);
  });

  test('skips overlap projection when the stable offset would be subpixel', () => {
    const project = jest.fn(([lat, lon]: [number, number]) => ({ x: lon, y: lat }));
    const unproject = jest.fn((point: L.Point) => ({ lat: point.y, lng: point.x }));
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project,
      unproject,
    };
    const manager = new MarkerClusterManager({ map, zoom: 16 });
    manager.addMarker(46.5, 6.6, { key: 'atlas:1', entityType: 'atlas' });
    manager.addMarker(46.5, 6.6, { key: 'gtfs:1', entityType: 'gtfs' });

    expect(manager.getClusteredData().map((entry) => [entry.lat, entry.lon])).toEqual([
      [46.5, 6.6],
      [46.5, 6.6],
    ]);
    expect(project).not.toHaveBeenCalled();
    expect(unproject).not.toHaveBeenCalled();
  });

  test('groups across spatial-cell boundaries without creating transitive chains', () => {
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project: ([lat, lon]) => ({ x: lon, y: lat }),
      unproject: (point) => ({ lat: point.y, lng: point.x }),
    };
    const manager = new MarkerClusterManager({
      map,
      overlapDistance: 10,
    });
    manager.addMarker(0, 9, { key: 'atlas:a', entityType: 'atlas' });
    manager.addMarker(0, 18, { key: 'osm:b', entityType: 'osm' });
    manager.addMarker(0, 27, { key: 'gtfs:c', entityType: 'gtfs' });

    const byKey = new Map(manager.getClusteredData().map((entry) => [entry.markerData.key, entry]));

    expect(byKey.get('atlas:a')!.lon).toBeCloseTo(4);
    expect(byKey.get('osm:b')!.lon).toBeCloseTo(23);
    expect(byKey.get('gtfs:c')!.lon).toBeCloseTo(27);
  });

  test('is input-order independent and limits every displacement to five reference pixels', () => {
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project: ([lat, lon]) => ({ x: lon, y: lat }),
      unproject: (point) => ({ lat: point.y, lng: point.x }),
    };
    const sourceByKey = new Map<string, [number, number]>([
      ['atlas:a', [0, 9.9]],
      ['osm:b', [0, 10.1]],
      ['gtfs:c', [0.1, 10]],
    ]);
    function layout(keys: string[]) {
      const manager = new MarkerClusterManager({ map, overlapDistance: 10 });
      keys.forEach((key) => {
        const [lat, lon] = sourceByKey.get(key)!;
        const type = key.split(':')[0] as EntityType;
        manager.addMarker(lat, lon, { key, entityType: type });
      });
      return new Map(
        manager
          .getClusteredData()
          .map((entry) => [entry.markerData.key!, [entry.lat, entry.lon] as [number, number]]),
      );
    }

    const forward = layout(['atlas:a', 'osm:b', 'gtfs:c']);
    const reverse = layout(['gtfs:c', 'osm:b', 'atlas:a']);
    expect(reverse).toEqual(forward);
    forward.forEach((position, key) => {
      const source = sourceByKey.get(key)!;
      expect(Math.hypot(position[0] - source[0], position[1] - source[1])).toBeCloseTo(5);
    });
  });

  test('rejects missing and non-finite source coordinates before projection', () => {
    const project = jest.fn(([lat, lon]: [number, number]) => ({ x: lon, y: lat }));
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project,
      unproject: (point) => ({ lat: point.y, lng: point.x }),
    };
    const manager = new MarkerClusterManager({ map });

    expect(manager.addMarker(null, 7, { key: 'atlas:null', entityType: 'atlas' })).toBe(false);
    expect(manager.addMarker(' ', 7, { key: 'atlas:blank', entityType: 'atlas' })).toBe(false);
    expect(manager.addMarker(46, Infinity, { key: 'atlas:infinity', entityType: 'atlas' })).toBe(
      false,
    );
    expect(manager.addMarker(46, 7, { key: 'atlas:valid', entityType: 'atlas' })).toBe(true);
    expect(manager.getClusteredData()).toHaveLength(1);
    expect(project).toHaveBeenCalledTimes(1);
  });

  test('spreads a dense exact-coordinate group at realistic projected magnitudes', () => {
    const map: ClusterProjectionMap = {
      getMaxZoom: () => 20,
      project: ([lat, lon]) => ({ x: lon, y: lat }),
      unproject: (point) => ({ lat: point.y, lng: point.x }),
    };
    const source: [number, number] = [80000000, 100000000];
    const manager = new MarkerClusterManager({ map });
    for (let index = 0; index < 10; index += 1) {
      manager.addMarker(source[0], source[1], {
        key: `atlas:${index}`,
        entityType: 'atlas',
      });
    }

    const entries = manager.getClusteredData();
    const uniquePositions = new Set(
      entries.map((entry) => `${entry.lat.toFixed(6)}:${entry.lon.toFixed(6)}`),
    );

    expect(uniquePositions.size).toBe(10);
    entries.forEach((entry) => {
      expect(Math.hypot(entry.lat - source[0], entry.lon - source[1])).toBeCloseTo(5);
    });
  });

  test.each<EntityType>(['atlas', 'osm'])(
    'signatures track visible labels and emphasis for %s',
    (type) => {
      const plain = MapShared.createEntity(type, '1', [46.5, 6.6], { status: 'matched' })!;
      const labeled = MapShared.createEntity(type, '1', [46.5, 6.6], {
        status: 'matched',
        label: type === 'atlas' ? 'D' : 'P',
      })!;
      expect(getEntityRenderSignature(plain, 17)).toBe(getEntityRenderSignature(plain, 18));
      expect(getEntityRenderSignature(plain, 17)).toBe(getEntityRenderSignature(labeled, 17));
      expect(getEntityRenderSignature(labeled, 17)).not.toBe(getEntityRenderSignature(labeled, 18));
      expect(getEntityRenderSignature({ ...plain, emphasis: 'context' }, 18)).not.toBe(
        getEntityRenderSignature(plain, 18),
      );
    },
  );

  test('cancels stale chunk insertion without adding the remaining markers', async () => {
    jest.useFakeTimers();
    const layer = { addLayer: jest.fn() };
    const { markers, batchComplete, cancelBatch } = renderEntitiesBatched(
      [
        MapShared.createEntity('atlas', '1', [46.5, 6.6])!,
        MapShared.createEntity('atlas', '2', [46.6, 6.7])!,
        MapShared.createEntity('atlas', '3', [46.7, 6.8])!,
      ],
      layer,
      { batchSize: 1, zoom: 17 },
    );

    expect(markers).toHaveLength(3);
    expect(layer.addLayer).toHaveBeenCalledTimes(1);
    cancelBatch();
    jest.runOnlyPendingTimers();

    await expect(batchComplete).resolves.toEqual({ status: 'cancelled', added: 1 });
    expect(layer.addLayer).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  test('createPopupWithOptions uses AppConstants.POPUP.RESIZE_MAX_WIDTH_PX by default', () => {
    createPopupWithOptions('<div>Stop</div>');
    expect(popupMock).toHaveBeenCalledWith(
      expect.objectContaining({
        maxWidth: AppConstants.POPUP.RESIZE_MAX_WIDTH_PX,
        autoClose: false,
        closeOnClick: false,
      }),
    );
    expect(Object.isFrozen(MapRenderer)).toBe(true);
  });
});
