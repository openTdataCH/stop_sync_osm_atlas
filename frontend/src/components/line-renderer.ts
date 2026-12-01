/**
 * Draws canonical relationships using the same keyed display positions as markers.
 */
import { AppConstants } from '../shared/constants';
import { getLeaflet, type LatLngTuple, type MapRelationship } from './map-shared';

export interface LineLayerTarget {
  addLayer(layer: L.Layer): unknown;
}

export interface ClearableLayerTarget {
  clearLayers(): unknown;
}

export interface DrawRelationshipsOptions {
  currentZoom?: number;
  minZoom?: number;
  showAtlas?: boolean;
  showOsm?: boolean;
  isContext?: boolean;
}

export function drawLine(
  layer: LineLayerTarget,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  style?: L.PolylineOptions,
): L.Polyline {
  const line = getLeaflet().polyline(
    [
      [fromLat, fromLon],
      [toLat, toLon],
    ],
    style,
  );
  layer.addLayer(line);
  return line;
}

export function drawRelationships(
  relationships: readonly MapRelationship[],
  layer: LineLayerTarget,
  positions: ReadonlyMap<string, LatLngTuple>,
  options: DrawRelationshipsOptions = {},
): number {
  const colors = AppConstants.COLORS;
  const zoom = options.currentZoom ?? Infinity;
  if (zoom < (options.minZoom ?? 0) || options.showOsm === false) {
    return 0;
  }
  const groupMinZoom = AppConstants.MAP.ZOOM_OSM_GROUP_LINE_THRESHOLD;
  const seen = new Set<string>();
  let count = 0;

  for (const edge of relationships) {
    if (seen.has(edge.key)) continue;
    const isGroup = edge.relationshipType === 'group_link';
    if (isGroup ? zoom < groupMinZoom : options.showAtlas === false) continue;
    const from = positions.get(edge.fromKey);
    const to = positions.get(edge.toKey);
    if (!from || !to) continue;

    seen.add(edge.key);
    const style: L.PolylineOptions = {
      color: isGroup
        ? colors.LINE_OSM_GROUP
        : edge.relationshipType === 'gtfs_identity'
          ? colors.GTFS_MATCHED
          : colors.LINE_ATLAS_OSM,
      weight: 2,
      opacity: isGroup ? 0.9 : options.isContext ? 0.4 : 1,
      // Lines do nothing on click; left interactive, they showed a
      // pointer and could catch clicks meant for the marker under them.
      interactive: false,
    };
    if (isGroup) {
      style.dashArray = colors.LINE_OSM_GROUP_DASH;
    }
    drawLine(layer, from[0], from[1], to[0], to[1], style);
    count += 1;
  }

  return count;
}

export function clearLines(layer: ClearableLayerTarget | null | undefined): void {
  if (layer) {
    layer.clearLayers();
  }
}

export const LineRenderer = Object.freeze({
  drawLine,
  drawRelationships,
  clearLines,
});
