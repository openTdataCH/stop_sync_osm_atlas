import type * as Leaflet from 'leaflet';
import realLeaflet from 'leaflet';
import { MapCore, createMapCore } from '../../frontend/src/components/map-core';
import {
  PopupLines,
  createDraggablePopup,
  refreshPopupLayoutForElement,
} from '../../frontend/src/components/move-popup';

type MapEventHandler = (event?: Record<string, unknown>) => void;

interface MockMap {
  container: string | HTMLElement;
  options: L.MapOptions;
  center?: L.LatLngExpression;
  zoom: number | null;
  renderer: unknown;
  setView: jest.Mock;
  getZoom: jest.Mock;
  getRenderer: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
  addLayer: jest.Mock;
  invalidateSize: jest.Mock;
  remove: jest.Mock;
  emit(eventName: string, event?: Record<string, unknown>): void;
  listenerCount(eventName: string): number;
}

interface MockLayer {
  addLayer: jest.Mock;
  removeLayer: jest.Mock;
  addTo: jest.Mock;
}

function createLeafletMock() {
  const maps: MockMap[] = [];

  function makeMap(container: string | HTMLElement, options: L.MapOptions = {}): MockMap {
    const handlers = new Map<string, Set<MapEventHandler>>();
    const map: MockMap = {
      container,
      options,
      zoom: null,
      renderer: options.renderer,
      setView: jest.fn((center: L.LatLngExpression, zoom: number) => {
        map.center = center;
        map.zoom = zoom;
        return map;
      }),
      getZoom: jest.fn(() => map.zoom),
      getRenderer: jest.fn(() => map.renderer),
      on: jest.fn((eventName: string, handler: MapEventHandler) => {
        if (!handlers.has(eventName)) handlers.set(eventName, new Set());
        handlers.get(eventName)!.add(handler);
        return map;
      }),
      off: jest.fn((eventName: string, handler: MapEventHandler) => {
        handlers.get(eventName)?.delete(handler);
        return map;
      }),
      addLayer: jest.fn(),
      invalidateSize: jest.fn(() => 'invalidated'),
      remove: jest.fn(),
      emit(eventName: string, event?: Record<string, unknown>) {
        Array.from(handlers.get(eventName) ?? []).forEach((handler) =>
          handler(event ?? { type: eventName }),
        );
      },
      listenerCount(eventName: string) {
        return handlers.get(eventName)?.size ?? 0;
      },
    };
    maps.push(map);
    return map;
  }

  function makeLayer(): MockLayer {
    const layer: MockLayer = {
      addLayer: jest.fn(),
      removeLayer: jest.fn(),
      addTo: jest.fn(),
    };
    layer.addTo.mockReturnValue(layer);
    return layer;
  }

  function makeControl() {
    const control = {
      addTo: jest.fn(),
      remove: jest.fn(),
    };
    control.addTo.mockReturnValue(control);
    return control;
  }

  const leaflet = {
    map: jest.fn(makeMap),
    layerGroup: jest.fn(makeLayer),
    tileLayer: jest.fn(makeLayer),
    canvas: jest.fn((options: L.RendererOptions) => ({ options: { ...options } })),
    control: {
      zoom: jest.fn(makeControl),
      layers: jest.fn(makeControl),
    },
  };
  return { leaflet, maps, makeLayer };
}

