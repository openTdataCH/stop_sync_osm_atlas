/**
 * Main Map page controller: Leaflet map setup, viewport loading, marker and line
 * reconciliation, lazy stop popups, Top N overlay, focused stop handling,
 * permalink synchronization, header summary, mobile filters, and operator dropdowns.
 */
import type {
  FocusedStopResponse,
  StopData,
  StopPopupResponse,
  ViewportDataResponse,
  ViewportStopRow,
} from '../../types/api';
import { bindHeaderSummary, type HeaderSummaryController } from '../components/header-summary';
import { clearLines, drawRelationships } from '../components/line-renderer';
import { createMapCore, type MapCoreInstance } from '../components/map-core';
import {
  stopEntity,
  stops as adaptStops,
  topMatches as adaptTopMatches,
} from '../components/map-entity-adapters';
import {
  createMapLayerRegistry,
  type MapLayerRegistryInstance,
} from '../components/map-layer-registry';
import { addMapLegend } from '../components/map-legend';
import {
  createMapPopupController,
  type MapPopupControllerInstance,
} from '../components/map-popup-controller';
import {
  createEntityMarker,
  createPopupWithOptions,
  layoutEntities,
  renderEntities,
  type EntityRenderDescriptor,
} from '../components/map-renderer';
import { getLeaflet, getViewportZoomPolicy, type MapEntity } from '../components/map-shared';
import {
  createMapViewportLoader,
  type MapViewportLoaderInstance,
  type ReloadOptions,
  type ViewportLoadResult,
} from '../components/map-viewport-loader';
import { bindMobileFilters, type MobileFiltersController } from '../components/mobile-filters';
import { OperatorDropdown } from '../components/operator-dropdown';
import {
  bindPopupInteractions,
  generatePopupHtml,
  generateSingleAtlasBubbleHtml,
  generateSingleOsmBubbleHtml,
  type PopupRenderOptions,
} from '../components/popup-renderer';
import { fetchApi } from '../shared/api';
import { AppConstants } from '../shared/constants';
import { byId } from '../shared/dom';
import { toStoredOsmId } from '../shared/osm';
import {
  bindMapHash,
  buildSearch,
  cancelCopyFeedback,
  copyLink,
  currentMapHash,
  encodeParams,
  initialMapView,
  pageUrl,
  parseCsvParam,
  parseMapHash,
  popupCopyButton,
  replaceUrl,
  stopParams,
  trackPopups,
  type DestroyableHandle,
} from '../shared/permalinks';
import {
  buildErrorMessage,
  escapeHtml,
  formatCount,
  hasCapability,
  isAbortError,
  isMobileViewport,
  notify,
  showTemporaryMessage,
  sourceIdLabel,
  sourceLabel,
  sourceLabelHtml,
  type QueryParams,
} from '../shared/utils';
import {
  createFiltersController,
  getActiveFilterCount,
  isSearchFilterKind,
  routeVariantsParam,
  type FiltersController,
  type FiltersState,
  type OperatorDropdownHandle,
  type OperatorDropdowns,
  type SearchFilterKind,
} from './filters';

export const INDEX_STOP_KEYS: readonly string[] = ['sloid', 'osm'];

export const INDEX_POPUP_OPTIONS: PopupRenderOptions = Object.freeze({
  enableFilterLinks: true,
  enableRouteLinks: true,
  permalinks: true,
});

export interface AppendFilterParamsOptions {
  includeTopN?: boolean;
  includeShowDuplicates?: boolean;
}

export interface ViewportPolicy {
  zoom: number;
  isLowZoom: boolean;
  hasAnyActiveFilter: boolean;
  fullUncappedZoom: boolean;
  shouldShowBanner: boolean;
  mode: 'lowzoom_filtered' | 'lowzoom_unmatched_atlas' | 'normal';
  params: QueryParams;
  identity: string;
}

export interface NormalizedViewportPayload {
  stops: ViewportStopRow[];
  meta: {
    offset: number;
    limit: number | null;
    returned: number;
    has_more: boolean;
  } | null;
}

export interface RenderViewportContext {
  zoom: number;
  cacheHit?: boolean;
  reason?: string;
}

export interface StopPermalinkTarget {
  type: 'atlas' | 'osm';
  identifier: string;
}

export interface InitMapOptions {
  filtersController?: FiltersController;
}

export interface IndexMapPageHandle {
  readonly filters: FiltersController;
  destroy(): void;
}

type IndexMapMarker = L.Marker | L.CircleMarker;

interface FocusedStopState {
  entity: MapEntity;
  popup: L.Popup;
  openPopup: boolean;
  layer: L.LayerGroup | null;
}

// Module-private controller state (never published on `window`).
let map: L.Map | null = null;
let indexMapCore: MapCoreInstance<'markers' | 'lines' | 'topN'> | null = null;
let legendControl: L.Control | null = null;
let viewportLoader: MapViewportLoaderInstance<ViewportDataResponse> | null = null;
let markerRegistry: MapLayerRegistryInstance<
  EntityRenderDescriptor,
  IndexMapMarker,
  RenderViewportContext
> | null = null;
let popupController: MapPopupControllerInstance<
  StopPopupResponse,
  string,
  L.Popup | L.Content,
  IndexMapMarker
> | null = null;
let filtersController: FiltersController | null = null;
let focusedStop: FocusedStopState | null = null;
let topNPopupMarkers: IndexMapMarker[] = [];
let topNRequest: AbortController | null = null;
let topNRequestSequence = 0;
let headerSummaryController: HeaderSummaryController | null = null;
let mobileFiltersController: MobileFiltersController | null = null;
let operatorDropdown: OperatorDropdown | null = null;
let osmOperatorDropdown: OperatorDropdown | null = null;
let osmOperatorWikidataDropdown: OperatorDropdown | null = null;
let markersLayer: L.LayerGroup | null = null;
let linesLayer: L.LayerGroup | null = null;
let topNLayer: L.LayerGroup | null = null;

// Request and UI timer management unrelated to viewport loading.
let currentGlobalStatsRequest: AbortController | null = null;
let currentGlobalStatsSeq = 0;
let zoomBannerTimeout: ReturnType<typeof setTimeout> | null = null;
let randomHintShowTimer: ReturnType<typeof setTimeout> | null = null;
let randomHintHideTimer: ReturnType<typeof setTimeout> | null = null;
let layoutRaf1: number | null = null;
let layoutRaf2: number | null = null;
let zoomBannerTransientHiddenReasons: Record<string, boolean> = Object.create(null) as Record<
  string,
  boolean
>;
let headerSummaryFiltersExpanded = false;
let headerSummaryCollapsed = false;
let mobileFiltersOpen = false;

// Permalinks & page event listeners.
let indexMapHash: DestroyableHandle | null = null;
let indexPopupLinks: DestroyableHandle | null = null;
let popupInteractionsCleanup: (() => void) | null = null;
let pageListeners: AbortController | null = null;

