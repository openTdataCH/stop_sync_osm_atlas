import type * as Leaflet from 'leaflet';
import type { GtfsSloidMapResponse, GtfsSloidPopupResponse } from '../../frontend/types/api';
import * as HeaderSummaryModule from '../../frontend/src/components/header-summary';
import type { HeaderSummaryController } from '../../frontend/src/components/header-summary';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import type { MapCoreInstance } from '../../frontend/src/components/map-core';
import * as MapLayerRegistryModule from '../../frontend/src/components/map-layer-registry';
import type {
  LayerDescriptor,
  MapLayerRegistryInstance,
  MapLayerRegistryOptions,
} from '../../frontend/src/components/map-layer-registry';
import * as MapPopupControllerModule from '../../frontend/src/components/map-popup-controller';
import type { MapPopupControllerInstance } from '../../frontend/src/components/map-popup-controller';
import * as MapRendererModule from '../../frontend/src/components/map-renderer';
import type { EntityRenderDescriptor } from '../../frontend/src/components/map-renderer';
import * as MapViewportLoaderModule from '../../frontend/src/components/map-viewport-loader';
import type {
  MapViewportLoaderInstance,
  MapViewportLoaderOptions,
  ViewportRequestContext,
} from '../../frontend/src/components/map-viewport-loader';
import * as PopupGtfsSloidModule from '../../frontend/src/components/popup-gtfs-sloid';
import {
  initRoutesGtfsStopIdSloidMap,
  type RoutesGtfsMapController,
} from '../../frontend/src/pages/routes-gtfs-stop-id-sloid';

interface MockLayerGroup {
  layers: unknown[];
  addLayer: jest.Mock;
  removeLayer: jest.Mock;
  clearLayers: jest.Mock;
  eachLayer: jest.Mock;
}

interface MockMarker {
  type: 'atlas' | 'gtfs';
  position: [number, number];
  setLatLng: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
  bindPopup: jest.Mock;
  openPopup: jest.Mock;
  closePopup: jest.Mock;
  unbindPopup: jest.Mock;
}

interface MockRegistryEntry {
  layer: MockMarker;
  descriptor: EntityRenderDescriptor;
}

interface MockRegistry {
  options: MapLayerRegistryOptions<EntityRenderDescriptor, L.Layer, ViewportRequestContext>;
  entries: Map<string, MockRegistryEntry>;
  reconcile: jest.Mock;
  get: jest.Mock;
  destroy: jest.Mock;
}

interface MockBounds {
  getSouth: () => number;
  getWest: () => number;
  getNorth: () => number;
  getEast: () => number;
  pad: jest.Mock;
  contains: jest.Mock;
}

interface MockMap {
  on: jest.Mock;
  off: jest.Mock;
  getCenter: jest.Mock;
  getBounds: jest.Mock;
  getZoom: jest.Mock;
  setView: jest.Mock;
  fitBounds: jest.Mock;
}

interface InstalledPage {
  controller: RoutesGtfsMapController;
  bounds: MockBounds;
  layers: {
    atlasMarkers: MockLayerGroup;
    gtfsMarkers: MockLayerGroup;
    lines: MockLayerGroup;
  };
  mapCore: { map: MockMap; layers: InstalledPage['layers']; destroy: jest.Mock };
  map: MockMap;
  popupController: {
    open: jest.Mock;
    attach: jest.Mock;
    detach: jest.Mock;
    transfer: jest.Mock;
    destroy: jest.Mock;
  };
  registries: MockRegistry[];
  summaryController: {
    setCollapsed: jest.Mock;
    syncFilters: jest.Mock;
    destroy: jest.Mock;
  };
  viewportController: {
    reload: jest.Mock;
    invalidate: jest.Mock;
    pause: jest.Mock;
    destroy: jest.Mock;
  };
  createMapCoreSpy: jest.SpyInstance;
  createPopupControllerSpy: jest.SpyInstance;
  fetchMock: jest.Mock;
  polylineMock: jest.Mock;
  getViewportOptions: () => MapViewportLoaderOptions<GtfsSloidMapResponse>;
}

function response(payload: unknown): Promise<Response> {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(payload),
  } as unknown as Response);
}

function errorResponse(status: number, payload: unknown): Promise<Response> {
  return Promise.resolve({
    ok: false,
    status,
    json: () => Promise.resolve(payload),
  } as unknown as Response);
}

function createLayerGroup(): MockLayerGroup {
  const layers: unknown[] = [];
  return {
    layers,
    addLayer: jest.fn((layer: unknown) => {
      layers.push(layer);
      return layer;
    }),
    removeLayer: jest.fn((layer: unknown) => {
      const index = layers.indexOf(layer);
      if (index !== -1) layers.splice(index, 1);
    }),
    clearLayers: jest.fn(() => {
      layers.length = 0;
    }),
    eachLayer: jest.fn((callback: (layer: unknown) => void) => {
      layers.slice().forEach(callback);
    }),
  };
}

function createMarker(position: [number, number], type: 'atlas' | 'gtfs'): MockMarker {
  const marker: MockMarker = {
    type,
    position,
    setLatLng: jest.fn(function (this: MockMarker, nextPosition: [number, number]) {
      this.position = nextPosition;
      return this;
    }),
    on: jest.fn(),
    off: jest.fn(),
    bindPopup: jest.fn(),
    openPopup: jest.fn(),
    closePopup: jest.fn(),
    unbindPopup: jest.fn(),
  };
  return marker;
}

