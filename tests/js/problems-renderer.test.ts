import type * as Leaflet from 'leaflet';
import type { ProblemDuplicateGroup, StopData } from '../../frontend/types/api';
import {
  ProblemsRenderer,
  type ProblemMapLayers,
  type ProblemPopupTarget,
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
  let attachedTargets: ProblemPopupTarget[];
  let attachPopup: jest.Mock<void, [ProblemPopupTarget]>;
  let previousLeaflet: typeof Leaflet | undefined;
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
    attachedTargets = [];
    attachPopup = jest.fn((target: ProblemPopupTarget) => {
      attachedTargets.push(target);
    });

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

  test('fits matched bounds before construction, preserves source positions, and attaches focused popups with only ATLAS opened', () => {
    ProblemsRenderer.drawProblemOnMap(map, matched, layers, { attachPopup });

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
    expect(attachedTargets).toHaveLength(2);
    expect(attachedTargets[0]).toMatchObject({
      marker: markers[0],
      entity: expect.objectContaining({ entityType: 'atlas', popupRef: { id: 1 } }),
      shouldOpen: true,
    });
    expect(attachedTargets[1]).toMatchObject({
      marker: markers[1],
      entity: expect.objectContaining({ entityType: 'osm', popupRef: { id: 1 } }),
      shouldOpen: false,
    });
  });

  test.each(['atlas', 'osm'] as const)('sets the unmatched %s view before reading zoom', (type) => {
    const unmatched: StopData = {
      ...matched,
      problem: 'unmatched',
      stop_type: `${type}_unmatched`,
    };
    ProblemsRenderer.drawProblemOnMap(map, unmatched, layers, { attachPopup });

    expect(order).toEqual(['setView', 'getZoom', 'marker']);
    expect(markers).toHaveLength(1);
    expect(polylineMock).not.toHaveBeenCalled();
    expect(attachedTargets).toHaveLength(1);
    expect(attachedTargets[0]).toMatchObject({
      marker: markers[0],
      entity: expect.objectContaining({ entityType: type, popupRef: { id: 1 } }),
      shouldOpen: true,
    });
  });

  test('fits duplicates before overlap layout and auto-opens at most six focused popups', () => {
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

    ProblemsRenderer.drawProblemOnMap(map, group, layers, { attachPopup });

    expect(order.slice(0, 2)).toEqual(['fitBounds', 'getZoom']);
    expect(markers).toHaveLength(8);
    expect(attachedTargets).toHaveLength(8);
    expect(attachedTargets.filter((target) => target.shouldOpen)).toHaveLength(6);
    expect(new Set(markers.map((marker) => marker.position.join(','))).size).toBe(8);
    expect(members.every((member) => member.atlas_lat === 46.53 && member.atlas_lon === 6.64)).toBe(
      true,
    );
  });

  test("a stop's own duplicate problem, which has no members, draws and frames that stop", () => {
    ProblemsRenderer.drawProblemOnMap(map, { ...matched, problem: 'duplicates' }, layers, {
      attachPopup,
    });

    expect(order).toEqual(['fitBounds', 'getZoom', 'marker', 'marker']);
    expect(markers.map((marker) => marker.position)).toEqual([
      [46.53, 6.64],
      [46.54, 6.65],
    ]);
    expect(attachedTargets[0]?.shouldOpen).toBe(true);
    expect(attachedTargets[1]?.shouldOpen).toBe(true);
  });

  test('keeps stops and popups between the toolbar and the problem panel', () => {
    const viewInsets = () => ({ top: 38, bottom: 246 });

    ProblemsRenderer.drawProblemOnMap(map, matched, layers, { viewInsets, attachPopup });

    // band: 46 to 493 px; the stops keep 120 px above the panel, the popup the rest
    expect(map.fitBounds.mock.calls[0]?.[1]).toEqual({
      paddingTopLeft: { x: 8, y: 373 },
      paddingBottomRight: { x: 8, y: 270 },
      animate: false,
    });
    expect(attachedTargets[0]?.popupOptions).toEqual({
      autoPan: true,
      autoPanPaddingTopLeft: { x: 8, y: 46 },
      autoPanPaddingBottomRight: { x: 8, y: 270 },
    });

    ProblemsRenderer.drawProblemOnMap(
      map,
      { ...matched, problem: 'unmatched', stop_type: 'osm_unmatched' },
      layers,
      { viewInsets, attachPopup },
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
      attachPopup,
    });

    const panning = attachedTargets.filter((target) => Boolean(target.popupOptions?.autoPan));
    expect(panning).toHaveLength(1);
    expect(attachedTargets).toHaveLength(3);
  });

  test('a zoom redraw retains the current view', () => {
    ProblemsRenderer.drawProblemOnMap(map, matched, layers, { fitView: false, attachPopup });
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.setView).not.toHaveBeenCalled();
  });
});
