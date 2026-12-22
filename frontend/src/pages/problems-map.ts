/**
 * Map initialization, viewport locking, context stop loading, and split-pane resize
 * controller for the Problem Identification Page.
 */
import type * as Leaflet from 'leaflet';
import type {
  StopData,
  StopPopupResponse,
  ViewportDataResponse,
  ViewportStopRow,
} from '../../types/api';
import { drawRelationships } from '../components/line-renderer';
import { createMapCore, type MapCoreInstance } from '../components/map-core';
import { stops as adaptStops, type StopRowInput } from '../components/map-entity-adapters';
import {
  createMapPopupController,
  type MapPopupControllerInstance,
  type PopupMarker,
} from '../components/map-popup-controller';
import {
  createPopupWithOptions,
  layoutEntities,
  renderEntitiesBatched,
} from '../components/map-renderer';
import { createBaseTileLayers, getLeaflet, type MapEntity } from '../components/map-shared';
import {
  generatePopupHtml,
  generateSingleAtlasBubbleHtml,
  generateSingleOsmBubbleHtml,
  type PopupRenderOptions,
  type PopupStopData,
} from '../components/popup-renderer';
import { fetchApi } from '../shared/api';
import { AppConstants } from '../shared/constants';
import { byId } from '../shared/dom';
import { HttpError, isAbortError } from '../shared/utils';
import {
  drawProblemOnMap,
  NOTHING_DRAWN,
  type DrawnProblem,
  type DrawProblemOptions,
  type ProblemPopupTarget,
  type ProblemRendererMap,
  type ProblemViewInsets,
} from './problems-renderer';
import { isProblemDuplicateGroup, ProblemsState, type ProblemItem } from './problems-state';

// The problem's box: its stops plus this many degrees on every side, about
// 2.2 km north-south and 1.5 km east-west in Switzerland. Nearby stops are
// loaded for this box, and the map cannot pan or zoom out beyond it.
const CONTEXT_COORDINATE_OFFSET = 0.02;
const ZOOM_RENDER_DEBOUNCE_MS = 80;

const PROBLEMS_POPUP_OPTIONS: PopupRenderOptions = {
  enableFilterLinks: false,
  enableRouteLinks: false,
};

type ProblemLayerNames = 'problemMarkers' | 'problemLines' | 'contextMarkers';
type ContextPopupMarker = (Leaflet.Marker | Leaflet.CircleMarker) & PopupMarker<Leaflet.Popup>;
type ContextStopRow = ViewportStopRow | StopData;

interface ProblemBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

interface RenderedContextCache {
  problemKey: string | null;
  stops: ContextStopRow[];
}

interface RenderedProblemState {
  problemKey: string | null;
  zoomBand: 'circle' | 'label';
  drawn: DrawnProblem;
}

let problemMapCore: MapCoreInstance<ProblemLayerNames> | null = null;
let contextPopupController: MapPopupControllerInstance<
  StopPopupResponse,
  string,
  Leaflet.Popup,
  ContextPopupMarker
> | null = null;
let contextPopupMarkers = new Set<ContextPopupMarker>();
const contextPopupKeyByMarker = new Map<ContextPopupMarker, string>();
let focusedPopupMarkers = new Set<ContextPopupMarker>();
const focusedPopupKeyByMarker = new Map<ContextPopupMarker, string>();
let renderedContext: RenderedContextCache | null = null;
let zoomEndHandler: (() => void) | null = null;
let zoomRenderTimer: ReturnType<typeof setTimeout> | null = null;
let contextBatchCancel: (() => void) | null = null;
let contextRenderSequence = 0;
let isRenderingProblem = false;
let renderedProblem: RenderedProblemState | null = null;
let removeResizeHandlers: (() => void) | null = null;
let retryListeners: AbortController | null = null;
let baseMinZoom = 0;

// Request management for context loading
let currentContextRequest: AbortController | null = null;
let contextRequestSequence = 0;

