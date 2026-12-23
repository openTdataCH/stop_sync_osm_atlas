/**
 * Clean HTML boards for the Data flows dashboard:
 * - All stories overview: high-level 3-stage architecture strip + clickable Pipeline & User Journey cards.
 * - Sequential Full flow: chronological top-to-bottom step timeline with thumbnails, crisp left-to-right
 *   Endpoint -> Backend -> Store rows, and collapsible page-bootstrap details.
 */
import type {
  DataFlowEdge,
  DataFlowNode,
  DataFlowReport,
  DataFlowStep,
  DataFlowWorkflow,
} from '../../types/api';
import { escapeHtml } from '../shared/utils';
import { plural } from './code-map';
import {
  sweepsForWorkflow,
  workflowsForNode,
  type DataFlowState,
  type FlowSourceContext,
} from './data-flow';

export interface StoreTouch {
  node: DataFlowNode;
  read: boolean;
  write: boolean;
}

export interface StepFlowChain {
  entry: DataFlowNode;
  contract?: DataFlowNode | null;
  services: DataFlowNode[];
  stores: StoreTouch[];
  isBootstrap: boolean;
}

export interface StepChainsResult {
  primary: StepFlowChain[];
  bootstrap: StepFlowChain[];
  uiNodes: DataFlowNode[];
}

const BOOTSTRAP_API_IDS = new Set([
  'http:GET /api/atlas_operators',
  'http:GET /api/osm_operators',
  'http:GET /api/osm_operator_wikidata',
  'http:GET /api/osm_route_operators',
  'http:GET /api/global_stats',
]);

const PAGE_SHELL_RE = /^http:GET \/(?:$|problems$|routes(?:\/[\w-]+)?$|data\/(?:analytics|export)$)/;

function isReadEdge(kind: DataFlowEdge['kind']): boolean {
  return kind === 'db_read' || kind === 'file_read';
}

function isWriteEdge(kind: DataFlowEdge['kind']): boolean {
  return kind === 'db_write' || kind === 'file_write';
}

function isStoreKind(kind: DataFlowNode['kind']): boolean {
  return kind === 'table' || kind === 'file' || kind === 'export';
}

function isBootstrapRoute(nodeId: string): boolean {
  return BOOTSTRAP_API_IDS.has(nodeId) || PAGE_SHELL_RE.test(nodeId);
}

/** Natural reading order for HTTP routes within a step (start/POST -> data/popup -> progress -> download -> cancel). */
function routeRank(label: string): number {
  if (/^POST .*generate/i.test(label)) return 10;
  if (/^POST /i.test(label) && !/cancel/i.test(label)) return 15;
  if (/search|suggest|stop_by_id|stop_popup|problems|lookup/i.test(label)) return 20;
  if (/\/api\/data\b|\/map\b|\/summary\b/i.test(label)) return 25;
  if (/progress/i.test(label)) return 40;
  if (/download/i.test(label)) return 50;
  if (/cancel/i.test(label)) return 60;
  return 30;
}

function shortRouteName(label: string): string {
  return label.replace(/^(?:GET|POST)\s+(?:\/api\/)?/, '') || '/';
}

function shotUrlFor(filename: string | null | undefined, ctx?: FlowSourceContext): string | null {
  if (!filename) return null;
  const base = ctx?.shotBaseUrl ?? '/api/quality/shot/';
  return `${base}${encodeURIComponent(filename)}`;
}

