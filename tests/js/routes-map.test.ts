import type * as Leaflet from 'leaflet';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import type { MapCoreInstance } from '../../frontend/src/components/map-core';
import { initRoutesPage, type RoutesPageController } from '../../frontend/src/pages/routes';

interface MockPopup {
  options: Record<string, unknown>;
  content?: string;
  setContent(content: string): MockPopup;
}

interface FakeMarker {
  kind?: 'icon' | 'circle';
  position: [number, number];
  options: {
    color?: string;
    opacity?: number;
    fillOpacity?: number;
    radius?: number;
    dashArray?: string;
    weight?: number;
    interactive?: boolean;
    icon?: { html?: string };
  };
  handlers: Record<string, () => void>;
  popup: MockPopup | null;
  open: boolean;
  on(event: string, callback: () => void): void;
  off(event: string): void;
  bindPopup(popup: MockPopup): void;
  unbindPopup(): void;
  getPopup(): MockPopup | null;
  openPopup(): void;
  closePopup(): void;
  isPopupOpen(): boolean;
}

interface FakePolyline {
  positions: [number, number][];
  position?: undefined;
  options: {
    color?: string;
    dashArray?: string;
    weight?: number;
    opacity?: number;
    interactive?: boolean;
  };
}

interface FakeLayer {
  markers: Array<FakeMarker | FakePolyline>;
  addLayer(value: FakeMarker | FakePolyline): void;
  clearLayers(): void;
}

function fakeMarker(fields: Pick<FakeMarker, 'position' | 'options'> & { kind?: 'icon' | 'circle' }): FakeMarker {
  const handlers: Record<string, () => void> = {};
  return {
    ...fields,
    handlers,
    popup: null,
    open: false,
    on(event, callback) {
      handlers[event] = callback;
    },
    off(event) {
      delete handlers[event];
    },
    bindPopup(popup) {
      this.popup = popup;
    },
    unbindPopup() {
      this.popup = null;
    },
    getPopup() {
      return this.popup;
    },
    openPopup() {
      this.open = true;
    },
    closePopup() {
      this.open = false;
    },
    isPopupOpen() {
      return this.open;
    },
  };
}

function createFakeLayer(): FakeLayer {
  return {
    markers: [],
    addLayer(value) {
      this.markers.push(value);
    },
    clearLayers() {
      this.markers = [];
    },
  };
}