function requestStopPopup(
  stopId: string | number,
  viewType: 'atlas' | 'osm',
  signal: AbortSignal,
): Promise<StopPopupResponse> {
  return fetchApi('/api/stop_popup', { stop_id: stopId, view_type: viewType }, { signal });
}

function extractStopFromPopupPayload(
  payload: StopPopupResponse | StopData | null | undefined,
): StopData | null {
  if (!payload) return null;
  if ('stop' in payload && payload.stop) return payload.stop;
  if ('stop_type' in payload) return payload;
  return null;
}

function renderStopPopup(
  payload: StopPopupResponse | StopData | null | undefined,
  viewType: 'atlas' | 'osm',
): string {
  const enriched = extractStopFromPopupPayload(payload);
  if (!enriched) {
    throw new Error('The popup endpoint returned no stop data.');
  }

  if (enriched.stop_type === 'atlas_unmatched' || enriched.stop_type === 'atlas_inactive') {
    return viewType === 'atlas'
      ? generateSingleAtlasBubbleHtml(enriched as PopupStopData, true, PROBLEMS_POPUP_OPTIONS)
      : generateSingleOsmBubbleHtml(enriched as PopupStopData, true, PROBLEMS_POPUP_OPTIONS);
  }
  return generatePopupHtml(enriched as PopupStopData, viewType, PROBLEMS_POPUP_OPTIONS);
}

function bindContextMarkerPopup(
  marker: Leaflet.Marker | Leaflet.CircleMarker,
  markerData: MapEntity,
): void {
  if (!contextPopupController) return;
  const key = markerData.key;
  const stopId = markerData.popupRef?.id;
  if (!key || stopId == null) return;

  const popupMarker = marker as ContextPopupMarker;
  const viewType: 'atlas' | 'osm' = markerData.entityType === 'osm' ? 'osm' : 'atlas';

  contextPopupKeyByMarker.set(popupMarker, key);
  contextPopupController.attach(popupMarker, {
    key,
    // A zoom redraw only changes projected marker positions. Preserve loaded details
    // for the replacement marker.
    retainCacheOnDetach: true,
    load: (context) => requestStopPopup(stopId, viewType, context.signal),
    render: (payload) => renderStopPopup(payload, viewType),
  });
}

function getOpenFocusedPopupKeys(): Set<string> {
  const openKeys = new Set<string>();
  focusedPopupMarkers.forEach((marker) => {
    if (typeof marker.isPopupOpen === 'function' && marker.isPopupOpen()) {
      const key = focusedPopupKeyByMarker.get(marker);
      if (key) openKeys.add(key);
    }
  });
  return openKeys;
}

function detachFocusedPopups(options: { preserveCache?: boolean } = {}): void {
  const keysToRemove = new Set<string>();
  if (contextPopupController) {
    focusedPopupMarkers.forEach((marker) => {
      const key = focusedPopupKeyByMarker.get(marker);
      contextPopupController?.detach(marker);
      if (!options.preserveCache && key) keysToRemove.add(key);
      focusedPopupKeyByMarker.delete(marker);
    });
    keysToRemove.forEach((key) => {
      contextPopupController?.remove(key);
    });
  } else {
    focusedPopupKeyByMarker.clear();
  }
  focusedPopupMarkers = new Set();
}

function bindFocusedMarkerPopup(
  target: ProblemPopupTarget,
  preserveOpenKeys: ReadonlySet<string> | null,
): void {
  if (!contextPopupController) return;
  const key = target.entity.key;
  const stopId = target.entity.popupRef?.id;
  if (!key || stopId == null) return;

  const popupMarker = target.marker as ContextPopupMarker;
  const viewType: 'atlas' | 'osm' = target.entity.entityType === 'osm' ? 'osm' : 'atlas';

  focusedPopupMarkers.add(popupMarker);
  focusedPopupKeyByMarker.set(popupMarker, key);
  contextPopupController.attach(popupMarker, {
    key,
    retainCacheOnDetach: true,
    load: (context) => requestStopPopup(stopId, viewType, context.signal),
    render: (payload) => renderStopPopup(payload, viewType),
    createPopup: (content) => createPopupWithOptions(content, target.popupOptions),
  });

  const shouldOpen =
    preserveOpenKeys !== null ? preserveOpenKeys.has(key) : target.shouldOpen;
  if (shouldOpen) {
    void contextPopupController.open(popupMarker);
  }
}

