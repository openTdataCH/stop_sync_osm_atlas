import type { StopData, ViewportDataResponse, ViewportStopRow } from '../../frontend/types/api';
import * as LineRendererModule from '../../frontend/src/components/line-renderer';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import * as MapLayerRegistryModule from '../../frontend/src/components/map-layer-registry';
import * as MapLegendModule from '../../frontend/src/components/map-legend';
import * as MapPopupControllerModule from '../../frontend/src/components/map-popup-controller';
import * as MapRendererModule from '../../frontend/src/components/map-renderer';
import * as MapViewportLoaderModule from '../../frontend/src/components/map-viewport-loader';
import * as MobileFiltersModule from '../../frontend/src/components/mobile-filters';
import {
  centerMapAndOpenPopup,
  getFiltersController,
  IndexMapPage,
  initIndexMapPage,
  loadDataForViewport,
  loadTopNMatches,
  updateHeaderSummary,
} from '../../frontend/src/pages/main';

interface MockBounds {
  pad: jest.Mock<MockBounds, [number]>;
  contains: jest.Mock<boolean, [unknown]>;
  getSouth: () => number;
  getNorth: () => number;
  getWest: () => number;
  getEast: () => number;
}

interface MockLayerGroup {
  addLayer: jest.Mock;
  removeLayer: jest.Mock;
  clearLayers: jest.Mock;
  getLayers: jest.Mock<Array<{ isPopupOpen?: () => boolean }>, []>;
  addTo: jest.Mock<MockLayerGroup>;
}

interface MockMap {
  on: jest.Mock;
  off: jest.Mock;
  getContainer: () => HTMLElement | null;
  getZoom: jest.Mock<number, []>;
  getBounds: jest.Mock<MockBounds, []>;
  getCenter: jest.Mock<{ lat: number; lng: number }, []>;
  setView: jest.Mock;
  panBy: jest.Mock;
  getSize: jest.Mock<{ x: number; y: number }, []>;
  removeLayer: jest.Mock;
  invalidateSize: jest.Mock;
}

function createLayerGroup(): MockLayerGroup {
  const group: MockLayerGroup = {
    addLayer: jest.fn(),
    removeLayer: jest.fn(),
    clearLayers: jest.fn(),
    getLayers: jest.fn(() => []),
    addTo: jest.fn(),
  };
  group.addTo.mockReturnValue(group);
  return group;
}

const SWISS_CONFIG = {
  map_center: [47.3769, 8.5417] as [number, number],
  map_zoom: 14,
  map_min_zoom: 8,
  map_bounds: [
    [45.5, 5.5],
    [48, 11],
  ] as [[number, number], [number, number]],
};

