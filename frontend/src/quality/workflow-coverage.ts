/**
 * 4-Quadrant Unit-vs-E2E Workflow Coverage Triage Matrix and Workflow Blind Spots renderer.
 */
import type {
  DataFlowBlindSpots,
  WorkflowCoverageFile,
  WorkflowCoverageReport,
} from '../../types/api';
import { escapeHtml } from '../shared/utils';
import { shortName } from './code-map';
import { renderFlowFileLink, type FlowSourceContext } from './data-flow';

export type CoverageQuadrant = WorkflowCoverageFile['quadrant'];
export type QuadrantFilter = CoverageQuadrant | 'all' | 'priority';

export interface WorkflowCoverageViewState {
  quadrant: QuadrantFilter;
  query: string;
  module: string;
  showAll?: boolean;
}

export interface QuadrantMeta {
  id: CoverageQuadrant;
  code: string;
  title: string;
  subtitle: string;
  tone: 'good' | 'warn' | 'neutral' | 'bad';
  priority: number;
}

export const QUADRANTS: readonly QuadrantMeta[] = [
  { id: 'Q1_verified_core', code: 'Q1', title: 'Verified core', subtitle: 'E2E + Unit tested', tone: 'good', priority: 3 },
  { id: 'Q2_under_guarded_live', code: 'Q2', title: 'Under-guarded live', subtitle: 'E2E only — add unit/invariant test', tone: 'warn', priority: 1 },
  { id: 'Q3_defensive_guard', code: 'Q3', title: 'Defensive guard', subtitle: 'Unit only — error/fallback code', tone: 'neutral', priority: 2 },
  { id: 'Q4_dead_or_unexercised', code: 'Q4', title: 'Dead / unexercised', subtitle: 'Neither — top cleanup candidate', tone: 'bad', priority: 0 },
];

const QUADRANT_BY_ID: Record<CoverageQuadrant, QuadrantMeta> = {
  Q1_verified_core: QUADRANTS[0]!,
  Q2_under_guarded_live: QUADRANTS[1]!,
  Q3_defensive_guard: QUADRANTS[2]!,
  Q4_dead_or_unexercised: QUADRANTS[3]!,
};

const DEFAULT_ROW_CAP = 40;
const BLIND_SPOT_CAP = 8;

function formatLineMetric(hit: number, total: number, pct: number | null): string {
  if (!total) return '<span class="quality-muted">—</span>';
  const pctText = pct === null ? '' : ` <span class="quality-muted">(${Math.round(pct)}%)</span>`;
  return `${hit.toLocaleString('en')} / ${total.toLocaleString('en')}${pctText}`;
}

/** Filters and prioritizes workflow coverage files (Q4 dead & Q2 under-guarded first). */
export function filterCoverageFiles(
  files: readonly WorkflowCoverageFile[],
  state: WorkflowCoverageViewState,
): WorkflowCoverageFile[] {
  const needle = state.query.trim().toLowerCase();
  return files
    .filter((row) => {
      if (state.quadrant === 'priority') {
        if (row.quadrant !== 'Q4_dead_or_unexercised' && row.quadrant !== 'Q2_under_guarded_live') return false;
      } else if (state.quadrant !== 'all' && row.quadrant !== state.quadrant) {
        return false;
      }
      if (state.module && row.module !== state.module) return false;
      if (!needle) return true;
      return (
        row.file.toLowerCase().includes(needle) ||
        row.module.toLowerCase().includes(needle) ||
        row.workflows.some((wf) => wf.toLowerCase().includes(needle))
      );
    })
    .sort(
      (a, b) =>
        QUADRANT_BY_ID[a.quadrant].priority - QUADRANT_BY_ID[b.quadrant].priority ||
        b.total_lines - a.total_lines ||
        a.file.localeCompare(b.file),
    );
}

