/**
 * Declarative HTML renderer and delegated interaction binder for Leaflet stop popups
 * across the main map, problems view, and GTFS/SLOID routes view.
 *
 * Security & UX guarantees:
 * - Zero inline `onclick` attributes — all interactions dispatch via `data-popup-action`.
 * - All untrusted ATLAS/OSM/GTFS fields and attributes are HTML-escaped via `escapeHtml`.
 * - Filter and route filter links are opt-in (`enableFilterLinks`, `enableRouteLinks` default to `false`).
 * - Every `target="_blank"` link carries `rel="noopener noreferrer"`.
 */
import type { AtlasMatchRow, OsmMatchRow, RouteSummary, StopData } from '../../types/api';
import {
  buildOsmBrowseUrl,
  buildOsmEditorUrl,
  parseOsmElementRef,
  type OsmElementRef,
} from '../shared/osm';
import {
  escapeHtml,
  hasCapability,
  routeSourceLabel,
  sourceIdLabelHtml,
  sourceLabelHtml,
  sourceUrl,
} from '../shared/utils';
import { refreshPopupLayoutForElement } from './move-popup';
import {
  createCollapsible,
  createFilterLink,
  formatAtlasRouteList,
  formatRouteList,
  normalizeRoutes,
  toggleCollapsible,
  type CollapsibleResult,
  type RouteInput,
} from './popup-utils';

const COLLAPSIBLE_DEFAULT_EXPANDED = false;
const TWO_SIDED_STOP_DOC_URL = '/docs/reference_matching#two-sided-stops-two_sided_stop';

const OSM_NODE_TYPE_MAP: Readonly<Record<string, string>> = {
  railway_station: 'Railway Station',
  ferry_terminal: 'Ferry Terminal',
  aerialway: 'Aerialway',
  platform: 'Platform',
  stop_position: 'Stop Position',
};

type CoordValue = number | string | null | undefined;
type BubbleEntityType = 'atlas' | 'osm' | 'gtfs';
type PopupRow = [label: string, valueHtml: string];

export interface PopupStopData
  extends Partial<
    Omit<StopData, 'atlas_lat' | 'atlas_lon' | 'osm_lat' | 'osm_lon' | 'routes_gtfs' | 'routes_osm'>
  > {
  atlas_lat?: CoordValue;
  atlas_lon?: CoordValue;
  osm_lat?: CoordValue;
  osm_lon?: CoordValue;
  routes_gtfs?: RouteInput[];
  routes_osm?: RouteInput[];
  isOperatorMismatch?: boolean;
}

export interface PopupRenderOptions {
  enableFilterLinks?: boolean;
  enableRouteLinks?: boolean;
  hideRoutesAndNotes?: boolean;
  hideMatchMetadata?: boolean;
  permalinks?: boolean;
  mainMapUrl?: (type: BubbleEntityType, ref: string | number | null | undefined) => string | null | undefined;
  suppressMatchToggle?: boolean;
}

export interface RenderBubbleOptions extends PopupRenderOptions {
  type: 'atlas' | 'osm';
  unmatched?: boolean;
  actionButtonHtml?: string;
}

export interface GtfsMatchedSloidInput {
  sloid: string;
  uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: CoordValue;
  atlas_lon?: CoordValue;
  match_method?: string | null;
  distance_m?: number | null;
  routes_gtfs?: RouteSummary[];
}

export interface AtlasMatchedGtfsInput {
  stop_id: string;
  stop_name?: string | null;
  uic_number?: string | null;
  local_ref?: string | null;
  normalized_local_ref?: string | null;
  stop_lat?: CoordValue;
  stop_lon?: CoordValue;
  match_method?: string | null;
  distance_m?: number | null;
  routes_gtfs?: RouteSummary[];
}

export interface GtfsReferencePopupInput {
  entity_type: 'gtfs';
  id?: string | number | null;
  stop_id: string;
  stop_name?: string | null;
  uic_number?: string | null;
  local_ref?: string | null;
  normalized_local_ref?: string | null;
  stop_lat?: CoordValue;
  stop_lon?: CoordValue;
  matched_sloid_count?: number;
  candidate_atlas_count?: number;
  routes_gtfs?: RouteSummary[];
  matched_sloids?: GtfsMatchedSloidInput[];
}

export interface AtlasReferencePopupInput {
  entity_type: 'atlas';
  id?: string | number | null;
  sloid: string;
  uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: CoordValue;
  atlas_lon?: CoordValue;
  matched_gtfs_count?: number;
  same_uic_gtfs_count?: number;
  routes_gtfs?: RouteSummary[];
  matched_gtfs?: AtlasMatchedGtfsInput[];
}

export type GtfsSloidPopupInput = GtfsReferencePopupInput | AtlasReferencePopupInput;

export interface PopupInteractionCallbacks {
  onFilterRoute?: (routeId: string, directions: string) => void;
  onAddFilter?: (value: string, type: string) => void;
}

interface AtlasBubbleData {
  id?: string | number | null;
  sloid?: string | null;
  uic_ref?: string | null;
  osm_uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: CoordValue;
  atlas_lon?: CoordValue;
  distance_m?: number | string | null;
  match_type?: string | null;
  match_method?: string | null;
  routes_gtfs?: RouteInput[];
  stop_type?: string | null;
  isOperatorMismatch?: boolean;
  matched_gtfs_count?: number;
  same_uic_gtfs_count?: number;
  matched_gtfs?: AtlasMatchedGtfsInput[];
}

interface OsmBubbleData {
  id?: string | number | null;
  osm_node_id?: string | null;
  uic_ref?: string | null;
  osm_name?: string | null;
  osm_uic_name?: string | null;
  osm_uic_ref?: string | null;
  osm_local_ref?: string | null;
  osm_network?: string | null;
  osm_operator?: string | null;
  osm_operator_wikidata?: string | null;
  osm_network_wikidata?: string | null;
  osm_public_transport?: string | null;
  osm_amenity?: string | null;
  osm_aerialway?: string | null;
  osm_railway?: string | null;
  osm_node_type?: string | null;
  osm_lat?: CoordValue;
  osm_lon?: CoordValue;
  distance_m?: number | string | null;
  match_type?: string | null;
  routes_osm?: RouteInput[];
  osm_tags?: Record<string, string | number | boolean | null> | null;
  osm_lifecycle?: string | null;
  stop_type?: string | null;
  isOperatorMismatch?: boolean;
}

interface MatchPair {
  atlas: AtlasBubbleData;
  osm: OsmBubbleData;
  distance_m: number | string | null | undefined;
  match_type: string | null | undefined;
}

type BubbleSpec =
  | { type: 'atlas'; data: AtlasBubbleData }
  | { type: 'osm'; data: OsmBubbleData };

interface CompareRow {
  label: string;
  atlas: string | null;
  osm: string | null;
  differs?: boolean;
}

let detailPanelCount = 0;

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function escapeOrFallback(value: unknown, fallback = 'N/A'): string {
  return hasValue(value) ? escapeHtml(value) : fallback;
}

function formatDistanceMeters(distanceM: number | string | null | undefined): string | null {
  if (!hasValue(distanceM)) return null;
  const parsed = typeof distanceM === 'number' ? distanceM : parseFloat(String(distanceM));
  if (Number.isNaN(parsed)) return null;
  return `${parsed.toFixed(1)} m`;
}

// 7 decimals (about 1 cm), as OSM stores them, so every source has the same precision.
function formatCoordinate(value: CoordValue): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(Number(parsed.toFixed(7))) : escapeHtml(value);
}

function formatCoords(lat: CoordValue, lon: CoordValue): string | null {
  if (!hasValue(lat) || !hasValue(lon)) return null;
  return `(${formatCoordinate(lat)}, ${formatCoordinate(lon)})`;
}

