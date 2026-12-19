import type * as Leaflet from 'leaflet';
import type { StopData, StopPopupResponse, ViewportDataResponse } from '../../frontend/types/api';
import * as LineRendererModule from '../../frontend/src/components/line-renderer';
import * as MapCoreModule from '../../frontend/src/components/map-core';
import * as MapPopupControllerModule from '../../frontend/src/components/map-popup-controller';
import * as MapRendererModule from '../../frontend/src/components/map-renderer';
import * as MapSharedModule from '../../frontend/src/components/map-shared';
import * as PopupRendererModule from '../../frontend/src/components/popup-renderer';
import { ProblemsMap } from '../../frontend/src/pages/problems-map';
import * as ProblemsRendererModule from '../../frontend/src/pages/problems-renderer';
import { ProblemsState } from '../../frontend/src/pages/problems-state';
import * as Utils from '../../frontend/src/shared/utils';

// Microtasks only, so it also works under fake timers.
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

interface MockRequest {
  promise: Promise<unknown>;
  aborted: boolean;
  resolve(payload: unknown): Promise<void>;
  reject(status: number): Promise<void>;
  abortWith(): Promise<void>;
}

function createRequest(options?: { signal?: AbortSignal | null }): MockRequest {
  let settle!: {
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
  };
  const promise = new Promise<unknown>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return {
    promise,
    get aborted() {
      return Boolean(options?.signal?.aborted);
    },
    resolve(payload: unknown) {
      settle.resolve(payload);
      return flush();
    },
    reject(status: number) {
      const error = new Utils.HttpError(`Request failed with status ${status}`, status, null);
      settle.reject(error);
      return flush();
    },
    abortWith() {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      settle.reject(error);
      return flush();
    },
  };
}

interface MockProblemMap {
  getZoom: jest.Mock<number, []>;
  getMinZoom?: jest.Mock<number, []>;
  setMinZoom?: jest.Mock<void, [number]>;
  setMaxBounds?: jest.Mock<void, [unknown]>;
  getBoundsZoom?: jest.Mock;
  getBounds?: jest.Mock<unknown, []>;
  on: jest.Mock;
  off: jest.Mock;
  emit(eventName: string): void;
}

