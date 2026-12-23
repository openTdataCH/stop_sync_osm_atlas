import type cytoscape from 'cytoscape';
import type {
  CodeMap,
  DataFlowReport,
  QualityApiResponse,
  WorkflowCoverageReport,
} from '../../frontend/types/api';
import { init, type QualityDashboardHandle } from '../../frontend/src/quality/dashboard';
import {
  COL_X_STEP,
  DATA_FLOW_COLUMNS,
  HEADER_Y,
  ROW_Y_STEP,
  computeNodeImpact,
  dataFlowElements,
  edgeDetailPanelHtml,
  flowEmptyStateHtml,
  flowExplorerHtml,
  flowLegendHtml,
  flowSourceHref,
  flowTooltipHtml,
  layoutDataFlows,
  nodeDetailPanelHtml,
  resolveCodeMapFileId,
  workflowDetailPanelHtml,
  type DataFlowElementDefinition,
} from '../../frontend/src/quality/data-flow';
import {
  buildStepFlowChains,
  flowOverviewBoardHtml,
  flowSequentialBoardHtml,
} from '../../frontend/src/quality/data-flow-boards';
import {
  filterCoverageFiles,
  workflowBlindSpotsHtml,
  workflowCoverageHtml,
} from '../../frontend/src/quality/workflow-coverage';

function sampleCodeMap(): CodeMap {
  return {
    schema_version: 1,
    modules: [
      { id: 'app.query-api', repository: 'app', title: 'Query API', dependencies: [] },
      { id: 'app.snapshot-publication', repository: 'app', title: 'Publication', dependencies: ['app.query-api'] },
      { id: 'app.review-ui', repository: 'app', title: 'Review UI', dependencies: ['app.query-api'] },
      { id: 'engine.core-matching', repository: 'engine', title: 'Core matching', dependencies: [] },
    ],
    files: [
      { id: 'app:backend/blueprints/stops.py', module: 'app.query-api', lines: 320, symbols: 4 },
      { id: 'app:backend/importing/publication.py', module: 'app.snapshot-publication', lines: 240, symbols: 3 },
      { id: 'app:frontend/src/pages/main.ts', module: 'app.review-ui', lines: 180, symbols: 2 },
      { id: 'engine:src/core.py', module: 'engine.core-matching', lines: 500, symbols: 5 },
    ],
    links: [],
  };
}