const markerEntities = new WeakMap<IndexMapMarker, MapEntity>();

function getOperatorDropdowns(): OperatorDropdowns {
  return {
    atlas: operatorDropdown,
    osm: osmOperatorDropdown,
    osmWikidata: osmOperatorWikidataDropdown,
  };
}

function createPageFiltersController(): FiltersController {
  return createFiltersController({
    invalidateViewportCache,
    loadDataForViewport: () => {
      void loadDataForViewport();
    },
    loadTopNMatches,
    clearTopNMarkers,
    fetchAndCenterSpecificStop,
    updateHeaderSummary,
    getOperatorDropdowns,
  });
}

export function getFiltersController(): FiltersController {
  if (!filtersController) {
    filtersController = createPageFiltersController();
  }
  return filtersController;
}

function extractPayloadError(payload: unknown): string | null {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const err = (payload as { error?: unknown }).error;
    if (typeof err === 'string' && err) return err;
  }
  return null;
}

/**
 * Invalidate the viewport cache, forcing the next load to fetch fresh data.
 * Call this when filters change or when you need to force a refresh.
 */
export function invalidateViewportCache(): void {
  viewportLoader?.invalidate();
  // Stop details can depend on data refreshed by a filter change. Keep the
  // marker identity, but make the next click fetch current popup data.
  popupController?.invalidate();
}

function stableParamsKey(params: QueryParams, mode: string): string {
  // Zoom is represented by the request policy (`mode` and `limit`), not by
  // its exact number. This lets an uncapped buffered result survive a
  // zoom-in while marker render signatures still update.
  const ignored = new Set(['min_lat', 'max_lat', 'min_lon', 'max_lon', 'offset', 'include_meta']);
  const keys = Object.keys(params)
    .filter((k) => !ignored.has(k))
    .sort();
  const parts = [`mode=${mode}`];
  for (const k of keys) {
    parts.push(`${k}=${String(params[k])}`);
  }
  return parts.join('&');
}

function clearZoomBannerTimeout(): void {
  if (zoomBannerTimeout !== null) {
    clearTimeout(zoomBannerTimeout);
    zoomBannerTimeout = null;
  }
}

function cancelRandomHintTimers(): void {
  if (randomHintShowTimer !== null) {
    clearTimeout(randomHintShowTimer);
    randomHintShowTimer = null;
  }
  if (randomHintHideTimer !== null) {
    clearTimeout(randomHintHideTimer);
    randomHintHideTimer = null;
  }
}

function cancelLayoutFrames(): void {
  if (layoutRaf1 !== null) {
    cancelAnimationFrame(layoutRaf1);
    layoutRaf1 = null;
  }
  if (layoutRaf2 !== null) {
    cancelAnimationFrame(layoutRaf2);
    layoutRaf2 = null;
  }
}

function showZoomBanner(show: boolean, delayMs = 0): void {
  const banner = byId('zoomBannerInfo');
  if (!banner) return;

  clearZoomBannerTimeout();

  if (show) {
    if (!banner.classList.contains('d-none')) return;

    if (delayMs > 0) {
      zoomBannerTimeout = setTimeout(() => {
        banner.classList.remove('d-none');
        zoomBannerTimeout = null;
      }, delayMs);
    } else {
      banner.classList.remove('d-none');
    }
  } else {
    banner.classList.add('d-none');
  }
}

function setZoomBannerText(text: string): void {
  const banner = byId('zoomBannerInfo');
  if (!banner) return;
  banner.textContent = text;
}

function setZoomBannerTransientHidden(reasonKey: string, hidden: boolean): void {
  const banner = byId('zoomBannerInfo');
  if (!banner || !reasonKey) return;

  zoomBannerTransientHiddenReasons[reasonKey] = Boolean(hidden);
  const shouldHide = Object.keys(zoomBannerTransientHiddenReasons).some(
    (k) => zoomBannerTransientHiddenReasons[k],
  );
  banner.classList.toggle('zoom-banner--faded', shouldHide);
}

function setMobileFiltersOpen(open: boolean): void {
  mobileFiltersOpen = Boolean(open);
  mobileFiltersController?.setOpen(mobileFiltersOpen, 'page-state');

  const overlay = document.querySelector<HTMLElement>('.top-filters-overlay');
  const toggle = byId('mobileFiltersToggle');
  const banner = byId('zoomBannerInfo');
  if (!overlay || !toggle) return;

  if (banner) {
    banner.classList.toggle('zoom-banner--filters-open', mobileFiltersOpen);
  }
}

function setHeaderSummaryCollapsed(collapsed: boolean): void {
  headerSummaryCollapsed = Boolean(collapsed);
  headerSummaryController?.setCollapsed(headerSummaryCollapsed, 'page-state');
}

function applyMobileLayoutState(): void {
  if (isMobileViewport()) {
    setMobileFiltersOpen(false);
    setHeaderSummaryCollapsed(true);
    return;
  }

  setMobileFiltersOpen(false);
  setHeaderSummaryCollapsed(false);
}

function syncHeaderSummaryFilterToggle(): void {
  if (!headerSummaryController) return;
  headerSummaryController.syncFilters({
    activeFilterCount: getFiltersController().getActiveFilterCount(),
    expanded: headerSummaryFiltersExpanded,
  });
}

function initializeSharedUiBindings(): void {
  const filters = getFiltersController();

  headerSummaryController = bindHeaderSummary({
    collapsed: headerSummaryCollapsed,
    filtersExpanded: headerSummaryFiltersExpanded,
    getActiveFilterCount: () => filters.getActiveFilterCount(),
    isMobileViewport,
    onCollapsedChange: (collapsed) => {
      headerSummaryCollapsed = collapsed;
      if (!collapsed && isMobileViewport() && mobileFiltersController) {
        mobileFiltersController.setOpen(false, 'summary-opened');
      }
    },
    onFiltersExpandedChange: (expanded) => {
      headerSummaryFiltersExpanded = expanded;
    },
    onClearAll: () => {
      filters.clearAllFilters();
    },
  });

  const overlay = document.querySelector<HTMLElement>('.top-filters-overlay');
  const toggle = byId('mobileFiltersToggle');
  if (overlay && toggle) {
    mobileFiltersController = bindMobileFilters({
      elements: { overlay, toggle },
      isOpen: mobileFiltersOpen,
      closeOnOutsideClick: true,
      closeOnEscape: true,
      onOpenChange: (open) => {
        mobileFiltersOpen = open;
        const banner = byId('zoomBannerInfo');
        if (banner) banner.classList.toggle('zoom-banner--filters-open', open);
        if (open && isMobileViewport() && headerSummaryController) {
          headerSummaryController.setCollapsed(true, 'filters-opened');
        }
      },
    });
  }
}

