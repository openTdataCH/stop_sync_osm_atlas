/**
 * Problem panel rendering, keyboard-hint lifecycle, and IntersectionObserver
 * issue switching for the Problem Identification Page.
 */
import type { RouteSummary, StopData } from '../../types/api';
import { byId, element } from '../shared/dom';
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
  atlas: 'atlas_operator' | 'atlas_designation_official' | 'atlas_designation';
  osm: 'osm_operator' | 'osm_uic_name' | 'osm_local_ref';
  label: string;
}

export interface DisplayProblemOptions {
  entryNumber?: (index: number) => number;
  onDisplay?: () => void;
}

// OSM keys that hold the platform identifier; the engine reads the same keys.
const IDENTIFIER_KEYS = ['ref:sloid', 'railway:ref:sloid'] as const;

const ATTRIBUTES_TO_CHECK: readonly AttributeComparisonField[] = [
  { atlas: 'atlas_operator', osm: 'osm_operator', label: 'Operator' },
  { atlas: 'atlas_designation_official', osm: 'osm_uic_name', label: 'UIC Name' },
  { atlas: 'atlas_designation', osm: 'osm_local_ref', label: 'Local Reference' },
];

// Private UI lifecycle state (owned locally rather than in ProblemsState).
let observer: IntersectionObserver | null = null;
let keyboardHintShown = false;
let keyboardHintTimeout: ReturnType<typeof setTimeout> | null = null;
let scrollIndicatorTimeout: ReturnType<typeof setTimeout> | null = null;
let hideScrollIndicator: (() => void) | null = null;
let scrollIndicatorContainer: HTMLElement | null = null;

