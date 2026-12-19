/**
 * The matches of a stop in its popup: one ATLAS | OSM pair per match, compared field by field, with the pair's
 * routes and tags behind tabs, and tabs to choose the pair when the stop has several.
 */
import { buildOsmBrowseUrl, buildOsmEditorUrl } from '../shared/osm';
import {
  escapeHtml,
  atlasUrl,
} from '../shared/utils';
import {
  buildAtlasDataFromStop,
  buildCopyLinkButtonHtml,
  buildFilterText,
  buildMatchTypeHtml,
  buildMatchesBarHtml,
  buildOsmDataFromStop,
  buildOsmTagsTable,
  formatCoords,
  formatDistanceMeters,
  getOsmTypeDisplay,
  hasValue,
  osmRefSloid,
  type AtlasBubbleData,
  type OsmBubbleData,
  type PopupRenderOptions,
  type PopupStopData,
} from './popup-bubbles';
import { formatAtlasRouteList, formatRouteList, normalizeRoutes } from './popup-utils';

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

function buildUnifiedBubbleSpecs(
  stop: PopupStopData | null | undefined,
  viewType?: 'atlas' | 'osm',
): BubbleSpec[] {
  if (!stop || stop.stop_type !== 'matched') return [];

  const specs: BubbleSpec[] = [];
  const isOsmView = viewType === 'osm' || (!viewType && Boolean(stop.is_osm_node));

  if (isOsmView) {
    if (Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0) {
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

    if (hasValue(stop.atlas_lat) && hasValue(stop.osm_lat)) {
      specs.push({ type: 'osm', data: buildOsmDataFromStop(stop) });
      specs.push({ type: 'atlas', data: buildAtlasDataFromStop(stop) });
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

// One ATLAS | OSM pair per match of the stop. Distance and match type belong
// to the pair, so they come from the matched counterpart.
export function buildMatchPairs(
  stop: PopupStopData,
  viewType?: 'atlas' | 'osm',
): MatchPair[] {
  const [primary, ...counterparts] = buildUnifiedBubbleSpecs(stop, viewType);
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

function compareSourceHeadHtml(type: 'atlas' | 'osm', data: AtlasBubbleData & OsmBubbleData): string {
  const label = type === 'atlas' ? 'ATLAS' : 'OSM';
  const url =
    type === 'atlas'
      ? atlasUrl(data)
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

  if (!options.hideRoutesAndNotes) {
    const routeOptions = { enableRouteLink: options.enableRouteLinks === true };
    details.push({
      source: 'atlas',
      label: 'GTFS routes',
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
  const diffTitle = 'ATLAS and OSM differ';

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
  initialViewType?: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const pairs = buildMatchPairs(stop, initialViewType);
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