describe('Routes preview maps', () => {
  let previousLeaflet: typeof Leaflet | undefined;
  let originalFetch: typeof window.fetch;
  let controller: RoutesPageController | null = null;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    originalFetch = window.fetch;
  });

  afterEach(() => {
    controller?.destroy();
    controller = null;
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    holder.L = previousLeaflet;
    window.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function setLeafletMock(mock: Record<string, unknown>): void {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    holder.L = mock as unknown as typeof Leaflet;
  }

  test('route previews preserve grouped order, refresh labels at zoom 18, and toggle subdued context', async () => {
    const direction = {
      gtfs_uic_groups: [
        {
          members: [
            {
              stop_id: 'source:b',
              lat: 47,
              lon: 8,
              stop_type: 'atlas_unmatched',
              has_atlas_duplicate: true,
            },
            { stop_id: 'source:a', lat: 47.1, lon: 8.1, stop_type: 'matched' },
          ],
        },
      ],
      osm_uic_groups: [
        {
          members: [{ stop_id: '2', lat: 47, lon: 8, stop_type: 'matched', osm_node_type: 'platform' }],
        },
      ],
    };
    document.body.innerHTML = `
        <details class="route-card__panel--map"><div class="route-card__map-shell">
            <div id="routeMap0" class="route-card__map" data-map-index="0"></div>
        </div></details>
        <button class="toggle-context-btn" data-map-index="0"></button>
        <script class="variant-data" data-map-index="0" type="application/json">${JSON.stringify(direction)}</script>`;

    const layers = { markers: createFakeLayer(), lines: createFakeLayer() };
    let zoom = 17;
    const handlers: Record<string, () => void> = {};
    const map = {
      getZoom: () => zoom,
      on: (event: string, callback: () => void) => {
        handlers[event] = callback;
      },
      off: jest.fn(),
      fitBounds: jest.fn(),
      invalidateSize: jest.fn(),
    };
    const createCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation(
        () => ({ map, layers, destroy: jest.fn() }) as unknown as MapCoreInstance<'markers' | 'lines' | 'highlight'>,
      );

    setLeafletMock({
      marker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ kind: 'icon', position, options }),
      ),
      circleMarker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ kind: 'circle', position, options }),
      ),
      divIcon: jest.fn((options: { html?: string }) => options),
      latLngBounds: jest.fn(() => ({
        pad() {
          return this;
        },
        getSouth: () => 46.9,
        getNorth: () => 47.2,
        getWest: () => 7.9,
        getEast: () => 8.2,
      })),
    });

    window.fetch = jest.fn(
      () =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve([
              { id: 99, sloid: 'context', atlas_lat: 47.2, atlas_lon: 8.2, stop_type: 'atlas_unmatched' },
              { id: 2, sloid: 'source:a', atlas_lat: 47.1, atlas_lon: 8.1, stop_type: 'matched' },
            ]),
        }) as unknown as Promise<Response>,
    );

    controller = initRoutesPage();
    const panel = document.querySelector<HTMLDetailsElement>('details')!;
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));

    expect(createCoreSpy.mock.calls[0]![0].mapOptions?.maxBounds).toEqual([
      [45.5, 5.5],
      [48, 11],
    ]);
    const renderedMarkers = layers.markers.markers as FakeMarker[];
    expect(renderedMarkers.map((marker) => marker.position)).toEqual([
      [47, 8],
      [47.1, 8.1],
      [47, 8],
    ]);
    expect(renderedMarkers.every((marker) => marker.kind === 'circle')).toBe(true);
    expect(renderedMarkers.map((marker) => marker.options.color)).toEqual([
      '#DC3545',
      '#174092',
      '#4CAF50',
    ]);

    zoom = 18;
    handlers.zoomend!();
    const zoom18Markers = layers.markers.markers as FakeMarker[];
    expect(zoom18Markers.map((marker) => marker.kind)).toEqual(['icon', 'circle', 'icon']);
    expect(zoom18Markers[0]!.options.icon?.html).toContain('>D</text>');
    expect(zoom18Markers[2]!.options.icon?.html).toContain('>P</text>');

    document.querySelector<HTMLButtonElement>('button')!.click();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(layers.markers.markers).toHaveLength(4);
    expect((layers.markers.markers[3] as FakeMarker).options).toEqual(
      expect.objectContaining({ opacity: 0.4, fillOpacity: 0.2 }),
    );
    document.querySelector<HTMLButtonElement>('button')!.click();
    expect(layers.markers.markers).toHaveLength(3);

    window.dispatchEvent(new Event('pagehide'));
    // The native <details> toggle remains queued after changing `open` above.
    // Page teardown must remove its listener before that event is delivered.
    await new Promise((resolve) => setTimeout(resolve, 0));
    panel.dispatchEvent(new Event('toggle'));
    expect(createCoreSpy).toHaveBeenCalledTimes(1);
    controller = null;
  });

  test('inline comparisons update only their own map and restore the fixed variant when cleared', async () => {
    const direction = {
      gtfs_uic_groups: [
        { members: [{ stop_id: 'fixed', lat: 47, lon: 8, stop_type: 'atlas_unmatched' }] },
      ],
      osm_uic_groups: [],
    };
    document.body.innerHTML = [0, 1]
      .map(
        (index) => `
        <details class="route-card__panel--map"><section class="variant-comparison"></section>
          <div class="route-card__map-shell"><div id="routeMap${index}" class="route-card__map" data-map-index="${index}"></div></div>
          <script class="variant-data" data-map-index="${index}" type="application/json">${JSON.stringify(direction)}</script>
        </details>`,
      )
      .join('');

    const maps: Array<{
      layers: { markers: FakeLayer; lines: FakeLayer };
      destroy: jest.Mock;
    }> = [];
    jest.spyOn(MapCoreModule, 'createMapCore').mockImplementation(() => {
      const core = {
        map: {
          getZoom: () => 12,
          on: jest.fn(),
          off: jest.fn(),
          fitBounds: jest.fn(),
          invalidateSize: jest.fn(),
        },
        layers: { markers: createFakeLayer(), lines: createFakeLayer() },
        destroy: jest.fn(),
      };
      maps.push(core);
      return core as unknown as MapCoreInstance<'markers' | 'lines' | 'highlight'>;
    });

    setLeafletMock({
      circleMarker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ position, options }),
      ),
      polyline: jest.fn((positions: [number, number][], options: FakePolyline['options']) => ({
        positions,
        options,
      })),
      latLngBounds: jest.fn(() => ({
        pad() {
          return this;
        },
      })),
    });

    controller = initRoutesPage();
    const panels = Array.from(document.querySelectorAll<HTMLDetailsElement>('details'));
    panels.forEach((panel) => {
      panel.open = true;
      panel.dispatchEvent(new Event('toggle'));
    });

    const comparison = {
      rows: [
        {
          gtfs: {
            id: 1,
            stop_ids: ['fixed'],
            source_id: 'fixed',
            lat: 47,
            lon: 8,
            partners: [{ stop_id: 'osm:2', lat: 47.0001, lon: 8.0001 }],
          },
          osm: {
            id: 2,
            stop_ids: ['osm:2'],
            source_id: 'osm:2',
            lat: 47.0001,
            lon: 8.0001,
            partners: [{ stop_id: 'fixed', lat: 47, lon: 8 }],
          },
          match_type: 'resolved_sloid_match',
        },
        {
          gtfs: null,
          osm: {
            id: 3,
            stop_ids: ['osm:3'],
            source_id: 'osm:3',
            lat: 47.1,
            lon: 8.1,
            stop_type: 'matched',
          },
          match_type: null,
        },
        {
          gtfs: { id: 4, stop_ids: ['missing'], lat: null, lon: null },
          osm: { id: 5, stop_ids: ['osm:5'], lat: null, lon: null },
          match_type: 'uic_match',
        },
        // Zürich Selnau: same station at another platform (counted as shared).
        {
          gtfs: {
            id: 6,
            stop_ids: ['platform-2'],
            source_id: 'platform-2',
            lat: 47.2,
            lon: 8.2,
            stop_type: 'matched',
            partners: [{ stop_id: 'osm:8', lat: 47.3, lon: 8.3 }],
          },
          osm: {
            id: 7,
            stop_ids: ['osm:7'],
            source_id: 'osm:7',
            lat: 47.2001,
            lon: 8.2001,
            partners: [{ stop_id: 'platform-1', lat: 47.4, lon: 8.4 }],
          },
          match_type: 'same_station',
          same_station: true,
        },
        // Paired different stops (Lugano-style): no connecting line, rings on both stops.
        {
          gtfs: {
            id: 8,
            stop_ids: ['diff-gtfs'],
            source_id: 'diff-gtfs',
            lat: 47.5,
            lon: 8.5,
            stop_type: 'matched',
            partners: [{ stop_id: 'osm:99', lat: 47.501, lon: 8.501 }],
          },
          osm: {
            id: 9,
            stop_ids: ['osm:9'],
            source_id: 'osm:9',
            lat: 47.6,
            lon: 8.6,
            stop_type: 'osm_unmatched',
            partners: [],
          },
          match_type: null,
        },
      ],
    };

    const first = panels[0]!.querySelector('section')!;
    first.dispatchEvent(new CustomEvent('routecomparisonchange', { bubbles: true, detail: comparison }));

    const markers = maps[0]!.layers.markers.markers as FakeMarker[];
    expect(markers.map((marker) => marker.position)).toEqual([
      [47, 8],
      [47.2, 8.2],
      [47.5, 8.5],
      [47.0001, 8.0001],
      [47.1, 8.1],
      [47.2001, 8.2001],
      [47.6, 8.6],
      [47.3, 8.3],
      [47.4, 8.4],
      [47.501, 8.501],
    ]);
    // Colours are stop matching, as on the main map, whatever the comparison says.
    expect(markers.map((marker) => marker.options.color)).toEqual([
      '#DC3545',
      '#174092',
      '#174092',
      '#6C757D',
      '#4CAF50',
      '#6C757D',
      '#6C757D',
      '#4CAF50',
      '#174092',
      '#4CAF50',
    ]);
    // The partners neither variant calls at are faded.
    expect(markers.map((marker) => marker.options.opacity)).toEqual([
      1, 1, 1, 1, 1, 1, 1, 0.4, 0.4, 0.4,
    ]);

    // A solid line joins the same stop, a dashed line the same station at
    // another platform, and a dashed ring circles each stop without a match
    // in the other variant (including both sides of a Different stops row).
    // A thin line joins each stop to its own matches, unless the solid line already does.
    const marks = maps[0]!.layers.lines.markers;
    expect(marks.map((mark) => ('positions' in mark ? mark.positions : mark.position))).toEqual([
      [[47, 8], [47.0001, 8.0001]],
      [47.1, 8.1],
      [[47.2, 8.2], [47.2001, 8.2001]],
      [47.5, 8.5],
      [47.6, 8.6],
      [[47.2, 8.2], [47.3, 8.3]],
      [[47.2001, 8.2001], [47.4, 8.4]],
      [[47.5, 8.5], [47.501, 8.501]],
    ]);
    expect(marks.map((mark) => mark.options.dashArray || null)).toEqual([
      null,
      '3,3',
      '4,4',
      '3,3',
      '3,3',
      null,
      null,
      null,
    ]);
    expect(marks.slice(5).map((mark) => mark.options.weight)).toEqual([1.5, 1.5, 1.5]);
    expect(marks[0]!.options.color).toBe('#174092');
    expect(marks[2]!.options.color).toBe('#D97706');
    // Drawn over the stops: a click on a stop must reach its popup.
    expect(marks.every((mark) => mark.options.interactive === false)).toBe(true);
    expect((maps[1]!.layers.markers.markers as FakeMarker[]).map((marker) => marker.position)).toEqual([
      [47, 8],
    ]);
    expect(maps[1]!.layers.lines.markers).toHaveLength(0);

    first.dispatchEvent(new CustomEvent('routecomparisonchange', { bubbles: true, detail: null }));
    expect((maps[0]!.layers.markers.markers as FakeMarker[]).map((marker) => marker.position)).toEqual([
      [47, 8],
    ]);
    expect(maps[0]!.layers.lines.markers).toHaveLength(0);

    window.dispatchEvent(new Event('pagehide'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller = null;
  });

  test('preview maps leave the wheel to the page until clicked and ring the stops of hovered rows', async () => {
    const direction = {
      gtfs_uic_groups: [{ members: [{ stop_id: 'fixed', lat: 47, lon: 8, stop_type: 'matched' }] }],
      osm_uic_groups: [],
    };
    document.body.innerHTML = `
        <details class="route-card__panel--map"><section class="variant-comparison"></section>
          <aside class="route-card__map-shell"><div id="routeMap0" class="route-card__map" data-map-index="0"></div></aside>
          <script class="variant-data" data-map-index="0" type="application/json">${JSON.stringify(direction)}</script>
        </details>`;

    let wheelZoom = false;
    const map = {
      getZoom: () => 12,
      on: jest.fn(),
      off: jest.fn(),
      fitBounds: jest.fn(),
      invalidateSize: jest.fn(),
      setView: jest.fn(),
      scrollWheelZoom: {
        enabled: () => wheelZoom,
        enable: jest.fn(() => {
          wheelZoom = true;
        }),
        disable: jest.fn(() => {
          wheelZoom = false;
        }),
      },
    };
    const layers = {
      markers: createFakeLayer(),
      lines: createFakeLayer(),
      highlight: createFakeLayer(),
    };
    const createCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation(
        () => ({ map, layers, destroy: jest.fn() }) as unknown as MapCoreInstance<'markers' | 'lines' | 'highlight'>,
      );

    setLeafletMock({
      circleMarker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ position, options }),
      ),
      latLngBounds: jest.fn((points: [number, number][]) => ({
        points,
        getCenter: () => points[0],
      })),
    });

    controller = initRoutesPage();
    const panel = document.querySelector<HTMLDetailsElement>('details')!;
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));

    const options = createCoreSpy.mock.calls[0]![0];
    expect(options.mapOptions?.scrollWheelZoom).toBe(false);
    expect(options.layerGroups?.highlight).toBe(true);
    expect(map.fitBounds).toHaveBeenCalledWith(expect.anything(), {
      padding: [28, 28],
      maxZoom: 17,
    });

    const shell = document.querySelector('aside')!;
    const mapElement = document.getElementById('routeMap0')!;
    mapElement.dispatchEvent(new Event('wheel'));
    expect(shell.classList).toContain('is-wheel-hint');
    mapElement.click();
    expect(map.scrollWheelZoom.enable).toHaveBeenCalled();
    expect(shell.classList).not.toContain('is-wheel-hint');
    mapElement.dispatchEvent(new Event('wheel'));
    expect(shell.classList).not.toContain('is-wheel-hint');
    mapElement.dispatchEvent(new Event('mouseleave'));
    expect(wheelZoom).toBe(false);

    const section = document.querySelector('section')!;
    section.dispatchEvent(
      new CustomEvent('routecomparisonhover', {
        bubbles: true,
        detail: [[47.1, 8.1], [47.2, 8.2]],
      }),
    );
    expect(
      (layers.highlight.markers as FakeMarker[]).map((marker) => [
        marker.position,
        marker.options.radius,
      ]),
    ).toEqual([
      [[47.1, 8.1], 14],
      [[47.2, 8.2], 14],
    ]);
    expect(map.setView).not.toHaveBeenCalled();
    section.dispatchEvent(
      new CustomEvent('routecomparisonhover', { bubbles: true, detail: null }),
    );
    expect(layers.highlight.markers).toHaveLength(0);
    section.dispatchEvent(
      new CustomEvent('routecomparisonfocus', { bubbles: true, detail: [[47.1, 8.1]] }),
    );
    expect(map.setView).toHaveBeenCalledWith([47.1, 8.1], 16);

    window.dispatchEvent(new Event('pagehide'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    mapElement.dispatchEvent(new Event('wheel'));
    expect(shell.classList).not.toContain('is-wheel-hint');
    controller = null;
  });

  test('route stops open their popup by source id, keep it open across a redraw and link to the main map', async () => {
    const direction = {
      gtfs_uic_groups: [{ members: [{ stop_id: 'ch:1:sloid:7', lat: 47, lon: 8, stop_type: 'matched' }] }],
      osm_uic_groups: [
        { members: [{ stop_id: 'way_5', lat: 47.0001, lon: 8.0001, stop_type: 'matched' }] },
      ],
    };
    document.body.innerHTML = `
        <details class="route-card__panel--map" data-gtfs-variant="91-10-A-j26-1:0:Zürich Selnau" data-osm-variant="1561015">
          <section class="variant-comparison"></section>
          <aside class="route-card__map-shell">
            <a class="variant-map__main-map" href="/"></a>
            <div id="routeMap0" class="route-card__map" data-map-index="0"></div>
          </aside>
          <script class="variant-data" data-map-index="0" type="application/json">${JSON.stringify(direction)}</script>
        </details>`;

    const layers = { markers: createFakeLayer(), lines: createFakeLayer() };
    let zoom = 17;
    const handlers: Record<string, () => void> = {};
    const map = {
      getZoom: () => zoom,
      getCenter: () => ({ lat: 47.00005, lng: 8.00005 }),
      getSize: () => ({ x: 400, y: 500 }),
      on: (event: string, callback: () => void) => {
        handlers[event] = callback;
      },
      off: jest.fn(),
      fitBounds: jest.fn(),
      invalidateSize: jest.fn(),
    };
    jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockImplementation(
        () => ({ map, layers, destroy: jest.fn() }) as unknown as MapCoreInstance<'markers' | 'lines' | 'highlight'>,
      );

    setLeafletMock({
      circleMarker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ position, options }),
      ),
      marker: jest.fn((position: [number, number], options: FakeMarker['options']) =>
        fakeMarker({ position, options }),
      ),
      divIcon: jest.fn((options: { html?: string }) => options),
      latLngBounds: jest.fn(() => ({})),
      popup: jest.fn(
        (options: Record<string, unknown>): MockPopup => ({
          options,
          setContent(content: string) {
            this.content = content;
            return this;
          },
        }),
      ),
    });

    const fetchMock = jest.fn(
      () =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              stop: {
                id: 11,
                sloid: 'ch:1:sloid:7',
                stop_type: 'atlas_unmatched',
                atlas_designation_official: 'Uetliberg',
              },
            }),
        }) as unknown as Promise<Response>,
    );
    window.fetch = fetchMock;

    controller = initRoutesPage();
    const panel = document.querySelector<HTMLDetailsElement>('details')!;
    panel.open = true;
    panel.dispatchEvent(new Event('toggle'));

    const [atlasMarker, osmMarker] = layers.markers.markers as FakeMarker[];
    atlasMarker!.handlers.click!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/stop_popup?sloid=ch%3A1%3Asloid%3A7&view_type=atlas',
      expect.anything(),
    );
    expect(atlasMarker!.isPopupOpen()).toBe(true);
    expect(atlasMarker!.popup!.options).toEqual(
      expect.objectContaining({ autoClose: true, autoPan: true, maxHeight: 408 }),
    );
    expect(atlasMarker!.popup!.content).toContain('href="/?sloid=ch:1:sloid:7"');
    expect(atlasMarker!.popup!.content).toContain('Open in main map');
    expect(atlasMarker!.popup!.content).toContain('popup-copy-link');
    expect(atlasMarker!.popup!.content).not.toContain('popup-custom-filter-link');
    expect(osmMarker!.handlers.click).toEqual(expect.any(Function));

    zoom = 18;
    handlers.zoomend!();
    const redrawn = layers.markers.markers[0] as FakeMarker;
    expect(redrawn).not.toBe(atlasMarker);
    expect(atlasMarker!.isPopupOpen()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(redrawn.isPopupOpen()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    (layers.markers.markers[1] as FakeMarker).handlers.click!();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/stop_popup?osm_node_id=way_5&view_type=osm',
      expect.anything(),
    );

    // The main map opens on the variants this map shows, where this map is.
    const mainMap = document.querySelector<HTMLAnchorElement>('.variant-map__main-map')!;
    handlers.moveend!();
    expect(mainMap.getAttribute('href')).toBe(
      '/?gtfs_variant=91-10-A-j26-1:0:Z%C3%BCrich+Selnau&osm_variant=1561015#map=18/47.00005/8.00005',
    );
    // A comparison with another variant names that one; clearing it brings back the panel's own.
    document.querySelector('section')!.dispatchEvent(
      new CustomEvent('routecomparisonchange', {
        bubbles: true,
        detail: {
          gtfs: { source_itinerary_id: '91-10-A-j26-1:0:Zürich HB' },
          osm: null,
          rows: [],
        },
      }),
    );
    expect(mainMap.getAttribute('href')).toBe(
      '/?gtfs_variant=91-10-A-j26-1:0:Z%C3%BCrich+HB#map=18/47.00005/8.00005',
    );
    document.querySelector('section')!.dispatchEvent(
      new CustomEvent('routecomparisonchange', { bubbles: true, detail: null }),
    );
    expect(mainMap.getAttribute('href')).toContain(
      '?gtfs_variant=91-10-A-j26-1:0:Z%C3%BCrich+Selnau&osm_variant=1561015#map=',
    );

    window.dispatchEvent(new Event('pagehide'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller = null;
  });
});
