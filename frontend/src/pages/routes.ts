/**
 * Routes & Non-GTFS Routes page controller: filter controls, active chips,
 * paired route metadata cards, variant preview maps, stop popups, and
 * variant permalinks.
 */
import type L from 'leaflet';
import type {
  ComparisonRow,
  ComparisonStopCall,
  RouteComparisonResponse,
  StopData,
  StopPopupResponse,
  ViewportDataResponse,
  ViewportStopRow,
} from '../../types/api';
import {
  buildOrGroupHtml,
  buildRemovableChip,
  joinWithAndHtml,
} from '../components/filter-chip-utils';
import {
  bindHeaderSummary,
  type HeaderSummaryController,
} from '../components/header-summary';
import { createMapCore, type MapCoreInstance } from '../components/map-core';
import {
  routeDirection as adaptRouteDirection,
  stopEntity,
  stops as adaptStops,
} from '../components/map-entity-adapters';
import {
  createMapPopupController,
  type MapPopupControllerInstance,
  type PopupMarker,
} from '../components/map-popup-controller';
import { createPopupWithOptions, renderEntities } from '../components/map-renderer';
import {
  createBaseTileLayers,
  finitePosition,
  getLeaflet,
  type EntityType,
  type LatLngTuple,
  type MapEntity,
} from '../components/map-shared';
import { OperatorDropdown } from '../components/operator-dropdown';
import {
  bindPopupInteractions,
  generatePopupHtml,
  type PopupRenderOptions,
} from '../components/popup-renderer';
import { fetchApi } from '../shared/api';
import { AppConstants } from '../shared/constants';
import { bindAutoSubmit, byId } from '../shared/dom';
import {
  buildSearch,
  cancelCopyFeedback,
  copyLink,
  createSelectionTracker,
  currentMapHash,
  encodeParams,
  pageUrl,
  parseCsvParam,
  replaceUrl,
  stopParams,
} from '../shared/permalinks';
import {
  isAbortError,
  showTemporaryMessage,
  type QueryParams,
} from '../shared/utils';
import {
  classifyComparisonRow,
  isSharedComparisonRow,
  type RouteVariantPayload,
  type VariantStopComparison,
} from './routes-comparison';

export interface RoutesPageConfig {
  selectedAtlasOperators?: string[];
  selectedOsmOperators?: string[];
  matchedFilter?: string;
  matchFilterLabels?: Record<string, string>;
  q?: string;
  baseUrl?: string;
  mainMapUrl?: string;
}

export interface RoutesPageController {
  destroy(): void;
}

type RouteStopMarker = L.Marker | L.CircleMarker;
type RouteMapLayerName = 'markers' | 'lines' | 'highlight';

interface BoundPopupMarker {
  marker: RouteStopMarker;
  key: string;
}

interface MainMapVariants {
  gtfs_variant: string | null;
  osm_variant: string | null;
}

interface RouteMapState {
  core: MapCoreInstance<RouteMapLayerName>;
  map: L.Map;
  markersLayer: L.LayerGroup;
  linesLayer: L.LayerGroup;
  highlightLayer: L.LayerGroup | null;
  loaded: boolean;
  loading: boolean;
  contextSequence: number;
  contextController: AbortController | null;
  source: RouteVariantPayload | null;
  contextStops: ViewportStopRow[];
  showContext: boolean;
  markerMode: 'label' | 'circle';
  popupMarkers: BoundPopupMarker[];
  mainMapVariants: MainMapVariants | null;
  comparisonBounds: L.LatLngBounds | null;
  resizeTimer: ReturnType<typeof setTimeout> | null;
  bindPopup: (marker: RouteStopMarker, entity: MapEntity) => void;
  updateMainMapLink?: () => void;
  cleanup: () => void;
}

interface RouteOperatorDropdownSpec {
  containerId: string;
  hiddenInputId: string;
  dropdownId: string;
  apiUrl?: string;
  placeholder: string;
  initialSelection: string[];
}

// Pixel padding keeps a variant large in a narrow map; pad() scales with the route.
const FIT_OPTIONS: L.FitBoundsOptions = { padding: [28, 28], maxZoom: 17 };
// The map is a card beside the stop list: one popup at a time, panned clear
// of the zoom control and the card's buttons, and no taller than the map.
const POPUP_PAN_TOP_LEFT: [number, number] = [56, 48];
const POPUP_PAN_BOTTOM_RIGHT: [number, number] = [12, 12];
const VARIANT_KEYS = ['gtfs_variant', 'osm_variant'] as const;

// A GTFS variant calls at ATLAS stops: its markers and stop matches are ATLAS ones.
const STOP_TYPE: Readonly<Record<'gtfs' | 'osm', 'atlas' | 'osm'>> = {
  gtfs: 'atlas',
  osm: 'osm',
};
const OTHER_SIDE: Readonly<Record<'gtfs' | 'osm', 'gtfs' | 'osm'>> = {
  gtfs: 'osm',
  osm: 'gtfs',
};

let activePageConfig: RoutesPageConfig | null = null;

function normalizeOperatorList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values.filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
}

function parseRoutesPageConfig(): RoutesPageConfig {
  const configElement = byId('routesPageConfig');
  if (!configElement?.textContent) return {};
  try {
    const parsed: unknown = JSON.parse(configElement.textContent);
    if (!parsed || typeof parsed !== 'object') return {};
    const raw = parsed as RoutesPageConfig;
    return {
      ...raw,
      selectedAtlasOperators: normalizeOperatorList(raw.selectedAtlasOperators),
      selectedOsmOperators: normalizeOperatorList(raw.selectedOsmOperators),
    };
  } catch (error) {
    console.error('Failed to parse routesPageConfig', error);
    return {};
  }
}

function submitForm(form: HTMLFormElement): void {
  if (typeof form.requestSubmit === 'function') {
    form.requestSubmit();
  } else {
    form.submit();
  }
}

export function getMultiValueParams(params: URLSearchParams, paramName: string): string[] {
  return parseCsvParam(params, paramName);
}

function setMultiValueParam(
  params: URLSearchParams,
  paramName: string,
  values: readonly string[],
): void {
  params.delete(paramName);
  if (values.length > 0) {
    params.set(paramName, values.join(','));
  }
}

