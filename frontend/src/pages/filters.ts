/**
 * Filter management controller and pure helpers for the Main Map page.
 *
 * Owns filter state, filter-chip rendering, URL query synchronization,
 * smart search + suggestions wiring, route variant dropdowns, and checkbox
 * hierarchy synchronization. Page-level map operations are injected via
 * `FiltersCallbacks` to avoid circular dependencies with `main.ts`.
 */
import type {
  FocusedStopResponse,
  RouteVariantEntry,
  RouteVariantsResponse,
  RouteVariantSummary,
  SearchSuggestEntry,
  StopData,
} from '../../types/api';
import {
  buildDirectionDropdownHtml,
  buildOrGroupHtml,
  buildRemovableChip,
  generateOperatorChipsHtml,
  joinWithAndHtml,
} from '../components/filter-chip-utils';
import { attachSearchSuggest, type SearchSuggestHandle } from '../components/search-suggest';
import { fetchApi } from '../shared/api';
import { byId } from '../shared/dom';
import { toPublicOsmParam, toStoredOsmId } from '../shared/osm';
import { buildSearch, encodeParams, parseCsvParam, replaceUrl } from '../shared/permalinks';
import {
  escapeHtml,
  hasCapability,
  notify,
  routeSourceLabel,
  sourceIdLabel,
  sourceLabel,
} from '../shared/utils';

const ACTIVATE_TOP_N_HTML = '<i class="fas fa-filter"></i> Activate Top N';
const REMOVE_TOP_N_HTML = '<i class="fas fa-times-circle"></i> Remove Top N';

export type SearchFilterKind = 'station' | 'atlas' | 'osm' | 'route';

export function isSearchFilterKind(value: string): value is SearchFilterKind {
  return value === 'station' || value === 'atlas' || value === 'osm' || value === 'route';
}

export interface RouteVariantSelection {
  gtfs: string | null;
  osm: string | null;
  label: string;
  title: string;
}

export interface SearchFilter {
  kind: SearchFilterKind;
  value: string;
  direction: string;
  variants: RouteVariantSelection | null;
}

export interface SearchTokenInput {
  kind: SearchFilterKind;
  value: string;
  direction?: string;
  name?: string;
}

export interface ParsedSearchFilter {
  kind: SearchFilterKind;
  value: string;
  direction?: string;
}

export type ParsedSmartSearch =
  | { error: string }
  | { kind: 'atlas'; value: string }
  | { kind: 'station'; value: string }
  | { kind: 'osm'; value: string }
  | { kind: 'route'; value: string; direction: string; implicit: boolean };

export type MatchMethodGroup = 'methods' | 'distanceMatching' | 'routeMatching';

export interface MatchMethodFilterDefinition {
  readonly value: string;
  readonly selector: string;
  readonly label: string | (() => string);
}

// Matched-stop filters by group. Each value is a matching rule key or one match
// type; backend/services/matching_rules.py expands it to match types.
// Keep value/selector inline formatting for tests/test_match_type_names.py.
export const MATCH_METHOD_FILTERS = {
  methods: [
    { value: 'identifier', selector: '#filterIdentifier', label: () => sourceIdLabel() },
    { value: 'two_sided_stop', selector: '#filterTwoSidedStop', label: 'UIC two-sided stop' },
    { value: 'reference', selector: '#filterReference', label: 'UIC reference' },
    { value: 'name', selector: '#filterName', label: 'Name' },
  ],
  distanceMatching: [
    { value: 'group_distance', selector: '#distanceMethodGroup', label: 'Group distance (50 m)' },
    { value: 'group_long_distance', selector: '#distanceMethodGroupLong', label: 'Group long distance (150 m)' },
    { value: 'local_ref_distance', selector: '#distanceMethodLocalRef', label: 'local_ref distance' },
    { value: 'distance_only_candidate', selector: '#distanceMethodOnlyCandidate', label: 'Only candidate' },
    { value: 'distance_ratio', selector: '#distanceMethodRatio', label: 'Distance ratio' },
  ],
  routeMatching: [
    { value: 'gtfs_shared_route', selector: '#routeMethodSharedRoute', label: 'Shared GTFS route' },
    { value: 'gtfs_shared_direction', selector: '#routeMethodSharedDirection', label: 'Shared GTFS direction' },
  ],
} as const satisfies Record<MatchMethodGroup, readonly MatchMethodFilterDefinition[]>;

export type IdentifierMatchMethodKey = (typeof MATCH_METHOD_FILTERS.methods)[number]['value'];
export type DistanceMatchMethodKey = (typeof MATCH_METHOD_FILTERS.distanceMatching)[number]['value'];
export type RouteMatchMethodKey = (typeof MATCH_METHOD_FILTERS.routeMatching)[number]['value'];

export type IdentifierMatchFlags = Record<IdentifierMatchMethodKey, boolean>;
export type DistanceMatchFlags = Record<DistanceMatchMethodKey, boolean> & {
  allSelected: boolean;
};
export type RouteMatchFlags = Record<RouteMatchMethodKey, boolean> & {
  allSelected: boolean;
};

export interface MatchedFilterOptions {
  allSelected: boolean;
  methods: IdentifierMatchFlags;
  distanceMatching: DistanceMatchFlags;
  routeMatching: RouteMatchFlags;
}

export interface UnmatchedFilterOptions {
  allSelected: boolean;
  reasons: {
    noNearbyOSM: boolean;
    osmNearby: boolean;
  };
}

export interface FiltersState {
  searches: SearchFilter[];
  stopType: string[];
  matchMethods: string[];
  atlasOperators: string[];
  osmOperators: string[];
  osmOperatorWikidata: string[];
  missingOsmOperator: boolean;
  missingOsmOperatorWikidata: boolean;
  matchedOptions: MatchedFilterOptions;
  unmatchedOptions: UnmatchedFilterOptions;
  transportTypes: string[];
  osmEntityTypes: string[];
  topN: number | null;
  showDuplicatesOnly: boolean;
  osmGroups: string[];
  // ['all'], or the chosen problem types; and the chosen priorities '1' to '3'
  problemTypes: string[];
  problemPriorities: string[];
}

export interface OperatorDropdownHandle {
  setSelection(values: readonly string[] | string | null | undefined): void;
}

export interface OperatorDropdowns {
  atlas: OperatorDropdownHandle | null;
  osm: OperatorDropdownHandle | null;
  osmWikidata: OperatorDropdownHandle | null;
}

export interface FiltersCallbacks {
  invalidateViewportCache(): void;
  loadDataForViewport(): void;
  loadTopNMatches(): void;
  clearTopNMarkers(): void;
  fetchAndCenterSpecificStop(
    identifier: string,
    identifierType: SearchFilterKind,
  ): Promise<FocusedStopResponse>;
  updateHeaderSummary(): void;
  getOperatorDropdowns(): OperatorDropdowns;
}

export interface FiltersController {
  readonly state: FiltersState;
  readonly searchTokenNames: Map<string, string>;
  getActiveFilterCount(): number;
  filterUrlQuery(): string;
  routeVariantsParam(): string | null;
  initEventHandlers(): void;
  initSearchSuggestions(): void;
  setupMasterCheckbox(masterCheckboxSelector: string, childCheckboxSelector: string): void;
  updateActiveFilters(): void;
  updateFiltersUI(): void;
  clearAllFilters(): void;
  addSearchFilter(kind: SearchFilterKind, value: string, direction?: string): boolean;
  filterByRoute(routeId: string, directions?: string): void;
  addCustomFilter(value: string, filterType: SearchFilterKind): void;
  addSearchToken(token: SearchTokenInput): void;
  submitSmartSearch(): void;
  setRouteDirection(index: number, direction: string): void;
  setRouteVariants(
    index: number,
    gtfs: RouteVariantSummary | null | undefined,
    osm: RouteVariantSummary | null | undefined,
  ): void;
  addRouteVariantFilter(data: Pick<RouteVariantsResponse, 'route_id' | 'selected'>): void;
  fetchRouteVariants(
    params: Record<string, string | null | undefined>,
  ): Promise<RouteVariantsResponse>;
  syncRouteVariantUrl(): void;
  syncFilterUrl(): void;
  enableFilterUrlSync(): void;
  restoreFiltersFromUrl(search?: string): void;
  removeSimpleArrayFilter(filterType: string, filterValue: string): boolean | null;
  destroy(): void;
}

export const ROUTE_VARIANT_KEYS: readonly string[] = ['gtfs_variant', 'osm_variant'];

export const FILTER_URL_KEYS: readonly string[] = [
  'stop_filter',
  'match_method',
  'transport_types',
  'osm_entity_types',
  'osm_group_types',
  'show_duplicates_only',
  'atlas_operator',
  'osm_operator',
  'osm_operator_wikidata',
  'missing_osm_operator',
  'missing_osm_operator_wikidata',
  'problem_type',
  'priority',
  'top_n',
  'search',
];

const DISTANCE_METHOD_CHECKBOX_SELECTORS: readonly string[] =
  MATCH_METHOD_FILTERS.distanceMatching.map((filter) => filter.selector);
const ROUTE_METHOD_CHECKBOX_SELECTORS: readonly string[] = MATCH_METHOD_FILTERS.routeMatching.map(
  (filter) => filter.selector,
);

