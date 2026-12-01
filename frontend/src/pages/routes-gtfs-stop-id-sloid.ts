/**
 * GTFS stop_id <-> ATLAS SLOID interactive map page controller.
 */
import type L from 'leaflet';
import type {
  GtfsSloidMapAtlasStop,
  GtfsSloidMapGtfsStop,
  GtfsSloidMapMatch,
  GtfsSloidMapResponse,
  GtfsSloidPopupResponse,
  GtfsSloidSearchResponse,
  GtfsSloidSummaryResponse,
} from '../../types/api';
import { buildRemovableChip } from '../components/filter-chip-utils';
import { bindHeaderSummary } from '../components/header-summary';
import { drawRelationships } from '../components/line-renderer';
import { createMapCore } from '../components/map-core';
import { gtfs as adaptGtfs } from '../components/map-entity-adapters';
import {
  createMapLayerRegistry,
  type LayerRemovalDetails,
  type MapLayerRegistryInstance,
} from '../components/map-layer-registry';
import {
  createMapPopupController,
  type MapPopupBindingOptions,
  type PopupMarker,
} from '../components/map-popup-controller';
import {
  createEntityMarker,
  createPopupWithOptions,
  layoutEntities,
  type EntityRenderDescriptor,
} from '../components/map-renderer';
import {
  finitePosition,
  getViewportZoomPolicy,
  type ViewportZoomPolicy,
} from '../components/map-shared';
import {
  createMapViewportLoader,
  type ViewportLoadResult,
  type ViewportRequestContext,
} from '../components/map-viewport-loader';
import {
  bindPopupInteractions,
  generateGtfsStopIdSloidPopupHtml,
} from '../components/popup-renderer';
import { fetchApi } from '../shared/api';
import { AppConstants } from '../shared/constants';
import { byId, element } from '../shared/dom';
import {
  bindMapHash,
  buildSearch,
  cancelCopyFeedback,
  copyLink,
  currentMapHash,
  encodeParams,
  initialMapView,
  pageUrl,
  popupCopyButton,
  replaceUrl,
  trackPopups,
} from '../shared/permalinks';
import {
  fetchJson,
  HttpError,
  isAbortError,
  isMobileViewport,
  sourceLabel,
  type QueryParamPrimitive,
  type QueryParams,
} from '../shared/utils';

export type FilterValue = string | string[];
export type FilterState = Record<string, FilterValue>;
export type FilterInput = Record<
  string,
  QueryParamPrimitive | readonly QueryParamPrimitive[]
>;

export type SearchKind = 'sloid' | 'uic' | 'gtfs_stop_id';

export interface GtfsSearchTarget {
  entity_type: 'gtfs' | 'atlas';
  identifier: string;
  lat: number | null;
  lon: number | null;
}

export interface IdentifierSearchState {
  kind: SearchKind;
  value: string;
  targets: GtfsSearchTarget[];
}

export interface RoutesGtfsConfig {
  summaryUrl?: string;
  mapUrl?: string;
  searchUrl?: string;
  popupUrl?: string;
  initialFilters?: FilterInput;
}

export type FilterUpdateResult =
  | { status: 'unchanged' }
  | ViewportLoadResult<GtfsSloidMapResponse>;

export type IdentifierSearchResult =
  | { status: 'invalid'; error: string }
  | { status: 'stale' }
  | { status: 'found'; search: IdentifierSearchState | null }
  | { status: 'error'; error: unknown };

export type LinkedStopResult =
  | { status: 'none' }
  | { status: 'stale' }
  | { status: 'opened' }
  | { status: 'missing' };

export interface RoutesGtfsMapController {
  setFilters(filters: FilterInput): Promise<FilterUpdateResult>;
  clearFilters(): Promise<FilterUpdateResult>;
  clearAllFilters(): Promise<FilterUpdateResult>;
  getFilters(): FilterState;
  getFilterCacheKey(): string;
  getActiveFilterCount(): number;
  search(rawValue?: string | null): Promise<IdentifierSearchResult>;
  clearSearch(): Promise<FilterUpdateResult>;
  getSearch(): IdentifierSearchState | null;
  reload(): Promise<ViewportLoadResult<GtfsSloidMapResponse>>;
  openLinkedStop(): Promise<LinkedStopResult>;
  destroy(): void;
}

type StopMarker = L.Marker | L.CircleMarker;
type MarkerRegistry = MapLayerRegistryInstance<
  EntityRenderDescriptor,
  StopMarker,
  ViewportRequestContext
>;

interface GtfsViewportPolicy extends ViewportZoomPolicy {
  requestLimit: string;
  identity: string;
}

interface NormalizedMapPayload {
  atlasStops: GtfsSloidMapAtlasStop[];
  gtfsStops: GtfsSloidMapGtfsStop[];
  matches: GtfsSloidMapMatch[];
  meta: Partial<GtfsSloidMapResponse['meta']>;
}

type ParsedIdentifierSearch =
  | { kind: SearchKind; value: string; error?: undefined }
  | { error: string; kind?: undefined; value?: undefined };

const RESERVED_FILTER_KEYS: ReadonlySet<string> = new Set([
  'min_lat',
  'min_lon',
  'max_lat',
  'max_lon',
  'zoom',
  'limit',
  'include_matches',
  'search_kind',
  'search_value',
]);

const SEARCH_KIND_LABELS: Readonly<Record<SearchKind, string>> = Object.freeze({
  sloid: 'SLOID',
  uic: 'UIC',
  gtfs_stop_id: 'GTFS stop_id',
});

const FILTER_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  matched: 'Matched',
  gtfs_unmatched: 'GTFS unmatched',
  atlas_unmatched: 'ATLAS unmatched',
});

// Permalinks: the view is kept in #map=<zoom>/<lat>/<lon> and the stop whose
// popup is open in ?sloid= or ?gtfs_stop_id=.
const STOP_KEYS = ['sloid', 'gtfs_stop_id'] as const;