function appendOsmGroupParams(params: QueryParams, filters: FiltersState): QueryParams {
  if (filters.osmGroups.length === 0) return params;

  const selectedGroupTypes = filters.osmGroups.filter((groupType) => groupType !== 'all');
  if (filters.osmGroups.includes('all')) {
    params.osm_group_types = 'all';
  } else if (selectedGroupTypes.length > 0) {
    params.osm_group_types = selectedGroupTypes.join(',');
  }
  return params;
}

export function restoreOperatorFiltersFromUrl(
  filters: FiltersState = getFiltersController().state,
  dropdowns: OperatorDropdowns = getOperatorDropdowns(),
  search: string = window.location.search,
): void {
  const params = new URLSearchParams(search);
  const mappings: ReadonlyArray<{
    paramKey: string;
    stateKey: 'atlasOperators' | 'osmOperators' | 'osmOperatorWikidata';
    dropdown: OperatorDropdownHandle | null;
  }> = [
    { paramKey: 'atlas_operator', stateKey: 'atlasOperators', dropdown: dropdowns.atlas },
    { paramKey: 'osm_operator', stateKey: 'osmOperators', dropdown: dropdowns.osm },
    {
      paramKey: 'osm_operator_wikidata',
      stateKey: 'osmOperatorWikidata',
      dropdown: dropdowns.osmWikidata,
    },
  ];

  for (const { paramKey, stateKey, dropdown } of mappings) {
    if (!params.has(paramKey)) continue;
    filters[stateKey] = parseCsvParam(params, paramKey);
    dropdown?.setSelection(filters[stateKey]);
  }

  filters.missingOsmOperator = params.get('missing_osm_operator') === 'true';
  const missingOperatorCheckbox = byId<HTMLInputElement>('filterMissingOsmOperator');
  if (missingOperatorCheckbox) missingOperatorCheckbox.checked = filters.missingOsmOperator;
  if (filters.missingOsmOperator) {
    filters.osmOperators = [];
    dropdowns.osm?.setSelection([]);
  }

  filters.missingOsmOperatorWikidata = params.get('missing_osm_operator_wikidata') === 'true';
  const missingWikidataCheckbox = byId<HTMLInputElement>('filterMissingOsmOperatorWikidata');
  if (missingWikidataCheckbox) {
    missingWikidataCheckbox.checked = filters.missingOsmOperatorWikidata;
  }
  if (filters.missingOsmOperatorWikidata) {
    filters.osmOperatorWikidata = [];
    dropdowns.osmWikidata?.setSelection([]);
  }
}

function appendProblemFilterParams(params: QueryParams, filters: FiltersState): QueryParams {
  if (filters.problemTypes.length > 0) params.problem_type = filters.problemTypes.join(',');
  if (filters.problemPriorities.length > 0) params.priority = filters.problemPriorities.join(',');
  return params;
}

export function appendCurrentFilterParams(
  params: QueryParams,
  filters: FiltersState = getFiltersController().state,
  options: AppendFilterParamsOptions = {},
): QueryParams {
  const includeTopN = options.includeTopN === true;
  const includeShowDuplicates = options.includeShowDuplicates === true;

  if (filters.stopType.length > 0) {
    params.stop_filter = filters.stopType.join(',');
  }
  if (filters.matchMethods.length > 0) {
    params.match_method = filters.matchMethods.join(',');
  }
  if (filters.searches.length > 0) {
    params.station_filter = filters.searches.map((entry) => entry.value).join(',');
    params.filter_types = filters.searches.map((entry) => entry.kind).join(',');
    params.route_directions = filters.searches.map((entry) => entry.direction).join(',');
    const variants = routeVariantsParam(filters.searches);
    if (variants) params.route_variants = variants;
  }
  if (filters.transportTypes.length > 0) {
    params.transport_types = filters.transportTypes.join(',');
  }
  if (filters.osmEntityTypes.length > 0) {
    params.osm_entity_types = filters.osmEntityTypes.join(',');
  }
  if (filters.atlasOperators.length > 0) {
    params.atlas_operator = filters.atlasOperators.join(',');
  }
  if (filters.osmOperators.length > 0) {
    params.osm_operator = filters.osmOperators.join(',');
  }
  if (filters.osmOperatorWikidata.length > 0) {
    params.osm_operator_wikidata = filters.osmOperatorWikidata.join(',');
  }
  if (filters.missingOsmOperator) params.missing_osm_operator = 'true';
  if (filters.missingOsmOperatorWikidata) params.missing_osm_operator_wikidata = 'true';

  appendProblemFilterParams(params, filters);

  if (includeTopN && filters.topN) {
    params.top_n = filters.topN;
  }
  if (includeShowDuplicates) {
    params.show_duplicates_only = filters.showDuplicatesOnly ? 'true' : 'false';
  }

  appendOsmGroupParams(params, filters);
  return params;
}

function getEffectiveMapSideVisibility(filters: FiltersState): {
  showAtlas: boolean;
  showOsm: boolean;
} {
  if (filters.showDuplicatesOnly) {
    return { showAtlas: true, showOsm: false };
  }
  return { showAtlas: true, showOsm: true };
}

export function clearTopNMarkers(): void {
  topNRequestSequence += 1;
  if (topNRequest) topNRequest.abort();
  topNRequest = null;
  for (const marker of topNPopupMarkers) {
    popupController?.detach(marker);
  }
  topNPopupMarkers = [];
  topNLayer?.clearLayers();
}

function setTopNMessage(html: string): void {
  const message = byId('topNDistancesMessage');
  if (message) message.innerHTML = html;
}

export function loadTopNMatches(): void {
  clearTopNMarkers();
  setTopNMessage('');

  const filters = getFiltersController().state;
  // updateActiveFilters() keeps topN only while the matched scope is on (All Matched
  // Stops or any matching-rule sub-filter). The overlay sends the same filters as
  // /api/global_stats, so the map shows exactly the matches the summary banner counts.
  if (!filters.topN) return;

  const params = appendCurrentFilterParams(
    { limit: filters.topN },
    filters,
    { includeShowDuplicates: true },
  );

  const requestSequence = ++topNRequestSequence;
  const request = new AbortController();
  topNRequest = request;

  fetchApi('/api/top_matches', params, { signal: request.signal })
    .then(
      (data) => {
        if (requestSequence !== topNRequestSequence || !filters.topN || !map || !topNLayer) return;

        if (data.length === 0) {
          setTopNMessage(
            "<div class='alert alert-warning mt-2'>No matched nodes satisfy these conditions.</div>",
          );
          return;
        }

        const { showAtlas, showOsm } = getEffectiveMapSideVisibility(filters);
        const snapshot = adaptTopMatches(data, { showAtlas, showOsm });
        const layout = layoutEntities(snapshot.entities, {
          map,
          zoom: map.getZoom(),
          sourcePositionsByKey: snapshot.sourcePositionsByKey,
        });
        drawRelationships(snapshot.relationships, topNLayer, layout.displayPositionsByKey, {
          showAtlas,
          showOsm,
          currentZoom: map.getZoom(),
        });
        topNPopupMarkers = renderEntities(snapshot.entities, topNLayer, {
          layout,
          bindPopup: (marker, entity) => {
            attachIndexPopup(marker, { key: entity.key, entity });
          },
        });
        showFocusedStop();
      },
      (error: unknown) => {
        if (requestSequence !== topNRequestSequence || isAbortError(error)) return;
        setTopNMessage("<div class='alert alert-warning mt-2'>Could not load Top N matches.</div>");
      },
    )
    .finally(() => {
      if (topNRequest === request) topNRequest = null;
    });
}