describe('Index map adapter', () => {
  const originalFetch = window.fetch;
  const originalL = (globalThis as unknown as { L: unknown }).L;

  let map: MockMap;
  let mapCoreDestroy: jest.Mock;
  let markerRegistry: {
    reconcile: jest.Mock;
    has: jest.Mock<boolean, [string | number]>;
    get: jest.Mock<unknown, [string | number]>;
    clear: jest.Mock;
    destroy: jest.Mock;
  };
  let popupController: {
    attach: jest.Mock;
    has: jest.Mock<boolean, [unknown]>;
    open: jest.Mock;
    detach: jest.Mock;
    transfer: jest.Mock;
    invalidate: jest.Mock;
    destroy: jest.Mock;
  };
  let viewportController: {
    reload: jest.Mock;
    invalidate: jest.Mock;
    pause: jest.Mock<() => void, []>;
    destroy: jest.Mock;
  };
  let viewportOptions: MapViewportLoaderModule.MapViewportLoaderOptions<ViewportDataResponse>;
  let mapCoreOptions: MapCoreModule.MapCoreOptions;
  let currentZoom: number;

  let mapCoreSpy: jest.SpyInstance;
  let layerRegistrySpy: jest.SpyInstance;
  let popupControllerSpy: jest.SpyInstance;
  let viewportLoaderSpy: jest.SpyInstance;
  let legendSpy: jest.SpyInstance;
  let renderEntitiesSpy: jest.SpyInstance;
  let createPopupSpy: jest.SpyInstance;
  let clearLinesSpy: jest.SpyInstance;
  let drawRelationshipsSpy: jest.SpyInstance;

  function setupSpies(): void {
    currentZoom = 17;
    const bounds: MockBounds = {
      pad: jest.fn<MockBounds, [number]>(function (this: MockBounds) {
        return this;
      }),
      contains: jest.fn<boolean, [unknown]>(() => true),
      getSouth: () => 46,
      getNorth: () => 47,
      getWest: () => 7,
      getEast: () => 8,
    };
    map = {
      on: jest.fn(),
      off: jest.fn(),
      getContainer: () => document.getElementById('map'),
      getZoom: jest.fn(() => currentZoom),
      getBounds: jest.fn(() => bounds),
      getCenter: jest.fn(() => ({ lat: 47.3769, lng: 8.5417 })),
      setView: jest.fn(),
      panBy: jest.fn(),
      getSize: jest.fn(() => ({ x: 1200, y: 800 })),
      removeLayer: jest.fn(),
      invalidateSize: jest.fn(),
    };
    mapCoreDestroy = jest.fn();
    markerRegistry = {
      reconcile: jest.fn(),
      has: jest.fn<boolean, [string | number]>(() => false),
      get: jest.fn<unknown, [string | number]>(() => null),
      clear: jest.fn(),
      destroy: jest.fn(),
    };
    popupController = {
      attach: jest.fn(),
      has: jest.fn<boolean, [unknown]>(() => true),
      open: jest.fn(() => Promise.resolve({ status: 'opened' })),
      detach: jest.fn(),
      transfer: jest.fn(),
      invalidate: jest.fn(),
      destroy: jest.fn(),
    };
    viewportController = {
      reload: jest.fn(() => Promise.resolve({ status: 'loaded' })),
      invalidate: jest.fn(),
      pause: jest.fn(() => jest.fn()),
      destroy: jest.fn(),
    };

    (globalThis as unknown as { L: unknown }).L = {
      layerGroup: jest.fn(createLayerGroup),
      polyline: jest.fn(() => ({})),
    };

    mapCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation((options: MapCoreModule.MapCoreOptions) => {
        mapCoreOptions = options;
        return {
          map: map as unknown as L.Map,
          layers: {} as Record<string, L.LayerGroup>,
          baseLayers: { OpenStreetMap: {} as L.Layer },
          controls: {},
          invalidateSize: jest.fn(),
          destroy: mapCoreDestroy,
        };
      });
    layerRegistrySpy = jest
      .spyOn(MapLayerRegistryModule, 'createMapLayerRegistry')
      .mockImplementation(
        () => markerRegistry as unknown as MapLayerRegistryModule.MapLayerRegistryInstance,
      );
    popupControllerSpy = jest
      .spyOn(MapPopupControllerModule, 'createMapPopupController')
      .mockImplementation(
        () => popupController as unknown as MapPopupControllerModule.MapPopupControllerInstance,
      );
    viewportLoaderSpy = jest
      .spyOn(MapViewportLoaderModule, 'createMapViewportLoader')
      .mockImplementation((options) => {
        viewportOptions =
          options as unknown as MapViewportLoaderModule.MapViewportLoaderOptions<ViewportDataResponse>;
        return viewportController as unknown as MapViewportLoaderModule.MapViewportLoaderInstance<never>;
      });
    legendSpy = jest
      .spyOn(MapLegendModule, 'addMapLegend')
      .mockReturnValue({ remove: jest.fn() } as unknown as L.Control);
    renderEntitiesSpy = jest.spyOn(MapRendererModule, 'renderEntities').mockReturnValue([]);
    createPopupSpy = jest.spyOn(MapRendererModule, 'createPopupWithOptions').mockReturnValue({
      setLatLng() {
        return this;
      },
    } as unknown as L.Popup);
    clearLinesSpy = jest.spyOn(LineRendererModule, 'clearLines').mockImplementation(() => {});
    drawRelationshipsSpy = jest
      .spyOn(LineRendererModule, 'drawRelationships')
      .mockReturnValue(0);
  }

  beforeEach(() => {
    window.ReviewConfig = { ...SWISS_CONFIG };
    document.body.innerHTML = '<div id="map"></div><div id="zoomBannerInfo" class="d-none"></div>';
    setupSpies();
    IndexMapPage.init();
  });

  afterEach(() => {
    IndexMapPage.destroy();
    mapCoreSpy.mockRestore();
    layerRegistrySpy.mockRestore();
    popupControllerSpy.mockRestore();
    viewportLoaderSpy.mockRestore();
    legendSpy.mockRestore();
    renderEntitiesSpy.mockRestore();
    createPopupSpy.mockRestore();
    clearLinesSpy.mockRestore();
    drawRelationshipsSpy.mockRestore();
    window.fetch = originalFetch;
    (globalThis as unknown as { L: unknown }).L = originalL;
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  test('initializes MapCore with the Index map contract without publishing window.map', () => {
    expect(mapCoreOptions).toEqual(
      expect.objectContaining({
        container: 'map',
        view: {
          center: [47.3769, 8.5417],
          zoom: 14,
        },
        mapOptions: expect.objectContaining({
          minZoom: 8,
          maxZoom: 20,
          zoomControl: false,
        }),
        defaultBaseLayer: 'OpenStreetMap',
        popupBehavior: true,
        controls: {
          zoom: { position: 'bottomleft' },
          layers: { position: 'bottomleft' },
        },
      }),
    );
    const win = window as unknown as Record<string, unknown>;
    expect(win.map).not.toBe(map);
    expect(win.IndexMapPage).toBeUndefined();
    expect(win.activeFilters).toBeUndefined();
    expect(win.filterByRoute).toBeUndefined();
    expect(win.addCustomFilter).toBeUndefined();
    expect(win.focusOnRandomFilteredStop).toBeUndefined();
  });

  test('builds filter-aware identities without tying uncapped cache entries to an exact zoom', () => {
    currentZoom = 17;
    const first = IndexMapPage.getViewportPolicy(17);
    const second = IndexMapPage.getViewportPolicy(18);
    expect(first.identity).toBe(second.identity);

    const filters = getFiltersController();
    filters.state.osmOperators = ['TL'];
    const filtered = IndexMapPage.getViewportPolicy(18);
    expect(filtered.identity).not.toBe(second.identity);
    expect(filtered.identity).toContain('osm_operator=TL');
    filters.state.osmOperators = [];
  });

  test('reconciles stable marker keys on cache hits and changes representation at the icon threshold', () => {
    const payload: ViewportDataResponse = [
      {
        id: 1,
        sloid: 'ch:1:sloid:1',
        has_atlas_duplicate: true,
        stop_type: 'atlas_unmatched',
        lat: 46.5,
        lon: 7.5,
      },
    ];

    viewportOptions.onData(payload, {
      zoom: 17,
      cacheHit: false,
      reason: 'load',
    } as MapViewportLoaderModule.ViewportRequestContext);
    viewportOptions.onData(payload, {
      zoom: 18,
      cacheHit: true,
      reason: 'zoomend',
    } as MapViewportLoaderModule.ViewportRequestContext);

    const firstDescriptors = markerRegistry.reconcile.mock.calls[0]?.[0] as Array<{
      key: string;
      renderSignature: string;
    }>;
    const secondDescriptors = markerRegistry.reconcile.mock.calls[1]?.[0] as Array<{
      key: string;
      renderSignature: string;
    }>;
    expect(firstDescriptors[0]?.key).toBe('atlas:ch:1:sloid:1');
    expect(secondDescriptors[0]?.key).toBe(firstDescriptors[0]?.key);
    expect(secondDescriptors[0]?.renderSignature).not.toBe(firstDescriptors[0]?.renderSignature);
    expect(drawRelationshipsSpy).toHaveBeenCalledTimes(2);
  });

  test('reuses a contained uncapped result across zoom-in but never a capped one', () => {
    const requestBounds = { contains: jest.fn(() => true) } as unknown as L.LatLngBounds;
    const context = {
      zoom: 18,
      bounds: map.getBounds() as unknown as L.LatLngBounds,
    } as Parameters<NonNullable<typeof viewportOptions.shouldReuse>>[1];

    const uncapped = {
      zoom: 17,
      requestBounds,
      bounds: requestBounds,
      identity: 'test',
      data: { stops: [], meta: { offset: 0, limit: 1800, returned: 0, has_more: false } },
    };
    const capped = {
      zoom: 17,
      requestBounds,
      bounds: requestBounds,
      identity: 'test',
      data: { stops: [], meta: { offset: 0, limit: 1800, returned: 1800, has_more: true } },
    };

    expect(viewportOptions.shouldReuse?.(uncapped, context)).toBe(true);
    expect(viewportOptions.shouldReuse?.(capped, context)).toBe(false);
  });

  test('passes the loader AbortSignal to native fetch and serializes the viewport', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve([]),
      } as Response),
    );
    window.fetch = fetchMock;
    const requestBounds = map.getBounds() as unknown as L.LatLngBounds;

    await viewportOptions.load({
      zoom: 18,
      requestBounds,
      signal: controller.signal,
    } as MapViewportLoaderModule.ViewportRequestContext);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/data?'),
      expect.objectContaining({ signal: controller.signal }),
    );
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('min_lat=46');
    expect(url).toContain('max_lon=8');
    expect(url).not.toContain('zoom=');
  });

  describe('a stop opened by search, a link or Random stop', () => {
    const KEY = 'atlas:ch:1:sloid:9';
    const stop: StopData = {
      id: 9,
      sloid: 'ch:1:sloid:9',
      stop_type: 'matched',
      atlas_lat: 46.5,
      atlas_lon: 7.5,
      osm_node_id: '90',
      osm_lat: 46.5001,
      osm_lon: 7.5001,
    };
    const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    test('opens its popup on the marker the map draws for it, with no second marker', async () => {
      const mapMarker = { isPopupOpen: () => false };
      markerRegistry.has.mockImplementation((key) => key === KEY);
      markerRegistry.get.mockImplementation((key) => (key === KEY ? mapMarker : null));

      centerMapAndOpenPopup(stop, 46.5, 7.5, 'atlas');
      await flushPromises();

      expect(popupController.open).toHaveBeenCalledWith(mapMarker);
      expect(renderEntitiesSpy).not.toHaveBeenCalled();
    });

    test('gets a marker of its own while the map draws none, until the map draws one', async () => {
      const ownMarker = {
        bindPopup: jest.fn(),
        openPopup: jest.fn(),
        isPopupOpen: jest.fn(() => true),
      };
      let ownLayer: MockLayerGroup | null = null;
      renderEntitiesSpy.mockImplementationOnce((_entities, layer, options) => {
        ownLayer = layer as unknown as MockLayerGroup;
        ownLayer.getLayers.mockReturnValue([ownMarker]);
        options?.bindPopup?.(ownMarker as unknown as L.Marker, _entities[0]!);
        return [ownMarker as unknown as L.Marker];
      });

      centerMapAndOpenPopup(stop, 46.5, 7.5, 'atlas');
      await flushPromises();

      expect(renderEntitiesSpy).toHaveBeenCalledTimes(1);
      const renderedEntities = renderEntitiesSpy.mock.calls[0]?.[0] as Array<{ key: string }>;
      expect(renderedEntities.map((entity) => entity.key)).toEqual([KEY]);
      expect(ownMarker.openPopup).toHaveBeenCalled();
      expect(popupController.open).not.toHaveBeenCalled();

      // Filters changed: the map now draws the stop itself.
      const mapMarker = { isPopupOpen: () => false };
      markerRegistry.has.mockImplementation((key) => key === KEY);
      markerRegistry.get.mockImplementation((key) => (key === KEY ? mapMarker : null));
      viewportOptions.onData([stop as unknown as ViewportStopRow], {
        zoom: 17,
        cacheHit: false,
        reason: 'load',
      } as MapViewportLoaderModule.ViewportRequestContext);

      expect(map.removeLayer).toHaveBeenCalledWith(ownLayer);
      expect(popupController.open).toHaveBeenCalledWith(mapMarker);
      expect(renderEntitiesSpy).toHaveBeenCalledTimes(1);
    });
  });

  test('aborts Top N work and rejects a late response after leaving Top N mode', async () => {
    let respond!: (res: Response) => void;
    let signal: AbortSignal | undefined;
    const fetchMock = jest.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        respond = resolve;
      });
    });
    window.fetch = fetchMock;

    const filters = getFiltersController();
    filters.state.topN = 10;
    filters.state.stopType = ['matched'];

    loadTopNMatches();
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/^\/api\/top_matches\?/);

    filters.state.topN = null;
    void loadDataForViewport();
    expect(signal?.aborted).toBe(true);

    respond({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve([
          {
            id: 99,
            sloid: 'late-sloid',
            osm_node_id: 'late-osm',
            stop_type: 'matched',
            atlas_lat: 46.5,
            atlas_lon: 7.5,
            osm_lat: 46.6,
            osm_lon: 7.6,
          },
        ]),
    } as Response);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(renderEntitiesSpy).not.toHaveBeenCalled();
  });

  test('loads the Top N overlay for a matching-rule sub-filter, with the banner filters', () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      () => new Promise<Response>(() => {}),
    );
    window.fetch = fetchMock;

    const filters = getFiltersController();
    filters.state.topN = 50;
    filters.state.stopType = [];
    filters.state.matchMethods = ['name'];
    filters.state.osmEntityTypes = ['node'];

    loadTopNMatches();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    const query = new URLSearchParams(url.split('?')[1]);
    expect(query.get('limit')).toBe('50');
    expect(query.get('match_method')).toBe('name');
    expect(query.get('osm_entity_types')).toBe('node');
  });

  test('renders both OSM and ATLAS icons in the header summary stats', async () => {
    const summary = document.createElement('div');
    summary.id = 'headerSummaryInfo';
    const stats = document.createElement('div');
    stats.id = 'headerSummaryStats';
    summary.appendChild(stats);
    document.body.appendChild(summary);

    window.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            total_osm_stops: 49474,
            matched_osm_stops: 41855,
            total_atlas_stops: 55169,
            matched_atlas_stops: 49266,
          }),
      } as Response),
    );

    updateHeaderSummary();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const icons = Array.from(stats.querySelectorAll('img.header-summary__stat-icon')).map((img) =>
      img.getAttribute('src'),
    );
    expect(icons).toEqual(['/static/osm.svg', '/static/atlas.svg']);
    expect(stats.textContent).toContain('49,474 OSM stops');
    expect(stats.textContent).toContain('55,169 ATLAS stops');
  });

  test('initIndexMapPage binds #randomStopBtn, popup interactions, unified MobileFilters, and cleans up on destroy', async () => {
    IndexMapPage.destroy();
    document.body.innerHTML =
      '<div class="top-filters-overlay"></div>' +
      '<button id="mobileFiltersToggle"></button>' +
      '<button id="randomStopBtn"></button>' +
      '<div id="activeFilters"></div>' +
      '<div id="map"></div>' +
      '<div id="zoomBannerInfo" class="d-none"></div>';

    const mobileBindSpy = jest.spyOn(MobileFiltersModule, 'bindMobileFilters');
    const fetchMock = jest.fn((url: RequestInfo | URL) => {
      if (String(url).startsWith('/api/random_stop')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              stop: { id: 5, sloid: 'ch:1:sloid:5', stop_type: 'atlas_unmatched' },
              center_lat: 47.0,
              center_lon: 8.0,
              popup_view_type: 'atlas',
            }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ operators: [], total: 0 }),
      } as Response);
    });
    window.fetch = fetchMock;

    const handle = initIndexMapPage();
    try {
      expect(mobileBindSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          elements: {
            overlay: document.querySelector('.top-filters-overlay'),
            toggle: document.getElementById('mobileFiltersToggle'),
          },
        }),
      );

      // Clicking #randomStopBtn triggers /api/random_stop via addEventListener (no inline onclick)
      document.getElementById('randomStopBtn')!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/random_stop'),
        expect.anything(),
      );

      // Popup interaction delegation adds custom filter without window.addCustomFilter
      const popupLink = document.createElement('a');
      popupLink.setAttribute('data-popup-action', 'add-filter');
      popupLink.setAttribute('data-filter-value', '8503000');
      popupLink.setAttribute('data-filter-type', 'station');
      document.body.appendChild(popupLink);
      popupLink.click();
      expect(handle.filters.state.searches.map((entry) => entry.value)).toEqual(['8503000']);

      // Destroy unbinds everything cleanly
      handle.destroy();
      fetchMock.mockClear();
      document.getElementById('randomStopBtn')!.click();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      mobileBindSpy.mockRestore();
    }
  });
});