function sampleDataFlows(): DataFlowReport {
  return {
    schema_version: 1,
    generated_at: '2026-12-22T12:00:00+00:00',
    hubs: ['table:stops_matched', 'contract:result-bundle-v1'],
    blind_spots: {
      unexercised_routes: ['GET /api/legacy'],
      unexercised_tables: ['unused_audit_log'],
      unexercised_files: ['backend/unused.py'],
    },
    nodes: [
      { id: 'trigger:P1', label: 'P1: Engine match & import', column: 'trigger', kind: 'workflow', hits: 1 },
      { id: 'trigger:W1', label: 'W1: Main map explore', column: 'trigger', kind: 'workflow', hits: 1 },
      {
        id: 'import:publish.swap',
        label: 'Publish: swap',
        column: 'ui_engine',
        kind: 'engine_stage',
        module: 'app.snapshot-publication',
        guardrails: ['3s lock timeout', 'atomic schema swap'],
        hits: 2,
      },
      {
        id: 'ui:pages/main',
        label: 'Main Map UI',
        column: 'ui_engine',
        kind: 'ui_module',
        module: 'app.review-ui',
        files: ['frontend/src/pages/main.ts'],
        hits: 3,
      },
      {
        id: 'contract:result-bundle-v1',
        label: 'Result Bundle v1',
        column: 'contract',
        kind: 'cli_contract',
        guardrails: ['SHA-256 manifest'],
        hits: 2,
      },
      {
        id: 'http:GET /api/data',
        label: 'GET /api/data',
        column: 'contract',
        kind: 'http_route',
        guardrails: ['PostGIS GIST bbox'],
        hits: 5,
      },
      {
        id: 'svc:backend/importing/publication.py',
        label: 'publication.py',
        column: 'service',
        kind: 'service',
        module: 'app.snapshot-publication',
        files: ['backend/importing/publication.py'],
        hits: 2,
      },
      {
        id: 'svc:backend/blueprints/stops.py',
        label: 'stops.py',
        column: 'service',
        kind: 'service',
        module: 'app.query-api',
        files: ['backend/blueprints/stops.py'],
        hits: 5,
      },
      {
        id: 'table:stops_matched',
        label: 'Stops (PostGIS)',
        column: 'store',
        kind: 'table',
        module: 'app.query-api',
        tables: ['atlas_stops', 'osm_nodes', 'stops_matched'],
        queries: ['INSERT', 'SELECT'],
        hits: 7,
      },
      {
        id: 'file:data/stats.json',
        label: 'data/stats.json',
        column: 'store',
        kind: 'file',
        hits: 1,
      },
    ],
    edges: [
      { id: 'e1', source: 'trigger:P1', target: 'import:publish.swap', label: 'runs', kind: 'pipeline_contract', workflows: ['P1'], count: 1 },
      { id: 'e2', source: 'contract:result-bundle-v1', target: 'import:publish.swap', label: 'reads bundle', kind: 'pipeline_contract', workflows: ['P1'], count: 1 },
      { id: 'e3', source: 'import:publish.swap', target: 'svc:backend/importing/publication.py', label: 'executes', kind: 'pipeline_contract', workflows: ['P1'], count: 1 },
      { id: 'e4', source: 'svc:backend/importing/publication.py', target: 'table:stops_matched', label: 'INSERT', kind: 'db_write', workflows: ['P1'], count: 1 },
      { id: 'e5', source: 'svc:backend/importing/publication.py', target: 'file:data/stats.json', label: 'write', kind: 'file_write', workflows: ['P1'], count: 1 },
      { id: 'e6', source: 'trigger:W1', target: 'ui:pages/main', label: 'opens', kind: 'ui_request', workflows: ['W1'], count: 1 },
      { id: 'e7', source: 'ui:pages/main', target: 'http:GET /api/data', label: 'GET', kind: 'ui_request', workflows: ['W1'], count: 4 },
      { id: 'e8', source: 'http:GET /api/data', target: 'svc:backend/blueprints/stops.py', label: 'get_data', kind: 'handler', workflows: ['W1'], count: 4 },
      { id: 'e9', source: 'svc:backend/blueprints/stops.py', target: 'table:stops_matched', label: 'SELECT', kind: 'db_read', workflows: ['W1'], count: 4 },
    ],
    sweeps: [
      {
        id: 'SWEEP_TOPOLOGY',
        title: 'Multi-topology sweep',
        summary: 'Verifies 4 random stops across topologies.',
        backs_workflow: 'W1',
        cases_checked: 4,
        status: 'pass',
      },
    ],
    workflows: [
      {
        id: 'P1',
        title: 'Match & publish a dataset',
        summary: 'Runs engine matching and swaps PostGIS tables atomically.',
        invariants: ['Zero partial publish on validation failure'],
        group: 'pipeline',
        status: 'pass',
        duration_ms: 1420,
        nodes: [
          'trigger:P1',
          'contract:result-bundle-v1',
          'import:publish.swap',
          'svc:backend/importing/publication.py',
          'table:stops_matched',
          'file:data/stats.json',
        ],
        edges: ['e1', 'e2', 'e3', 'e4', 'e5'],
        files: ['backend/importing/publication.py', 'src/core.py'],
        steps: [
          {
            id: 'P1.1',
            label: 'Validate & swap snapshot',
            summary: 'Checks schema v1 and swaps PostGIS atomically.',
            nodes: ['import:publish.swap', 'svc:backend/importing/publication.py', 'table:stops_matched'],
            edges: ['e3', 'e4'],
          },
          {
            id: 'P1.2',
            label: 'Export stats.json',
            summary: 'Writes fresh dataset summary metrics.',
            nodes: ['svc:backend/importing/publication.py', 'file:data/stats.json'],
            edges: ['e5'],
          },
        ],
      },
      {
        id: 'W1',
        title: 'Main map explore & filters',
        summary: 'Loads viewport stops and verifies filter synchronization.',
        invariants: ['URL query params match active filter chips'],
        group: 'ui',
        status: 'pass',
        duration_ms: 810,
        nodes: ['trigger:W1', 'ui:pages/main', 'http:GET /api/data', 'svc:backend/blueprints/stops.py', 'table:stops_matched'],
        edges: ['e6', 'e7', 'e8', 'e9'],
        files: ['frontend/src/pages/main.ts', 'backend/blueprints/stops.py'],
        steps: [
          {
            id: 'W1.1',
            label: 'Load viewport stops',
            summary: 'Fetches stops in the current map bbox.',
            screenshot: 'W1.1.jpg',
            page: '/',
            nodes: ['ui:pages/main', 'http:GET /api/data', 'svc:backend/blueprints/stops.py', 'table:stops_matched'],
            edges: ['e7', 'e8', 'e9'],
          },
        ],
      },
    ],
  };
}