function wrapInSection(titleHtml: string, contentHtml: string): string {
  return `<div class="problem-section-item"><h6>${titleHtml}</h6>${contentHtml}</div>`;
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
 * Identify mismatched attributes between source and OSM for display.
 */
export function getMismatchedAttributes(problem: StopData): AttributeComparisonField[] {
  const mismatches: AttributeComparisonField[] = [];
  for (const attr of ATTRIBUTES_TO_CHECK) {
    const atlasValue = problem[attr.atlas] || '';
    const osmValue = problem[attr.osm] || '';
    if (atlasValue !== osmValue) {
      mismatches.push(attr);
    }
  }
  return mismatches;
}

function buildKeyValueRowsHtml(rows: ReadonlyArray<readonly [string, string]>): string {
  return rows
    .map(([key, value]) => `<tr><td>${escapeHtml(key)}:</td><td>${escapeHtml(value)}</td></tr>`)
    .join('');
}

/**
 * Generate escaped attribute comparison HTML for `attributes` problems.
 */
export function generateAttributeComparisonHtml(problem: StopData): string {
  const mismatches = getMismatchedAttributes(problem);
  const labels = mismatches.map((m) => m.label);
  const pr = Number(problem.priority);
  let alertClass = 'alert-info';
  let icon = 'info-circle';
  let intent = 'Attribute mismatch';

  if (pr === 1) {
    alertClass = 'alert-danger';
    icon = 'exclamation-circle';
    const criticalLabels = labels.filter((label) => label === 'UIC Name');
    intent =
      criticalLabels.length > 0
        ? `Critical attribute mismatch, ${criticalLabels.join(', ')}`
        : 'Critical attribute mismatch';
  } else if (pr === 2) {
    alertClass = 'alert-warning';
    icon = 'exclamation-triangle';
    intent = labels.includes('Local Reference')
      ? 'Attribute mismatch, Local Reference'
      : 'Attribute mismatch';
  } else if (labels.includes('Operator')) {
    intent = 'Attribute mismatch, Operator';
  }

  const atlasRows: Array<[string, string]> = [['SLOID', problem.sloid || '-']];
  const osmRows: Array<[string, string]> = [['Node ID', problem.osm_node_id || '-']];

  if (mismatches.length > 0) {
    for (const attr of mismatches) {
      atlasRows.push([attr.label, problem[attr.atlas] || '-']);
      osmRows.push([attr.label, problem[attr.osm] || '-']);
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
    `<small><i class="fas fa-${icon}"></i> ${escapeHtml(intent)}.</small>` +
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

function generateDistanceDetailsHtml(problem: StopData): string {
  const distance =
    typeof problem.distance_m === 'number' && Number.isFinite(problem.distance_m)
      ? Math.round(problem.distance_m)
      : null;
  const distanceText = distance !== null ? String(distance) : 'unknown';
  return (
    `<div class="problem-section-item"><div class="alert alert-info mb-0">` +
    `<small><i class="fas fa-info-circle"></i> The matched ATLAS and OSM points are ${distanceText} m apart.</small>` +
    `</div></div>`
  );
}

function generateDisusedDetailsHtml(problem: StopData): string {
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
    `<small><i class="fas fa-${isConflict ? 'exclamation-circle' : 'exclamation-triangle'}"></i> ` +
    `OSM marks this element as <strong>${lifecycle}</strong>. ${reason} ${action}</small></div></div>`
  );
}

function generateIdentifierDetailsHtml(problem: StopData): string {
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
  const [alertClass, icon, reason, action]: readonly [string, string, string, string] =
    pr === 1
      ? [
          'alert-danger',
          'exclamation-circle',
          'Its SLOID names an ATLAS platform more than 150 m away, so matching ignored it.',
          'It was probably copied from another stop: check which platform this element is, and correct the tag.',
        ]
      : pr === 2
        ? [
            'alert-warning',
            'exclamation-triangle',
            'Its SLOID names no ATLAS platform.',
            'It may be outdated or mistyped: look the platform up in ATLAS and correct the tag.',
          ]
        : [
            'alert-info',
            'info-circle',
            'A value is not a SLOID, which has the form <code>ch:1:sloid:…</code>.',
            "It may hold another number, such as a UIC code: replace it with the platform's SLOID, or remove it.",
          ];

  return (
    `<div class="problem-section-item"><table class="problem-table mb-2"><tbody>${rows.join('')}</tbody></table>` +
    `<div class="alert ${alertClass} mb-0"><small><i class="fas fa-${icon}"></i> ${reason} ${action}</small></div></div>`
  );
}

function generateUnmatchedDetailsHtml(problem: StopData): string {
  const isAtlas =
    problem.stop_type === 'atlas_unmatched' || (Boolean(problem.sloid) && !problem.osm_node_id);
  return (
    `<div class="problem-section-item"><div class="alert alert-info mb-0">` +
    `<small><i class="fas fa-info-circle"></i> This ${isAtlas ? 'ATLAS' : 'OSM'} entry has no counterpart under current matching rules.</small>` +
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

function generateRouteContradictionDetailsHtml(problem: StopData): string {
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
        <small><i class="fas fa-exclamation-triangle"></i> Route evidence conflicts with ${matchMethod}. Compare route names, GTFS route IDs, and directions.</small>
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
 * Update the floating chips naming the active problem's type (linked to its
 * docs section) and priority. Without a problem both are hidden.
 */
export function updateFloatingChips(problem: ProblemItem | null | undefined): void {
  const typeChip = byId<HTMLAnchorElement>('problemTypeDocLink');
  const problemType = problem?.problem ?? '';
  const typeMeta = isProblemsPageTypeKey(problemType)
    ? getProblemsPageTypeMeta(problemType)
    : null;

  if (typeChip) {
    typeChip.classList.toggle('d-none', !typeMeta);
    if (typeMeta) {
      typeChip.href = typeMeta.docsUrl;
      typeChip.innerHTML = `${escapeHtml(typeMeta.label)} <i class="fas fa-info-circle" aria-hidden="true"></i>`;
    }
  }

  const badge = byId('problemPriorityDisplay');
  if (!badge) return;
  badge.classList.remove(
    'd-none',
    'problem-meta-chip--p1',
    'problem-meta-chip--p2',
    'problem-meta-chip--p3',
  );

  const pr = Number(problem?.priority);
  if (!pr || Number.isNaN(pr)) {
    badge.classList.add('d-none');
    badge.textContent = '';
    return;
  }

  badge.textContent = `P${pr}`;
  if (pr === 1) badge.classList.add('problem-meta-chip--p1');
  else if (pr === 2) badge.classList.add('problem-meta-chip--p2');
  else badge.classList.add('problem-meta-chip--p3');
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
      contentHtml = wrapInSection(
        '<i class="fas fa-clone"></i> Duplicates',
        buildDuplicateTableHtml(rowsHtml),
      );
    }
  } else {
    const stop = problem as StopData;
    switch (problem.problem) {
      case 'attributes':
        contentHtml = generateAttributeComparisonHtml(stop);
        break;
      case 'contradicts_route_matching':
        contentHtml = generateRouteContradictionDetailsHtml(stop);
        break;
      case 'distance':
        contentHtml = generateDistanceDetailsHtml(stop);
        break;
      case 'unmatched':
        contentHtml = generateUnmatchedDetailsHtml(stop);
        break;
      case 'disused':
        contentHtml = generateDisusedDetailsHtml(stop);
        break;
      case 'identifier':
        contentHtml = generateIdentifierDetailsHtml(stop);
        break;
      default:
        break;
    }
  }

  return (
    `<div class="issue-container" id="issue-${entryIndex}-${issueIndex}" ` +
    `data-issue-index="${issueIndex}" ` +
    `data-problem-id="${escapeHtml(problem.id)}" ` +
    `data-stop-id="${escapeHtml(stopId)}">` +
    `${contentHtml}</div>`
  );
}

/**
 * Set up the IntersectionObserver that switches the active issue when scrolling
 * through a multi-problem entry. Resolves issues by numeric `data-issue-index`.
 */
export function setupIntersectionObserver(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (typeof window.IntersectionObserver !== 'function') return;

  const options: IntersectionObserverInit = {
    root: byId('actionButtonsContent'),
    rootMargin: '0px',
    threshold: 0.6,
  };

  observer = new window.IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const target = entry.target as HTMLElement;
      const rawIndex = target.dataset.issueIndex;
      const newProblemIndex = rawIndex !== undefined ? Number.parseInt(rawIndex, 10) : NaN;
      const currentEntryProblems = ProblemsState.getCurrentEntryProblems();

      if (
        Number.isInteger(newProblemIndex) &&
        newProblemIndex >= 0 &&
        newProblemIndex < currentEntryProblems.length &&
        newProblemIndex !== ProblemsState.getCurrentEntryProblemIndex()
      ) {
        const problem = currentEntryProblems[newProblemIndex];
        if (!problem) continue;

        ProblemsState.setCurrentEntryProblemIndex(newProblemIndex);
        ProblemsState.setCurrentProblem(problem);
        renderProblemOnMap(problem);

        // Context is fixed around the active issue, so switching to
        // another issue in the same entry requires a fresh request.
        if (ProblemsState.getShowContext()) {
          loadContextData(problem);
        }

        const container = byId('actionButtonsContent');
        container
          ?.querySelectorAll('.issue-container')
          .forEach((item) => item.classList.remove('active'));
        target.classList.add('active');
        updateFloatingChips(problem);
      }
    }
  }, options);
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
  ProblemsState.setCurrentEntryProblemIndex(0);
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
  if (observer) {
    observer.disconnect();
  }
  if (container) {
    container.innerHTML = '';
    currentEntryProblems.forEach((problem, issueIndex) => {
      container.insertAdjacentHTML(
        'beforeend',
        renderSingleProblemUI(problem, index, issueIndex),
      );
    });

    if (observer) {
      container.querySelectorAll('.issue-container').forEach((item) => observer?.observe(item));
    }
  }

  if (firstProblem) {
    const firstItem = container?.querySelector('.issue-container[data-issue-index="0"]');
    if (firstItem) firstItem.classList.add('active');

    // Draw after fitting the final view so marker labels and projected
    // overlap offsets use the correct zoom.
    renderProblemOnMap(firstProblem);
    updateFloatingChips(firstProblem);

    if (ProblemsState.getShowContext()) {
      loadContextData(firstProblem);
    } else {
      clearContextData();
    }

    if (container) {
      const scrollIndicator = element('div', 'scroll-indicator');
      scrollIndicator.innerHTML = '<i class="fas fa-chevron-down"></i>';
      container.appendChild(scrollIndicator);

      scrollIndicatorTimeout = setTimeout(() => {
        scrollIndicatorTimeout = null;
        scrollIndicator.classList.toggle(
          'visible',
          container.scrollHeight > container.clientHeight,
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
 * Clean up observers, timers, and DOM listeners owned by the Problems UI module.
 */
export function destroy(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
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
  updateFloatingChips,
  renderSingleProblemUI,
  setupIntersectionObserver,
  displayProblem,
  updateNavButtons,
  destroy,
});