function getOpenContextPopupKeys(): Set<string> {
  const openKeys = new Set<string>();
  contextPopupMarkers.forEach((marker) => {
    if (typeof marker.isPopupOpen === 'function' && marker.isPopupOpen()) {
      const key = contextPopupKeyByMarker.get(marker);
      if (key) openKeys.add(key);
    }
  });
  return openKeys;
}

function detachContextPopups(options: { preserveCache?: boolean } = {}): void {
  const keysToRemove = new Set<string>();
  if (contextPopupController) {
    contextPopupMarkers.forEach((marker) => {
      const key = contextPopupKeyByMarker.get(marker);
      contextPopupController?.detach(marker);
      if (!options.preserveCache && key) keysToRemove.add(key);
      contextPopupKeyByMarker.delete(marker);
    });
    keysToRemove.forEach((key) => {
      contextPopupController?.remove(key);
    });
  } else {
    contextPopupKeyByMarker.clear();
  }
  contextPopupMarkers = new Set();
}

function normalizeProblemMembers(problem: ProblemItem | null | undefined): readonly StopData[] {
  if (!problem) return [];
  if (isProblemDuplicateGroup(problem) && problem.members.length > 0) {
    return problem.members;
  }
  return [problem as StopData];
}

function getProblemKey(problem: ProblemItem | null | undefined): string | null {
  if (!problem) return null;
  const memberIds = normalizeProblemMembers(problem)
    .map((member) => {
      if (member.id != null) return String(member.id);
      return String(member.sloid || member.osm_node_id || '');
    })
    .sort();
  const groupType = isProblemDuplicateGroup(problem) ? problem.group_type : '';
  return [problem.problem ?? '', groupType, memberIds.join(',')].join('|');
}

// Every ATLAS and OSM position of the problem and its members, padded by
// CONTEXT_COORDINATE_OFFSET; null when the problem has no position.
function getProblemBox(problem: ProblemItem | null | undefined): ProblemBox | null {
  if (!problem) return null;
  const members: readonly StopData[] = isProblemDuplicateGroup(problem) ? problem.members : [];
  const candidates: readonly (ProblemItem | StopData)[] = [problem, ...members];
  let box: ProblemBox | null = null;

  for (const candidate of candidates) {
    const pairs: readonly (readonly [number | null | undefined, number | null | undefined])[] = [
      [candidate.atlas_lat, candidate.atlas_lon],
      [candidate.osm_lat, candidate.osm_lon],
    ];
    for (const [rawLat, rawLon] of pairs) {
      if (rawLat == null || rawLon == null) continue;
      const lat = Number(rawLat);
      const lon = Number(rawLon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      box = box
        ? {
            minLat: Math.min(box.minLat, lat),
            maxLat: Math.max(box.maxLat, lat),
            minLon: Math.min(box.minLon, lon),
            maxLon: Math.max(box.maxLon, lon),
          }
        : { minLat: lat, maxLat: lat, minLon: lon, maxLon: lon };
    }
  }

  if (!box) return null;
  return {
    minLat: box.minLat - CONTEXT_COORDINATE_OFFSET,
    maxLat: box.maxLat + CONTEXT_COORDINATE_OFFSET,
    minLon: box.minLon - CONTEXT_COORDINATE_OFFSET,
    maxLon: box.maxLon + CONTEXT_COORDINATE_OFFSET,
  };
}

// Lets the map pan and zoom anywhere again: no problem is shown.
export function releaseView(): void {
  const problemMap = ProblemsState.getProblemMap();
  if (!problemMap || typeof problemMap.setMaxBounds !== 'function') return;
  problemMap.setMaxBounds(null as unknown as Leaflet.LatLngBoundsExpression);
  problemMap.setMinZoom(baseMinZoom);
}

// Keeps the view inside the problem's box: no panning out of it and no
// zooming out further than the zoom at which it fills the map. If the
// problem's own view is wider (stops far apart on a short screen), that
// view stays reachable.
function lockViewToProblem(problemMap: Leaflet.Map, problem: ProblemItem): void {
  if (typeof problemMap.setMaxBounds !== 'function') return;
  const box = getProblemBox(problem);
  if (!box) {
    releaseView();
    return;
  }
  const bounds = getLeaflet().latLngBounds([box.minLat, box.minLon], [box.maxLat, box.maxLon]);
  problemMap.setMinZoom(Math.min(problemMap.getBoundsZoom(bounds, true), problemMap.getZoom()));
  problemMap.setMaxBounds(bounds.extend(problemMap.getBounds()));
}

function abortCurrentContextRequest(): void {
  const request = currentContextRequest;
  currentContextRequest = null;
  // Sequence checks also keep a late answer from committing.
  if (request) request.abort();
}

function getHttpStatus(error: unknown): number | null {
  if (error instanceof HttpError) return error.status;
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
  }
  return null;
}