function sampleWorkflowCoverage(): WorkflowCoverageReport {
  return {
    schema_version: 1,
    generated_at: '2026-12-22T12:00:00+00:00',
    summary: {
      Q1_verified_core: 1,
      Q2_under_guarded_live: 1,
      Q3_defensive_guard: 1,
      Q4_dead_or_unexercised: 1,
    },
    files: [
      {
        file: 'backend/blueprints/stops.py',
        module: 'app.query-api',
        quadrant: 'Q1_verified_core',
        e2e_lines_hit: 90,
        unit_lines_hit: 95,
        total_lines: 100,
        e2e_pct: 90,
        unit_pct: 95,
        workflows: ['W1'],
      },
      {
        file: 'frontend/src/pages/main.ts',
        module: 'app.review-ui',
        quadrant: 'Q2_under_guarded_live',
        e2e_lines_hit: 60,
        unit_lines_hit: 0,
        total_lines: 80,
        e2e_pct: 75,
        unit_pct: 0,
        workflows: ['W1'],
      },
      {
        file: 'backend/importing/publication.py',
        module: 'app.snapshot-publication',
        quadrant: 'Q3_defensive_guard',
        e2e_lines_hit: 0,
        unit_lines_hit: 40,
        total_lines: 50,
        e2e_pct: 0,
        unit_pct: 80,
        workflows: ['P1'],
      },
      {
        file: 'backend/legacy_dead.py',
        module: 'app.query-api',
        quadrant: 'Q4_dead_or_unexercised',
        e2e_lines_hit: 0,
        unit_lines_hit: 0,
        total_lines: 35,
        e2e_pct: 0,
        unit_pct: 0,
        workflows: [],
      },
    ],
  };
}

