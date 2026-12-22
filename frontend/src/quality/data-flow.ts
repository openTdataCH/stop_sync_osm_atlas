/**
 * Interactive 5-column data flow map: deterministic left-to-right swimlane layout, Cytoscape elements/styles,
 * node impact analysis (writers vs readers), workflow explorer and details panel HTML builders.
 */
import type cytoscape from 'cytoscape';
import type { CodeMapFile, CodeMapModule, DataFlowEdge, DataFlowNode, DataFlowReport, DataFlowWorkflow } from '../../types/api';
import { escapeHtml } from '../shared/utils';
import { FONT, baseName, plural, shortName, type Point } from './code-map';

export type DataFlowColumn = DataFlowNode['column'];
export type DataFlowState = { selectedWorkflow: string | null; selectedNode: string | null };
export type FlowSourceContext = { sourceUrls?: Record<string, string>; codeMapFiles?: Record<string, CodeMapFile>; modules?: Record<string, CodeMapModule> };
export type DataFlowNodeImpact = { focus: string; upstreamNodes: Set<string>; downstreamNodes: Set<string>; writerEdges: Set<string>; readerEdges: Set<string>; allNodes: Set<string>; allEdges: Set<string> };
export type DataFlowLayoutResult = { nodes: DataFlowNode[]; edges: DataFlowEdge[]; positions: Record<string, Point>; hubs: Set<string> };
export type DataFlowElementDefinition =
  | { group: 'nodes'; classes: string; position: Point; locked?: boolean; selectable?: boolean; grabbable?: boolean; data: { id: string; kind: string; label: string; column: DataFlowColumn; accent?: string; fill?: string; nodeKind?: DataFlowNode['kind']; module?: string | null; isHub?: boolean; hits?: number } }
  | { group: 'edges'; classes: string; data: { id: string; source: string; target: string; kind: 'df-edge'; edgeKind: DataFlowEdge['kind']; label: string; color: string; count: number } };

export const DATA_FLOW_COLUMNS: ReadonlyArray<{ id: DataFlowColumn; title: string }> = [
  { id: 'trigger', title: 'Triggers / Workflows' },
  { id: 'ui_engine', title: 'UI & Engine Stages' },
  { id: 'contract', title: 'HTTP & Contracts' },
  { id: 'service', title: 'Backend Services' },
  { id: 'store', title: 'PostGIS & Files' },
];
export const COL_X_STEP = 280;
export const HEADER_Y = 0;
export const FIRST_ROW_Y = 88;
export const ROW_Y_STEP = 84;

const INK = '#111111';
const NAVY = '#174092';
const GREEN = '#4caf50';
const PURPLE = '#6b21a8';
const TEAL = '#0e93a8';
const HIDE_BTN = '<button type="button" class="quality-panel__close" data-hide-panel title="Hide the details panel" aria-label="Hide the details panel"><i class="fas fa-times" aria-hidden="true"></i></button>';

export const EDGE_KIND_META: Record<DataFlowEdge['kind'], { label: string; color: string }> = {
  ui_request: { label: 'UI / HTTP request', color: NAVY }, handler: { label: 'Route handler', color: '#2a78d6' },
  db_read: { label: 'DB read', color: TEAL }, db_write: { label: 'DB write', color: '#eb6834' },
  file_read: { label: 'File read', color: '#6c757d' }, file_write: { label: 'File write', color: '#c98500' },
  async_task: { label: 'Async task', color: '#d6558a' }, pipeline_contract: { label: 'Pipeline contract', color: PURPLE },
};
const NODE_ROLES: Record<DataFlowNode['kind'], string> = {
  workflow: 'Workflow trigger', ui_module: 'UI module', engine_stage: 'Engine / import stage',
  http_route: 'HTTP route', cli_contract: 'CLI / file contract', service: 'Backend service',
  table: 'PostGIS table', file: 'Runtime / data file', export: 'Export artifact',
};
const isStore = (k: DataFlowNode['kind']): boolean => k === 'table' || k === 'file' || k === 'export';
const isReadEdge = (k: DataFlowEdge['kind']): boolean => k === 'db_read' || k === 'file_read';
const wfTone = (s: DataFlowWorkflow['status']): string => (s === 'pass' ? 'good' : s === 'fail' ? 'bad' : 'muted');
const wfLabel = (s: DataFlowWorkflow['status']): string => (s === 'pass' ? 'Pass' : s === 'fail' ? 'Fail' : 'Traced');