// The section of the docs that explains the rule behind a match type. Identifier,
// two-sided stop and reference types start with the profile's namespace, such as uic_.
function getMatchDocUrl(matchType: string | null | undefined): string | null {
  if (!matchType) return null;
  const mt = String(matchType).toLowerCase();
  if (/_group_(long_)?distance$/.test(mt)) {
    return '/docs/distance_matching#group-distance-rules-group_distance-and-group_long_distance';
  }
  if (mt === 'local_ref_distance') {
    return '/docs/distance_matching#local_ref-distance-rule-local_ref_distance';
  }
  if (mt.startsWith('distance_')) return '/docs/distance_matching#nearest-candidate-rules';
  if (mt.endsWith('_identifier')) return '/docs/reference_matching#identifier-matching-identifier';
  if (mt.endsWith('_two_sided_stop')) return TWO_SIDED_STOP_DOC_URL;
  if (mt.includes('_reference_')) return '/docs/reference_matching#how-the-reference-rule-works';
  if (mt.startsWith('name_')) return '/docs/name_matching';
  if (mt.startsWith('gtfs_')) return '/docs/gtfs_route_matching';
  return null;
}

function withMatchDocLink(safeText: string, docUrl: string | null): string {
  if (!docUrl) return safeText;
  return `${safeText} <a href="${escapeHtml(docUrl)}" class="doc-link" target="_blank" rel="noopener noreferrer" title="What this matching rule does"><i class="fas fa-info-circle" aria-hidden="true"></i></a>`;
}

function buildMatchTypeHtml(matchType: string | null | undefined): string {
  const raw = hasValue(matchType) ? String(matchType) : 'N/A';
  return withMatchDocLink(escapeHtml(raw), getMatchDocUrl(raw));
}

// An effectively matched element is the middle of a two-sided stop whose sides are
// matched. It has no match of its own, so no match type: its stop type names it.
function buildOsmMatchTypeHtml(data: OsmBubbleData): string {
  if (data.stop_type === 'effectively_matched') {
    return withMatchDocLink('Middle of a matched two-sided stop', TWO_SIDED_STOP_DOC_URL);
  }
  return buildMatchTypeHtml(data.match_type);
}

function buildFilterText(
  value: string | number | null | undefined,
  type: string,
  options?: PopupRenderOptions,
  displayText?: string | null,
): string {
  if (!hasValue(value)) return 'N/A';
  return createFilterLink(value, type, displayText, {
    enableFilterLink: options?.enableFilterLinks === true,
  });
}

function getBubbleClass(type: BubbleEntityType): string {
  if (type === 'atlas') return 'atlas-match';
  if (type === 'osm') return 'osm-match';
  return 'gtfs-match';
}

function buildPopupTableRowsHtml(rows: readonly PopupRow[]): string {
  if (rows.length === 0) return '';
  return `<table class="popup-table">${rows.map(([label, value]) => `<tr><td>${label}:</td><td>${value}</td></tr>`).join('')}</table>`;
}

function buildSeeMatchesButtonHtml(matchCount = 1): string {
  const label = matchCount > 1 ? `See Matches (${matchCount})` : 'See Matches';
  return `<button type="button" class="btn btn-sm popup-action-btn" data-popup-action="show-matches">${label}</button>`;
}

// The bar at the top of every matches view; it returns to the stop's card.
function buildMatchesBarHtml(): string {
  return `
            <div class="popup-view-bar">
                <button type="button" class="popup-view-back" data-popup-action="hide-matches"><i class="fas fa-chevron-left" aria-hidden="true"></i> Close Matches</button>
            </div>`;
}

function formatPopupMono(value: string | number | null | undefined): string {
  return `<span class="popup-mono">${escapeOrFallback(value)}</span>`;
}

function appendIndividualMatchMetadataRows(
  rows: PopupRow[],
  data: { match_method?: string | null; distance_m?: number | string | null },
): PopupRow[] {
  if (hasValue(data.match_method)) {
    rows.push(['Mapping Method', buildMatchTypeHtml(data.match_method)]);
  }

  const distance = formatDistanceMeters(data.distance_m);
  if (distance) {
    rows.push(['Distance', distance]);
  }

  return rows;
}

function collectMappingMethods(
  items: readonly { match_method?: string | null }[] | null | undefined,
): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];

  const seen = new Set<string>();
  const methods: string[] = [];
  for (const item of items) {
    const matchMethod = hasValue(item?.match_method) ? String(item.match_method).trim() : '';
    if (!matchMethod || seen.has(matchMethod)) continue;
    seen.add(matchMethod);
    methods.push(matchMethod);
  }
  return methods;
}

function buildMappingMethodRow(
  items: readonly { match_method?: string | null }[] | null | undefined,
): PopupRow | null {
  const methods = collectMappingMethods(items);
  if (methods.length === 0) return null;

  return [
    methods.length === 1 ? 'Mapping Method' : 'Mapping Methods',
    methods.map(buildMatchTypeHtml).join(', '),
  ];
}

// The Index page turns this into a permalink; the raw id keeps the
// URL format in one place (Permalinks.stopParams).
function buildCopyLinkButtonHtml(type: BubbleEntityType, ref: string | number): string {
  return `<button type="button" class="popup-copy-link" data-permalink-type="${escapeHtml(type)}" data-permalink-ref="${escapeHtml(ref)}" title="Copy a link that opens the map on this stop"><i class="fas fa-link"></i> Copy link</button>`;
}

interface RenderBubbleCardOptions {
  type: BubbleEntityType;
  unmatched?: boolean;
  headerHtml: string;
  rows?: readonly PopupRow[];
  sectionsHtml?: string;
  footerHtml?: string;
  osmEditorUrl?: string | null;
  permalinkRef?: string | number | null;
  mainMapUrl?: string | null;
}

function renderBubbleCard(options: RenderBubbleCardOptions): string {
  const {
    type,
    unmatched = false,
    headerHtml,
    rows = [],
    sectionsHtml = '',
    footerHtml = '',
    osmEditorUrl = null,
    permalinkRef = null,
    mainMapUrl = null,
  } = options;

  const bubbleClass = getBubbleClass(type);
  const unmatchedClass = unmatched ? ' unmatched' : '';
  const links: string[] = [];

  if (type === 'osm' && osmEditorUrl) {
    links.push(
      `<a href="${escapeHtml(osmEditorUrl)}" class="osm-editor-link" target="_blank" rel="noopener noreferrer"><i class="fas fa-external-link-alt"></i> Edit in OSM iD Editor</a>`,
    );
  }
  if (hasValue(permalinkRef) && permalinkRef != null) {
    links.push(buildCopyLinkButtonHtml(type, permalinkRef));
  }
  if (hasValue(mainMapUrl) && mainMapUrl) {
    links.push(
      `<a href="${escapeHtml(mainMapUrl)}" class="popup-main-map-link" target="_blank" rel="noopener noreferrer" title="Open the main map on this stop in a new tab"><i class="fas fa-map-marked-alt"></i> Open in main map</a>`,
    );
  }

  const osmEditorLinkHtml =
    links.length > 0 ? `<div class="osm-editor-link-container mt-2">${links.join('')}</div>` : '';

  return `
            <div class="${bubbleClass}${unmatchedClass}">
                <div class="bubble-body">
                    ${headerHtml}
                    ${buildPopupTableRowsHtml(rows)}
                    ${osmEditorLinkHtml}
                    ${sectionsHtml}
                    ${footerHtml}
                </div>
            </div>`;
}

