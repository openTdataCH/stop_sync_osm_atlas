/**
 * The cards stop popups are made of: an ATLAS, OSM or GTFS stop as a card of rows with its links, routes and OSM
 * tags, and the wrappers around a popup's views. Shared by the main map's popups (popup-renderer), the comparison of
 * a stop's matches (popup-compare) and the GTFS↔SLOID map's popups (popup-gtfs-sloid); the guarantees in
 * popup-renderer's header hold for all of them.
 */
import type { AtlasMatchRow, OsmMatchRow, StopData } from '../../types/api';
import { buildOsmBrowseUrl, buildOsmEditorUrl } from '../shared/osm';
import {
  escapeHtml,
  atlasUrl,
} from '../shared/utils';
import {
  createCollapsible,
  createFilterLink,
  formatAtlasRouteList,
  formatRouteList,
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

export type CoordValue = number | string | null | undefined;
type BubbleEntityType = 'atlas' | 'osm' | 'gtfs';
export type PopupRow = [label: string, valueHtml: string];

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

export interface AtlasBubbleData {
  id?: string | number | null;
  sloid?: string | null;
  uic_ref?: string | null;
  osm_uic_ref?: string | null;
  atlas_designation?: string | null;
  atlas_designation_official?: string | null;
  atlas_inactive_reason?: string | null;
  atlas_business_org_abbr?: string | null;
  atlas_lat?: CoordValue;
  atlas_lon?: CoordValue;
  distance_m?: number | string | null;
  match_type?: string | null;
  match_method?: string | null;
  routes_gtfs?: RouteInput[];
  stop_type?: string | null;
  isOperatorMismatch?: boolean;
}

export interface OsmBubbleData {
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

export function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function escapeOrFallback(value: unknown, fallback = 'N/A'): string {
  return hasValue(value) ? escapeHtml(value) : fallback;
}

export function formatDistanceMeters(distanceM: number | string | null | undefined): string | null {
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

export function formatCoords(lat: CoordValue, lon: CoordValue): string | null {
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

export function buildMatchTypeHtml(matchType: string | null | undefined): string {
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

export function buildFilterText(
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

export function buildSeeMatchesButtonHtml(matchCount = 1): string {
  const label = matchCount > 1 ? `See Matches (${matchCount})` : 'See Matches';
  return `<button type="button" class="btn btn-sm popup-action-btn" data-popup-action="show-matches">${label}</button>`;
}

// The bar at the top of every matches view; it returns to the stop's card.
export function buildMatchesBarHtml(): string {
  return `
            <div class="popup-view-bar">
                <button type="button" class="popup-view-back" data-popup-action="hide-matches"><i class="fas fa-chevron-left" aria-hidden="true"></i> Close Matches</button>
            </div>`;
}

// The Index page turns this into a permalink; the raw id keeps the
// URL format in one place (Permalinks.stopParams).
export function buildCopyLinkButtonHtml(type: BubbleEntityType, ref: string | number): string {
  return `<button type="button" class="c-link-button popup-copy-link" data-permalink-type="${escapeHtml(type)}" data-permalink-ref="${escapeHtml(ref)}" title="Copy a link that opens the map on this stop"><i class="fas fa-link"></i> Copy link</button>`;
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

export function renderBubbleCard(options: RenderBubbleCardOptions): string {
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

export function getOsmTypeDisplay(data: OsmBubbleData, withFallback: boolean): string | null {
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

const ATLAS_INACTIVE_REASON_LABELS: Readonly<Record<string, string>> = {
  replacement_code: 'Virtual replacement quay (operational code, no GTFS)',
  ex_stop_point: 'Retired station (EX_STOP_POINT in ATLAS)',
  revoked: 'Revoked or withdrawn record in ATLAS',
  out_of_order: 'Marked OUT_OF_ORDER in ATLAS (no GTFS)',
  replacement_org: 'Replacement-service operator in ATLAS (no GTFS)',
};

export function buildBubbleHeader(
  data: AtlasBubbleData & OsmBubbleData,
  type: 'atlas' | 'osm',
  unmatched: boolean,
): string {
  const disused = type === 'osm' && data.stop_type === 'osm_disused';
  const inactive = type === 'atlas' && data.stop_type === 'atlas_inactive';
  let headerText = disused ? 'Disused ' : inactive ? 'Inactive ' : unmatched ? 'Unmatched ' : '';
  let linkHtml = '';

  if (type === 'atlas') {
    headerText += 'ATLAS Stop';
    const resolvedUrl = atlasUrl(data);
    if (resolvedUrl) {
      linkHtml = ` <a href="${escapeHtml(resolvedUrl)}" target="_blank" rel="noopener noreferrer">(view on ATLAS)</a>`;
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

// The ATLAS platform an OSM element names in its ref:sloid tag. Only the
// single-stop payloads behind a popup carry osm_tags.
export function osmRefSloid(data: { osm_tags?: Record<string, string | number | boolean | null> | null }): string | null {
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

// Every tag of the element, less those the popup already shows with the same
// value; the count stays the element's total.
export function buildOsmTagsTable(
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
  if (!hideRoutesAndNotes) {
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

export function buildBubbleFooterHtml(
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

export function buildAtlasRows(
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
    'SLOID',
    unmatched ? escapeOrFallback(data.sloid) : buildFilterText(data.sloid, 'atlas', options),
  ]);
  if (hasValue(data.atlas_inactive_reason)) {
    const detail =
      ATLAS_INACTIVE_REASON_LABELS[String(data.atlas_inactive_reason)] ??
      String(data.atlas_inactive_reason);
    rows.push(['Status', `${escapeHtml(detail)}; never matched`]);
  }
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

export function wrapSingleBubble(
  innerHtml: string,
  type: BubbleEntityType,
  stopId: string | number | null | undefined,
): string {
  return `<div class="popup-content-container" data-stop-id="${escapeHtml(stopId ?? '')}" data-type="${escapeHtml(type)}">${innerHtml}</div>`;
}

export function wrapPopupViews(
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

export function buildAtlasDataFromStop(stop: PopupStopData): AtlasBubbleData {
  return {
    id: stop.id,
    sloid: stop.sloid,
    uic_ref: stop.uic_ref,
    osm_uic_ref: stop.osm_uic_ref,
    atlas_designation: stop.atlas_designation,
    atlas_designation_official: stop.atlas_designation_official,
    atlas_inactive_reason: stop.atlas_inactive_reason,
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

export function buildOsmDataFromStop(stop: PopupStopData): OsmBubbleData {
  const firstAtlas: AtlasMatchRow | null =
    stop.is_osm_node && Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0
      ? (stop.atlas_matches[0] ?? null)
      : null;

  const hasOwnOsmId = hasValue(stop.osm_node_id);
  let rep: OsmMatchRow | null = null;
  if (!stop.is_osm_node && Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0) {
    rep = hasOwnOsmId
      ? (stop.osm_matches.find((m) => String(m.osm_node_id) === String(stop.osm_node_id)) ?? null)
      : (stop.osm_matches[0] ?? null);
  }

  return {
    id: hasOwnOsmId ? stop.id : (rep?.osm_id ?? stop.id),
    osm_node_id: hasOwnOsmId ? stop.osm_node_id : rep?.osm_node_id,
    uic_ref: stop.uic_ref,
    osm_name: stop.osm_name || rep?.osm_name,
    osm_uic_name: stop.osm_uic_name || rep?.osm_uic_name,
    osm_uic_ref: stop.osm_uic_ref || rep?.osm_uic_ref,
    osm_local_ref: stop.osm_local_ref || rep?.osm_local_ref,
    osm_network: stop.osm_network || rep?.osm_network,
    osm_operator: stop.osm_operator || rep?.osm_operator,
    osm_operator_wikidata: stop.osm_operator_wikidata || rep?.osm_operator_wikidata,
    osm_network_wikidata: stop.osm_network_wikidata || rep?.osm_network_wikidata,
    osm_public_transport: stop.osm_public_transport || rep?.osm_public_transport,
    osm_amenity: stop.osm_amenity || rep?.osm_amenity,
    osm_aerialway: stop.osm_aerialway || rep?.osm_aerialway,
    osm_railway: stop.osm_railway || rep?.osm_railway,
    osm_node_type: stop.osm_node_type || rep?.osm_node_type,
    osm_lat: stop.osm_lat ?? rep?.osm_lat,
    osm_lon: stop.osm_lon ?? rep?.osm_lon,
    distance_m: firstAtlas ? firstAtlas.distance_m : (stop.distance_m ?? rep?.distance_m),
    match_type: stop.is_osm_node
      ? (stop.match_type || firstAtlas?.match_type || null)
      : (stop.match_type || rep?.match_type),
    routes_osm: stop.routes_osm || rep?.routes_osm,
    osm_tags: stop.osm_tags || rep?.osm_tags,
    osm_lifecycle: stop.osm_lifecycle,
    stop_type: stop.stop_type,
    isOperatorMismatch: stop.isOperatorMismatch,
  };
}