function tint(hex: string, share: number): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : NAVY;
  const ch = (o: number): number => Math.round(parseInt(clean.slice(o, o + 2), 16) * share + 255 * (1 - share));
  return `#${[1, 3, 5].map((o) => ch(o).toString(16).padStart(2, '0')).join('')}`;
}

export function resolveCodeMapFileId(raw: string, files?: Record<string, CodeMapFile>): string | null {
  if (!files) return null;
  return files[raw] ? raw : files[`app:${raw}`] ? `app:${raw}` : files[`engine:${raw}`] ? `engine:${raw}` : null;
}

export function flowSourceHref(raw: string, sourceUrls?: Record<string, string>): string | null {
  if (!sourceUrls) return null;
  const repo = raw.startsWith('engine:') ? 'engine' : raw.startsWith('app:') ? 'app' : raw.startsWith('src/') ? 'engine' : 'app';
  const rel = raw.includes(':') ? raw.split(':').slice(1).join(':') : raw;
  return sourceUrls[repo] ? `${sourceUrls[repo]}${rel}` : null;
}

export function renderFlowFileLink(raw: string, ctx?: FlowSourceContext): string {
  const mapId = resolveCodeMapFileId(raw, ctx?.codeMapFiles);
  const href = flowSourceHref(raw, ctx?.sourceUrls);
  const main = mapId
    ? `<a href="#${escapeHtml(mapId)}" class="quality-link" data-select-file="${escapeHtml(mapId)}" title="Open in Code map">${escapeHtml(baseName(raw))}</a>`
    : `<code>${escapeHtml(baseName(raw))}</code>`;
  const gh = href
    ? ` <a href="${escapeHtml(href)}" class="quality-flow-ext" target="_blank" rel="noopener noreferrer" aria-label="View ${escapeHtml(raw)} on GitHub" title="View on GitHub"><i class="fas fa-external-link-alt" aria-hidden="true"></i></a>`
    : '';
  return `${main}${gh}<small><code>${escapeHtml(raw)}</code></small>`;
}

export function workflowsForNode(report: DataFlowReport, nodeId: string): DataFlowWorkflow[] {
  return report.workflows.filter((wf) => wf.nodes.includes(nodeId));
}

function walkGraph(seeds: string[], adj: Map<string, DataFlowEdge[]>, step: (e: DataFlowEdge) => string, stopId: string, destN: Set<string>, destE: Set<string>): void {
  const queue = [...seeds];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const edge of adj.get(cur) ?? []) {
      destE.add(edge.id);
      const next = step(edge);
      if (next !== stopId && !destN.has(next)) {
        destN.add(next);
        queue.push(next);
      }
    }
  }
}

/** Computes upstream writers and downstream readers for `nodeId` (separating store reads vs writes). */
export function computeNodeImpact(report: DataFlowReport, nodeId: string, workflowId: string | null = null): DataFlowNodeImpact {
  const wf = workflowId ? report.workflows.find((item) => item.id === workflowId) : null;
  const wfEdges = wf ? new Set(wf.edges) : null;
  const scoped = wfEdges ? report.edges.filter((e) => wfEdges.has(e.id)) : report.edges;
  const node = report.nodes.find((item) => item.id === nodeId);
  const upstreamNodes = new Set<string>();
  const downstreamNodes = new Set<string>();
  const writerEdges = new Set<string>();
  const readerEdges = new Set<string>();
  const inc = new Map<string, DataFlowEdge[]>();
  const out = new Map<string, DataFlowEdge[]>();
  scoped.forEach((e) => {
    inc.set(e.target, [...(inc.get(e.target) ?? []), e]);
    out.set(e.source, [...(out.get(e.source) ?? []), e]);
  });

  if (node && isStore(node.kind)) {
    const directWriters: string[] = [];
    const directReaders: string[] = [];
    for (const e of inc.get(nodeId) ?? []) {
      if (isReadEdge(e.kind)) {
        readerEdges.add(e.id);
        downstreamNodes.add(e.source);
        directReaders.push(e.source);
      } else {
        writerEdges.add(e.id);
        upstreamNodes.add(e.source);
        directWriters.push(e.source);
      }
    }
    for (const e of out.get(nodeId) ?? []) {
      readerEdges.add(e.id);
      downstreamNodes.add(e.target);
    }
    walkGraph(directWriters, inc, (e) => e.source, nodeId, upstreamNodes, writerEdges);
    walkGraph(directReaders, inc, (e) => e.source, nodeId, downstreamNodes, readerEdges);
  } else {
    walkGraph([nodeId], inc, (e) => e.source, nodeId, upstreamNodes, writerEdges);
    walkGraph([nodeId], out, (e) => e.target, nodeId, downstreamNodes, readerEdges);
  }
  return {
    focus: nodeId, upstreamNodes, downstreamNodes, writerEdges, readerEdges,
    allNodes: new Set([nodeId, ...upstreamNodes, ...downstreamNodes]),
    allEdges: new Set([...writerEdges, ...readerEdges]),
  };
}