export function getViewportPolicy(
  zoom: number,
  filters: FiltersState = getFiltersController().state,
): ViewportPolicy {
  const zoomPolicy = getViewportZoomPolicy(zoom);
  const isLowZoom = zoomPolicy.isOverview;
  const hasAnyActiveFilter = getActiveFilterCount(filters) > 0;
  const fullUncappedZoom = zoomPolicy.isFullDetail;
  const params: QueryParams = {
    offset: 0,
    include_meta: 1,
  };

  if (zoomPolicy.limit != null) {
    params.limit = zoomPolicy.limit;
  }

  if (isLowZoom && !hasAnyActiveFilter) {
    params.stop_filter = 'atlas_unmatched';
    params.node_type = 'atlas';
  } else {
    appendCurrentFilterParams(params, filters, { includeShowDuplicates: true });
  }

  const mode: ViewportPolicy['mode'] = isLowZoom
    ? hasAnyActiveFilter
      ? 'lowzoom_filtered'
      : 'lowzoom_unmatched_atlas'
    : 'normal';

  return {
    zoom,
    isLowZoom,
    hasAnyActiveFilter,
    fullUncappedZoom,
    shouldShowBanner: !fullUncappedZoom,
    mode,
    params,
    identity: stableParamsKey(params, mode),
  };
}

export function normalizeViewportPayload(
  rawData: ViewportDataResponse | null | undefined,
): NormalizedViewportPayload {
  if (rawData && !Array.isArray(rawData) && Array.isArray(rawData.stops)) {
    return {
      stops: rawData.stops,
      meta: rawData.meta ?? null,
    };
  }
  return {
    stops: Array.isArray(rawData) ? rawData : [],
    meta: null,
  };
}

export function isViewportPayloadCapped(
  rawData: ViewportDataResponse | null | undefined,
  policy: ViewportPolicy,
): boolean {
  const payload = normalizeViewportPayload(rawData);
  if (payload.meta?.has_more) return true;
  const limit = policy.params.limit;
  return Boolean(limit && payload.stops.length >= Number(limit));
}

function prepareZoomBanner(policy: ViewportPolicy): void {
  if (!policy.shouldShowBanner) {
    showZoomBanner(false);
    return;
  }
  if (!policy.hasAnyActiveFilter) {
    setZoomBannerText(
      policy.isLowZoom
        ? `Showing only unmatched ${sourceLabel()} stops. Zoom in to see all.`
        : 'Showing some stops here. Zoom in to see all.',
    );
  }
  showZoomBanner(true, 150);
}

function updateZoomBannerFromPayload(
  policy: ViewportPolicy,
  stops: readonly ViewportStopRow[],
  capped: boolean,
): void {
  if (!policy.shouldShowBanner) {
    showZoomBanner(false);
    return;
  }

  if (policy.hasAnyActiveFilter) {
    const resultCount = stops.length;
    const count = formatCount(resultCount);
    const one = resultCount === 1;

    setZoomBannerText(
      capped
        ? `Showing ${count} filtered stop${one ? '' : 's'}. Zoom in to see all.`
        : `${count}${one ? ' stop matches' : ' stops match'} the filters.`,
    );
    showZoomBanner(true);
    return;
  }

  if (!policy.isLowZoom && !capped) {
    showZoomBanner(false);
  }
}

function getViewportVisibility(
  policy: ViewportPolicy,
  filters: FiltersState,
): { showAtlas: boolean; showOsm: boolean } {
  if (policy.isLowZoom && !policy.hasAnyActiveFilter) {
    return { showAtlas: true, showOsm: false };
  }
  return getEffectiveMapSideVisibility(filters);
}

function popupContentForMarker(
  payload: StopPopupResponse | StopData,
  markerData: MapEntity,
): string {
  const enriched: StopData =
    'stop' in payload && payload.stop ? payload.stop : (payload as StopData);
  const viewType: 'atlas' | 'osm' = markerData.entityType === 'osm' ? 'osm' : 'atlas';
  if (enriched.stop_type === 'atlas_unmatched') {
    return viewType === 'atlas'
      ? generateSingleAtlasBubbleHtml(enriched, true, INDEX_POPUP_OPTIONS)
      : generateSingleOsmBubbleHtml(enriched, true, INDEX_POPUP_OPTIONS);
  }
  return generatePopupHtml(enriched, viewType, INDEX_POPUP_OPTIONS);
}

function attachIndexPopup(
  marker: IndexMapMarker,
  descriptor: { key: string; entity: MapEntity },
): void {
  const markerData = descriptor.entity;
  markerEntities.set(marker, markerData);

  if (!markerData.popupRef || !popupController) return;
  popupController.attach(marker, {
    key: descriptor.key,
    errorContent: '<div class="p-2 text-danger">Unable to load stop details. Click to retry.</div>',
    // The server builds the whole popup, an OSM element's every ATLAS match
    // included, so its content never depends on the zoom or the loaded data.
    load: (request) => {
      const latest = markerEntities.get(marker) ?? markerData;
      return fetchApi(
        '/api/stop_popup',
        {
          stop_id: latest.popupRef?.id,
          view_type: latest.entityType,
        },
        { signal: request.signal },
      );
    },
    render: (payload) => {
      const latest = markerEntities.get(marker) ?? markerData;
      return popupContentForMarker(payload, latest);
    },
    createPopup: (content) => createPopupWithOptions(content),
    onError: (error) => {
      console.error('Failed to load stop popup:', error);
    },
  });
}

function createIndexPopupController(): MapPopupControllerInstance<
  StopPopupResponse,
  string,
  L.Popup | L.Content,
  IndexMapMarker
> {
  return createMapPopupController<
    StopPopupResponse,
    string,
    L.Popup | L.Content,
    IndexMapMarker
  >({
    cache: 'payload',
  });
}

function createIndexMarkerRegistry(
  layerGroup: L.LayerGroup,
): MapLayerRegistryInstance<EntityRenderDescriptor, IndexMapMarker, RenderViewportContext> {
  return createMapLayerRegistry<EntityRenderDescriptor, IndexMapMarker, RenderViewportContext>({
    layerGroup,
    create: (descriptor) => {
      const marker = createEntityMarker(descriptor);
      attachIndexPopup(marker, descriptor);
      return marker;
    },
    update: (marker, descriptor) => {
      marker.setLatLng([descriptor.displayPosition[0], descriptor.displayPosition[1]]);
      attachIndexPopup(marker, descriptor);
    },
    onRemove: (marker, _descriptor, removal) => {
      if (!popupController) return;
      if (removal.reason === 'replace' && removal.replacementLayer) {
        void popupController.transfer(marker, removal.replacementLayer);
      } else {
        popupController.detach(marker);
      }
    },
  });
}