describe('MapCore', () => {
  let mock: ReturnType<typeof createLeafletMock>;
  let previousLeaflet: typeof Leaflet | undefined;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    mock = createLeafletMock();
    holder.L = mock.leaflet as unknown as typeof Leaflet;
  });

  afterEach(() => {
    (globalThis as unknown as { L?: typeof Leaflet }).L = previousLeaflet;
  });

  test('creates independent maps and named layers without ambient map state', () => {
    const first = MapCore.create({
      container: 'first-map',
      view: { center: [46, 7], zoom: 12 },
      baseLayers: false,
      layerGroups: {
        markers: { label: 'Markers' },
        context: { visible: false },
      },
      controls: { zoom: { position: 'bottomleft' }, layers: true },
    });
    const second = createMapCore({
      container: 'second-map',
      view: { center: [47, 8], zoom: 14 },
      baseLayers: false,
      layerGroups: { markers: true },
    });

    expect(first.map).not.toBe(second.map);
    expect(first.layers.markers).not.toBe(second.layers.markers);
    expect(first.map.setView).toHaveBeenCalledWith([46, 7], 12);
    expect(second.map.setView).toHaveBeenCalledWith([47, 8], 14);
    expect(
      (first.layers.context as unknown as MockLayer).addTo,
    ).not.toHaveBeenCalled();
    expect(mock.leaflet.control.layers).toHaveBeenCalledWith(
      {},
      { Markers: first.layers.markers },
      {},
    );
    expect((window as unknown as { map?: unknown }).map).toBeUndefined();
  });

  test('uses shared base layers by default and adds the selected base layer', () => {
    const osm = mock.makeLayer();
    const transport = mock.makeLayer();
    const satellite = mock.makeLayer();
    mock.leaflet.tileLayer
      .mockReturnValueOnce(osm)
      .mockReturnValueOnce(transport)
      .mockReturnValueOnce(satellite);

    const result = MapCore.create({
      container: 'map',
      view: { center: [46, 7], zoom: 10 },
      layerGroups: {},
      controls: { layers: { position: 'bottomleft' } },
      defaultBaseLayer: 'Transport Map',
    });

    expect(transport.addTo).toHaveBeenCalledWith(result.map);
    expect(osm.addTo).not.toHaveBeenCalled();
    expect(result.baseLayers).toEqual({
      OpenStreetMap: osm,
      'Transport Map': transport,
      Satellite: satellite,
    });
  });

  test('draws paths on a canvas reaching past the view, unless the page supplies a renderer', () => {
    const result = MapCore.create({ container: 'map', baseLayers: false });
    const mockMap = result.map as unknown as MockMap;
    expect((mockMap.renderer as { options: unknown }).options).toEqual({
      padding: 0.3,
      tolerance: 0,
    });

    const renderer = { options: {} } as unknown as L.Renderer;
    const supplied = MapCore.create({
      container: 'map',
      baseLayers: false,
      mapOptions: { renderer },
    });
    expect((supplied.map as unknown as MockMap).renderer).toBe(renderer);
    expect(mock.leaflet.canvas).toHaveBeenCalledTimes(1);
  });

  test('widens the hit area of paths on touch screens', () => {
    const previousMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn((query: string) => ({
      matches: query === '(pointer: coarse)',
    })) as unknown as typeof window.matchMedia;
    try {
      const result = MapCore.create({ container: 'map', baseLayers: false });
      const mockMap = result.map as unknown as MockMap;
      expect((mockMap.renderer as { options: { tolerance: number } }).options.tolerance).toBe(5);
    } finally {
      window.matchMedia = previousMatchMedia;
    }
  });

  test('updates popup positions with removable handlers', () => {
    const result = MapCore.create({
      container: 'map',
      view: { center: [46, 7], zoom: 15 },
      baseLayers: false,
      popupBehavior: true,
    });
    const mockMap = result.map as unknown as MockMap;
    const popup = {
      _line: {},
      _updatePosition: jest.fn(),
      removeConnectionLine: jest.fn(),
    };

    mockMap.emit('popupopen', { popup });
    mockMap.emit('move');
    expect(popup._updatePosition).toHaveBeenCalledTimes(1);
    mockMap.emit('popupclose', { popup });
    expect(popup.removeConnectionLine).toHaveBeenCalledTimes(1);

    result.destroy();
    expect(mockMap.listenerCount('move')).toBe(0);
    expect(mockMap.remove).toHaveBeenCalledTimes(1);
    result.destroy();
    expect(mockMap.remove).toHaveBeenCalledTimes(1);
  });

  test('optionally binds and cleans up window resize invalidation', () => {
    const result = MapCore.create({
      container: 'map',
      baseLayers: false,
      invalidateOnResize: true,
    });
    window.dispatchEvent(new Event('resize'));
    expect(result.map.invalidateSize).toHaveBeenCalledTimes(1);

    result.destroy();
    window.dispatchEvent(new Event('resize'));
    expect(result.map.invalidateSize).toHaveBeenCalledTimes(1);
  });
});