function createRegistryMock(
  registries: MockRegistry[],
  options: MapLayerRegistryOptions<LayerDescriptor, L.Layer, unknown>,
): MapLayerRegistryInstance<LayerDescriptor, L.Layer, unknown> {
  const typedOptions = options as unknown as MapLayerRegistryOptions<
    EntityRenderDescriptor,
    L.Layer,
    ViewportRequestContext
  >;
  const entries = new Map<string, MockRegistryEntry>();
  const registry: MockRegistry = {
    options: typedOptions,
    entries,
    reconcile: jest.fn((descriptors: readonly EntityRenderDescriptor[], context?: ViewportRequestContext) => {
      const nextKeys = new Set<string>();
      for (const descriptor of descriptors) {
        nextKeys.add(descriptor.key);
        const current = entries.get(descriptor.key);
        if (!current) {
          const layer = typedOptions.create(descriptor, context) as unknown as MockMarker;
          typedOptions.layerGroup.addLayer(layer as unknown as L.Layer);
          entries.set(descriptor.key, { layer, descriptor });
          continue;
        }
        if (current.descriptor.renderSignature !== descriptor.renderSignature) {
          const replacement = typedOptions.create(descriptor, context) as unknown as MockMarker;
          typedOptions.layerGroup.addLayer(replacement as unknown as L.Layer);
          typedOptions.onRemove?.(current.layer as unknown as L.Layer, current.descriptor, {
            key: descriptor.key,
            reason: 'replace',
            context,
            replacementLayer: replacement as unknown as L.Layer,
            replacementDescriptor: descriptor,
          });
          typedOptions.layerGroup.removeLayer(current.layer as unknown as L.Layer);
          entries.set(descriptor.key, { layer: replacement, descriptor });
          continue;
        }
        typedOptions.update?.(
          current.layer as unknown as L.Layer,
          descriptor,
          current.descriptor,
          context,
        );
        current.descriptor = descriptor;
      }
      for (const [key, current] of Array.from(entries.entries())) {
        if (nextKeys.has(key)) continue;
        typedOptions.onRemove?.(current.layer as unknown as L.Layer, current.descriptor, {
          key,
          reason: 'reconcile-remove',
          context,
          replacementLayer: null,
          replacementDescriptor: null,
        });
        typedOptions.layerGroup.removeLayer(current.layer as unknown as L.Layer);
        entries.delete(key);
      }
    }),
    get: jest.fn((key: string | number) => entries.get(String(key))?.layer ?? null),
    destroy: jest.fn(() => {
      for (const [key, current] of Array.from(entries.entries())) {
        typedOptions.onRemove?.(current.layer as unknown as L.Layer, current.descriptor, {
          key,
          reason: 'destroy',
          context: undefined,
          replacementLayer: null,
          replacementDescriptor: null,
        });
      }
      entries.clear();
    }),
  };
  registries.push(registry);
  return registry as unknown as MapLayerRegistryInstance<LayerDescriptor, L.Layer, unknown>;
}

function samplePayload(overrides?: Partial<GtfsSloidMapResponse>): GtfsSloidMapResponse {
  return {
    atlas_stops: [
      {
        sloid: 'ch:1:sloid:1',
        atlas_lat: 46.5,
        atlas_lon: 7.5,
        match_status: 'matched',
        matched_gtfs_count: 1,
        has_atlas_duplicate: false,
      },
    ],
    gtfs_stops: [
      {
        stop_id: '8500:0:1',
        stop_lat: 46.6,
        stop_lon: 7.6,
        match_status: 'matched',
        matched_sloid_count: 1,
      },
    ],
    matches: [
      {
        stop_id: '8500:0:1',
        sloid: 'ch:1:sloid:1',
        match_method: 'original_stop_id',
        distance_m: 1,
        atlas_lat: 46.5,
        atlas_lon: 7.5,
        gtfs_stop_lat: 46.6,
        gtfs_stop_lon: 7.6,
      },
    ],
    meta: {
      zoom: 17,
      gtfs_capped: false,
      atlas_capped: false,
      gtfs_returned: 1,
      atlas_returned: 1,
      matches_returned: 1,
    },
    ...overrides,
  };
}