function getOsmTypeDisplay(data: OsmBubbleData, withFallback: boolean): string | null {
  if (data.osm_node_type && OSM_NODE_TYPE_MAP[data.osm_node_type]) {
    return OSM_NODE_TYPE_MAP[data.osm_node_type] ?? null;
  }

  const transportTypes: string[] = [];
  if (data.osm_amenity === 'ferry_terminal') transportTypes.push('Ferry Terminal');
  if (data.osm_aerialway === 'station') transportTypes.push('Aerialway Station');
  if (data.osm_railway === 'tram_stop') transportTypes.push('Tram Stop');
  if (data.osm_public_transport === 'station') transportTypes.push('Station');
  if (data.osm_public_transport === 'platform') transportTypes.push('Platform');
  if (data.osm_public_transport === 'stop_position') transportTypes.push('Stop Position');

  if (transportTypes.length > 0) return transportTypes.join(', ');
  return withFallback ? 'N/A' : null;
}

function stopHasMatches(stop: PopupStopData | null | undefined): boolean {
  if (!stop || stop.stop_type !== 'matched') return false;
  if (Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0) return true;
  if (Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0) return true;
  return hasValue(stop.atlas_lat) && hasValue(stop.osm_lat);
}

function buildBubbleHeader(
  data: AtlasBubbleData & OsmBubbleData,
  type: 'atlas' | 'osm',
  unmatched: boolean,
): string {
  const disused = type === 'osm' && data.stop_type === 'osm_disused';
  let headerText = disused ? 'Disused ' : unmatched ? 'Unmatched ' : '';
  let linkHtml = '';

  if (type === 'atlas') {
    const label = sourceLabelHtml();
    headerText += `${label} Stop`;
    const resolvedUrl = sourceUrl(data);
    if (resolvedUrl) {
      linkHtml = ` <a href="${escapeHtml(resolvedUrl)}" target="_blank" rel="noopener noreferrer">(view on ${label})</a>`;
    }
  } else {
    headerText += 'OSM Node';
    if (hasValue(data.osm_node_id)) {
      const browseUrl = buildOsmBrowseUrl(data.osm_node_id);
      if (browseUrl) {
        linkHtml = ` <a href="${escapeHtml(browseUrl)}" target="_blank" rel="noopener noreferrer" title="View on OpenStreetMap">(view on OSM)</a>`;
      }
    }
  }

  return `<h5>${headerText}${linkHtml}</h5>`;
}

function buildGtfsBubbleHeader(unmatched: boolean): string {
  return `<h5>${unmatched ? 'Unmatched ' : ''}GTFS Stop</h5>`;
}

// The ATLAS platform an OSM element names in its ref:sloid tag. Only the
// single-stop payloads behind a popup carry osm_tags.
function osmRefSloid(data: { osm_tags?: Record<string, string | number | boolean | null> | null }): string | null {
  const value = data.osm_tags?.['ref:sloid'];
  return hasValue(value) ? String(value) : null;
}

// The tags an OSM card shows as rows of its own, keyed by tag.
function osmCardShownTags(data: OsmBubbleData): Record<string, unknown> {
  return {
    uic_ref: data.osm_uic_ref,
    'ref:sloid': osmRefSloid(data),
    name: data.osm_name,
    uic_name: data.osm_uic_name,
    local_ref: data.osm_local_ref,
    network: data.osm_network,
    operator: data.osm_operator,
    'operator:wikidata': data.osm_operator_wikidata,
    'network:wikidata': data.osm_network_wikidata,
  };
}

// The tags a pair's comparison shows (see buildCompareRows), keyed by tag.
function compareShownTags(osm: OsmBubbleData): Record<string, unknown> {
  return {
    uic_ref: osm.osm_uic_ref,
    'ref:sloid': osmRefSloid(osm),
    name: osm.osm_name,
    local_ref: osm.osm_local_ref,
    operator: osm.osm_operator,
  };
}

// Every tag of the element, less those the popup already shows with the same
// value; the count stays the element's total.
function buildOsmTagsTable(
  tags: Record<string, string | number | boolean | null> | null | undefined,
  shown: Record<string, unknown> = {},
): { count: number; html: string } | null {
  if (!tags || typeof tags !== 'object') return null;
  const keys = Object.keys(tags).sort();
  if (keys.length === 0) return null;

  const textOf = (value: unknown): string => (value == null ? '' : String(value));
  const rows = keys
    .filter((key) => !hasValue(shown[key]) || textOf(shown[key]) !== textOf(tags[key]))
    .map((key) => `<tr><td>${escapeHtml(key)}</td><td>${escapeHtml(textOf(tags[key]))}</td></tr>`)
    .join('');

  const html = rows
    ? `<table class="popup-osm-tags">${rows}</table>`
    : '<p class="text-muted mb-0">Every tag is shown above.</p>';
  return { count: keys.length, html };
}

function buildOsmTagsCollapsible(data: OsmBubbleData): CollapsibleResult | null {
  const table = buildOsmTagsTable(data.osm_tags, osmCardShownTags(data));
  return table ? createCollapsible(`OSM tags (${table.count})`, table.html, false) : null;
}

function buildBubbleCollapsibles(
  data: {
    routes_gtfs?: RouteInput[];
    routes_osm?: RouteInput[];
    osm_tags?: Record<string, string | number | boolean | null> | null;
  },
  type: 'atlas' | 'osm',
  hideRoutesAndNotes: boolean,
  options: PopupRenderOptions = {},
): CollapsibleResult[] {
  const collapsibles: CollapsibleResult[] = [];
  if (!hideRoutesAndNotes && hasCapability('routes')) {
    const enableRouteLink = options.enableRouteLinks === true;
    const routes = type === 'atlas' ? data.routes_gtfs : data.routes_osm;
    const formattedRoutes =
      type === 'atlas'
        ? formatAtlasRouteList(routes, { enableRouteLink })
        : formatRouteList(routes, { enableRouteLink });
    collapsibles.push(createCollapsible('Routes', formattedRoutes, COLLAPSIBLE_DEFAULT_EXPANDED));
  }

  // Single-stop endpoints send every OSM tag; list payloads do not.
  const tags = !hideRoutesAndNotes && type === 'osm' ? buildOsmTagsCollapsible(data) : null;
  if (tags) collapsibles.push(tags);
  return collapsibles;
}

function buildBubbleFooterHtml(
  data: {
    routes_gtfs?: RouteInput[];
    routes_osm?: RouteInput[];
    osm_tags?: Record<string, string | number | boolean | null> | null;
  },
  type: 'atlas' | 'osm',
  hideRoutesAndNotes: boolean,
  actionButtonHtml: string,
  options: PopupRenderOptions = {},
): string {
  const collapsibles = buildBubbleCollapsibles(data, type, hideRoutesAndNotes, options);
  const buttons =
    collapsibles.map((collapsible) => collapsible.buttonHtml || '').join('') +
    (actionButtonHtml || '');
  const panels = collapsibles.map((collapsible) => collapsible.panelHtml || '').join('');
  if (!buttons && !panels) return '';

  return `
            <div class="bubble-footer">
                ${buttons ? `<div class="bubble-btn-row">${buttons}</div>` : ''}
                ${panels}
            </div>`;
}

function buildAtlasRows(
  data: AtlasBubbleData,
  unmatched: boolean,
  options: PopupRenderOptions = {},
): PopupRow[] {
  const rows: PopupRow[] = [];
  const mismatchText =
    data.isOperatorMismatch && !unmatched
      ? ' <span class="operator-mismatch">(!Operator Mismatch!)</span>'
      : '';

  rows.push([
    sourceIdLabelHtml(),
    unmatched ? escapeOrFallback(data.sloid) : buildFilterText(data.sloid, 'atlas', options),
  ]);
  if (hasValue(data.uic_ref)) {
    rows.push(['UIC Ref', buildFilterText(data.uic_ref, 'station', options)]);
  }
  rows.push(['Name', escapeOrFallback(data.atlas_designation_official)]);
  rows.push(['Designation', escapeOrFallback(data.atlas_designation)]);
  rows.push(['Business Org', `${escapeOrFallback(data.atlas_business_org_abbr)}${mismatchText}`]);

  const coords = formatCoords(data.atlas_lat, data.atlas_lon);
  if (coords) rows.push(['Coord', coords]);

  if (!unmatched && !options.hideMatchMetadata) {
    const distance = formatDistanceMeters(data.distance_m);
    if (distance) rows.push(['Distance', distance]);
    rows.push(['Match Type', buildMatchTypeHtml(data.match_type)]);
  }

  return rows;
}

