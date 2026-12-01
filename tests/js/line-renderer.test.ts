import type * as Leaflet from 'leaflet';
import {
  LineRenderer,
  clearLines,
  drawLine,
  drawRelationships,
  type DrawRelationshipsOptions,
} from '../../frontend/src/components/line-renderer';
import { MapEntityAdapters, type StopLike } from '../../frontend/src/components/map-entity-adapters';

describe('LineRenderer production component', () => {
  let layer: { addLayer: jest.Mock; clearLayers: jest.Mock };
  let polylineMock: jest.Mock;
  let previousLeaflet: typeof Leaflet | undefined;

  function drawStops(
    stops: readonly StopLike[],
    targetLayer: { addLayer: jest.Mock },
    options?: DrawRelationshipsOptions,
  ): number {
    const snapshot = MapEntityAdapters.stops(stops);
    return drawRelationships(
      snapshot.relationships,
      targetLayer,
      snapshot.sourcePositionsByKey,
      options,
    );
  }

  beforeEach(() => {
    const holder = globalThis as unknown as { L?: typeof Leaflet };
    previousLeaflet = holder.L;
    polylineMock = jest.fn((coordinates: unknown, options: unknown) => ({ coordinates, options }));
    holder.L = { polyline: polylineMock } as unknown as typeof Leaflet;
    layer = {
      addLayer: jest.fn(),
      clearLayers: jest.fn(),
    };
  });

  afterEach(() => {
    (globalThis as unknown as { L?: typeof Leaflet }).L = previousLeaflet;
  });

  test('draws and deduplicates production ATLAS/OSM lines', () => {
    const stop: StopLike = {
      stop_type: 'matched',
      sloid: 'ch:1:sloid:1',
      atlas_lat: 46.5,
      atlas_lon: 6.6,
      osm_matches: [
        { osm_node_id: '123', osm_lat: 46.51, osm_lon: 6.61 },
        { osm_node_id: '123', osm_lat: 46.51, osm_lon: 6.61 },
      ],
    };

    const snapshot = MapEntityAdapters.stops([stop]);
    const count = drawRelationships(
      snapshot.relationships,
      layer,
      snapshot.sourcePositionsByKey,
      {
        showAtlas: true,
        showOsm: true,
        minZoom: 13,
        currentZoom: 18,
        isContext: false,
      },
    );

    expect(count).toBe(1);
    expect(layer.addLayer).toHaveBeenCalledTimes(1);
    expect(polylineMock).toHaveBeenCalledWith(
      [
        [46.5, 6.6],
        [46.51, 6.61],
      ],
      expect.objectContaining({ color: '#174092', weight: 2, interactive: false }),
    );
  });

  test('draws context lines with reduced opacity', () => {
    drawStops(
      [
        {
          stop_type: 'matched',
          sloid: 'S1',
          atlas_lat: 46.5,
          atlas_lon: 6.6,
          osm_node_id: '1',
          osm_lat: 46.6,
          osm_lon: 6.7,
        },
      ],
      layer,
      {
        showAtlas: true,
        showOsm: true,
        minZoom: 13,
        currentZoom: 18,
        isContext: true,
      },
    );

    expect(polylineMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ opacity: 0.4 }));
  });

  test('does not draw below the configured threshold', () => {
    const count = drawStops(
      [
        {
          stop_type: 'matched',
          atlas_lat: 46.5,
          atlas_lon: 6.6,
          osm_node_id: '1',
          osm_lat: 46.6,
          osm_lon: 6.7,
        },
      ],
      layer,
      {
        showAtlas: true,
        showOsm: true,
        minZoom: 13,
        currentZoom: 12,
        isContext: false,
      },
    );

    expect(count).toBe(0);
    expect(layer.addLayer).not.toHaveBeenCalled();
  });

  test('clears the supplied production layer', () => {
    clearLines(layer);
    expect(layer.clearLayers).toHaveBeenCalledTimes(1);
  });

  test('publishes the frozen LineRenderer export object', () => {
    expect(Object.isFrozen(LineRenderer)).toBe(true);
    expect(LineRenderer.drawLine).toBe(drawLine);
    expect(LineRenderer.drawRelationships).toBe(drawRelationships);
    expect(LineRenderer.clearLines).toBe(clearLines);
  });
});