describe('Routes GTFS stop_id/SLOID map adapter', () => {
  let activeController: RoutesGtfsMapController | null = null;
  let previousLeaflet: typeof Leaflet | undefined;
  let originalFetch: typeof window.fetch;
  let originalMatchMedia: typeof window.matchMedia;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    originalFetch = window.fetch;
    originalMatchMedia = window.matchMedia;
  });

  afterEach(() => {
    activeController?.destroy();
    activeController = null;
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    holder.L = previousLeaflet;
    window.fetch = originalFetch;
    window.matchMedia = originalMatchMedia;
    history.replaceState(null, '', '/');
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function installPage(fetchImpl?: (url: string) => Promise<Response>): InstalledPage {
    activeController?.destroy();
    activeController = null;

    document.body.innerHTML = `
      <div id="headerSummaryInfo">
        <button id="headerSummaryMobileToggle"></button>
        <div id="headerSummaryStats"></div>
        <div id="headerSummaryFiltersRow">
          <button id="headerSummaryFiltersToggle"></button>
          <a id="clearAllFilters" href="#">Clear all</a>
        </div>
        <div id="headerSummaryFiltersPanel"><div id="activeFilters"></div></div>
      </div>
      <div id="routesGtfsStopIdSloidControls">
        <form id="routesGtfsStopIdSloidSearchForm">
          <button id="routesGtfsStopIdSloidSearchButton" type="submit">Search</button>
          <input id="routesGtfsStopIdSloidSearchInput">
          <div id="routesGtfsStopIdSloidSearchHint" class="d-none"></div>
          <div id="routesGtfsStopIdSloidSearchFeedback" class="d-none"></div>
        </form>
        <input id="routesGtfsMatchedAll" type="checkbox">
        <div id="routesGtfsMatchMethodsSection" class="d-none"><div id="routesGtfsMatchMethods"></div></div>
        <input id="routesGtfsUnmatchedGtfs" type="checkbox">
        <input id="routesGtfsUnmatchedAtlas" type="checkbox">
      </div>
      <div id="routesGtfsStopIdSloidStatus" class="zoom-banner d-none">
        <span id="routesGtfsStopIdSloidStatusText"></span>
        <button id="routesGtfsStopIdSloidRetry" hidden>Retry</button>
      </div>
      <div id="routesGtfsStopIdSloidMap"></div>
      <script type="application/json" id="routesGtfsStopIdSloidConfig">
        {"summaryUrl":"/summary","mapUrl":"/map","searchUrl":"/search","popupUrl":"/popup"}
      </script>
    `;

    window.ReviewConfig = {
      map_center: [46.8, 8.2],
      map_zoom: 8,
      map_min_zoom: 8,
      map_bounds: [
        [45.5, 5.5],
        [48, 11],
      ],
    };

    const bounds: MockBounds = {
      getSouth: () => 46,
      getWest: () => 7,
      getNorth: () => 47,
      getEast: () => 8,
      pad: jest.fn(function (this: MockBounds) {
        return this;
      }),
      contains: jest.fn(() => true),
    };
    const map: MockMap = {
      on: jest.fn(),
      off: jest.fn(),
      getCenter: jest.fn(() => ({ lat: 46.8, lng: 8.2 })),
      getBounds: jest.fn(() => bounds),
      getZoom: jest.fn(() => 12),
      setView: jest.fn(),
      fitBounds: jest.fn(),
    };
    const layers = {
      atlasMarkers: createLayerGroup(),
      gtfsMarkers: createLayerGroup(),
      lines: createLayerGroup(),
    };
    const mapCore = {
      map,
      layers,
      destroy: jest.fn(),
    };
    const viewportController = {
      reload: jest.fn(() => Promise.resolve({ status: 'loaded' as const })),
      invalidate: jest.fn(),
      pause: jest.fn(() => jest.fn()),
      destroy: jest.fn(),
    };
    const popupController = {
      open: jest.fn(() => Promise.resolve({ status: 'loaded' as const })),
      attach: jest.fn(),
      detach: jest.fn(),
      transfer: jest.fn(() => Promise.resolve({ status: 'transferred' as const })),
      destroy: jest.fn(),
    };
    const summaryController = {
      setCollapsed: jest.fn(),
      syncFilters: jest.fn(),
      destroy: jest.fn(),
    };
    const registries: MockRegistry[] = [];
    let viewportOptions!: MapViewportLoaderOptions<GtfsSloidMapResponse>;

    const polylineMock = jest.fn((coordinates: unknown, options: unknown) => ({
      coordinates,
      options,
    }));
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    holder.L = {
      circleMarker: jest.fn((position: [number, number]) => createMarker(position, 'gtfs')),
      marker: jest.fn((position: [number, number]) => createMarker(position, 'atlas')),
      divIcon: jest.fn((options: unknown) => options),
      polyline: polylineMock,
      layerGroup: jest.fn(createLayerGroup),
    } as unknown as typeof Leaflet;

    window.matchMedia = jest.fn(() => ({ matches: false }) as MediaQueryList);

    const fetchMock = jest.fn((url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (fetchImpl) return fetchImpl(urlStr);
      if (urlStr === '/summary') {
        return response({
          total_gtfs_stops: 1,
          total_atlas_stops: 1,
          gtfs_coverage_percent: 100,
          atlas_coverage_percent: 100,
          match_methods: [
            { value: 'original_stop_id', label: 'Original stop_id', count: 7 },
            { value: 'coordinate_proximity', label: 'Coordinate proximity', count: 2 },
          ],
        });
      }
      return response({});
    });
    window.fetch = fetchMock;

    const createMapCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation(
        () =>
          mapCore as unknown as MapCoreInstance<'atlasMarkers' | 'gtfsMarkers' | 'lines'>,
      );
    jest
      .spyOn(MapViewportLoaderModule, 'createMapViewportLoader')
      .mockImplementation((options) => {
        viewportOptions = options as unknown as MapViewportLoaderOptions<GtfsSloidMapResponse>;
        return viewportController as unknown as MapViewportLoaderInstance<unknown>;
      });
    jest
      .spyOn(MapLayerRegistryModule, 'createMapLayerRegistry')
      .mockImplementation((options) =>
        createRegistryMock(
          registries,
          options as unknown as MapLayerRegistryOptions<LayerDescriptor, L.Layer, unknown>,
        ),
      );
    const createPopupControllerSpy = jest
      .spyOn(MapPopupControllerModule, 'createMapPopupController')
      .mockImplementation(
        () => popupController as unknown as MapPopupControllerInstance<unknown, string, L.Popup>,
      );
    jest
      .spyOn(MapRendererModule, 'createPopupWithOptions')
      .mockImplementation((content) => ({ content }) as unknown as L.Popup);
    jest
      .spyOn(PopupGtfsSloidModule, 'generateGtfsStopIdSloidPopupHtml')
      .mockImplementation((payload) => `<p>${payload.entity_type}</p>`);
    jest
      .spyOn(HeaderSummaryModule, 'bindHeaderSummary')
      .mockImplementation(() => summaryController as unknown as HeaderSummaryController);

    const controller = initRoutesGtfsStopIdSloidMap()!;
    activeController = controller;

    return {
      controller,
      bounds,
      layers,
      mapCore,
      map,
      popupController,
      registries,
      summaryController,
      viewportController,
      createMapCoreSpy,
      createPopupControllerSpy,
      fetchMock,
      polylineMock,
      getViewportOptions: () => viewportOptions,
    };
  }

  test('uses shared primitives and preserves markers with stable keys', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    const context = { zoom: 17 } as ViewportRequestContext;

    viewportOptions.onData(samplePayload(), context);
    const firstAtlasMarker = page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer;
    const firstGtfsMarker = page.registries[1]!.entries.get('gtfs:8500:0:1')!.layer;

    viewportOptions.onData(
      samplePayload({
        atlas_stops: [
          {
            sloid: 'ch:1:sloid:1',
            atlas_lat: 46.7,
            atlas_lon: 7.7,
            match_status: 'matched',
            matched_gtfs_count: 1,
            has_atlas_duplicate: false,
          },
        ],
      }),
      context,
    );

    expect(page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer).toBe(firstAtlasMarker);
    expect(page.registries[1]!.entries.get('gtfs:8500:0:1')!.layer).toBe(firstGtfsMarker);
    expect('_routesGtfsDescriptor' in firstAtlasMarker).toBe(false);
    const updatedAtlasPosition = firstAtlasMarker.setLatLng.mock.calls[0]![0] as [number, number];
    expect(updatedAtlasPosition[0]).toBeCloseTo(46.701);
    expect(updatedAtlasPosition[1]).toBeCloseTo(7.701);
    expect(page.popupController.attach).toHaveBeenCalledWith(
      firstAtlasMarker,
      expect.objectContaining({ key: 'atlas:ch:1:sloid:1' }),
    );
    expect(page.layers.lines.clearLayers).toHaveBeenCalledTimes(2);
    expect((window as unknown as { map?: unknown }).map).toBeUndefined();
    expect(page.createMapCoreSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        container: document.getElementById('routesGtfsStopIdSloidMap'),
        popupBehavior: true,
        invalidateOnResize: true,
      }),
    );
  });

  test('draws match lines between keyed display positions instead of raw snapshots', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    page.polylineMock.mockClear();

    viewportOptions.onData(
      samplePayload({
        matches: [
          {
            stop_id: '8500:0:1',
            sloid: 'ch:1:sloid:1',
            match_method: null,
            distance_m: null,
            atlas_lat: null,
            atlas_lon: null,
            gtfs_stop_lat: null,
            gtfs_stop_lon: null,
          },
        ],
      }),
      { zoom: 20 } as ViewportRequestContext,
    );

    expect(page.polylineMock).toHaveBeenCalledTimes(1);
    const call = page.polylineMock.mock.calls[0]!;
    expect(call[0]).toEqual([
      page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.descriptor.displayPosition,
      page.registries[1]!.entries.get('gtfs:8500:0:1')!.descriptor.displayPosition,
    ]);
  });

  test('rejects malformed relationships without endpoint identities', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    page.polylineMock.mockClear();

    viewportOptions.onData(
      samplePayload({
        matches: [
          {
            stop_id: '',
            sloid: '',
            match_method: null,
            distance_m: null,
            atlas_lat: 46.51,
            atlas_lon: 7.51,
            gtfs_stop_lat: 46.61,
            gtfs_stop_lon: 7.61,
          },
          {
            stop_id: '',
            sloid: '',
            match_method: null,
            distance_m: null,
            atlas_lat: null,
            atlas_lon: null,
            gtfs_stop_lat: 46.61,
            gtfs_stop_lon: 7.61,
          },
        ],
      }),
      { zoom: 20 } as ViewportRequestContext,
    );

    expect(page.polylineMock).not.toHaveBeenCalled();
  });

  test('transfers popup state only when a zoom signature replaces a marker', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    const dupAtlas = { ...samplePayload().atlas_stops[0]!, has_atlas_duplicate: true };

    viewportOptions.onData(
      samplePayload({ atlas_stops: [dupAtlas] }),
      { zoom: 17 } as ViewportRequestContext,
    );
    const oldAtlasMarker = page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer;
    viewportOptions.onData(
      samplePayload({ atlas_stops: [dupAtlas] }),
      { zoom: 19 } as ViewportRequestContext,
    );
    const replacement = page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer;

    expect(replacement).not.toBe(oldAtlasMarker);
    expect(page.popupController.transfer).toHaveBeenCalledWith(oldAtlasMarker, replacement);
    expect(page.popupController.detach).not.toHaveBeenCalledWith(oldAtlasMarker);

    viewportOptions.onData(samplePayload({ atlas_stops: [] }), { zoom: 19 } as ViewportRequestContext);
    expect(page.popupController.detach).toHaveBeenCalledWith(replacement);
  });

  test('serializes filters into requests and cache identity, then invalidates once per change', async () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();

    await page.controller.setFilters({
      operator: ['tl', 'sbb', 'tl', ' tl '],
      matched: ' yes ',
      zoom: 99,
      search_kind: 'uic',
      search_value: '8503000',
      empty: '',
    });

    expect(page.controller.getFilters()).toEqual({
      matched: 'yes',
      operator: ['sbb', 'tl'],
    });
    expect(page.controller.getActiveFilterCount()).toBe(3);
    expect(page.viewportController.invalidate).toHaveBeenCalledTimes(1);
    expect(page.viewportController.reload).toHaveBeenLastCalledWith({
      force: true,
      reason: 'filters-change',
    });

    const context = {
      requestBounds: page.bounds,
      zoom: 12,
      signal: new AbortController().signal,
    } as unknown as ViewportRequestContext;
    expect(viewportOptions.getRequestIdentity!(context)).toBe(
      'mode=overview&limit=1800&filters=matched=yes&operator=sbb&operator=tl&search=',
    );

    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response(samplePayload()));
    await viewportOptions.load(context);
    const requestUrl = new URL(String(page.fetchMock.mock.calls[0]![0]), 'https://example.test');
    expect(requestUrl.searchParams.get('min_lat')).toBe('46');
    expect(requestUrl.searchParams.get('zoom')).toBe('12');
    expect(requestUrl.searchParams.get('limit')).toBe('1800');
    expect(requestUrl.searchParams.get('include_matches')).toBe('0');
    expect(requestUrl.searchParams.get('matched')).toBe('yes');
    expect(requestUrl.searchParams.getAll('operator')).toEqual(['sbb', 'tl']);
    expect(requestUrl.searchParams.getAll('zoom')).toEqual(['12']);

    await page.controller.setFilters({
      matched: 'yes',
      operator: ['tl', 'sbb'],
    });
    expect(page.viewportController.invalidate).toHaveBeenCalledTimes(1);
  });

  test('builds matched method and unmatched filters from the map pills', async () => {
    const page = installPage();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const methods = Array.from(
      document.querySelectorAll<HTMLInputElement>('.routes-gtfs-match-method'),
    );
    expect(methods).toHaveLength(2);
    expect(
      document.getElementById('routesGtfsMatchMethodsSection')!.classList.contains('d-none'),
    ).toBe(false);

    methods[0]!.checked = true;
    methods[0]!.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    expect(page.controller.getFilters()).toEqual({
      match_method: ['original_stop_id'],
    });
    expect(
      (document.getElementById('routesGtfsMatchedAll') as HTMLInputElement).indeterminate,
    ).toBe(true);
    expect(document.getElementById('activeFilters')!.textContent).toContain(
      'Matched: Original stop_id',
    );

    const gtfsUnmatched = document.getElementById('routesGtfsUnmatchedGtfs') as HTMLInputElement;
    gtfsUnmatched.checked = true;
    gtfsUnmatched.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    expect(page.controller.getFilters()).toEqual({
      match_method: ['original_stop_id'],
      status: ['gtfs_unmatched'],
    });

    const context = {
      requestBounds: page.bounds,
      zoom: 13,
      signal: null,
    } as unknown as ViewportRequestContext;
    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response(samplePayload()));
    await page.getViewportOptions().load(context);
    const requestUrl = new URL(String(page.fetchMock.mock.calls[0]![0]), 'https://example.test');
    expect(requestUrl.searchParams.getAll('match_method')).toEqual(['original_stop_id']);
    expect(requestUrl.searchParams.getAll('status')).toEqual(['gtfs_unmatched']);

    const allMatched = document.getElementById('routesGtfsMatchedAll') as HTMLInputElement;
    allMatched.checked = true;
    allMatched.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
    expect(page.controller.getFilters()).toEqual({
      status: ['gtfs_unmatched', 'matched'],
    });
    expect(methods.every((checkbox) => checkbox.checked)).toBe(true);
  });

  test('shares the Index zoom budget and reuses contained buffered viewports', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();

    expect(viewportOptions.debounceMs).toBe(150);
    expect(viewportOptions.getRequestIdentity!({ zoom: 12 } as ViewportRequestContext)).toBe(
      'mode=overview&limit=1800&filters=&search=',
    );
    expect(viewportOptions.getRequestIdentity!({ zoom: 13 } as ViewportRequestContext)).toBe(
      'mode=limited&limit=1800&filters=&search=',
    );
    expect(viewportOptions.getRequestIdentity!({ zoom: 14 } as ViewportRequestContext)).toBe(
      'mode=limited&limit=1800&filters=&search=',
    );
    expect(viewportOptions.getRequestIdentity!({ zoom: 15 } as ViewportRequestContext)).toBe(
      'mode=full&limit=all&filters=&search=',
    );

    expect(
      viewportOptions.buildRequestBounds!({
        bounds: page.bounds as unknown as L.LatLngBounds,
        zoom: 12,
      } as ViewportRequestContext),
    ).toBe(page.bounds);
    expect(page.bounds.pad).toHaveBeenLastCalledWith(0.5);
    expect(
      viewportOptions.buildRequestBounds!({
        bounds: page.bounds as unknown as L.LatLngBounds,
        zoom: 14,
      } as ViewportRequestContext),
    ).toBe(page.bounds);
    expect(page.bounds.pad).toHaveBeenLastCalledWith(0.35);

    const cached = {
      zoom: 13,
      bounds: page.bounds as unknown as L.LatLngBounds,
      requestBounds: page.bounds as unknown as L.LatLngBounds,
      identity: '',
      data: samplePayload({
        meta: {
          zoom: 13,
          atlas_capped: false,
          gtfs_capped: false,
          gtfs_returned: 1,
          atlas_returned: 1,
          matches_returned: 1,
        },
      }),
    };
    expect(
      viewportOptions.shouldReuse!(cached, {
        zoom: 14,
        bounds: page.bounds as unknown as L.LatLngBounds,
      } as ViewportRequestContext),
    ).toBe(true);
    expect(page.bounds.pad).toHaveBeenLastCalledWith(-0.05);

    cached.data = samplePayload({
      meta: {
        zoom: 13,
        atlas_capped: true,
        gtfs_capped: false,
        gtfs_returned: 1,
        atlas_returned: 1,
        matches_returned: 1,
      },
    });
    expect(
      viewportOptions.shouldReuse!(cached, {
        zoom: 14,
        bounds: page.bounds as unknown as L.LatLngBounds,
      } as ViewportRequestContext),
    ).toBe(false);
    expect(
      viewportOptions.shouldReuse!(cached, {
        zoom: 13,
        bounds: page.bounds as unknown as L.LatLngBounds,
      } as ViewportRequestContext),
    ).toBe(true);
  });

  test('uses the shared zoom banner, hides low-zoom lines, and never says Updating map', async () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    const status = document.getElementById('routesGtfsStopIdSloidStatus')!;
    const statusText = document.getElementById('routesGtfsStopIdSloidStatusText')!;

    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response(samplePayload()));
    await viewportOptions.load({
      requestBounds: page.bounds,
      zoom: 12,
      signal: null,
    } as unknown as ViewportRequestContext);
    expect(status.classList.contains('d-none')).toBe(false);
    expect(statusText.textContent).toBe('Zoom in to see all markers here.');
    expect(statusText.textContent).not.toContain('Updating');

    page.polylineMock.mockClear();
    viewportOptions.onData(samplePayload(), { zoom: 12, cacheHit: false } as ViewportRequestContext);
    expect(page.polylineMock).not.toHaveBeenCalled();
    expect(status.classList.contains('d-none')).toBe(false);

    viewportOptions.onData(samplePayload(), { zoom: 13, cacheHit: false } as ViewportRequestContext);
    expect(page.polylineMock).toHaveBeenCalledTimes(1);
    expect(status.classList.contains('d-none')).toBe(true);

    viewportOptions.onData(
      samplePayload({
        meta: {
          zoom: 15,
          gtfs_capped: true,
          atlas_capped: false,
          gtfs_returned: 1,
          atlas_returned: 1,
          matches_returned: 1,
        },
      }),
      { zoom: 15, cacheHit: false } as ViewportRequestContext,
    );
    expect(status.classList.contains('d-none')).toBe(false);
    expect(statusText.textContent).toBe(
      'Zoom in to see all. Some matches may show only one side.',
    );
  });

  test('hides the zoom banner while GTFS map filter dropdowns are open', () => {
    const page = installPage();
    const status = document.getElementById('routesGtfsStopIdSloidStatus')!;
    const controls = document.getElementById('routesGtfsStopIdSloidControls')!;
    const firstDropdown = document.createElement('div');
    const secondDropdown = document.createElement('div');
    firstDropdown.className = 'dropdown';
    secondDropdown.className = 'dropdown';
    controls.append(firstDropdown, secondDropdown);

    page.getViewportOptions().onData(samplePayload(), {
      zoom: 12,
      cacheHit: false,
    } as ViewportRequestContext);
    expect(status.classList.contains('d-none')).toBe(false);

    firstDropdown.dispatchEvent(new Event('shown.bs.dropdown', { bubbles: true }));
    expect(status.classList.contains('zoom-banner--faded')).toBe(true);

    secondDropdown.dispatchEvent(new Event('shown.bs.dropdown', { bubbles: true }));
    firstDropdown.dispatchEvent(new Event('hidden.bs.dropdown', { bubbles: true }));
    expect(status.classList.contains('zoom-banner--faded')).toBe(true);

    secondDropdown.dispatchEvent(new Event('hidden.bs.dropdown', { bubbles: true }));
    expect(status.classList.contains('zoom-banner--faded')).toBe(false);
  });

  test('does not reconcile an unchanged same-zoom cache hit', () => {
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    const payload = samplePayload();

    viewportOptions.onData(payload, { zoom: 14, cacheHit: false } as ViewportRequestContext);
    const atlasCalls = page.registries[0]!.reconcile.mock.calls.length;
    const gtfsCalls = page.registries[1]!.reconcile.mock.calls.length;

    viewportOptions.onData(payload, { zoom: 14, cacheHit: true } as ViewportRequestContext);

    expect(page.registries[0]!.reconcile).toHaveBeenCalledTimes(atlasCalls);
    expect(page.registries[1]!.reconcile).toHaveBeenCalledTimes(gtfsCalls);
  });

  test('keeps rendered layers on errors and exposes capped and retry states', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const page = installPage();
    const viewportOptions = page.getViewportOptions();
    const status = document.getElementById('routesGtfsStopIdSloidStatus')!;
    const statusText = document.getElementById('routesGtfsStopIdSloidStatusText')!;
    const retry = document.getElementById('routesGtfsStopIdSloidRetry') as HTMLButtonElement;

    viewportOptions.onData(
      samplePayload({
        meta: {
          zoom: 12,
          atlas_capped: true,
          gtfs_capped: false,
          atlas_returned: 250,
          gtfs_returned: 1,
          matches_returned: 1,
        },
      }),
      { zoom: 12 } as ViewportRequestContext,
    );
    const atlasMarker = page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer;
    const lineCount = page.layers.lines.layers.length;

    expect(status.classList.contains('d-none')).toBe(false);
    expect(status.dataset.state).toBe('zoom');
    expect(statusText.textContent).toBe(
      'Zoom in to see all. Some matches may show only one side.',
    );

    viewportOptions.onError!(new Error('offline'), {
      map: page.map as unknown as L.Map,
      reason: 'reload',
      sequence: 1,
    });
    expect(page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer).toBe(atlasMarker);
    expect(page.layers.lines.layers).toHaveLength(lineCount);
    expect(status.dataset.state).toBe('error');
    expect(statusText.textContent).toContain('last successful result');
    expect(retry.hidden).toBe(false);

    retry.click();
    expect(page.viewportController.reload).toHaveBeenLastCalledWith({
      force: true,
      reason: 'retry',
    });
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to refresh GTFS stop_id/SLOID map',
      expect.any(Error),
    );
    consoleError.mockRestore();
  });

  test('injects the GTFS popup URL and renderer into the popup controller', async () => {
    const page = installPage();
    expect(page.createPopupControllerSpy.mock.calls[0]![0]).not.toHaveProperty('loadingContent');
    page.getViewportOptions().onData(samplePayload(), { zoom: 12 } as ViewportRequestContext);
    const atlasBinding = page.popupController.attach.mock.calls.find(
      (call: unknown[]) => (call[1] as { key: string }).key === 'atlas:ch:1:sloid:1',
    )![1] as {
      load: (ctx: { signal: AbortSignal }) => Promise<GtfsSloidPopupResponse>;
      render: (payload: GtfsSloidPopupResponse) => string;
    };
    const gtfsBinding = page.popupController.attach.mock.calls.find(
      (call: unknown[]) => (call[1] as { key: string }).key === 'gtfs:8500:0:1',
    )![1] as {
      load: (ctx: { signal: AbortSignal }) => Promise<GtfsSloidPopupResponse>;
      render: (payload: GtfsSloidPopupResponse) => string;
    };

    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response({ entity_type: 'atlas' }));
    const atlasPayload = await atlasBinding.load({ signal: new AbortController().signal });
    const atlasUrl = new URL(String(page.fetchMock.mock.calls[0]![0]), 'https://example.test');
    expect(atlasUrl.searchParams.get('entity_type')).toBe('atlas');
    expect(atlasUrl.searchParams.get('sloid')).toBe('ch:1:sloid:1');
    expect(atlasBinding.render(atlasPayload)).toBe('<p>atlas</p>');

    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response({ entity_type: 'gtfs' }));
    await gtfsBinding.load({ signal: new AbortController().signal });
    const gtfsUrl = new URL(String(page.fetchMock.mock.calls[0]![0]), 'https://example.test');
    expect(gtfsUrl.searchParams.get('entity_type')).toBe('gtfs');
    expect(gtfsUrl.searchParams.get('stop_id')).toBe('8500:0:1');
  });

  test('searches exact identifiers, focuses all results, and serializes the active search', async () => {
    const page = installPage();
    const targets = [
      { entity_type: 'atlas' as const, identifier: 'ch:1:sloid:92000', lat: 46.5, lon: 7.5 },
      { entity_type: 'gtfs' as const, identifier: '8507000:0:1', lat: 46.5002, lon: 7.5002 },
    ];
    page.fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).startsWith('/search?')) return response({ targets });
      return response(samplePayload());
    });

    const result = await page.controller.search('ch:1:sloid:92000');

    expect(result.status).toBe('found');
    expect(page.controller.getSearch()).toEqual({
      kind: 'sloid',
      value: 'ch:1:sloid:92000',
      targets,
    });
    expect(page.map.fitBounds).toHaveBeenCalledWith(
      [
        [46.5, 7.5],
        [46.5002, 7.5002],
      ],
      expect.objectContaining({ maxZoom: 16, animate: false }),
    );
    expect(document.getElementById('activeFilters')!.textContent).toContain(
      'SLOID: ch:1:sloid:92000',
    );
    expect(page.controller.getActiveFilterCount()).toBe(1);

    const viewportOptions = page.getViewportOptions();
    const context = {
      requestBounds: page.bounds,
      zoom: 12,
      signal: null,
    } as unknown as ViewportRequestContext;
    expect(viewportOptions.getRequestIdentity!(context)).toBe(
      'mode=overview&limit=1800&filters=&search=search_kind=sloid&search_value=ch%3A1%3Asloid%3A92000',
    );
    page.fetchMock.mockClear();
    page.fetchMock.mockImplementation(() => response(samplePayload()));
    await viewportOptions.load(context);
    const requestUrl = new URL(String(page.fetchMock.mock.calls[0]![0]), 'https://example.test');
    expect(requestUrl.searchParams.get('search_kind')).toBe('sloid');
    expect(requestUrl.searchParams.get('search_value')).toBe('ch:1:sloid:92000');

    document.querySelector<HTMLElement>('.remove-gtfs-identifier-search')!.click();
    await Promise.resolve();
    expect(page.controller.getSearch()).toBeNull();
    expect(page.viewportController.reload).toHaveBeenLastCalledWith({
      force: true,
      reason: 'identifier-search-clear',
    });
  });

  test.each([
    ['8503000', 'uic', '8503000'],
    ['uic: 8507000', 'uic', '8507000'],
    ['8507000:0:1', 'gtfs_stop_id', '8507000:0:1'],
    ['stop_id: custom-stop', 'gtfs_stop_id', 'custom-stop'],
  ])('parses %s as %s and focuses a single result', async (query, kind, value) => {
    const page = installPage();
    page.fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).startsWith('/search?')) {
        return response({ targets: [{ entity_type: 'gtfs', identifier: value, lat: 47, lon: 8 }] });
      }
      return response({});
    });

    await page.controller.search(query);

    const searchCall = page.fetchMock.mock.calls.find((call: unknown[]) =>
      String(call[0]).startsWith('/search?'),
    );
    const searchUrl = new URL(String(searchCall![0]), 'https://example.test');
    expect(searchUrl.searchParams.get('kind')).toBe(kind);
    expect(searchUrl.searchParams.get('value')).toBe(value);
    expect(page.map.setView).toHaveBeenCalledWith([47, 8], 16, { animate: false });
  });

  test('keeps the current search on a failed replacement and reports the error accessibly', async () => {
    const page = installPage();
    page.fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.startsWith('/search?')) {
        return urlStr.includes('existing')
          ? response({
              targets: [{ entity_type: 'gtfs', identifier: 'existing', lat: 47, lon: 8 }],
            })
          : errorResponse(404, { error: 'Not found' });
      }
      return response({});
    });
    await page.controller.search('stop_id:existing');

    const result = await page.controller.search('stop_id:missing');

    expect(result.status).toBe('error');
    expect(page.controller.getSearch()!.value).toBe('existing');
    const feedback = document.getElementById('routesGtfsStopIdSloidSearchFeedback')!;
    expect(feedback.textContent).toContain('No mappable stop');
    expect(
      document.getElementById('routesGtfsStopIdSloidSearchInput')!.getAttribute('aria-invalid'),
    ).toBe('true');
  });

  test('clear all resets both future domain filters and the identifier search in one reload', async () => {
    const page = installPage();
    page.fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).startsWith('/search?')) {
        return response({
          targets: [{ entity_type: 'gtfs', identifier: 'one', lat: 47, lon: 8 }],
        });
      }
      return response({});
    });
    await page.controller.setFilters({ operator: ['SBB'] });
    await page.controller.search('stop_id:one');
    page.viewportController.invalidate.mockClear();
    page.viewportController.reload.mockClear();

    await page.controller.clearAllFilters();

    expect(page.controller.getFilters()).toEqual({});
    expect(page.controller.getSearch()).toBeNull();
    expect(page.controller.getActiveFilterCount()).toBe(0);
    expect(page.viewportController.invalidate).toHaveBeenCalledTimes(1);
    expect(page.viewportController.reload).toHaveBeenCalledWith({
      force: true,
      reason: 'all-filters-clear',
    });
  });

  test('reports an older search as stale when it is superseded during map focus', async () => {
    const page = installPage();
    let finishFirstFocus!: (value: { status: 'loaded' }) => void;
    let markFirstFocusStarted!: () => void;
    const firstFocusStarted = new Promise<void>((resolve) => {
      markFirstFocusStarted = resolve;
    });
    page.viewportController.reload
      .mockImplementationOnce(() => {
        markFirstFocusStarted();
        return new Promise<{ status: 'loaded' }>((resolve) => {
          finishFirstFocus = resolve;
        });
      })
      .mockResolvedValue({ status: 'loaded' });
    page.fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const urlStr = String(url);
      if (urlStr.startsWith('/search?')) {
        const value = new URL(urlStr, 'https://example.test').searchParams.get('value');
        return response({
          targets: [{ entity_type: 'gtfs', identifier: value, lat: 47, lon: 8 }],
        });
      }
      return response({});
    });

    const first = page.controller.search('stop_id:first');
    await firstFocusStarted;
    const second = await page.controller.search('stop_id:second');
    finishFirstFocus({ status: 'loaded' });

    expect(second.status).toBe('found');
    expect((await first).status).toBe('stale');
    expect(page.controller.getSearch()!.value).toBe('second');
  });

  test('renders summary stats safely via DOM nodes without injecting unescaped HTML', async () => {
    installPage((url) => {
      if (url === '/summary') {
        return response({
          total_gtfs_stops: 42,
          gtfs_coverage_percent: 91.5,
          total_atlas_stops: 50,
          atlas_coverage_percent: 84,
          match_methods: [],
        });
      }
      return response({});
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const stats = document.getElementById('headerSummaryStats')!;
    expect(stats.querySelectorAll('.header-summary__stat')).toHaveLength(2);
    expect(stats.textContent).toContain('42 GTFS (91.5% matched)');
    expect(stats.textContent).toContain('50 ATLAS (84% matched)');
  });

  test('cancels pending search blur timer on refocus and destroy, and respects bfcache pagehide', () => {
    jest.useFakeTimers();
    const page = installPage();
    const input = document.getElementById('routesGtfsStopIdSloidSearchInput') as HTMLInputElement;
    const hint = document.getElementById('routesGtfsStopIdSloidSearchHint')!;

    input.dispatchEvent(new Event('focus'));
    expect(hint.classList.contains('d-none')).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect(jest.getTimerCount()).toBe(1);

    // Refocus cancels the pending blur timer so the hint stays visible.
    input.dispatchEvent(new Event('focus'));
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(200);
    expect(hint.classList.contains('d-none')).toBe(false);

    // Persisted pagehide keeps the controller alive.
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(page.mapCore.destroy).not.toHaveBeenCalled();

    // Non-persisted pagehide clears any pending blur timer and tears down.
    input.dispatchEvent(new Event('blur'));
    expect(jest.getTimerCount()).toBe(1);
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    expect(jest.getTimerCount()).toBe(0);
    expect(page.mapCore.destroy).toHaveBeenCalledTimes(1);
    activeController = null;
  });

  describe('permalinks', () => {
    const fire = (page: InstalledPage, name: string, event: Record<string, unknown>): void => {
      page.map.on.mock.calls
        .filter((call: unknown[]) => call[0] === name)
        .forEach((call: unknown[]) => (call[1] as (evt: Record<string, unknown>) => void)(event));
    };

    const popupWith = (type: string, ref: string): { getElement: () => HTMLDivElement } => {
      const container = document.createElement('div');
      container.innerHTML = `<button class="popup-copy-link" data-permalink-type="${type}" data-permalink-ref="${ref}">Copy link</button>`;
      return { getElement: () => container };
    };

    test('start at the #map= view and name the open stop popup in the query', () => {
      history.replaceState(null, '', '/routes/gtfs-stop-id-sloid?keep=1#map=15/46.9/7.4');
      const page = installPage();
      expect(page.createMapCoreSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          view: { center: [46.9, 7.4], zoom: 15 },
        }),
      );
      const atlasPopup = popupWith('atlas', 'ch:1:sloid:1');
      const gtfsPopup = popupWith('gtfs', '8500:0:1');

      fire(page, 'popupopen', { popup: atlasPopup });
      expect(window.location.search).toBe('?keep=1&sloid=ch:1:sloid:1');
      fire(page, 'popupopen', { popup: gtfsPopup });
      expect(window.location.search).toBe('?keep=1&gtfs_stop_id=8500:0:1');
      fire(page, 'popupclose', { popup: gtfsPopup });
      expect(window.location.search).toBe('?keep=1&sloid=ch:1:sloid:1');

      page.controller.destroy();
      activeController = null;
      expect(page.map.off).toHaveBeenCalledWith('popupclose', expect.any(Function));
      expect(window.location.search).toBe('?keep=1&sloid=ch:1:sloid:1');
    });

    test('avoids a wasted initial /map reload when booting with a linked stop in the URL', async () => {
      history.replaceState(null, '', '/routes/gtfs-stop-id-sloid?sloid=ch:1:sloid:1');
      const page = installPage((url) => {
        if (url.startsWith('/search?')) {
          return response({
            targets: [{ entity_type: 'atlas', identifier: 'ch:1:sloid:1', lat: 46.5, lon: 7.5 }],
          });
        }
        return response({});
      });
      const viewportOptions = page.getViewportOptions();
      page.viewportController.reload.mockImplementation(() => {
        viewportOptions.onData(samplePayload(), { zoom: 17 } as ViewportRequestContext);
        return Promise.resolve({ status: 'loaded' });
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(page.viewportController.reload).toHaveBeenCalledTimes(1);
      expect(page.viewportController.reload).toHaveBeenCalledWith({
        force: true,
        reason: 'identifier-search',
      });
      expect(page.popupController.open).toHaveBeenCalledWith(
        page.registries[0]!.entries.get('atlas:ch:1:sloid:1')!.layer,
      );
    });

    test('falls back to the initial viewport reload when a boot linked stop is missing', async () => {
      history.replaceState(null, '', '/routes/gtfs-stop-id-sloid?sloid=ch:1:sloid:404');
      const page = installPage((url) => {
        if (url.startsWith('/search?')) {
          return errorResponse(404, { error: 'Not found' });
        }
        return response({});
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(page.viewportController.reload).toHaveBeenCalledTimes(1);
      expect(page.viewportController.reload).toHaveBeenCalledWith({ reason: 'initial' });
    });

    test('a linked stop is searched, then its marker popup opens', async () => {
      const page = installPage();
      history.replaceState(null, '', '/routes/gtfs-stop-id-sloid?gtfs_stop_id=8500:0:1');
      const viewportOptions = page.getViewportOptions();
      page.viewportController.reload.mockImplementation(() => {
        viewportOptions.onData(samplePayload(), { zoom: 17 } as ViewportRequestContext);
        return Promise.resolve({ status: 'loaded' });
      });
      page.fetchMock.mockImplementation((url: RequestInfo | URL) =>
        String(url).startsWith('/search?')
          ? response({
              targets: [{ entity_type: 'gtfs', identifier: '8500:0:1', lat: 46.6, lon: 7.6 }],
            })
          : response({}),
      );

      await expect(page.controller.openLinkedStop()).resolves.toEqual({ status: 'opened' });

      const searchCall = page.fetchMock.mock.calls.find((call: unknown[]) =>
        String(call[0]).startsWith('/search?'),
      );
      const searchUrl = new URL(String(searchCall![0]), 'https://example.test');
      expect(searchUrl.searchParams.get('kind')).toBe('gtfs_stop_id');
      expect(searchUrl.searchParams.get('value')).toBe('8500:0:1');
      expect(page.popupController.open).toHaveBeenCalledWith(
        page.registries[1]!.entries.get('gtfs:8500:0:1')!.layer,
      );
      expect(window.location.search).toBe('?gtfs_stop_id=8500:0:1');
    });

    test('a linked stop that is not found keeps the default view and is dropped', async () => {
      const page = installPage();
      history.replaceState(
        null,
        '',
        '/routes/gtfs-stop-id-sloid?sloid=ch:1:sloid:404#map=12/46.9/7.4',
      );
      page.fetchMock.mockImplementation((url: RequestInfo | URL) =>
        String(url).startsWith('/search?')
          ? errorResponse(404, { error: 'Not found' })
          : response({}),
      );

      await expect(page.controller.openLinkedStop()).resolves.toEqual({ status: 'missing' });

      expect(page.popupController.open).not.toHaveBeenCalled();
      expect(window.location.search + window.location.hash).toBe('#map=12/46.9/7.4');
      expect(document.getElementById('routesGtfsStopIdSloidSearchFeedback')!.textContent).toContain(
        'No mappable stop',
      );
    });
  });
});
