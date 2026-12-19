/**
 * Problem panel rendering and keyboard-hint lifecycle for the Problem
 * Identification Page. Each problem of an entry names its own type and priority.
 */
import type { RouteSummary, StopData } from '../../types/api';
import { byId } from '../shared/dom';
import { toPublicOsmParam } from '../shared/osm';
import {
  escapeHtml,
  formatCount,
} from '../shared/utils';
import { loadContextData, clearContextData, renderProblem } from './problems-map';
import {
  getProblemsPageTypeMeta,
  isProblemDuplicateGroup,
  isProblemsPageTypeKey,
  PROBLEMS_PAGE_SIZE,
  ProblemsState,
  type ProblemItem,
} from './problems-state';

export interface RouteEvidenceItem extends RouteSummary {
  route_name?: string | null;
  display_route_id?: string | null;
  internal_route_id?: string | null;
}

export interface AttributeComparisonField {
  atlas: 'uic_ref' | 'atlas_designation_official' | 'atlas_designation' | 'atlas_operator';
  osm: 'osm_uic_ref' | 'osm_uic_name' | 'osm_local_ref' | 'osm_operator';
  label: string;
  // The priority a disagreement on this field gives the problem.
  priority: 1 | 2 | 3;
  ignoreCase: boolean;
}

export interface DisplayProblemOptions {
  entryNumber?: (index: number) => number;
  onDisplay?: () => void;
}

// OSM keys that hold the platform identifier; the engine reads the same keys.
const IDENTIFIER_KEYS = ['ref:sloid', 'railway:ref:sloid'] as const;
// Same syntax rule as SWITZERLAND.identifier_rules[0] (profiles/switzerland.py).
const WELL_FORMED_SLOID_RE = /^ch:1:sloid:\d+(?::\d+|:\d*:[0-9A-Za-z]+)?$/;

function extractIdentifierValues(
  tags: Record<string, string | number | boolean | null | undefined>,
): string[] {
  const values: string[] = [];
  for (const key of IDENTIFIER_KEYS) {
    const raw = tags[key];
    if (raw == null || raw === '') continue;
    for (const part of String(raw).split(';')) {
      const trimmed = part.trim();
      if (trimmed) values.push(trimmed);
    }
  }
  return values;
}

// The fields the engine compares for an attributes problem, most severe first
// (E4.1, Attribute problems). The problem stores only its priority, so the page
// compares them again the same way to name the fields that disagree.
const ATTRIBUTES_TO_CHECK: readonly AttributeComparisonField[] = [
  { atlas: 'uic_ref', osm: 'osm_uic_ref', label: 'UIC Ref', priority: 1, ignoreCase: false },
  { atlas: 'atlas_designation_official', osm: 'osm_uic_name', label: 'UIC Name', priority: 1, ignoreCase: true },
  { atlas: 'atlas_designation', osm: 'osm_local_ref', label: 'Local Reference', priority: 2, ignoreCase: true },
  { atlas: 'atlas_operator', osm: 'osm_operator', label: 'Operator', priority: 3, ignoreCase: true },
];

// Private UI lifecycle state (owned locally rather than in ProblemsState).
let keyboardHintShown = false;
let keyboardHintTimeout: ReturnType<typeof setTimeout> | null = null;
const SCROLL_INDICATOR_MIN_HIDDEN_PX = 16;
let scrollIndicatorTimeout: ReturnType<typeof setTimeout> | null = null;
let hideScrollIndicator: (() => void) | null = null;
let scrollIndicatorContainer: HTMLElement | null = null;

function wrapInSection(titleHtml: string, contentHtml: string, chipsHtml = ''): string {
  return `<div class="problem-section-item"><h6>${chipsHtml}${titleHtml}</h6>${contentHtml}</div>`;
}

/**
 * The chips that open a problem's first line: its type, linked to the type's
 * section of the docs, and its priority. Each problem of an entry shows its own.
 */