// A failed load of nearby stops leaves the map looking as if there were
// none, so the page says so on the map and offers to try again.
function contextErrorMessage(error: unknown): string {
  if (getHttpStatus(error) === 429) {
    return 'Nearby stops not shown: too many requests. Wait a moment, then retry.';
  }
  return 'Nearby stops could not be loaded.';
}

function clearRetryListener(): void {
  if (retryListeners) {
    retryListeners.abort();
    retryListeners = null;
  }
}

function showContextError(message: string): void {
  const banner = byId('problemContextBanner');
  if (!banner) return;
  const text = byId('problemContextBannerText');
  const retry = byId<HTMLButtonElement>('problemContextRetry');
  if (text) text.textContent = message;
  clearRetryListener();
  if (retry) {
    retry.hidden = false;
    retryListeners = new AbortController();
    retry.addEventListener(
      'click',
      () => {
        loadContextData(ProblemsState.getCurrentProblem());
      },
      { signal: retryListeners.signal },
    );
  }
  banner.classList.remove('d-none');
}

function hideContextError(): void {
  clearRetryListener();
  const banner = byId('problemContextBanner');
  if (banner) banner.classList.add('d-none');
}

function clearContextLayer(): void {
  contextRenderSequence += 1;
  if (contextBatchCancel) {
    contextBatchCancel();
    contextBatchCancel = null;
  }
  detachContextPopups();
  const contextMarkersLayer = ProblemsState.getContextMarkersLayer();
  if (contextMarkersLayer) {
    contextMarkersLayer.clearLayers();
  }
}

/**
 * Cancel any pending context work and remove the currently displayed context.
 */
export function clearContextData(): void {
  contextRequestSequence += 1;
  abortCurrentContextRequest();
  renderedContext = null;
  hideContextError();
  clearContextLayer();
}

function normalizeContextResponse(payload: unknown): ContextStopRow[] | null {
  if (Array.isArray(payload)) {
    return payload as ContextStopRow[];
  }
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'stops' in payload &&
    Array.isArray((payload as { stops?: unknown }).stops)
  ) {
    return (payload as { stops: ContextStopRow[] }).stops;
  }
  return null;
}