function collectStores(
  serviceIds: Iterable<string>,
  stepEdges: readonly DataFlowEdge[],
  nodeById: ReadonlyMap<string, DataFlowNode>,
): StoreTouch[] {
  const byStore = new Map<string, StoreTouch>();
  const touch = (storeNode: DataFlowNode, read: boolean, write: boolean): void => {
    const existing = byStore.get(storeNode.id);
    if (existing) {
      existing.read = existing.read || read;
      existing.write = existing.write || write;
    } else {
      byStore.set(storeNode.id, { node: storeNode, read, write });
    }
  };
  const svcSet = new Set(serviceIds);
  for (const edge of stepEdges) {
    if (!svcSet.has(edge.source)) continue;
    const dst = nodeById.get(edge.target);
    if (!dst || !isStoreKind(dst.kind)) continue;
    if (isReadEdge(edge.kind)) touch(dst, true, false);
    else if (isWriteEdge(edge.kind)) touch(dst, false, true);
  }
  return Array.from(byStore.values()).sort(
    (a, b) =>
      (a.node.kind === 'table' ? 0 : 1) - (b.node.kind === 'table' ? 0 : 1) ||
      a.node.label.localeCompare(b.node.label),
  );
}

/**
 * Extracts clean left-to-right flow chains for a single step (`Endpoint -> Backend -> Stores`
 * or `Pipeline stage -> Contract -> Service -> Stores`) and separates page-bootstrap calls
 * when primary feature calls exist.
 */
export function buildStepFlowChains(
  report: DataFlowReport,
  wf: DataFlowWorkflow,
  step: DataFlowStep,
): StepChainsResult {
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const stepEdgeIds = new Set(step.edges);
  const stepEdges = report.edges.filter((e) => stepEdgeIds.has(e.id));
  const stepNodes = step.nodes
    .map((id) => nodeById.get(id))
    .filter((n): n is DataFlowNode => Boolean(n && n.column !== 'trigger'));

  const uiNodes = stepNodes.filter((n) => n.kind === 'ui_module');
  const httpNodes = stepNodes.filter((n) => n.kind === 'http_route');

  // 1. HTTP-driven step (User journeys).
  if (httpNodes.length > 0) {
    const allChains: StepFlowChain[] = httpNodes.map((routeNode) => {
      const svcIds: string[] = [];
      const seenSvc = new Set<string>();
      const pushSvc = (id: string): void => {
        if (!seenSvc.has(id) && nodeById.get(id)?.column === 'service') {
          seenSvc.add(id);
          svcIds.push(id);
        }
      };
      for (const e of stepEdges) {
        if (e.source === routeNode.id && e.kind === 'handler') pushSvc(e.target);
      }
      // Follow async background worker hops (e.g. reports.py -> async_export.py).
      for (const e of stepEdges) {
        if (seenSvc.has(e.source) && e.kind === 'async_task') pushSvc(e.target);
      }
      const services = svcIds
        .map((id) => nodeById.get(id))
        .filter((n): n is DataFlowNode => Boolean(n));
      const stores = collectStores(svcIds, stepEdges, nodeById);
      return {
        entry: routeNode,
        services,
        stores,
        isBootstrap: isBootstrapRoute(routeNode.id),
      };
    });

    allChains.sort(
      (a, b) => routeRank(a.entry.label) - routeRank(b.entry.label) || a.entry.label.localeCompare(b.entry.label),
    );

    const primary = allChains.filter((c) => !c.isBootstrap);
    const bootstrap = allChains.filter((c) => c.isBootstrap);
    if (primary.length === 0) {
      return { primary: bootstrap, bootstrap: [], uiNodes };
    }
    return { primary, bootstrap, uiNodes };
  }

  // 2. Pipeline-stage step (P1–P3 or backend-only step).
  const stageNodes = stepNodes.filter((n) => n.kind === 'engine_stage');
  if (stageNodes.length > 0 && wf.group === 'pipeline') {
    const chains: StepFlowChain[] = stageNodes.map((stage) => {
      const contracts = stepEdges
        .filter((e) => e.source === stage.id && nodeById.get(e.target)?.kind === 'cli_contract')
        .map((e) => nodeById.get(e.target)!)
        .filter(Boolean);
      const contract = contracts[0] ?? null;

      const svcIds: string[] = [];
      const seenSvc = new Set<string>();
      const addSvc = (id: string): void => {
        if (!seenSvc.has(id) && nodeById.get(id)?.column === 'service') {
          seenSvc.add(id);
          svcIds.push(id);
        }
      };
      for (const e of stepEdges) {
        if (e.source === stage.id) addSvc(e.target);
      }
      if (contract) {
        for (const e of stepEdges) {
          if (e.source === contract.id) addSvc(e.target);
        }
      }
      const services = svcIds
        .map((id) => nodeById.get(id))
        .filter((n): n is DataFlowNode => Boolean(n));

      const sourcesForStores = contract ? [...svcIds, contract.id] : svcIds;
      const stores = collectStores(sourcesForStores, stepEdges, nodeById);
      return { entry: stage, contract, services, stores, isBootstrap: false };
    });
    return { primary: chains, bootstrap: [], uiNodes };
  }

  // 3. Fallback when a step only lists services/stores without a stage or HTTP route.
  const services = stepNodes.filter((n) => n.column === 'service');
  if (services.length > 0) {
    const primary: StepFlowChain[] = services.map((svc) => ({
      entry: svc,
      services: [],
      stores: collectStores([svc.id], stepEdges, nodeById),
      isBootstrap: false,
    }));
    return { primary, bootstrap: [], uiNodes };
  }

  return { primary: [], bootstrap: [], uiNodes };
}