describe('data-flow.ts', () => {
  test('lays out all 5 columns strictly left-to-right with locked column headers and distinct shapes', () => {
    const report = sampleDataFlows();
    const layout = layoutDataFlows(report);
    const colIndex = new Map(DATA_FLOW_COLUMNS.map((c, idx) => [c.id, idx]));

    report.nodes.forEach((node) => {
      const pos = layout.positions[node.id];
      expect(pos).toBeDefined();
      expect(pos!.x).toBe(colIndex.get(node.column)! * COL_X_STEP);
      expect(pos!.y).toBeGreaterThan(HEADER_Y);
    });

    // Store column nodes stack cleanly without overlapping vertically.
    expect(Math.abs(layout.positions['table:stops_matched']!.y - layout.positions['file:data/stats.json']!.y)).toBe(ROW_Y_STEP);

    const els = dataFlowElements(report, { 'app.query-api': '#2a78d6' });
    const headers = els.filter((el) => el.group === 'nodes' && el.classes === 'df-col-header');
    expect(headers).toHaveLength(5);
    headers.forEach((h, i) => {
      if (h.group === 'nodes') {
        expect(h.locked).toBe(true);
        expect(h.selectable).toBe(false);
        expect(h.position).toEqual({ x: i * COL_X_STEP, y: HEADER_Y });
      }
    });

    const byId = Object.fromEntries(els.map((el) => [el.data.id, el]));
    expect(byId['table:stops_matched']!.classes).toContain('df-shape-table');
    expect(byId['table:stops_matched']!.classes).toContain('df-hub');
    expect(byId['file:data/stats.json']!.classes).toContain('df-shape-file');
    expect(byId['contract:result-bundle-v1']!.classes).toContain('df-shape-contract');
    expect(byId['contract:result-bundle-v1']!.classes).toContain('df-hub');
    expect(byId['svc:backend/blueprints/stops.py']!.classes).toContain('df-shape-card');
  });

  test('isolates a single workflow path, hides story counts inside a single story, and lights edges', () => {
    const report = sampleDataFlows();
    // Make file:data/stats.json a hub appearing in both workflows without guardrails.
    report.hubs.push('file:data/stats.json');
    report.workflows[1]!.nodes.push('file:data/stats.json');

    const overviewEls = dataFlowElements(report, {}, null);
    const overviewStats = overviewEls.find((el) => el.data.id === 'file:data/stats.json');
    expect(overviewStats?.data.label).toContain('2 stories');

    const els = dataFlowElements(report, {}, 'P1');
    const nodes = els.filter((el) => el.group === 'nodes' && el.data.kind === 'df-node');
    const nodeIds = nodes.map((el) => el.data.id);
    const edges = els.filter((el) => el.group === 'edges');

    expect(nodeIds).toContain('trigger:P1');
    expect(nodeIds).toContain('table:stops_matched');
    expect(nodeIds).not.toContain('trigger:W1');
    expect(nodeIds).not.toContain('ui:pages/main');
    expect(nodes.every((n) => !/\bstor(?:y|ies)\b/i.test(n.data.label))).toBe(true);
    expect(edges).toHaveLength(5);
    expect(edges.every((e) => e.classes.includes('df-edge-lit'))).toBe(true);
  });

  test('renders clean Overview board and Sequential Full flow with collapsible page bootstrap', () => {
    const report = sampleDataFlows();
    report.nodes.push({
      id: 'http:GET /api/atlas_operators',
      label: 'GET /api/atlas_operators',
      column: 'contract',
      kind: 'http_route',
      hits: 1,
    });
    report.edges.push({
      id: 'e10',
      source: 'http:GET /api/atlas_operators',
      target: 'svc:backend/blueprints/stops.py',
      label: 'atlas_operators',
      kind: 'handler',
      workflows: ['W1'],
      count: 1,
    });
    report.workflows[1]!.nodes.push('http:GET /api/atlas_operators');
    report.workflows[1]!.edges.push('e10');
    report.workflows[1]!.steps[0]!.nodes.push('http:GET /api/atlas_operators');
    report.workflows[1]!.steps[0]!.edges.push('e10');

    const chains = buildStepFlowChains(report, report.workflows[1]!, report.workflows[1]!.steps[0]!);
    expect(chains.primary.map((c) => c.entry.id)).toEqual(['http:GET /api/data']);
    expect(chains.bootstrap.map((c) => c.entry.id)).toEqual(['http:GET /api/atlas_operators']);

    const overviewHtml = flowOverviewBoardHtml(report, {
      selectedWorkflow: null,
      selectedNode: 'table:stops_matched',
      selectedStep: 0,
      displayMode: 'full',
      playing: false,
    });
    expect(overviewHtml).toContain('1. Data pipeline');
    expect(overviewHtml).toContain('2. Shared data stores');
    expect(overviewHtml).toContain('3. Review app');
    expect(overviewHtml).toContain('Highlighting <strong>2</strong> of 2 stories');
    expect(overviewHtml).toContain('/api/quality/shot/W1.1.jpg');

    const seqHtml = flowSequentialBoardHtml(report, report.workflows[1]!, {
      selectedWorkflow: 'W1',
      selectedNode: 'http:GET /api/data',
      selectedStep: 0,
      displayMode: 'full',
      playing: false,
    });
    expect(seqHtml).toContain('id="qualityFlowTimeline"');
    expect(seqHtml).toContain('GET /api/data');
    expect(seqHtml).toContain('Page bootstrap (1 call');
    expect(seqHtml).toContain('is-selected');
    expect(seqHtml).toContain('/api/quality/shot/W1.1.jpg');
  });

  test('computes store impact separating upstream writers from downstream readers', () => {
    const report = sampleDataFlows();
    const impact = computeNodeImpact(report, 'table:stops_matched');

    expect(impact.upstreamNodes.has('svc:backend/importing/publication.py')).toBe(true);
    expect(impact.upstreamNodes.has('import:publish.swap')).toBe(true);
    expect(impact.upstreamNodes.has('trigger:P1')).toBe(true);
    expect(impact.writerEdges.has('e4')).toBe(true);

    expect(impact.downstreamNodes.has('svc:backend/blueprints/stops.py')).toBe(true);
    expect(impact.downstreamNodes.has('http:GET /api/data')).toBe(true);
    expect(impact.downstreamNodes.has('ui:pages/main')).toBe(true);
    expect(impact.downstreamNodes.has('trigger:W1')).toBe(true);
    expect(impact.readerEdges.has('e9')).toBe(true);
  });

  test('escapes untrusted text, resolves Code Map file IDs & GitHub URLs, and renders empty state', () => {
    const report = sampleDataFlows();
    report.nodes[0]!.label = '<img src=x onerror=alert(1)> & "test"';
    report.nodes[2]!.guardrails = ['<script>bad()</script>'];
    const filesMap = Object.fromEntries(sampleCodeMap().files.map((f) => [f.id, f]));
    const ctx = {
      codeMapFiles: filesMap,
      sourceUrls: { app: 'https://github.com/org/app/blob/sha/', engine: 'https://github.com/org/engine/blob/eng/' },
    };

    expect(resolveCodeMapFileId('backend/blueprints/stops.py', filesMap)).toBe('app:backend/blueprints/stops.py');
    expect(resolveCodeMapFileId('src/core.py', filesMap)).toBe('engine:src/core.py');
    expect(flowSourceHref('src/core.py', ctx.sourceUrls)).toBe('https://github.com/org/engine/blob/eng/src/core.py');

    const triggerHtml = nodeDetailPanelHtml(report, 'trigger:P1', ctx);
    expect(triggerHtml).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;test&quot;');
    expect(triggerHtml).not.toContain('<img');

    const swapHtml = nodeDetailPanelHtml(report, 'import:publish.swap', ctx);
    expect(swapHtml).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(swapHtml).not.toContain('<script>');

    const tableHtml = nodeDetailPanelHtml(report, 'table:stops_matched', ctx);
    expect(tableHtml).toContain('Shared hub');
    expect(tableHtml).toContain('Underlying PostGIS tables (3)');
    expect(tableHtml).toContain('atlas_stops');
    expect(tableHtml).toContain('Writers (upstream)');
    expect(tableHtml).toContain('Readers (downstream)');
    expect(tableHtml).toContain('INSERT');
    expect(tableHtml).toContain('SELECT');

    const wfHtml = workflowDetailPanelHtml(report, 'P1', ctx);
    expect(wfHtml).toContain('Validate &amp; swap snapshot');
    expect(wfHtml).toContain('Zero partial publish on validation failure');
    expect(wfHtml).toContain('data-select-file="app:backend/importing/publication.py"');
    expect(wfHtml).toContain('https://github.com/org/engine/blob/eng/src/core.py');

    expect(edgeDetailPanelHtml(report, 'e4')).toContain('publication.py');
    expect(
      flowExplorerHtml(report, {
        selectedWorkflow: 'P1',
        selectedNode: null,
        selectedStep: 0,
        displayMode: 'step',
        playing: false,
      }),
    ).toContain('Pipeline (1)');
    expect(flowTooltipHtml(report, { id: 'table:stops_matched', kind: 'df-node' })).toContain('PostGIS store');
    expect(flowLegendHtml()).toContain('Shared hub');
    expect(flowEmptyStateHtml()).toContain('No runtime data flows');
  });
});