export function workflowCoverageTableHtml(
  report: WorkflowCoverageReport,
  state: WorkflowCoverageViewState,
  sourceCtx?: FlowSourceContext,
): string {
  const matched = filterCoverageFiles(report.files, state);
  const shown = state.showAll ? matched : matched.slice(0, DEFAULT_ROW_CAP);
  const hiddenCount = matched.length - shown.length;

  const rowsHtml = shown.length
    ? shown.map((row) => {
        const meta = QUADRANT_BY_ID[row.quadrant];
        const wfChips = row.workflows.length
          ? `<div class="quality-wf-chips">${row.workflows.map((wf) => `<button type="button" class="quality-wf-chip" data-flow-workflow="${escapeHtml(wf)}" title="Trace ${escapeHtml(wf)} on the data flow map">${escapeHtml(wf)}</button>`).join('')}</div>`
          : '<span class="quality-muted">—</span>';
        return (
          '<tr>' +
          `<th scope="row" class="quality-cov-table__file">${renderFlowFileLink(row.file, sourceCtx)}</th>` +
          `<td data-label="Module"><button type="button" class="quality-link" data-select-module="${escapeHtml(row.module)}">${escapeHtml(shortName(row.module))}</button></td>` +
          `<td data-label="Quadrant"><span class="quality-quadrant-pill quality-quadrant-pill--${meta.tone}">${meta.code} ${escapeHtml(meta.title)}</span></td>` +
          `<td data-label="E2E lines">${formatLineMetric(row.e2e_lines_hit, row.total_lines, row.e2e_pct)}</td>` +
          `<td data-label="Unit lines">${formatLineMetric(row.unit_lines_hit, row.total_lines, row.unit_pct)}</td>` +
          `<td data-label="Workflows">${wfChips}</td></tr>`
        );
      }).join('')
    : '<tr><td colspan="6" class="quality-empty">No files match the current filter.</td></tr>';

  return (
    `<p class="quality-cov-count" aria-live="polite">Showing ${shown.length.toLocaleString('en')} of ${matched.length.toLocaleString('en')} matching files (${report.files.length.toLocaleString('en')} total).</p>` +
    '<div class="c-table-wrap quality-cov-table-wrap" tabindex="0" role="region" aria-label="Workflow coverage file triage table">' +
    '<table class="c-table quality-table quality-cov-table">' +
    '<caption class="visually-hidden">Executable files classified into Unit versus E2E coverage quadrants</caption>' +
    '<thead><tr><th scope="col">File</th><th scope="col">Module</th><th scope="col">Quadrant</th>' +
    '<th scope="col">E2E lines</th><th scope="col">Unit lines</th><th scope="col">Workflows</th></tr></thead>' +
    `<tbody>${rowsHtml}</tbody></table></div>` +
    (hiddenCount > 0
      ? `<p class="quality-cov-more"><button type="button" class="c-link-button" data-cov-show-all="true">Show all ${matched.length.toLocaleString('en')} files (${hiddenCount.toLocaleString('en')} more)</button></p>`
      : '')
  );
}