function chipHtml(
  node: DataFlowNode,
  selectedNodeId: string | null,
  extraMeta?: string,
): string {
  const kindClass =
    node.kind === 'table'
      ? 'store'
      : node.kind === 'file' || node.kind === 'export'
        ? 'file'
        : node.kind === 'cli_contract'
          ? 'contract'
          : node.kind === 'http_route'
            ? 'http'
            : node.column === 'service'
              ? 'service'
              : 'ui';
  const active = selectedNodeId === node.id ? ' is-selected' : '';
  const meta = extraMeta ? `<span class="quality-flow-chip__meta">${extraMeta}</span>` : '';
  return (
    `<button type="button" class="quality-flow-chip quality-flow-chip--${kindClass}${active}" ` +
    `data-flow-node="${escapeHtml(node.id)}" aria-pressed="${selectedNodeId === node.id}">` +
    `<span>${escapeHtml(node.label)}</span>${meta}</button>`
  );
}

function rwBadgeHtml(touch: StoreTouch): string {
  if (touch.read && touch.write) {
    return '<span class="quality-rw quality-rw--rw" title="Reads and writes">R/W</span>';
  }
  if (touch.write) {
    return '<span class="quality-rw quality-rw--w" title="Writes">W</span>';
  }
  return '<span class="quality-rw quality-rw--r" title="Reads">R</span>';
}

function renderChainRow(chain: StepFlowChain, selectedNodeId: string | null): string {
  const arrow = '<i class="fas fa-long-arrow-alt-right quality-seq-row__arrow" aria-hidden="true"></i>';
  const parts: string[] = [chipHtml(chain.entry, selectedNodeId)];
  if (chain.contract) {
    parts.push(arrow, chipHtml(chain.contract, selectedNodeId));
  }
  if (chain.services.length > 0) {
    parts.push(
      arrow,
      `<span class="quality-seq-row__group">${chain.services.map((s) => chipHtml(s, selectedNodeId)).join('')}</span>`,
    );
  }
  if (chain.stores.length > 0) {
    parts.push(
      arrow,
      `<span class="quality-seq-row__group">${chain.stores.map((t) => chipHtml(t.node, selectedNodeId, rwBadgeHtml(t))).join('')}</span>`,
    );
  }
  return `<li class="quality-seq-row">${parts.join('')}</li>`;
}

/**
 * Clean "All stories overview" board:
 * 1) High-level 3-stage architecture strip (Pipeline -> Shared Data Stores <- Review App)
 * 2) Pipeline stories grid (P1–P3)
 * 3) User journeys gallery with real page screenshots (F1–F8)
 */