function parseConfig(): RoutesGtfsConfig {
  const configElement = byId('routesGtfsStopIdSloidConfig');
  if (!configElement?.textContent) return {};

  try {
    return JSON.parse(configElement.textContent) as RoutesGtfsConfig;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid routesGtfsStopIdSloidConfig: ${message}`);
  }
}

function normalizeFilterState(input: FilterInput | null | undefined): FilterState {
  const normalized: FilterState = {};

  for (const key of Object.keys(input ?? {}).sort()) {
    if (RESERVED_FILTER_KEYS.has(key)) continue;

    const value = input?.[key];
    if (Array.isArray(value)) {
      const values = Array.from(
        new Set(
          value
            .filter((item): item is string | number | boolean => item != null)
            .map((item) => String(item).trim())
            .filter((item) => item !== ''),
        ),
      ).sort();
      if (values.length > 0) normalized[key] = values;
      continue;
    }

    if (value != null && String(value).trim() !== '') {
      normalized[key] = String(value).trim();
    }
  }

  return normalized;
}

function cloneFilterState(state: FilterState): FilterState {
  const clone: FilterState = {};
  for (const [key, value] of Object.entries(state)) {
    clone[key] = Array.isArray(value) ? value.slice() : value;
  }
  return clone;
}

function serializeFilterState(state: FilterState): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(state)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item);
    } else {
      params.append(key, value);
    }
  }
  return params.toString();
}

function countActiveFilters(state: FilterState): number {
  return Object.values(state).reduce(
    (count, value) => count + (Array.isArray(value) ? value.length : 1),
    0,
  );
}

interface FilterAdapter {
  replace(nextState: FilterInput | null | undefined): boolean;
  applyToParams(params: QueryParams): QueryParams;
  getCacheKey(): string;
  getActiveCount(): number;
  getState(): FilterState;
}

function createFilterAdapter(initialState?: FilterInput): FilterAdapter {
  let state = normalizeFilterState(initialState);
  let cacheKey = serializeFilterState(state);

  return {
    replace(nextState) {
      const normalized = normalizeFilterState(nextState);
      const nextCacheKey = serializeFilterState(normalized);
      if (nextCacheKey === cacheKey) return false;
      state = normalized;
      cacheKey = nextCacheKey;
      return true;
    },
    applyToParams(params) {
      for (const [key, value] of Object.entries(state)) {
        params[key] = Array.isArray(value) ? value.slice() : value;
      }
      return params;
    },
    getCacheKey: () => cacheKey,
    getActiveCount: () => countActiveFilters(state),
    getState: () => cloneFilterState(state),
  };
}

function parseIdentifierSearch(rawValue: string | null | undefined): ParsedIdentifierSearch {
  let value = String(rawValue ?? '').trim();
  if (!value) return { error: 'Enter a SLOID, UIC, or GTFS stop_id.' };
  if (value.length > 255) return { error: 'The identifier is too long.' };

  const explicitStopId = /^stop_id\s*:(.*)$/i.exec(value);
  if (explicitStopId) {
    value = (explicitStopId[1] ?? '').trim();
    return value
      ? { kind: 'gtfs_stop_id', value }
      : { error: 'Enter a GTFS stop_id after “stop_id:”.' };
  }

  const explicitUic = /^uic\s*:(.*)$/i.exec(value);
  if (explicitUic) {
    value = (explicitUic[1] ?? '').trim();
    return /^\d+$/.test(value)
      ? { kind: 'uic', value }
      : { error: 'A UIC must contain digits only.' };
  }

  const explicitSloid = /^sloid\s*:(.*)$/i.exec(value);
  if (explicitSloid) value = (explicitSloid[1] ?? '').trim();
  if (/^ch:\d+:sloid:[^\s]+$/i.test(value)) {
    return { kind: 'sloid', value };
  }
  if (explicitSloid || /^ch:/i.test(value)) {
    return { error: 'Enter a complete SLOID, for example ch:1:sloid:123.' };
  }

  if (/^85\d{5}$/.test(value)) {
    return { kind: 'uic', value };
  }

  return { kind: 'gtfs_stop_id', value };
}

interface IdentifierSearchAdapter {
  replace(next: IdentifierSearchState | null): boolean;
  clear(): boolean;
  applyToParams(params: QueryParams): QueryParams;
  getCacheKey(): string;
  getState(): IdentifierSearchState | null;
}

function createIdentifierSearchAdapter(): IdentifierSearchAdapter {
  let state: IdentifierSearchState | null = null;

  return {
    replace(next) {
      const normalized: IdentifierSearchState | null = next
        ? {
            kind: next.kind,
            value: String(next.value),
            targets: Array.isArray(next.targets) ? next.targets.slice() : [],
          }
        : null;
      const currentKey = state ? `${state.kind}=${state.value}` : '';
      const nextKey = normalized ? `${normalized.kind}=${normalized.value}` : '';
      state = normalized;
      return currentKey !== nextKey;
    },
    clear() {
      if (!state) return false;
      state = null;
      return true;
    },
    applyToParams(params) {
      if (state) {
        params.search_kind = state.kind;
        params.search_value = state.value;
      }
      return params;
    },
    getCacheKey() {
      if (!state) return '';
      return new URLSearchParams({
        search_kind: state.kind,
        search_value: state.value,
      }).toString();
    },
    getState() {
      if (!state) return null;
      return {
        kind: state.kind,
        value: state.value,
        targets: state.targets.slice(),
      };
    },
  };
}

function normalizePayload(payload: GtfsSloidMapResponse | null | undefined): NormalizedMapPayload {
  return {
    atlasStops: Array.isArray(payload?.atlas_stops) ? payload.atlas_stops : [],
    gtfsStops: Array.isArray(payload?.gtfs_stops) ? payload.gtfs_stops : [],
    matches: Array.isArray(payload?.matches) ? payload.matches : [],
    meta: payload?.meta ?? {},
  };
}

function arrayValue(value: FilterValue | null | undefined): string[] {
  if (Array.isArray(value)) return value;
  return value == null || value === '' ? [] : [String(value)];
}

function stopParamsFromButton(
  button: HTMLElement | null,
): { sloid: string } | { gtfs_stop_id: string } | null {
  const ref = button?.getAttribute('data-permalink-ref');
  if (!ref || !button) return null;
  const type = button.getAttribute('data-permalink-type');
  if (type === 'atlas') return { sloid: ref };
  if (type === 'gtfs') return { gtfs_stop_id: ref };
  return null;
}

function getLinkedStopQuery(): { kind: 'sloid' | 'gtfs_stop_id'; value: string } | null {
  const params = new URLSearchParams(window.location.search);
  const sloid = (params.get('sloid') ?? '').trim();
  if (sloid) return { kind: 'sloid', value: sloid };
  const stopId = (params.get('gtfs_stop_id') ?? '').trim();
  if (stopId) return { kind: 'gtfs_stop_id', value: stopId };
  return null;
}

function buildSummaryStat(
  total: number | null | undefined,
  label: string,
  coveragePercent: number | null | undefined,
  rateModifier: 'success' | 'primary',
): HTMLDivElement {
  const stat = element('div', 'header-summary__stat');
  const strong = element('strong', '', String(total ?? 0));
  const span = element('span');
  const rate = element(
    'span',
    `header-summary__rate header-summary__rate--${rateModifier}`,
    `${coveragePercent ?? 0}% matched`,
  );
  span.append(document.createTextNode(`${label} (`), rate, document.createTextNode(')'));
  stat.append(strong, document.createTextNode(' '), span);
  return stat;
}

function fetchSummary(
  url: string | undefined,
  signal: AbortSignal,
): Promise<GtfsSloidSummaryResponse> {
  if (!url || url === '/api/routes/gtfs-stop-id-sloid/summary') {
    return fetchApi('/api/routes/gtfs-stop-id-sloid/summary', null, { signal });
  }
  return fetchJson<GtfsSloidSummaryResponse>(url, null, { signal });
}

function fetchMapData(
  url: string | undefined,
  params: QueryParams,
  signal: AbortSignal | null,
): Promise<GtfsSloidMapResponse> {
  const options = signal ? { signal } : undefined;
  if (!url || url === '/api/routes/gtfs-stop-id-sloid/map') {
    return fetchApi('/api/routes/gtfs-stop-id-sloid/map', params, options);
  }
  return fetchJson<GtfsSloidMapResponse>(url, params, options);
}

function fetchSearch(
  url: string | undefined,
  params: QueryParams,
  signal: AbortSignal,
): Promise<GtfsSloidSearchResponse> {
  if (!url || url === '/api/routes/gtfs-stop-id-sloid/search') {
    return fetchApi('/api/routes/gtfs-stop-id-sloid/search', params, { signal });
  }
  return fetchJson<GtfsSloidSearchResponse>(url, params, { signal });
}

function fetchPopup(
  url: string | undefined,
  params: QueryParams,
  signal: AbortSignal,
): Promise<GtfsSloidPopupResponse> {
  if (!url || url === '/api/routes/gtfs-stop-id-sloid/popup') {
    return fetchApi('/api/routes/gtfs-stop-id-sloid/popup', params, { signal });
  }
  return fetchJson<GtfsSloidPopupResponse>(url, params, { signal });
}

export function initRoutesGtfsStopIdSloidMap(): RoutesGtfsMapController | null {
  const mapElement = byId('routesGtfsStopIdSloidMap');
  if (!mapElement) return null;

  const config = parseConfig();

  const summaryElement = byId('headerSummaryStats');
  const statusElement = byId('routesGtfsStopIdSloidStatus');
  const statusTextElement = byId('routesGtfsStopIdSloidStatusText');
  const retryButton = byId<HTMLButtonElement>('routesGtfsStopIdSloidRetry');
  const searchForm = byId<HTMLFormElement>('routesGtfsStopIdSloidSearchForm');
  const searchInput = byId<HTMLInputElement>('routesGtfsStopIdSloidSearchInput');
  const searchButton = byId<HTMLButtonElement>('routesGtfsStopIdSloidSearchButton');
  const searchHint = byId('routesGtfsStopIdSloidSearchHint');
  const searchFeedback = byId('routesGtfsStopIdSloidSearchFeedback');
  const filterControls = byId('routesGtfsStopIdSloidControls');
  const matchedAllCheckbox = byId<HTMLInputElement>('routesGtfsMatchedAll');
  const unmatchedGtfsCheckbox = byId<HTMLInputElement>('routesGtfsUnmatchedGtfs');
  const unmatchedAtlasCheckbox = byId<HTMLInputElement>('routesGtfsUnmatchedAtlas');
  const matchMethodsSection = byId('routesGtfsMatchMethodsSection');
  const matchMethodsContainer = byId('routesGtfsMatchMethods');
  const activeFiltersElement = byId('activeFilters');

  const filterAdapter = createFilterAdapter(config.initialFilters);
  let matchMethodLabels: Record<string, string> = {};
  const identifierSearch = createIdentifierSearchAdapter();
  let searchRequestController: AbortController | null = null;
  let searchRequestSequence = 0;
  let searchBlurTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRenderedPayload: GtfsSloidMapResponse | null = null;
  let lastRenderedZoom: number | null = null;
  let destroyed = false;
  const openFilterDropdowns = new Set<Element>();

  function setStatus(kind: string, message: string, canRetry: boolean): void {
    if (!statusElement || !statusTextElement) return;
    statusElement.classList.toggle('d-none', !message);
    statusElement.dataset.state = kind || '';
    statusTextElement.textContent = message || '';
    if (retryButton) retryButton.hidden = !canRetry;
  }

  // Match the Index map: an open filter menu takes precedence over the
  // completeness banner, which would otherwise obscure the menu.
  function setStatusHiddenForFilterDropdown(dropdown: Element | null, hidden: boolean): void {
    if (!statusElement || !dropdown) return;
    if (hidden) openFilterDropdowns.add(dropdown);
    else openFilterDropdowns.delete(dropdown);
    statusElement.classList.toggle('zoom-banner--faded', openFilterDropdowns.size > 0);
  }

  function handleFilterDropdownShown(event: Event): void {
    const dropdown = event.target instanceof Element ? event.target.closest('.dropdown') : null;
    if (dropdown && filterControls?.contains(dropdown)) {
      setStatusHiddenForFilterDropdown(dropdown, true);
    }
  }

  function handleFilterDropdownHidden(event: Event): void {
    const dropdown = event.target instanceof Element ? event.target.closest('.dropdown') : null;
    if (dropdown && filterControls?.contains(dropdown)) {
      setStatusHiddenForFilterDropdown(dropdown, false);
    }
  }

  function getViewportPolicy(zoom: number): GtfsViewportPolicy {
    const policy = getViewportZoomPolicy(zoom);
    const requestLimit = policy.limit == null ? 'all' : String(policy.limit);
    return {
      ...policy,
      requestLimit,
      identity: [
        `mode=${policy.mode}`,
        `limit=${requestLimit}`,
        `filters=${filterAdapter.getCacheKey()}`,
        `search=${identifierSearch.getCacheKey()}`,
      ].join('&'),
    };
  }

  function isPayloadCapped(rawPayload: GtfsSloidMapResponse | null | undefined): boolean {
    const meta = normalizePayload(rawPayload).meta;
    return Boolean(meta.gtfs_capped || meta.atlas_capped);
  }

  function prepareCompletenessStatus(policy: GtfsViewportPolicy): void {
    if (policy.shouldShowBanner) {
      setStatus('zoom', 'Zoom in to see all markers here.', false);
    } else {
      setStatus('', '', false);
    }
  }

  function updateCompletenessStatus(
    policy: GtfsViewportPolicy,
    meta: Partial<GtfsSloidMapResponse['meta']>,
  ): void {
    const capped = Boolean(meta.gtfs_capped || meta.atlas_capped);
    if (!policy.isOverview && !capped) {
      setStatus('', '', false);
      return;
    }

    const message = capped
      ? 'Zoom in to see all. Some matches may show only one side.'
      : 'Zoom in to see all markers here.';
    setStatus('zoom', message, false);
  }

  const mapCore = createMapCore({
    container: mapElement,
    view: initialMapView({
      center: AppConstants.MAP.DEFAULT_CENTER,
      zoom: AppConstants.MAP.DEFAULT_ZOOM,
    }),
    mapOptions: {
      closePopupOnClick: false,
      minZoom: AppConstants.MAP.MIN_ZOOM,
      maxZoom: AppConstants.MAP.MAX_ZOOM,
      maxBounds: AppConstants.MAP.MAX_BOUNDS,
      maxBoundsViscosity: 1,
      zoomControl: false,
    },
    defaultBaseLayer: 'OpenStreetMap',
    layerGroups: {
      atlasMarkers: true,
      gtfsMarkers: true,
      lines: true,
    },
    controls: {
      zoom: { position: 'bottomleft' },
      layers: { position: 'bottomleft' },
    },
    popupBehavior: true,
    invalidateOnResize: true,
  });

  const map = mapCore.map;
  const atlasMarkersLayer = mapCore.layers.atlasMarkers;
  const gtfsMarkersLayer = mapCore.layers.gtfsMarkers;
  const linesLayer = mapCore.layers.lines;

  const unbindPopupInteractions = bindPopupInteractions(document);

  function renderPopup(payload: GtfsSloidPopupResponse): string {
    return generateGtfsStopIdSloidPopupHtml(payload, {
      enableFilterLinks: false,
      enableRouteLinks: false,
      permalinks: true,
    });
  }

  const popupController = createMapPopupController<
    GtfsSloidPopupResponse,
    string,
    L.Popup,
    PopupMarker<L.Popup>
  >({
    cache: 'payload',
    createPopup: (content) => createPopupWithOptions(content),
    errorContent:
      '<div class="p-2 text-danger">Unable to load stop details. Click the marker to retry.</div>',
    onError: (error, context) => {
      console.error(`Failed to load GTFS popup for ${context.key}`, error);
    },
  });

  function popupOptions(
    descriptor: EntityRenderDescriptor,
  ): MapPopupBindingOptions<GtfsSloidPopupResponse, string, L.Popup, PopupMarker<L.Popup>> {
    const entityType = descriptor.entity.entityType;
    const identifier = descriptor.entity.identifier;
    return {
      key: descriptor.key,
      load: (context) =>
        fetchPopup(
          config.popupUrl,
          {
            entity_type: entityType,
            [entityType === 'atlas' ? 'sloid' : 'stop_id']: identifier,
          },
          context.signal,
        ),
      render: renderPopup,
    };
  }

  function attachPopup(marker: StopMarker, descriptor: EntityRenderDescriptor): void {
    popupController.attach(marker as unknown as PopupMarker<L.Popup>, popupOptions(descriptor));
  }

  function updateMarker(marker: StopMarker, descriptor: EntityRenderDescriptor): void {
    if (typeof marker.setLatLng === 'function') {
      marker.setLatLng([descriptor.displayPosition[0], descriptor.displayPosition[1]]);
    }
    attachPopup(marker, descriptor);
  }

  function handleMarkerRemoval(
    marker: StopMarker,
    _descriptor: EntityRenderDescriptor,
    details: LayerRemovalDetails<EntityRenderDescriptor, StopMarker, ViewportRequestContext>,
  ): void {
    if (
      details.reason === 'replace' &&
      details.replacementLayer &&
      typeof popupController.transfer === 'function'
    ) {
      popupController
        .transfer(
          marker as unknown as PopupMarker<L.Popup>,
          details.replacementLayer as unknown as PopupMarker<L.Popup>,
        )
        .catch((error: unknown) => {
          console.error('Failed to preserve an open popup while replacing a GTFS map marker', error);
        });
      return;
    }
    popupController.detach(marker as unknown as PopupMarker<L.Popup>);
  }

  function createMarkerRegistry(layerGroup: L.LayerGroup): MarkerRegistry {
    return createMapLayerRegistry<EntityRenderDescriptor, StopMarker, ViewportRequestContext>({
      layerGroup,
      create(descriptor) {
        const marker = createEntityMarker(descriptor);
        attachPopup(marker, descriptor);
        return marker;
      },
      update: updateMarker,
      onRemove: handleMarkerRemoval,
    });
  }

  const atlasRegistry = createMarkerRegistry(atlasMarkersLayer);
  const gtfsRegistry = createMarkerRegistry(gtfsMarkersLayer);

  const mapHash = bindMapHash(map);
  const popupLinks = trackPopups(map, STOP_KEYS, (popup) =>
    encodeParams(stopParamsFromButton(popupCopyButton(popup))),
  );

  function handleMapClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLElement>('.popup-copy-link') ?? null;
    const params = stopParamsFromButton(button);
    if (!button || !params) return;
    const search = buildSearch(window.location.search, STOP_KEYS, encodeParams(params));
    void copyLink(button, pageUrl(search, currentMapHash(map)));
  }

  function renderPayload(
    rawPayload: GtfsSloidMapResponse | null | undefined,
    context: ViewportRequestContext,
  ): void {
    const payload = normalizePayload(rawPayload);
    const policy = getViewportPolicy(context.zoom);
    updateCompletenessStatus(policy, payload.meta);

    if (context.cacheHit && rawPayload === lastRenderedPayload && context.zoom === lastRenderedZoom) {
      return;
    }

    const snapshot = adaptGtfs(payload);
    const layout = layoutEntities(snapshot.entities, {
      map,
      zoom: context.zoom,
      sourcePositionsByKey: snapshot.sourcePositionsByKey,
    });

    atlasRegistry.reconcile(
      layout.descriptors.filter((item) => item.entity.entityType === 'atlas'),
      context,
    );
    gtfsRegistry.reconcile(
      layout.descriptors.filter((item) => item.entity.entityType === 'gtfs'),
      context,
    );
    linesLayer.clearLayers();
    if (context.zoom >= AppConstants.MAP.ZOOM_LINE_THRESHOLD) {
      drawRelationships(snapshot.relationships, linesLayer, layout.displayPositionsByKey);
    }
    lastRenderedPayload = rawPayload ?? null;
    lastRenderedZoom = context.zoom;
  }

  function buildMapRequestParams(context: ViewportRequestContext): QueryParams {
    const bounds = context.requestBounds;
    const policy = getViewportPolicy(context.zoom);
    const params: QueryParams = {
      min_lat: bounds.getSouth(),
      min_lon: bounds.getWest(),
      max_lat: bounds.getNorth(),
      max_lon: bounds.getEast(),
      zoom: context.zoom,
      limit: policy.requestLimit,
      include_matches: policy.isOverview ? '0' : '1',
    };
    filterAdapter.applyToParams(params);
    identifierSearch.applyToParams(params);
    return params;
  }

  const viewportLoader = createMapViewportLoader<GtfsSloidMapResponse>({
    map,
    events: ['moveend', 'zoomend'],
    debounceMs: AppConstants.DATA_LOADING.VIEW_DEBOUNCE_MS,
    buildRequestBounds(context) {
      const policy = getViewportPolicy(context.zoom);
      return context.bounds.pad(policy.isOverview ? 0.5 : 0.35);
    },
    getRequestIdentity(context) {
      return getViewportPolicy(context.zoom).identity;
    },
    shouldReuse(cached, context) {
      const sameZoom = cached.zoom === context.zoom;
      const safeZoomIn = context.zoom > cached.zoom && !isPayloadCapped(cached.data);
      if (!sameZoom && !safeZoomIn) return false;

      try {
        return cached.requestBounds.contains(context.bounds.pad(-0.05));
      } catch {
        return false;
      }
    },
    load(context) {
      prepareCompletenessStatus(getViewportPolicy(context.zoom));
      return fetchMapData(config.mapUrl, buildMapRequestParams(context), context.signal);
    },
    onData: renderPayload,
    onError(error) {
      console.error('Failed to refresh GTFS stop_id/SLOID map', error);
      setStatus(
        'error',
        'The map could not be refreshed. The last successful result is still shown.',
        true,
      );
    },
  });

  function getMatchMethodCheckboxes(): HTMLInputElement[] {
    return matchMethodsContainer
      ? Array.from(matchMethodsContainer.querySelectorAll<HTMLInputElement>('.routes-gtfs-match-method'))
      : [];
  }

  function syncMatchedMasterFromMethods(): void {
    if (!matchedAllCheckbox) return;
    const methodCheckboxes = getMatchMethodCheckboxes();
    const selectedCount = methodCheckboxes.filter((checkbox) => checkbox.checked).length;
    matchedAllCheckbox.checked =
      methodCheckboxes.length > 0 && selectedCount === methodCheckboxes.length;
    matchedAllCheckbox.indeterminate =
      selectedCount > 0 && selectedCount < methodCheckboxes.length;
  }

  function syncFilterControlsFromState(stateInput?: FilterState): void {
    const state = stateInput ?? filterAdapter.getState();
    const statuses = arrayValue(state.status);
    const methods = arrayValue(state.match_method);
    const allMatched = statuses.includes('matched');

    if (matchedAllCheckbox) {
      matchedAllCheckbox.checked = allMatched;
      matchedAllCheckbox.indeterminate = false;
    }
    if (unmatchedGtfsCheckbox) {
      unmatchedGtfsCheckbox.checked = statuses.includes('gtfs_unmatched');
    }
    if (unmatchedAtlasCheckbox) {
      unmatchedAtlasCheckbox.checked = statuses.includes('atlas_unmatched');
    }
    for (const checkbox of getMatchMethodCheckboxes()) {
      checkbox.checked = allMatched || methods.includes(checkbox.value);
    }
    if (!allMatched) syncMatchedMasterFromMethods();
  }

  function buildFilterStateFromControls(): FilterInput {
    const statuses: string[] = [];
    const methods: string[] = [];
    if (matchedAllCheckbox?.checked) {
      statuses.push('matched');
    } else {
      for (const checkbox of getMatchMethodCheckboxes()) {
        if (checkbox.checked) methods.push(checkbox.value);
      }
    }
    if (unmatchedGtfsCheckbox?.checked) statuses.push('gtfs_unmatched');
    if (unmatchedAtlasCheckbox?.checked) statuses.push('atlas_unmatched');

    const state: FilterInput = {};
    if (statuses.length > 0) state.status = statuses;
    if (methods.length > 0) state.match_method = methods;
    return state;
  }

  function renderMatchingMethodOptions(
    methods: GtfsSloidSummaryResponse['match_methods'],
  ): void {
    if (!matchMethodsContainer || !matchMethodsSection) return;
    matchMethodsContainer.replaceChildren();
    matchMethodLabels = {};

    (Array.isArray(methods) ? methods : []).forEach((method, index) => {
      if (!method?.value) return;
      const value = String(method.value);
      const label = String(method.label || value.replace(/_/g, ' '));
      matchMethodLabels[value] = label;

      const wrapper = element('div', 'form-check');
      const checkbox = element('input', 'form-check-input routes-gtfs-match-method');
      checkbox.type = 'checkbox';
      checkbox.id = `routesGtfsMatchMethod${index}`;
      checkbox.value = value;

      const labelElement = element('label', 'form-check-label');
      labelElement.htmlFor = checkbox.id;
      labelElement.append(document.createTextNode(`${label} `));
      if (method.count != null) {
        labelElement.append(element('span', 'badge filter-count-badge ms-1', String(method.count)));
      }
      wrapper.append(checkbox, labelElement);
      matchMethodsContainer.append(wrapper);
    });

    matchMethodsSection.classList.toggle('d-none', getMatchMethodCheckboxes().length === 0);
    syncFilterControlsFromState();
  }

  function renderSummary(summary: GtfsSloidSummaryResponse): void {
    if (destroyed) return;
    renderMatchingMethodOptions(summary.match_methods);
    if (!summaryElement) return;
    summaryElement.replaceChildren(
      buildSummaryStat(summary.total_gtfs_stops, 'GTFS', summary.gtfs_coverage_percent, 'success'),
      buildSummaryStat(
        summary.total_atlas_stops,
        sourceLabel(),
        summary.atlas_coverage_percent,
        'primary',
      ),
    );
  }

  const summaryRequestController = new AbortController();

  function loadSummary(): void {
    fetchSummary(config.summaryUrl, summaryRequestController.signal)
      .then(renderSummary)
      .catch((error: unknown) => {
        if (destroyed || isAbortError(error)) return;
        console.error('Failed to load GTFS summary', error);
        if (summaryElement) {
          summaryElement.replaceChildren(
            element('div', 'header-summary__stat', 'Failed to load GTFS summary.'),
          );
        }
      });
  }

  function getActiveMapFilterCount(): number {
    return filterAdapter.getActiveCount() + (identifierSearch.getState() ? 1 : 0);
  }

  function renderActiveFilterChips(): void {
    const search = identifierSearch.getState();
    const state = filterAdapter.getState();
    const chips: string[] = [];

    for (const status of arrayValue(state.status)) {
      const statusLabel = FILTER_STATUS_LABELS[status] ?? status;
      chips.push(
        buildRemovableChip({
          label: statusLabel,
          badgeClass: status === 'matched' ? 'filter-chip-matched' : 'filter-chip-unmatched',
          removeClass: 'remove-gtfs-map-filter',
          data: { filterType: 'status', filterValue: status },
          closeChar: '×',
          removeLabel: `Remove ${statusLabel} filter`,
        }),
      );
    }

    for (const method of arrayValue(state.match_method)) {
      chips.push(
        buildRemovableChip({
          label: `Matched: ${matchMethodLabels[method] ?? method.replace(/_/g, ' ')}`,
          badgeClass: 'filter-chip-matched',
          removeClass: 'remove-gtfs-map-filter',
          data: { filterType: 'match_method', filterValue: method },
          closeChar: '×',
          removeLabel: 'Remove matching method filter',
        }),
      );
    }

    if (search) {
      chips.push(
        buildRemovableChip({
          label: `${SEARCH_KIND_LABELS[search.kind]}: ${search.value}`,
          badgeClass: 'filter-chip-secondary',
          removeClass: 'remove-gtfs-identifier-search',
          closeChar: '×',
          removeLabel: 'Clear identifier search',
        }),
      );
    }

    if (activeFiltersElement) {
      activeFiltersElement.innerHTML =
        chips.length > 0
          ? chips.join('')
          : '<span class="badge filter-chip-badge filter-chip-secondary">All entries</span>';
    }
    summaryBinding.syncFilters({ activeFilterCount: getActiveMapFilterCount() });
  }

  function setSearchBusy(busy: boolean): void {
    if (searchForm) searchForm.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (searchButton) searchButton.disabled = busy;
  }

  function setSearchError(message: string): void {
    if (!searchFeedback) return;
    searchFeedback.textContent = message || '';
    searchFeedback.classList.toggle('d-none', !message);
    if (searchInput) searchInput.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (message && searchHint) searchHint.classList.add('d-none');
  }

  function cancelIdentifierLookup(): void {
    searchRequestSequence += 1;
    if (searchRequestController) {
      try {
        searchRequestController.abort();
      } catch {
        // Sequence checks remain authoritative.
      }
      searchRequestController = null;
    }
    setSearchBusy(false);
  }

  function focusIdentifierTargets(
    targets: readonly GtfsSearchTarget[] | null | undefined,
  ): Promise<ViewportLoadResult<GtfsSloidMapResponse>> {
    const positions: [number, number][] = [];
    for (const target of targets ?? []) {
      const pos = finitePosition(target.lat, target.lon);
      if (pos) positions.push([pos[0], pos[1]]);
    }

    if (positions.length === 0) {
      return Promise.reject(new Error('No mappable stop found for this identifier.'));
    }

    const resume = typeof viewportLoader.pause === 'function' ? viewportLoader.pause() : () => {};
    const first = positions[0];
    if (positions.length === 1 && first && typeof map.setView === 'function') {
      map.setView(first, Math.max(Number(map.getZoom()) || 0, 16), { animate: false });
    } else if (typeof map.fitBounds === 'function') {
      map.fitBounds(positions, { padding: [36, 36], maxZoom: 16, animate: false });
    }
    viewportLoader.invalidate();
    resume();
    return viewportLoader.reload({ force: true, reason: 'identifier-search' });
  }

  function applyIdentifierSearch(
    parsed: { kind: SearchKind; value: string },
    targets: GtfsSearchTarget[],
  ): Promise<ViewportLoadResult<GtfsSloidMapResponse>> {
    identifierSearch.replace({
      kind: parsed.kind,
      value: parsed.value,
      targets,
    });
    if (searchInput) searchInput.value = '';
    renderActiveFilterChips();
    return focusIdentifierTargets(targets);
  }

  function submitIdentifierSearch(rawValue?: string | null): Promise<IdentifierSearchResult> {
    const parsed = parseIdentifierSearch(
      rawValue == null && searchInput ? searchInput.value : rawValue,
    );
    if (parsed.error !== undefined) {
      setSearchError(parsed.error);
      return Promise.resolve({ status: 'invalid', error: parsed.error });
    }
    const searchQuery: { kind: SearchKind; value: string } = {
      kind: parsed.kind,
      value: parsed.value,
    };

    cancelIdentifierLookup();
    setSearchError('');
    setSearchBusy(true);
    const requestSequence = searchRequestSequence;
    const controller = new AbortController();
    searchRequestController = controller;

    return fetchSearch(
      config.searchUrl,
      { kind: searchQuery.kind, value: searchQuery.value },
      controller.signal,
    )
      .then((payload): Promise<IdentifierSearchResult> | IdentifierSearchResult => {
        if (destroyed || requestSequence !== searchRequestSequence) {
          return { status: 'stale' };
        }
        const targets = Array.isArray(payload.targets) ? payload.targets : [];
        return applyIdentifierSearch(searchQuery, targets).then((): IdentifierSearchResult => {
          if (destroyed || requestSequence !== searchRequestSequence) {
            return { status: 'stale' };
          }
          return { status: 'found', search: identifierSearch.getState() };
        });
      })
      .catch((error: unknown): IdentifierSearchResult => {
        if (destroyed || requestSequence !== searchRequestSequence || isAbortError(error)) {
          return { status: 'stale' };
        }
        const message =
          error instanceof HttpError && error.status === 404
            ? 'No mappable stop found for this identifier.'
            : 'The identifier search could not be completed.';
        setSearchError(message);
        return { status: 'error', error };
      })
      .then((result) => {
        if (requestSequence === searchRequestSequence) {
          searchRequestController = null;
          setSearchBusy(false);
        }
        return result;
      });
  }

  function resetIdentifierSearchState(): boolean {
    cancelIdentifierLookup();
    setSearchError('');
    if (searchInput) searchInput.value = '';
    return identifierSearch.clear();
  }

  function clearIdentifierSearch(): Promise<FilterUpdateResult> {
    const changed = resetIdentifierSearchState();
    renderActiveFilterChips();
    if (!changed) return Promise.resolve({ status: 'unchanged' });
    viewportLoader.invalidate();
    return viewportLoader.reload({ force: true, reason: 'identifier-search-clear' });
  }

  function clearAllMapFilters(): Promise<FilterUpdateResult> {
    const searchChanged = resetIdentifierSearchState();
    const filtersChanged = filterAdapter.replace({});
    syncFilterControlsFromState({});
    renderActiveFilterChips();
    if (!searchChanged && !filtersChanged) return Promise.resolve({ status: 'unchanged' });
    viewportLoader.invalidate();
    return viewportLoader.reload({ force: true, reason: 'all-filters-clear' });
  }

  function clearSearchBlurTimer(): void {
    if (searchBlurTimer !== null) {
      clearTimeout(searchBlurTimer);
      searchBlurTimer = null;
    }
  }

  function handleSearchSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void submitIdentifierSearch();
  }

  function handleSearchInput(): void {
    setSearchError('');
    if (searchHint && searchInput) {
      searchHint.classList.toggle('d-none', Boolean(searchInput.value.trim()));
    }
  }

  function handleSearchFocus(): void {
    clearSearchBlurTimer();
    if (
      searchHint &&
      searchInput &&
      !searchInput.value.trim() &&
      (!searchFeedback || searchFeedback.classList.contains('d-none'))
    ) {
      searchHint.classList.remove('d-none');
    }
  }

  function handleSearchBlur(): void {
    clearSearchBlurTimer();
    searchBlurTimer = setTimeout(() => {
      searchBlurTimer = null;
      if (searchHint) searchHint.classList.add('d-none');
    }, 150);
  }

  function handleSearchKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (searchInput?.value) {
      searchInput.value = '';
      setSearchError('');
      if (searchHint) searchHint.classList.remove('d-none');
      return;
    }
    void clearIdentifierSearch();
  }

  function handleActiveFiltersClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const removeLink = target?.closest<HTMLElement>(
      '.remove-gtfs-identifier-search, .remove-gtfs-map-filter',
    );
    if (!removeLink) return;
    event.preventDefault();
    if (removeLink.classList.contains('remove-gtfs-identifier-search')) {
      void clearIdentifierSearch();
      return;
    }

    const filterType = removeLink.dataset.filterType;
    const filterValue = removeLink.dataset.filterValue;
    if (!filterType || filterValue == null) return;

    const nextState = filterAdapter.getState();
    const values = arrayValue(nextState[filterType]).filter((value) => value !== filterValue);
    if (values.length > 0) nextState[filterType] = values;
    else delete nextState[filterType];
    void setFilters(nextState);
  }

  function handleFilterControlsChange(event: Event): void {
    const target = event.target instanceof HTMLInputElement ? event.target : null;
    if (!target || target.type !== 'checkbox') return;
    if (target === matchedAllCheckbox) {
      for (const checkbox of getMatchMethodCheckboxes()) {
        checkbox.checked = matchedAllCheckbox.checked;
      }
      matchedAllCheckbox.indeterminate = false;
    } else if (target.classList.contains('routes-gtfs-match-method')) {
      syncMatchedMasterFromMethods();
    } else if (target !== unmatchedGtfsCheckbox && target !== unmatchedAtlasCheckbox) {
      return;
    }
    void setFilters(buildFilterStateFromControls());
  }

  const summaryBinding = bindHeaderSummary({
    collapsed: isMobileViewport(),
    isMobileViewport,
    getActiveFilterCount: getActiveMapFilterCount,
    onClearAll: () => {
      void clearAllMapFilters();
    },
  });

  function syncSummaryLayout(): void {
    summaryBinding.setCollapsed(isMobileViewport(), 'viewport');
  }

  function handleResize(): void {
    syncSummaryLayout();
  }

  function retryViewport(): void {
    void viewportLoader.reload({ force: true, reason: 'retry' });
  }

  function setFilters(filters: FilterInput): Promise<FilterUpdateResult> {
    if (!filterAdapter.replace(filters)) {
      return Promise.resolve({ status: 'unchanged' });
    }
    syncFilterControlsFromState();
    renderActiveFilterChips();
    viewportLoader.invalidate();
    return viewportLoader.reload({ force: true, reason: 'filters-change' });
  }

  // Opens the stop named in the query string: the identifier search centres
  // and filters the map on it, then its popup opens. A failed search shows its
  // usual message under the search box; the parameter is then dropped.
  function openLinkedStop(): Promise<LinkedStopResult> {
    const linked = getLinkedStopQuery();
    if (!linked) return Promise.resolve({ status: 'none' });

    const query = linked.kind === 'sloid' ? `sloid:${linked.value}` : `stop_id:${linked.value}`;
    return submitIdentifierSearch(query).then((result): Promise<LinkedStopResult> | LinkedStopResult => {
      if (destroyed || result.status === 'stale') return { status: 'stale' };
      const marker =
        result.status === 'found'
          ? linked.kind === 'sloid'
            ? atlasRegistry.get(`atlas:${linked.value}`)
            : gtfsRegistry.get(`gtfs:${linked.value}`)
          : null;
      if (marker) {
        return popupController
          .open(marker as unknown as PopupMarker<L.Popup>)
          .then((): LinkedStopResult => ({ status: 'opened' }));
      }
      replaceUrl({ search: buildSearch(window.location.search, STOP_KEYS, '') });
      return { status: 'missing' };
    });
  }

  function handlePageHide(event: PageTransitionEvent): void {
    if (!event.persisted) {
      destroy();
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    // First, so popups closed below do not strip the stop from the history
    // entry that Back returns to.
    mapHash.destroy();
    popupLinks.destroy();
    unbindPopupInteractions();
    mapElement!.removeEventListener('click', handleMapClick);
    cancelCopyFeedback();
    clearSearchBlurTimer();
    cancelIdentifierLookup();
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('pagehide', handlePageHide);
    if (retryButton) retryButton.removeEventListener('click', retryViewport);
    if (searchForm) searchForm.removeEventListener('submit', handleSearchSubmit);
    if (searchInput) {
      searchInput.removeEventListener('input', handleSearchInput);
      searchInput.removeEventListener('focus', handleSearchFocus);
      searchInput.removeEventListener('blur', handleSearchBlur);
      searchInput.removeEventListener('keydown', handleSearchKeydown);
    }
    if (filterControls) {
      filterControls.removeEventListener('change', handleFilterControlsChange);
      filterControls.removeEventListener('shown.bs.dropdown', handleFilterDropdownShown);
      filterControls.removeEventListener('hidden.bs.dropdown', handleFilterDropdownHidden);
    }
    if (activeFiltersElement) {
      activeFiltersElement.removeEventListener('click', handleActiveFiltersClick);
    }
    summaryRequestController.abort();
    summaryBinding.destroy();
    viewportLoader.destroy();
    atlasRegistry.destroy();
    gtfsRegistry.destroy();
    popupController.destroy();
    mapCore.destroy();
  }

  window.addEventListener('resize', handleResize);
  window.addEventListener('pagehide', handlePageHide);
  if (retryButton) retryButton.addEventListener('click', retryViewport);
  if (searchForm) searchForm.addEventListener('submit', handleSearchSubmit);
  if (searchInput) {
    searchInput.addEventListener('input', handleSearchInput);
    searchInput.addEventListener('focus', handleSearchFocus);
    searchInput.addEventListener('blur', handleSearchBlur);
    searchInput.addEventListener('keydown', handleSearchKeydown);
  }
  if (filterControls) {
    filterControls.addEventListener('change', handleFilterControlsChange);
    filterControls.addEventListener('shown.bs.dropdown', handleFilterDropdownShown);
    filterControls.addEventListener('hidden.bs.dropdown', handleFilterDropdownHidden);
  }
  if (activeFiltersElement) {
    activeFiltersElement.addEventListener('click', handleActiveFiltersClick);
  }
  mapElement.addEventListener('click', handleMapClick);

  syncSummaryLayout();
  syncFilterControlsFromState();
  renderActiveFilterChips();
  loadSummary();

  // Avoid a wasted initial /map fetch when the URL already names a stop to focus.
  if (getLinkedStopQuery()) {
    void openLinkedStop().then((result) => {
      if (!destroyed && result.status === 'missing' && !identifierSearch.getState()) {
        void viewportLoader.reload({ reason: 'initial' });
      }
    });
  } else {
    void viewportLoader.reload({ reason: 'initial' });
  }

  return Object.freeze({
    setFilters,
    clearFilters: () => setFilters({}),
    clearAllFilters: clearAllMapFilters,
    getFilters: filterAdapter.getState,
    getFilterCacheKey: filterAdapter.getCacheKey,
    getActiveFilterCount: getActiveMapFilterCount,
    search: submitIdentifierSearch,
    clearSearch: clearIdentifierSearch,
    getSearch: identifierSearch.getState,
    reload: () => viewportLoader.reload({ force: true, reason: 'api' }),
    openLinkedStop,
    destroy,
  });
}