export function renderIndexViewport(
  rawData: ViewportDataResponse,
  context: RenderViewportContext,
): void {
  const filters = getFiltersController().state;
  if (filters.topN || !map || !markerRegistry || !linesLayer) return;

  const policy = getViewportPolicy(context.zoom, filters);
  const payload = normalizeViewportPayload(rawData);
  const capped = isViewportPayloadCapped(rawData, policy);
  const visibility = getViewportVisibility(policy, filters);

  updateZoomBannerFromPayload(policy, payload.stops, capped);

  const snapshot = adaptStops(payload.stops, {
    showAtlas: visibility.showAtlas,
    showOsm: visibility.showOsm,
  });
  const layout = layoutEntities(snapshot.entities, {
    map,
    zoom: context.zoom,
    sourcePositionsByKey: snapshot.sourcePositionsByKey,
  });
  markerRegistry.reconcile(layout.descriptors, {
    zoom: context.zoom,
    cacheHit: context.cacheHit,
    reason: context.reason,
  });

  clearLines(linesLayer);
  drawRelationships(snapshot.relationships, linesLayer, layout.displayPositionsByKey, {
    showAtlas: visibility.showAtlas,
    showOsm: visibility.showOsm,
    minZoom: AppConstants.MAP.ZOOM_LINE_THRESHOLD,
    currentZoom: context.zoom,
    isContext: false,
  });
  showFocusedStop();
}

function createIndexViewportLoader(
  leafletMap: L.Map,
): MapViewportLoaderInstance<ViewportDataResponse> {
  return createMapViewportLoader<ViewportDataResponse>({
    map: leafletMap,
    events: ['moveend', 'zoomend'],
    debounceMs: AppConstants.DATA_LOADING.VIEW_DEBOUNCE_MS,
    buildRequestBounds: (context) => {
      const policy = getViewportPolicy(context.zoom);
      return context.bounds.pad(policy.isLowZoom ? 0.5 : 0.35);
    },
    getRequestIdentity: (context) => getViewportPolicy(context.zoom).identity,
    shouldReuse: (cacheEntry, context) => {
      const cachedPolicy = getViewportPolicy(cacheEntry.zoom);
      const sameZoom = cacheEntry.zoom === context.zoom;
      const safeZoomIn =
        context.zoom > cacheEntry.zoom && !isViewportPayloadCapped(cacheEntry.data, cachedPolicy);
      if (!sameZoom && !safeZoomIn) return false;

      try {
        return cacheEntry.requestBounds.contains(context.bounds.pad(-0.05));
      } catch {
        return false;
      }
    },
    shouldLoad: () => !getFiltersController().state.topN,
    load: (context) => {
      const policy = getViewportPolicy(context.zoom);
      const params: QueryParams = {
        ...policy.params,
        min_lat: context.requestBounds.getSouth(),
        max_lat: context.requestBounds.getNorth(),
        min_lon: context.requestBounds.getWest(),
        max_lon: context.requestBounds.getEast(),
      };
      prepareZoomBanner(policy);
      return fetchApi('/api/data', params, { signal: context.signal });
    },
    onData: renderIndexViewport,
    onError: (error) => {
      console.error('Failed to refresh /api/data:', error);
      setZoomBannerText('⚠️ Could not load stops. Showing the previous view.');
      showZoomBanner(true);
    },
  });
}

export function loadDataForViewport(
  options?: ReloadOptions | boolean,
): Promise<ViewportLoadResult<ViewportDataResponse> | { status: 'not-ready' | 'top-n' }> {
  if (!viewportLoader || !markerRegistry || !map) {
    return Promise.resolve({ status: 'not-ready' });
  }

  if (getFiltersController().state.topN) {
    viewportLoader.invalidate();
    markerRegistry.clear('top-n-mode');
    clearLines(linesLayer);
    showZoomBanner(false);
    return Promise.resolve({ status: 'top-n' });
  }

  clearTopNMarkers();
  prepareZoomBanner(getViewportPolicy(map.getZoom()));
  return viewportLoader.reload(options ?? { reason: 'page-request' });
}

// The marker the map draws for an entity key, in the viewport or the Top N overlay.
function findMapMarker(key: string): IndexMapMarker | null {
  const marker = markerRegistry?.has(key) ? markerRegistry.get(key) : null;
  if (marker) return marker;
  return topNPopupMarkers.find((candidate) => markerEntities.get(candidate)?.key === key) ?? null;
}

function removeFocusedStop(): void {
  if (focusedStop?.layer && map) {
    map.removeLayer(focusedStop.layer);
  }
  focusedStop = null;
}

// Shows the stop opened by search, a link or Random stop on the marker the map
// draws for it, so the stop has one marker and its match line starts there.
// Only while the map draws none (filters can leave the stop out) does the stop
// get a marker of its own, which goes as soon as the map draws one.
function showFocusedStop(): void {
  const focus = focusedStop;
  if (!focus || !map) return;

  const marker = findMapMarker(focus.entity.key);
  if (marker) {
    const popupOpen = focus.layer
      ? focus.layer
          .getLayers()
          .some((layer) => typeof layer.isPopupOpen === 'function' && layer.isPopupOpen())
      : focus.openPopup;
    removeFocusedStop();
    if (popupOpen && popupController?.has(marker)) {
      void popupController.open(marker);
    }
    return;
  }

  if (focus.layer) return;
  focus.layer = getLeaflet().layerGroup().addTo(map);
  const created = renderEntities([focus.entity], focus.layer, {
    bindPopup: (layer) => {
      layer.bindPopup(focus.popup);
    },
    map,
    zoom: map.getZoom(),
  });
  const firstMarker = created[0];
  if (focus.openPopup && firstMarker) firstMarker.openPopup();
}

export function centerMapAndOpenPopup(
  stopData: StopData | null | undefined,
  centerLat: number | undefined,
  centerLon: number | undefined,
  popupViewType: 'atlas' | 'osm',
  zoomLevel = 17,
  shouldOpenPopup = true,
): void {
  if (stopData && centerLat !== undefined && centerLon !== undefined && map) {
    // Pause loader-owned map events while changing the view, then perform
    // one explicit reload for the final viewport.
    const resumeViewport = viewportLoader ? viewportLoader.pause() : () => {};
    map.setView([centerLat, centerLon], zoomLevel, { animate: false });
    // The popup opens above its stop, so show the stop two thirds down the map
    // instead of in the middle, where the popup would reach the top.
    if (shouldOpenPopup) {
      map.panBy([0, -Math.round(map.getSize().y / 6)], { animate: false });
    }
    resumeViewport();

    const popupHtml = generatePopupHtml(stopData, popupViewType, INDEX_POPUP_OPTIONS);
    const popup = createPopupWithOptions(popupHtml).setLatLng([centerLat, centerLon]);

    const entity = stopEntity(popupViewType, stopData, {
      position: [centerLat, centerLon],
      emphasis: 'focused',
    });

    removeFocusedStop();
    const focus: FocusedStopState | null = entity
      ? { entity, popup, openPopup: shouldOpenPopup, layer: null }
      : null;
    focusedStop = focus;

    // The stop is shown once the new view has loaded: renderIndexViewport
    // calls showFocusedStop, and this call covers loads that draw nothing.
    const showAfterLoad = (): void => {
      if (focus && focusedStop === focus) showFocusedStop();
    };
    void loadDataForViewport().then(showAfterLoad, showAfterLoad);
  } else if (!stopData || centerLat === undefined || centerLon === undefined) {
    notify('This stop has no coordinates to show on the map.');
  }
}