function nodeAccent(node: DataFlowNode, colors: Record<string, string>): string {
  if (node.module && colors[node.module]) return colors[node.module]!;
  if (node.kind === 'workflow') return node.id.startsWith('trigger:P') ? GREEN : NAVY;
  const map: Partial<Record<DataFlowNode['kind'], string>> = {
    cli_contract: PURPLE, http_route: NAVY, table: TEAL, file: '#99631f', export: '#d6558a',
  };
  return map[node.kind] ?? NAVY;
}

function formatNodeLabel(node: DataFlowNode, isHub: boolean, wfCount: number): string {
  const title = node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label;
  const guard = node.guardrails?.[0];
  if (isHub && guard) return `${title}\nHub · ${guard}`;
  if (isHub) return `${title}\nShared hub · ${plural(wfCount, 'flow')}`;
  if (guard) return `${title}\n${guard}`;
  return (node.hits ?? 0) > 1 ? `${title}\n${node.hits} hits` : title;
}

/** Deterministic 5-column swimlane layout; isolates a single workflow when `workflowId` is set. */
export function layoutDataFlows(report: DataFlowReport, workflowId: string | null = null): DataFlowLayoutResult {
  const hubs = new Set(report.hubs);
  const activeWf = workflowId ? report.workflows.find((wf) => wf.id === workflowId) : null;
  const wfNodes = activeWf ? new Set(activeWf.nodes) : null;
  const wfEdges = activeWf ? new Set(activeWf.edges) : null;
  const nodes = wfNodes ? report.nodes.filter((n) => wfNodes.has(n.id)) : [...report.nodes];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = report.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target) && (!wfEdges || wfEdges.has(e.id)));
  const wfOrder = new Map(report.workflows.map((wf, i) => [`trigger:${wf.id}`, i]));
  const pipeNodes = new Set(report.workflows.filter((wf) => wf.group === 'pipeline').flatMap((wf) => wf.nodes));
  const positions: Record<string, Point> = {};

  DATA_FLOW_COLUMNS.forEach((col, colIndex) => {
    nodes
      .filter((n) => n.column === col.id)
      .sort((a, b) =>
        col.id === 'trigger'
          ? (wfOrder.get(a.id) ?? 999) - (wfOrder.get(b.id) ?? 999) || a.label.localeCompare(b.label)
          : (pipeNodes.has(a.id) ? 0 : 1) - (pipeNodes.has(b.id) ? 0 : 1) ||
            (hubs.has(a.id) ? 0 : 1) - (hubs.has(b.id) ? 0 : 1) ||
            (b.hits ?? 0) - (a.hits ?? 0) || a.label.localeCompare(b.label),
      )
      .forEach((node, row) => { positions[node.id] = { x: colIndex * COL_X_STEP, y: FIRST_ROW_Y + row * ROW_Y_STEP }; });
  });
  return { nodes, edges, positions, hubs };
}

