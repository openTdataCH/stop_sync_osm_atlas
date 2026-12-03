/**
 * Problem marker, connection line, and eager popup rendering for the Problems page.
 * Focus/navigation and eager popup models belong to Problems, not the shared renderer.
 */
import type * as Leaflet from 'leaflet';
import type { StopData } from '../../types/api';
import { drawRelationships, type ClearableLayerTarget, type LineLayerTarget } from '../components/line-renderer';
import { stopEntity, stops as adaptStops, type StopRowInput } from '../components/map-entity-adapters';
import {
  createPopupWithOptions,
  layoutEntities,
  renderEntities,
  type ClusterProjectionMap,
  type RenderLayerTarget,
} from '../components/map-renderer';
import { getLeaflet, type LatLngTuple, type MapEntity } from '../components/map-shared';
import type { DraggablePopupOptions } from '../components/move-popup';
import {
  generatePopupHtml,
  generateSingleAtlasBubbleHtml,
  generateSingleOsmBubbleHtml,
  type PopupRenderOptions,
  type PopupStopData,
} from '../components/popup-renderer';
import { isProblemDuplicateGroup, type ProblemItem } from './problems-state';

const VIEW_MARGIN_PX = 8;
// Space a stop popup takes above its marker, kept free when matched stops are fitted.
const POPUP_ROOM_PX = 340;
// Space kept below the lowest marker, so its circle or label stays clear of the problem panel.
const MARKER_CLEARANCE_PX = 16;
// Height left to the stops themselves on short screens, so a matched pair is not fitted into a sliver.
const MIN_STOPS_BAND_PX = 120;

const MATCHED_PROBLEM_TYPES: ReadonlySet<string> = new Set([
  'distance',
  'attributes',
  'contradicts_route_matching',
  'identifier',
]);

const UNMATCHED_OR_IDENTIFIER_TYPES: ReadonlySet<string> = new Set(['unmatched', 'identifier']);

const PROBLEMS_POPUP_OPTIONS: PopupRenderOptions = {
  enableFilterLinks: false,
  enableRouteLinks: false,
};

export interface ProblemViewInsets {
  top: number;
  bottom: number;
}

export interface DrawProblemOptions {
  fitView?: boolean;
  viewInsets?: () => ProblemViewInsets | null;
}

// What the problem drew: its markers' display positions by entity key, and the keys of its lines.
// The nearby stops leave these out and end their lines at these markers.
export interface DrawnProblem {
  positions: ReadonlyMap<string, LatLngTuple>;
  relationshipKeys: ReadonlySet<string>;
}

export const NOTHING_DRAWN: DrawnProblem = Object.freeze({
  positions: new Map<string, LatLngTuple>(),
  relationshipKeys: new Set<string>(),
});

export interface ProblemRenderLayer extends ClearableLayerTarget, RenderLayerTarget, LineLayerTarget {}

export interface ProblemMapLayers {
  markersLayer: ProblemRenderLayer;
  linesLayer: ProblemRenderLayer;
}

export interface ProblemRendererMap extends ClusterProjectionMap {
  getZoom(): number;
  getSize(): { x: number; y: number };
  setView(center: Leaflet.LatLngExpression, zoom?: number, options?: Leaflet.ZoomPanOptions): unknown;
  fitBounds(bounds: Leaflet.LatLngBoundsExpression, options?: Leaflet.FitBoundsOptions): unknown;
}

interface VisibleBand {
  top: number;
  bottom: number;
}

// The rows of the map left visible by the page's toolbar (top) and problem panel (bottom).
function visibleBand(map: ProblemRendererMap, options: DrawProblemOptions): VisibleBand | null {
  const insets = options.viewInsets ? options.viewInsets() : null;
  if (!insets) return null;
  const height = map.getSize().y;
  return {
    top: insets.top + VIEW_MARGIN_PX,
    bottom: height - insets.bottom - VIEW_MARGIN_PX,
  };
}

// Matched stops and duplicates fit below the room their popup needs and above the panel.
function fitBoundsOptions(map: ProblemRendererMap, band: VisibleBand | null): Leaflet.FitBoundsOptions {
  if (!band) return {};
  const leaflet = getLeaflet();
  const popupRoom = Math.max(0, Math.min(POPUP_ROOM_PX, band.bottom - band.top - MIN_STOPS_BAND_PX));
  return {
    paddingTopLeft: leaflet.point(VIEW_MARGIN_PX, band.top + popupRoom),
    paddingBottomRight: leaflet.point(
      VIEW_MARGIN_PX,
      map.getSize().y - band.bottom + MARKER_CLEARANCE_PX,
    ),
    // Without animation the popups are measured where they end up.
    animate: false,
  };
}

