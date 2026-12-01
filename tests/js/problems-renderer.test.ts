import type * as Leaflet from 'leaflet';
import type { ProblemDuplicateGroup, StopData } from '../../frontend/types/api';
import * as MapRendererModule from '../../frontend/src/components/map-renderer';
import * as PopupRendererModule from '../../frontend/src/components/popup-renderer';
import {
  ProblemsRenderer,
  type ProblemMapLayers,
  type ProblemRendererMap,
} from '../../frontend/src/pages/problems-renderer';

interface MockMarker {
  position: [number, number];
  options: { icon?: { html: string } };
  bindPopup: jest.Mock;
  openPopup: jest.Mock;
}

describe('ProblemsRenderer final-view marker construction', () => {
  let order: string[];
  let map: ProblemRendererMap & {
    fitBounds: jest.Mock;
    setView: jest.Mock;
    getZoom: jest.Mock;
    getSize: jest.Mock;
  };
  let layers: ProblemMapLayers;
  let markers: MockMarker[];
  let previousLeaflet: typeof Leaflet | undefined;
  let createPopupSpy: jest.SpyInstance;
  let generatePopupSpy: jest.SpyInstance;
  let generateSingleAtlasSpy: jest.SpyInstance;
  let generateSingleOsmSpy: jest.SpyInstance;
  let polylineMock: jest.Mock;

  const matched: StopData = {
    id: 1,
    sloid: 'ch:1:sloid:1',
    osm_node_id: '2',
    problem: 'distance',
    stop_type: 'matched',
    atlas_lat: 46.53,
    atlas_lon: 6.64,
    osm_lat: 46.54,
    osm_lon: 6.65,
    has_atlas_duplicate: true,
    osm_node_type: 'platform',
  };

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    order = [];
    markers = [];

    map = {
      fitBounds: jest.fn(() => order.push('fitBounds')),
      setView: jest.fn(() => order.push('setView')),
      getZoom: jest.fn(() => {
        order.push('getZoom');
        return 18;
      }),
      getSize: jest.fn(() => ({ x: 1280, y: 747 })),
    };

    layers = {
      markersLayer: { clearLayers: jest.fn(), addLayer: jest.fn() },
      linesLayer: { clearLayers: jest.fn(), addLayer: jest.fn() },
    };

    createPopupSpy = jest
      .spyOn(MapRendererModule, 'createPopupWithOptions')
      .mockImplementation((content) => ({ content }) as unknown as Leaflet.Popup);
    generatePopupSpy = jest
      .spyOn(PopupRendererModule, 'generatePopupHtml')
      .mockReturnValue('matched popup');
    generateSingleAtlasSpy = jest
      .spyOn(PopupRendererModule, 'generateSingleAtlasBubbleHtml')
      .mockReturnValue('atlas popup');
    generateSingleOsmSpy = jest
      .spyOn(PopupRendererModule, 'generateSingleOsmBubbleHtml')
      .mockReturnValue('osm popup');

    function makeMarker(position: [number, number], options: { icon?: { html: string } }): MockMarker {
      order.push('marker');
      const value: MockMarker = {
        position,
        options,
        bindPopup: jest.fn().mockReturnThis(),
        openPopup: jest.fn(),
      };
      markers.push(value);
      return value;
    }

    polylineMock = jest.fn((positions: unknown, options: unknown) => ({ positions, options }));
    holder.L = {
      marker: jest.fn(makeMarker),
      circleMarker: jest.fn(makeMarker),
      divIcon: jest.fn((options: unknown) => options),
      latLngBounds: jest.fn(() => ({ pad: jest.fn(() => ({ padded: true })) })),
      polyline: polylineMock,
      point: jest.fn((x: number, y: number) => ({ x, y })),
    } as unknown as typeof Leaflet;
  });

  afterEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    if (previousLeaflet !== undefined) {
      holder.L = previousLeaflet;
    } else {
      delete holder.L;
    }
    jest.restoreAllMocks();
  });

  test('fits matched bounds before construction, preserves source positions, and opens the ATLAS popup without filter links', () => {
    ProblemsRenderer.drawProblemOnMap(map, matched, layers);

    expect(order).toEqual(['fitBounds', 'getZoom', 'marker', 'marker']);
    expect(markers.map((marker) => marker.position)).toEqual([
      [46.53, 6.64],
      [46.54, 6.65],
    ]);
    expect(markers[0]?.options.icon?.html).toContain('>D</text>');
    expect(markers[1]?.options.icon?.html).toContain('>P</text>');
    expect(polylineMock).toHaveBeenCalledWith(
      markers.map((marker) => marker.position),
      expect.objectContaining({ color: '#174092' }),
    );
    expect(generatePopupSpy).toHaveBeenCalledWith(matched, 'atlas', {
      enableFilterLinks: false,
      enableRouteLinks: false,
    });
    expect(markers[0]?.openPopup).toHaveBeenCalled();
    expect(markers[1]?.openPopup).not.toHaveBeenCalled();
  });

  test.each(['atlas', 'osm'] as const)('sets the unmatched %s view before reading zoom', (type) => {
    const unmatched: StopData = {
      ...matched,
      problem: 'unmatched',
      stop_type: `${type}_unmatched`,
    };
    ProblemsRenderer.drawProblemOnMap(map, unmatched, layers);

    expect(order).toEqual(['setView', 'getZoom', 'marker']);
    expect(markers).toHaveLength(1);
    expect(markers[0]?.openPopup).toHaveBeenCalled();
    expect(polylineMock).not.toHaveBeenCalled();
    const expectedSpy = type === 'atlas' ? generateSingleAtlasSpy : generateSingleOsmSpy;
    expect(expectedSpy).toHaveBeenCalledWith(unmatched, true, {
      enableFilterLinks: false,
      enableRouteLinks: false,
    });
  });

  test('fits duplicates before overlap layout and opens at most six focused popups', () => {
    const members: StopData[] = Array.from({ length: 8 }, (_, index) => ({
      ...matched,
      id: index,
      sloid: `s${index}`,
    }));
    const group: ProblemDuplicateGroup = {
      id: 'dup-group-1',
      problem: 'duplicates',
      group_type: 'atlas',
      priority: 2,
      members,
    };

    ProblemsRenderer.drawProblemOnMap(map, group, layers);

    expect(order.slice(0, 2)).toEqual(['fitBounds', 'getZoom']);
    expect(markers).toHaveLength(8);
    expect(markers.filter((marker) => marker.openPopup.mock.calls.length > 0)).toHaveLength(6);
    expect(new Set(markers.map((marker) => marker.position.join(','))).size).toBe(8);
    expect(members.every((member) => member.atlas_lat === 46.53 && member.atlas_lon === 6.64)).toBe(
      true,
    );
  });

  test("a stop's own duplicate problem, which has no members, draws and frames that stop", () => {
    ProblemsRenderer.drawProblemOnMap(map, { ...matched, problem: 'duplicates' }, layers);

    expect(order).toEqual(['fitBounds', 'getZoom', 'marker', 'marker']);
    expect(markers.map((marker) => marker.position)).toEqual([
      [46.53, 6.64],
      [46.54, 6.65],
    ]);
    expect(markers[0]?.openPopup).toHaveBeenCalled();
  });

  test('keeps stops and popups between the toolbar and the problem panel', () => {
    const viewInsets = () => ({ top: 38, bottom: 246 });

    ProblemsRenderer.drawProblemOnMap(map, matched, layers, { viewInsets });

    // band: 46 to 493 px; the stops keep 120 px above the panel, the popup the rest
    expect(map.fitBounds.mock.calls[0]?.[1]).toEqual({
      paddingTopLeft: { x: 8, y: 373 },
      paddingBottomRight: { x: 8, y: 270 },
      animate: false,
    });
    expect(createPopupSpy).toHaveBeenCalledWith('matched popup', {
      autoPan: true,
      autoPanPaddingTopLeft: { x: 8, y: 46 },
      autoPanPaddingBottomRight: { x: 8, y: 270 },
    });

    ProblemsRenderer.drawProblemOnMap(
      map,
      { ...matched, problem: 'unmatched', stop_type: 'osm_unmatched' },
      layers,
      { viewInsets },
    );
    expect(map.setView).toHaveBeenCalledWith([46.54, 6.65], 16, { animate: false });
  });

  test('only the first duplicate popup pans the map', () => {
    const members: StopData[] = Array.from({ length: 3 }, (_, index) => ({
      ...matched,
      id: index,
      sloid: `s${index}`,
    }));
    const group: ProblemDuplicateGroup = {
      id: 'dup-group-2',
      problem: 'duplicates',
      group_type: 'atlas',
      priority: 2,
      members,
    };

    ProblemsRenderer.drawProblemOnMap(map, group, layers, {
      viewInsets: () => ({ top: 38, bottom: 246 }),
    });

    const panning = createPopupSpy.mock.calls.filter(
      (call) => Boolean((call[1] as { autoPan?: boolean } | undefined)?.autoPan),
    );
    expect(panning).toHaveLength(1);
    expect(createPopupSpy).toHaveBeenCalledTimes(3);
  });

  test('a zoom redraw retains the current view', () => {
    ProblemsRenderer.drawProblemOnMap(map, matched, layers, { fitView: false });
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.setView).not.toHaveBeenCalled();
  });
});