export function dataFlowElements(report: DataFlowReport, colors: Record<string, string>, workflowId: string | null = null): DataFlowElementDefinition[] {
  const layout = layoutDataFlows(report, workflowId);
  const wfCounts = new Map<string, number>();
  report.workflows.forEach((wf) => wf.nodes.forEach((id) => wfCounts.set(id, (wfCounts.get(id) ?? 0) + 1)));
  const elements: DataFlowElementDefinition[] = DATA_FLOW_COLUMNS.map((col, idx) => ({
    group: 'nodes', classes: 'df-col-header', position: { x: idx * COL_X_STEP, y: HEADER_Y },
    locked: true, selectable: false, grabbable: false,
    data: { id: `df-col:${col.id}`, kind: 'df-col-header', label: col.title, column: col.id },
  }));
  layout.nodes.forEach((node) => {
    const isHub = layout.hubs.has(node.id);
    const accent = nodeAccent(node, colors);
    const shape = node.kind === 'table' ? 'df-shape-table' : node.kind === 'file' || node.kind === 'export' ? 'df-shape-file' : node.kind === 'cli_contract' ? 'df-shape-contract' : 'df-shape-card';
    elements.push({
      group: 'nodes', classes: `df-node ${shape}${isHub ? ' df-hub' : ''}`,
      position: layout.positions[node.id] ?? { x: 0, y: FIRST_ROW_Y },
      data: {
        id: node.id, kind: 'df-node', nodeKind: node.kind, column: node.column, module: node.module ?? null,
        label: formatNodeLabel(node, isHub, wfCounts.get(node.id) ?? 0), accent, fill: tint(accent, isHub ? 0.16 : 0.08), isHub, hits: node.hits ?? 0,
      },
    });
  });
  const lit = workflowId ? ' df-edge-lit' : '';
  layout.edges.forEach((e) => elements.push({
    group: 'edges', classes: `df-edge df-edge--${e.kind}${lit}`,
    data: { id: e.id, source: e.source, target: e.target, kind: 'df-edge', edgeKind: e.kind, label: e.label, color: EDGE_KIND_META[e.kind].color, count: e.count },
  }));
  return elements;
}

export const DATA_FLOW_STYLE: cytoscape.StylesheetJson = [
  { selector: 'node.df-col-header', style: { shape: 'round-rectangle', width: 204, height: 34, 'background-color': '#eef3fb', 'border-width': 1, 'border-color': '#ced4da', label: 'data(label)', color: NAVY, 'font-family': FONT, 'font-size': 12, 'font-weight': 700, 'text-valign': 'center', 'text-halign': 'center', events: 'no', 'z-index-compare': 'manual', 'z-index': 5 } },
  { selector: 'node.df-node', style: { shape: 'round-rectangle', width: 196, height: 54, padding: '6px', 'background-color': 'data(fill)', 'border-width': 2, 'border-color': 'data(accent)', label: 'data(label)', color: INK, 'font-family': FONT, 'font-size': 11, 'font-weight': 600, 'text-wrap': 'wrap', 'text-max-width': '176px', 'text-valign': 'center', 'text-halign': 'center', 'line-height': 1.25, 'underlay-color': 'data(accent)', 'underlay-opacity': 0, 'underlay-padding': 5, 'z-index-compare': 'manual', 'z-index': 10 } },
  { selector: 'node.df-shape-table', style: { shape: 'barrel', height: 58 } },
  { selector: 'node.df-shape-file', style: { shape: 'cut-rectangle' } },
  { selector: 'node.df-shape-contract', style: { shape: 'round-tag', width: 204 } },
  { selector: 'node.df-hub', style: { 'border-width': 3.5, 'underlay-opacity': 0.16, 'underlay-padding': 6, 'z-index': 15 } },
  { selector: 'node.df-node.hover', style: { 'underlay-opacity': 0.24, 'underlay-padding': 7 } },
  { selector: 'node.df-node:selected', style: { 'border-width': 4, 'underlay-opacity': 0.32, 'underlay-padding': 8, 'z-index': 30 } },
  { selector: 'node.df-upstream, node.df-downstream', style: { 'border-width': 3, 'z-index': 20 } },
  { selector: 'edge.df-edge', style: { 'curve-style': 'bezier', 'control-point-step-size': 28, width: 2, 'line-color': 'data(color)', 'target-arrow-color': 'data(color)', 'source-arrow-color': 'data(color)', 'target-arrow-shape': 'triangle', 'source-arrow-shape': 'none', 'arrow-scale': 0.85, 'line-opacity': 0.65, label: '', 'z-index-compare': 'manual', 'z-index': 4 } },
  { selector: 'edge.df-edge--db_read, edge.df-edge--file_read', style: { 'target-arrow-shape': 'none', 'source-arrow-shape': 'triangle' } },
  { selector: 'edge.df-edge--file_read, edge.df-edge--file_write', style: { 'line-style': 'dashed', 'line-dash-pattern': [6, 4] } },
  { selector: 'edge.df-edge--async_task', style: { 'line-style': 'dotted' } },
  { selector: 'edge.df-edge.df-edge-lit, edge.df-edge.hover, edge.df-edge:selected', style: { width: 2.8, 'line-opacity': 1, label: 'data(label)', 'font-family': FONT, 'font-size': 10, 'font-weight': 600, color: INK, 'text-rotation': 'none', 'text-background-color': '#ffffff', 'text-background-opacity': 0.96, 'text-background-padding': '2px', 'text-background-shape': 'roundrectangle', 'text-border-width': 1, 'text-border-color': '#e5e7eb', 'text-border-opacity': 1, 'z-index': 25 } },
  { selector: '.df-dim', style: { opacity: 0.18 } },
];

