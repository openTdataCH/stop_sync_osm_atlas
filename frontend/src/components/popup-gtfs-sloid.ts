/**
 * Popups of the GTFS stop_id ↔ SLOID map: a GTFS stop or an ATLAS stop with the counts of its matches, and a view of
 * the stops matched to it. Built from the cards of popup-bubbles; bindPopupInteractions in popup-renderer answers
 * their buttons.
 */
import type { RouteSummary } from '../../types/api';
import { sourceIdLabelHtml, sourceLabelHtml } from '../shared/utils';
import {
  buildAtlasRows,
  buildBubbleFooterHtml,
  buildBubbleHeader,
  buildMatchTypeHtml,
  buildMatchesBarHtml,
  buildSeeMatchesButtonHtml,
  escapeOrFallback,
  formatCoords,
  formatDistanceMeters,
  hasValue,
  renderBubbleCard,
  wrapPopupViews,
  type CoordValue,
  type PopupRenderOptions,
  type PopupRow,
} from './popup-bubbles';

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

function buildGtfsBubbleHeader(unmatched: boolean): string {
  return `<h5>${unmatched ? 'Unmatched ' : ''}GTFS Stop</h5>`;
}

function buildUnifiedPopupViewHtml(cardsHtml: string): string {
  return `${buildMatchesBarHtml()}<div class="matches-container">${cardsHtml}</div>`;
}

function wrapPopupMatchCard(cardHtml: string): string {
  return `<div class="popup-match-item">${cardHtml}</div>`;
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