export function problemChipsHtml(problem: ProblemItem | null | undefined): string {
  const problemType = problem?.problem ?? '';
  const typeMeta = isProblemsPageTypeKey(problemType)
    ? getProblemsPageTypeMeta(problemType)
    : null;
  const pr = Number(problem?.priority);
  const typeHtml = typeMeta
    ? `<a class="problem-meta-chip problem-type-doc-link" href="${escapeHtml(typeMeta.docsUrl)}" ` +
      'target="_blank" rel="noopener" title="What this problem type means and how its priority is set">' +
      `${escapeHtml(typeMeta.label)} <i class="fas fa-info-circle" aria-hidden="true"></i></a>`
    : '';
  const priorityHtml =
    pr >= 1 && pr <= 3
      ? `<span class="problem-meta-chip problem-meta-chip--p${pr}">P${pr}</span>`
      : '';
  return typeHtml || priorityHtml
    ? `<span class="problem-issue-chips">${typeHtml}${priorityHtml}</span>`
    : '';
}

function renderProblemOnMap(problem: ProblemItem): void {
  renderProblem(problem, { fitView: true });
}

function clearScrollIndicator(): void {
  if (scrollIndicatorTimeout !== null) {
    clearTimeout(scrollIndicatorTimeout);
    scrollIndicatorTimeout = null;
  }
  if (hideScrollIndicator && scrollIndicatorContainer) {
    scrollIndicatorContainer.removeEventListener('scroll', hideScrollIndicator);
  }
  hideScrollIndicator?.();
  hideScrollIndicator = null;
  scrollIndicatorContainer = null;
}

/**
 * Show keyboard shortcuts hint.
 * On boot (`force = false`), displays only once; pressing `?` passes `force = true`
 * so users can always reopen the hint.
 */
export function showKeyboardHint(force = false): void {
  const hint = byId('keyboardHint');
  if (!hint) return;
  if (!force && keyboardHintShown) return;

  if (keyboardHintTimeout !== null) {
    clearTimeout(keyboardHintTimeout);
    keyboardHintTimeout = null;
  }

  hint.classList.add('show');
  keyboardHintShown = true;

  keyboardHintTimeout = setTimeout(() => {
    keyboardHintTimeout = null;
    hideKeyboardHint();
  }, 5000);
}

/**
 * Hide keyboard shortcuts hint and cancel its auto-hide timer.
 */
export function hideKeyboardHint(): void {
  const hint = byId('keyboardHint');
  if (hint) hint.classList.remove('show');
  if (keyboardHintTimeout !== null) {
    clearTimeout(keyboardHintTimeout);
    keyboardHintTimeout = null;
  }
}

/**
 * Toggle keyboard shortcuts hint visibility (bound to the `?` shortcut).
 */
export function toggleKeyboardHint(): void {
  const hint = byId('keyboardHint');
  if (!hint) return;
  if (hint.classList.contains('show')) {
    hideKeyboardHint();
  } else {
    showKeyboardHint(true);
  }
}

/**
 * The fields on which ATLAS and OSM disagree, as the engine decides it: a field
 * is compared only when both sides have a value, names, local references and
 * operators without regard to case.
 */
export function getMismatchedAttributes(problem: StopData): AttributeComparisonField[] {
  return ATTRIBUTES_TO_CHECK.filter((attr) => {
    const atlasValue = String(problem[attr.atlas] ?? '').trim();
    const osmValue = String(problem[attr.osm] ?? '').trim();
    if (!atlasValue || !osmValue) return false;
    return attr.ignoreCase
      ? atlasValue.toLowerCase() !== osmValue.toLowerCase()
      : atlasValue !== osmValue;
  });
}

function buildKeyValueRowsHtml(rows: ReadonlyArray<readonly [string, string]>): string {
  return rows
    .map(([key, value]) => `<tr><td>${escapeHtml(key)}:</td><td>${escapeHtml(value)}</td></tr>`)
    .join('');
}

/**
 * Generate escaped attribute comparison HTML for `attributes` problems.
 */