const nodeRowHtml = (id: string, label: string, aside: string): string =>
  `<li><div class="quality-rows__line"><button type="button" class="quality-link" data-flow-node="${escapeHtml(id)}">${escapeHtml(label)}</button><span>${escapeHtml(aside)}</span></div></li>`;
const wfChipHtml = (id: string, title = '', active = false): string =>
  `<button type="button" class="quality-wf-chip${active ? ' is-active' : ''}" data-flow-workflow="${escapeHtml(id)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(id)}</button>`;

function flowPanelHeader(eyebrow: string, showClear: boolean, backWf?: string | null): string {
  const left = backWf
    ? `<button type="button" class="c-link-button" data-flow-workflow="${escapeHtml(backWf)}"><i class="fas fa-arrow-left" aria-hidden="true"></i> ${escapeHtml(backWf)} trace</button>`
    : '<span class="c-eyebrow">Data flows</span>';
  return `<div class="quality-panel__header">${left}${HIDE_BTN}</div><div class="quality-panel__context"><p class="c-eyebrow">${eyebrow}</p>${showClear ? '<button type="button" class="c-link-button quality-panel__clear" data-flow-clear title="Back to all flows (Esc)">Clear</button>' : ''}</div>`;
}

/** Left sidebar HTML for Data Flows mode: Overview + Pipeline P1..P3 + User W1..W11 + Shared hubs. */
export function flowExplorerHtml(report: DataFlowReport, state: DataFlowState): string {
  const pipelineWfs = report.workflows.filter((wf) => wf.group === 'pipeline');
  const uiWfs = report.workflows.filter((wf) => wf.group === 'ui');
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const isOverview = !state.selectedWorkflow && !state.selectedNode;
  const wfBtn = (wf: DataFlowWorkflow): string => {
    const active = state.selectedWorkflow === wf.id;
    return `<li><button type="button" class="quality-flow-item${active ? ' is-active' : ''}" data-flow-workflow="${escapeHtml(wf.id)}" aria-pressed="${active}" title="${escapeHtml(wf.title)}"><span class="quality-flow-item__id">${escapeHtml(wf.id)}</span><span class="quality-flow-item__title">${escapeHtml(wf.title)}</span><span class="quality-flow-badge quality-flow-badge--${wfTone(wf.status)}" title="${wfLabel(wf.status)}">${wf.steps.length}s</span></button></li>`;
  };
  const hubItems = report.hubs.slice(0, 8).map((id) => {
    const n = nodeById.get(id);
    if (!n) return '';
    const active = state.selectedNode === id;
    return `<li><button type="button" class="quality-flow-item${active ? ' is-active' : ''}" data-flow-node="${escapeHtml(id)}" data-flow-scope="all" aria-pressed="${active}"><span class="quality-flow-item__title">${escapeHtml(n.label)}</span><span class="quality-explorer__count">${workflowsForNode(report, id).length}w</span></button></li>`;
  }).filter(Boolean).join('');

  return (
    `<div class="quality-explorer__head"><h3 class="quality-explorer__title">Data flows</h3><button type="button" class="c-link-button quality-explorer__reset" data-flow-clear${isOverview ? ' disabled' : ''}>Reset</button></div>` +
    `<button type="button" class="quality-flow-overview${isOverview ? ' is-active' : ''}" data-flow-workflow="" aria-pressed="${isOverview}"><i class="fas fa-project-diagram" aria-hidden="true"></i> All flows overview <span class="quality-explorer__count">${report.workflows.length}</span></button>` +
    '<div class="quality-flow-lists">' +
    (pipelineWfs.length ? `<h4 class="quality-flow-group-title">Pipeline paths (${pipelineWfs.length})</h4><ul class="quality-flow-list">${pipelineWfs.map(wfBtn).join('')}</ul>` : '') +
    (uiWfs.length ? `<h4 class="quality-flow-group-title">User workflows (${uiWfs.length})</h4><ul class="quality-flow-list">${uiWfs.map(wfBtn).join('')}</ul>` : '') +
    (hubItems ? `<h4 class="quality-flow-group-title">Shared data hubs</h4><ul class="quality-flow-list">${hubItems}</ul>` : '') +
    '</div>'
  );
}