function buildOsmRows(
  data: OsmBubbleData,
  unmatched: boolean,
  options: PopupRenderOptions = {},
): PopupRow[] {
  const rows: PopupRow[] = [];
  const mismatchText =
    data.isOperatorMismatch && !unmatched
      ? ' <span class="operator-mismatch">(!Operator Mismatch!)</span>'
      : '';
  const refSloid = osmRefSloid(data);

  rows.push([
    'Node ID',
    unmatched
      ? escapeOrFallback(data.osm_node_id)
      : buildFilterText(data.osm_node_id, 'osm', options),
  ]);
  if (hasValue(data.osm_lifecycle)) {
    rows.push([
      'Status',
      `Out of service in OSM (<code>${escapeHtml(data.osm_lifecycle)}:</code> prefix); never matched`,
    ]);
  }

  if (unmatched) {
    if (hasValue(data.uic_ref)) {
      rows.push(['UIC Ref', buildFilterText(data.uic_ref, 'station', options)]);
    }
    if (hasValue(data.osm_uic_ref)) rows.push(['OSM UIC Ref', escapeHtml(data.osm_uic_ref)]);
    if (refSloid) rows.push(['SLOID', escapeHtml(refSloid)]);
    rows.push(['Name', escapeOrFallback(data.osm_name)]);
    rows.push(['UIC Name', escapeOrFallback(data.osm_uic_name)]);
    rows.push(['Network', escapeOrFallback(data.osm_network)]);
    rows.push(['Operator', escapeOrFallback(data.osm_operator)]);
    if (hasValue(data.osm_operator_wikidata)) {
      rows.push(['Operator Wikidata', escapeHtml(data.osm_operator_wikidata)]);
    }
    if (hasValue(data.osm_network_wikidata)) {
      rows.push(['Network Wikidata', escapeHtml(data.osm_network_wikidata)]);
    }
    rows.push(['Type', escapeHtml(getOsmTypeDisplay(data, true) ?? 'N/A')]);
    rows.push(['Local Ref', escapeOrFallback(data.osm_local_ref)]);

    const coords = formatCoords(data.osm_lat, data.osm_lon);
    if (coords) rows.push(['Coord', coords]);
    return rows;
  }

  if (hasValue(data.osm_uic_ref)) {
    const diffLabel =
      hasValue(data.uic_ref) && data.uic_ref !== data.osm_uic_ref
        ? ' <span class="uic-mismatch">(differs)</span>'
        : '';
    rows.push(['OSM UIC Ref', `${escapeHtml(data.osm_uic_ref)}${diffLabel}`]);
  }
  if (refSloid) rows.push(['SLOID', escapeHtml(refSloid)]);
  rows.push(['Name', escapeOrFallback(data.osm_name)]);
  if (hasValue(data.osm_uic_name)) rows.push(['UIC Name', escapeHtml(data.osm_uic_name)]);
  if (hasValue(data.osm_local_ref)) rows.push(['Local Ref', escapeHtml(data.osm_local_ref)]);
  if (hasValue(data.osm_network)) rows.push(['Network', escapeHtml(data.osm_network)]);
  if (hasValue(data.osm_operator)) {
    rows.push(['Operator', `${escapeHtml(data.osm_operator)}${mismatchText}`]);
  }
  if (hasValue(data.osm_operator_wikidata)) {
    rows.push(['Operator Wikidata', escapeHtml(data.osm_operator_wikidata)]);
  }
  if (hasValue(data.osm_network_wikidata)) {
    rows.push(['Network Wikidata', escapeHtml(data.osm_network_wikidata)]);
  }

  const osmType = getOsmTypeDisplay(data, false);
  if (osmType) rows.push(['Type', escapeHtml(osmType)]);

  const coords = formatCoords(data.osm_lat, data.osm_lon);
  if (coords) rows.push(['Coord', coords]);

  if (!options.hideMatchMetadata) {
    const distance = formatDistanceMeters(data.distance_m);
    if (distance) rows.push(['Distance', distance]);
    rows.push(['Match Type', buildOsmMatchTypeHtml(data)]);
  }

  return rows;
}

export function renderBubble(
  data: AtlasBubbleData & OsmBubbleData,
  opts: RenderBubbleOptions,
): string {
  const { type, unmatched = false, hideRoutesAndNotes = false, actionButtonHtml = '' } = opts;
  if (!type) throw new Error('PopupRenderer.renderBubble - type is required');

  const bubbleHeader = buildBubbleHeader(data, type, unmatched);
  const rows =
    type === 'atlas' ? buildAtlasRows(data, unmatched, opts) : buildOsmRows(data, unmatched, opts);
  const footerHtml = buildBubbleFooterHtml(data, type, hideRoutesAndNotes, actionButtonHtml, opts);

  const entityRef = type === 'atlas' ? data.sloid : data.osm_node_id;

  return renderBubbleCard({
    type,
    unmatched,
    headerHtml: bubbleHeader,
    rows,
    footerHtml,
    osmEditorUrl: type === 'osm' ? buildOsmEditorUrl(data.osm_node_id) : null,
    permalinkRef: opts.permalinks ? entityRef : null,
    // Pages without the main map's own popups link to it instead.
    mainMapUrl: typeof opts.mainMapUrl === 'function' ? (opts.mainMapUrl(type, entityRef) ?? null) : null,
  });
}

function wrapSingleBubble(
  innerHtml: string,
  type: BubbleEntityType,
  stopId: string | number | null | undefined,
): string {
  return `<div class="popup-content-container" data-stop-id="${escapeHtml(stopId ?? '')}" data-type="${escapeHtml(type)}">${innerHtml}</div>`;
}

function wrapPopupViews(
  initialContent: string,
  unifiedContent: string,
  type: BubbleEntityType,
  stopId: string | number | null | undefined,
): string {
  if (!unifiedContent) {
    return wrapSingleBubble(initialContent, type, stopId);
  }

  return `
            <div class="popup-content-container popup-outer-wrapper" data-stop-id="${escapeHtml(stopId ?? '')}" data-type="${escapeHtml(type)}">
                <div class="popup-initial-view" style="display: block;">
                    ${initialContent}
                </div>
                <div class="popup-unified-view" style="display: none;">
                    ${unifiedContent}
                </div>
            </div>`;
}

function buildUnifiedPopupViewHtml(cardsHtml: string): string {
  return `${buildMatchesBarHtml()}<div class="matches-container">${cardsHtml}</div>`;
}

function wrapPopupMatchCard(cardHtml: string): string {
  return `<div class="popup-match-item">${cardHtml}</div>`;
}

function buildAtlasDataFromStop(stop: PopupStopData): AtlasBubbleData {
  return {
    id: stop.id,
    sloid: stop.sloid,
    uic_ref: stop.uic_ref,
    osm_uic_ref: stop.osm_uic_ref,
    atlas_designation: stop.atlas_designation,
    atlas_designation_official: stop.atlas_designation_official,
    atlas_business_org_abbr: stop.atlas_business_org_abbr,
    atlas_lat: stop.atlas_lat,
    atlas_lon: stop.atlas_lon,
    distance_m: stop.distance_m,
    match_type: stop.match_type,
    routes_gtfs: stop.routes_gtfs,
    stop_type: stop.stop_type,
    isOperatorMismatch: stop.isOperatorMismatch,
  };
}

