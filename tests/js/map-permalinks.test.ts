import type { FocusedStopResponse, StopData } from '../../frontend/types/api';
import * as LineRendererModule from '../../frontend/src/components/line-renderer';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import * as MapLayerRegistryModule from '../../frontend/src/components/map-layer-registry';
import * as MapLegendModule from '../../frontend/src/components/map-legend';
import * as MapPopupControllerModule from '../../frontend/src/components/map-popup-controller';
import * as MapRendererModule from '../../frontend/src/components/map-renderer';
import * as MapViewportLoaderModule from '../../frontend/src/components/map-viewport-loader';
import { PopupRenderer } from '../../frontend/src/components/popup-renderer';
import {
  IndexMapPage,
  openStopFromUrl,
  parseStopPermalink,
} from '../../frontend/src/pages/main';
import { Permalinks } from '../../frontend/src/shared/permalinks';
import * as Utils from '../../frontend/src/shared/utils';

const POPUP_OPTIONS = { permalinks: true };

const SWISS_CONFIG = {
  map_center: [47.3769, 8.5417] as [number, number],
  map_zoom: 14,
  map_min_zoom: 8,
  map_bounds: [
    [45.5, 5.5],
    [48, 11],
  ] as [[number, number], [number, number]],
};

interface MockLayerGroup {
  addLayer: jest.Mock;
  removeLayer: jest.Mock;
  clearLayers: jest.Mock;
  addTo: jest.Mock<MockLayerGroup>;
}

function createLayerGroup(): MockLayerGroup {
  const group: MockLayerGroup = {
    addLayer: jest.fn(),
    removeLayer: jest.fn(),
    clearLayers: jest.fn(),
    addTo: jest.fn(),
  };
  group.addTo.mockReturnValue(group);
  return group;
}

type EventHandler = (event?: Record<string, unknown>) => void;

interface MockMap {
  zoom: number;
  center: { lat: number; lng: number };
  on: jest.Mock;
  off: jest.Mock;
  fire: (name: string, event?: Record<string, unknown>) => void;
  getContainer: () => HTMLElement | null;
  getZoom: jest.Mock<number, []>;
  getCenter: jest.Mock<{ lat: number; lng: number }, []>;
  setView: jest.Mock;
  getSize: () => { x: number; y: number };
  panBy: jest.Mock;
  removeLayer: jest.Mock;
  invalidateSize: jest.Mock;
}

// Enough of a Leaflet map to dispatch moveend/popupopen/popupclose.
function createMap(): MockMap {
  const handlers: Record<string, EventHandler[]> = {};
  const map: MockMap = {
    zoom: 14,
    center: { lat: 47.3769, lng: 8.5417 },
    on: jest.fn((name: string, handler: EventHandler) => {
      (handlers[name] = handlers[name] ?? []).push(handler);
    }),
    off: jest.fn((name: string, handler: EventHandler) => {
      handlers[name] = (handlers[name] ?? []).filter((h) => h !== handler);
    }),
    fire: (name: string, event?: Record<string, unknown>) => {
      (handlers[name] ?? []).slice().forEach((handler) => handler(event ?? {}));
    },
    getContainer: () => document.getElementById('map'),
    getZoom: jest.fn(() => map.zoom),
    getCenter: jest.fn(() => ({ lat: map.center.lat, lng: map.center.lng })),
    setView: jest.fn((center: [number, number], zoom: number) => {
      map.center = { lat: center[0], lng: center[1] };
      map.zoom = zoom;
      map.fire('moveend');
    }),
    getSize: () => ({ x: 1200, y: 600 }),
    panBy: jest.fn(),
    removeLayer: jest.fn(),
    invalidateSize: jest.fn(),
  };
  return map;
}