export function flowOverviewPanelHtml(report: DataFlowReport): string {
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const hubsList = report.hubs.slice(0, 6).map((id) => {
    const n = nodeById.get(id);
    return n ? nodeRowHtml(id, n.label, plural(workflowsForNode(report, id).length, 'workflow')) : '';
  }).filter(Boolean).join('');
  return (
    flowPanelHeader('All flows overview', false) +
    '<h2 class="quality-panel__title">How to read data flows</h2><ul class="quality-steps">' +
    '<li><strong>5 left-to-right swimlanes</strong> trace runtime runs from triggers and UI/engine stages through HTTP routes &amp; contracts to services and PostGIS / JSON stores.</li>' +
    '<li><strong>Bold-bordered hubs</strong> mark shared stores and contracts crossed by multiple workflows.</li>' +
    '<li>Pick any <strong>workflow</strong> on the left to isolate its path and ordered step trace.</li>' +
    '<li>Click any <strong>node</strong> to highlight upstream writers, downstream readers, guardrails and source files.</li></ul>' +
    '<h3 class="quality-panel__subtitle">Traced summary</h3><dl class="quality-kv">' +
    `<div><dt>Workflows traced</dt><dd>${report.workflows.length}</dd></div>` +
    `<div><dt>Nodes / edges</dt><dd>${report.nodes.length} / ${report.edges.length}</dd></div>` +
    `<div><dt>Shared hubs</dt><dd>${report.hubs.length}</dd></div>` +
    `<div><dt>Unexercised routes</dt><dd>${report.blind_spots.unexercised_routes.length}</dd></div>` +
    `<div><dt>Unexercised tables</dt><dd>${report.blind_spots.unexercised_tables.length}</dd></div></dl>` +
    (hubsList ? `<h3 class="quality-panel__subtitle">Central data hubs</h3><ul class="quality-rows">${hubsList}</ul>` : '')
  );
}

export function workflowDetailPanelHtml(report: DataFlowReport, workflowId: string, ctx?: FlowSourceContext): string {
  const wf = report.workflows.find((item) => item.id === workflowId);
  if (!wf) return flowOverviewPanelHtml(report);
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const tone = wfTone(wf.status);
  const dur = typeof wf.duration_ms === 'number' ? ` · ${Math.round(wf.duration_ms).toLocaleString('en')} ms` : '';
  const stepsHtml = wf.steps.length
    ? `<ol class="quality-flow-steps">${wf.steps.map((step) => {
        const chips = step.nodes.map((nid) => {
          const n = nodeById.get(nid);
          return n && n.column !== 'trigger' ? `<button type="button" class="quality-wf-chip" data-flow-node="${escapeHtml(nid)}">${escapeHtml(n.label)}</button>` : '';
        }).filter(Boolean).join('');
        return `<li><div class="quality-flow-step__head"><code>${escapeHtml(step.id)}</code> <span>${escapeHtml(step.label)}</span></div>${chips ? `<div class="quality-flow-step__nodes">${chips}</div>` : ''}</li>`;
      }).join('')}</ol>`
    : '<p class="quality-empty">No individual steps recorded.</p>';
  const fileRows = (files: readonly string[]): string => `<ul class="quality-rows">${files.map((f) => `<li>${renderFlowFileLink(f, ctx)}</li>`).join('')}</ul>`;
  const filesHtml = wf.files.length
    ? fileRows(wf.files.slice(0, 8)) + (wf.files.length > 8 ? `<details class="quality-more"><summary>Show ${wf.files.length - 8} more files</summary>${fileRows(wf.files.slice(8))}</details>` : '')
    : '<p class="quality-empty">No source files recorded for this workflow.</p>';

  return (
    flowPanelHeader(wf.group === 'pipeline' ? 'Pipeline workflow' : 'User workflow', true) +
    `<h2 class="quality-panel__title">${escapeHtml(wf.id)}: ${escapeHtml(wf.title)}</h2>` +
    `<div class="quality-panel__meta"><span class="quality-pill quality-pill--${tone === 'muted' ? 'warn' : tone}">${wfLabel(wf.status)}</span>` +
    `<span class="quality-muted">${plural(wf.steps.length, 'step')} · ${plural(wf.nodes.length, 'node')}${dur}</span></div>` +
    `<h3 class="quality-panel__subtitle">Step-by-step trace</h3>${stepsHtml}` +
    `<h3 class="quality-panel__subtitle">Files exercised (${wf.files.length})</h3>${filesHtml}`
  );
}