function buildOsmDataFromStop(stop: PopupStopData): OsmBubbleData {
  const firstAtlas: AtlasMatchRow | null =
    stop.is_osm_node && Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0
      ? (stop.atlas_matches[0] ?? null)
      : null;

  const rep: OsmMatchRow | null =
    !stop.is_osm_node && Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0
      ? (stop.osm_matches[0] ?? null)
      : null;

  return {
    id: rep?.osm_id ?? stop.id,
    osm_node_id: rep ? rep.osm_node_id : stop.osm_node_id,
    uic_ref: stop.uic_ref,
    osm_name: rep?.osm_name || stop.osm_name,
    osm_uic_name: rep?.osm_uic_name || stop.osm_uic_name,
    osm_uic_ref: rep?.osm_uic_ref || stop.osm_uic_ref,
    osm_local_ref: rep?.osm_local_ref || stop.osm_local_ref,
    osm_network: rep?.osm_network || stop.osm_network,
    osm_operator: rep?.osm_operator || stop.osm_operator,
    osm_operator_wikidata: rep?.osm_operator_wikidata || stop.osm_operator_wikidata,
    osm_network_wikidata: rep?.osm_network_wikidata || stop.osm_network_wikidata,
    osm_public_transport: rep?.osm_public_transport || stop.osm_public_transport,
    osm_amenity: rep?.osm_amenity || stop.osm_amenity,
    osm_aerialway: rep?.osm_aerialway || stop.osm_aerialway,
    osm_railway: rep?.osm_railway || stop.osm_railway,
    osm_node_type: rep?.osm_node_type || stop.osm_node_type,
    osm_lat: rep?.osm_lat ?? stop.osm_lat,
    osm_lon: rep?.osm_lon ?? stop.osm_lon,
    distance_m: firstAtlas ? firstAtlas.distance_m : (rep?.distance_m ?? stop.distance_m),
    match_type: stop.is_osm_node
      ? (stop.match_type || firstAtlas?.match_type || null)
      : (rep?.match_type || stop.match_type),
    routes_osm: rep?.routes_osm || stop.routes_osm,
    osm_tags: rep?.osm_tags || stop.osm_tags,
    osm_lifecycle: rep ? undefined : stop.osm_lifecycle,
    stop_type: stop.stop_type,
    isOperatorMismatch: stop.isOperatorMismatch,
  };
}

function buildUnifiedBubbleSpecs(stop: PopupStopData | null | undefined): BubbleSpec[] {
  if (!stop || stop.stop_type !== 'matched') return [];

  const specs: BubbleSpec[] = [];
  if (stop.is_osm_node && Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0) {
    specs.push({ type: 'osm', data: buildOsmDataFromStop(stop) });
    for (const atlasMatch of stop.atlas_matches) {
      specs.push({
        type: 'atlas',
        data: {
          ...atlasMatch,
          id: stop.id,
          uic_ref: atlasMatch.uic_ref,
          isOperatorMismatch: stop.isOperatorMismatch,
        },
      });
    }
    return specs;
  }

  if (Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0) {
    specs.push({ type: 'atlas', data: buildAtlasDataFromStop(stop) });
    for (const osmMatch of stop.osm_matches) {
      specs.push({
        type: 'osm',
        data: {
          ...osmMatch,
          id: osmMatch.osm_id ?? stop.id,
          uic_ref: stop.uic_ref,
          isOperatorMismatch: stop.isOperatorMismatch,
        },
      });
    }
    return specs;
  }

  if (hasValue(stop.atlas_lat) && hasValue(stop.osm_lat)) {
    specs.push({ type: 'atlas', data: buildAtlasDataFromStop(stop) });
    specs.push({ type: 'osm', data: buildOsmDataFromStop(stop) });
  }
  return specs;
}

function buildAtlasReferenceRows(
  data: AtlasReferencePopupInput,
  unmatched: boolean,
  options: PopupRenderOptions = {},
): PopupRow[] {
  const rows = buildAtlasRows(data, unmatched, {
    ...options,
    hideMatchMetadata: true,
  });

  const mappingMethodRow = buildMappingMethodRow(data.matched_gtfs);
  if (mappingMethodRow) rows.push(mappingMethodRow);
  rows.push(['Matched GTFS', String(data.matched_gtfs_count || 0)]);
  rows.push(['Same-UIC GTFS', String(data.same_uic_gtfs_count || 0)]);
  return rows;
}

function buildAtlasReferenceMatchRows(
  data: GtfsMatchedSloidInput,
  options: PopupRenderOptions = {},
): PopupRow[] {
  const rows = buildAtlasRows(data, false, {
    ...options,
    hideMatchMetadata: true,
  });
  return appendIndividualMatchMetadataRows(rows, data);
}

interface GtfsRowBuildOptions {
  includeSummaryCounts?: boolean;
  includeMatchMetadata?: boolean;
}

function buildGtfsRows(
  data: GtfsReferencePopupInput | AtlasMatchedGtfsInput,
  options: GtfsRowBuildOptions = {},
): PopupRow[] {
  const rows: PopupRow[] = [
    ['stop_id', formatPopupMono(data.stop_id)],
    ['Name', escapeOrFallback(data.stop_name)],
    ['UIC', formatPopupMono(data.uic_number)],
    ['local_ref', formatPopupMono(data.local_ref)],
    ['Normalized', formatPopupMono(data.normalized_local_ref)],
  ];

  const coords = formatCoords(data.stop_lat, data.stop_lon);
  if (coords) rows.push(['Coord', coords]);

  if (options.includeSummaryCounts && 'matched_sloid_count' in data) {
    const mappingMethodRow = buildMappingMethodRow(data.matched_sloids);
    if (mappingMethodRow) rows.push(mappingMethodRow);
    rows.push([`Matched ${sourceIdLabelHtml()}s`, String(data.matched_sloid_count || 0)]);
    rows.push([`${sourceLabelHtml()} Candidates`, String(data.candidate_atlas_count || 0)]);
  }

  if (options.includeMatchMetadata && 'match_method' in data) {
    appendIndividualMatchMetadataRows(rows, data);
  }

  return rows;
}

function gtfsReferenceHasMatches(data: GtfsReferencePopupInput): boolean {
  return Number(data.matched_sloid_count || 0) > 0;
}

function atlasReferenceHasMatches(data: AtlasReferencePopupInput): boolean {
  return Number(data.matched_gtfs_count || 0) > 0;
}

function renderAtlasReferenceSummaryBubbleHtml(
  data: AtlasReferencePopupInput,
  options: PopupRenderOptions = {},
): string {
  const unmatched = Number(data.matched_gtfs_count || 0) === 0;
  const actionButtonHtml =
    !options.suppressMatchToggle && atlasReferenceHasMatches(data)
      ? buildSeeMatchesButtonHtml()
      : '';

  return renderBubbleCard({
    type: 'atlas',
    unmatched,
    headerHtml: buildBubbleHeader(data, 'atlas', unmatched),
    rows: buildAtlasReferenceRows(data, unmatched, options),
    footerHtml: buildBubbleFooterHtml(data, 'atlas', false, actionButtonHtml, options),
    permalinkRef: options.permalinks ? data.sloid : null,
  });
}

function renderAtlasReferenceMatchBubbleHtml(
  data: GtfsMatchedSloidInput,
  options: PopupRenderOptions = {},
): string {
  return renderBubbleCard({
    type: 'atlas',
    unmatched: false,
    headerHtml: buildBubbleHeader(data, 'atlas', false),
    rows: buildAtlasReferenceMatchRows(data, options),
    footerHtml: buildBubbleFooterHtml(data, 'atlas', false, '', options),
    permalinkRef: options.permalinks ? data.sloid : null,
  });
}