export function focusOnRandomFilteredStop(): void {
  const params = appendCurrentFilterParams({}, getFiltersController().state, {
    includeTopN: true,
    includeShowDuplicates: true,
  });

  fetchApi('/api/random_stop', params).then(
    (data) => {
      const payloadError = extractPayloadError(data);
      if (payloadError) {
        notify(payloadError);
        return;
      }
      centerMapAndOpenPopup(data.stop, data.center_lat, data.center_lon, data.popup_view_type);
    },
    (error: unknown) => {
      // The server explains a 404 ("No stop found for the current filters.") and a 429.
      notify(buildErrorMessage(error, 'Could not pick a random stop. Try again.'));
    },
  );
}

export function fetchAndCenterSpecificStop(
  identifier: string,
  identifierType: SearchFilterKind,
): Promise<FocusedStopResponse> {
  let backendIdentifierType: string;
  let typeName: string;

  switch (identifierType) {
    case 'atlas':
      backendIdentifierType = 'sloid';
      typeName = `${sourceLabel()} ${sourceIdLabel()}`;
      break;
    case 'osm':
      backendIdentifierType = 'osm_node_id';
      typeName = 'OSM node';
      break;
    case 'station':
      backendIdentifierType = 'station';
      typeName = 'UIC station';
      break;
    case 'route':
      backendIdentifierType = 'route';
      typeName = 'route';
      break;
    default:
      return Promise.reject('Invalid identifier type.');
  }

  return fetchApi('/api/stop_by_id', {
    identifier,
    identifier_type: backendIdentifierType,
  }).then(
    (data) => {
      if (extractPayloadError(data)) {
        return Promise.reject(`No ${typeName} found matching: ${identifier}`);
      }
      // Use a slightly less zoomed-in level for specific searches compared to random.
      const openPopup = !(identifierType === 'station' || identifierType === 'route');
      const zoomLevel = identifierType === 'route' ? 14 : 16;
      centerMapAndOpenPopup(
        data.stop,
        data.center_lat,
        data.center_lon,
        data.popup_view_type,
        zoomLevel,
        openPopup,
      );
      return data;
    },
    () => Promise.reject(`No ${typeName} found matching: ${identifier}`),
  );
}

// ==========================================
// Permalinks
// ==========================================
// The view is kept in #map=<zoom>/<lat>/<lon> and the stop whose popup is open
// in ?sloid=<sloid> or ?osm=node|way/<id> (frontend/src/shared/permalinks.ts).

// Reads ?sloid= / ?osm= into the identifier /api/stop_by_id expects. OSM ways
// are stored as "way_<id>" and nodes as the bare number.
export function parseStopPermalink(search: string): StopPermalinkTarget | null {
  const params = new URLSearchParams(search);
  const sloid = (params.get('sloid') ?? '').trim();
  if (sloid) return { type: 'atlas', identifier: sloid };

  const rawOsm = (params.get('osm') ?? '').trim();
  if (!/^(?:node|way)\/\d+$/.test(rawOsm)) return null;
  const storedId = toStoredOsmId(rawOsm);
  return storedId ? { type: 'osm', identifier: storedId } : null;
}

// The inverse is stopParams, shared with the route maps' links.
function stopParamsFromButton(
  button: HTMLElement | null,
): { sloid: string } | { osm: string } | null {
  if (!button) return null;
  return stopParams(
    button.getAttribute('data-permalink-type') ?? '',
    button.getAttribute('data-permalink-ref'),
  );
}

// Sets (or, with null, removes) the stop parameter, keeping the others.
export function replaceIndexStop(
  params: { sloid: string } | { osm: string } | null,
): void {
  replaceUrl({
    search: buildSearch(window.location.search, INDEX_STOP_KEYS, encodeParams(params)),
  });
}

function bindCopyMapLink(signal: AbortSignal): void {
  const button = byId('copyMapLink');
  if (!button) return;
  button.addEventListener(
    'click',
    () => {
      if (!map) return;
      void copyLink(button, pageUrl(window.location.search, currentMapHash(map)));
    },
    { signal },
  );
}

function handleIndexMapClick(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null;
  const button = target?.closest<HTMLElement>('.popup-copy-link') ?? null;
  const params = stopParamsFromButton(button);
  if (!button || !params || !map) return;
  const search = buildSearch(window.location.search, INDEX_STOP_KEYS, encodeParams(params));
  void copyLink(button, pageUrl(search, currentMapHash(map)));
}

// Opens the stop named in the query string. Called once per page load; the
// stop's own view wins over a #map= hash. When the stop cannot be opened the
// map keeps the hash or default view and the stop parameter is dropped.
export function openStopFromUrl(): Promise<boolean> {
  const params = new URLSearchParams(window.location.search);
  const linkedKey = params.has('sloid') ? 'sloid' : params.has('osm') ? 'osm' : null;
  if (!linkedKey) return Promise.resolve(false);

  const stop = parseStopPermalink(window.location.search);
  const request = stop
    ? fetchAndCenterSpecificStop(stop.identifier, stop.type)
    : Promise.reject(new Error('Invalid stop link.'));
  return request.then(
    () => true,
    () => {
      replaceIndexStop(null);
      showTemporaryMessage(
        `Could not open the linked stop (${escapeHtml(`${linkedKey}=${params.get(linkedKey) ?? ''}`)}).`,
        'warning',
        6000,
      );
      return false;
    },
  );
}

// Opens the route variants named by ?gtfs_variant= / ?osm_variant=, the
// routes page's keys: a route filter narrowed to them. Without a #map= hash or
// a stop link, the map fits their stops.
export function openRouteVariantsFromUrl(): Promise<boolean> {
  const params = new URLSearchParams(window.location.search);
  const gtfs = (params.get('gtfs_variant') ?? '').trim();
  const osm = (params.get('osm_variant') ?? '').trim();
  if (!gtfs && !osm) return Promise.resolve(false);
  if (!hasCapability('routes')) return Promise.resolve(false);

  const filters = getFiltersController();
  const fitView = !parseMapHash(window.location.hash) && !parseStopPermalink(window.location.search);
  return filters.fetchRouteVariants({ gtfs_variant: gtfs, osm_variant: osm }).then(
    (data) => {
      filters.addRouteVariantFilter(data);
      if (fitView && data.bounds && map) {
        map.fitBounds(data.bounds, { padding: [40, 40], maxZoom: 17 });
      }
      return true;
    },
    () => {
      filters.syncRouteVariantUrl(); // no narrowed route filter: drops the parameters
      showTemporaryMessage(
        `Could not open the linked route variant (${escapeHtml(gtfs || osm)}): a newer import may have changed it.`,
        'warning',
        6000,
      );
      return false;
    },
  );
}