function createPopup(content: L.Content): L.Popup {
  const el = document.createElement('div');
  el.innerHTML = String(content);
  return {
    setLatLng() {
      return this;
    },
    getElement: () => el,
  } as unknown as L.Popup;
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

// A matched pair: opened as ATLAS it links by SLOID, opened as OSM by way id.
const matchedStop: StopData = {
  id: 1,
  stop_type: 'matched',
  sloid: 'ch:1:sloid:7000',
  osm_node_id: 'way_456',
  atlas_lat: 46.9,
  atlas_lon: 7.4,
  osm_lat: 46.9001,
  osm_lon: 7.4001,
};

describe('Index map permalinks', () => {
  const originalL = (globalThis as unknown as { L: unknown }).L;
  let map: MockMap;
  let mapCoreOptions: MapCoreModule.MapCoreOptions;
  let viewportLoader: {
    reload: jest.Mock;
    invalidate: jest.Mock;
    pause: jest.Mock<() => void, []>;
    destroy: jest.Mock;
  };

  let mapCoreSpy: jest.SpyInstance;
  let layerRegistrySpy: jest.SpyInstance;
  let popupControllerSpy: jest.SpyInstance;
  let viewportLoaderSpy: jest.SpyInstance;
  let legendSpy: jest.SpyInstance;
  let createPopupSpy: jest.SpyInstance;
  let renderEntitiesSpy: jest.SpyInstance;
  let clearLinesSpy: jest.SpyInstance;
  let drawRelationshipsSpy: jest.SpyInstance;

  function openPage(url: string): void {
    history.replaceState(null, '', url);
    IndexMapPage.init();
  }

  beforeEach(() => {
    jest.useFakeTimers();
    window.ReviewConfig = { ...SWISS_CONFIG };
    document.body.innerHTML = '<div id="map"></div>';
    (globalThis as unknown as { L: unknown }).L = { layerGroup: jest.fn(createLayerGroup) };

    viewportLoader = {
      reload: jest.fn(() => Promise.resolve({ status: 'loaded' })),
      invalidate: jest.fn(),
      pause: jest.fn(() => jest.fn()),
      destroy: jest.fn(),
    };

    mapCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation((options: MapCoreModule.MapCoreOptions) => {
        mapCoreOptions = options;
        map = createMap();
        return {
          map: map as unknown as L.Map,
          layers: {} as Record<string, L.LayerGroup>,
          baseLayers: {},
          controls: {},
          invalidateSize: jest.fn(),
          destroy: jest.fn(),
        };
      });
    layerRegistrySpy = jest
      .spyOn(MapLayerRegistryModule, 'createMapLayerRegistry')
      .mockImplementation(
        () =>
          ({
            reconcile: jest.fn(),
            clear: jest.fn(),
            destroy: jest.fn(),
            has: () => false,
            get: () => null,
          }) as unknown as MapLayerRegistryModule.MapLayerRegistryInstance,
      );
    popupControllerSpy = jest
      .spyOn(MapPopupControllerModule, 'createMapPopupController')
      .mockImplementation(
        () =>
          ({
            attach: jest.fn(),
            detach: jest.fn(),
            invalidate: jest.fn(),
            destroy: jest.fn(),
          }) as unknown as MapPopupControllerModule.MapPopupControllerInstance,
      );
    viewportLoaderSpy = jest
      .spyOn(MapViewportLoaderModule, 'createMapViewportLoader')
      .mockImplementation(
        () => viewportLoader as unknown as MapViewportLoaderModule.MapViewportLoaderInstance<never>,
      );
    legendSpy = jest
      .spyOn(MapLegendModule, 'addMapLegend')
      .mockReturnValue({ remove: jest.fn() } as unknown as L.Control);
    createPopupSpy = jest
      .spyOn(MapRendererModule, 'createPopupWithOptions')
      .mockImplementation((content) => createPopup(content));
    renderEntitiesSpy = jest
      .spyOn(MapRendererModule, 'renderEntities')
      .mockImplementation((entities, _layer, options) =>
        entities.map((entity) => {
          const marker: {
            popup?: L.Popup;
            bindPopup(popup: L.Popup): unknown;
            openPopup(): void;
          } = {
            bindPopup(popup: L.Popup) {
              marker.popup = popup;
              return marker;
            },
            openPopup() {
              map.fire('popupopen', { popup: marker.popup });
            },
          };
          options?.bindPopup?.(marker as unknown as L.Marker, entity);
          return marker as unknown as L.Marker;
        }),
      );
    clearLinesSpy = jest.spyOn(LineRendererModule, 'clearLines').mockImplementation(() => {});
    drawRelationshipsSpy = jest
      .spyOn(LineRendererModule, 'drawRelationships')
      .mockReturnValue(0);
  });

  afterEach(() => {
    IndexMapPage.destroy();
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    mapCoreSpy.mockRestore();
    layerRegistrySpy.mockRestore();
    popupControllerSpy.mockRestore();
    viewportLoaderSpy.mockRestore();
    legendSpy.mockRestore();
    createPopupSpy.mockRestore();
    renderEntitiesSpy.mockRestore();
    clearLinesSpy.mockRestore();
    drawRelationshipsSpy.mockRestore();
    (globalThis as unknown as { L: unknown }).L = originalL;
    document.body.innerHTML = '';
    history.replaceState(null, '', '/');
  });

  test('starts at a valid hash view and silently ignores an invalid one', () => {
    openPage('/#map=16/46.94809/7.44744');
    expect(mapCoreOptions.view).toEqual({ center: [46.94809, 7.44744], zoom: 16 });
    IndexMapPage.destroy();

    openPage('/#map=16/52.5/13.4');
    expect(mapCoreOptions.view).toEqual({ center: [47.3769, 8.5417], zoom: 14 });
  });

  test('parses stop parameters into /api/stop_by_id identifiers and back', () => {
    expect(parseStopPermalink('?sloid=ch:1:sloid:7000')).toEqual({
      type: 'atlas',
      identifier: 'ch:1:sloid:7000',
    });
    expect(parseStopPermalink('?osm=node/123')).toEqual({ type: 'osm', identifier: '123' });
    expect(parseStopPermalink('?osm=way%2F456')).toEqual({ type: 'osm', identifier: 'way_456' });
    ['?osm=relation/1', '?osm=node/abc', '?osm=123', '?osm=way/', '?sloid=', ''].forEach(
      (search) => {
        expect(parseStopPermalink(search)).toBeNull();
      },
    );

    expect(Permalinks.stopParams('atlas', 'ch:1:sloid:7000')).toEqual({ sloid: 'ch:1:sloid:7000' });
    expect(Permalinks.stopParams('osm', '123')).toEqual({ osm: 'node/123' });
    expect(Permalinks.stopParams('osm', 'way_456')).toEqual({ osm: 'way/456' });
    expect(Permalinks.stopParams('gtfs', '8507000:0:1')).toBeNull();
  });

  test('writes the view to the hash once per burst of moves without loading data', () => {
    openPage('/?atlas_operator=EX');
    const historyLength = history.length;
    map.center = { lat: 46.948091234, lng: 7.4474449 };
    map.zoom = 15;

    map.fire('moveend');
    map.fire('moveend');
    expect(window.location.hash).toBe('');
    jest.advanceTimersByTime(300);

    expect(window.location.href).toBe(
      'http://localhost/?atlas_operator=EX#map=15/46.94809/7.44744',
    );
    expect(history.length).toBe(historyLength);
    expect(viewportLoader.reload).not.toHaveBeenCalled();
    expect(map.setView).not.toHaveBeenCalled();
  });

  test('follows a hash pasted into an open page and repairs an unusable one', () => {
    openPage('/#map=14/47.3769/8.5417');

    history.replaceState(null, '', '/#map=12/46.9/7.4');
    window.dispatchEvent(new Event('hashchange'));
    expect(map.setView).toHaveBeenCalledWith([46.9, 7.4], 12);

    history.replaceState(null, '', '/#');
    window.dispatchEvent(new Event('hashchange'));
    expect(window.location.hash).toBe('#map=12/46.9/7.4');
  });

  test('names the most recent open stop popup in the query, by the side it was opened as', () => {
    openPage('/?osm_operator=Example+%26+Co&atlas_operator=EX#map=14/47.3769/8.5417');
    const historyLength = history.length;
    const operators = '?osm_operator=Example+%26+Co&atlas_operator=EX';
    const atlasPopup = createPopup(
      PopupRenderer.generatePopupHtml(matchedStop, 'atlas', POPUP_OPTIONS),
    );
    const osmPopup = createPopup(
      PopupRenderer.generatePopupHtml(matchedStop, 'osm', POPUP_OPTIONS),
    );

    map.fire('popupopen', { popup: atlasPopup });
    expect(window.location.search).toBe(`${operators}&sloid=ch:1:sloid:7000`);
    map.fire('popupopen', { popup: osmPopup });
    expect(window.location.search).toBe(`${operators}&osm=way/456`);

    // Error or loading content has no stop identity and leaves the URL alone.
    map.fire('popupopen', { popup: createPopup('<div>Unable to load stop details.</div>') });
    expect(window.location.search).toBe(`${operators}&osm=way/456`);

    map.fire('popupclose', { popup: osmPopup });
    expect(window.location.search).toBe(`${operators}&sloid=ch:1:sloid:7000`);
    map.fire('popupclose', { popup: atlasPopup });
    expect(window.location.search).toBe(operators);

    expect(window.location.hash).toBe('#map=14/47.3769/8.5417');
    expect(history.length).toBe(historyLength);
    expect(viewportLoader.reload).not.toHaveBeenCalled();
  });

  test('keeps the stop parameter when the page is torn down on unload', () => {
    openPage('/');
    const popup = createPopup(PopupRenderer.generatePopupHtml(matchedStop, 'atlas', POPUP_OPTIONS));
    map.fire('popupopen', { popup });

    IndexMapPage.destroy();
    map.fire('popupclose', { popup });

    expect(window.location.search).toBe('?sloid=ch:1:sloid:7000');
  });

  test('renders Copy link next to the iD editor link only when the page asks for it', () => {
    const container = document.createElement('div');
    container.innerHTML = PopupRenderer.generatePopupHtml(matchedStop, 'osm', POPUP_OPTIONS);
    const links = container.querySelector('.popup-initial-view .osm-editor-link-container')!;

    expect(links.querySelector('.osm-editor-link')?.getAttribute('href')).toBe(
      'https://www.openstreetmap.org/edit?editor=id&way=456',
    );
    expect(links.querySelector<HTMLElement>('.popup-copy-link')?.dataset).toMatchObject({
      permalinkType: 'osm',
      permalinkRef: 'way_456',
    });
    expect(PopupRenderer.generatePopupHtml(matchedStop, 'atlas', POPUP_OPTIONS)).toContain(
      'data-permalink-ref="ch:1:sloid:7000"',
    );
    expect(PopupRenderer.generatePopupHtml(matchedStop, 'osm')).not.toContain('popup-copy-link');
  });

  test('Copy link copies the stop link with the current view and confirms briefly', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    try {
      openPage('/?atlas_operator=EX&sloid=ch:1:sloid:1');
      map.center = { lat: 46.94809, lng: 7.44744 };
      map.zoom = 17;
      document.getElementById('map')!.innerHTML = PopupRenderer.generatePopupHtml(
        matchedStop,
        'osm',
        POPUP_OPTIONS,
      );
      const button = document.querySelector<HTMLElement>('#map .popup-copy-link')!;

      button.querySelector<HTMLElement>('i')!.click();
      await flushPromises();

      expect(writeText).toHaveBeenCalledWith(
        'http://localhost/?atlas_operator=EX&osm=way/456#map=17/46.94809/7.44744',
      );
      expect(button.textContent?.trim()).toBe('Copied');
      jest.advanceTimersByTime(1500);
      expect(button.textContent?.trim()).toBe('Copy link');
      expect(window.location.search).toBe('?atlas_operator=EX&sloid=ch:1:sloid:1');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      }
    }
  });

  test('a ?osm= link opens the stop with exactly one /api/stop_by_id call', async () => {
    openPage('/?atlas_operator=EX&osm=way/456#map=10/46.5/7.5');
    expect(mapCoreOptions.view).toEqual({ center: [46.5, 7.5], zoom: 10 });

    const response: FocusedStopResponse = {
      stop: matchedStop,
      center_lat: 46.9001,
      center_lon: 7.4001,
      popup_view_type: 'osm',
    };
    const fetchJsonSpy = jest.spyOn(Utils, 'fetchJson').mockResolvedValue(response);

    try {
      await expect(openStopFromUrl()).resolves.toBe(true);
      jest.advanceTimersByTime(300);

      expect(fetchJsonSpy).toHaveBeenCalledTimes(1);
      expect(fetchJsonSpy).toHaveBeenCalledWith(
        '/api/stop_by_id',
        { identifier: 'way_456', identifier_type: 'osm_node_id' },
        undefined,
      );
      expect(map.setView).toHaveBeenCalledWith([46.9001, 7.4001], 16, { animate: false });
      expect(map.panBy).toHaveBeenCalledWith([0, -100], { animate: false });
      expect(window.location.search).toBe('?atlas_operator=EX&osm=way/456');
      expect(window.location.hash).toBe('#map=16/46.9001/7.4001');
    } finally {
      fetchJsonSpy.mockRestore();
    }
  });

  test('a missing stop keeps the hash view, drops the parameter and says so without blocking', async () => {
    const messageSpy = jest.spyOn(Utils, 'showTemporaryMessage').mockImplementation(() => {});
    const fetchJsonSpy = jest
      .spyOn(Utils, 'fetchJson')
      .mockRejectedValue(new Error('Request failed with status 404'));
    try {
      openPage('/?atlas_operator=EX&sloid=ch:1:sloid:%3Cb%3E404#map=10/46.5/7.5');

      await expect(openStopFromUrl()).resolves.toBe(false);

      expect(fetchJsonSpy).toHaveBeenCalledTimes(1);
      expect(map.setView).not.toHaveBeenCalled();
      expect(window.location.search).toBe('?atlas_operator=EX');
      expect(window.location.hash).toBe('#map=10/46.5/7.5');
      expect(messageSpy).toHaveBeenCalledWith(
        expect.stringContaining('sloid=ch:1:sloid:&lt;b&gt;404'),
        'warning',
        6000,
      );

      fetchJsonSpy.mockClear();
      history.replaceState(null, '', '/?osm=relation/1');
      await expect(openStopFromUrl()).resolves.toBe(false);
      expect(fetchJsonSpy).not.toHaveBeenCalled();
      expect(window.location.search).toBe('');
    } finally {
      messageSpy.mockRestore();
      fetchJsonSpy.mockRestore();
    }
  });
});