describe('workflow-coverage.ts', () => {
  test('renders 4-quadrant summary counts, prioritizes Q4 & Q2 first, and filters accurately', () => {
    const cov = sampleWorkflowCoverage();
    const allSorted = filterCoverageFiles(cov.files, { quadrant: 'all', query: '', module: '' });
    expect(allSorted.map((f) => f.quadrant)).toEqual([
      'Q4_dead_or_unexercised',
      'Q2_under_guarded_live',
      'Q3_defensive_guard',
      'Q1_verified_core',
    ]);

    const priorityOnly = filterCoverageFiles(cov.files, { quadrant: 'priority', query: '', module: '' });
    expect(priorityOnly.map((f) => f.file)).toEqual(['backend/legacy_dead.py', 'frontend/src/pages/main.ts']);

    const byWorkflow = filterCoverageFiles(cov.files, { quadrant: 'all', query: 'W1', module: '' });
    expect(byWorkflow.map((f) => f.file)).toEqual(['frontend/src/pages/main.ts', 'backend/blueprints/stops.py']);

    const byModule = filterCoverageFiles(cov.files, { quadrant: 'all', query: '', module: 'app.snapshot-publication' });
    expect(byModule.map((f) => f.file)).toEqual(['backend/importing/publication.py']);

    const html = workflowCoverageHtml(cov, { quadrant: 'all', query: '', module: '' });
    expect(html).toContain('Verified core');
    expect(html).toContain('Under-guarded live');
    expect(html).toContain('Defensive guard');
    expect(html).toContain('Dead / unexercised');
    expect(html).toContain('data-flow-workflow="W1"');
  });

  test('renders workflow blind spots cards and clean clear-state list', () => {
    const html = workflowBlindSpotsHtml(sampleDataFlows().blind_spots);
    expect(html).toContain('Unexercised routes');
    expect(html).toContain('GET /api/legacy');
    expect(html).toContain('Unexercised database tables');
    expect(html).toContain('unused_audit_log');

    const cleanHtml = workflowBlindSpotsHtml({
      unexercised_routes: [],
      unexercised_tables: [],
      unexercised_files: [],
    });
    expect(cleanHtml).toContain('quality-clear');
    expect(cleanHtml).toContain('none.');
  });
});