describe('DraggablePopup & PopupLines', () => {
  let previousLeaflet: typeof Leaflet | undefined;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    holder.L = realLeaflet;
  });

  afterEach(() => {
    (globalThis as unknown as { L?: typeof Leaflet }).L = previousLeaflet;
  });

  test('cancels pending init/content timers on removal without leaking browser timers', () => {
    jest.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const map = realLeaflet.map(container).setView([47, 8], 15);
    const popup = createDraggablePopup()
      .setLatLng([47, 8])
      .setContent('<div class="atlas-match">Stop</div>');

    popup.openOn(map);
    popup.update();
    // Close immediately while both the 100ms onAdd timer and 10ms contentupdate timer are pending.
    map.closePopup(popup);

    expect(jest.getTimerCount()).toBe(0);
    map.remove();
    container.remove();
    jest.useRealTimers();
  });

  test('tracks live instances in WeakMap/Set for refreshPopupLayoutForElement and PopupLines.updateAll', () => {
    jest.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const map = realLeaflet.map(container).setView([47, 8], 15);
    const marker = realLeaflet.marker([47, 8]).addTo(map);
    const popup = createDraggablePopup().setContent(
      '<div class="atlas-match"><span class="inner">Stop</span></div>',
    );
    marker.bindPopup(popup).openPopup();
    jest.advanceTimersByTime(150);

    const popupEl = popup.getElement();
    expect(popupEl).toBeTruthy();
    expect(popupEl).not.toHaveProperty('_leaflet_popup_instance');

    const refreshSpy = jest.spyOn(popup, 'refreshLayout');
    const updateLineSpy = jest.spyOn(popup, 'updateConnectionLine');

    refreshPopupLayoutForElement(popupEl!.querySelector('.inner'));
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    updateLineSpy.mockClear();
    PopupLines.updateAll(map);
    expect(updateLineSpy).toHaveBeenCalledTimes(1);

    // Clicking inside the popup when the drag handle is removed must not throw.
    popupEl!.querySelector('.popup-drag-handle')?.remove();
    expect(() => {
      popupEl!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 50, clientY: 50 }));
    }).not.toThrow();

    map.closePopup(popup);
    updateLineSpy.mockClear();
    PopupLines.updateAll(map);
    expect(updateLineSpy).not.toHaveBeenCalled();

    map.remove();
    container.remove();
    jest.useRealTimers();
  });

  test('resets dragging state and classes if removed mid-drag and does not stack handlers on reopen', () => {
    jest.useFakeTimers();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const map = realLeaflet.map(container).setView([47, 8], 15);
    const popup = createDraggablePopup()
      .setLatLng([47, 8])
      .setContent('<div class="atlas-match">Stop</div>');

    popup.openOn(map);
    jest.advanceTimersByTime(150);
    const popupEl = popup.getElement()!;
    const handle = popupEl.querySelector('.popup-drag-handle')!;

    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 10, clientY: 10 }));
    expect(popupEl.classList.contains('leaflet-popup-dragging')).toBe(true);

    // Close mid-drag: must clear dragging class and listeners cleanly.
    map.closePopup(popup);
    expect(popupEl.classList.contains('leaflet-popup-dragging')).toBe(false);

    // Reopen and verify handle still works once (no stacked listeners).
    popup.openOn(map);
    jest.advanceTimersByTime(150);
    expect(popup.getElement()!.querySelectorAll('.popup-drag-handle')).toHaveLength(1);

    map.remove();
    container.remove();
    jest.useRealTimers();
  });
});