function bindIndexPermalinks(leafletMap: L.Map): void {
  indexMapHash = bindMapHash(leafletMap);
  indexPopupLinks = trackPopups(leafletMap, INDEX_STOP_KEYS, (popup) =>
    encodeParams(stopParamsFromButton(popupCopyButton(popup))),
  );
  leafletMap.getContainer()?.addEventListener('click', handleIndexMapClick);
}

function unbindIndexPermalinks(): void {
  indexMapHash?.destroy();
  indexPopupLinks?.destroy();
  indexMapHash = null;
  indexPopupLinks = null;
  map?.getContainer()?.removeEventListener('click', handleIndexMapClick);
  cancelCopyFeedback();
}

export function updateHeaderSummary(): void {
  const summaryContainer = byId('headerSummaryInfo');
  const statsContainer = byId('headerSummaryStats');
  if (!summaryContainer || !statsContainer) return;

  syncHeaderSummaryFilterToggle();

  const params = appendCurrentFilterParams({}, getFiltersController().state, {
    includeTopN: true,
    includeShowDuplicates: true,
  });

  const mySeq = ++currentGlobalStatsSeq;
  if (currentGlobalStatsRequest) currentGlobalStatsRequest.abort();
  const request = new AbortController();
  currentGlobalStatsRequest = request;

  fetchApi('/api/global_stats', params, { signal: request.signal })
    .then(
      (data) => {
        if (mySeq !== currentGlobalStatsSeq) return;

        const payloadError = extractPayloadError(data);
        if (payloadError) {
          statsContainer.innerHTML = '<div><small>Error loading summary.</small></div>';
          console.error('Error loading global stats:', payloadError);
          return;
        }

        let summaryHtml = '';
        const totalOSM = data.total_osm_stops || data.total_osm_nodes || 0;
        const matchedOSM = data.matched_osm_stops || data.matched_osm_nodes || 0;
        const totalATLAS = data.total_atlas_stops || 0;
        const matchedATLAS = data.matched_atlas_stops || 0;

        const osmPercentage = totalOSM > 0 ? ((matchedOSM / totalOSM) * 100).toFixed(1) : '0';
        const atlasPercentage =
          totalATLAS > 0 ? ((matchedATLAS / totalATLAS) * 100).toFixed(1) : '0';

        if (totalOSM > 0) {
          summaryHtml += `<div class="header-summary__stat"><img class="header-summary__stat-icon" src="/static/osm.svg" alt="OSM icon">${formatCount(totalOSM)} OSM stops, <span class="header-summary__rate header-summary__rate--success">${osmPercentage}% matched</span></div>`;
        }
        if (totalATLAS > 0) {
          summaryHtml += `<div class="header-summary__stat"><img class="header-summary__stat-icon" src="/static/atlas.svg" alt="ATLAS icon">${formatCount(totalATLAS)} ${sourceLabelHtml()} stops, <span class="header-summary__rate header-summary__rate--primary">${atlasPercentage}% matched</span></div>`;
        }

        if (!summaryHtml) {
          summaryHtml = '<div><small>No data matching current filters.</small></div>';
        }

        statsContainer.innerHTML = summaryHtml;
        syncHeaderSummaryFilterToggle();
      },
      (error: unknown) => {
        if (mySeq !== currentGlobalStatsSeq || isAbortError(error)) return;
        statsContainer.innerHTML = '<div><small>Failed to load summary.</small></div>';
        console.error('Failed to fetch global stats from server.');
        syncHeaderSummaryFilterToggle();
      },
    )
    .finally(() => {
      if (currentGlobalStatsRequest === request) currentGlobalStatsRequest = null;
    });
}

// Create the Index map from one explicit configuration. MapCore owns map,
// controls, base layers, path renderer, popup-line handlers, and cleanup.
export function initMap(options: InitMapOptions = {}): void {
  if (options.filtersController) {
    filtersController = options.filtersController;
  } else if (!filtersController) {
    filtersController = createPageFiltersController();
  }

  const leaflet = getLeaflet();
  markersLayer = leaflet.layerGroup();
  linesLayer = leaflet.layerGroup();
  topNLayer = leaflet.layerGroup();

  indexMapCore = createMapCore({
    container: 'map',
    view: initialMapView({
      center: AppConstants.MAP.DEFAULT_CENTER,
      zoom: AppConstants.MAP.DEFAULT_ZOOM,
    }),
    mapOptions: {
      closePopupOnClick: false,
      minZoom: AppConstants.MAP.MIN_ZOOM,
      maxZoom: AppConstants.MAP.MAX_ZOOM,
      maxBounds: AppConstants.MAP.MAX_BOUNDS,
      maxBoundsViscosity: AppConstants.MAP.MAX_BOUNDS_VISCOSITY,
      zoomControl: false,
    },
    layerGroups: {
      markers: { layer: markersLayer, controlLabel: 'Markers' },
      lines: { layer: linesLayer, controlLabel: 'Connection Lines' },
      topN: { layer: topNLayer },
    },
    controls: {
      zoom: { position: 'bottomleft' },
      layers: { position: 'bottomleft' },
    },
    defaultBaseLayer: 'OpenStreetMap',
    popupBehavior: true,
    invalidateOnResize: true,
  });

  map = indexMapCore.map;
  legendControl = addMapLegend(map, { sourceLabel: sourceLabel() });
  popupController = createIndexPopupController();
  markerRegistry = createIndexMarkerRegistry(markersLayer);
  viewportLoader = createIndexViewportLoader(map);
  bindIndexPermalinks(map);
}