export function generateAttributeComparisonHtml(problem: StopData, chipsHtml = ''): string {
  const mismatches = getMismatchedAttributes(problem);
  const pr = Number(problem.priority);
  let alertClass = 'alert-info';
  let icon = 'info-circle';
  let intent = 'Attribute mismatch';

  if (pr === 1) {
    alertClass = 'alert-danger';
    icon = 'exclamation-circle';
    intent = 'Critical attribute mismatch';
  } else if (pr === 2) {
    alertClass = 'alert-warning';
    icon = 'exclamation-triangle';
  }
  // The banner names the fields that set the priority; the tables list every field that disagrees.
  const causes = mismatches.filter((attr) => attr.priority === pr).map((attr) => attr.label);
  if (causes.length > 0) intent += `, ${causes.join(', ')}`;

  const atlasRows: Array<[string, string]> = [['SLOID', problem.sloid || '-']];
  const osmRows: Array<[string, string]> = [['Node ID', problem.osm_node_id || '-']];

  if (mismatches.length > 0) {
    for (const attr of mismatches) {
      atlasRows.push([attr.label, String(problem[attr.atlas] ?? '-')]);
      osmRows.push([attr.label, String(problem[attr.osm] ?? '-')]);
    }
  } else {
    atlasRows.push(['Mismatch', 'No details']);
    osmRows.push(['Mismatch', 'No details']);
  }

  const atlasRowsHtml = buildKeyValueRowsHtml(atlasRows);
  const osmRowsHtml = buildKeyValueRowsHtml(osmRows);

  return (
    `<div class="problem-section-item">` +
    `<div class="alert ${alertClass} problem-info-banner mb-2">` +
    `<small>${chipsHtml}<i class="fas fa-${icon}"></i> ${escapeHtml(intent)}.</small>` +
    `</div>` +
    `<div class="attribute-mini-popups">` +
    `<div class="atlas-match attribute-mini-popup">` +
    '<h5>ATLAS</h5>' +
    `<table class="popup-table mb-0">${atlasRowsHtml}</table>` +
    `</div>` +
    `<div class="osm-match attribute-mini-popup">` +
    `<h5>OSM</h5>` +
    `<table class="popup-table mb-0">${osmRowsHtml}</table>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}

function generateDistanceDetailsHtml(problem: StopData, chipsHtml: string): string {
  const distance =
    typeof problem.distance_m === 'number' && Number.isFinite(problem.distance_m)
      ? Math.round(problem.distance_m)
      : null;
  const distanceText = distance !== null ? String(distance) : 'unknown';
  return (
    `<div class="problem-section-item"><div class="alert alert-info mb-0">` +
    `<small>${chipsHtml}<i class="fas fa-info-circle"></i> The matched ATLAS and OSM points are ${distanceText} m apart.</small>` +
    `</div></div>`
  );
}

function generateDisusedDetailsHtml(problem: StopData, chipsHtml: string): string {
  const lifecycle = escapeHtml(problem.osm_lifecycle || 'disused');
  const isConflict = Number(problem.priority) === 1;
  const reason = isConflict
    ? 'ATLAS still lists a stop with the same UIC reference, and that stop has no OSM partner.'
    : 'Apps still treat it as a stop: it keeps an unprefixed stop tag (such as <code>public_transport=platform</code>), or a route relation still lists it.';
  const action = isConflict
    ? `Check on the ground. If the stop is in service, remove the lifecycle prefix in OSM; if it is gone, the ATLAS entry is outdated.`
    : 'Prefix or remove the remaining stop tags, and remove the element from route relations that no longer serve it. All its tags are listed in the OSM popup.';
  return (
    `<div class="problem-section-item"><div class="alert ${isConflict ? 'alert-danger' : 'alert-warning'} mb-0">` +
    `<small>${chipsHtml}<i class="fas fa-${isConflict ? 'exclamation-circle' : 'exclamation-triangle'}"></i> ` +
    `OSM marks this element as <strong>${lifecycle}</strong>. ${reason} ${action}</small></div></div>`
  );
}

function generateIdentifierDetailsHtml(problem: StopData, chipsHtml: string): string {
  const tags = problem.osm_tags ?? {};
  const rows = IDENTIFIER_KEYS.filter((key) => Boolean(tags[key])).map(
    (key) => `<tr><td><code>${key}</code></td><td><code>${escapeHtml(tags[key])}</code></td></tr>`,
  );
  if (problem.sloid) {
    rows.push(
      `<tr><td>Matched ATLAS SLOID</td><td><code>${escapeHtml(problem.sloid)}</code></td></tr>`,
    );
  }

  const pr = Number(problem.priority);
  const values = extractIdentifierValues(tags);
  const allWellFormed = values.length > 0 && values.every((v) => WELL_FORMED_SLOID_RE.test(v));
  const isTwoSidedMiddleSloid =
    pr === 3 && problem.stop_type === 'effectively_matched' && allWellFormed;
  const isTwoSidedSideConflict =
    pr === 2 &&
    problem.stop_type === 'matched' &&
    Boolean(problem.sloid) &&
    String(problem.match_type ?? '').endsWith('_two_sided_stop') &&
    allWellFormed &&
    values.some((v) => v !== problem.sloid);

  const [alertClass, icon, reason, action]: readonly [string, string, string, string] =
    pr === 1
      ? [
          'alert-danger',
          'exclamation-circle',
          'Its SLOID names an ATLAS platform more than 150 m away, so matching ignored it.',
          'It was probably copied from another stop: check which platform this element is, and correct the tag.',
        ]
      : isTwoSidedSideConflict
        ? [
            'alert-warning',
            'exclamation-triangle',
            'Its SLOID does not match the paired ATLAS platform (it may be copied from the opposite platform, outdated, or mistyped), so matching ignored it.',
            'Check which platform this element represents and update <code>ref:sloid</code>.',
          ]
        : pr === 2
          ? [
              'alert-warning',
              'exclamation-triangle',
              'Its SLOID names no ATLAS platform.',
              'It may be outdated or mistyped: look the platform up in ATLAS and correct the tag.',
            ]
          : isTwoSidedMiddleSloid
            ? [
                'alert-info',
                'info-circle',
                'This shared stop position sits between two platforms and does not represent a single ATLAS platform, so its platform SLOID was ignored.',
                'Remove the platform SLOID, or replace it with the station-level prefix.',
              ]
            : [
                'alert-info',
                'info-circle',
                'A value is not a SLOID, which has the form <code>ch:1:sloid:…</code>.',
                "It may hold another number, such as a UIC code: replace it with the platform's SLOID, or remove it.",
              ];

  return (
    `<div class="problem-section-item">` +
    `<div class="alert ${alertClass} mb-2"><small>${chipsHtml}<i class="fas fa-${icon}"></i> ${reason} ${action}</small></div>` +
    `<table class="problem-table mb-0"><tbody>${rows.join('')}</tbody></table></div>`
  );
}

function generateUnmatchedDetailsHtml(problem: StopData, chipsHtml: string): string {
  const isAtlas =
    problem.stop_type === 'atlas_unmatched' || (Boolean(problem.sloid) && !problem.osm_node_id);
  return (
    `<div class="problem-section-item"><div class="alert alert-info mb-0">` +
    `<small>${chipsHtml}<i class="fas fa-info-circle"></i> This ${isAtlas ? 'ATLAS' : 'OSM'} entry has no counterpart under current matching rules.</small>` +
    `</div></div>`
  );
}

function formatRouteEvidenceItems(
  routes: readonly RouteEvidenceItem[] | null | undefined,
  sourceType: 'atlas' | 'osm',
): string[] {
  const uniqueRoutes: string[] = [];
  const seen = new Set<string>();

  for (const route of Array.isArray(routes) ? routes : []) {
    const baseLabel =
      sourceType === 'atlas'
        ? route.route_name_short || route.route_name_long || route.route_id
        : route.route_name ||
          route.name ||
          route.display_route_id ||
          route.route_id ||
          route.internal_route_id;
    if (!baseLabel) continue;

    const routeId =
      sourceType === 'atlas'
        ? route.route_id
        : route.display_route_id || route.route_id || route.internal_route_id;
    const normalizedBaseLabel = String(baseLabel);
    const normalizedRouteId = routeId == null ? '' : String(routeId);
    const labelWithId =
      normalizedRouteId && normalizedBaseLabel !== normalizedRouteId
        ? `${normalizedBaseLabel} (ID: ${normalizedRouteId})`
        : normalizedBaseLabel;
    const directionSuffix =
      route.direction_id !== undefined &&
      route.direction_id !== null &&
      String(route.direction_id) !== ''
        ? ` Dir: ${route.direction_id}`
        : '';
    const label = `${labelWithId}${directionSuffix}`;

    if (!seen.has(label)) {
      seen.add(label);
      uniqueRoutes.push(label);
    }
  }

  return uniqueRoutes;
}

function buildRouteRowsHtml(
  identifierLabel: string,
  identifierValue: string | null | undefined,
  routes: readonly string[],
): string {
  const rows: Array<[string, string]> = [[identifierLabel, identifierValue || '-']];
  if (routes.length === 0) {
    rows.push(['Route Evidence', 'No route evidence available']);
  } else {
    routes.forEach((route, index) => {
      rows.push([`Route ${index + 1}`, route]);
    });
  }
  return buildKeyValueRowsHtml(rows);
}

function generateRouteContradictionDetailsHtml(problem: StopData, chipsHtml: string): string {
  const atlasRoutes = formatRouteEvidenceItems(
    problem.routes_gtfs as readonly RouteEvidenceItem[] | undefined,
    'atlas',
  );
  const osmRoutes = formatRouteEvidenceItems(
    problem.routes_osm as readonly RouteEvidenceItem[] | undefined,
    'osm',
  );
  const matchMethod =
    problem.match_type === 'gtfs_shared_direction'
      ? 'the gtfs_shared_direction match'
      : problem.match_type === 'gtfs_shared_route'
        ? 'the gtfs_shared_route match'
        : 'the current matched pair';

  const atlasRowsHtml = buildRouteRowsHtml('SLOID', problem.sloid, atlasRoutes);
  const osmRowsHtml = buildRouteRowsHtml('Node ID', problem.osm_node_id, osmRoutes);

  return `
    <div class="problem-section-item">
      <div class="alert alert-warning problem-info-banner mb-2">
        <small>${chipsHtml}<i class="fas fa-exclamation-triangle"></i> Route evidence conflicts with ${matchMethod}. Compare route names, GTFS route IDs, and directions.</small>
      </div>
      <div class="attribute-mini-popups">
        <div class="atlas-match attribute-mini-popup">
          <h5>GTFS Routes</h5>
          <table class="popup-table mb-0">${atlasRowsHtml}</table>
        </div>
        <div class="osm-match attribute-mini-popup">
          <h5>OSM Routes</h5>
          <table class="popup-table mb-0">${osmRowsHtml}</table>
        </div>
      </div>
    </div>`;
}

function formatDuplicateCoords(
  lat: number | null | undefined,
  lon: number | null | undefined,
): string {
  if (lat != null && lon != null && Number.isFinite(lat) && Number.isFinite(lon)) {
    return `${Math.round(lat * 1e5) / 1e5}, ${Math.round(lon * 1e5) / 1e5}`;
  }
  return '-';
}

function buildDuplicateRowHtml(member: StopData, isOsm: boolean): string {
  const badge = `<span class="badge-pill-outline ${isOsm ? 'badge-pill-outline--osm' : 'badge-pill-outline--atlas'}">${isOsm ? 'OSM' : 'ATLAS'}</span>`;
  const ident = isOsm ? member.osm_node_id || '-' : member.sloid || '-';
  const name = isOsm
    ? member.osm_name || member.osm_uic_name || '-'
    : member.atlas_designation_official || member.atlas_designation || '-';
  const coords = isOsm
    ? formatDuplicateCoords(member.osm_lat, member.osm_lon)
    : formatDuplicateCoords(member.atlas_lat, member.atlas_lon);

  return `<tr>
    <td>${badge}</td>
    <td><code>${escapeHtml(ident)}</code></td>
    <td>${escapeHtml(name)}</td>
    <td><span class="text-muted" style="font-size: 0.65rem">${escapeHtml(coords)}</span></td>
  </tr>`;
}

function buildDuplicateTableHtml(rowsHtml: string, tableClass = 'problem-table'): string {
  return (
    `<table class="${tableClass}"><thead><tr>` +
    '<th>Source</th><th>Identifier</th><th>Name</th><th>Coords</th>' +
    `</tr></thead><tbody>${rowsHtml}</tbody></table>`
  );
}

/**
 * Render the panel HTML for a single issue inside an entry.
 */
export function renderSingleProblemUI(
  problem: ProblemItem,
  entryIndex = 0,
  issueIndex = 0,
): string {
  const stopId = 'stop_id' in problem ? (problem.stop_id ?? '') : '';
  const chipsHtml = problemChipsHtml(problem);
  let contentHtml = '';

  if (problem.problem === 'duplicates') {
    if (!isProblemDuplicateGroup(problem) || problem.members.length === 0) {
      // Individual duplicate entry (shown in "All Problems" view)
      const stop = problem as StopData;
      const isAtlas = Boolean(stop.has_atlas_duplicate);
      const isOsmOnly = Boolean(stop.has_osm_duplicate) && !isAtlas;
      const tableHtml = buildDuplicateTableHtml(
        buildDuplicateRowHtml(stop, isOsmOnly),
        'problem-table mb-2',
      );
      const links: string[] = [];
      if (isAtlas) {
        const atlasParams = new URLSearchParams({ problem_type: 'duplicates', sloid: stop.sloid || '' });
        links.push(`<a href="${escapeHtml(`/problems?${atlasParams.toString()}`)}">${stop.has_osm_duplicate ? 'ATLAS group' : 'see the group'}</a>`);
      }
      if (stop.has_osm_duplicate) {
        const osmParam = toPublicOsmParam(stop.osm_node_id);
        const osmParams = new URLSearchParams({ problem_type: 'duplicates' });
        if (osmParam) osmParams.set('osm', osmParam);
        links.push(`<a href="${escapeHtml(`/problems?${osmParams.toString()}`)}">${isAtlas ? 'OSM group' : 'see the group'}</a>`);
      }
      if (links.length === 0) {
        const fallbackParams = new URLSearchParams({ problem_type: 'duplicates', sloid: stop.sloid || '' });
        links.push(`<a href="${escapeHtml(`/problems?${fallbackParams.toString()}`)}">see the group</a>`);
      }
      const groupLinkHtml = `<div class="mt-2 text-muted" style="font-size: 0.65rem;"><i class="fas fa-info-circle"></i> Part of a duplicates group: ${links.join(' · ')}</div>`;
      contentHtml = wrapInSection(
        '<i class="fas fa-clone"></i> Duplicate Entry',
        tableHtml + groupLinkHtml,
        chipsHtml,
      );
    } else {
      const rowsHtml = problem.members
        .map((member) => {
          const isOsm =
            problem.group_type === 'osm'
              ? true
              : problem.group_type === 'atlas'
                ? false
                : Boolean(member.osm_node_id);
          return buildDuplicateRowHtml(member, isOsm);
        })
        .join('');
      // The Duplicates type chip already titles the group.
      contentHtml = wrapInSection('', buildDuplicateTableHtml(rowsHtml), chipsHtml);
    }
  } else {
    const stop = problem as StopData;
    switch (problem.problem) {
      case 'attributes':
        contentHtml = generateAttributeComparisonHtml(stop, chipsHtml);
        break;
      case 'contradicts_route_matching':
        contentHtml = generateRouteContradictionDetailsHtml(stop, chipsHtml);
        break;
      case 'distance':
        contentHtml = generateDistanceDetailsHtml(stop, chipsHtml);
        break;
      case 'unmatched':
        contentHtml = generateUnmatchedDetailsHtml(stop, chipsHtml);
        break;
      case 'disused':
        contentHtml = generateDisusedDetailsHtml(stop, chipsHtml);
        break;
      case 'identifier':
        contentHtml = generateIdentifierDetailsHtml(stop, chipsHtml);
        break;
      default:
        break;
    }
  }

  return (
    `<div class="issue-container" id="issue-${entryIndex}-${issueIndex}" ` +
    `data-problem-id="${escapeHtml(problem.id)}" ` +
    `data-stop-id="${escapeHtml(stopId)}">` +
    `${contentHtml}</div>`
  );
}

/**
 * Display a problem entry by its index in `ProblemsState.getProblemsByEntry()`.
 */
export function displayProblem(index: number, options: DisplayProblemOptions = {}): void {
  const problemsByEntry = ProblemsState.getProblemsByEntry();
  const totalProblems = ProblemsState.getTotalProblems();

  if (index < 0 || index >= problemsByEntry.length) return;
  const currentEntryProblems = problemsByEntry[index];
  if (!currentEntryProblems) return;

  const firstProblem = currentEntryProblems[0] ?? null;
  ProblemsState.setCurrentProblemIndex(index);
  ProblemsState.setCurrentEntryProblems(currentEntryProblems);
  ProblemsState.setCurrentProblem(firstProblem);

  const problemCount = currentEntryProblems.length;
  const problemText = problemCount > 1 ? 'Problems' : 'Problem';
  const isDuplicatesGroupHeader = isProblemDuplicateGroup(firstProblem);
  const entryNumber = options.entryNumber
    ? options.entryNumber(index)
    : ProblemsState.getEntryNumberOffset() + index + 1;

  const typeDisplay = byId('problemTypeDisplay');
  if (typeDisplay) {
    typeDisplay.textContent = isDuplicatesGroupHeader
      ? `Group ${formatCount(entryNumber)} of ${formatCount(totalProblems)}`
      : `Entry ${formatCount(entryNumber)} of ${formatCount(totalProblems)} · ${problemCount} ${problemText}`;
  }
  options.onDisplay?.();

  clearScrollIndicator();
  const container = byId('actionButtonsContent');
  if (container) {
    container.innerHTML = '';
    currentEntryProblems.forEach((problem, issueIndex) => {
      container.insertAdjacentHTML(
        'beforeend',
        renderSingleProblemUI(problem, index, issueIndex),
      );
    });
  }

  if (firstProblem) {
    // Every problem of an entry concerns the same stop, so the first one
    // frames the map. Draw after fitting the final view so marker labels and
    // projected overlap offsets use the correct zoom.
    renderProblemOnMap(firstProblem);

    if (ProblemsState.getShowContext()) {
      loadContextData(firstProblem);
    } else {
      clearContextData();
    }

    // The arrow sits beside the scroll box, not inside it, so it never
    // changes the box's content height or its last child.
    const scrollIndicator = byId('problemScrollIndicator');
    if (container && scrollIndicator) {
      scrollIndicatorTimeout = setTimeout(() => {
        scrollIndicatorTimeout = null;
        // A few hidden pixels (a card's bottom edge) are not worth an arrow:
        // show it only when at least a line of text is out of view.
        scrollIndicator.classList.toggle(
          'visible',
          container.scrollHeight - container.clientHeight > SCROLL_INDICATOR_MIN_HIDDEN_PX,
        );
      }, 100);

      scrollIndicatorContainer = container;
      hideScrollIndicator = () => scrollIndicator.classList.remove('visible');
      container.addEventListener('scroll', hideScrollIndicator);
    }
  }
}

/**
 * Enable or disable the Previous/Next buttons.
 */
export function updateNavButtons(hasMorePages?: boolean): void {
  const currentProblemIndex = ProblemsState.getCurrentProblemIndex();
  const problemsByEntry = ProblemsState.getProblemsByEntry();
  const hasMore =
    hasMorePages ??
    ProblemsState.getCurrentPage() * PROBLEMS_PAGE_SIZE < ProblemsState.getTotalProblems();

  const prevBtn = byId<HTMLButtonElement>('prevProblemBtn');
  if (prevBtn) {
    prevBtn.disabled = currentProblemIndex <= 0 && ProblemsState.getFirstLoadedPage() === 1;
  }

  const nextBtn = byId<HTMLButtonElement>('nextProblemBtn');
  if (nextBtn) {
    nextBtn.disabled = !hasMore && currentProblemIndex >= problemsByEntry.length - 1;
  }
}

/**
 * Clean up timers and DOM listeners owned by the Problems UI module.
 */
export function destroy(): void {
  hideKeyboardHint();
  keyboardHintShown = false;
  clearScrollIndicator();
}

export const ProblemsUI = Object.freeze({
  showKeyboardHint,
  hideKeyboardHint,
  toggleKeyboardHint,
  generateAttributeComparisonHtml,
  getMismatchedAttributes,
  problemChipsHtml,
  renderSingleProblemUI,
  displayProblem,
  updateNavButtons,
  destroy,
});