function renderGtfsReferenceSummaryBubbleHtml(
  data: GtfsReferencePopupInput,
  options: PopupRenderOptions = {},
): string {
  const unmatched = Number(data.matched_sloid_count || 0) === 0;
  const actionButtonHtml =
    !options.suppressMatchToggle && gtfsReferenceHasMatches(data)
      ? buildSeeMatchesButtonHtml()
      : '';

  return renderBubbleCard({
    type: 'gtfs',
    unmatched,
    headerHtml: buildGtfsBubbleHeader(unmatched),
    rows: buildGtfsRows(data, { includeSummaryCounts: true }),
    // OpenTransportData GTFS is the source behind ATLAS itineraries,
    // so its route payload uses the same routes_gtfs contract.
    footerHtml: buildBubbleFooterHtml(data, 'atlas', false, actionButtonHtml, options),
    permalinkRef: options.permalinks ? data.stop_id : null,
  });
}

function renderGtfsReferenceMatchBubbleHtml(
  data: AtlasMatchedGtfsInput,
  options: PopupRenderOptions = {},
): string {
  return renderBubbleCard({
    type: 'gtfs',
    unmatched: false,
    headerHtml: buildGtfsBubbleHeader(false),
    rows: buildGtfsRows(data, { includeMatchMetadata: true }),
    footerHtml: buildBubbleFooterHtml(data, 'atlas', false, '', options),
    permalinkRef: options.permalinks ? data.stop_id : null,
  });
}

function buildGtfsReferenceUnifiedBubbleHtml(
  data: GtfsReferencePopupInput,
  options: PopupRenderOptions = {},
): string {
  if (!gtfsReferenceHasMatches(data)) return '';

  const cardsHtml = [
    wrapPopupMatchCard(
      renderGtfsReferenceSummaryBubbleHtml(data, { ...options, suppressMatchToggle: true }),
    ),
    ...(Array.isArray(data.matched_sloids)
      ? data.matched_sloids.map((item) =>
          wrapPopupMatchCard(renderAtlasReferenceMatchBubbleHtml(item, options)),
        )
      : []),
  ].join('');

  return buildUnifiedPopupViewHtml(cardsHtml);
}

function buildAtlasReferenceUnifiedBubbleHtml(
  data: AtlasReferencePopupInput,
  options: PopupRenderOptions = {},
): string {
  if (!atlasReferenceHasMatches(data)) return '';

  const cardsHtml = [
    wrapPopupMatchCard(
      renderAtlasReferenceSummaryBubbleHtml(data, { ...options, suppressMatchToggle: true }),
    ),
    ...(Array.isArray(data.matched_gtfs)
      ? data.matched_gtfs.map((item) =>
          wrapPopupMatchCard(renderGtfsReferenceMatchBubbleHtml(item, options)),
        )
      : []),
  ].join('');

  return buildUnifiedPopupViewHtml(cardsHtml);
}

export function generateGtfsStopIdSloidPopupHtml(
  data: GtfsSloidPopupInput,
  options: PopupRenderOptions = {},
): string {
  if (!data || !data.entity_type) {
    throw new Error('PopupRenderer.generateGtfsStopIdSloidPopupHtml - entity_type is required');
  }

  if (data.entity_type === 'atlas') {
    const atlasOptions: PopupRenderOptions = {
      ...options,
      enableFilterLinks: false,
      enableRouteLinks: false,
    };
    const content = renderAtlasReferenceSummaryBubbleHtml(data, atlasOptions);
    const unifiedContent = buildAtlasReferenceUnifiedBubbleHtml(data, atlasOptions);
    return wrapPopupViews(content, unifiedContent, 'atlas', data.sloid || data.id || '');
  }

  if (data.entity_type === 'gtfs') {
    const gtfsOptions: PopupRenderOptions = {
      ...options,
      enableFilterLinks: false,
      enableRouteLinks: false,
    };
    const content = renderGtfsReferenceSummaryBubbleHtml(data, gtfsOptions);
    const unifiedContent = buildGtfsReferenceUnifiedBubbleHtml(data, gtfsOptions);
    return wrapPopupViews(content, unifiedContent, 'gtfs', data.stop_id || data.id || '');
  }

  throw new Error(
    `PopupRenderer.generateGtfsStopIdSloidPopupHtml - unsupported entity_type: ${String((data as { entity_type?: unknown }).entity_type)}`,
  );
}

export function generateSingleAtlasBubbleHtml(
  data: PopupStopData,
  isUnmatched = false,
  options: PopupRenderOptions = {},
): string {
  const inner = renderBubble(data, { type: 'atlas', unmatched: isUnmatched, ...options });
  const stopId = data.id ?? data.stop_id ?? '';
  return wrapSingleBubble(inner, 'atlas', stopId);
}

export function generateSingleOsmBubbleHtml(
  data: PopupStopData,
  isUnmatched = false,
  options: PopupRenderOptions = {},
): string {
  const inner = renderBubble(data, { type: 'osm', unmatched: isUnmatched, ...options });
  const stopId = data.id ?? data.stop_id ?? '';
  return wrapSingleBubble(inner, 'osm', stopId);
}

// One ATLAS | OSM pair per match of the stop. Distance and match type belong
// to the pair, so they come from the matched counterpart.
function buildMatchPairs(stop: PopupStopData): MatchPair[] {
  const [primary, ...counterparts] = buildUnifiedBubbleSpecs(stop);
  if (!primary) return [];

  const pairs: MatchPair[] = [];
  for (const counterpart of counterparts) {
    if (counterpart.type === primary.type) continue;
    const atlas = primary.type === 'atlas' ? primary.data : (counterpart.data as AtlasBubbleData);
    const osm = primary.type === 'osm' ? primary.data : (counterpart.data as OsmBubbleData);
    pairs.push({
      atlas,
      osm,
      distance_m: hasValue(counterpart.data.distance_m)
        ? counterpart.data.distance_m
        : primary.data.distance_m,
      match_type: counterpart.data.match_type || primary.data.match_type,
    });
  }
  return pairs;
}

export function generateInitialBubbleHtml(
  stop: PopupStopData,
  initialViewType: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const isUnmatched =
    stop.stop_type === 'atlas_unmatched' ||
    stop.stop_type === 'osm_unmatched' ||
    stop.stop_type === 'osm_disused';
  const actionButtonHtml = stopHasMatches(stop)
    ? buildSeeMatchesButtonHtml(buildMatchPairs(stop).length)
    : '';

  if (initialViewType === 'atlas') {
    return renderBubble(buildAtlasDataFromStop(stop), {
      type: 'atlas',
      unmatched: isUnmatched,
      actionButtonHtml,
      ...options,
    });
  }

  if (initialViewType === 'osm') {
    return renderBubble(buildOsmDataFromStop(stop), {
      type: 'osm',
      unmatched: isUnmatched,
      actionButtonHtml,
      ...options,
    });
  }

  return '';
}