export function destroyIndexPage(): void {
  // First, so popups closed below do not strip ?sloid=/?osm= from the
  // history entry that Back returns to.
  unbindIndexPermalinks();

  pageListeners?.abort();
  pageListeners = null;

  clearZoomBannerTimeout();
  cancelRandomHintTimers();
  cancelLayoutFrames();
  setZoomBannerTransientHidden('random-hint', false);
  zoomBannerTransientHiddenReasons = Object.create(null) as Record<string, boolean>;

  popupInteractionsCleanup?.();
  popupInteractionsCleanup = null;

  currentGlobalStatsSeq += 1;
  if (currentGlobalStatsRequest) {
    currentGlobalStatsRequest.abort();
    currentGlobalStatsRequest = null;
  }

  viewportLoader?.destroy();
  viewportLoader = null;

  clearTopNMarkers();

  markerRegistry?.destroy();
  markerRegistry = null;

  popupController?.destroy();
  popupController = null;

  headerSummaryController?.destroy();
  headerSummaryController = null;

  mobileFiltersController?.destroy();
  mobileFiltersController = null;

  operatorDropdown?.destroy();
  operatorDropdown = null;
  osmOperatorDropdown?.destroy();
  osmOperatorDropdown = null;
  osmOperatorWikidataDropdown?.destroy();
  osmOperatorWikidataDropdown = null;

  filtersController?.destroy();
  filtersController = null;

  removeFocusedStop();

  if (legendControl && typeof legendControl.remove === 'function') {
    legendControl.remove();
  }
  legendControl = null;

  indexMapCore?.destroy();
  indexMapCore = null;
  map = null;
  markersLayer = null;
  linesLayer = null;
  topNLayer = null;
}

export function initIndexMapPage(): IndexMapPageHandle {
  destroyIndexPage();

  const filters = getFiltersController();
  initMap({ filtersController: filters });

  pageListeners = new AbortController();
  const { signal } = pageListeners;

  popupInteractionsCleanup = bindPopupInteractions(document, {
    onFilterRoute: (routeId, directions) => {
      filters.filterByRoute(routeId, directions);
    },
    onAddFilter: (value, filterType) => {
      if (isSearchFilterKind(filterType)) {
        filters.addCustomFilter(value, filterType);
      }
    },
  });

  initializeSharedUiBindings();
  applyMobileLayoutState();

  window.addEventListener('resize', applyMobileLayoutState, { signal });
  window.addEventListener(
    'load',
    () => {
      map?.invalidateSize();
    },
    { signal },
  );

  const randomStopBtn = byId('randomStopBtn');
  const randomStopHint = byId('randomStopHint');
  if (randomStopBtn) {
    randomStopBtn.addEventListener(
      'click',
      () => {
        focusOnRandomFilteredStop();
      },
      { signal },
    );

    if (randomStopHint) {
      const showRandomStopHint = (): void => {
        if (randomHintHideTimer !== null) {
          clearTimeout(randomHintHideTimer);
          randomHintHideTimer = null;
        }
        if (!randomStopHint.classList.contains('d-none')) return;
        randomHintShowTimer = setTimeout(() => {
          randomStopHint.classList.remove('d-none');
          setZoomBannerTransientHidden('random-hint', true);
          randomHintShowTimer = null;
        }, 70);
      };

      const hideRandomStopHint = (): void => {
        if (randomHintShowTimer !== null) {
          clearTimeout(randomHintShowTimer);
          randomHintShowTimer = null;
        }
        randomHintHideTimer = setTimeout(() => {
          randomStopHint.classList.add('d-none');
          setZoomBannerTransientHidden('random-hint', false);
          randomHintHideTimer = null;
        }, 120);
      };

      randomStopBtn.addEventListener('mouseenter', showRandomStopHint, { signal });
      randomStopBtn.addEventListener('mouseleave', hideRandomStopHint, { signal });
      randomStopBtn.addEventListener('focus', showRandomStopHint, { signal });
      randomStopBtn.addEventListener('blur', hideRandomStopHint, { signal });
      randomStopBtn.addEventListener('click', hideRandomStopHint, { signal });
    }
  }

  // Hide zoom banner while desktop filter popups are open to avoid overlap.
  const topFiltersOverlay = document.querySelector<HTMLElement>('.top-filters-overlay');
  if (topFiltersOverlay) {
    let dropdownCounter = 0;
    topFiltersOverlay.addEventListener(
      'shown.bs.dropdown',
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const dropdown = target?.closest<HTMLElement>('.dropdown');
        if (!dropdown) return;
        const toggle = dropdown.querySelector<HTMLElement>('.dropdown-toggle');
        const id = toggle?.id || `dropdown-${++dropdownCounter}`;
        dropdown.dataset.dropdownInstanceId = id;
        setZoomBannerTransientHidden(`filters-dropdown-${id}`, true);
      },
      { signal },
    );
    topFiltersOverlay.addEventListener(
      'hidden.bs.dropdown',
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const dropdown = target?.closest<HTMLElement>('.dropdown');
        if (!dropdown) return;
        const id = dropdown.dataset.dropdownInstanceId || 'unknown';
        setZoomBannerTransientHidden(`filters-dropdown-${id}`, false);
      },
      { signal },
    );
  }

  // Fix race condition: flexbox layout may not be fully computed when Leaflet initializes
  // on first page visit (cold cache). Double rAF ensures we wait for layout + paint phases.
  layoutRaf1 = requestAnimationFrame(() => {
    layoutRaf1 = null;
    layoutRaf2 = requestAnimationFrame(() => {
      layoutRaf2 = null;
      map?.invalidateSize();
    });
  });

  filters.initEventHandlers();

  operatorDropdown = new OperatorDropdown('#atlasOperatorFilter', {
    placeholder: 'Select operators...',
    multiple: true,
    onSelectionChange: (selectedOperators) => {
      filters.state.atlasOperators = selectedOperators;
      filters.updateActiveFilters();
      updateHeaderSummary();
    },
  });

  osmOperatorDropdown = new OperatorDropdown('#osmOperatorFilter', {
    apiUrl: '/api/osm_operators',
    placeholder: 'Select OSM stop operators...',
    multiple: true,
    onSelectionChange: (selectedOperators) => {
      filters.state.osmOperators = selectedOperators;
      if (selectedOperators.length > 0) {
        const box = byId<HTMLInputElement>('filterMissingOsmOperator');
        if (box) box.checked = false;
      }
      filters.updateActiveFilters();
      updateHeaderSummary();
    },
  });

  osmOperatorWikidataDropdown = new OperatorDropdown('#osmOperatorWikidataFilter', {
    apiUrl: '/api/osm_operator_wikidata',
    placeholder: 'Select Wikidata values...',
    multiple: true,
    onSelectionChange: (selectedOperators) => {
      filters.state.osmOperatorWikidata = selectedOperators;
      if (selectedOperators.length > 0) {
        const box = byId<HTMLInputElement>('filterMissingOsmOperatorWikidata');
        if (box) box.checked = false;
      }
      filters.updateActiveFilters();
      updateHeaderSummary();
    },
  });

  restoreOperatorFiltersFromUrl(filters.state, getOperatorDropdowns());
  filters.restoreFiltersFromUrl();

  filters.updateActiveFilters();
  filters.enableFilterUrlSync();
  updateHeaderSummary();
  bindCopyMapLink(signal);
  void openStopFromUrl();
  void openRouteVariantsFromUrl();

  return {
    filters,
    destroy: destroyIndexPage,
  };
}

export const IndexMapPage = Object.freeze({
  init: initMap,
  getViewportPolicy,
  normalizeViewportPayload,
  isViewportPayloadCapped,
  renderIndexViewport,
  destroy: destroyIndexPage,
});