function renderContextData(
  problem: ProblemItem,
  stops: readonly ContextStopRow[],
  problemMap: Leaflet.Map | null,
  zoom: number,
  options: { preservePopupState?: boolean } = {},
): void {
  const contextMarkersLayer = ProblemsState.getContextMarkersLayer();
  if (!contextMarkersLayer) return;

  if (stops.length === 0) {
    clearContextLayer();
    return;
  }

  // The problem's own markers and lines are drawn with it, so the nearby stops
  // leave them out and end their lines at its markers. The rest of the
  // problem's stops, such as the ATLAS side of an OSM duplicate group or the
  // other OSM elements matched to its platform, stay as context markers.
  const drawn =
    renderedProblem && renderedProblem.problemKey === getProblemKey(problem)
      ? renderedProblem.drawn
      : NOTHING_DRAWN;
  const previousOpenPopupKeys = options.preservePopupState
    ? getOpenContextPopupKeys()
    : new Set<string>();

  if (!options.preservePopupState) {
    clearContextLayer();
  } else {
    contextRenderSequence += 1;
    if (contextBatchCancel) {
      contextBatchCancel();
      contextBatchCancel = null;
    }
  }
  const renderSequence = contextRenderSequence;

  // Render into a disposable child layer. If a newer problem supersedes this
  // render, clearing the parent detaches all of its remaining marker chunks.
  const renderedContextLayer = getLeaflet().layerGroup();
  const snapshot = adaptStops(stops as readonly StopRowInput[], { emphasis: 'context' });
  const entities = snapshot.entities.filter((entity) => !drawn.positions.has(entity.key));
  const layout = layoutEntities(entities, {
    map: problemMap,
    zoom,
    sourcePositionsByKey: snapshot.sourcePositionsByKey,
  });
  const positions = new Map([...layout.displayPositionsByKey, ...drawn.positions]);
  drawRelationships(
    snapshot.relationships.filter((relationship) => !drawn.relationshipKeys.has(relationship.key)),
    renderedContextLayer,
    positions,
    {
      minZoom: AppConstants.MAP.ZOOM_LINE_THRESHOLD,
      currentZoom: zoom,
      isContext: true,
    },
  );
  const batched = renderEntitiesBatched(entities, renderedContextLayer, {
    layout,
    bindPopup: bindContextMarkerPopup,
  });

  if (options.preservePopupState) {
    // Attach replacements first so a same-key in-flight popup request is
    // still owned while the old marker is detached.
    detachContextPopups({ preserveCache: true });
    contextMarkersLayer.clearLayers();
  }
  contextPopupMarkers = new Set(batched.markers as ContextPopupMarker[]);
  contextMarkersLayer.addLayer(renderedContextLayer);

  contextBatchCancel = batched.cancelBatch;
  void batched.batchComplete.then((result) => {
    if (renderSequence !== contextRenderSequence || result.status !== 'complete') return;
    contextBatchCancel = null;
    if (!options.preservePopupState || !contextPopupController) return;
    for (const marker of batched.markers as ContextPopupMarker[]) {
      const key = contextPopupKeyByMarker.get(marker);
      if (key && previousOpenPopupKeys.has(key)) {
        void contextPopupController.open(marker);
      }
    }
  });
}

// Pixels of the map hidden by the filter toolbar (top) and the problem panel (bottom).
function problemViewInsets(map: Leaflet.Map): ProblemViewInsets | null {
  const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
  if (!container) return null;
  const mapRect = container.getBoundingClientRect();
  const toolbar = document.querySelector<HTMLElement>('.top-filters-overlay');
  const panel = byId('problemSection');
  const toolbarBottom = toolbar ? toolbar.getBoundingClientRect().bottom : mapRect.top;
  const panelTop = panel ? panel.getBoundingClientRect().top : mapRect.bottom;
  return {
    top: Math.max(0, toolbarBottom - mapRect.top),
    bottom: Math.max(0, mapRect.bottom - panelTop),
  };
}