describe('ProblemsMap context loading', () => {
  let contextLayer: { clearLayers: jest.Mock; addLayer: jest.Mock };
  let requests: MockRequest[];
  let renderedChildLayers: Array<{ addLayer: jest.Mock }>;
  let problemMap: MockProblemMap;
  let currentZoom: number;
  let currentProblem: StopData | null;
  let mapHandlers: Map<string, () => void>;
  let popupController: {
    attach: jest.Mock;
    open: jest.Mock;
    transfer: jest.Mock;
    detach: jest.Mock;
    remove: jest.Mock;
    invalidate: jest.Mock;
    destroy: jest.Mock;
    has: jest.Mock;
  };
  let mapCoreResult: MapCoreModule.MapCoreInstance<
    'problemMarkers' | 'problemLines' | 'contextMarkers'
  >;
  let fetchJsonSpy: jest.SpyInstance;
  let createMapCoreSpy: jest.SpyInstance;
  let createPopupControllerSpy: jest.SpyInstance;
  let drawRelationshipsSpy: jest.SpyInstance;
  let renderEntitiesBatchedSpy: jest.SpyInstance;
  let createPopupWithOptionsSpy: jest.SpyInstance;
  let generatePopupHtmlSpy: jest.SpyInstance;
  let drawProblemOnMapSpy: jest.SpyInstance;
  let previousLeaflet: typeof Leaflet | undefined;

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;

    requests = [];
    renderedChildLayers = [];
    contextLayer = {
      clearLayers: jest.fn(),
      addLayer: jest.fn(),
    };
    currentZoom = 17;
    currentProblem = null;
    mapHandlers = new Map();
    problemMap = {
      getZoom: jest.fn(() => currentZoom),
      on: jest.fn((eventName: string, handler: () => void) => {
        mapHandlers.set(eventName, handler);
        return problemMap;
      }),
      off: jest.fn((eventName: string, handler: () => void) => {
        if (mapHandlers.get(eventName) === handler) mapHandlers.delete(eventName);
        return problemMap;
      }),
      emit(eventName: string) {
        mapHandlers.get(eventName)?.();
      },
    };

    popupController = {
      attach: jest.fn(),
      open: jest.fn(() => Promise.resolve({ status: 'opened' })),
      transfer: jest.fn(() => Promise.resolve({ status: 'transferred' })),
      detach: jest.fn(),
      remove: jest.fn(),
      invalidate: jest.fn(),
      destroy: jest.fn(),
      has: jest.fn(() => false),
    };

    const problemMarkersLayer = {
      clearLayers: jest.fn(),
      addLayer: jest.fn(),
    } as unknown as Leaflet.LayerGroup;
    const problemLinesLayer = {
      clearLayers: jest.fn(),
      addLayer: jest.fn(),
    } as unknown as Leaflet.LayerGroup;

    mapCoreResult = {
      map: problemMap as unknown as Leaflet.Map,
      layers: {
        problemMarkers: problemMarkersLayer,
        problemLines: problemLinesLayer,
        contextMarkers: contextLayer as unknown as Leaflet.LayerGroup,
      },
      baseLayers: {
        OpenStreetMap: {} as Leaflet.Layer,
      },
      controls: {},
      invalidateSize: jest.fn(),
      destroy: jest.fn(),
    };

    ProblemsState.resetAll();
    ProblemsState.setProblemMap(problemMap as unknown as Leaflet.Map);
    ProblemsState.setProblemMarkersLayer(problemMarkersLayer);
    ProblemsState.setProblemLinesLayer(problemLinesLayer);
    ProblemsState.setContextMarkersLayer(contextLayer as unknown as Leaflet.LayerGroup);
    ProblemsState.setShowContext(true);

    jest.spyOn(MapSharedModule, 'createBaseTileLayers').mockReturnValue({
      osm: {} as Leaflet.TileLayer,
      transport: {} as Leaflet.TileLayer,
      satellite: {} as Leaflet.TileLayer,
    });

    createMapCoreSpy = jest
      .spyOn(MapCoreModule, 'createMapCore')
      .mockReturnValue(mapCoreResult as unknown as MapCoreModule.MapCoreInstance);
    createPopupControllerSpy = jest
      .spyOn(MapPopupControllerModule, 'createMapPopupController')
      .mockReturnValue(popupController as unknown as MapPopupControllerModule.MapPopupControllerInstance);
    drawRelationshipsSpy = jest
      .spyOn(LineRendererModule, 'drawRelationships')
      .mockReturnValue(0);
    renderEntitiesBatchedSpy = jest
      .spyOn(MapRendererModule, 'renderEntitiesBatched')
      .mockImplementation((entities) => {
        const markers = entities.map(
          () => ({ setOpacity: jest.fn() }) as unknown as Leaflet.CircleMarker,
        );
        return {
          markers,
          batchComplete: Promise.resolve({ status: 'complete', added: markers.length }),
          cancelBatch: jest.fn(),
        };
      });
    createPopupWithOptionsSpy = jest
      .spyOn(MapRendererModule, 'createPopupWithOptions')
      .mockImplementation((content) => ({ content }) as unknown as Leaflet.Popup);
    jest
      .spyOn(PopupRendererModule, 'generateSingleAtlasBubbleHtml')
      .mockReturnValue('single atlas');
    jest
      .spyOn(PopupRendererModule, 'generateSingleOsmBubbleHtml')
      .mockReturnValue('single osm');
    generatePopupHtmlSpy = jest
      .spyOn(PopupRendererModule, 'generatePopupHtml')
      .mockReturnValue('popup html');
    drawProblemOnMapSpy = jest
      .spyOn(ProblemsRendererModule, 'drawProblemOnMap')
      .mockReturnValue(ProblemsRendererModule.NOTHING_DRAWN);

    holder.L = {
      layerGroup: jest.fn(() => {
        const layer = { addLayer: jest.fn() };
        renderedChildLayers.push(layer);
        return layer;
      }),
      latLngBounds: jest.fn(() => ({ extend: jest.fn() })),
    } as unknown as typeof Leaflet;

    fetchJsonSpy = jest
      .spyOn(Utils, 'fetchJson')
      .mockImplementation((_url, _params, options) => {
        const request = createRequest(options);
        requests.push(request);
        return request.promise as Promise<never>;
      });
  });

  afterEach(() => {
    ProblemsMap.destroyProblemMap();
    ProblemsState.resetAll();
    jest.useRealTimers();
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    if (previousLeaflet !== undefined) {
      holder.L = previousLeaflet;
    } else {
      delete holder.L;
    }
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  test('requests the complete fixed context without a row limit and renders all returned stops', async () => {
    const problem: StopData = {
      id: 'focused',
      sloid: 'focused-sloid',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    };
    const stops: ViewportDataResponse = Array.from({ length: 250 }, (_, index) => ({
      id: index,
      sloid: `context-sloid-${index}`,
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.52 + index * 0.000001,
      atlas_lon: 6.64 + index * 0.000001,
    }));

    ProblemsMap.loadContextData(problem);

    expect(fetchJsonSpy).toHaveBeenCalledTimes(1);
    expect(fetchJsonSpy.mock.calls[0]?.[0]).toBe('/api/data');
    const params = fetchJsonSpy.mock.calls[0]?.[1] as Record<string, number>;
    expect(params.min_lat).toBeCloseTo(46.51);
    expect(params.max_lat).toBeCloseTo(46.55);
    expect(params.min_lon).toBeCloseTo(6.63);
    expect(params.max_lon).toBeCloseTo(6.67);
    expect(params).not.toHaveProperty('zoom');
    expect(params).not.toHaveProperty('limit');

    await requests[0]!.resolve(stops);

    const markerData = renderEntitiesBatchedSpy.mock.calls[0]?.[0] as MapSharedModule.MapEntity[];
    const markerOptions = renderEntitiesBatchedSpy.mock.calls[0]?.[2];
    expect(markerData).toHaveLength(250);
    expect(markerOptions).toEqual(
      expect.objectContaining({
        layout: expect.objectContaining({ descriptors: expect.any(Array) }),
        bindPopup: expect.any(Function),
      }),
    );
    expect(markerData.every((entity) => entity.emphasis === 'context')).toBe(true);
    expect(drawRelationshipsSpy).toHaveBeenCalledWith(
      [],
      renderedChildLayers[0],
      expect.any(Map),
      expect.objectContaining({
        currentZoom: 17,
        isContext: true,
      }),
    );
    expect(contextLayer.clearLayers).toHaveBeenCalledTimes(1);
    expect(contextLayer.addLayer).toHaveBeenCalledWith(renderedChildLayers[0]);
  });

  test('context leaves out only the markers and lines the problem draws, and ends its lines at them', async () => {
    // An OSM duplicate group: the problem draws its two OSM elements, both matched to one platform.
    const group = {
      id: 'dup_osm_8588988_d',
      problem: 'duplicates',
      group_type: 'osm',
      members: [
        { id: 308, sloid: 'S', osm_node_id: '1', stop_type: 'matched', osm_lat: 46.5, osm_lon: 6.6 },
        { id: 315, sloid: 'S', osm_node_id: '2', stop_type: 'matched', osm_lat: 46.5, osm_lon: 6.6 },
      ],
    } as unknown as StopData;
    const drawnPositions = new Map<string, MapSharedModule.LatLngTuple>([
      ['osm:1', [46.5001, 6.6]],
      ['osm:2', [46.5002, 6.6]],
    ]);
    drawProblemOnMapSpy.mockReturnValue({ positions: drawnPositions, relationshipKeys: new Set() });
    ProblemsMap.initProblemMap();
    ProblemsMap.renderProblem(group, { fitView: false });
    ProblemsMap.loadContextData(group);

    const row = (id: number, osmNodeId: string) => ({
      id,
      sloid: 'S',
      osm_node_id: osmNodeId,
      stop_type: 'matched',
      atlas_lat: 46.5,
      atlas_lon: 6.6,
      osm_lat: 46.5,
      osm_lon: 6.6,
    });
    // The third match of the platform, an OSM way, is not in the group.
    await requests[0]!.resolve([row(308, '1'), row(315, '2'), row(65797, 'way_3')]);

    const markerData = renderEntitiesBatchedSpy.mock.calls[0]?.[0] as MapSharedModule.MapEntity[];
    expect(markerData.map((entity) => entity.key)).toEqual(['atlas:S', 'osm:way_3']);
    const [relationships, , positions] = drawRelationshipsSpy.mock.calls[0] as [
      MapSharedModule.MapRelationship[],
      unknown,
      Map<string, MapSharedModule.LatLngTuple>,
    ];
    expect(relationships.map((relationship) => relationship.key)).toEqual([
      'stop_match:atlas:S|osm:1',
      'stop_match:atlas:S|osm:2',
      'stop_match:atlas:S|osm:way_3',
    ]);
    expect(positions.get('osm:1')).toEqual([46.5001, 6.6]);

    // A matched problem draws its own line: the context does not draw it again.
    drawProblemOnMapSpy.mockReturnValue({
      positions: new Map<string, MapSharedModule.LatLngTuple>([
        ['atlas:S', [46.5, 6.6]],
        ['osm:1', [46.5, 6.6]],
      ]),
      relationshipKeys: new Set(['stop_match:atlas:S|osm:1']),
    });
    const matched = { ...row(308, '1'), problem: 'distance' } as StopData;
    ProblemsMap.renderProblem(matched, { fitView: false });
    ProblemsMap.loadContextData(matched);
    await requests[1]!.resolve([row(308, '1'), row(315, '2'), row(65797, 'way_3')]);

    const matchedMarkers = renderEntitiesBatchedSpy.mock.calls[1]?.[0] as MapSharedModule.MapEntity[];
    expect(matchedMarkers.map((entity) => entity.key)).toEqual(['osm:2', 'osm:way_3']);
    const matchedRelationships = drawRelationshipsSpy.mock.calls[1]?.[0] as MapSharedModule.MapRelationship[];
    expect(matchedRelationships.map((relationship) => relationship.key)).toEqual([
      'stop_match:atlas:S|osm:2',
      'stop_match:atlas:S|osm:way_3',
    ]);
  });

  test('an empty successful response clears context left by the previous problem', async () => {
    ProblemsMap.loadContextData({
      id: 'problem',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    });
    await requests[0]!.resolve([]);

    expect(contextLayer.clearLayers).toHaveBeenCalledTimes(1);
    expect(contextLayer.addLayer).not.toHaveBeenCalled();
    expect(renderEntitiesBatchedSpy).not.toHaveBeenCalled();
  });

  test('only the newest request may replace the displayed context', async () => {
    const firstProblem: StopData = {
      id: 'first',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    };
    const secondProblem: StopData = {
      id: 'second',
      stop_type: 'atlas_unmatched',
      atlas_lat: 47.37,
      atlas_lon: 8.54,
    };
    const firstStops = [
      {
        id: 'first-context',
        sloid: 'first-context',
        stop_type: 'atlas_unmatched',
        atlas_lat: 46.54,
        atlas_lon: 6.66,
      },
    ];
    const secondStops = [
      {
        id: 'second-context',
        sloid: 'second-context',
        stop_type: 'atlas_unmatched',
        atlas_lat: 47.38,
        atlas_lon: 8.55,
      },
    ];

    ProblemsMap.loadContextData(firstProblem);
    ProblemsMap.loadContextData(secondProblem);

    expect(requests[0]?.aborted).toBe(true);

    await requests[1]!.resolve(secondStops);
    await requests[0]!.resolve(firstStops); // Simulate a transport that still invokes its callback after abort.

    expect(drawRelationshipsSpy).toHaveBeenCalledTimes(1);
    const renderedEntities = renderEntitiesBatchedSpy.mock.calls[0]?.[0] as MapSharedModule.MapEntity[];
    expect(renderedEntities.map((entity) => entity.popupRef?.id)).toEqual(
      secondStops.map((stop) => stop.id),
    );
    expect(contextLayer.clearLayers).toHaveBeenCalledTimes(1);
    expect(contextLayer.addLayer).toHaveBeenCalledTimes(1);
  });

  test('clearing context aborts pending work and prevents it from committing later', async () => {
    ProblemsMap.loadContextData({
      id: 'problem',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    });
    ProblemsMap.clearContextData();

    expect(requests[0]?.aborted).toBe(true);
    expect(contextLayer.clearLayers).toHaveBeenCalledTimes(1);

    await requests[0]!.resolve([
      {
        id: 'late',
        sloid: 'late',
        stop_type: 'atlas_unmatched',
        atlas_lat: 46.54,
        atlas_lon: 6.66,
      },
    ]);

    expect(drawRelationshipsSpy).not.toHaveBeenCalled();
    expect(contextLayer.addLayer).not.toHaveBeenCalled();
  });

  test('initializes the shared map core with the problems page layers and controls', () => {
    const initializedMap = ProblemsMap.initProblemMap();

    expect(initializedMap).toBe(problemMap);
    expect(createMapCoreSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        container: 'problemMap',
        view: { center: [46.8, 8.2], zoom: 8 },
        mapOptions: expect.objectContaining({
          closePopupOnClick: false,
          zoomControl: false,
        }),
        popupBehavior: true,
        defaultBaseLayer: 'OpenStreetMap',
        layerGroups: {
          problemMarkers: { controlLabel: 'Problem Markers' },
          problemLines: { controlLabel: 'Connection Lines' },
          contextMarkers: true,
        },
        controls: {
          zoom: { position: 'bottomleft' },
          layers: { position: 'bottomleft' },
        },
      }),
    );
    expect(createPopupControllerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        cache: 'payload',
        createPopup: expect.any(Function),
      }),
    );
    expect(ProblemsState.getProblemMap()).toBe(problemMap);
    expect(problemMap.on).toHaveBeenCalledWith('zoomend', expect.any(Function));
  });

  test('rerenders focused and context markers for the final zoom after manual zooming', async () => {
    jest.useFakeTimers();
    currentProblem = {
      id: 'focused',
      problem: 'distance',
      stop_type: 'matched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    };
    ProblemsState.setCurrentProblem(currentProblem);
    ProblemsMap.initProblemMap();
    ProblemsMap.loadContextData(currentProblem);
    await requests[0]!.resolve([
      {
        id: 'context',
        sloid: 'context-sloid',
        stop_type: 'atlas_unmatched',
        atlas_lat: 46.54,
        atlas_lon: 6.66,
      },
    ]);

    currentZoom = 18;
    problemMap.emit('zoomend');
    jest.advanceTimersByTime(80);
    await Promise.resolve();

    expect(drawProblemOnMapSpy).toHaveBeenCalledWith(
      problemMap,
      currentProblem,
      expect.objectContaining({ markersLayer: expect.anything(), linesLayer: expect.anything() }),
      expect.objectContaining({ fitView: false, viewInsets: expect.any(Function) }),
    );
    expect(renderEntitiesBatchedSpy).toHaveBeenCalledTimes(2);
    expect(renderEntitiesBatchedSpy.mock.calls[1]?.[2]).toEqual(
      expect.objectContaining({
        layout: expect.objectContaining({ descriptors: expect.any(Array) }),
      }),
    );
    expect(drawRelationshipsSpy.mock.calls[1]?.[3]).toEqual(
      expect.objectContaining({
        currentZoom: 18,
      }),
    );
  });

  test('reopens a retained context popup only after its replacement batch is on the map', async () => {
    jest.useFakeTimers();
    currentProblem = {
      id: 'focused',
      problem: 'distance',
      stop_type: 'matched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    };
    ProblemsState.setCurrentProblem(currentProblem);

    let resolveReplacementBatch!: (result: MapRendererModule.BatchInsertResult) => void;
    const oldMarker = { isPopupOpen: jest.fn(() => true) } as unknown as Leaflet.CircleMarker;
    const replacementMarker = {
      isPopupOpen: jest.fn(() => false),
    } as unknown as Leaflet.CircleMarker;
    let renderCount = 0;

    renderEntitiesBatchedSpy.mockImplementation((entities, _layer, options) => {
      renderCount += 1;
      const marker = renderCount === 1 ? oldMarker : replacementMarker;
      options?.bindPopup?.(marker, entities[0]!);
      return {
        markers: [marker],
        cancelBatch: jest.fn(),
        batchComplete:
          renderCount === 1
            ? Promise.resolve({ status: 'complete' as const, added: 1 })
            : new Promise<MapRendererModule.BatchInsertResult>((resolve) => {
                resolveReplacementBatch = resolve;
              }),
      };
    });

    ProblemsMap.initProblemMap();
    ProblemsMap.loadContextData(currentProblem);
    await requests[0]!.resolve([
      {
        id: 'context',
        sloid: 'context-sloid',
        stop_type: 'atlas_unmatched',
        atlas_lat: 46.54,
        atlas_lon: 6.66,
      },
    ]);
    await Promise.resolve();

    currentZoom = 18;
    problemMap.emit('zoomend');
    jest.advanceTimersByTime(80);
    expect(popupController.open).not.toHaveBeenCalled();

    resolveReplacementBatch({ status: 'complete', added: 1 });
    await Promise.resolve();

    expect(popupController.open).toHaveBeenCalledWith(replacementMarker);
  });

  test('injects the page popup transport and renderer into the shared popup controller', async () => {
    ProblemsMap.initProblemMap();
    const marker = { name: 'marker' } as unknown as Leaflet.CircleMarker;
    renderEntitiesBatchedSpy.mockImplementation((entities, _layer, options) => {
      options?.bindPopup?.(marker, entities[0]!);
      return {
        markers: [marker],
        batchComplete: Promise.resolve({ status: 'complete' as const, added: 1 }),
        cancelBatch: jest.fn(),
      };
    });

    ProblemsMap.loadContextData({
      id: 'focused',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    });
    await requests[0]!.resolve([
      {
        id: 'context-id',
        sloid: 'context-sloid',
        stop_type: 'matched',
        atlas_lat: 46.54,
        atlas_lon: 6.66,
      },
    ]);

    expect(popupController.attach).toHaveBeenCalledWith(
      marker,
      expect.objectContaining({
        key: 'atlas:context-sloid',
        load: expect.any(Function),
        render: expect.any(Function),
      }),
    );

    const binding = popupController.attach.mock.calls[0]?.[1] as {
      load: (ctx: { signal: AbortSignal | undefined }) => Promise<StopPopupResponse>;
      render: (payload: StopPopupResponse) => string;
    };
    const popupRequest = binding.load({ signal: undefined });
    expect(fetchJsonSpy).toHaveBeenLastCalledWith(
      '/api/stop_popup',
      {
        stop_id: 'context-id',
        view_type: 'atlas',
      },
      { signal: undefined },
    );

    const popupPayload: StopPopupResponse = {
      stop: { id: 'context-id', stop_type: 'matched' },
    };
    await requests[1]!.resolve(popupPayload);
    await expect(popupRequest).resolves.toEqual(popupPayload);
    expect(binding.render(popupPayload)).toBe('popup html');
    expect(generatePopupHtmlSpy).toHaveBeenCalledWith(
      { id: 'context-id', stop_type: 'matched' },
      'atlas',
      { enableFilterLinks: false, enableRouteLinks: false },
    );

    const controllerOptions = createPopupControllerSpy.mock.calls[0]?.[0] as {
      createPopup: (content: string) => unknown;
    };
    expect(controllerOptions.createPopup('details')).toEqual({ content: 'details' });
    expect(createPopupWithOptionsSpy).toHaveBeenCalledWith('details');
  });

  test('nearby stops are loaded for a box around every stop of the problem', () => {
    ProblemsMap.loadContextData({
      id: 'pair',
      stop_type: 'matched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
      osm_lat: 46.54,
      osm_lon: 6.62,
    });

    const params = fetchJsonSpy.mock.calls[0]?.[1] as Record<string, number>;
    expect(params.min_lat).toBeCloseTo(46.51);
    expect(params.max_lat).toBeCloseTo(46.56);
    expect(params.min_lon).toBeCloseTo(6.6);
    expect(params.max_lon).toBeCloseTo(6.67);
  });

  test('a shown problem keeps the view inside its box until no problem is shown', () => {
    const box = { extend: jest.fn((other: unknown) => ({ box: 'extended', with: other })) };
    const latLngBoundsMock = jest.fn(() => box);
    (globalThis as unknown as { L: { latLngBounds: jest.Mock } }).L.latLngBounds = latLngBoundsMock;

    let minZoom = 3;
    problemMap.getMinZoom = jest.fn(() => minZoom);
    problemMap.setMinZoom = jest.fn((zoom: number) => {
      minZoom = zoom;
    });
    problemMap.setMaxBounds = jest.fn();
    problemMap.getBoundsZoom = jest.fn(() => 14);
    problemMap.getBounds = jest.fn(() => 'fitted view');

    ProblemsMap.initProblemMap();
    const problem: StopData = {
      id: 'p',
      problem: 'distance',
      stop_type: 'matched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
      osm_lat: 46.54,
      osm_lon: 6.62,
    };

    ProblemsMap.renderProblem(problem, { fitView: true });

    // Released before fitting, so the new problem's view can be reached.
    expect(problemMap.setMaxBounds.mock.calls[0]).toEqual([null]);
    expect(problemMap.setMinZoom.mock.calls[0]).toEqual([3]);
    const [southWest, northEast] = latLngBoundsMock.mock.calls[0] as unknown as [
      [number, number],
      [number, number],
    ];
    [46.51, 6.6, 46.56, 6.67].forEach((value, i) =>
      expect([...southWest, ...northEast][i]).toBeCloseTo(value),
    );
    expect(problemMap.getBoundsZoom).toHaveBeenCalledWith(box, true);
    expect(problemMap.setMinZoom).toHaveBeenLastCalledWith(14);
    expect(problemMap.setMaxBounds).toHaveBeenLastCalledWith({
      box: 'extended',
      with: 'fitted view',
    });

    // A fitted view wider than the box stays reachable.
    currentZoom = 12;
    ProblemsMap.renderProblem(problem, { fitView: true });
    expect(problemMap.setMinZoom).toHaveBeenLastCalledWith(12);

    // Redrawing at a new zoom keeps the lock as it is.
    problemMap.setMaxBounds.mockClear();
    ProblemsMap.renderProblem(problem, { fitView: false });
    expect(problemMap.setMaxBounds).not.toHaveBeenCalled();

    ProblemsMap.releaseView();
    expect(problemMap.setMaxBounds).toHaveBeenLastCalledWith(null);
    expect(problemMap.setMinZoom).toHaveBeenLastCalledWith(3);
  });

  describe('when nearby stops fail to load', () => {
    const problem: StopData = {
      id: 'problem',
      stop_type: 'atlas_unmatched',
      atlas_lat: 46.53,
      atlas_lon: 6.65,
    };
    let banner: HTMLElement;
    let bannerText: HTMLElement;
    let retry: HTMLButtonElement;

    beforeEach(() => {
      document.body.innerHTML = `
        <div id="problemContextBanner" class="d-none">
          <span id="problemContextBannerText"></span>
          <button id="problemContextRetry" type="button" hidden>Retry</button>
        </div>`;
      banner = document.getElementById('problemContextBanner')!;
      bannerText = document.getElementById('problemContextBannerText')!;
      retry = document.getElementById('problemContextRetry') as HTMLButtonElement;
      ProblemsState.setCurrentProblem(problem);
    });

    test('a rate-limited request says so on the map, and Retry loads the current problem again', async () => {
      ProblemsMap.loadContextData(problem);
      await requests[0]!.reject(429);

      expect(banner.classList.contains('d-none')).toBe(false);
      expect(bannerText.textContent).toMatch(/too many requests/);
      expect(retry.hidden).toBe(false);

      retry.click();

      expect(requests).toHaveLength(2);
      const secondParams = fetchJsonSpy.mock.calls[1]?.[1] as Record<string, number>;
      expect(secondParams.min_lat).toBeCloseTo(46.51);
      expect(banner.classList.contains('d-none')).toBe(true);

      await requests[1]!.resolve([]);
      expect(banner.classList.contains('d-none')).toBe(true);
    });

    test('any other failure, or an unexpected answer, says nearby stops could not be loaded', async () => {
      ProblemsMap.loadContextData(problem);
      await requests[0]!.reject(500);
      expect(bannerText.textContent).toBe('Nearby stops could not be loaded.');

      ProblemsMap.loadContextData(problem);
      await requests[1]!.resolve({ unexpected: true });
      expect(banner.classList.contains('d-none')).toBe(false);
      expect(bannerText.textContent).toBe('Nearby stops could not be loaded.');
    });

    test('aborted or superseded requests show nothing, and hiding nearby stops removes the message', async () => {
      ProblemsMap.loadContextData(problem);
      ProblemsMap.loadContextData(problem);
      await requests[0]!.abortWith();
      await requests[0]!.reject(429); // A late failure of the replaced request.
      expect(banner.classList.contains('d-none')).toBe(true);

      await requests[1]!.reject(429);
      expect(banner.classList.contains('d-none')).toBe(false);

      ProblemsMap.clearContextData();
      expect(banner.classList.contains('d-none')).toBe(true);
    });
  });

  test('toggleContext safely handles a missing toolbar button', () => {
    expect(ProblemsState.getShowContext()).toBe(true);
    expect(() => ProblemsMap.toggleContext()).not.toThrow();
    expect(ProblemsState.getShowContext()).toBe(false);
    expect(() => ProblemsMap.toggleContext()).not.toThrow();
    expect(ProblemsState.getShowContext()).toBe(true);
  });

  test('hydrates focused problem popups through the shared /api/stop_popup controller', async () => {
    ProblemsMap.initProblemMap();
    const focusedMarker = { isPopupOpen: jest.fn(() => false) } as unknown as Leaflet.CircleMarker;
    drawProblemOnMapSpy.mockImplementationOnce((_map, _problem, _layers, options) => {
      options?.attachPopup?.({
        marker: focusedMarker,
        entity: {
          key: 'osm:6537053488',
          entityType: 'osm',
          popupRef: { id: 202 },
        } as unknown as MapSharedModule.MapEntity,
        popupOptions: { autoPan: true },
        shouldOpen: true,
      });
      return ProblemsRendererModule.NOTHING_DRAWN;
    });

    ProblemsMap.renderProblem({
      id: 202,
      problem: 'distance',
      stop_type: 'matched',
      sloid: 'ch:1:sloid:83268:0:726424',
      osm_node_id: '6537053488',
      atlas_lat: 46.226768,
      atlas_lon: 7.342784,
      osm_lat: 46.22681,
      osm_lon: 7.343308,
    });

    expect(popupController.attach).toHaveBeenCalledWith(
      focusedMarker,
      expect.objectContaining({
        key: 'osm:6537053488',
        retainCacheOnDetach: true,
        load: expect.any(Function),
        render: expect.any(Function),
        createPopup: expect.any(Function),
      }),
    );
    expect(popupController.open).toHaveBeenCalledWith(focusedMarker);

    const binding = popupController.attach.mock.calls[0]?.[1] as {
      load: (ctx: { signal: AbortSignal | undefined }) => Promise<StopPopupResponse>;
      render: (payload: StopPopupResponse) => string;
      createPopup: (content: string) => unknown;
    };
    const popupRequest = binding.load({ signal: undefined });
    expect(fetchJsonSpy).toHaveBeenLastCalledWith(
      '/api/stop_popup',
      { stop_id: 202, view_type: 'osm' },
      { signal: undefined },
    );

    const payload: StopPopupResponse = {
      stop: {
        id: 202,
        stop_type: 'matched',
        is_osm_node: true,
        osm_node_id: '6537053488',
        osm_tags: { 'ref:sloid': 'ch:1:sloid:83268:0:726424' },
      },
    };
    await requests[0]!.resolve(payload);
    await expect(popupRequest).resolves.toEqual(payload);
    expect(binding.render(payload)).toBe('popup html');
    expect(generatePopupHtmlSpy).toHaveBeenCalledWith(payload.stop, 'osm', {
      enableFilterLinks: false,
      enableRouteLinks: false,
    });
    binding.createPopup('popup html');
    expect(createPopupWithOptionsSpy).toHaveBeenCalledWith('popup html', { autoPan: true });
  });

  test('destroys page-owned popup and map resources cleanly', () => {
    ProblemsMap.initProblemMap();

    ProblemsMap.destroyProblemMap();

    expect(popupController.destroy).toHaveBeenCalledTimes(1);
    expect(mapCoreResult.destroy).toHaveBeenCalledTimes(1);
    expect(problemMap.off).toHaveBeenCalledWith('zoomend', expect.any(Function));
    expect(ProblemsState.getProblemMap()).toBeNull();
    expect(ProblemsState.getContextMarkersLayer()).toBeNull();
    expect(ProblemsMap.invalidateMapSize()).toBeUndefined();
  });
});