// Popups pan the map until they sit between the toolbar and the problem panel,
// also after the draggable popup adds its Move bar. When a popup is taller than
// that, Leaflet keeps its top below the toolbar.
function popupPanOptions(
  map: ProblemRendererMap,
  band: VisibleBand | null,
): DraggablePopupOptions | undefined {
  if (!band) return undefined;
  const leaflet = getLeaflet();
  return {
    autoPan: true,
    autoPanPaddingTopLeft: leaflet.point(VIEW_MARGIN_PX, band.top),
    autoPanPaddingBottomRight: leaflet.point(
      VIEW_MARGIN_PX,
      map.getSize().y - band.bottom + MARKER_CLEARANCE_PX,
    ),
  };
}

export function drawProblemOnMap(
  map: ProblemRendererMap,
  problem: ProblemItem | null | undefined,
  layers: ProblemMapLayers,
  options: DrawProblemOptions = {},
): DrawnProblem {
  layers.markersLayer.clearLayers();
  layers.linesLayer.clearLayers();
  if (!problem) return NOTHING_DRAWN;

  const problemType = problem.problem ?? '';
  const duplicate = problemType === 'duplicates';
  const stopType = 'stop_type' in problem ? problem.stop_type : undefined;
  const matched = MATCHED_PROBLEM_TYPES.has(problemType) && stopType === 'matched';
  const disused = problemType === 'disused';

  // An identifier problem on an unmatched element is drawn like that element.
  if (!duplicate && !matched && !disused && !UNMATCHED_OR_IDENTIFIER_TYPES.has(problemType)) {
    return NOTHING_DRAWN;
  }

  const models = new Map<string, StopData>();
  const entities: MapEntity[] = [];
  const isDuplicateGroup = isProblemDuplicateGroup(problem);
  const groupType = isDuplicateGroup ? problem.group_type : undefined;

  // A duplicate group draws its members on its side; the nearby stops draw their other side.
  // A stop's own duplicate problem has no members and is drawn as that stop.
  const rows: readonly StopData[] = isDuplicateGroup ? problem.members : [problem as StopData];

  for (const stop of rows) {
    for (const type of ['atlas', 'osm'] as const) {
      if (duplicate && groupType && groupType !== type) continue;
      if (!duplicate && !matched && stopType !== `${type}${disused ? '_disused' : '_unmatched'}`) {
        continue;
      }
      const entity = stopEntity(type, stop, { emphasis: 'focused' });
      if (!entity || models.has(entity.key)) continue;
      entities.push(entity);
      models.set(entity.key, stop);
    }
  }

  const firstEntity = entities[0];
  if (!firstEntity) return NOTHING_DRAWN;

  const leaflet = getLeaflet();
  const band = options.fitView !== false ? visibleBand(map, options) : null;
  if (options.fitView !== false) {
    if (!matched && !duplicate) {
      map.setView(
        [firstEntity.sourcePosition[0], firstEntity.sourcePosition[1]],
        16,
        band ? { animate: false } : undefined,
      );
    } else {
      const bounds = leaflet
        .latLngBounds(entities.map((entity) => [entity.sourcePosition[0], entity.sourcePosition[1]]))
        .pad(0.2);
      map.fitBounds(bounds, fitBoundsOptions(map, band));
    }
  }

  const layout = layoutEntities(entities, {
    map,
    zoom: map.getZoom(),
    overlap: duplicate,
  });

  const markers = renderEntities(entities, layers.markersLayer, {
    layout,
    bindPopup(marker, entity) {
      const stop = models.get(entity.key);
      if (!stop) return;
      const viewType: 'atlas' | 'osm' = entity.entityType === 'osm' ? 'osm' : 'atlas';
      const html =
        !duplicate && !matched
          ? (viewType === 'atlas' ? generateSingleAtlasBubbleHtml : generateSingleOsmBubbleHtml)(
              stop as PopupStopData,
              true,
              PROBLEMS_POPUP_OPTIONS,
            )
          : generatePopupHtml(stop as PopupStopData, viewType, PROBLEMS_POPUP_OPTIONS);
      // Duplicates open several popups: only the first one pans, so they do not pull against each other.
      const pans = !duplicate || entity.key === firstEntity.key;
      marker.bindPopup(createPopupWithOptions(html, pans ? popupPanOptions(map, band) : undefined));
    },
  });

  const relationshipKeys = new Set<string>();
  if (matched) {
    const snapshot = adaptStops([problem as StopRowInput]);
    drawRelationships(snapshot.relationships, layers.linesLayer, layout.displayPositionsByKey);
    for (const { key, fromKey, toKey } of snapshot.relationships) {
      const positions = layout.displayPositionsByKey;
      if (positions.has(fromKey) && positions.has(toKey)) relationshipKeys.add(key);
    }
  }

  markers.slice(0, duplicate ? 6 : 1).forEach((marker) => {
    marker.openPopup();
  });
  return { positions: layout.displayPositionsByKey, relationshipKeys };
}

export const ProblemsRenderer = Object.freeze({
  drawProblemOnMap,
});