export function buildFilterRemovalUrl(
  currentHref: string,
  type: string | undefined,
  value: string | undefined,
): string {
  const url = new URL(currentHref, window.location.origin);
  const params = url.searchParams;

  if (type === 'matched') {
    params.delete('matched');
  } else if (type === 'q') {
    params.delete('q');
  } else if (type === 'operator') {
    setMultiValueParam(
      params,
      'atlas_operator',
      getMultiValueParams(params, 'atlas_operator').filter((operator) => operator !== value),
    );
  } else if (type === 'osmOperator') {
    setMultiValueParam(
      params,
      'osm_operator',
      getMultiValueParams(params, 'osm_operator').filter((operator) => operator !== value),
    );
  }

  params.delete('page');
  const query = params.toString();
  return `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
}

export function updateActiveFiltersUI(configInput?: RoutesPageConfig): void {
  const config = configInput ?? activePageConfig ?? parseRoutesPageConfig();
  const container = byId('activeFilters');
  const label = byId('headerSummaryFiltersLabel');
  const clearAll = byId('clearAllFilters');
  const panel = byId('headerSummaryFiltersPanel');

  if (!container) return;

  const filterGroups: string[] = [];
  let activeFilterCount = 0;

  if (config.matchedFilter && config.matchedFilter !== 'all') {
    const matchLabel =
      config.matchFilterLabels?.[config.matchedFilter] ?? config.matchedFilter;
    filterGroups.push(
      buildRemovableChip({
        label: `Status: ${matchLabel}`,
        badgeClass:
          config.matchedFilter === 'matched' ? 'filter-chip-matched' : 'filter-chip-unmatched',
        data: { type: 'matched', value: config.matchedFilter },
        removeLabel: 'Remove route status filter',
      }),
    );
    activeFilterCount += 1;
  }

  const atlasOperators = config.selectedAtlasOperators ?? [];
  if (atlasOperators.length > 0) {
    const atlasOperatorChips = atlasOperators.map((op) =>
      buildRemovableChip({
        label: `ATLAS Operator: ${op}`,
        badgeClass: 'filter-chip-operator',
        data: { type: 'operator', value: op },
        removeLabel: `Remove ATLAS operator ${op}`,
      }),
    );
    filterGroups.push(buildOrGroupHtml(atlasOperatorChips));
    activeFilterCount += atlasOperatorChips.length;
  }

  const osmOperators = config.selectedOsmOperators ?? [];
  if (osmOperators.length > 0) {
    const osmOperatorChips = osmOperators.map((op) =>
      buildRemovableChip({
        label: `OSM Route Operator: ${op}`,
        badgeClass: 'filter-chip-osm',
        data: { type: 'osmOperator', value: op },
        removeLabel: `Remove OSM route operator ${op}`,
      }),
    );
    filterGroups.push(buildOrGroupHtml(osmOperatorChips));
    activeFilterCount += osmOperatorChips.length;
  }

  if (config.q) {
    filterGroups.push(
      buildRemovableChip({
        label: `Search: ${config.q}`,
        badgeClass: 'filter-chip-secondary',
        data: { type: 'q', value: config.q },
        removeLabel: 'Remove route search filter',
      }),
    );
    activeFilterCount += 1;
  }

  if (filterGroups.length > 0) {
    container.innerHTML = joinWithAndHtml(filterGroups);
    if (label) label.textContent = `Filters: ${activeFilterCount} active`;
    if (clearAll) clearAll.classList.remove('d-none');
    if (panel) panel.classList.remove('d-none');
  } else {
    container.innerHTML =
      '<span class="badge filter-chip-badge filter-chip-secondary">All entries</span>';
    if (label) label.textContent = 'Filters: None (All entries)';
    if (clearAll) clearAll.classList.add('d-none');
    if (panel) panel.classList.add('d-none');
  }
}

function getMainMapBaseUrl(config: RoutesPageConfig): string {
  return config.mainMapUrl || '/';
}

// The main map's link to one stop, with its popup open (?sloid= / ?osm=).
function mainMapStopUrl(
  config: RoutesPageConfig,
  type: string,
  ref: string | number | null | undefined,
): string | null {
  const params = stopParams(type, ref);
  return params ? `${getMainMapBaseUrl(config)}?${encodeParams(params)}` : null;
}

// Route stops name their source stop; context rows name their stop row.
function stopPopupParams(entity: MapEntity): QueryParams | null {
  const ref = entity.popupRef;
  if (!ref) return null;
  const params: QueryParams =
    ref.id != null
      ? { stop_id: ref.id }
      : ref.sloid
        ? { sloid: ref.sloid }
        : ref.osm_node_id
          ? { osm_node_id: ref.osm_node_id }
          : {};
  if (Object.keys(params).length === 0) return null;
  params.view_type = entity.entityType;
  return params;
}

function renderStopPopup(
  payload: StopPopupResponse | StopData | null | undefined,
  entityType: EntityType,
  config: RoutesPageConfig,
): string {
  const stop: StopData | undefined =
    payload && 'stop' in payload ? payload.stop : (payload ?? undefined);
  if (!stop) {
    throw new Error('The popup endpoint returned no stop data.');
  }
  const viewType: 'atlas' | 'osm' = entityType === 'osm' ? 'osm' : 'atlas';
  const options: PopupRenderOptions = {
    enableFilterLinks: false,
    enableRouteLinks: false,
    permalinks: true,
    mainMapUrl: (type, ref) => mainMapStopUrl(config, type, ref),
  };
  return generatePopupHtml(stop, viewType, options);
}

function parseRouteMapPayload(
  responseData: ViewportDataResponse | null | undefined,
): ViewportStopRow[] {
  if (!responseData) return [];
  if (Array.isArray(responseData)) return responseData;
  return Array.isArray(responseData.stops) ? responseData.stops : [];
}

function getMarkerMode(zoom: number): 'label' | 'circle' {
  return Number(zoom) >= AppConstants.MAP.LABEL_ICON_MIN_ZOOM ? 'label' : 'circle';
}

function comparisonStopKey(side: 'gtfs' | 'osm', stop: ComparisonStopCall): string {
  return `${side}:${stop.stop_ids?.[0] ?? stop.id ?? ''}`;
}

function toMutablePoints(points: readonly LatLngTuple[]): [number, number][] {
  return points.map(([lat, lon]) => [lat, lon]);
}

function setMapStatus(mapElement: HTMLElement, text: string, isError: boolean): void {
  const shell = mapElement.closest('.route-card__map-shell');
  if (!shell) return;

  let status = shell.querySelector<HTMLElement>('.route-card__map-status');
  if (!status) {
    status = document.createElement('div');
    status.className = 'route-card__map-status';
    shell.insertBefore(status, mapElement);
  }

  status.textContent = text;
  status.classList.toggle('route-card__map-status--error', isError);
  status.classList.toggle('d-none', !text);
}

function initRouteOperatorDropdown(
  spec: RouteOperatorDropdownSpec,
  form: HTMLFormElement | null,
  cleanups: Array<() => void>,
): OperatorDropdown | null {
  const container = byId(spec.containerId);
  if (!container) return null;

  const hiddenInput = byId<HTMLInputElement>(spec.hiddenInputId);
  const syncInput = (selected: string[]): void => {
    if (hiddenInput) hiddenInput.value = selected.join(',');
  };

  const dropdown = new OperatorDropdown(container, {
    ...(spec.apiUrl ? { apiUrl: spec.apiUrl } : {}),
    placeholder: spec.placeholder,
    multiple: true,
    onSelectionChange: syncInput,
  });

  dropdown.setSelection(spec.initialSelection);
  syncInput(spec.initialSelection);
  cleanups.push(() => dropdown.destroy());

  const initialCsv = spec.initialSelection.join(',');
  const dropdownEl = byId(spec.dropdownId);
  if (dropdownEl && form) {
    const onHide = (): void => {
      if (dropdown.getSelection().join(',') !== initialCsv) {
        submitForm(form);
      }
    };
    dropdownEl.addEventListener('hide.bs.dropdown', onHide);
    cleanups.push(() => dropdownEl.removeEventListener('hide.bs.dropdown', onHide));
  }

  return dropdown;
}

function initStatusFilter(form: HTMLFormElement | null, cleanups: Array<() => void>): void {
  const hiddenInput = byId<HTMLInputElement>('routesMatchedInput');
  const checkboxes = Array.from(
    document.querySelectorAll<HTMLInputElement>('.routes-status-checkbox'),
  );
  const statusAll = byId<HTMLInputElement>('matchedAll');
  const statusMatched = byId<HTMLInputElement>('matchedOnly');
  const statusUnmatched = byId<HTMLInputElement>('unmatchedOnly');
  const statusUnmatchedGtfs = byId<HTMLInputElement>('unmatchedGtfsOnly');
  const statusUnmatchedOsm = byId<HTMLInputElement>('unmatchedOsmOnly');

  if (
    !form ||
    !hiddenInput ||
    checkboxes.length === 0 ||
    !statusAll ||
    !statusMatched ||
    !statusUnmatched ||
    !statusUnmatchedGtfs ||
    !statusUnmatchedOsm
  ) {
    return;
  }

  const syncSelection = (value: string): void => {
    const normalizedValue = value || 'all';
    hiddenInput.value = normalizedValue;
    statusAll.checked = normalizedValue === 'all';
    statusMatched.checked = normalizedValue === 'matched';
    statusUnmatched.checked = normalizedValue === 'unmatched';
    statusUnmatchedGtfs.checked =
      normalizedValue === 'unmatched' || normalizedValue === 'unmatched_gtfs';
    statusUnmatchedOsm.checked =
      normalizedValue === 'unmatched' || normalizedValue === 'unmatched_osm';
  };

  syncSelection(hiddenInput.value);

  for (const checkbox of checkboxes) {
    const onChange = (): void => {
      let nextValue = hiddenInput.value || 'all';

      if (checkbox === statusAll) {
        nextValue = 'all';
      } else if (checkbox === statusMatched) {
        nextValue = checkbox.checked ? 'matched' : 'all';
      } else if (checkbox === statusUnmatched) {
        nextValue = checkbox.checked ? 'unmatched' : 'all';
      } else if (checkbox === statusUnmatchedGtfs) {
        if (checkbox.checked) {
          nextValue = statusUnmatchedOsm.checked ? 'unmatched' : 'unmatched_gtfs';
        } else {
          nextValue = statusUnmatchedOsm.checked ? 'unmatched_osm' : 'all';
        }
      } else if (checkbox === statusUnmatchedOsm) {
        if (checkbox.checked) {
          nextValue = statusUnmatchedGtfs.checked ? 'unmatched' : 'unmatched_osm';
        } else {
          nextValue = statusUnmatchedGtfs.checked ? 'unmatched_gtfs' : 'all';
        }
      }

      syncSelection(nextValue);
      submitForm(form);
    };
    checkbox.addEventListener('change', onChange);
    cleanups.push(() => checkbox.removeEventListener('change', onChange));
  }
}

// A matched route compares both sides, so its two detail cards open and close together.
function bindPairedRouteMeta(): () => void {
  const onToggle = (event: Event): void => {
    const meta = event.target instanceof HTMLDetailsElement ? event.target : null;
    if (!meta || !meta.classList.contains('route-meta')) return;
    const header = meta.closest('.route-card__header--matched');
    if (!header) return;
    for (const other of header.querySelectorAll<HTMLDetailsElement>('.route-meta')) {
      if (other !== meta && other.open !== meta.open) {
        other.open = meta.open;
      }
    }
  };
  document.addEventListener('toggle', onToggle, true);
  return () => document.removeEventListener('toggle', onToggle, true);
}

function bindSearchHint(): () => void {
  const input = byId<HTMLInputElement>('routesSearchInput');
  const hint = byId('routesSearchHint');
  if (!input || !hint) return () => {};

  let hideTimer: ReturnType<typeof setTimeout> | null = null;

  const clearHideTimer = (): void => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const showHint = (): void => {
    clearHideTimer();
    hint.classList.remove('d-none');
  };

  const hideHintSoon = (): void => {
    clearHideTimer();
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hint.classList.add('d-none');
    }, 120);
  };

  input.addEventListener('focus', showHint);
  input.addEventListener('blur', hideHintSoon);
  input.addEventListener('mouseenter', showHint);
  input.addEventListener('mouseleave', hideHintSoon);

  return () => {
    clearHideTimer();
    input.removeEventListener('focus', showHint);
    input.removeEventListener('blur', hideHintSoon);
    input.removeEventListener('mouseenter', showHint);
    input.removeEventListener('mouseleave', hideHintSoon);
  };
}

// The page scrolls past a preview map; the wheel zooms it only after a click
// on the map, until the pointer leaves. A hint explains this on wheel.
function guardWheelZoom(map: L.Map, mapElement: HTMLElement): () => void {
  const shell = mapElement.closest('.route-card__map-shell');
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  if (!map.scrollWheelZoom) return () => {};

  const clearHintTimer = (): void => {
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
  };

  const enable = (): void => {
    map.scrollWheelZoom.enable();
    if (shell) shell.classList.remove('is-wheel-hint');
  };
  const disable = (): void => {
    map.scrollWheelZoom.disable();
  };
  const hint = (): void => {
    if (map.scrollWheelZoom.enabled() || !shell) return;
    shell.classList.add('is-wheel-hint');
    clearHintTimer();
    hintTimer = setTimeout(() => {
      hintTimer = null;
      shell.classList.remove('is-wheel-hint');
    }, 1500);
  };

  mapElement.addEventListener('click', enable);
  mapElement.addEventListener('mouseleave', disable);
  mapElement.addEventListener('wheel', hint, { passive: true });
  return () => {
    clearHintTimer();
    mapElement.removeEventListener('click', enable);
    mapElement.removeEventListener('mouseleave', disable);
    mapElement.removeEventListener('wheel', hint);
  };
}

// The card's "Main map" link opens the main map on the variants this map
// shows, with the routes page's keys (?gtfs_variant= / ?osm_variant=): a
// route filter narrowed to them, at this map's view. A comparison sets
// mapState.mainMapVariants; otherwise the panel's own variants are used.
function followMainMapLink(
  mapState: RouteMapState,
  mapElement: HTMLElement,
  config: RoutesPageConfig,
): () => void {
  const shell = mapElement.closest('.route-card__map-shell');
  const link = shell?.querySelector<HTMLAnchorElement>('.variant-map__main-map') ?? null;
  const panel = mapElement.closest<HTMLElement>('.route-card__panel--map');
  if (!link) return () => {};

  const update = (): void => {
    const variants = mapState.mainMapVariants ?? {
      gtfs_variant: panel?.dataset.gtfsVariant || null,
      osm_variant: panel?.dataset.osmVariant || null,
    };
    const query = encodeParams({
      gtfs_variant: variants.gtfs_variant,
      osm_variant: variants.osm_variant,
    });
    let hash = '';
    try {
      hash = currentMapHash(mapState.map);
    } catch {
      hash = ''; // no view yet
    }
    link.href = `${getMainMapBaseUrl(config)}${query ? `?${query}` : ''}${hash}`;
  };

  mapState.updateMainMapLink = update;
  mapState.map.on('moveend', update);
  update();
  return () => {
    mapState.map.off('moveend', update);
  };
}

/** Ring the stops of a hovered comparison row; a click also zooms to them. */
function highlightStops(
  mapState: RouteMapState,
  points: readonly [number, number][] | null | undefined,
  reveal: boolean,
): void {
  if (!mapState.highlightLayer) return;
  const leaflet = getLeaflet();
  mapState.highlightLayer.clearLayers();
  const validPoints = points ?? [];
  for (const point of validPoints) {
    mapState.highlightLayer.addLayer(
      leaflet.circleMarker(point, {
        radius: 14,
        weight: 3,
        color: AppConstants.COLORS.GTFS_MATCHED,
        fill: false,
        interactive: false,
      }),
    );
  }
  if (reveal && validPoints.length > 0) {
    const mutablePoints: [number, number][] = validPoints.map(([lat, lon]) => [lat, lon]);
    const center = leaflet.latLngBounds(mutablePoints).getCenter();
    mapState.map.setView(center, Math.max(mapState.map.getZoom(), 16));
  }
}

/**
 * The stop list, drawn on the map. Marker colours stay those of stop
 * matching, as on the main map; the comparison adds marks of its own: a solid
 * line joins the same stop in both variants, a dashed line the same station
 * at another platform, and a dashed ring circles a stop the other variant
 * does not have. A thin line joins each stop to its own stop matches; a
 * match that neither variant calls at is returned, to be drawn faded. All
 * marks are drawn over the stops and not clickable, so a click reaches the
 * stop's popup.
 */
function drawComparisonMarks(
  mapState: RouteMapState,
  comparison: VariantStopComparison | RouteComparisonResponse | null | undefined,
): MapEntity[] {
  const rows = comparison?.rows ?? [];
  if (rows.length === 0) return [];

  const leaflet = getLeaflet();
  const colors = AppConstants.COLORS;
  const positionOf = (
    stop: { lat?: number | null; lon?: number | null } | null | undefined,
  ): LatLngTuple | null => (stop ? finitePosition(stop.lat, stop.lon) : null);

  const classified = rows.map((row) => ({ row, kind: classifyComparisonRow(row) }));
  // A variant listed on its own has nothing to compare with.
  const compared = rows.some((row) => Boolean(row.gtfs)) && rows.some((row) => Boolean(row.osm));
  const shared = new Set<string>();
  for (const { row, kind } of classified) {
    if (isSharedComparisonRow(kind)) {
      if (row.gtfs) shared.add(comparisonStopKey('gtfs', row.gtfs));
      if (row.osm) shared.add(comparisonStopKey('osm', row.osm));
    }
  }

  const drawn = new Set<string>();
  const draw = (key: string, layer: L.Layer): void => {
    if (drawn.has(key)) return;
    drawn.add(key);
    mapState.linesLayer.addLayer(layer);
  };

  for (const { row, kind } of classified) {
    const gtfs = positionOf(row.gtfs);
    const osm = positionOf(row.osm);
    if (isSharedComparisonRow(kind) && gtfs && osm) {
      draw(
        `line:${gtfs.join(',')}:${osm.join(',')}`,
        leaflet.polyline(
          [
            [gtfs[0], gtfs[1]],
            [osm[0], osm[1]],
          ],
          kind === 'matched'
            ? { color: colors.LINE_ATLAS_OSM, weight: 2, opacity: 0.8, interactive: false }
            : {
                color: colors.NOT_SHARED,
                weight: 2,
                opacity: 0.9,
                dashArray: '4,4',
                interactive: false,
              },
        ),
      );
    }
    if (!compared || isSharedComparisonRow(kind)) continue;

    const sides: readonly (readonly ['gtfs' | 'osm', LatLngTuple | null])[] = [
      ['gtfs', gtfs],
      ['osm', osm],
    ];
    for (const [side, pos] of sides) {
      const stop = row[side];
      if (!pos || !stop || shared.has(comparisonStopKey(side, stop))) continue;
      draw(
        `ring:${comparisonStopKey(side, stop)}`,
        leaflet.circleMarker([pos[0], pos[1]], {
          radius: 10,
          weight: 2,
          color: colors.NOT_SHARED,
          dashArray: '3,3',
          fill: false,
          interactive: false,
        }),
      );
    }
  }

  const onMap = new Set<string>();
  for (const row of rows) {
    for (const side of ['gtfs', 'osm'] as const) {
      const stop = row[side];
      if (stop?.source_id) {
        onMap.add(`${STOP_TYPE[side]}:${stop.source_id}`);
      }
    }
  }

  const faded = new Map<string, MapEntity>();
  for (const { row, kind } of classified) {
    for (const side of ['gtfs', 'osm'] as const) {
      const stop = row[side];
      const from = positionOf(stop);
      if (!stop || !from) continue;

      const otherSide = OTHER_SIDE[side];
      const other = STOP_TYPE[otherSide];
      for (const partner of stop.partners ?? []) {
        const to = positionOf(partner);
        // The same stop in both variants: its solid line already joins them.
        if (!to || (kind === 'matched' && row[otherSide]?.source_id === partner.stop_id)) continue;

        const partnerKey = `${other}:${partner.stop_id}`;
        const stopKey = `${STOP_TYPE[side]}:${stop.source_id ?? ''}`;
        draw(
          `match:${[stopKey, partnerKey].sort().join('|')}`,
          leaflet.polyline(
            [
              [from[0], from[1]],
              [to[0], to[1]],
            ],
            { color: colors.LINE_ATLAS_OSM, weight: 1.5, opacity: 0.5, interactive: false },
          ),
        );

        if (onMap.has(partnerKey) || faded.has(partnerKey)) continue;
        const entity = stopEntity(
          other,
          {},
          {
            identifier: partner.stop_id,
            position: to,
            status: 'matched',
            emphasis: 'subdued',
            popupRef:
              other === 'atlas' ? { sloid: partner.stop_id } : { osm_node_id: partner.stop_id },
          },
        );
        if (entity) faded.set(partnerKey, entity);
      }
    }
  }

  return Array.from(faded.values());
}

// Encoded as the server's canonical URLs (safe=','), so a reload does not
// redirect.
function variantQuery(panel: HTMLElement): string {
  return encodeParams(
    {
      gtfs_variant: panel.dataset.gtfsVariant || null,
      osm_variant: panel.dataset.osmVariant || null,
    },
    ',',
  );
}

function findLinkedVariant(panels: readonly HTMLDetailsElement[]): {
  requested: boolean;
  panel: HTMLDetailsElement | null;
} {
  const params = new URLSearchParams(window.location.search);
  const gtfsVariant = params.get('gtfs_variant');
  const osmVariant = params.get('osm_variant');
  if (!gtfsVariant && !osmVariant) return { requested: false, panel: null };

  const panel =
    panels.find(
      (candidate) =>
        (!gtfsVariant || candidate.dataset.gtfsVariant === gtfsVariant) &&
        (!osmVariant || candidate.dataset.osmVariant === osmVariant),
    ) ?? null;
  return { requested: true, panel };
}

export function initRoutesPage(configOverride?: RoutesPageConfig): RoutesPageController {
  const config = configOverride ?? parseRoutesPageConfig();
  activePageConfig = config;

  const cleanups: Array<() => void> = [];
  const routeMaps = new Map<HTMLElement, RouteMapState>();
  // One controller for every route map: a stop loaded on one map opens at once on another.
  let stopPopupController: MapPopupControllerInstance<
    StopPopupResponse,
    string,
    L.Popup,
    PopupMarker<L.Popup>
  > | null = null;
  let headerSummaryController: HeaderSummaryController | null = null;
  let destroyed = false;

  function getStopPopupController(): MapPopupControllerInstance<
    StopPopupResponse,
    string,
    L.Popup,
    PopupMarker<L.Popup>
  > {
    if (!stopPopupController) {
      stopPopupController = createMapPopupController<
        StopPopupResponse,
        string,
        L.Popup,
        PopupMarker<L.Popup>
      >({
        cache: 'payload',
        // Redraws replace markers; keep loaded stops for the replacements.
        retainCacheOnDetach: true,
        errorContent:
          '<div class="popup-error">Unable to load stop details. Click the marker to retry.</div>',
        onError: (error) => {
          console.error('Failed to load stop popup:', error);
        },
      });
    }
    return stopPopupController;
  }

  function createStopPopupBinder(mapState: RouteMapState) {
    return (marker: RouteStopMarker, entity: MapEntity): void => {
      const params = stopPopupParams(entity);
      if (!params) return;
      mapState.popupMarkers.push({ marker, key: entity.key });
      getStopPopupController().attach(marker as unknown as PopupMarker<L.Popup>, {
        key: entity.key,
        load: (context) => fetchApi('/api/stop_popup', params, { signal: context.signal }),
        render: (payload) => renderStopPopup(payload, entity.entityType, config),
        createPopup: (content) => {
          const mapHeight =
            typeof mapState.map.getSize === 'function' ? mapState.map.getSize().y : 400;
          return createPopupWithOptions(content, {
            autoClose: true,
            closeOnClick: true,
            autoPan: true,
            autoPanPaddingTopLeft: POPUP_PAN_TOP_LEFT,
            autoPanPaddingBottomRight: POPUP_PAN_BOTTOM_RIGHT,
            stopPopupMapShare: 0.9,
            maxHeight: Math.max(
              160,
              mapHeight - POPUP_PAN_TOP_LEFT[1] - POPUP_PAN_BOTTOM_RIGHT[1] - 32,
            ),
          });
        },
      });
    };
  }

  // Detaches the stop popups before a redraw and returns the open one's key.
  function detachStopPopups(mapState: RouteMapState): string | null {
    let openKey: string | null = null;
    for (const entry of mapState.popupMarkers) {
      if (typeof entry.marker.isPopupOpen === 'function' && entry.marker.isPopupOpen()) {
        openKey = entry.key;
      }
      if (stopPopupController) {
        stopPopupController.detach(entry.marker as unknown as PopupMarker<L.Popup>);
      }
    }
    mapState.popupMarkers = [];
    return openKey;
  }

  function reopenStopPopup(mapState: RouteMapState, key: string | null): void {
    if (key == null || !stopPopupController) return;
    const entry = mapState.popupMarkers.find((candidate) => candidate.key === key);
    if (entry) {
      void stopPopupController.open(entry.marker as unknown as PopupMarker<L.Popup>);
    }
  }

  function addContextStops(mapState: RouteMapState): void {
    if (!mapState.showContext || mapState.contextStops.length === 0) return;

    const sourceIds = new Set<string>();
    const source = mapState.source;
    if (source) {
      for (const groups of [source.gtfs_uic_groups, source.osm_uic_groups]) {
        for (const group of groups ?? []) {
          for (const member of group.members ?? []) {
            if (member.stop_id != null) sourceIds.add(String(member.stop_id));
          }
        }
      }
      // Partners drawn faded by drawComparisonMarks are not drawn again.
      for (const row of source.stop_comparison?.rows ?? []) {
        for (const stop of [row.gtfs, row.osm]) {
          for (const partner of stop?.partners ?? []) {
            sourceIds.add(String(partner.stop_id));
          }
        }
      }
    }

    const stops = mapState.contextStops.filter(
      (stop) => !sourceIds.has(String(stop.sloid)) && !sourceIds.has(String(stop.osm_node_id)),
    );
    const snapshot = adaptStops(stops, { emphasis: 'subdued' });
    renderEntities(snapshot.entities, mapState.markersLayer, {
      map: mapState.map,
      zoom: mapState.map.getZoom(),
      overlap: false,
      bindPopup: mapState.bindPopup,
    });
  }

  function renderMapSnapshot(mapState: RouteMapState): LatLngTuple[] {
    if (!mapState.source) return [];
    const snapshot = adaptRouteDirection(mapState.source);
    const openPopupKey = detachStopPopups(mapState);
    mapState.markersLayer.clearLayers();
    mapState.linesLayer.clearLayers();

    renderEntities(snapshot.entities, mapState.markersLayer, {
      map: mapState.map,
      zoom: mapState.map.getZoom(),
      overlap: false,
      bindPopup: mapState.bindPopup,
    });
    const partners = drawComparisonMarks(mapState, mapState.source.stop_comparison);
    renderEntities(partners, mapState.markersLayer, {
      map: mapState.map,
      zoom: mapState.map.getZoom(),
      overlap: false,
      bindPopup: mapState.bindPopup,
    });
    addContextStops(mapState);
    reopenStopPopup(mapState, openPopupKey);
    return snapshot.entities.map((entity) => entity.sourcePosition);
  }

  function loadContextMarkers(
    mapElement: HTMLElement,
    mapState: RouteMapState,
    points: readonly LatLngTuple[],
  ): void {
    if (points.length === 0) return;

    if (mapState.contextController) mapState.contextController.abort();
    const controller = new AbortController();
    mapState.contextController = controller;
    const sequence = ++mapState.contextSequence;

    const bounds = getLeaflet().latLngBounds(toMutablePoints(points));
    const pad = 0.01; // roughly 1km

    fetchApi(
      '/api/data',
      {
        min_lat: bounds.getSouth() - pad,
        max_lat: bounds.getNorth() + pad,
        min_lon: bounds.getWest() - pad,
        max_lon: bounds.getEast() + pad,
        limit: 'all',
      },
      { signal: controller.signal },
    )
      .then((data) => {
        if (destroyed || sequence !== mapState.contextSequence || !mapState.showContext) return;
        mapState.contextStops = parseRouteMapPayload(data);
        renderMapSnapshot(mapState);
        setMapStatus(mapElement, '', false);
      })
      .catch((error: unknown) => {
        if (destroyed || isAbortError(error)) return;
        if (sequence !== mapState.contextSequence || !mapState.showContext) return;
        setMapStatus(mapElement, 'Could not load surrounding map context.', true);
        console.error('Failed to load route context', error);
      })
      .finally(() => {
        if (mapState.contextController === controller) {
          mapState.contextController = null;
        }
      });
  }

  function toggleContext(btn: HTMLElement): void {
    const mapIndex = btn.dataset.mapIndex;
    if (!mapIndex) return;
    const mapElement = byId(`routeMap${mapIndex}`);
    if (!mapElement) return;

    const mapState = routeMaps.get(mapElement);
    if (!mapState) return;

    mapState.showContext = !mapState.showContext;

    if (mapState.showContext) {
      btn.innerHTML = '<i class="fas fa-eye-slash" aria-hidden="true"></i> Hide other markers';
      btn.setAttribute('aria-pressed', 'true');

      if (mapState.source) {
        const points: LatLngTuple[] = [];
        for (const groups of [mapState.source.gtfs_uic_groups, mapState.source.osm_uic_groups]) {
          for (const group of groups ?? []) {
            for (const member of group.members ?? []) {
              const pos = finitePosition(member.lat, member.lon);
              if (pos) points.push(pos);
            }
          }
        }
        loadContextMarkers(mapElement, mapState, points);
      }
    } else {
      mapState.contextSequence += 1;
      if (mapState.contextController) {
        mapState.contextController.abort();
        mapState.contextController = null;
      }
      mapState.contextStops = [];
      setMapStatus(mapElement, '', false);
      btn.innerHTML = '<i class="fas fa-eye" aria-hidden="true"></i> See other markers';
      btn.setAttribute('aria-pressed', 'false');
      renderMapSnapshot(mapState);
    }
  }

  function createRouteMap(mapElement: HTMLElement): RouteMapState {
    const core = createMapCore({
      container: mapElement,
      view: {
        center: AppConstants.MAP.DEFAULT_CENTER,
        zoom: AppConstants.MAP.DEFAULT_ZOOM,
      },
      mapOptions: {
        minZoom: AppConstants.MAP.MIN_ZOOM,
        maxZoom: AppConstants.MAP.MAX_ZOOM,
        maxBounds: AppConstants.MAP.MAX_BOUNDS,
        maxBoundsViscosity: 1.0,
        zoomControl: true,
        scrollWheelZoom: false,
      },
      baseLayers: () => {
        const layers = createBaseTileLayers();
        return {
          OpenStreetMap: layers.osm,
          Transport: layers.transport,
          Satellite: layers.satellite,
        };
      },
      layerGroups: {
        markers: true,
        lines: true,
        highlight: true,
      },
      controls: {
        layers: { position: 'bottomleft' },
      },
    });

    const mapInstance = core.map;
    const mapState: RouteMapState = {
      core,
      map: mapInstance,
      markersLayer: core.layers.markers,
      linesLayer: core.layers.lines,
      highlightLayer: core.layers.highlight ?? null,
      loaded: false,
      loading: false,
      contextSequence: 0,
      contextController: null,
      source: null,
      contextStops: [],
      showContext: false,
      markerMode: getMarkerMode(mapInstance.getZoom()),
      popupMarkers: [],
      mainMapVariants: null,
      comparisonBounds: null,
      resizeTimer: null,
      bindPopup: () => {},
      cleanup: () => {},
    };

    const refreshMarkersAtZoomThreshold = (): void => {
      const nextMode = getMarkerMode(mapState.map.getZoom());
      if (mapState.markerMode === nextMode) return;
      mapState.markerMode = nextMode;
      if (mapState.source) renderMapSnapshot(mapState);
    };

    mapState.bindPopup = createStopPopupBinder(mapState);
    mapInstance.on('zoomend', refreshMarkersAtZoomThreshold);
    const removeMainMapLink = followMainMapLink(mapState, mapElement, config);
    const removeWheelGuard = guardWheelZoom(mapInstance, mapElement);
    // The map card follows the height of the stop list, e.g. when a fold opens.
    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            mapInstance.invalidateSize();
          })
        : null;
    if (resizeObserver) resizeObserver.observe(mapElement);

    mapState.cleanup = () => {
      mapInstance.off('zoomend', refreshMarkersAtZoomThreshold);
      removeMainMapLink();
      removeWheelGuard();
      if (resizeObserver) resizeObserver.disconnect();
    };

    return mapState;
  }

  function loadRouteMapData(mapElement: HTMLElement, mapState: RouteMapState): void {
    mapState.loading = true;
    setMapStatus(mapElement, 'Loading route points on map...', false);

    const mapIndex = mapElement.dataset.mapIndex;
    const scriptElement = mapIndex
      ? document.querySelector<HTMLScriptElement>(
          `script.variant-data[data-map-index="${mapIndex}"]`,
        )
      : null;

    if (!scriptElement?.textContent) {
      setMapStatus(mapElement, 'Could not load route map data.', true);
      mapState.loading = false;
      return;
    }

    try {
      const directionData = JSON.parse(scriptElement.textContent) as RouteVariantPayload;
      mapState.source = directionData;
      const points = renderMapSnapshot(mapState);

      if (points.length === 0) {
        setMapStatus(
          mapElement,
          'No geolocated route points were returned for this variant.',
          false,
        );
      } else {
        setMapStatus(mapElement, '', false);
        const bounds = getLeaflet().latLngBounds(toMutablePoints(points));
        mapState.map.fitBounds(bounds, FIT_OPTIONS);
      }
      mapState.loaded = true;
    } catch (error) {
      setMapStatus(mapElement, 'Could not load route map data.', true);
      console.error('Failed to parse inline variant data', error);
    } finally {
      mapState.loading = false;
    }
  }

  function ensureMapLoadedForPanel(panel: HTMLDetailsElement): void {
    const mapElement = panel.querySelector<HTMLElement>('.route-card__map');
    if (!mapElement) return;

    let mapState = routeMaps.get(mapElement);
    if (!mapState) {
      mapState = createRouteMap(mapElement);
      routeMaps.set(mapElement, mapState);
    }

    mapState.map.invalidateSize();

    if (mapState.comparisonBounds) {
      mapState.map.fitBounds(mapState.comparisonBounds, FIT_OPTIONS);
      mapState.comparisonBounds = null;
    }

    if (!mapState.loaded) {
      loadRouteMapData(mapElement, mapState);
      return;
    }

    if (mapState.resizeTimer !== null) {
      clearTimeout(mapState.resizeTimer);
    }
    const activeMapState = mapState;
    activeMapState.resizeTimer = setTimeout(() => {
      activeMapState.resizeTimer = null;
      activeMapState.map.invalidateSize();
    }, 120);
  }

  function initRouteMapPanels(): void {
    const panels = document.querySelectorAll<HTMLDetailsElement>('.route-card__panel--map');
    for (const panel of panels) {
      const onToggle = (): void => {
        if (panel.open) {
          ensureMapLoadedForPanel(panel);
        }
      };
      panel.addEventListener('toggle', onToggle);
      cleanups.push(() => panel.removeEventListener('toggle', onToggle));
    }

    const onContextClick = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const btn = target?.closest<HTMLElement>('.toggle-context-btn');
      if (btn) toggleContext(btn);
    };
    document.addEventListener('click', onContextClick);
    cleanups.push(() => document.removeEventListener('click', onContextClick));

    const onPopupCopyClick = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest<HTMLElement>('.popup-copy-link');
      if (!button) return;
      const type = button.getAttribute('data-permalink-type');
      const ref = button.getAttribute('data-permalink-ref');
      if (!type || !ref) return;
      const relative = mainMapStopUrl(config, type, ref);
      if (!relative) return;
      void copyLink(button, new URL(relative, window.location.origin).href);
    };
    document.addEventListener('click', onPopupCopyClick);
    cleanups.push(() => document.removeEventListener('click', onPopupCopyClick));

    const onComparisonChange = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      const panel = target?.closest<HTMLDetailsElement>('.route-card__panel--map');
      if (!panel) return;
      const mapElement = panel.querySelector<HTMLElement>('.route-card__map');
      if (!mapElement) return;
      const mapState = routeMaps.get(mapElement);
      if (!mapState) return;

      mapState.contextSequence += 1;
      if (mapState.contextController) {
        mapState.contextController.abort();
        mapState.contextController = null;
      }
      mapState.contextStops = [];

      const comparison = (event as CustomEvent<RouteComparisonResponse | null>).detail;
      mapState.mainMapVariants = comparison
        ? {
            gtfs_variant: comparison.gtfs?.source_itinerary_id || null,
            osm_variant: comparison.osm?.source_itinerary_id || null,
          }
        : null;
      mapState.updateMainMapLink?.();

      if (!comparison) {
        mapState.comparisonBounds = null;
        loadRouteMapData(mapElement, mapState);
        return;
      }

      const comparisonRows = comparison.rows ?? [];
      const directionData: RouteVariantPayload = {
        stop_comparison: comparison,
        gtfs_uic_groups: [
          {
            members: comparisonRows
              .filter(
                (row): row is ComparisonRow & { gtfs: ComparisonStopCall } => Boolean(row.gtfs),
              )
              .map((row) => ({
                stop_id: row.gtfs.stop_ids?.[0] ?? String(row.gtfs.id ?? ''),
                lat: row.gtfs.lat,
                lon: row.gtfs.lon,
                // Stop matching, as on the main map; the comparison draws its own marks.
                stop_type: row.gtfs.stop_type || 'atlas_unmatched',
              })),
          },
        ],
        osm_uic_groups: [
          {
            members: comparisonRows
              .filter(
                (row): row is ComparisonRow & { osm: ComparisonStopCall } => Boolean(row.osm),
              )
              .map((row) => ({
                stop_id: row.osm.stop_ids?.[0] ?? String(row.osm.id ?? ''),
                lat: row.osm.lat,
                lon: row.osm.lon,
                stop_type: row.osm.stop_type || 'osm_unmatched',
              })),
          },
        ],
      };

      mapState.source = directionData;
      const points = renderMapSnapshot(mapState);
      setMapStatus(
        mapElement,
        points.length > 0 ? '' : 'No geolocated stops in this comparison.',
        false,
      );
      if (points.length > 0) {
        const bounds = getLeaflet().latLngBounds(toMutablePoints(points));
        if (panel.open) mapState.map.fitBounds(bounds, FIT_OPTIONS);
        else mapState.comparisonBounds = bounds;
        if (mapState.showContext) loadContextMarkers(mapElement, mapState, points);
      }
    };
    document.addEventListener('routecomparisonchange', onComparisonChange);
    cleanups.push(() => document.removeEventListener('routecomparisonchange', onComparisonChange));

    const panelMapState = (event: Event): RouteMapState | null => {
      const target = event.target instanceof Element ? event.target : null;
      const panel = target?.closest('.route-card__panel--map');
      const mapElement = panel?.querySelector<HTMLElement>('.route-card__map') ?? null;
      return mapElement ? (routeMaps.get(mapElement) ?? null) : null;
    };

    const onComparisonHover = (event: Event): void => {
      const mapState = panelMapState(event);
      if (mapState) {
        highlightStops(
          mapState,
          (event as CustomEvent<[number, number][] | null>).detail,
          false,
        );
      }
    };
    const onComparisonFocus = (event: Event): void => {
      const mapState = panelMapState(event);
      if (mapState) {
        highlightStops(
          mapState,
          (event as CustomEvent<[number, number][] | null>).detail,
          true,
        );
      }
    };

    document.addEventListener('routecomparisonhover', onComparisonHover);
    document.addEventListener('routecomparisonfocus', onComparisonFocus);
    cleanups.push(() => {
      document.removeEventListener('routecomparisonhover', onComparisonHover);
      document.removeEventListener('routecomparisonfocus', onComparisonFocus);
    });
  }

  function initVariantPermalinks(): void {
    const panels = Array.from(
      document.querySelectorAll<HTMLDetailsElement>('details.route-card__panel--map'),
    ).filter((panel) => Boolean(panel.dataset.gtfsVariant || panel.dataset.osmVariant));
    const tracker = createSelectionTracker<HTMLDetailsElement>(VARIANT_KEYS);

    for (const panel of panels) {
      const button = panel.querySelector<HTMLElement>('.route-copy-link');
      const onToggle = (): void => {
        if (panel.open) tracker.open(panel, variantQuery(panel));
        else tracker.close(panel);
      };
      const onCopy = (): void => {
        if (!button) return;
        const search = buildSearch(window.location.search, VARIANT_KEYS, variantQuery(panel));
        void copyLink(button, pageUrl(search, ''));
      };
      panel.addEventListener('toggle', onToggle);
      if (button) button.addEventListener('click', onCopy);
      cleanups.push(() => {
        panel.removeEventListener('toggle', onToggle);
        if (button) button.removeEventListener('click', onCopy);
      });
    }
    cleanups.push(() => {
      tracker.clear();
      cancelCopyFeedback();
    });

    const linked = findLinkedVariant(panels);
    if (linked.panel) {
      linked.panel.open = true;
      if (typeof linked.panel.scrollIntoView === 'function') {
        linked.panel.scrollIntoView({ block: 'start' });
      }
    } else if (linked.requested) {
      replaceUrl({ search: buildSearch(window.location.search, VARIANT_KEYS, '') });
      showTemporaryMessage(
        'The linked route variant is not in this list: it does not match these filters, or a newer import changed it.',
        'warning',
        6000,
      );
    }
  }

  function handleChipRemoval(): void {
    const container = byId('activeFilters');
    if (container) {
      const onChipClick = (event: MouseEvent): void => {
        const target = event.target instanceof Element ? event.target : null;
        const removeBtn = target?.closest<HTMLElement>('.remove-filter');
        if (!removeBtn) return;

        event.preventDefault();
        window.location.href = buildFilterRemovalUrl(
          window.location.href,
          removeBtn.dataset.type,
          removeBtn.dataset.value,
        );
      };
      container.addEventListener('click', onChipClick);
      cleanups.push(() => container.removeEventListener('click', onChipClick));
    }

    const clearAll = byId('clearAllFilters');
    if (clearAll) {
      const onClearAll = (event: MouseEvent): void => {
        event.preventDefault();
        window.location.href = config.baseUrl || '/routes';
      };
      clearAll.addEventListener('click', onClearAll);
      cleanups.push(() => clearAll.removeEventListener('click', onClearAll));
    }
  }

  function bindToolbarForm(form: HTMLFormElement | null): void {
    if (!form) return;
    cleanups.push(bindAutoSubmit(form, '.filter-auto-submit'));

    const searchInput = byId<HTMLInputElement>('routesSearchInput');
    if (searchInput) {
      const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitForm(form);
        }
      };
      searchInput.addEventListener('keydown', onKeydown);
      cleanups.push(() => searchInput.removeEventListener('keydown', onKeydown));
    }
  }

  const form = byId<HTMLFormElement>('routesToolbarForm');

  cleanups.push(bindPopupInteractions(document));
  cleanups.push(bindSearchHint());
  cleanups.push(bindPairedRouteMeta());

  initRouteOperatorDropdown(
    {
      containerId: 'atlasOperatorFilterRoutes',
      hiddenInputId: 'routesAtlasOperatorInput',
      dropdownId: 'routesAtlasDropdown',
      placeholder: 'Select operators...',
      initialSelection: config.selectedAtlasOperators ?? [],
    },
    form,
    cleanups,
  );
  initRouteOperatorDropdown(
    {
      containerId: 'osmOperatorFilterRoutes',
      hiddenInputId: 'routesOsmOperatorInput',
      dropdownId: 'routesOsmDropdown',
      apiUrl: '/api/osm_route_operators',
      placeholder: 'Select OSM route operators...',
      initialSelection: config.selectedOsmOperators ?? [],
    },
    form,
    cleanups,
  );
  initStatusFilter(form, cleanups);
  bindToolbarForm(form);
  updateActiveFiltersUI(config);
  handleChipRemoval();

  headerSummaryController = bindHeaderSummary({
    activeFilterCount: document.querySelectorAll('#activeFilters .remove-filter').length,
    filtersExpanded: false,
    collapsed: false,
  });

  initRouteMapPanels();
  initVariantPermalinks();

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener('pagehide', onPageHide);

    for (const remove of cleanups.splice(0).reverse()) {
      remove();
    }
    if (stopPopupController) {
      stopPopupController.destroy();
      stopPopupController = null;
    }
    for (const mapState of routeMaps.values()) {
      if (mapState.resizeTimer !== null) {
        clearTimeout(mapState.resizeTimer);
        mapState.resizeTimer = null;
      }
      mapState.contextSequence += 1;
      if (mapState.contextController) {
        mapState.contextController.abort();
        mapState.contextController = null;
      }
      mapState.cleanup();
      mapState.core.destroy();
    }
    routeMaps.clear();

    if (headerSummaryController) {
      headerSummaryController.destroy();
      headerSummaryController = null;
    }
    if (activePageConfig === config) {
      activePageConfig = null;
    }
  }

  function onPageHide(event: PageTransitionEvent): void {
    if (!event.persisted) {
      destroy();
    }
  }
  window.addEventListener('pagehide', onPageHide);

  return { destroy };
}

export const RoutesPageFilters = Object.freeze({
  buildFilterRemovalUrl,
  getMultiValueParams,
  updateActiveFiltersUI,
});