describe('QualityDashboard Data Flows & 4-Quadrant page integration', () => {
  function fullPageHtml(): string {
    return `
      <div id="qualityDashboard" data-api-url="/api/quality">
        <div id="qualityUnavailable" hidden><p id="qualityUnavailableText"></p></div>
        <div id="qualityContent" hidden>
          <span id="qualityRunEyebrow"></span><h2 id="qualityRunTitle"></h2>
          <p id="qualityWarning" hidden></p><p id="qualityOutdated" hidden><span id="qualityOutdatedText"></span></p>
          <span id="qualityRunStatus"></span><dl id="qualitySummary"></dl><div id="qualityFigures"></div>
          <section id="qualityMapSection">
            <h2 id="qualityMapTitle">Code map</h2>
            <div class="quality-workspace">
              <div id="qualityViewMode">
                <button type="button" data-view-mode="flows" aria-pressed="false">Data flows</button>
                <button type="button" data-view-mode="code" aria-pressed="true">Code map</button>
              </div>
              <div id="qualityCodeControls">
                <button data-level="modules"></button><button data-level="files"></button><button data-level="symbols"></button>
                <div id="qualityColorBy"><button data-color-by="module"></button><button data-color-by="coverage"></button><button data-color-by="repository"></button></div>
              </div>
              <button id="qualityPanelToggle" aria-pressed="true"></button>
              <button id="qualityFullscreen" aria-pressed="false"><i class="fas fa-expand"></i><span class="quality-tool__text">Expand</span></button>
              <aside id="qualityExplorer">
                <div id="qualityCodeExplorer">
                  <input type="search" id="qualitySearch"><ul id="qualitySearchResults" hidden></ul>
                  <input type="checkbox" id="qualityEdgesToggle" checked><input type="checkbox" id="qualityLabelsToggle" checked>
                  <span id="qualityExplorerUnit"></span><button id="qualityExplorerReset" data-reset></button><ul id="qualityExplorerModules"></ul>
                </div>
                <div id="qualityFlowExplorer" hidden></div>
              </aside>
              <div class="quality-map-stage">
                <div id="qualityFlowStageHeader" hidden></div>
                <div id="qualityFlowShotBar" hidden></div>
                <div id="qualityFlowBoard" hidden></div>
                <div class="quality-map-canvas-wrap">
                  <div id="qualityMap"></div><div id="qualityFlowEmpty" hidden></div>
                  <span id="qualityBreadcrumb"></span><div id="qualityTooltip" hidden></div><div id="qualityZoomHint"></div>
                  <button id="qualityFit"></button>
                </div>
              </div>
              <dialog id="qualityShotDialog"><span id="qualityShotDialogCaption"></span><img id="qualityShotDialogImg" src="" alt=""></dialog>
              <aside id="qualityPanel"></aside><ul id="qualityLegend"></ul>
            </div>
          </section>
          <section id="qualityWorkflowCoverageSection" hidden>
            <h2 id="qualityWorkflowCoverageTitle">Workflow coverage matrix</h2>
            <div id="qualityWorkflowCoverage"></div>
            <div id="qualityFlowBlindSpots"></div>
          </section>
          <div id="qualityCleanup"></div><div id="qualityFindings"></div><div id="qualityBlindSpots"></div>
          <section data-needs-report><table id="qualityTable"></table></section>
          <section data-needs-report><div id="qualityChecks"></div></section>
        </div>
      </div>`;
  }

  interface MockEl {
    def: DataFlowElementDefinition | { group: string; classes?: string; data: Record<string, unknown> };
    classes: Set<string>;
    selected: boolean;
  }

  interface MockCol {
    list: MockEl[];
    length: number;
    forEach: (fn: (item: MockCol) => void) => void;
    map: <T>(fn: (item: MockCol) => T) => T[];
    filter: (fn: (item: MockCol) => boolean) => MockCol;
    id: () => string;
    data: (key?: string | Record<string, unknown>) => unknown;
    isNode: () => boolean;
    hasClass: (c: string) => boolean;
    addClass: (c: string) => MockCol;
    removeClass: (c: string) => MockCol;
    toggleClass: (c: string, on: boolean) => MockCol;
    select: () => MockCol;
    unselect: () => MockCol;
    remove: () => void;
    nodes: () => MockCol;
    edges: () => MockCol;
    not: () => MockCol;
    union: (other: MockCol) => MockCol;
    closedNeighborhood: () => MockCol;
    connectedNodes: () => MockCol;
    connectedEdges: () => MockCol;
    boundingBox: () => { x1: number; y1: number; x2: number; y2: number };
    renderedBoundingBox: () => { x1: number; x2: number; y1: number; y2: number };
    renderedMidpoint: () => { x: number; y: number };
    removed: () => boolean;
  }

  function mockCytoscape(): { elements: (sel?: string) => MockCol; getElementById: (id: string) => MockCol } {
    let items: MockEl[] = [];
    const matches = (el: MockEl, sel?: string): boolean =>
      !sel || sel.split(',').some((part) => (part.match(/\.[\w-]+/g) ?? []).every((cls) => el.classes.has(cls.slice(1))));
    const wrap = (list: MockEl[]): MockCol => {
      const api: MockCol = {
        list,
        length: list.length,
        forEach: (fn) => list.forEach((it) => fn(wrap([it]))),
        map: (fn) => list.map((it) => fn(wrap([it]))),
        filter: (fn) => wrap(list.filter((it) => fn(wrap([it])))),
        id: () => String((list[0]?.def.data as Record<string, unknown> | undefined)?.id ?? ''),
        data: (key) => {
          const rec = (list[0]?.def.data ?? {}) as Record<string, unknown>;
          if (key === undefined) return rec;
          if (typeof key === 'object') return Object.assign(rec, key);
          return rec[key];
        },
        isNode: () => list[0]?.def.group === 'nodes',
        hasClass: (c) => Boolean(list[0]?.classes.has(c)),
        addClass: (c) => { list.forEach((it) => c.split(' ').filter(Boolean).forEach((x) => it.classes.add(x))); return api; },
        removeClass: (c) => { list.forEach((it) => c.split(' ').filter(Boolean).forEach((x) => it.classes.delete(x))); return api; },
        toggleClass: (c, on) => { list.forEach((it) => (on ? it.classes.add(c) : it.classes.delete(c))); return api; },
        select: () => { list.forEach((it) => { it.selected = true; }); return api; },
        unselect: () => { list.forEach((it) => { it.selected = false; }); return api; },
        remove: () => { items = items.filter((it) => !list.includes(it)); },
        nodes: () => wrap(list.filter((it) => it.def.group === 'nodes')),
        edges: () => wrap(list.filter((it) => it.def.group === 'edges')),
        not: () => wrap([]),
        union: (other) => wrap(Array.from(new Set(list.concat(other.list)))),
        closedNeighborhood: () => api,
        connectedNodes: () => wrap([]),
        connectedEdges: () => wrap([]),
        boundingBox: () => ({ x1: 0, y1: 0, x2: 1200, y2: 400 }),
        renderedBoundingBox: () => ({ x1: 0, x2: 100, y1: 0, y2: 50 }),
        renderedMidpoint: () => ({ x: 50, y: 25 }),
        removed: () => false,
      };
      return api;
    };
    const instance = {
      add: jest.fn((defs: Array<{ group: string; classes?: string; data: Record<string, unknown> }>) => {
        items = items.concat(
          defs.map((def) => ({ def, classes: new Set((def.classes ?? '').split(/\s+/).filter(Boolean)), selected: false })),
        );
      }),
      elements: (sel?: string) => wrap(items.filter((it) => matches(it, sel))),
      nodes: (sel?: string) => wrap(items.filter((it) => it.def.group === 'nodes' && matches(it, sel))),
      edges: (sel?: string) => wrap(items.filter((it) => it.def.group === 'edges' && matches(it, sel))),
      $: () => wrap(items.filter((it) => it.selected)),
      getElementById: (id: string) => wrap(items.filter((it) => String((it.def.data as Record<string, unknown>).id) === id)),
      on: jest.fn(),
      fit: jest.fn(),
      resize: jest.fn(),
      center: jest.fn(),
      animate: jest.fn(),
      destroy: jest.fn(),
      width: () => 900,
      height: () => 600,
      pan: jest.fn(() => ({ x: 0, y: 0 })),
      zoom: jest.fn(() => 1),
      batch: (fn: () => void) => fn(),
      layout: jest.fn(() => ({ run: jest.fn() })),
    };
    window.cytoscape = jest.fn(() => instance) as unknown as typeof cytoscape;
    return instance;
  }

  const handles: QualityDashboardHandle[] = [];
  let originalFetch: typeof window.fetch | undefined;
  let originalScrollIntoView: typeof Element.prototype.scrollIntoView;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;

  beforeEach(() => {
    document.body.innerHTML = fullPageHtml();
    originalFetch = window.fetch;
    originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = jest.fn();
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    while (handles.length) handles.pop()?.destroy();
    if (originalFetch) window.fetch = originalFetch;
    else Reflect.deleteProperty(window, 'fetch');
    Element.prototype.scrollIntoView = originalScrollIntoView;
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    Reflect.deleteProperty(window, 'cytoscape');
  });

  async function mount(payload: QualityApiResponse): Promise<ReturnType<typeof mockCytoscape>> {
    const cy = mockCytoscape();
    window.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response),
    );
    const handle = init(document.getElementById('qualityDashboard')!);
    handles.push(handle);
    await handle;
    return cy;
  }

  const click = (selector: string): void => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`Missing click target: ${selector}`);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  };

  test('defaults to Data flows Overview board, opens Sequential Full flow & Step-by-step graph, and deep-links to Code map', async () => {
    const cy = await mount({
      available: true,
      revision: 'a'.repeat(40),
      running_revision: 'a'.repeat(40),
      source: 'ci',
      run_url: null,
      source_urls: { app: 'https://github.com/org/app/blob/sha/', engine: '' },
      report: null,
      code_map: sampleCodeMap(),
      data_flows: sampleDataFlows(),
      workflow_coverage: sampleWorkflowCoverage(),
    });

    const board = document.getElementById('qualityFlowBoard')!;
    const canvasWrap = document.querySelector<HTMLElement>('.quality-map-canvas-wrap')!;

    expect(document.querySelector('[data-view-mode="flows"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('qualityCodeControls')!.hidden).toBe(true);
    expect(document.getElementById('qualityFlowExplorer')!.hidden).toBe(false);
    expect(document.getElementById('qualityWorkflowCoverageSection')!.hidden).toBe(false);
    expect(document.getElementById('qualityPanel')!.textContent).toContain('How to read data flows');
    expect(board.hidden).toBe(false);
    expect(canvasWrap.hidden).toBe(true);
    expect(board.textContent).toContain('Match & publish a dataset');

    // Clicking a story defaults to Sequential Full flow timeline.
    click('#qualityFlowExplorer [data-flow-workflow="P1"]');
    expect(document.getElementById('qualityFlowStageHeader')!.hidden).toBe(false);
    expect(document.getElementById('qualityFlowShotBar')!.hidden).toBe(true);
    expect(board.hidden).toBe(false);
    expect(board.querySelector('#qualityFlowTimeline')).not.toBeNull();
    expect(board.textContent).toContain('Validate & swap snapshot');
    expect(board.textContent).toContain('Export stats.json');
    expect(document.getElementById('qualityPanel')!.textContent).toContain('Validate & swap snapshot');

    // Switching to Step-by-step shows the isolated Cytoscape step diagram & Prev/Next controls.
    click('[data-flow-display="step"]');
    expect(board.hidden).toBe(true);
    expect(canvasWrap.hidden).toBe(false);
    expect(document.getElementById('qualityFlowShotBar')!.hidden).toBe(false);
    expect(cy.elements('.df-node').length).toBe(3);

    // Stepping Next advances to Step 2 and updates the isolated step diagram.
    click('[data-flow-step-dir="next"]');
    expect(cy.elements('.df-node').length).toBe(2);
    expect(document.getElementById('qualityFlowShotBar')!.textContent).toContain('Export stats.json');

    // Clicking a shared hub returns to Overview board, highlights matching stories, and opens Writers/Readers panel.
    click('#qualityFlowExplorer [data-flow-node="table:stops_matched"]');
    expect(board.hidden).toBe(false);
    expect(board.textContent).toContain('Highlighting 2 of 2 stories');
    expect(document.getElementById('qualityPanel')!.textContent).toContain('Writers (upstream)');

    // Clicking a quadrant card filters the 4-Quadrant table cleanly.
    click('[data-cov-quadrant="Q4_dead_or_unexercised"]');
    expect(document.querySelectorAll('#qualityCoverageTableWrap tbody tr')).toHaveLength(1);
    expect(document.getElementById('qualityCoverageTableWrap')!.textContent).toContain('legacy_dead.py');

    // Deep-linking a file from the 4-Quadrant table switches to Code map -> Files and reveals the canvas.
    click('[data-cov-quadrant="all"]');
    click('#qualityCoverageTableWrap [data-select-file="app:backend/blueprints/stops.py"]');
    expect(document.querySelector('[data-view-mode="code"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(canvasWrap.hidden).toBe(false);
    expect(document.getElementById('qualityCodeControls')!.hidden).toBe(false);
    expect(document.querySelector('[data-level="files"]')?.getAttribute('aria-pressed')).toBe('true');

    // Clicking a workflow chip in the 4-Quadrant table jumps back to Data flows Sequential Full flow with screenshot.
    click('#qualityCoverageTableWrap [data-flow-workflow="W1"]');
    expect(document.querySelector('[data-view-mode="flows"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('qualityPanel')!.textContent).toContain('Load viewport stops');
    expect(board.innerHTML).toContain('/api/quality/shot/W1.1.jpg');
    expect(document.getElementById('qualityFlowStageHeader')!.textContent).toContain('Multi-topology sweep (4 cases)');
  });

  test('defaults to Code map and shows empty notice cleanly when data_flows is null', async () => {
    await mount({
      available: true,
      revision: null,
      running_revision: null,
      source: 'local',
      run_url: null,
      source_urls: { app: '', engine: '' },
      report: null,
      code_map: sampleCodeMap(),
      data_flows: null,
      workflow_coverage: null,
    });

    expect(document.querySelector('[data-view-mode="code"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('qualityWorkflowCoverageSection')!.hidden).toBe(true);

    click('[data-view-mode="flows"]');
    expect(document.getElementById('qualityFlowEmpty')!.hidden).toBe(false);
    expect(document.getElementById('qualityFlowEmpty')!.textContent).toContain('No runtime data flows');
    expect(document.getElementById('qualityMap')!.hidden).toBe(false);
  });
});