function compareSourceHeadHtml(type: 'atlas' | 'osm', data: AtlasBubbleData & OsmBubbleData): string {
  const label = type === 'atlas' ? sourceLabelHtml() : 'OSM';
  const url =
    type === 'atlas'
      ? sourceUrl(data)
      : hasValue(data.osm_node_id)
        ? buildOsmBrowseUrl(data.osm_node_id)
        : null;
  if (!url) return label;
  const site = type === 'atlas' ? label : 'OpenStreetMap';
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="View on ${site}">${label} <i class="fas fa-external-link-alt"></i></a>`;
}

function escapeText(value: unknown): string | null {
  return hasValue(value) ? escapeHtml(String(value)) : null;
}

function sameText(left: unknown, right: unknown): boolean {
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

// The fields both sources describe, side by side. Fields only OSM has (UIC name,
// network, Wikidata, type) are in the pair's Tags panel.
function buildCompareRows(
  atlas: AtlasBubbleData,
  osm: OsmBubbleData,
  options: PopupRenderOptions,
): CompareRow[] {
  const differ = (left: unknown, right: unknown): boolean =>
    hasValue(left) && hasValue(right) && !sameText(left, right);
  const refSloid = osmRefSloid(osm);

  return [
    {
      label: 'ID',
      atlas: buildFilterText(atlas.sloid, 'atlas', options),
      osm: buildFilterText(osm.osm_node_id, 'osm', options),
    },
    {
      label: 'UIC Ref',
      atlas: hasValue(atlas.uic_ref) ? buildFilterText(atlas.uic_ref, 'station', options) : null,
      osm: escapeText(osm.osm_uic_ref),
      differs: differ(atlas.uic_ref, osm.osm_uic_ref),
    },
    // Shown only when OSM names a SLOID: otherwise the ID row already has it.
    {
      label: 'SLOID',
      atlas: refSloid ? escapeText(atlas.sloid) : null,
      osm: escapeText(refSloid),
      differs:
        hasValue(atlas.sloid) &&
        refSloid !== null &&
        !refSloid.split(';').some((value) => value.trim() === atlas.sloid),
    },
    {
      label: 'Name',
      atlas: escapeText(atlas.atlas_designation_official),
      osm: escapeText(osm.osm_name),
    },
    {
      label: 'Platform',
      atlas: escapeText(atlas.atlas_designation),
      osm: escapeText(osm.osm_local_ref),
      differs: differ(atlas.atlas_designation, osm.osm_local_ref),
    },
    {
      label: 'Operator',
      atlas: escapeText(atlas.atlas_business_org_abbr),
      osm: escapeText(osm.osm_operator),
      differs: Boolean(atlas.isOperatorMismatch || osm.isOperatorMismatch),
    },
    {
      label: 'Coord',
      atlas: formatCoords(atlas.atlas_lat, atlas.atlas_lon),
      osm: formatCoords(osm.osm_lat, osm.osm_lon),
    },
  ].filter((row) => hasValue(row.atlas) || hasValue(row.osm));
}

function compareLinksHtml(
  type: 'atlas' | 'osm',
  data: AtlasBubbleData & OsmBubbleData,
  options: PopupRenderOptions,
): string {
  const ref = type === 'atlas' ? data.sloid : data.osm_node_id;
  const links: string[] = [];

  if (type === 'osm') {
    const editorUrl = buildOsmEditorUrl(data.osm_node_id);
    if (editorUrl) {
      links.push(
        `<a href="${escapeHtml(editorUrl)}" class="osm-editor-link" target="_blank" rel="noopener noreferrer" title="Edit in the OSM iD editor"><i class="fas fa-external-link-alt"></i> iD editor</a>`,
      );
    }
  }
  if (options.permalinks && hasValue(ref) && ref != null) {
    links.push(buildCopyLinkButtonHtml(type, ref));
  }
  if (typeof options.mainMapUrl === 'function') {
    const url = options.mainMapUrl(type, ref);
    if (hasValue(url) && url) {
      links.push(
        `<a href="${escapeHtml(url)}" class="popup-main-map-link" target="_blank" rel="noopener noreferrer" title="Open the main map on this stop in a new tab"><i class="fas fa-map-marked-alt"></i> Main map</a>`,
      );
    }
  }
  return links.map((link) => `<div class="popup-compare-link">${link}</div>`).join('');
}

// Routes and tags of a pair behind tabs named by their source; one panel is
// open at a time, so it is always clear whose list is showing.
function buildPairDetailsHtml(
  atlas: AtlasBubbleData,
  osm: OsmBubbleData,
  options: PopupRenderOptions,
): string {
  const details: Array<{ source: 'atlas' | 'osm'; label: string; html: string | null }> = [];

  if (!options.hideRoutesAndNotes && hasCapability('routes')) {
    const routeOptions = { enableRouteLink: options.enableRouteLinks === true };
    details.push({
      source: 'atlas',
      label: `${routeSourceLabel()} routes`,
      html: normalizeRoutes(atlas.routes_gtfs).length
        ? formatAtlasRouteList(atlas.routes_gtfs, routeOptions)
        : null,
    });
    details.push({
      source: 'osm',
      label: 'OSM routes',
      html: normalizeRoutes(osm.routes_osm).length
        ? formatRouteList(osm.routes_osm, routeOptions)
        : null,
    });
  }

  const tags = options.hideRoutesAndNotes
    ? null
    : buildOsmTagsTable(osm.osm_tags, compareShownTags(osm));
  if (tags) {
    details.push({ source: 'osm', label: `Tags (${tags.count})`, html: tags.html });
  }
  if (details.length === 0) return '';

  const tabs: string[] = [];
  const panels: string[] = [];
  for (const detail of details) {
    const safeLabel = escapeHtml(detail.label);
    if (!detail.html) {
      tabs.push(
        `<button type="button" class="popup-details-tab" data-source="${detail.source}" disabled title="No route information available">${safeLabel}</button>`,
      );
      continue;
    }
    const id = `popup-detail-${++detailPanelCount}`;
    tabs.push(
      `<button type="button" class="popup-details-tab" data-source="${detail.source}" aria-expanded="false" aria-controls="${id}" data-popup-action="toggle-match-detail">${safeLabel}</button>`,
    );
    panels.push(
      `<div id="${id}" class="popup-details-panel" data-source="${detail.source}" role="region" aria-label="${safeLabel}" hidden>${detail.html}</div>`,
    );
  }

  return `<div class="popup-details"><div class="popup-details-tabs">${tabs.join('')}</div>${panels.join('')}</div>`;
}

// One pair compared field by field, at the width of a single card.
function buildCompareViewHtml(
  pair: MatchPair,
  options: PopupRenderOptions,
  index: number,
): string {
  const { atlas, osm } = pair;
  const cell = (value: string | null): string =>
    hasValue(value) && value ? value : '<span class="popup-compare-missing">–</span>';
  const diffTitle = `${sourceLabelHtml()} and OSM differ`;

  const fieldRows = buildCompareRows(atlas, osm, options)
    .map((row) => {
      const marker = row.differs ? ` class="is-different" title="${diffTitle}"` : '';
      return `<tr${marker}><th scope="row">${row.label}</th><td>${cell(row.atlas)}</td><td>${cell(row.osm)}</td></tr>`;
    })
    .join('');

  const pairRowCandidates: ReadonlyArray<readonly [string, string | null]> = [
    ['Distance', formatDistanceMeters(pair.distance_m)],
    ['Match Type', hasValue(pair.match_type) ? buildMatchTypeHtml(pair.match_type) : null],
  ];
  const pairRows = pairRowCandidates
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    .map(
      ([label, value]) =>
        `<tr class="popup-compare-pair"><th scope="row">${label}</th><td colspan="2">${value}</td></tr>`,
    )
    .join('');

  const atlasLinks = compareLinksHtml('atlas', atlas, options);
  const osmLinks = compareLinksHtml('osm', osm, options);
  const linksRow =
    atlasLinks || osmLinks
      ? `<tr class="popup-compare-links"><td></td><td>${atlasLinks}</td><td>${osmLinks}</td></tr>`
      : '';

  return `
            <div class="popup-compare"${index > 0 ? ' hidden' : ''}>
                <table class="popup-table popup-compare-table">
                    <colgroup><col class="popup-compare-label"><col><col></colgroup>
                    <thead><tr><td></td><th scope="col" class="popup-compare-atlas">${compareSourceHeadHtml('atlas', atlas)}</th><th scope="col" class="popup-compare-osm">${compareSourceHeadHtml('osm', osm)}</th></tr></thead>
                    <tbody>${fieldRows}${pairRows}${linksRow}</tbody>
                </table>
                ${buildPairDetailsHtml(atlas, osm, options)}
            </div>`;
}

// Names a match by what tells it apart from the stop's other matches.
function matchTabTitle(pair: MatchPair, counterpartType: 'atlas' | 'osm'): string {
  if (counterpartType === 'osm') {
    return getOsmTypeDisplay(pair.osm, false) || `Node ${pair.osm.osm_node_id ?? ''}`;
  }
  if (hasValue(pair.atlas.atlas_designation)) return `Platform ${pair.atlas.atlas_designation}`;
  // Without a platform code, the SLOID's own part tells the stops apart.
  return String(pair.atlas.sloid || '').replace(/^[a-z]{2}:\d+:sloid:/i, '') || 'Stop';
}

// With several matches, tabs choose the pair the table shows.
function buildMatchPickerHtml(pairs: readonly MatchPair[], counterpartType: 'atlas' | 'osm'): string {
  const titles = pairs.map((pair) => matchTabTitle(pair, counterpartType));
  const tabs = pairs
    .map((pair, index) => {
      const baseTitle = titles[index] ?? 'Stop';
      const repeated = titles.filter((title) => title === baseTitle).length > 1;
      const title = escapeHtml(repeated ? `${baseTitle} ${index + 1}` : baseTitle);
      const distance = formatDistanceMeters(pair.distance_m);
      return `<button type="button" role="tab" class="popup-match-tab" data-index="${index}" aria-selected="${index === 0}" data-popup-action="select-match">
                    <span class="popup-match-tab-title">${title}</span>${distance ? `<span class="popup-match-tab-distance">${distance}</span>` : ''}
                </button>`;
    })
    .join('');

  return `<div class="popup-match-picker" role="tablist" aria-label="Matches" data-source="${counterpartType}">${tabs}</div>`;
}

export function generateUnifiedBubbleHtml(
  stop: PopupStopData,
  _initialViewType?: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const pairs = buildMatchPairs(stop);
  if (pairs.length === 0) return '<!-- No matches to display -->';

  const first = pairs[0];
  const second = pairs[1];
  const counterpartType: 'atlas' | 'osm' =
    pairs.length > 1 && first && second && first.atlas === second.atlas ? 'osm' : 'atlas';

  return (
    buildMatchesBarHtml() +
    (pairs.length > 1 ? buildMatchPickerHtml(pairs, counterpartType) : '') +
    pairs.map((pair, index) => buildCompareViewHtml(pair, options, index)).join('')
  );
}

export function generatePopupHtml(
  stop: PopupStopData,
  initialViewType: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const initialContent = generateInitialBubbleHtml(stop, initialViewType, options);
  const unifiedContent = stopHasMatches(stop)
    ? generateUnifiedBubbleHtml(stop, initialViewType, options)
    : '';

  return wrapPopupViews(initialContent, unifiedContent, initialViewType, stop.id ?? '');
}

// Lay out in the same frame, so the popup never shows at an intermediate size.
function refreshPopupLayout(el: Element): void {
  const popupElement = el.closest('.leaflet-popup');
  refreshPopupLayoutForElement(popupElement);
}

function toggleMatchesView(buttonElement: Element, showUnified: boolean): void {
  const container = buttonElement.closest('.popup-outer-wrapper');
  if (!container) return;

  const initialView = container.querySelector<HTMLElement>('.popup-initial-view');
  const unifiedView = container.querySelector<HTMLElement>('.popup-unified-view');
  if (initialView) initialView.style.display = showUnified ? 'none' : 'block';
  if (unifiedView) unifiedView.style.display = showUnified ? 'block' : 'none';
  container.setAttribute('data-view-mode', showUnified ? 'unified' : 'initial');

  refreshPopupLayout(container);
}

export function showMatches(buttonElement: Element): void {
  toggleMatchesView(buttonElement, true);
}

export function hideMatches(buttonElement: Element): void {
  toggleMatchesView(buttonElement, false);
}

export function selectMatch(tabElement: HTMLElement): void {
  const view = tabElement.closest('.popup-unified-view');
  if (!view) return;

  const selected = Number(tabElement.dataset.index);
  view.querySelectorAll<HTMLElement>('.popup-compare').forEach((page, index) => {
    page.hidden = index !== selected;
  });
  view.querySelectorAll<HTMLElement>('.popup-match-tab').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab === tabElement));
  });
  refreshPopupLayout(view);
}

export function toggleMatchDetail(tabElement: Element): void {
  const group = tabElement.closest('.popup-details');
  if (!group) return;

  const opening = tabElement.getAttribute('aria-expanded') !== 'true';
  group.querySelectorAll<HTMLElement>('.popup-details-tab[aria-controls]').forEach((tab) => {
    const open = opening && tab === tabElement;
    tab.setAttribute('aria-expanded', String(open));
    const controlsId = tab.getAttribute('aria-controls');
    const panel = controlsId ? group.querySelector<HTMLElement>(`#${controlsId}`) : null;
    if (panel) panel.hidden = !open;
  });
  refreshPopupLayout(group);
}