export function nodeDetailPanelHtml(report: DataFlowReport, nodeId: string, ctx?: FlowSourceContext, activeWorkflowId: string | null = null): string {
  const node = report.nodes.find((item) => item.id === nodeId);
  if (!node) return flowOverviewPanelHtml(report);
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const workflows = workflowsForNode(report, nodeId);
  const scoped = activeWorkflowId ? report.edges.filter((e) => e.workflows.includes(activeWorkflowId)) : report.edges;
  const writers: string[] = [];
  const readers: string[] = [];
  const addPeer = (list: string[], peerId: string, e: DataFlowEdge): void => {
    list.push(nodeRowHtml(peerId, nodeById.get(peerId)?.label ?? peerId, `${e.label} (${e.count}×)`));
  };
  for (const e of scoped) {
    if (isStore(node.kind)) {
      if (e.target === nodeId) addPeer(isReadEdge(e.kind) ? readers : writers, e.source, e);
      else if (e.source === nodeId) addPeer(readers, e.target, e);
    } else if (e.target === nodeId) addPeer(writers, e.source, e);
    else if (e.source === nodeId) addPeer(isReadEdge(e.kind) ? writers : readers, e.target, e);
  }
  const modLink = node.module
    ? `<button type="button" class="quality-link" data-select-module="${escapeHtml(node.module)}">${escapeHtml(shortName(node.module))}</button>`
    : '<span class="quality-muted">Cross-cutting / external</span>';
  const guardrails = node.guardrails ?? [];
  const queries = node.queries ?? [];
  const files = node.files ?? [];
  const renderPeers = (rows: readonly string[]): string => (rows.length ? `<ul class="quality-rows">${rows.join('')}</ul>` : '<p class="quality-empty">None observed.</p>');

  return (
    flowPanelHeader(NODE_ROLES[node.kind] ?? node.kind, true, activeWorkflowId) +
    `<h2 class="quality-panel__title">${escapeHtml(node.label)}</h2>` +
    `<div class="quality-panel__meta">${report.hubs.includes(nodeId) ? '<span class="quality-pill quality-pill--good">Shared hub</span>' : ''}` +
    `<span>Module: ${modLink}</span><span class="quality-muted">· ${plural(node.hits ?? 0, 'hit')}</span></div>` +
    (guardrails.length ? `<h3 class="quality-panel__subtitle">Guardrails</h3><div class="quality-guardrails">${guardrails.map((g) => `<span class="quality-guardrail-badge"><i class="fas fa-shield-alt" aria-hidden="true"></i> ${escapeHtml(g)}</span>`).join('')}</div>` : '') +
    `<h3 class="quality-panel__subtitle">Workflows passing through (${workflows.length})</h3>` +
    (workflows.length ? `<div class="quality-wf-chips">${workflows.map((wf) => wfChipHtml(wf.id, wf.title, activeWorkflowId === wf.id)).join('')}</div>` : '<p class="quality-empty">No workflow recorded.</p>') +
    `<h3 class="quality-panel__subtitle">${isStore(node.kind) ? 'Writers (upstream)' : 'Upstream inputs'} (${writers.length})</h3>${renderPeers(writers)}` +
    `<h3 class="quality-panel__subtitle">${isStore(node.kind) ? 'Readers (downstream)' : 'Downstream outputs'} (${readers.length})</h3>${renderPeers(readers)}` +
    (queries.length ? `<h3 class="quality-panel__subtitle">Observed SQL operations</h3><div class="quality-wf-chips">${queries.map((q) => `<span class="quality-tag"><code>${escapeHtml(q)}</code></span>`).join('')}</div>` : '') +
    (files.length ? `<h3 class="quality-panel__subtitle">Source files (${files.length})</h3><ul class="quality-rows">${files.map((f) => `<li>${renderFlowFileLink(f, ctx)}</li>`).join('')}</ul>` : '')
  );
}