export function renderProblem(
  problem: ProblemItem | null | undefined,
  options: DrawProblemOptions = {},
): boolean {
  const problemMap = ProblemsState.getProblemMap();
  const markersLayer = ProblemsState.getProblemMarkersLayer();
  const linesLayer = ProblemsState.getProblemLinesLayer();
  if (!problemMap || !markersLayer || !linesLayer) return false;

  const fitsView = options.fitView !== false;
  const nextProblemKey = getProblemKey(problem);
  const sameProblem = renderedProblem !== null && renderedProblem.problemKey === nextProblemKey;
  const preserveOpenKeys = !fitsView && sameProblem ? getOpenFocusedPopupKeys() : null;
  detachFocusedPopups({ preserveCache: sameProblem });

  isRenderingProblem = true;
  try {
    // Fitting a new problem may need to leave the previous one's box.
    if (fitsView) releaseView();
    const drawn = drawProblemOnMap(
      problemMap as unknown as ProblemRendererMap,
      problem,
      { markersLayer, linesLayer },
      {
        viewInsets: () => problemViewInsets(problemMap),
        attachPopup: (target) => bindFocusedMarkerPopup(target, preserveOpenKeys),
        ...options,
      },
    );
    const labelZoom = AppConstants.MAP.LABEL_ICON_MIN_ZOOM || 18;
    if (fitsView && problem) lockViewToProblem(problemMap, problem);
    renderedProblem = {
      problemKey: nextProblemKey,
      zoomBand: problemMap.getZoom() < labelZoom ? 'circle' : 'label',
      drawn,
    };
  } finally {
    isRenderingProblem = false;
  }
  return true;
}

function rerenderAtCurrentZoom(): void {
  if (isRenderingProblem) return;
  const problemMap = ProblemsState.getProblemMap();
  const problem = ProblemsState.getCurrentProblem();
  if (!problemMap || !problem) return;

  const labelZoom = AppConstants.MAP.LABEL_ICON_MIN_ZOOM || 18;
  const currentZoomBand = problemMap.getZoom() < labelZoom ? 'circle' : 'label';
  const problemKey = getProblemKey(problem);
  if (
    problem.problem === 'duplicates' ||
    !renderedProblem ||
    renderedProblem.problemKey !== problemKey ||
    renderedProblem.zoomBand !== currentZoomBand
  ) {
    renderProblem(problem, { fitView: false });
  }
  if (
    ProblemsState.getShowContext() &&
    renderedContext &&
    renderedContext.problemKey === problemKey
  ) {
    renderContextData(problem, renderedContext.stops, problemMap, problemMap.getZoom(), {
      preservePopupState: true,
    });
  }
}

function scheduleZoomRerender(): void {
  if (isRenderingProblem) return;
  if (zoomRenderTimer !== null) clearTimeout(zoomRenderTimer);
  zoomRenderTimer = setTimeout(() => {
    zoomRenderTimer = null;
    rerenderAtCurrentZoom();
  }, ZOOM_RENDER_DEBOUNCE_MS);
}

/**
 * Initialize the map on the problems page with the shared MapCore and popup controller.
 */
export function initProblemMap(): Leaflet.Map {
  destroyProblemMap();

  problemMapCore = createMapCore({
    container: 'problemMap',
    view: {
      center: AppConstants.MAP.DEFAULT_CENTER,
      zoom: AppConstants.MAP.DEFAULT_ZOOM,
    },
    mapOptions: {
      closePopupOnClick: false,
      maxZoom: AppConstants.MAP.MAX_ZOOM,
      // The problem's box is a hard edge, not an elastic one.
      maxBoundsViscosity: 1.0,
      zoomControl: false,
    },
    popupBehavior: true,
    baseLayers: () => createBaseTileLayers(),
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
  });

  const problemMap = problemMapCore.map;
  baseMinZoom = typeof problemMap.getMinZoom === 'function' ? problemMap.getMinZoom() : 0;

  contextPopupController = createMapPopupController<
    StopPopupResponse,
    string,
    Leaflet.Popup,
    ContextPopupMarker
  >({
    cache: 'payload',
    createPopup: (content) => createPopupWithOptions(content),
    errorContent:
      '<div class="popup-error">Unable to load stop details. Click the marker to retry.</div>',
    onError: (error) => {
      console.error('Failed to load stop popup:', error);
    },
  });

  ProblemsState.setProblemMap(problemMap);
  ProblemsState.setProblemMarkersLayer(problemMapCore.layers.problemMarkers);
  ProblemsState.setProblemLinesLayer(problemMapCore.layers.problemLines);
  ProblemsState.setContextMarkersLayer(problemMapCore.layers.contextMarkers);

  zoomEndHandler = scheduleZoomRerender;
  problemMap.on('zoomend', zoomEndHandler);

  return problemMap;
}