function handleCollapsibleToggle(target: HTMLElement): void {
  const targetId = target.dataset.targetId || target.getAttribute('aria-controls');
  if (!targetId) return;
  toggleCollapsible(targetId);
  refreshPopupLayout(target);
}

/**
 * Delegated listener for all popup interactive controls (`data-popup-action`).
 * Replaces all inline `onclick` attributes across popup-utils and popup-renderer.
 */
export function bindPopupInteractions(
  root: Document | Element = document,
  callbacks: PopupInteractionCallbacks = {},
): () => void {
  const onClick = (event: Event): void => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-popup-action]')
        : null;
    if (!target) return;

    const action = target.dataset.popupAction;
    switch (action) {
      case 'show-matches':
        showMatches(target);
        break;
      case 'hide-matches':
        hideMatches(target);
        break;
      case 'toggle-match-detail':
        toggleMatchDetail(target);
        break;
      case 'select-match':
        selectMatch(target);
        break;
      case 'toggle-collapsible':
        handleCollapsibleToggle(target);
        break;
      case 'filter-route': {
        event.preventDefault();
        const routeId = target.dataset.routeId ?? '';
        const directions = target.dataset.routeDirections ?? '';
        if (routeId) {
          callbacks.onFilterRoute?.(routeId, directions);
        }
        break;
      }
      case 'add-filter': {
        event.preventDefault();
        const value = target.dataset.filterValue ?? '';
        const filterType = target.dataset.filterType ?? '';
        if (value && filterType) {
          callbacks.onAddFilter?.(value, filterType);
        }
        break;
      }
      default:
        break;
    }
  };

  const onKeydown = (event: Event): void => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;

    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(
            '.collapsible-header[data-popup-action="toggle-collapsible"]',
          )
        : null;
    if (!target) return;

    event.preventDefault();
    handleCollapsibleToggle(target);
  };

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeydown);

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKeydown);
  };
}

export { parseOsmElementRef, type OsmElementRef };

export const PopupRenderer = Object.freeze({
  renderBubble,
  generateSingleAtlasBubbleHtml,
  generateSingleOsmBubbleHtml,
  generateInitialBubbleHtml,
  generateUnifiedBubbleHtml,
  generatePopupHtml,
  generateGtfsStopIdSloidPopupHtml,
  showMatches,
  hideMatches,
  selectMatch,
  toggleMatchDetail,
  bindPopupInteractions,
  parseOsmElementRef,
});