export function edgeDetailPanelHtml(report: DataFlowReport, edgeId: string): string {
  const edge = report.edges.find((item) => item.id === edgeId);
  if (!edge) return flowOverviewPanelHtml(report);
  const nodeById = new Map(report.nodes.map((n) => [n.id, n]));
  const src = nodeById.get(edge.source)?.label ?? edge.source;
  const dst = nodeById.get(edge.target)?.label ?? edge.target;
  return (
    flowPanelHeader(EDGE_KIND_META[edge.kind].label, true) +
    `<h2 class="quality-panel__title">${escapeHtml(src)} → ${escapeHtml(dst)}</h2>` +
    `<p class="quality-muted">Operation: <code>${escapeHtml(edge.label)}</code> · ${plural(edge.count, 'event')}</p>` +
    `<h3 class="quality-panel__subtitle">Endpoints</h3><ul class="quality-rows">${nodeRowHtml(edge.source, src, 'Source')}${nodeRowHtml(edge.target, dst, 'Target')}</ul>` +
    `<h3 class="quality-panel__subtitle">Workflows (${edge.workflows.length})</h3><div class="quality-wf-chips">${edge.workflows.map((id) => wfChipHtml(id)).join('')}</div>`
  );
}

export function flowTooltipHtml(report: DataFlowReport, data: { id?: string; kind?: string }): string {
  if (data.kind === 'df-node' && data.id) {
    const n = report.nodes.find((item) => item.id === data.id);
    if (!n) return '';
    const guard = n.guardrails?.length ? `<br>Guardrails: ${escapeHtml(n.guardrails.join(', '))}` : '';
    return `<strong>${escapeHtml(n.label)}</strong><span>${escapeHtml(NODE_ROLES[n.kind] ?? n.kind)} · ${plural(workflowsForNode(report, n.id).length, 'workflow')} · ${plural(n.hits ?? 0, 'hit')}${guard}</span>`;
  }
  if (data.kind === 'df-edge' && data.id) {
    const e = report.edges.find((item) => item.id === data.id);
    return e ? `<strong>${escapeHtml(EDGE_KIND_META[e.kind].label)}</strong><span>${escapeHtml(e.label)} · ${plural(e.count, 'event')} · ${escapeHtml(e.workflows.join(', '))}</span>` : '';
  }
  return '';
}

export function flowLegendHtml(): string {
  const keys: DataFlowEdge['kind'][] = ['ui_request', 'handler', 'db_read', 'db_write', 'file_write', 'pipeline_contract', 'async_task'];
  return (
    '<li><span class="quality-flow-key quality-flow-key--card" aria-hidden="true"></span>Service / UI</li>' +
    '<li><span class="quality-flow-key quality-flow-key--table" aria-hidden="true"></span>PostGIS table</li>' +
    '<li><span class="quality-flow-key quality-flow-key--file" aria-hidden="true"></span>File / contract</li>' +
    '<li><span class="quality-flow-key quality-flow-key--hub" aria-hidden="true"></span>Shared hub</li>' +
    '<li class="quality-legend__rule" aria-hidden="true"></li>' +
    keys.map((k) => `<li><span class="quality-flow-line quality-flow-line--${k}" aria-hidden="true"></span>${EDGE_KIND_META[k].label}</li>`).join('')
  );
}

export function flowEmptyStateHtml(): string {
  return (
    '<div class="quality-flow-empty__card"><i class="fas fa-project-diagram" aria-hidden="true"></i>' +
    '<h3>No runtime data flows in this evidence bundle</h3>' +
    '<p>Data flows are generated automatically from the Playwright E2E and pipeline workflow run. ' +
    'Local <code>quality.py map</code> builds include the static Code map only.</p>' +
    '<button type="button" class="quality-button" data-view-mode="code"><i class="fas fa-sitemap" aria-hidden="true"></i> Open Code map</button></div>'
  );
}