const OSM_GROUP_LABELS: Readonly<Record<string, string>> = {
  ptv2_pair_uic_ref: 'UIC-based pairs',
  ptv2_pair_uic_ref_equal_count: 'UIC equal-count pairs (15 m)',
  ptv2_pair_name: 'Name-based pairs',
  ptv2_pair_name_equal_count: 'Name equal-count pairs (15 m)',
  tram_stop_pair: 'Tram stop pairs',
  tram_stop_pair_equal_count: 'Tram stop equal-count pairs (15 m)',
  ptv2_two_sided_stop: 'PTv2 two-sided stops',
};

type SimpleArrayStateKey =
  | 'transportTypes'
  | 'osmEntityTypes'
  | 'atlasOperators'
  | 'osmOperators'
  | 'osmOperatorWikidata';

const SIMPLE_ARRAY_STATE_KEYS: readonly SimpleArrayStateKey[] = [
  'transportTypes',
  'osmEntityTypes',
  'atlasOperators',
  'osmOperators',
  'osmOperatorWikidata',
];

// Form helpers. Like the controls they read, they do nothing when no element
// matches, and setChecked can send the change event the filter listeners use.
function isChecked(selector: string): boolean {
  const input = document.querySelector<HTMLInputElement>(selector);
  return Boolean(input?.checked);
}

function checkedValues(selector: string): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>(selector))
    .filter((input) => input.checked)
    .map((input) => input.value);
}