export function invalidateMapSize(): Leaflet.Map | undefined {
  return problemMapCore ? problemMapCore.invalidateSize() : undefined;
}

export function destroyProblemMap(): void {
  contextRequestSequence += 1;
  abortCurrentContextRequest();
  renderedContext = null;
  renderedProblem = null;
  hideContextError();
  detachFocusedPopups();
  detachContextPopups();
  if (zoomRenderTimer !== null) {
    clearTimeout(zoomRenderTimer);
    zoomRenderTimer = null;
  }
  if (contextBatchCancel) {
    contextBatchCancel();
    contextBatchCancel = null;
  }
  contextRenderSequence += 1;

  const problemMap = problemMapCore?.map;
  if (problemMap && zoomEndHandler && typeof problemMap.off === 'function') {
    problemMap.off('zoomend', zoomEndHandler);
  }
  zoomEndHandler = null;

  if (contextPopupController) {
    contextPopupController.destroy();
    contextPopupController = null;
  }
  if (problemMapCore) {
    problemMapCore.destroy();
    problemMapCore = null;
  }
  if (removeResizeHandlers) {
    removeResizeHandlers();
    removeResizeHandlers = null;
  }

  ProblemsState.setProblemMap(null);
  ProblemsState.setProblemMarkersLayer(null);
  ProblemsState.setProblemLinesLayer(null);
  ProblemsState.setContextMarkersLayer(null);
}

/**
 * Load context data (nearby entries) for the current problem.
 */
export function loadContextData(problem: ProblemItem | null | undefined): AbortController | null {
  if (!ProblemsState.getShowContext() || !problem) {
    clearContextData();
    return null;
  }

  const box = getProblemBox(problem);
  if (!box) {
    clearContextData();
    return null;
  }

  const problemMap = ProblemsState.getProblemMap();
  const problemKey = getProblemKey(problem);
  if (renderedContext && renderedContext.problemKey !== problemKey) {
    renderedContext = null;
    clearContextLayer();
  }

  const params = {
    min_lat: box.minLat,
    max_lat: box.maxLat,
    min_lon: box.minLon,
    max_lon: box.maxLon,
  };

  const requestSequence = ++contextRequestSequence;
  abortCurrentContextRequest();
  hideContextError();

  const request = new window.AbortController();
  currentContextRequest = request;

  void fetchApi('/api/data', params, { signal: request.signal })
    .then(
      (payload: ViewportDataResponse) => {
        if (
          requestSequence !== contextRequestSequence ||
          request !== currentContextRequest ||
          !ProblemsState.getShowContext()
        ) {
          return;
        }

        const stops = normalizeContextResponse(payload);
        if (stops === null) {
          showContextError(contextErrorMessage(null));
          return;
        }

        renderedContext = {
          problemKey,
          stops,
        };
        renderContextData(problem, stops, problemMap, problemMap ? problemMap.getZoom() : 14);
      },
      (error: unknown) => {
        if (
          requestSequence === contextRequestSequence &&
          !isAbortError(error) &&
          ProblemsState.getShowContext()
        ) {
          showContextError(contextErrorMessage(error));
        }
      },
    )
    .finally(() => {
      if (currentContextRequest === request) {
        currentContextRequest = null;
      }
    });

  return request;
}