export function flowOverviewBoardHtml(
  report: DataFlowReport,
  state: DataFlowState,
  ctx?: FlowSourceContext,
): string {
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const pipelineWfs = report.workflows.filter((wf) => wf.group === 'pipeline');
  const uiWfs = report.workflows.filter((wf) => wf.group === 'ui');

  const selectedNode = state.selectedNode ? nodeById.get(state.selectedNode) ?? null : null;
  const matchingWfIds = selectedNode
    ? new Set(workflowsForNode(report, selectedNode.id).map((wf) => wf.id))
    : null;

  // Shared stores & contracts shown in the center of the architecture strip.
  const storeNodes = report.nodes
    .filter(
      (n) =>
        n.kind === 'table' ||
        n.kind === 'cli_contract' ||
        (n.kind === 'file' && report.hubs.includes(n.id)),
    )
    .sort(
      (a, b) =>
        (a.kind === 'table' ? 0 : a.kind === 'cli_contract' ? 1 : 2) -
          (b.kind === 'table' ? 0 : b.kind === 'cli_contract' ? 1 : 2) ||
        a.label.localeCompare(b.label),
    );

  const archStoreChips = storeNodes
    .map((n) => {
      const tableMeta = n.tables && n.tables.length > 1 ? escapeHtml(plural(n.tables.length, 'table')) : undefined;
      return chipHtml(n, state.selectedNode, tableMeta);
    })
    .join('');

  const wfPill = (wf: DataFlowWorkflow): string => {
    const dim = matchingWfIds && !matchingWfIds.has(wf.id) ? ' is-dimmed' : '';
    return `<button type="button" class="quality-wf-chip${dim}" data-flow-workflow="${escapeHtml(wf.id)}" title="${escapeHtml(wf.title)}">${escapeHtml(wf.id)}</button>`;
  };

  const filterBanner = selectedNode
    ? '<div class="quality-overview-filter">' +
      `<span>Highlighting <strong>${matchingWfIds?.size ?? 0}</strong> of ${report.workflows.length} stories touching <strong>${escapeHtml(selectedNode.label)}</strong></span>` +
      '<button type="button" class="c-link-button" data-flow-clear>Clear filter</button>' +
      '</div>'
    : '';

  const renderCard = (wf: DataFlowWorkflow, showThumb: boolean): string => {
    const firstShot = showThumb ? wf.steps.find((s) => Boolean(s.screenshot)) : undefined;
    const shotUrl = shotUrlFor(firstShot?.screenshot, ctx);
    const sweeps = sweepsForWorkflow(report, wf.id);
    const sweepCases = sweeps.reduce((sum, sw) => sum + (sw.cases_checked ?? 0), 0);
    const stores = wf.nodes
      .map((id) => nodeById.get(id))
      .filter((n): n is DataFlowNode => Boolean(n && (n.kind === 'table' || (n.kind === 'file' && report.hubs.includes(n.id)))))
      .slice(0, 4);

    const tone = wf.status === 'pass' ? 'good' : wf.status === 'fail' ? 'bad' : 'warn';
    const statusLabel = wf.status === 'pass' ? 'Pass' : wf.status === 'fail' ? 'Fail' : 'Traced';
    const matchState = matchingWfIds
      ? matchingWfIds.has(wf.id)
        ? ' is-highlighted'
        : ' is-dimmed'
      : '';

    const mediaHtml = shotUrl
      ? `<img class="quality-story-card__img" src="${escapeHtml(shotUrl)}" alt="${escapeHtml(`${wf.title} preview`)}" loading="lazy">`
      : '';

    return (
      `<article class="quality-story-card${shotUrl ? ' quality-story-card--has-img' : ''}${matchState}">` +
      mediaHtml +
      '<header class="quality-story-card__head">' +
      `<span class="quality-story-head__id">${escapeHtml(wf.id)}</span>` +
      `<h4 class="quality-story-card__title"><button type="button" class="quality-story-card__trigger" data-flow-workflow="${escapeHtml(wf.id)}">${escapeHtml(wf.title)}</button></h4>` +
      `<span class="quality-pill quality-pill--${tone}">${statusLabel}</span>` +
      '</header>' +
      (wf.summary ? `<p class="quality-story-card__summary">${escapeHtml(wf.summary)}</p>` : '') +
      '<footer class="quality-story-card__foot">' +
      `<span class="quality-story-card__meta">${escapeHtml(plural(wf.steps.length, 'step'))}${sweepCases > 0 ? ` · ${escapeHtml(plural(sweepCases, 'sweep case'))}` : ''}</span>` +
      (stores.length
        ? `<div class="quality-story-card__stores">${stores.map((s) => `<span class="quality-tag">${escapeHtml(s.label.replace(' (PostGIS)', ''))}</span>`).join('')}</div>`
        : '') +
      '</footer></article>'
    );
  };

  return (
    '<div class="quality-overview-board">' +
    '<section class="quality-arch-strip" aria-label="High-level system architecture">' +
    '<div class="quality-arch-box">' +
    `<div class="quality-arch-box__eyebrow">1. Data pipeline (${pipelineWfs.length})</div>` +
    '<p class="quality-arch-box__desc">Matches ATLAS, OSM &amp; GTFS and swaps PostGIS atomically.</p>' +
    `<div class="quality-wf-chips">${pipelineWfs.map(wfPill).join('')}</div>` +
    '</div>' +
    '<div class="quality-arch-arrow" aria-hidden="true"><i class="fas fa-arrow-right"></i><span>writes</span></div>' +
    '<div class="quality-arch-box quality-arch-box--stores">' +
    '<div class="quality-arch-box__eyebrow">2. Shared data stores &amp; contracts</div>' +
    '<p class="quality-arch-box__desc">Click any store to inspect writers, readers, and tables.</p>' +
    `<div class="quality-arch-stores">${archStoreChips}</div>` +
    '</div>' +
    '<div class="quality-arch-arrow" aria-hidden="true"><i class="fas fa-arrow-left"></i><span>reads</span></div>' +
    '<div class="quality-arch-box">' +
    `<div class="quality-arch-box__eyebrow">3. Review app (${uiWfs.length})</div>` +
    '<p class="quality-arch-box__desc">Serves maps, problems, routes, analytics, exports &amp; docs.</p>' +
    `<div class="quality-wf-chips">${uiWfs.map(wfPill).join('')}</div>` +
    '</div>' +
    '</section>' +
    filterBanner +
    (pipelineWfs.length
      ? '<section class="quality-overview-section" aria-labelledby="qualityOverviewPipeline">' +
        `<h3 class="quality-overview-section__title" id="qualityOverviewPipeline">Pipeline stories (${pipelineWfs.length})</h3>` +
        `<div class="quality-story-grid quality-story-grid--compact">${pipelineWfs.map((wf) => renderCard(wf, false)).join('')}</div>` +
        '</section>'
      : '') +
    (uiWfs.length
      ? '<section class="quality-overview-section" aria-labelledby="qualityOverviewJourneys">' +
        `<h3 class="quality-overview-section__title" id="qualityOverviewJourneys">User journeys (${uiWfs.length})</h3>` +
        `<div class="quality-story-grid">${uiWfs.map((wf) => renderCard(wf, true)).join('')}</div>` +
        '</section>'
      : '') +
    '</div>'
  );
}