function setChecked(
  selectorOrElements: string | readonly HTMLInputElement[],
  checked: boolean,
  notifyChange = false,
): void {
  const elements =
    typeof selectorOrElements === 'string'
      ? Array.from(document.querySelectorAll<HTMLInputElement>(selectorOrElements))
      : selectorOrElements;
  for (const el of elements) {
    el.checked = checked;
  }
  if (notifyChange) {
    for (const el of elements) {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
}

function setCheckedByValue(
  selector: string,
  value: string,
  checked: boolean,
  notifyChange = false,
): void {
  const matching = Array.from(document.querySelectorAll<HTMLInputElement>(selector)).filter(
    (el) => el.value === value,
  );
  setChecked(matching, checked, notifyChange);
}

function setElementHtml(id: string, html: string): void {
  const el = byId(id);
  if (el) el.innerHTML = html;
}

function areAllFilterSelectorsChecked(selectors: readonly string[]): boolean {
  return selectors.length > 0 && selectors.every((selector) => isChecked(selector));
}

function resolveFilterLabel(label: string | (() => string)): string {
  return typeof label === 'function' ? label() : label;
}

function readIdentifierMatchFlags(readChecked: boolean): IdentifierMatchFlags {
  return {
    identifier: readChecked ? isChecked('#filterIdentifier') : false,
    two_sided_stop: readChecked ? isChecked('#filterTwoSidedStop') : false,
    reference: readChecked ? isChecked('#filterReference') : false,
    name: readChecked ? isChecked('#filterName') : false,
  };
}

function readDistanceMatchFlags(readChecked: boolean, allSelected: boolean): DistanceMatchFlags {
  return {
    allSelected,
    group_distance: readChecked ? isChecked('#distanceMethodGroup') : false,
    group_long_distance: readChecked ? isChecked('#distanceMethodGroupLong') : false,
    local_ref_distance: readChecked ? isChecked('#distanceMethodLocalRef') : false,
    distance_only_candidate: readChecked ? isChecked('#distanceMethodOnlyCandidate') : false,
    distance_ratio: readChecked ? isChecked('#distanceMethodRatio') : false,
  };
}

function readRouteMatchFlags(readChecked: boolean, allSelected: boolean): RouteMatchFlags {
  return {
    allSelected,
    gtfs_shared_route: readChecked ? isChecked('#routeMethodSharedRoute') : false,
    gtfs_shared_direction: readChecked ? isChecked('#routeMethodSharedDirection') : false,
  };
}

export function createInitialFiltersState(): FiltersState {
  return {
    searches: [],
    stopType: [],
    matchMethods: [],
    atlasOperators: [],
    osmOperators: [],
    osmOperatorWikidata: [],
    missingOsmOperator: false,
    missingOsmOperatorWikidata: false,
    matchedOptions: {
      allSelected: true,
      methods: readIdentifierMatchFlags(false),
      distanceMatching: readDistanceMatchFlags(false, false),
      routeMatching: readRouteMatchFlags(false, false),
    },
    unmatchedOptions: {
      allSelected: true,
      reasons: { noNearbyOSM: false, osmNearby: false },
    },
    transportTypes: [],
    osmEntityTypes: [],
    topN: null,
    showDuplicatesOnly: false,
    osmGroups: [],
    problemTypes: [],
    problemPriorities: [],
  };
}

export function smartSearchValidationMessage(): string {
  return (
    `Allowed formats: source:… (${sourceLabel()} ${sourceIdLabel()}), node/123456789 (OSM node)` +
    (hasCapability('gtfs_identity') ? ', UIC (8503000), SLOID (ch:1:sloid:…)' : '') +
    (hasCapability('routes') ? ', route:… (optional dir:0 or dir:1)' : '')
  );
}

export function formatOsmGroupTypeLabel(groupType: string): string {
  return OSM_GROUP_LABELS[groupType] ?? groupType;
}

export function formatTransportTypeLabel(filter: string): string {
  return filter
    .replace(/_/g, ' ')
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function formatOsmEntityTypeLabel(filter: string): string {
  return filter === 'way' ? 'OSM ways' : `OSM: ${filter}`;
}

function removeValueFromArray(values: string[], value: string): boolean {
  const index = values.indexOf(value);
  if (index === -1) return false;
  values.splice(index, 1);
  return true;
}

export function getSelectedMatchedMethodFilters(state: FiltersState): string[] {
  const selectedMethods: string[] = [];
  const { matchedOptions } = state;

  for (const filter of MATCH_METHOD_FILTERS.methods) {
    if (matchedOptions.methods[filter.value]) {
      selectedMethods.push(filter.value);
    }
  }
  for (const filter of MATCH_METHOD_FILTERS.distanceMatching) {
    if (matchedOptions.distanceMatching[filter.value]) {
      selectedMethods.push(filter.value);
    }
  }
  for (const filter of MATCH_METHOD_FILTERS.routeMatching) {
    if (matchedOptions.routeMatching[filter.value]) {
      selectedMethods.push(filter.value);
    }
  }

  return selectedMethods;
}

export function getSelectedUnmatchedReasonFilters(state: FiltersState): string[] {
  const selectedReasons: string[] = [];
  if (state.unmatchedOptions.reasons.noNearbyOSM) {
    selectedReasons.push('no_nearby_counterpart');
  }
  if (state.unmatchedOptions.reasons.osmNearby) {
    selectedReasons.push('osm_within_50m');
  }
  return selectedReasons;
}

export function isMatchedScopeActive(state: FiltersState): boolean {
  return (
    state.stopType.includes('matched') || getSelectedMatchedMethodFilters(state).length > 0
  );
}

export function isAtlasUnmatchedScopeActive(state: FiltersState): boolean {
  return (
    state.stopType.includes('atlas_unmatched') ||
    getSelectedUnmatchedReasonFilters(state).length > 0
  );
}

function countSelectedFlags(
  flags: Record<string, boolean>,
  excludedKeys: readonly string[] = [],
): number {
  let count = 0;
  for (const [key, value] of Object.entries(flags)) {
    if (excludedKeys.includes(key) || !value) continue;
    count += 1;
  }
  return count;
}

export function getActiveFilterCount(state: FiltersState): number {
  let count = 0;
  const showMatchedFilters = isMatchedScopeActive(state);
  const showUnmatchedAtlasFilters = isAtlasUnmatchedScopeActive(state);

  if (showMatchedFilters) {
    if (state.matchedOptions.allSelected) {
      count += 1;
    } else {
      count += countSelectedFlags(state.matchedOptions.methods);

      if (state.matchedOptions.distanceMatching.allSelected) {
        count += 1;
      } else {
        count += countSelectedFlags(state.matchedOptions.distanceMatching, ['allSelected']);
      }

      if (state.matchedOptions.routeMatching.allSelected) {
        count += 1;
      } else {
        count += countSelectedFlags(state.matchedOptions.routeMatching, ['allSelected']);
      }
    }
  }

  if (showUnmatchedAtlasFilters) {
    if (state.unmatchedOptions.allSelected) {
      count += 1;
    } else {
      count += countSelectedFlags(state.unmatchedOptions.reasons);
    }
  }

  if (state.stopType.includes('osm_unmatched')) count += 1;
  if (state.stopType.includes('osm_disused')) count += 1;

  count += state.searches.length;
  for (const key of SIMPLE_ARRAY_STATE_KEYS) {
    count += state[key].length;
  }
  if (state.missingOsmOperator) count += 1;
  if (state.missingOsmOperatorWikidata) count += 1;

  if (state.osmGroups.length > 0) {
    count += state.osmGroups.includes('all') ? 1 : state.osmGroups.length;
  }

  if (state.topN) count += 1;
  if (state.showDuplicatesOnly) count += 1;
  count += state.problemTypes.length + state.problemPriorities.length;

  return count;
}

export function parseSmartSearchInput(rawValue: string): ParsedSmartSearch {
  const value = rawValue.trim();

  if (!value) {
    return { error: 'Enter a search value.' };
  }

  const sourceMatch = value.match(/^source:(.+)$/i);
  if (sourceMatch?.[1]?.trim()) {
    return { kind: 'atlas', value: sourceMatch[1].trim() };
  }

  if (/^ch:\d+:sloid:[^\s]+$/i.test(value)) {
    return { kind: 'atlas', value };
  }

  if (/^85\d{5}(?::\d+)?$/.test(value)) {
    return { kind: 'station', value };
  }

  const digitMatch = value.match(/^(?:node\/)?(\d+)$/i);
  if (digitMatch?.[1]) {
    return { kind: 'osm', value: digitMatch[1] };
  }

  // For routes, either they explicitly start with "route:" followed by any non-whitespace characters
  // OR they look implicitly like a route ID with alphanumeric chunks separated by single dashes (e.g. 11-T-j25-1).
  const routeMatch = value.match(
    /^(?:route:([^\s]+)|([a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)+))(?:\s+dir:(0|1))?$/i,
  );
  if (routeMatch) {
    if (!hasCapability('routes')) {
      return { error: 'Route review is unavailable for this dataset.' };
    }
    const routeId = (routeMatch[1] ?? routeMatch[2] ?? '').trim();
    if (!routeId) {
      return { error: smartSearchValidationMessage() };
    }

    return {
      kind: 'route',
      value: routeId,
      direction: routeMatch[3] ?? '',
      // A dashed ID without "route:" may also be a stop name, such as Saint-Imier.
      implicit: !routeMatch[1],
    };
  }

  return { error: smartSearchValidationMessage() };
}

// Enter picks the first suggestion unless the text is an identifier.
export function shouldPreselectSuggestion(query: string): boolean {
  const parsed = parseSmartSearchInput(query);
  if ('error' in parsed) return true;
  return parsed.kind === 'route' && parsed.implicit;
}

export function searchTokenKey(kind: SearchFilterKind, value: string): string {
  return `${kind}:${value}`;
}

export function searchTokenNameFromStop(
  kind: SearchFilterKind,
  stop: Partial<StopData> | null | undefined,
): string {
  if (!stop) return '';
  if (kind === 'station' || kind === 'atlas') return stop.atlas_designation_official || '';
  if (kind === 'osm') return stop.osm_name || '';
  return '';
}

export function normalizeRouteIdForDisplay(routeId: string): string {
  if (!routeId) return routeId;
  // Replace year codes (j22, j24, j25, etc.) with jXX
  return routeId.replace(/-j\d+/g, '-jXX');
}

export function findSearchFilter(
  searches: readonly SearchFilter[],
  kind: SearchFilterKind,
  value: string,
  direction = '',
): number {
  const normalizedDir = direction || '';
  return searches.findIndex(
    (entry) =>
      entry.kind === kind &&
      entry.value === value &&
      (kind !== 'route' || entry.direction === normalizedDir),
  );
}

// A variant's name as shown: "A -> B" reads "A → B".
export function routeVariantName(variant: Pick<RouteVariantSummary, 'name' | 'key'>): string {
  return String(variant.name || variant.key).replace(/\s*->\s*/g, ' → ');
}

// The chip's label: the variant's name (GTFS first), and which source it is
// when only one side is shown.
export function routeVariantLabel(
  gtfs: RouteVariantSummary | null | undefined,
  osm: RouteVariantSummary | null | undefined,
): string {
  const primary = gtfs ?? osm;
  if (!primary) return '';
  const name = routeVariantName(primary);
  if (gtfs && osm) return name;
  return `${name} · ${gtfs ? routeSourceLabel() : 'OSM'} only`;
}

// Both sides, named as their sources name them: the tooltip of a variant.
export function routeVariantTitle(
  gtfs: RouteVariantSummary | null | undefined,
  osm: RouteVariantSummary | null | undefined,
): string {
  const parts: string[] = [];
  if (gtfs) parts.push(`${routeSourceLabel()}: ${gtfs.name}`);
  if (osm) parts.push(`OSM: ${osm.name}`);
  return parts.join('\n');
}

// The request parameter: a JSON list aligned with station_filter, or null
// when no route filter is narrowed (commas in headsigns rule out a comma list).
export function routeVariantsParam(searches: readonly SearchFilter[]): string | null {
  if (!searches.some((entry) => entry.variants !== null)) return null;
  return JSON.stringify(
    searches.map((entry) =>
      entry.variants ? { gtfs: entry.variants.gtfs, osm: entry.variants.osm } : null,
    ),
  );
}

// A search filter as link text: uic:8503000, source:<id>, node/123, way/45, route:<id> dir:0.
export function searchFilterText(
  kind: SearchFilterKind,
  value: string,
  direction = '',
): string | null {
  if (kind === 'station') return `uic:${value}`;
  if (kind === 'atlas') return `source:${value}`;
  if (kind === 'osm') {
    if (/^\d+$/.test(value) || /^way_\d+$/.test(value)) {
      const publicParam = toPublicOsmParam(value);
      if (publicParam) return publicParam;
    }
    return `osm:${value}`;
  }
  if (kind === 'route') return `route:${value}${direction ? ` dir:${direction}` : ''}`;
  return null;
}

export function parseSearchFilterText(text: string | null | undefined): ParsedSearchFilter | null {
  const trimmed = String(text ?? '').trim();
  let match: RegExpExecArray | null;
  if ((match = /^uic:(.+)$/.exec(trimmed)) && match[1]) {
    return { kind: 'station', value: match[1] };
  }
  if ((match = /^source:(.+)$/.exec(trimmed)) && match[1]) {
    return { kind: 'atlas', value: match[1] };
  }
  if (/^(?:node|way)\/\d+$/.test(trimmed)) {
    const stored = toStoredOsmId(trimmed);
    if (stored) return { kind: 'osm', value: stored };
  }
  if ((match = /^osm:(\S+)$/.exec(trimmed)) && match[1]) {
    return { kind: 'osm', value: match[1] };
  }
  if ((match = /^route:(\S+)(?: dir:([01]))?$/.exec(trimmed)) && match[1]) {
    return hasCapability('routes')
      ? { kind: 'route', value: match[1], direction: match[2] ?? '' }
      : null;
  }
  return null;
}

// [key, value] pairs of the current filters, in a fixed order.
export function buildFilterUrlPairs(state: FiltersState): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const addList = (key: string, values: readonly string[]): void => {
    if (values.length > 0) pairs.push([key, values.join(',')]);
  };

  addList('stop_filter', state.stopType);
  addList('match_method', state.matchMethods);
  addList('transport_types', state.transportTypes);
  addList('osm_entity_types', state.osmEntityTypes);
  addList('osm_group_types', state.osmGroups);
  if (state.showDuplicatesOnly) pairs.push(['show_duplicates_only', 'true']);
  addList('atlas_operator', state.atlasOperators);
  addList('osm_operator', state.osmOperators);
  addList('osm_operator_wikidata', state.osmOperatorWikidata);
  if (state.missingOsmOperator) pairs.push(['missing_osm_operator', 'true']);
  if (state.missingOsmOperatorWikidata) pairs.push(['missing_osm_operator_wikidata', 'true']);
  addList('problem_type', state.problemTypes);
  addList('priority', state.problemPriorities);
  if (state.topN) pairs.push(['top_n', String(state.topN)]);

  // The last route filter narrowed to variants is named by gtfs_variant / osm_variant.
  let variantIndex = -1;
  state.searches.forEach((entry, index) => {
    if (entry.variants) variantIndex = index;
  });
  state.searches.forEach((entry, index) => {
    if (index === variantIndex) return;
    const text = searchFilterText(entry.kind, entry.value, entry.direction);
    if (text) pairs.push(['search', text]);
  });

  return pairs;
}

export function buildFilterUrlQuery(state: FiltersState): string {
  return buildFilterUrlPairs(state)
    .map(([key, value]) => encodeParams({ [key]: value }))
    .join('&');
}

function showSmartSearchError(message: string, showHint = true): void {
  const errorEl = byId('smartSearchError');
  if (!errorEl) return;
  const hint = byId('smartSearchHint');

  if (message) {
    const docLink =
      ' <a href="/docs/filter_and_search_logic" class="doc-link" target="_blank" rel="noopener noreferrer" title="Open docs"><i class="fas fa-info-circle"></i></a>';
    errorEl.innerHTML = escapeHtml(message) + docLink;
    errorEl.classList.remove('d-none');
    // Keep hint hidden if it's not relevant to this error (like "not found")
    if (hint) hint.classList.toggle('d-none', !showHint);
  } else {
    errorEl.textContent = '';
    errorEl.classList.add('d-none');
  }
}

function setDirectionDropdownOpen(dropdown: Element, open: boolean): void {
  const options = dropdown.querySelector<HTMLElement>('.direction-options');
  const arrow = dropdown.querySelector<HTMLElement>('.direction-arrow');
  if (options) options.style.display = open ? '' : 'none';
  if (arrow) arrow.classList.toggle('rotated', open);
  dropdown.classList.toggle('open', open);
}

function closeDirectionDropdowns(): void {
  document.querySelectorAll('.direction-dropdown.open').forEach((dropdown) => {
    setDirectionDropdownOpen(dropdown, false);
  });
}

// One variant option: its name once, the OSM name below when the pair's names
// differ, and the sources it shows as small tags.
function routeVariantOptionHtml(
  entry: RouteVariantEntry,
  index: number,
  isCurrent: boolean,
): string {
  const primary = entry.gtfs ?? entry.osm;
  if (!primary) return '';
  const name = routeVariantName(primary);
  const other =
    entry.gtfs && entry.osm && routeVariantName(entry.osm) !== name
      ? routeVariantName(entry.osm)
      : '';
  const title = routeVariantTitle(entry.gtfs, entry.osm);
  return (
    `<div class="direction-option direction-option--variant${isCurrent ? ' is-current' : ''}" data-variant="${index}" title="${escapeHtml(title)}">` +
    `<span class="variant-option__name">${escapeHtml(name)}` +
    (other ? `<span class="variant-option__other">OSM: ${escapeHtml(other)}</span>` : '') +
    '</span>' +
    '<span class="variant-option__sources">' +
    (entry.gtfs
      ? `<span class="source-tag source-tag--gtfs">${escapeHtml(routeSourceLabel())}</span>`
      : '') +
    (entry.osm ? '<span class="source-tag source-tag--osm">OSM</span>' : '') +
    '</span></div>'
  );
}

// The Problems dropdown's chips, named as its checkboxes. Removing one unticks its box.
function appendProblemFilterChips(state: FiltersState, groups: string[]): void {
  const chip = (prefix: string, selector: string): string => {
    const box = document.querySelector<HTMLInputElement>(selector);
    const label = box ? document.querySelector(`label[for="${box.id}"]`) : null;
    return buildRemovableChip({
      label: prefix + (label ? (label.textContent ?? '').trim() : ''),
      badgeClass: 'filter-chip-secondary',
      data: { type: 'problem', target: selector },
    });
  };

  const types = state.problemTypes;
  const typeChips = types.includes('all')
    ? [chip('', '#masterProblemsCheckbox')]
    : types.map((type) => chip('Problem: ', `.filter-problem-type[value="${type}"]`));
  const priorityChips = state.problemPriorities.map((priority) =>
    chip('Problem priority: ', `.filter-problem-priority[value="${priority}"]`),
  );

  for (const chips of [typeChips, priorityChips]) {
    if (chips.length > 0) groups.push(buildOrGroupHtml(chips));
  }
}

const DEFAULT_CALLBACKS: FiltersCallbacks = {
  invalidateViewportCache: () => {},
  loadDataForViewport: () => {},
  loadTopNMatches: () => {},
  clearTopNMarkers: () => {},
  fetchAndCenterSpecificStop: () => Promise.reject(new Error('Map controller not initialized.')),
  updateHeaderSummary: () => {},
  getOperatorDropdowns: () => ({ atlas: null, osm: null, osmWikidata: null }),
};

export function createFiltersController(
  callbacksInput: Partial<FiltersCallbacks> = {},
  initialState?: FiltersState,
): FiltersController {
  const callbacks: FiltersCallbacks = { ...DEFAULT_CALLBACKS, ...callbacksInput };
  const state: FiltersState = initialState ?? createInitialFiltersState();

  const lifecycle = new AbortController();
  let eventListeners: AbortController | null = null;
  let searchSuggest: SearchSuggestHandle | null = null;
  let hintBlurTimer: ReturnType<typeof setTimeout> | null = null;
  let isBulkCheckboxSyncDepth = 0;
  let filterUrlSyncEnabled = false;
  let destroyed = false;

  // The name shown in the chip of a station, stop or OSM element filter, by searchTokenKey().
  const searchTokenNames = new Map<string, string>();
  const routeVariantRequests = new Map<string, Promise<RouteVariantsResponse>>();
  const loadedRouteVariants = new Map<string, RouteVariantEntry[]>();

  function clearHintBlurTimer(): void {
    if (hintBlurTimer !== null) {
      clearTimeout(hintBlurTimer);
      hintBlurTimer = null;
    }
  }

  function listenerSignal(): AbortSignal {
    if (!eventListeners) {
      eventListeners = new AbortController();
    }
    return eventListeners.signal;
  }

  function onEach<K extends keyof HTMLElementEventMap>(
    selector: string,
    type: K,
    handler: (this: HTMLElement, event: HTMLElementEventMap[K]) => void,
  ): void {
    const signal = listenerSignal();
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      el.addEventListener(type, handler as EventListener, { signal });
    });
  }

  function resetTopNControls(): void {
    const input = byId<HTMLInputElement>('topDistance');
    if (input) input.value = '10';
    setElementHtml('toggleTopNBtn', ACTIVATE_TOP_N_HTML);
  }

  function clearSmartSearchInput(): void {
    const input = byId<HTMLInputElement>('smartSearchInput');
    if (input) input.value = '';
  }

  function syncFilterUrl(): void {
    if (!filterUrlSyncEnabled) return;
    replaceUrl({
      search: buildSearch(window.location.search, FILTER_URL_KEYS, buildFilterUrlQuery(state)),
    });
  }

  function enableFilterUrlSync(): void {
    filterUrlSyncEnabled = true;
    syncFilterUrl();
  }

  function syncRouteVariantUrl(): void {
    let last: RouteVariantSelection | null = null;
    for (const entry of state.searches) {
      if (entry.variants) last = entry.variants;
    }
    replaceUrl({
      search: buildSearch(
        window.location.search,
        ROUTE_VARIANT_KEYS,
        last ? encodeParams({ gtfs_variant: last.gtfs, osm_variant: last.osm }) : '',
      ),
    });
  }

  interface SimpleArrayFilterDefinition {
    readonly stateKey: SimpleArrayStateKey;
    readonly filterType: string;
    renderGroup(values: readonly string[]): string;
    remove(value: string): boolean;
  }

  const simpleArrayFilterDefinitions: readonly SimpleArrayFilterDefinition[] = [
    {
      stateKey: 'transportTypes',
      filterType: 'transportType',
      renderGroup: (values) =>
        buildOrGroupHtml(
          values.map((filter) =>
            buildRemovableChip({
              label: formatTransportTypeLabel(filter),
              badgeClass: 'filter-chip-osm',
              data: { type: 'transportType', filter },
            }),
          ),
        ),
      remove: (value) => {
        setCheckedByValue('.filter-transport-type', value, false, true);
        return false;
      },
    },
    {
      stateKey: 'osmEntityTypes',
      filterType: 'osmEntityType',
      renderGroup: (values) =>
        buildOrGroupHtml(
          values.map((filter) =>
            buildRemovableChip({
              label: formatOsmEntityTypeLabel(filter),
              badgeClass: 'filter-chip-osm',
              data: { type: 'osmEntityType', filter },
            }),
          ),
        ),
      remove: (value) => {
        setCheckedByValue('.filter-osm-entity-type', value, false, true);
        return false;
      },
    },
    {
      stateKey: 'atlasOperators',
      filterType: 'atlasOperator',
      renderGroup: (values) =>
        generateOperatorChipsHtml(values, {
          context: 'index',
          labelPrefix: `${sourceLabel()} Operator`,
        }),
      remove: (value) => {
        if (!removeValueFromArray(state.atlasOperators, value)) {
          return true;
        }
        callbacks.getOperatorDropdowns().atlas?.setSelection(state.atlasOperators);
        return true;
      },
    },
    {
      stateKey: 'osmOperators',
      filterType: 'osmOperator',
      renderGroup: (values) =>
        generateOperatorChipsHtml(values, {
          context: 'index',
          labelPrefix: 'OSM Stop Operator',
          chipType: 'osmOperator',
          badgeClass: 'filter-chip-osm',
        }),
      remove: (value) => {
        if (!removeValueFromArray(state.osmOperators, value)) {
          return true;
        }
        callbacks.getOperatorDropdowns().osm?.setSelection(state.osmOperators);
        return true;
      },
    },
    {
      stateKey: 'osmOperatorWikidata',
      filterType: 'osmOperatorWikidata',
      renderGroup: (values) =>
        generateOperatorChipsHtml(values, {
          context: 'index',
          labelPrefix: 'OSM Operator Wikidata',
          chipType: 'osmOperatorWikidata',
          badgeClass: 'filter-chip-osm',
        }),
      remove: (value) => {
        if (!removeValueFromArray(state.osmOperatorWikidata, value)) {
          return true;
        }
        callbacks.getOperatorDropdowns().osmWikidata?.setSelection(state.osmOperatorWikidata);
        return true;
      },
    },
  ];

  function removeSimpleArrayFilter(filterType: string, filterValue: string): boolean | null {
    const definition = simpleArrayFilterDefinitions.find(
      (entry) => entry.filterType === filterType,
    );
    if (!definition) return null;
    return definition.remove(filterValue);
  }

  function updateFiltersUI(): void {
    const container = byId('activeFilters');
    const finalGroupStrings: string[] = [];
    const showMatchedFilters = isMatchedScopeActive(state);
    const showUnmatchedAtlasFilters = isAtlasUnmatchedScopeActive(state);

    let matchedDisplayString = '';
    if (showMatchedFilters) {
      if (state.matchedOptions.allSelected) {
        matchedDisplayString = buildRemovableChip({
          label: 'Matched Stops',
          badgeClass: 'filter-chip-matched',
          data: { type: 'masterMatched', target: '#masterMatchedCheckbox' },
        });
      } else {
        const matchedSubConditionStrings: string[] = [];

        const methodChips = MATCH_METHOD_FILTERS.methods
          .filter((filter) => state.matchedOptions.methods[filter.value])
          .map((filter) =>
            buildRemovableChip({
              label: `Match: ${resolveFilterLabel(filter.label)}`,
              badgeClass: 'filter-chip-matched',
              data: { type: 'specificMatch', target: filter.selector },
            }),
          );
        const smGrp = buildOrGroupHtml(methodChips);
        if (smGrp) matchedSubConditionStrings.push(smGrp);

        if (state.matchedOptions.distanceMatching.allSelected) {
          matchedSubConditionStrings.push(
            buildRemovableChip({
              label: 'Distance Match: All Rules',
              badgeClass: 'filter-chip-matched',
              data: { type: 'masterDistance', target: '#masterDistanceMatchingCheckbox' },
            }),
          );
        } else {
          const distChips = MATCH_METHOD_FILTERS.distanceMatching
            .filter((filter) => state.matchedOptions.distanceMatching[filter.value])
            .map((filter) =>
              buildRemovableChip({
                label: `Match: ${resolveFilterLabel(filter.label)}`,
                badgeClass: 'filter-chip-matched',
                data: { type: 'specificDistance', target: filter.selector },
              }),
            );
          const distGrp = buildOrGroupHtml(distChips);
          if (distGrp) matchedSubConditionStrings.push(distGrp);
        }

        if (state.matchedOptions.routeMatching.allSelected) {
          matchedSubConditionStrings.push(
            buildRemovableChip({
              label: 'GTFS Route Match: All',
              badgeClass: 'filter-chip-matched',
              data: { type: 'masterRoute', target: '#masterRouteMatchingCheckbox' },
            }),
          );
        } else {
          const routeChips = MATCH_METHOD_FILTERS.routeMatching
            .filter((filter) => state.matchedOptions.routeMatching[filter.value])
            .map((filter) =>
              buildRemovableChip({
                label: `Match: ${resolveFilterLabel(filter.label)}`,
                badgeClass: 'filter-chip-matched',
                data: { type: 'specificRoute', target: filter.selector },
              }),
            );
          const rGrp = buildOrGroupHtml(routeChips);
          if (rGrp) matchedSubConditionStrings.push(rGrp);
        }

        if (matchedSubConditionStrings.length > 0) {
          matchedDisplayString = joinWithAndHtml(matchedSubConditionStrings);
          if (matchedSubConditionStrings.length > 1) {
            matchedDisplayString = `( ${matchedDisplayString} )`;
          }
        }
      }
    }

    let unmatchedAtlasString = '';
    if (showUnmatchedAtlasFilters) {
      if (state.unmatchedOptions.allSelected) {
        unmatchedAtlasString = buildRemovableChip({
          label: `Unmatched ${sourceLabel()}`,
          badgeClass: 'filter-chip-unmatched',
          data: { type: 'masterUnmatchedAtlas', target: '#masterUnmatchedAtlasCheckbox' },
        });
      } else {
        const reasonChips: string[] = [];
        if (state.unmatchedOptions.reasons.noNearbyOSM) {
          reasonChips.push(
            buildRemovableChip({
              label: `Unmatched ${sourceLabel()}: No OSM < 50m`,
              badgeClass: 'filter-chip-unmatched',
              data: { type: 'specificUnmatched', target: '#filterNoNearbyOSM' },
            }),
          );
        }
        if (state.unmatchedOptions.reasons.osmNearby) {
          reasonChips.push(
            buildRemovableChip({
              label: `Unmatched ${sourceLabel()}: OSM < 50m`,
              badgeClass: 'filter-chip-unmatched',
              data: { type: 'specificUnmatched', target: '#filterOSMNearby' },
            }),
          );
        }
        unmatchedAtlasString = buildOrGroupHtml(reasonChips);
      }
    }

    const unmatchedOsmString = state.stopType.includes('osm_unmatched')
      ? buildRemovableChip({
          label: 'Unmatched OSM',
          badgeClass: 'filter-chip-unmatched',
          data: { type: 'masterUnmatchedOsm', target: '#masterUnmatchedOsmCheckbox' },
        })
      : '';

    const disusedOsmString = state.stopType.includes('osm_disused')
      ? buildRemovableChip({
          label: 'Disused OSM',
          badgeClass: 'filter-chip-unmatched',
          data: { type: 'masterDisusedOsm', target: '#masterDisusedOsmCheckbox' },
        })
      : '';

    const visibilityChips = [
      matchedDisplayString,
      unmatchedAtlasString,
      unmatchedOsmString,
      disusedOsmString,
    ].filter(Boolean);
    if (visibilityChips.length > 0) finalGroupStrings.push(buildOrGroupHtml(visibilityChips));

    const stationIdChips = state.searches.map((entry, index) => {
      if (entry.kind === 'route') {
        const normalizedRoute = normalizeRouteIdForDisplay(entry.value);
        return buildDirectionDropdownHtml({
          direction: entry.direction,
          mapIndex: index,
          routeLabel: `Route: ${normalizedRoute}`,
          showClose: true,
          routeId: entry.value,
          variantLabel: entry.variants ? entry.variants.label : '',
          variantTitle: entry.variants ? entry.variants.title : '',
        });
      }

      let labelText: string;
      let badgeClass: string;
      switch (entry.kind) {
        case 'atlas':
          labelText = `${sourceLabel()} ${sourceIdLabel()}: ${entry.value}`;
          badgeClass = 'filter-chip-atlas';
          break;
        case 'osm':
          labelText = `OSM Node ID: ${entry.value}`;
          badgeClass = 'filter-chip-osm';
          break;
        case 'station':
          labelText = `UIC: ${entry.value}`;
          badgeClass = 'filter-chip-secondary';
          break;
      }

      const tokenName = searchTokenNames.get(searchTokenKey(entry.kind, entry.value));
      const fullLabel = tokenName ? `${tokenName} · ${labelText}` : labelText;
      return buildRemovableChip({
        label: fullLabel,
        badgeClass,
        data: { type: 'station', index },
        closeChar: '×',
      });
    });

    const stationIdGroupHtml = buildOrGroupHtml(stationIdChips);
    if (stationIdGroupHtml) finalGroupStrings.push(stationIdGroupHtml);

    if (state.missingOsmOperator) {
      finalGroupStrings.push(
        buildRemovableChip({
          label: 'No operator tag',
          badgeClass: 'filter-chip-osm',
          data: { type: 'missingOsmOperator', target: '#filterMissingOsmOperator' },
        }),
      );
    }
    if (state.missingOsmOperatorWikidata) {
      finalGroupStrings.push(
        buildRemovableChip({
          label: 'No Wikidata tag',
          badgeClass: 'filter-chip-osm',
          data: { type: 'missingOsmOperatorWikidata', target: '#filterMissingOsmOperatorWikidata' },
        }),
      );
    }

    for (const definition of simpleArrayFilterDefinitions) {
      const groupHtml = definition.renderGroup(state[definition.stateKey]);
      if (groupHtml) finalGroupStrings.push(groupHtml);
    }

    if (state.osmGroups.length > 0) {
      if (state.osmGroups.includes('all')) {
        finalGroupStrings.push(
          buildRemovableChip({
            label: 'OSM Groups: All',
            badgeClass: 'filter-chip-osm',
            data: { type: 'osmGroup', target: '#filterOsmGroup' },
          }),
        );
      } else {
        const groupChips = state.osmGroups.map((group) =>
          buildRemovableChip({
            label: `OSM Group: ${formatOsmGroupTypeLabel(group)}`,
            badgeClass: 'filter-chip-osm',
            data: { type: 'specificOsmGroup', filter: group },
          }),
        );
        const grpHtml = buildOrGroupHtml(groupChips);
        if (grpHtml) finalGroupStrings.push(grpHtml);
      }
    }

    appendProblemFilterChips(state, finalGroupStrings);

    if (state.topN) {
      finalGroupStrings.push(
        buildRemovableChip({
          label: `Top ${state.topN} Distances`,
          badgeClass: 'filter-chip-secondary',
          data: { type: 'topN', filter: 'topN' },
        }),
      );
    }
    if (state.showDuplicatesOnly) {
      finalGroupStrings.push(
        buildRemovableChip({
          label: `Duplicate ${sourceLabel()}`,
          badgeClass: 'filter-chip-atlas',
          data: { type: 'showDuplicatesOnly' },
        }),
      );
    }

    if (container) {
      const activeCount = getActiveFilterCount(state);
      if (finalGroupStrings.length > 0) {
        if (activeCount === 1) {
          container.innerHTML =
            '<span class="header-summary__filters-prefix">Filter:</span>' +
            joinWithAndHtml(finalGroupStrings);
        } else {
          container.innerHTML = joinWithAndHtml(finalGroupStrings);
        }
      } else {
        container.innerHTML =
          '<span class="badge filter-chip-badge filter-chip-secondary me-1 mb-1">All entries</span>';
      }
      container.setAttribute('data-active-filter-count', String(activeCount));
    }

    syncFilterUrl();
  }

  function updateActiveFilters(): void {
    const allDistanceMethodsSelected = areAllFilterSelectorsChecked(
      DISTANCE_METHOD_CHECKBOX_SELECTORS,
    );
    const allRouteMethodsSelected = areAllFilterSelectorsChecked(ROUTE_METHOD_CHECKBOX_SELECTORS);

    // Note: master checkbox sync is handled by setupMasterCheckbox() bidirectional handlers.
    // Do NOT force-sync here — it races with setupMasterCheckbox's change propagation.
    state.stopType = [];
    if (isChecked('#masterMatchedCheckbox')) state.stopType.push('matched');
    if (isChecked('#masterUnmatchedAtlasCheckbox')) state.stopType.push('atlas_unmatched');
    if (isChecked('#masterUnmatchedOsmCheckbox')) state.stopType.push('osm_unmatched');
    if (isChecked('#masterDisusedOsmCheckbox')) state.stopType.push('osm_disused');

    state.showDuplicatesOnly = isChecked('#filterDuplicatesOnly');
    state.missingOsmOperator = isChecked('#filterMissingOsmOperator');
    state.missingOsmOperatorWikidata = isChecked('#filterMissingOsmOperatorWikidata');
    state.transportTypes = checkedValues('.filter-transport-type');
    state.osmEntityTypes = checkedValues('.filter-osm-entity-type');

    state.osmGroups = [];
    const osmGroupMasterChecked = isChecked('#filterOsmGroup');
    const selectedOsmGroupTypes = checkedValues('.filter-osm-group-type');
    if (osmGroupMasterChecked) {
      state.osmGroups = ['all'];
    } else if (selectedOsmGroupTypes.length > 0) {
      state.osmGroups = selectedOsmGroupTypes;
    }

    state.problemTypes = isChecked('#masterProblemsCheckbox')
      ? ['all']
      : checkedValues('.filter-problem-type');
    state.problemPriorities = checkedValues('.filter-problem-priority');

    state.matchedOptions = {
      allSelected: isChecked('#masterMatchedCheckbox'),
      methods: readIdentifierMatchFlags(true),
      distanceMatching: readDistanceMatchFlags(true, allDistanceMethodsSelected),
      routeMatching: readRouteMatchFlags(true, allRouteMethodsSelected),
    };

    state.unmatchedOptions = {
      allSelected: isChecked('#masterUnmatchedAtlasCheckbox'),
      reasons: {
        noNearbyOSM: isChecked('#filterNoNearbyOSM'),
        osmNearby: isChecked('#filterOSMNearby'),
      },
    };

    state.matchMethods = [];
    const selectedMatchedMethods = getSelectedMatchedMethodFilters(state);
    const selectedUnmatchedReasons = getSelectedUnmatchedReasonFilters(state);
    const hasMatchedScope = state.matchedOptions.allSelected || selectedMatchedMethods.length > 0;

    if (!state.matchedOptions.allSelected) {
      state.matchMethods = state.matchMethods.concat(selectedMatchedMethods);
    }
    if (!state.unmatchedOptions.allSelected) {
      state.matchMethods = state.matchMethods.concat(selectedUnmatchedReasons);
    }

    if (state.topN && !hasMatchedScope) {
      state.topN = null;
      setElementHtml('toggleTopNBtn', ACTIVATE_TOP_N_HTML);
      callbacks.clearTopNMarkers();
      setElementHtml('topNDistancesMessage', '');
    }
    const topNContainer = byId('topNDistancesContainer');
    if (topNContainer) topNContainer.style.display = hasMatchedScope ? '' : 'none';

    updateFiltersUI();
    callbacks.invalidateViewportCache();
    callbacks.loadDataForViewport();
    if (state.topN && hasMatchedScope) {
      callbacks.loadTopNMatches();
    } else if (!state.topN) {
      callbacks.clearTopNMarkers();
      setElementHtml('topNDistancesMessage', '');
    }
  }

  function clearAllFilters(): void {
    setChecked(
      '#masterMatchedCheckbox, #masterUnmatchedAtlasCheckbox, #masterUnmatchedOsmCheckbox, #masterDisusedOsmCheckbox',
      false,
    );
    setChecked(
      '#filterDuplicatesOnly, #filterMissingOsmOperator, #filterMissingOsmOperatorWikidata',
      false,
    );
    state.missingOsmOperator = false;
    state.missingOsmOperatorWikidata = false;
    setChecked('.filter-match-method, .filter-distance-method, .filter-route-method', false);
    setChecked('#masterDistanceMatchingCheckbox, #masterRouteMatchingCheckbox', false);
    setChecked('.filter-unmatched-method', false);
    setChecked('.filter-transport-type', false);
    setChecked('.filter-osm-entity-type', false);
    setChecked('.filter-osm-group, .filter-osm-pair-master, .filter-osm-group-type', false);
    setChecked('#masterProblemsCheckbox, .filter-problem-type, .filter-problem-priority', false);

    state.searches = [];
    syncRouteVariantUrl();

    const dropdowns = callbacks.getOperatorDropdowns();
    state.atlasOperators = [];
    dropdowns.atlas?.setSelection([]);
    state.osmOperators = [];
    dropdowns.osm?.setSelection([]);
    state.osmOperatorWikidata = [];
    dropdowns.osmWikidata?.setSelection([]);

    state.topN = null;
    resetTopNControls();
    callbacks.clearTopNMarkers();
    setElementHtml('topNDistancesMessage', '');

    updateActiveFilters();
    callbacks.updateHeaderSummary();
  }

  function addSearchToken(token: SearchTokenInput): void {
    const filterType = token.kind;
    const filterValue = token.value;
    const direction = token.direction || '';

    if (findSearchFilter(state.searches, filterType, filterValue, direction) !== -1) {
      notify('This filter is already applied.', 'info');
      return;
    }

    const entry: SearchFilter = {
      kind: filterType,
      value: filterValue,
      direction,
      variants: null,
    };
    state.searches.push(entry);

    // Call the backend first to see if the entry exists
    callbacks
      .fetchAndCenterSpecificStop(filterValue, filterType)
      .then((data) => {
        if (destroyed) return;
        const name = token.name || searchTokenNameFromStop(filterType, data?.stop);
        if (name) searchTokenNames.set(searchTokenKey(filterType, filterValue), name);
        updateFiltersUI();
        callbacks.invalidateViewportCache();
        callbacks.loadDataForViewport();
        callbacks.updateHeaderSummary();
      })
      .catch((error: unknown) => {
        if (destroyed) return;
        const entryIndex = state.searches.indexOf(entry);
        if (entryIndex !== -1) {
          state.searches.splice(entryIndex, 1);
        }
        const errorMessage =
          typeof error === 'string'
            ? error
            : error instanceof Error
              ? error.message
              : 'No matching entry found.';
        showSmartSearchError(errorMessage, false);
      });
  }

  function pickSearchSuggestion(item: SearchSuggestEntry): void {
    showSmartSearchError('');
    clearSmartSearchInput();
    addSearchToken({ kind: item.kind, value: item.value, name: item.name });
  }

  function searchTypedToken(parsed: Exclude<ParsedSmartSearch, { error: string }>): void {
    searchSuggest?.close();
    showSmartSearchError('');
    addSearchToken(parsed);
    clearSmartSearchInput();
  }

  function submitSmartSearch(): void {
    const input = byId<HTMLInputElement>('smartSearchInput');
    const raw = (input?.value ?? '').trim();
    const parsed = parseSmartSearchInput(raw);

    if (!('error' in parsed) && !(parsed.kind === 'route' && parsed.implicit)) {
      searchTypedToken(parsed);
      return;
    }
    if (!raw || !searchSuggest) {
      if ('error' in parsed) showSmartSearchError(parsed.error, true);
      else searchTypedToken(parsed);
      return;
    }

    // A name, or a dashed text that may be a name or a route ID: the best suggestion wins.
    searchSuggest.request(raw).then(
      (results) => {
        if (destroyed || results === null) return; // the text changed meanwhile
        if (results.length > 0 && results[0]) {
          searchSuggest?.close();
          pickSearchSuggestion(results[0]);
        } else if (!('error' in parsed)) {
          searchTypedToken(parsed);
        } else {
          showSmartSearchError(`No stop found named "${raw}". ${parsed.error}`, true);
        }
      },
      () => {
        if (destroyed) return;
        if ('error' in parsed) showSmartSearchError(parsed.error, true);
        else searchTypedToken(parsed);
      },
    );
  }

  function initSearchSuggestions(): void {
    const input = byId<HTMLInputElement>('smartSearchInput');
    const list = byId('smartSearchSuggestions');
    if (!input || !list) return;
    searchSuggest?.destroy();
    searchSuggest = attachSearchSuggest({
      input,
      list,
      onPick: pickSearchSuggestion,
      preselectFirst: shouldPreselectSuggestion,
    });
  }

  // Adds a search filter from a popup link and reloads the map. A filter that is
  // already applied is left as it is.
  function addSearchFilter(kind: SearchFilterKind, value: string, direction = ''): boolean {
    if (findSearchFilter(state.searches, kind, value, direction) !== -1) {
      notify('This filter is already applied.', 'info');
      return false;
    }
    state.searches.push({
      kind,
      value,
      direction: direction || '',
      variants: null,
    });

    updateFiltersUI();
    callbacks.invalidateViewportCache();
    callbacks.loadDataForViewport();
    callbacks.updateHeaderSummary();
    return true;
  }

  function filterByRoute(routeId: string, directions = ''): void {
    if (!routeId) {
      notify('This route has no ID to filter by.');
      return;
    }
    addSearchFilter('route', routeId, directions);
  }

  function addCustomFilter(value: string, filterType: SearchFilterKind): void {
    if (!value) return;
    addSearchFilter(filterType, value, '');
  }

  function setupMasterCheckbox(
    masterCheckboxSelector: string,
    childCheckboxSelector: string,
  ): void {
    const masterCheckboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>(masterCheckboxSelector),
    );
    const childCheckboxes = Array.from(
      document.querySelectorAll<HTMLInputElement>(childCheckboxSelector),
    );
    const signal = listenerSignal();

    for (const master of masterCheckboxes) {
      master.addEventListener(
        'change',
        () => {
          isBulkCheckboxSyncDepth += 1;
          try {
            // Trigger child listeners while suppressing expensive bulk reloads
            setChecked(childCheckboxes, master.checked, true);
          } finally {
            isBulkCheckboxSyncDepth -= 1;
          }
        },
        { signal },
      );
    }

    for (const child of childCheckboxes) {
      child.addEventListener(
        'change',
        () => {
          if (!child.checked) {
            setChecked(masterCheckboxes, false);
          } else if (childCheckboxes.every((box) => box.checked)) {
            setChecked(masterCheckboxes, true);
          }
        },
        { signal },
      );
    }
  }

  function setRouteDirection(index: number, direction: string): void {
    const entry = state.searches[index];
    if (!entry) return;
    entry.direction = direction;
    entry.variants = null;
    syncRouteVariantUrl();

    updateFiltersUI();
    callbacks.invalidateViewportCache();
    callbacks.loadDataForViewport();
    callbacks.updateHeaderSummary();
  }

  // GET /api/routes/variants, once per query.
  function fetchRouteVariants(
    params: Record<string, string | null | undefined>,
  ): Promise<RouteVariantsResponse> {
    const sortedEntries = Object.keys(params)
      .filter((key) => Boolean(params[key]))
      .sort()
      .map((key) => [key, params[key]!] as const);

    const cacheKey = sortedEntries
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');

    const existing = routeVariantRequests.get(cacheKey);
    if (existing) return existing;

    const queryParams: Record<string, string> = Object.fromEntries(sortedEntries);
    const request = fetchApi('/api/routes/variants', queryParams, {
      signal: lifecycle.signal,
    }).catch((error: unknown) => {
      routeVariantRequests.delete(cacheKey);
      throw error;
    });

    routeVariantRequests.set(cacheKey, request);
    return request;
  }

  function setRouteVariants(
    index: number,
    gtfs: RouteVariantSummary | null | undefined,
    osm: RouteVariantSummary | null | undefined,
  ): void {
    const entry = state.searches[index];
    if (!entry || (!gtfs && !osm)) return;
    entry.direction = '';
    entry.variants = {
      gtfs: gtfs ? gtfs.key : null,
      osm: osm ? osm.key : null,
      label: routeVariantLabel(gtfs, osm),
      title: routeVariantTitle(gtfs, osm),
    };
    syncRouteVariantUrl();
    updateFiltersUI();
    callbacks.invalidateViewportCache();
    callbacks.loadDataForViewport();
    callbacks.updateHeaderSummary();
  }

  // Adds the route filter a variant link names (data: /api/routes/variants).
  function addRouteVariantFilter(
    data: Pick<RouteVariantsResponse, 'route_id' | 'selected'>,
  ): void {
    if (!data.selected) return;
    const gtfs = data.selected.gtfs ?? null;
    const osm = data.selected.osm ?? null;
    if (!gtfs && !osm) return;
    state.searches.push({
      kind: 'route',
      value: data.route_id,
      direction: '',
      variants: null,
    });
    setRouteVariants(state.searches.length - 1, gtfs, osm);
  }

  // Fills a route chip's dropdown with the route's variants under their direction.
  function loadRouteVariantOptions(dropdown: Element): void {
    const container = dropdown.querySelector<HTMLElement>('.direction-variants');
    const routeId = dropdown.getAttribute('data-route-id');
    if (!container || !routeId || container.getAttribute('data-state')) return;
    container.setAttribute('data-state', 'loading');
    const selected = state.searches[Number(dropdown.getAttribute('data-index'))]?.variants ?? null;

    fetchRouteVariants({ route_id: routeId })
      .then((data) => {
        if (destroyed) return;
        let html = '';
        data.variants.forEach((entry, index) => {
          const direction = entry.direction_id;
          const prevDirection = index > 0 ? data.variants[index - 1]?.direction_id : undefined;
          if (index === 0 || direction !== prevDirection) {
            // A direction is an option (all its variants); variants without one only get a heading.
            html +=
              direction === '0' || direction === '1'
                ? `<div class="direction-option direction-option--direction" data-direction="${direction}">Direction ${direction}<span class="direction-option__hint">all variants</span></div>`
                : '<div class="direction-group">Other variants</div>';
          }
          const isCurrent = Boolean(
            selected &&
              selected.gtfs === (entry.gtfs ? entry.gtfs.key : null) &&
              selected.osm === (entry.osm ? entry.osm.key : null),
          );
          html += routeVariantOptionHtml(entry, index, isCurrent);
        });
        loadedRouteVariants.set(routeId, data.variants);
        if (html) container.innerHTML = html;
        container.setAttribute('data-state', 'loaded');
      })
      .catch(() => {
        if (destroyed) return;
        // The directions stay; opening the list again retries.
        container.setAttribute('data-state', '');
      });
  }

  function toggleDirectionDropdown(dropdown: Element): void {
    const options = dropdown.querySelector<HTMLElement>('.direction-options');
    if (options && options.style.display !== 'none') {
      setDirectionDropdownOpen(dropdown, false);
    } else {
      closeDirectionDropdowns();
      loadRouteVariantOptions(dropdown);
      setDirectionDropdownOpen(dropdown, true);
    }
  }

  function checkFilterBoxes(selector: string, values: readonly string[]): void {
    document.querySelectorAll<HTMLInputElement>(selector).forEach((box) => {
      if (values.includes(box.value)) setChecked([box], true, true);
    });
  }

  function pushSearchFilter(token: ParsedSearchFilter): void {
    if (findSearchFilter(state.searches, token.kind, token.value, token.direction) !== -1) return;
    state.searches.push({
      kind: token.kind,
      value: token.value,
      direction: token.direction ?? '',
      variants: null,
    });
  }

  // Names the chips of restored stop filters from the public lookup.
  function loadSearchFilterNames(tokens: readonly ParsedSearchFilter[]): void {
    const lookupKeys: Partial<Record<SearchFilterKind, string>> = {
      station: 'uic_ref',
      atlas: 'sloid',
      osm: 'osm',
    };

    tokens
      .filter((token) => Boolean(lookupKeys[token.kind]))
      .slice(0, 10)
      .forEach((token) => {
        const paramKey = lookupKeys[token.kind];
        if (!paramKey) return;
        const value =
          token.kind === 'osm' ? (searchFilterText('osm', token.value) ?? '') : token.value;
        if (!value || /^osm:/.test(value)) return;
        fetchApi('/api/lookup', { [paramKey]: value }, { signal: lifecycle.signal })
          .then((data) => {
            if (destroyed) return;
            const first = data?.results?.[0];
            const side = first ? (token.kind === 'osm' ? first.osm : first.source) : null;
            if (!side?.name) return;
            searchTokenNames.set(searchTokenKey(token.kind, token.value), side.name);
            updateFiltersUI();
          })
          .catch(() => {
            /* the chip keeps its identifier */
          });
      });
  }

  // Sets the controls and search filters a link names; the caller then runs updateActiveFilters().
  // The operator filters are restored by restoreOperatorFiltersFromUrl() in main.ts.
  function restoreFiltersFromUrl(search: string = window.location.search): void {
    const params = new URLSearchParams(search);

    isBulkCheckboxSyncDepth += 1;
    try {
      const scope = parseCsvParam(params, 'stop_filter');
      const scopeControls: ReadonlyArray<readonly [string, string]> = [
        ['matched', '#masterMatchedCheckbox'],
        ['atlas_unmatched', '#masterUnmatchedAtlasCheckbox'],
        ['osm_unmatched', '#masterUnmatchedOsmCheckbox'],
        ['osm_disused', '#masterDisusedOsmCheckbox'],
      ];
      for (const [value, selector] of scopeControls) {
        if (scope.includes(value)) setChecked(selector, true, true);
      }

      checkFilterBoxes(
        '.filter-match-method, .filter-distance-method, .filter-route-method, .filter-unmatched-method',
        parseCsvParam(params, 'match_method'),
      );
      checkFilterBoxes('.filter-transport-type', parseCsvParam(params, 'transport_types'));
      checkFilterBoxes('.filter-osm-entity-type', parseCsvParam(params, 'osm_entity_types'));

      const groups = parseCsvParam(params, 'osm_group_types');
      if (groups.includes('all')) setChecked('#filterOsmGroup', true, true);
      else checkFilterBoxes('.filter-osm-group-type', groups);

      if (params.get('show_duplicates_only') === 'true') setChecked('#filterDuplicatesOnly', true);

      const problemTypes = parseCsvParam(params, 'problem_type');
      if (problemTypes.includes('all')) setChecked('#masterProblemsCheckbox', true, true);
      else checkFilterBoxes('.filter-problem-type', problemTypes);

      checkFilterBoxes('.filter-problem-priority', parseCsvParam(params, 'priority'));
    } finally {
      isBulkCheckboxSyncDepth -= 1;
    }

    const rawTopN = params.get('top_n');
    const topN = rawTopN !== null ? parseInt(rawTopN, 10) : NaN;
    if (topN > 0) {
      state.topN = topN;
      const topNInput = byId<HTMLInputElement>('topDistance');
      if (topNInput) topNInput.value = String(topN);
      setElementHtml('toggleTopNBtn', REMOVE_TOP_N_HTML);
    }

    const tokens = params
      .getAll('search')
      .map((text) => parseSearchFilterText(text))
      .filter((token): token is ParsedSearchFilter => token !== null);
    tokens.forEach(pushSearchFilter);
    loadSearchFilterNames(tokens);
  }

  function initEventHandlers(): void {
    if (destroyed) return;
    if (eventListeners) {
      eventListeners.abort();
      eventListeners = null;
    }
    const signal = listenerSignal();

    onEach('#filterMissingOsmOperator', 'change', function () {
      const box = this as HTMLInputElement;
      if (box.checked) {
        state.osmOperators = [];
        callbacks.getOperatorDropdowns().osm?.setSelection([]);
      }
      updateActiveFilters();
      callbacks.updateHeaderSummary();
    });

    onEach('#filterMissingOsmOperatorWikidata', 'change', function () {
      const box = this as HTMLInputElement;
      if (box.checked) {
        state.osmOperatorWikidata = [];
        callbacks.getOperatorDropdowns().osmWikidata?.setSelection([]);
      }
      updateActiveFilters();
      callbacks.updateHeaderSummary();
    });

    // Remove filter badge and update filters
    document.addEventListener(
      'click',
      (e) => {
        const target = e.target instanceof Element ? e.target : null;
        const link = target?.closest<HTMLElement>('.remove-filter');
        if (!link) return;
        e.preventDefault();
        e.stopPropagation();

        const type = link.dataset.type ?? '';
        const filterValue = link.dataset.filter ?? '';
        const index = link.dataset.index !== undefined ? Number(link.dataset.index) : undefined;
        const targetCheckboxId = link.dataset.target;

        let needsManualUpdateCall = false;

        if (targetCheckboxId) {
          // Covers checkbox-driven filters linked by data-target (matched, unmatched,
          // osmGroup all, missingOsmOperator*, problem type/priority).
          setChecked(targetCheckboxId, false, true);
        } else {
          const simpleArrayRemoval = removeSimpleArrayFilter(type, filterValue);
          if (simpleArrayRemoval !== null) {
            needsManualUpdateCall = simpleArrayRemoval;
          } else {
            switch (type) {
              case 'station':
                if (index !== undefined && index >= 0 && index < state.searches.length) {
                  state.searches.splice(index, 1);
                  syncRouteVariantUrl();
                }
                needsManualUpdateCall = true;
                break;
              case 'topN':
                state.topN = null;
                resetTopNControls();
                needsManualUpdateCall = true;
                break;
              case 'showDuplicatesOnly':
                setChecked('#filterDuplicatesOnly', false, true);
                break;
              case 'specificOsmGroup': {
                const remainingOsmGroupTypes = checkedValues('.filter-osm-group-type').filter(
                  (value) => value !== filterValue,
                );
                if (remainingOsmGroupTypes.length === 0) {
                  setChecked('#filterOsmGroup', false, true);
                } else {
                  setCheckedByValue('.filter-osm-group-type', filterValue, false, true);
                }
                break;
              }
              default:
                console.warn('Unhandled filter removal type or missing data-target:', type);
                needsManualUpdateCall = true;
                break;
            }
          }
        }

        if (needsManualUpdateCall) {
          updateActiveFilters();
          callbacks.updateHeaderSummary();
        }
      },
      { signal },
    );

    // Direction dropdown toggle + option selection + outside click close
    document.addEventListener(
      'click',
      (e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;

        const option = target.closest<HTMLElement>('.direction-option');
        if (option) {
          const dropdown = option.closest<HTMLElement>('.direction-dropdown');
          if (!dropdown) return;
          e.preventDefault();
          e.stopPropagation();

          const direction = option.dataset.direction ?? '';
          const index = Number(dropdown.dataset.index);
          const variant = option.getAttribute('data-variant');

          if (variant !== null) {
            const routeId = dropdown.getAttribute('data-route-id') ?? '';
            const entry = loadedRouteVariants.get(routeId)?.[Number(variant)];
            if (entry) setRouteVariants(index, entry.gtfs, entry.osm);
          } else {
            setRouteDirection(index, direction);
          }

          setDirectionDropdownOpen(dropdown, false);
          return;
        }

        const dropdown = target.closest<HTMLElement>('.direction-dropdown');
        if (dropdown) {
          e.preventDefault();
          e.stopPropagation();
          // A heading in the variant list is not an option: keep it open.
          if (target.closest('.direction-options')) return;
          toggleDirectionDropdown(dropdown);
          return;
        }

        closeDirectionDropdowns();
      },
      { signal },
    );

    // Setup subgroup master checkboxes BEFORE the general change handler,
    // so master checkbox state is updated before updateActiveFilters() reads it.
    // Order matters: set up leaf-level masters first, then the top-level master.
    setupMasterCheckbox('#masterUnmatchedAtlasCheckbox', '.filter-unmatched-method');
    setupMasterCheckbox('#masterDistanceMatchingCheckbox', '.filter-distance-method');
    setupMasterCheckbox('#masterRouteMatchingCheckbox', '.filter-route-method');
    setupMasterCheckbox('#filterOsmPairMaster', '.filter-osm-pair-type');
    setupMasterCheckbox('#filterOsmGroup', '.filter-osm-group-type, #filterOsmPairMaster');
    setupMasterCheckbox(
      '#masterMatchedCheckbox',
      '.filter-match-method, .filter-distance-method, .filter-route-method',
    );
    setupMasterCheckbox('#masterProblemsCheckbox', '.filter-problem-type');

    // Attach change handlers to filter checkboxes and input elements.
    onEach(
      '.master-filter-checkbox, .filter-match-method, .filter-distance-method, .filter-route-method, .filter-unmatched-method, .filter-duplicates-only, .filter-transport-type, .filter-osm-entity-type, .filter-osm-group, .filter-osm-pair-master, .filter-osm-group-type, #masterUnmatchedAtlasCheckbox, #masterUnmatchedOsmCheckbox, #masterDisusedOsmCheckbox, #masterProblemsCheckbox, .filter-problem-type, .filter-problem-priority',
      'change',
      () => {
        if (isBulkCheckboxSyncDepth > 0) return;
        updateActiveFilters();
        callbacks.updateHeaderSummary();
      },
    );

    // Smart search input: clear errors, toggle format hint, handle suggestions & Enter.
    onEach('#smartSearchInput', 'input', function () {
      const input = this as HTMLInputElement;
      clearHintBlurTimer();
      showSmartSearchError('');
      const hint = byId('smartSearchHint');
      if (hint) {
        hint.classList.toggle('d-none', Boolean(input.value.trim()));
      }
    });

    onEach('#smartSearchInput', 'focus', function () {
      const input = this as HTMLInputElement;
      clearHintBlurTimer();
      const hint = byId('smartSearchHint');
      if (hint && !input.value.trim()) {
        hint.classList.remove('d-none');
      }
    });

    onEach('#smartSearchInput', 'blur', () => {
      clearHintBlurTimer();
      // Small delay so the hint doesn't flicker if user clicks inside it
      hintBlurTimer = setTimeout(() => {
        hintBlurTimer = null;
        if (destroyed) return;
        const hint = byId('smartSearchHint');
        if (hint) hint.classList.add('d-none');
      }, 150);
    });

    initSearchSuggestions();

    onEach('#smartSearchInput', 'keydown', (e) => {
      if (searchSuggest?.handleKeydown(e)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSmartSearch();
      }
    });

    // Toggle button for Top N filter
    onEach('#toggleTopNBtn', 'click', function () {
      if (state.topN) {
        state.topN = null;
        this.innerHTML = ACTIVATE_TOP_N_HTML;
      } else {
        const topNInput = byId<HTMLInputElement>('topDistance');
        const n = parseInt(topNInput ? topNInput.value : '', 10);
        if (n > 0) {
          state.topN = n;
          this.innerHTML = REMOVE_TOP_N_HTML;
        } else {
          notify('Enter a number of 1 or more for Top N.');
          return;
        }
      }
      updateActiveFilters();
      callbacks.updateHeaderSummary();
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    clearHintBlurTimer();
    lifecycle.abort();
    eventListeners?.abort();
    eventListeners = null;
    searchSuggest?.destroy();
    searchSuggest = null;
    routeVariantRequests.clear();
    loadedRouteVariants.clear();
    searchTokenNames.clear();
    filterUrlSyncEnabled = false;
  }

  return {
    state,
    searchTokenNames,
    getActiveFilterCount: () => getActiveFilterCount(state),
    filterUrlQuery: () => buildFilterUrlQuery(state),
    routeVariantsParam: () => routeVariantsParam(state.searches),
    initEventHandlers,
    initSearchSuggestions,
    setupMasterCheckbox,
    updateActiveFilters,
    updateFiltersUI,
    clearAllFilters,
    addSearchFilter,
    filterByRoute,
    addCustomFilter,
    addSearchToken,
    submitSmartSearch,
    setRouteDirection,
    setRouteVariants,
    addRouteVariantFilter,
    fetchRouteVariants,
    syncRouteVariantUrl,
    syncFilterUrl,
    enableFilterUrlSync,
    restoreFiltersFromUrl,
    removeSimpleArrayFilter,
    destroy,
  };
}