/** Full 4-Quadrant summary cards + filter controls + triage table container. */
export function workflowCoverageHtml(
  report: WorkflowCoverageReport,
  state: WorkflowCoverageViewState,
  sourceCtx?: FlowSourceContext,
): string {
  const modules = Array.from(new Set(report.files.map((row) => row.module))).sort();
  const priorityCount = report.summary.Q4_dead_or_unexercised + report.summary.Q2_under_guarded_live;

  const cardsHtml = QUADRANTS.map((q) => {
    const active = state.quadrant === q.id;
    return (
      `<button type="button" class="quality-quadrant-card quality-quadrant-card--${q.tone}${active ? ' is-active' : ''}" data-cov-quadrant="${q.id}" aria-pressed="${active}">` +
      `<span class="quality-quadrant-card__head"><span class="quality-quadrant-pill quality-quadrant-pill--${q.tone}">${q.code}</span>` +
      `<strong class="quality-quadrant-card__value">${report.summary[q.id].toLocaleString('en')}</strong></span>` +
      `<span class="quality-quadrant-card__title">${escapeHtml(q.title)}</span>` +
      `<span class="quality-quadrant-card__sub">${escapeHtml(q.subtitle)}</span></button>`
    );
  }).join('');

  const moduleOptions =
    '<option value="">All modules</option>' +
    modules.map((m) => `<option value="${escapeHtml(m)}"${state.module === m ? ' selected' : ''}>${escapeHtml(shortName(m))}</option>`).join('');

  return (
    `<div class="quality-quadrant-grid" role="group" aria-label="Coverage quadrants">${cardsHtml}</div>` +
    '<div class="c-block quality-cov-block"><div class="quality-cov-controls">' +
    '<div class="quality-segmented" role="group" aria-label="Quick quadrant filter">' +
    `<button type="button" class="quality-segmented__option${state.quadrant === 'all' ? ' is-active' : ''}" data-cov-quadrant="all" aria-pressed="${state.quadrant === 'all'}">All (${report.files.length})</button>` +
    `<button type="button" class="quality-segmented__option${state.quadrant === 'priority' ? ' is-active' : ''}" data-cov-quadrant="priority" aria-pressed="${state.quadrant === 'priority'}">Triage Q4 + Q2 (${priorityCount})</button>` +
    '</div><div class="quality-cov-filters">' +
    '<label class="visually-hidden" for="qualityCoverageSearch">Filter files by path or workflow</label>' +
    `<input type="search" id="qualityCoverageSearch" class="quality-search__input quality-cov-search" placeholder="Filter file path or workflow (e.g. W3)" value="${escapeHtml(state.query)}" autocomplete="off" spellcheck="false">` +
    '<label class="visually-hidden" for="qualityCoverageModule">Filter by module</label>' +
    `<select id="qualityCoverageModule" class="quality-cov-select">${moduleOptions}</select>` +
    `</div></div><div id="qualityCoverageTableWrap">${workflowCoverageTableHtml(report, state, sourceCtx)}</div></div>`
  );
}

/** Workflow blind spots: routes and PostGIS tables no traced workflow exercised. */
export function workflowBlindSpotsHtml(blindSpots: DataFlowBlindSpots): string {
  const groups = [
    {
      title: 'Unexercised routes',
      lead: 'HTTP routes declared in the app that no traced workflow called.',
      items: blindSpots.unexercised_routes,
    },
    {
      title: 'Unexercised database tables',
      lead: 'SQLAlchemy model tables that no traced pipeline or UI workflow read or wrote.',
      items: blindSpots.unexercised_tables,
    },
  ];
  const rowList = (rows: readonly string[]): string =>
    `<ul class="quality-rows">${rows.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join('')}</ul>`;
  const cards = groups.filter((g) => g.items.length).map((g) =>
    `<div class="quality-finding quality-finding--warn"><div class="quality-finding__head"><h3>${g.title}</h3>` +
    `<span class="quality-finding__count">${g.items.length}</span></div><p>${g.lead}</p>${rowList(g.items.slice(0, BLIND_SPOT_CAP))}` +
    (g.items.length > BLIND_SPOT_CAP ? `<details class="quality-more"><summary>Show ${g.items.length - BLIND_SPOT_CAP} more</summary>${rowList(g.items.slice(BLIND_SPOT_CAP))}</details>` : '') +
    '</div>',
  );
  const clear = groups.filter((g) => !g.items.length);
  return (
    '<h3 class="quality-cov-blindspots__title">Workflow blind spots</h3><div class="quality-findings">' +
    cards.join('') +
    (clear.length
      ? `<ul class="quality-clear">${clear.map((g) => `<li><i class="fas fa-check" aria-hidden="true"></i><span><strong>${g.title}:</strong> none. <small>${g.lead}</small></span></li>`).join('')}</ul>`
      : '') +
    '</div>'
  );
}