/**
 * Toggle nearby context stops visibility.
 */
export function toggleContext(): void {
  const showContext = !ProblemsState.getShowContext();
  ProblemsState.setShowContext(showContext);
  const button = byId<HTMLButtonElement>('toggleContextBtn');

  if (showContext) {
    if (button) {
      button.classList.remove('bg-body', 'text-body');
      button.classList.add('btn-secondary');
      button.innerHTML = '<i class="fas fa-eye-slash"></i> Hide other markers';
    }
    const currentProblem = ProblemsState.getCurrentProblem();
    if (currentProblem) {
      loadContextData(currentProblem);
    }
  } else {
    if (button) {
      button.classList.remove('btn-secondary');
      button.classList.add('bg-body', 'text-body');
      button.innerHTML = '<i class="fas fa-eye"></i> See other markers';
    }
    clearContextData();
  }
}

/**
 * Initialize horizontal split-pane drag resizing between the map and problem panel.
 */
export function initializeResize(): void {
  if (removeResizeHandlers) removeResizeHandlers();
  const mapSection = byId('mapSection');
  const problemSection = byId('problemSection');
  const resizeDivider = byId('resizeDivider');
  if (!mapSection || !problemSection || !resizeDivider) return;

  const listeners = new AbortController();
  const listen = { signal: listeners.signal };

  let isResizing = false;
  let startX = 0;
  let startMapWidth = 0;
  let startProblemWidth = 0;

  resizeDivider.addEventListener(
    'mousedown',
    (e: MouseEvent) => {
      isResizing = true;
      startX = e.clientX;
      startMapWidth = mapSection.getBoundingClientRect().width;
      startProblemWidth = problemSection.getBoundingClientRect().width;

      document.body.classList.add('user-select-none');
      resizeDivider.classList.add('resizing');
      e.preventDefault();
    },
    listen,
  );

  document.addEventListener(
    'mousemove',
    (e: MouseEvent) => {
      if (!isResizing) return;

      const deltaX = e.clientX - startX;
      let newMapWidth = startMapWidth + deltaX;
      let newProblemWidth = startProblemWidth - deltaX;

      const minMapWidth = parseInt(getComputedStyle(mapSection).minWidth, 10) || 300;
      const minProblemWidth = parseInt(getComputedStyle(problemSection).minWidth, 10) || 450;

      if (newMapWidth < minMapWidth) {
        newMapWidth = minMapWidth;
        newProblemWidth = startMapWidth + startProblemWidth - newMapWidth;
      }

      if (newProblemWidth < minProblemWidth) {
        newProblemWidth = minProblemWidth;
        newMapWidth = startMapWidth + startProblemWidth - newProblemWidth;
      }

      mapSection.style.flex = `1 1 ${newMapWidth}px`;
      problemSection.style.flex = `0 0 ${newProblemWidth}px`;
    },
    listen,
  );

  document.addEventListener(
    'mouseup',
    () => {
      if (!isResizing) return;
      isResizing = false;
      document.body.classList.remove('user-select-none');
      resizeDivider.classList.remove('resizing');

      const problemMap = ProblemsState.getProblemMap();
      if (problemMap) {
        problemMap.invalidateSize();
      }
    },
    listen,
  );

  removeResizeHandlers = () => {
    listeners.abort();
    document.body.classList.remove('user-select-none');
    resizeDivider.classList.remove('resizing');
  };
}

export const ProblemsMap = Object.freeze({
  initProblemMap,
  invalidateMapSize,
  destroyProblemMap,
  destroy: destroyProblemMap,
  renderProblem,
  releaseView,
  loadContextData,
  clearContextData,
  toggleContext,
  initializeResize,
});