/**
 * Sequential Full flow board for a single story:
 * Step 1 -> Step 2 -> Step 3 top-to-bottom, with synced screenshots, left-to-right chains,
 * and collapsible page-bootstrap details.
 */
export function flowSequentialBoardHtml(
  report: DataFlowReport,
  wf: DataFlowWorkflow,
  state: DataFlowState,
  ctx?: FlowSourceContext,
): string {
  if (!wf.steps.length) {
    return '<div class="quality-seq-board"><p class="quality-empty">No individual steps recorded for this story.</p></div>';
  }

  const stepsHtml = wf.steps
    .map((step, index) => {
      const chains = buildStepFlowChains(report, wf, step);
      const shotUrl = shotUrlFor(step.screenshot, ctx);
      const hasMore = index < wf.steps.length - 1;

      const thumbHtml = shotUrl
        ? `<button type="button" class="quality-shot__thumb quality-seq-step__thumb" data-flow-shot-zoom="${escapeHtml(shotUrl)}" data-flow-shot-caption="${escapeHtml(`${step.id}: ${step.label}`)}" title="Click to enlarge screenshot">` +
          `<img src="${escapeHtml(shotUrl)}" alt="${escapeHtml(`Browser view after ${step.label}`)}" loading="lazy">` +
          '<span class="quality-shot__zoom-hint"><i class="fas fa-search-plus" aria-hidden="true"></i></span>' +
          '</button>'
        : '';

      const primaryHtml = chains.primary.length
        ? `<ul class="quality-seq-rows">${chains.primary.map((c) => renderChainRow(c, state.selectedNode)).join('')}</ul>`
        : chains.uiNodes.length
          ? `<div class="quality-seq-client">${chains.uiNodes.map((n) => chipHtml(n, state.selectedNode)).join('')}<span class="quality-seq-client__note">Client-side UI interaction (no network calls)</span></div>`
          : '<p class="quality-empty">No backend calls observed in this step.</p>';

      const bootSummaryNames = chains.bootstrap
        .slice(0, 4)
        .map((c) => shortRouteName(c.entry.label))
        .join(', ');
      const bootOverflow = chains.bootstrap.length > 4 ? `, +${chains.bootstrap.length - 4}` : '';
      const bootHtml = chains.bootstrap.length
        ? '<details class="quality-seq-boot">' +
          `<summary>Page bootstrap (${escapeHtml(plural(chains.bootstrap.length, 'call'))}: <code>${escapeHtml(bootSummaryNames + bootOverflow)}</code>)</summary>` +
          `<ul class="quality-seq-rows quality-seq-rows--boot">${chains.bootstrap.map((c) => renderChainRow(c, state.selectedNode)).join('')}</ul>` +
          '</details>'
        : '';

      const connector = hasMore
        ? '<div class="quality-seq-connector" aria-hidden="true"><i class="fas fa-arrow-down"></i></div>'
        : '';

      return (
        '<li class="quality-seq-item">' +
        `<article class="quality-seq-step${shotUrl ? ' quality-seq-step--has-img' : ''}">` +
        '<header class="quality-seq-step__head">' +
        `<span class="quality-seq-step__num">${index + 1}</span>` +
        `<h4 class="quality-seq-step__title">${escapeHtml(step.label)}</h4>` +
        (step.page ? `<code class="quality-seq-step__page">${escapeHtml(step.page)}</code>` : '') +
        `<button type="button" class="c-link-button quality-seq-step__graph-btn" data-flow-step="${index}" title="Open this step in the interactive diagram">Step diagram <i class="fas fa-arrow-right" aria-hidden="true"></i></button>` +
        '</header>' +
        `<div class="quality-seq-step__body">${thumbHtml}<div class="quality-seq-step__flows">` +
        (step.summary ? `<p class="quality-seq-step__summary">${escapeHtml(step.summary)}</p>` : '') +
        primaryHtml +
        bootHtml +
        '</div></div>' +
        '</article>' +
        connector +
        '</li>'
      );
    })
    .join('');

  return (
    '<div class="quality-seq-board" id="qualityFlowTimeline">' +
    `<ol class="quality-seq-list">${stepsHtml}</ol>` +
    '</div>'
  );
}
