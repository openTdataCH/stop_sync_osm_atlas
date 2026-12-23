/**
 * Code quality dashboard, the page: loads the evidence of the running commit and runs the map.
 *
 * The three levels are one picture, and one or several modules stay in focus across them. This file keeps that state,
 * answers clicks, the search and the keyboard, and asks code-map.ts for positions and rendering.ts for what to show.
 */
import type cytoscape from 'cytoscape';
import type {
  DataFlowReport,
  QualityApiResponse,
  WorkflowCoverageReport,
} from '../../types/api';
import { fetchApi } from '../shared/api';
import { replayAnimation } from '../shared/dom';
import { escapeHtml, fetchJson, isAbortError } from '../shared/utils';
import {
  addCount,
  aggregateModuleLinks,
  baseName,
  boundaryFindings,
  cleanup,
  coverageOf,
  fileLinks,
  fileOwners,
  indexBy,
  labelPlaces,
  mapView,
  matchNames,
  moduleColors,
  moduleHierarchy,
  moduleLines,
  panWithin,
  pathOf,
  plural,
  shortName,
  symbolGraph,
  type Bounds,
  type ColorBy,
  type MapLevel,
  type MapViewData,
  type NameMatch,
} from './code-map';
import {
  DATA_FLOW_STYLE,
  activeStepOf,
  computeNodeImpact,
  dataFlowElements,
  edgeDetailPanelHtml,
  flowEmptyStateHtml,
  flowExplorerHtml,
  flowLegendHtml,
  flowOverviewPanelHtml,
  flowStageHeaderHtml,
  flowStepPreviewHtml,
  flowTooltipHtml,
  nodeDetailPanelHtml,
  workflowDetailPanelHtml,
  type DataFlowDisplayMode,
  type DataFlowState,
  type FlowSourceContext,
} from './data-flow';
import { flowOverviewBoardHtml, flowSequentialBoardHtml } from './data-flow-boards';
import {
  GRAPH_STYLE,
  kindsText,
  legendHtml,
  mapElements,
  nodeColor,
  type DashboardState,
  type QualityContext,
  type QualityContextData,
  type QualityUnavailableData,
} from './graph';
import {
  blindSpotsHtml,
  checksHtml,
  cleanupHtml,
  cloneHtml,
  contractHtml,
  figuresHtml,
  fileHtml,
  findingsHtml,
  functionHtml,
  laneSummary,
  moduleHtml,
  moduleLinkHtml,
  modulesHtml,
  overviewHtml,
  runStatus,
  summaryHtml,
  tableHtml,
  unavailableHtml,
} from './panels';
import {
  workflowBlindSpotsHtml,
  workflowCoverageHtml,
  workflowCoverageTableHtml,
  type QuadrantFilter,
  type WorkflowCoverageViewState,
} from './workflow-coverage';

export interface QualityDashboardHandle extends Promise<void> {
  ready: Promise<void>;
  destroy(): void;
}

interface ElementDataRecord {
  id?: string;
  kind?: string;
  source?: string;
  target?: string;
  region?: string;
  of?: string;
  count?: number;
  module?: string;
  file?: string;
  label?: string;
  clone?: number;
  labelFont?: number;
}

const LEVELS: Record<MapLevel, { all: string; unit: string }> = {
  modules: { all: 'All modules', unit: 'lines' },
  files: { all: 'All files', unit: 'files' },
  symbols: { all: 'All functions', unit: 'functions' },
};

// A tooltip waits for the cursor to rest, so sweeping across the map shows nothing.
const HOVER_DELAY = 250;
const TOOLTIP_GRACE = 120;
// A dot found by search opens at least this close, where its neighbours' names can be read.
const FOCUS_ZOOM = 1.6;
// A module drawn alone fills the map, but a small one opens no closer than this, so its dots stay dots.
const MODULE_MAX_ZOOM = 3;
// Names are placed again once a zoom has rested this long: placing them on every frame made zooming stutter.
const NAME_DELAY = 120;

type ViewMode = 'flows' | 'code';

function isMapLevel(value: string | undefined): value is MapLevel {
  return value === 'modules' || value === 'files' || value === 'symbols';
}

function isColorBy(value: string | undefined): value is ColorBy {
  return value === 'module' || value === 'coverage' || value === 'repository';
}

function isViewMode(value: string | undefined): value is ViewMode {
  return value === 'flows' || value === 'code';
}

function isFlowDisplayMode(value: string | undefined): value is DataFlowDisplayMode {
  return value === 'step' || value === 'full';
}

function isQuadrantFilter(value: string | undefined): value is QuadrantFilter {
  return (
    value === 'all' ||
    value === 'priority' ||
    value === 'Q1_verified_core' ||
    value === 'Q2_under_guarded_live' ||
    value === 'Q3_defensive_guard' ||
    value === 'Q4_dead_or_unexercised'
  );
}

function isCyCore(
  target: cytoscape.Core | cytoscape.CollectionReturnValue,
  core: cytoscape.Core,
): target is cytoscape.Core {
  return target === core;
}

function neighborhoodOf(target: cytoscape.CollectionReturnValue): cytoscape.CollectionReturnValue {
  const isNode: boolean = target.isNode();
  return isNode ? target.closedNeighborhood() : target.connectedNodes().union(target);
}

export function createContext(
  data: QualityContextData,
  state: Partial<DashboardState> = {},
): QualityContext {
  const codeMap = data.code_map;
  const moduleLinks = aggregateModuleLinks(codeMap);
  const graph = symbolGraph(codeMap);
  return {
    data,
    moduleLinks,
    state,
    report: data.report ?? {},
    modules: indexBy(codeMap.modules, 'id'),
    files: indexBy(codeMap.files, 'id'),
    symbols: indexBy(codeMap.symbols ?? [], 'id'),
    owners: fileOwners(codeMap),
    findings: boundaryFindings(codeMap, moduleLinks),
    tidy: cleanup(codeMap),
    colors: moduleColors(codeMap),
    symbolGraph: graph,
    symbolNodes: indexBy(graph.nodes, 'id'),
    moduleLines: moduleLines(codeMap),
    fileLinks: fileLinks(codeMap),
    views: {},
  };
}

export function init(root: HTMLElement): QualityDashboardHandle {
  const query = <T extends HTMLElement = HTMLElement>(selector: string): T | null =>
    root.querySelector<T>(selector);

  // The level drawn, the module in focus on it (selected on Modules, its files lit on Files, drawn alone on
  // Functions), the colour encoding and the Edges and Labels switches. The focus survives a change of level.
  const state: DashboardState = {
    level: 'modules',
    module: null,
    modules: [],
    colorBy: 'module',
    showEdges: true,
    showLabels: true,
    expanded: false,
    panelOpen: true,
  };
  const mapElement = query('#qualityMap');
  const search = query<HTMLInputElement>('#qualitySearch');
  const searchResults = query('#qualitySearchResults');
  const edgesToggle = query<HTMLInputElement>('#qualityEdgesToggle');
  const labelsToggle = query<HTMLInputElement>('#qualityLabelsToggle');
  const fitButton = query('#qualityFit');
  const workspace = query('.quality-workspace');
  const expandButton = query<HTMLButtonElement>('#qualityFullscreen');
  const panelToggle = query<HTMLButtonElement>('#qualityPanelToggle');
  const panelElement = query('#qualityPanel');
  const mapTitle = query('#qualityMapTitle');
  const codeControls = query('#qualityCodeControls');
  const codeExplorer = query('#qualityCodeExplorer');
  const flowExplorer = query('#qualityFlowExplorer');
  const mapStage = query('.quality-map-stage');
  const canvasWrap = query('.quality-map-canvas-wrap');
  const flowStageHeader = query('#qualityFlowStageHeader');
  const flowShotBar = query('#qualityFlowShotBar');
  const flowBoard = query('#qualityFlowBoard');
  const shotDialog = query<HTMLDialogElement>('#qualityShotDialog');
  const shotDialogImg = query<HTMLImageElement>('#qualityShotDialogImg');
  const shotDialogCaption = query('#qualityShotDialogCaption');
  const flowEmpty = query('#qualityFlowEmpty');
  const covSection = query('#qualityWorkflowCoverageSection');
  const covHost = query('#qualityWorkflowCoverage');
  const flowBlindSpotsHost = query('#qualityFlowBlindSpots');
  const wheelHost = mapElement?.parentElement ?? null;

  const abortController = new AbortController();
  let destroyed = false;
  let context: QualityContext | null = null;
  let dataFlows: DataFlowReport | null = null;
  let workflowCoverage: WorkflowCoverageReport | null = null;
  let viewMode: ViewMode = 'code';
  const flowState: DataFlowState = {
    selectedWorkflow: null,
    selectedNode: null,
    selectedStep: 0,
    displayMode: 'full',
    playing: false,
  };
  const covState: WorkflowCoverageViewState = { quadrant: 'all', query: '', module: '', showAll: false };
  let cy: cytoscape.Core | null = null;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  let tooltipTimer: ReturnType<typeof setTimeout> | null = null;
  let namingTimer: ReturnType<typeof setTimeout> | null = null;
  let playTimer: ReturnType<typeof setInterval> | null = null;
  let switchFrame: number | null = null;
  let tooltipShown = false;
  let matches: NameMatch[] = [];
  let activeMatch = -1;
  // The dots named around a selection, as ids and the selected dot, and the zoom the names were placed at.
  let named: { ids: Set<string>; first: string | null } | null = null;
  let namedZoom: number | null = null;
  // The box around everything drawn, which dragging and zooming may not leave.
  let bounds: Bounds | null = null;
  let holding = false;

  function keepInView(): void {
    if (!cy || !bounds || holding) return;
    const pan = cy.pan();
    const kept = panWithin(pan, cy.zoom(), bounds, cy.width(), cy.height());
    if (kept.x === pan.x && kept.y === pan.y) return;
    holding = true;
    cy.pan(kept);
    holding = false;
  }

  function setPanel(html: string): void {
    const panel = query('#qualityPanel');
    if (!panel) return;
    panel.innerHTML = html;
    panel.scrollTop = 0;
  }

  function selected(): cytoscape.CollectionReturnValue | null {
    return cy ? cy.$(':selected') : null;
  }

  function view(): MapViewData {
    if (!context) throw new Error('Quality dashboard context is not initialized');
    return mapView(context, state.level, state.module);
  }

  /** Space around the map when it is fitted. The cloud of every function is round and can go closer to the edges. */
  function fitPadding(): number {
    if (viewMode === 'flows') return 36;
    return state.level === 'symbols' && !state.module ? 24 : 56;
  }

  function flowSourceCtx(): FlowSourceContext {
    return {
      sourceUrls: context?.data.source_urls,
      codeMapFiles: context?.files,
      modules: context?.modules,
      shotBaseUrl: context?.data.shot_base_url ?? '/api/quality/shot/',
    };
  }

  function hasFlowData(): boolean {
    return Boolean(dataFlows && dataFlows.workflows.length > 0);
  }

  function isFlowBoardMode(): boolean {
    if (viewMode !== 'flows' || !hasFlowData()) return false;
    if (!flowState.selectedWorkflow) return true;
    const wf = dataFlows?.workflows.find((item) => item.id === flowState.selectedWorkflow);
    return flowState.displayMode === 'full' || !wf?.steps.length;
  }

  function stopFlowPlayback(): void {
    if (playTimer !== null) {
      clearInterval(playTimer);
      playTimer = null;
    }
    flowState.playing = false;
  }

  function syncFlowStoryboardChrome(): void {
    const showStory = viewMode === 'flows' && Boolean(flowState.selectedWorkflow) && hasFlowData();
    const boardMode = isFlowBoardMode();
    const showShot =
      showStory &&
      !boardMode &&
      flowState.displayMode === 'step' &&
      Boolean(dataFlows && activeStepOf(dataFlows, flowState));
    if (flowStageHeader) {
      flowStageHeader.hidden = !showStory;
      flowStageHeader.innerHTML = showStory && dataFlows ? flowStageHeaderHtml(dataFlows, flowState) : '';
    }
    if (flowShotBar) {
      flowShotBar.hidden = !showShot;
      flowShotBar.innerHTML = showShot && dataFlows ? flowStepPreviewHtml(dataFlows, flowState, flowSourceCtx()) : '';
    }
    if (flowBoard) {
      flowBoard.hidden = !boardMode;
      if (!boardMode) flowBoard.innerHTML = '';
    }
    if (canvasWrap) {
      canvasWrap.hidden = boardMode;
    }
    const breadcrumb = query('#qualityBreadcrumb');
    if (breadcrumb) {
      breadcrumb.hidden = viewMode === 'flows';
    }
  }

  function syncModeChrome(): void {
    setPressed('[data-view-mode]', (button) => button.dataset.viewMode === viewMode);
    if (codeControls) codeControls.hidden = viewMode === 'flows';
    if (codeExplorer) codeExplorer.hidden = viewMode === 'flows';
    if (flowExplorer) flowExplorer.hidden = viewMode !== 'flows';
    if (mapTitle) mapTitle.textContent = viewMode === 'flows' ? 'Data flows' : 'Code map';
    if (workspace) workspace.dataset.viewMode = viewMode;
    if (flowEmpty) {
      const showEmpty = viewMode === 'flows' && !hasFlowData();
      flowEmpty.hidden = !showEmpty;
      if (showEmpty) flowEmpty.innerHTML = flowEmptyStateHtml();
    }
    syncFlowStoryboardChrome();
  }

  function flowCrumbsHtml(): string {
    if (!dataFlows || (!flowState.selectedWorkflow && !flowState.selectedNode)) {
      return '<i class="fas fa-project-diagram" aria-hidden="true"></i> All stories overview';
    }
    const parts = [
      '<button type="button" data-flow-clear title="All stories (Esc)"><i class="fas fa-arrow-left" aria-hidden="true"></i> All stories</button>',
    ];
    const sep = '<span class="quality-crumbs__sep" aria-hidden="true"><i class="fas fa-chevron-right"></i></span>';
    if (flowState.selectedWorkflow) {
      const wf = dataFlows.workflows.find((item) => item.id === flowState.selectedWorkflow);
      const label = wf ? `${wf.id}: ${wf.title}` : flowState.selectedWorkflow;
      parts.push(
        sep,
        flowState.selectedNode
          ? `<button type="button" data-flow-workflow="${escapeHtml(flowState.selectedWorkflow)}">${escapeHtml(label)}</button>`
          : `<span>${escapeHtml(label)}</span>`,
      );
    }
    if (flowState.selectedNode) {
      const node = dataFlows.nodes.find((item) => item.id === flowState.selectedNode);
      parts.push(sep, `<span>${escapeHtml(node?.label ?? flowState.selectedNode)}</span>`);
    }
    return parts.join('');
  }

  function flowChrome(): void {
    syncModeChrome();
    const legend = query('#qualityLegend');
    if (legend) legend.innerHTML = flowLegendHtml(isFlowBoardMode());
    const breadcrumb = query('#qualityBreadcrumb');
    if (breadcrumb) breadcrumb.innerHTML = flowCrumbsHtml();
    if (flowExplorer && dataFlows && dataFlows.workflows.length) {
      flowExplorer.innerHTML = flowExplorerHtml(dataFlows, flowState);
    }
  }

  function renderFlowBoard(): void {
    if (!flowBoard || !dataFlows) return;
    const wf = flowState.selectedWorkflow
      ? dataFlows.workflows.find((item) => item.id === flowState.selectedWorkflow) ?? null
      : null;
    flowBoard.innerHTML = wf
      ? flowSequentialBoardHtml(dataFlows, wf, flowState, flowSourceCtx())
      : flowOverviewBoardHtml(dataFlows, flowState, flowSourceCtx());
  }

  function applyFlowNodeSelection(nodeId: string): void {
    if (!dataFlows) return;
    if (isFlowBoardMode()) {
      renderFlowBoard();
      if (!state.panelOpen) setPanelOpen(true);
      setPanel(nodeDetailPanelHtml(dataFlows, nodeId, flowSourceCtx(), flowState.selectedWorkflow));
      flowChrome();
      return;
    }
    if (!cy) return;
    const activeCy = cy;
    const step = activeStepOf(dataFlows, flowState);
    const impact = computeNodeImpact(dataFlows, nodeId, flowState.selectedWorkflow, step);
    activeCy.elements().unselect();
    const focusEl = activeCy.getElementById(nodeId);
    if (focusEl.length) focusEl.select();
    activeCy.batch(() => {
      activeCy.elements().removeClass('df-dim df-upstream df-downstream df-edge-lit');
      activeCy.nodes('.df-node').forEach((node) => {
        if (node.id() === nodeId) return;
        if (impact.upstreamNodes.has(node.id())) node.addClass('df-upstream');
        else if (impact.downstreamNodes.has(node.id())) node.addClass('df-downstream');
        else node.addClass('df-dim');
      });
      activeCy.edges('.df-edge').forEach((edge) => {
        if (impact.allEdges.has(edge.id())) edge.addClass('df-edge-lit');
        else edge.addClass('df-dim');
      });
    });
    if (!state.panelOpen) setPanelOpen(true);
    setPanel(nodeDetailPanelHtml(dataFlows, nodeId, flowSourceCtx(), flowState.selectedWorkflow));
    flowChrome();
  }

  function selectFlowEdge(edgeId: string): void {
    if (!cy || !dataFlows) return;
    const activeCy = cy;
    const edgeEl = activeCy.getElementById(edgeId);
    if (!edgeEl.length) return;
    flowState.selectedNode = null;
    activeCy.elements().unselect();
    edgeEl.select();
    const srcId = String(edgeEl.data('source') ?? '');
    const dstId = String(edgeEl.data('target') ?? '');
    activeCy.batch(() => {
      activeCy.elements().removeClass('df-dim df-upstream df-downstream df-edge-lit');
      activeCy.nodes('.df-node').forEach((node) => {
        if (node.id() !== srcId && node.id() !== dstId) node.addClass('df-dim');
      });
      activeCy.edges('.df-edge').forEach((edge) => {
        if (edge.id() === edgeId) edge.addClass('df-edge-lit');
        else edge.addClass('df-dim');
      });
    });
    if (!state.panelOpen) setPanelOpen(true);
    setPanel(edgeDetailPanelHtml(dataFlows, edgeId));
    flowChrome();
  }

  function renderFlows(): void {
    if (!cy || !context) return;
    cy.elements().remove();
    bounds = null;
    if (!dataFlows || !dataFlows.workflows.length) {
      stopFlowPlayback();
      if (flowExplorer) flowExplorer.innerHTML = '';
      setPanel(flowEmptyStateHtml());
      flowChrome();
      return;
    }
    flowChrome();
    if (isFlowBoardMode()) {
      renderFlowBoard();
      if (flowBoard) flowBoard.scrollTop = 0;
      if (flowState.selectedNode) {
        setPanel(
          nodeDetailPanelHtml(
            dataFlows,
            flowState.selectedNode,
            flowSourceCtx(),
            flowState.selectedWorkflow,
          ),
        );
      } else {
        setPanel(
          flowState.selectedWorkflow
            ? workflowDetailPanelHtml(dataFlows, flowState.selectedWorkflow, flowSourceCtx(), null)
            : flowOverviewPanelHtml(dataFlows),
        );
      }
      return;
    }
    const step = activeStepOf(dataFlows, flowState);
    cy.resize();
    cy.add(
      dataFlowElements(
        dataFlows,
        context.colors,
        flowState.selectedWorkflow,
        step,
      ) as unknown as cytoscape.ElementDefinition[],
    );
    cy.layout({ name: 'preset', fit: true, padding: fitPadding() }).run();
    bounds = cy.elements().boundingBox();
    if (flowState.selectedNode && cy.getElementById(flowState.selectedNode).length) {
      applyFlowNodeSelection(flowState.selectedNode);
      return;
    }
    flowState.selectedNode = null;
    setPanel(
      flowState.selectedWorkflow
        ? workflowDetailPanelHtml(dataFlows, flowState.selectedWorkflow, flowSourceCtx(), flowState.selectedStep)
        : flowOverviewPanelHtml(dataFlows),
    );
  }

  function selectFlowWorkflow(workflowId: string | null): void {
    stopFlowPlayback();
    const normalized = workflowId && workflowId.length ? workflowId : null;
    flowState.selectedWorkflow = normalized;
    flowState.selectedNode = null;
    flowState.selectedStep = 0;
    flowState.displayMode = 'full';
    viewMode = 'flows';
    if (normalized && !state.panelOpen) setPanelOpen(true);
    switchView();
  }

  function selectFlowStep(nextIndex: number, keepPlaying = false): void {
    if (!dataFlows || !flowState.selectedWorkflow) return;
    const wf = dataFlows.workflows.find((item) => item.id === flowState.selectedWorkflow);
    if (!wf || !wf.steps.length) return;
    if (!keepPlaying) stopFlowPlayback();
    flowState.selectedStep = Math.max(0, Math.min(nextIndex, wf.steps.length - 1));
    flowState.displayMode = 'step';
    flowState.selectedNode = null;
    renderFlows();
  }

  function setFlowDisplayMode(mode: DataFlowDisplayMode): void {
    if (flowState.displayMode === mode) return;
    stopFlowPlayback();
    flowState.displayMode = mode;
    flowState.selectedNode = null;
    renderFlows();
  }

  function toggleFlowPlayback(): void {
    if (!dataFlows || !flowState.selectedWorkflow) return;
    const wf = dataFlows.workflows.find((item) => item.id === flowState.selectedWorkflow);
    if (!wf || wf.steps.length < 2) return;
    if (flowState.playing) {
      stopFlowPlayback();
      flowChrome();
      return;
    }
    flowState.displayMode = 'step';
    flowState.playing = true;
    if (flowState.selectedStep >= wf.steps.length - 1) {
      flowState.selectedStep = 0;
      renderFlows();
    } else {
      flowChrome();
    }
    playTimer = setInterval(() => {
      if (destroyed || !dataFlows || !flowState.selectedWorkflow) {
        stopFlowPlayback();
        return;
      }
      const activeWf = dataFlows.workflows.find((item) => item.id === flowState.selectedWorkflow);
      if (!activeWf || flowState.selectedStep >= activeWf.steps.length - 1) {
        stopFlowPlayback();
        flowChrome();
        return;
      }
      selectFlowStep(flowState.selectedStep + 1, true);
    }, 2600);
  }

  function selectFlowNode(nodeId: string, clearWorkflow = false): void {
    if (!dataFlows) return;
    stopFlowPlayback();
    const hadWorkflow = Boolean(flowState.selectedWorkflow);
    const activeWf =
      !clearWorkflow && flowState.selectedWorkflow
        ? dataFlows.workflows.find((wf) => wf.id === flowState.selectedWorkflow)
        : null;
    const activeStep = activeStepOf(dataFlows, flowState);
    const dropsWorkflow =
      (clearWorkflow && hadWorkflow) || Boolean(activeWf && !activeWf.nodes.includes(nodeId));
    const switchesToFull =
      !dropsWorkflow && Boolean(activeStep && !activeStep.nodes.includes(nodeId));
    if (dropsWorkflow) {
      flowState.selectedWorkflow = null;
    } else if (switchesToFull) {
      flowState.displayMode = 'full';
    }
    const needsRedraw = viewMode !== 'flows' || dropsWorkflow || switchesToFull;
    viewMode = 'flows';
    flowState.selectedNode = nodeId;
    if (needsRedraw) {
      switchView();
      return;
    }
    applyFlowNodeSelection(nodeId);
  }

  function clearFlow(leave: boolean): void {
    if (!dataFlows) return;
    if (flowState.selectedNode || (cy && cy.$(':selected').length > 0 && viewMode === 'flows')) {
      flowState.selectedNode = null;
      if (isFlowBoardMode()) {
        renderFlowBoard();
      } else if (cy) {
        cy.elements().unselect();
        cy.batch(() => {
          cy?.elements().removeClass('df-dim df-upstream df-downstream df-edge-lit');
          if (flowState.selectedWorkflow) cy?.edges('.df-edge').addClass('df-edge-lit');
        });
      }
      setPanel(
        flowState.selectedWorkflow
          ? workflowDetailPanelHtml(
              dataFlows,
              flowState.selectedWorkflow,
              flowSourceCtx(),
              isFlowBoardMode() ? null : flowState.selectedStep,
            )
          : flowOverviewPanelHtml(dataFlows),
      );
      flowChrome();
    } else if (flowState.selectedWorkflow && leave) {
      stopFlowPlayback();
      flowState.selectedWorkflow = null;
      switchView();
    }
  }

  function setViewMode(mode: ViewMode): void {
    if (viewMode === mode) return;
    stopFlowPlayback();
    viewMode = mode;
    hideTooltip();
    switchView();
  }

  function renderWorkflowCoverage(full = true): void {
    if (!covSection) return;
    const hasCov = Boolean(workflowCoverage);
    const hasBlindSpots = Boolean(dataFlows?.blind_spots);
    covSection.hidden = !hasCov && !hasBlindSpots;
    if (covHost) {
      if (!workflowCoverage) {
        covHost.innerHTML = '';
      } else if (full) {
        covHost.innerHTML = workflowCoverageHtml(workflowCoverage, covState, flowSourceCtx());
      } else {
        const wrap = query('#qualityCoverageTableWrap');
        if (wrap) wrap.innerHTML = workflowCoverageTableHtml(workflowCoverage, covState, flowSourceCtx());
        setPressed('[data-cov-quadrant]', (btn) => btn.dataset.covQuadrant === covState.quadrant);
      }
    }
    if (flowBlindSpotsHost) {
      flowBlindSpotsHost.innerHTML = dataFlows?.blind_spots
        ? workflowBlindSpotsHtml(dataFlows.blind_spots)
        : '';
    }
  }

  /**
   * Fades everything but `target` and its direct neighbours, lights their lines and names the dots that stay.
   * The circles stay, so a selection is still seen in its module or file.
   */
  function highlight(target: cytoscape.CollectionReturnValue | null): void {
    if (!cy) return;
    const activeCy = cy;
    const keep = target && target.length ? neighborhoodOf(target) : null;
    activeCy.batch(() => {
      activeCy.elements().removeClass('faded lit named out');
      if (keep) {
        activeCy.elements('*').not(keep).not('.region, .region-label').addClass('faded');
        keep.edges().addClass('lit');
      }
    });
    named =
      keep && state.level !== 'modules'
        ? {
            ids: new Set(keep.nodes().map((node: cytoscape.NodeSingular) => node.id())),
            first: target && target.length === 1 ? target.id() : null,
          }
        : null;
    nameDots();
  }

  function setModules(moduleIds: string | readonly string[] | null | undefined): void {
    if (!moduleIds) {
      state.modules = [];
    } else {
      state.modules = typeof moduleIds === 'string' ? [moduleIds] : [...moduleIds];
    }
    state.module = state.modules.length === 1 ? (state.modules[0] ?? null) : null;
  }

  /** What the modules in focus cover on the map: their circles on Files, their dots among every function. */
  function focusArea(): cytoscape.NodeCollection | null {
    if (!cy) return null;
    const chosen = new Set(state.modules);
    if (state.level === 'files' && chosen.size) {
      return cy.nodes('.region').filter((node) => chosen.has(String(node.data('region') ?? '')));
    }
    if (state.level === 'symbols' && chosen.size > 1) {
      return cy.nodes('.dot').filter((node) => chosen.has(String(node.data('module') ?? '')));
    }
    return null;
  }

  /**
   * The modules in focus stay and every other module fades, also the ones they depend on. The lines lit are the
   * ones that leave a single module, and with several modules the ones from one of them to another. Every other
   * line fades on Modules and is not drawn among dots, where there are hundreds; the lines inside a single
   * module stay as they are.
   */
  function highlightModules(): void {
    if (!cy) return;
    const activeCy = cy;
    const chosen = new Set(state.modules);
    const single = chosen.size === 1;
    const moduleOf = (node: cytoscape.NodeSingular | cytoscape.CollectionReturnValue): string =>
      node.data('kind') === 'module' ? node.id() : String(node.data('module') ?? '');
    activeCy.batch(() => {
      activeCy.elements().removeClass('faded lit named out');
      activeCy.nodes('.module, .dot').forEach((node) => {
        if (!chosen.has(moduleOf(node))) node.addClass('faded');
      });
      activeCy.edges().forEach((edge) => {
        const source = moduleOf(activeCy.getElementById(String(edge.data('source') ?? '')));
        const target = moduleOf(activeCy.getElementById(String(edge.data('target') ?? '')));
        const touches = chosen.has(source) || chosen.has(target);
        // A contract hangs on the modules it joins, so it only counts for a single module.
        const lit =
          source !== target &&
          (single
            ? touches
            : chosen.has(source) && chosen.has(target) && edge.data('kind') !== 'contract-link');
        if (lit) edge.addClass('lit');
        else if (!single || !touches) edge.addClass(state.level === 'modules' ? 'faded' : 'out');
      });
      activeCy.nodes('.contract').forEach((node) => {
        if (!node.connectedEdges().filter((edge) => edge.hasClass('lit')).length) {
          node.addClass('faded');
        }
      });
    });
    named = null;
    nameDots();
  }

  /** With nothing selected: the module in focus, selected on Modules and with its files lit on Files, or the guide. */
  function showFocus(): void {
    if (!cy || !context) return;
    // One module drawn alone needs no fading: it is all there is.
    if (state.modules.length && !(state.level === 'symbols' && state.module)) highlightModules();
    else highlight(null);
    if (state.modules.length > 1) {
      setPanel(modulesHtml(context, state.modules));
      return;
    }
    if (state.module && state.level === 'modules') cy.getElementById(state.module).select();
    setPanel(state.module ? moduleHtml(context, state.module) : overviewHtml(state));
  }

  function select(target: cytoscape.CollectionReturnValue | null): void {
    if (!cy || !context) return;
    cy.elements().unselect();
    const rawKind: unknown = target && target.length ? target.data('kind') : null;
    const kind = typeof rawKind === 'string' ? rawKind : null;
    if (kind === 'module' && target) setModules(target.id());
    else if (state.level === 'modules') setModules(null);
    if (!kind || kind === 'module' || !target) {
      showFocus();
      if (kind === 'module' && !state.panelOpen) setPanelOpen(true);
      chrome();
      return;
    }
    target.select();
    highlight(target);
    // A selection asks for its details, so a hidden panel opens again, keeping the selection in view.
    if (!state.panelOpen) {
      setPanelOpen(true);
      const box = target.renderedBoundingBox();
      if (box.x2 > cy.width()) cy.animate({ center: { eles: target } }, { duration: 200 });
    }
    const data = target.data() as ElementDataRecord;
    if (kind === 'module-link') {
      const link = context.moduleLinks.find(
        (item) => item.source === data.source && item.target === data.target,
      );
      if (link) setPanel(moduleLinkHtml(context, link));
    } else if (kind === 'file' && data.id) {
      setPanel(fileHtml(context, data.id));
    } else if (kind === 'symbol' && data.id) {
      setPanel(functionHtml(context, data.id));
    } else if (kind === 'contract' && data.id) {
      setPanel(contractHtml(context, data.id));
    } else if (kind === 'clone' && typeof data.clone === 'number') {
      setPanel(cloneHtml(context, data.clone));
    }
    chrome();
  }

  /** One step back: the selection first, then the module in focus. A module drawn alone stays unless `leave`. */
  function clear(leave: boolean): void {
    const chosen = selected();
    if (chosen && chosen.filter((item) => item.data('kind') !== 'module').length) {
      select(null);
    } else if (state.modules.length && (state.level !== 'symbols' || leave || !state.module)) {
      go(state.level, null);
    }
  }

  /** Brings `target` into the middle of the map, for selections made outside it. */
  function reveal(target: cytoscape.CollectionReturnValue | null, zoom?: number): void {
    if (!cy || !target || !target.length || typeof cy.animate !== 'function') return;
    const anis: cytoscape.AnimateOptions = { center: { eles: target } };
    if (zoom) anis.zoom = Math.max(cy.zoom(), zoom);
    cy.animate(anis, { duration: 300, easing: 'ease-in-out-cubic' });
  }

  function crumbsHtml(): string {
    const all = LEVELS[state.level].all;
    if (!state.modules.length) return `<i class="fas fa-sitemap" aria-hidden="true"></i> ${all}`;
    return (
      `<button type="button" data-reset title="${all} (Esc)"><i class="fas fa-arrow-left" aria-hidden="true"></i> ${all}</button>` +
      `<span class="quality-crumbs__sep" aria-hidden="true"><i class="fas fa-chevron-right"></i></span><span>${escapeHtml(state.modules.map(shortName).join(' + '))}</span>`
    );
  }

  function setPressed(selector: string, active: (button: HTMLElement) => boolean): void {
    root.querySelectorAll<HTMLElement>(selector).forEach((button) => {
      const on = active(button);
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  /** The module list, in the order the map stacks the modules, with what the level counts. It is also the colour key. */
  function renderExplorer(): void {
    if (!context) return;
    const ctx = context;
    const codeMap = ctx.data.code_map;
    const counts: Record<string, number> =
      state.level === 'modules' ? (ctx.moduleLines ?? moduleLines(codeMap)) : {};
    if (state.level === 'files') {
      codeMap.files.forEach((file) => addCount(counts, file.module, 1));
    }
    if (state.level === 'symbols') {
      ctx.symbolGraph.nodes.forEach((node) => addCount(counts, node.module, 1));
    }
    const explorer = query('#qualityExplorer');
    if (explorer) explorer.dataset.shows = state.level;
    const unit = query('#qualityExplorerUnit');
    if (unit) unit.textContent = LEVELS[state.level].unit;
    const modulesList = query('#qualityExplorerModules');
    if (modulesList) {
      modulesList.innerHTML = moduleHierarchy(codeMap)
        .map((moduleId, index, ids) => {
          const module = ctx.modules[moduleId];
          if (!module) return '';
          const prevId = ids[index - 1];
          const first =
            index > 0 &&
            prevId !== undefined &&
            module.repository !== ctx.modules[prevId]?.repository;
          const on = state.modules.includes(moduleId);
          const pick = `${on ? 'Remove ' : 'Add '}${shortName(moduleId)}${on ? ' from' : ' to'} the modules shown together`;
          return (
            `<li${first ? ' class="quality-explorer__repository"' : ''}>` +
            `<button type="button" class="quality-explorer__pick" role="checkbox" aria-checked="${on}" data-explorer-pick="${escapeHtml(moduleId)}" title="${escapeHtml(pick)}" aria-label="${escapeHtml(pick)}"><i class="fas fa-check" aria-hidden="true"></i></button>` +
            `<button type="button" class="quality-explorer__module${on ? ' is-active' : ''}" data-explorer-module="${escapeHtml(moduleId)}" aria-pressed="${on}" title="${escapeHtml(module.title)}">` +
            `<span class="quality-swatch quality-swatch--dot" style="background:${nodeColor(module, ctx.report, state.colorBy, ctx.colors)}" aria-hidden="true"></span>` +
            `<span class="quality-explorer__name">${escapeHtml(shortName(moduleId))}</span>` +
            `<span class="quality-explorer__count">${(counts[moduleId] ?? 0).toLocaleString('en')}</span></button></li>`
          );
        })
        .join('');
    }
    const resetButton = query<HTMLButtonElement>('#qualityExplorerReset');
    if (resetButton) {
      resetButton.disabled =
        !state.modules.length && !(selected()?.length ?? 0) && !(search?.value ?? '');
    }
  }

  /** Everything around the map that names the level, the module in focus and the colours. */
  function chrome(): void {
    syncModeChrome();
    const legend = query('#qualityLegend');
    if (legend) legend.innerHTML = legendHtml(state);
    const breadcrumb = query('#qualityBreadcrumb');
    if (breadcrumb) breadcrumb.innerHTML = crumbsHtml();
    setPressed('[data-level]', (button) => button.dataset.level === state.level);
    setPressed('[data-color-by]', (button) => button.dataset.colorBy === state.colorBy);
    renderExplorer();
  }

  /**
   * Names the circles, and the dots whose name is at least LABEL_PX tall at the current zoom and does not cover a
   * name already placed, largest dots first; around a selection, the selection and as many neighbours as fit.
   * Only what changes is restyled.
   */
  function nameDots(): void {
    if (!cy || !context || viewMode === 'flows') return;
    const activeCy = cy;
    const zoom = activeCy.zoom();
    namedZoom = zoom;
    const options =
      state.level === 'modules'
        ? { only: new Set<string>() }
        : named
          ? { only: named.ids, first: named.first }
          : {};
    const shown = new Map(labelPlaces(view(), zoom, options).map((place) => [place.id, place]));
    activeCy.batch(() =>
      activeCy.nodes('.dot, .region-label').forEach((node) => {
        const place = shown.get(node.id());
        const region = node.hasClass('region-label');
        const name = named && !region ? 'named' : 'labelled';
        if (place && node.data('labelFont') !== place.font) node.data('labelFont', place.font);
        if (Boolean(place) !== node.hasClass(name)) node.toggleClass(name, Boolean(place));
        if (Boolean(place?.above) !== node.hasClass('above')) {
          node.toggleClass('above', Boolean(place?.above));
        }
        if (named && !region && node.hasClass('labelled')) node.removeClass('labelled');
      }),
    );
  }

  // While a zoom runs the names scale with the map; they are placed for the new zoom once it rests, or at once
  // when the zoom has doubled or halved since, so a long zoom never shows names more than twice their size.
  function scheduleNames(): void {
    if (!cy || destroyed || viewMode === 'flows') return;
    if (namingTimer !== null) {
      clearTimeout(namingTimer);
      namingTimer = null;
    }
    if (namedZoom && Math.abs(Math.log2(cy.zoom() / namedZoom)) >= 1) {
      nameDots();
    } else {
      namingTimer = setTimeout(() => {
        namingTimer = null;
        if (!destroyed) nameDots();
      }, NAME_DELAY);
    }
  }

  /** Applies the Edges and Labels switches to the dots and their lines. */
  function applySwitches(): void {
    if (!cy) return;
    const activeCy = cy;
    activeCy.batch(() => {
      activeCy.edges('.dot-link').toggleClass('hidden', !state.showEdges);
      activeCy.nodes('.dot').toggleClass('unlabelled', !state.showLabels);
    });
  }

  function render(): void {
    if (!cy || !context) return;
    syncModeChrome();
    if (viewMode === 'flows') {
      renderFlows();
      return;
    }
    cy.elements().remove();
    cy.add(mapElements(context, state, view()) as cytoscape.ElementDefinition[]);
    bounds = null;
    cy.layout({ name: 'preset', fit: true, padding: fitPadding() }).run();
    bounds = cy.elements().boundingBox();
    if (state.level === 'symbols' && cy.zoom() > MODULE_MAX_ZOOM) {
      cy.zoom(MODULE_MAX_ZOOM);
      cy.center();
    }
    // On Files the module in focus fills the map: its circle is where it was on Modules.
    const area = focusArea();
    if (area && area.length) cy.fit(area, fitPadding());
    applySwitches();
    showFocus();
    chrome();
  }

  /** Re-renders behind a short fade, so switching views does not jump. */
  function switchView(after?: () => void): void {
    if (mapElement) {
      mapElement.style.transition = 'none';
      mapElement.classList.add('is-switching');
      void mapElement.offsetWidth;
      mapElement.style.transition = '';
    }
    render();
    if (after) after();
    if (switchFrame !== null) {
      window.cancelAnimationFrame(switchFrame);
      switchFrame = null;
    }
    switchFrame = window.requestAnimationFrame(() => {
      switchFrame = null;
      mapElement?.classList.remove('is-switching');
    });
  }

  /** Shows `level` with `moduleId` in focus, drawing again only when the picture changes, then runs `after`. */
  function go(
    level: MapLevel,
    moduleId: string | readonly string[] | null | undefined,
    after?: () => void,
  ): void {
    if (!cy) return;
    const modeChanged = viewMode !== 'code';
    viewMode = 'code';
    const before = state.module;
    const levelChanged = level !== state.level;
    state.level = level;
    setModules(moduleId);
    // On Functions one module is drawn alone; none or several are shown among every function.
    const redraw = modeChanged || levelChanged || (level === 'symbols' && state.module !== before);
    if (redraw) {
      switchView(after);
      return;
    }
    cy.elements().unselect();
    showFocus();
    chrome();
    if (after) after();
  }

  /** What the viewport should frame: a selected dot and its neighbours, the modules in focus, or the whole map. */
  function fitTarget(): cytoscape.CollectionReturnValue | cytoscape.NodeCollection {
    if (!cy) throw new Error('Cytoscape instance is not initialized');
    if (viewMode === 'flows') return cy.elements();
    const chosen = selected();
    if (state.level !== 'modules' && chosen && chosen.length) {
      return neighborhoodOf(chosen);
    }
    const area = focusArea();
    return area && area.length ? area : cy.elements();
  }

  /** Brings the module in focus, or the whole map, into view. */
  function frame(): void {
    if (!cy) return;
    const area = focusArea();
    cy.animate(
      { fit: { eles: area && area.length ? area : cy.elements(), padding: fitPadding() } },
      { duration: 260, easing: 'ease-in-out-cubic' },
    );
  }

  /** The module to draw on Functions for something in `fileId`: its own, unless every function is already drawn. */
  function moduleFor(fileId: string): string | readonly string[] | null {
    if (!context) return null;
    const owner = context.owners[fileId] ?? null;
    if (state.level !== 'symbols' || state.module) return owner;
    return owner && state.modules.includes(owner) ? state.modules : null;
  }

  function showSymbol(symbolId: string): void {
    if (!context) return;
    const symbol = context.symbols[symbolId];
    if (!symbol) return;
    go('symbols', moduleFor(symbol.file), () => {
      if (!cy) return;
      const el = cy.getElementById(symbolId);
      select(el);
      reveal(el, FOCUS_ZOOM);
    });
  }

  function showFile(fileId: string): void {
    go('files', null, () => {
      if (!cy) return;
      const el = cy.getElementById(fileId);
      select(el);
      reveal(el, FOCUS_ZOOM);
    });
  }

  /** On Functions: selects every function of one file, fitted to the map, with the file in the panel. */
  function showFunctionsOf(fileId: string): void {
    go('symbols', moduleFor(fileId), () => {
      if (!cy || !context) return;
      const dots = cy.nodes('.dot').filter((dot) => dot.data('file') === fileId);
      cy.elements().unselect();
      dots.select();
      highlight(dots as unknown as cytoscape.CollectionReturnValue);
      setPanel(fileHtml(context, fileId));
      if (dots.length) {
        cy.animate(
          { fit: { eles: dots.closedNeighborhood(), padding: 60 } },
          { duration: 300, easing: 'ease-in-out-cubic' },
        );
      }
      renderExplorer();
    });
  }

  /** Selects an arc of the Modules level or a pair of copied blocks of the Files level, by its element id. */
  function showEdge(level: MapLevel, id: string): void {
    go(level, null, () => {
      if (!cy) return;
      const el = cy.getElementById(id);
      select(el);
      reveal(el);
    });
  }

  function zoomBy(factor: number): void {
    if (!cy) return;
    const extent = cy.extent();
    const zoomLevel = Math.max(cy.minZoom(), Math.min(cy.maxZoom(), cy.zoom() * factor));
    cy.animate(
      {
        zoom: {
          level: zoomLevel,
          position: { x: (extent.x1 + extent.x2) / 2, y: (extent.y1 + extent.y2) / 2 },
        },
      },
      { duration: 180 },
    );
  }

  function flashHint(): void {
    const hint = query('#qualityZoomHint');
    if (!hint) return;
    hint.classList.add('is-visible');
    if (hintTimer !== null) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      hintTimer = null;
      hint.classList.remove('is-visible');
    }, 1400);
  }

  function hideTooltip(): void {
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    const tooltip = query('#qualityTooltip');
    if (tooltip) tooltip.hidden = true;
    tooltipShown = false;
  }

  /** Shows `target`'s tooltip beside it, not at the cursor, so it stays put while the cursor moves. */
  function showTooltip(target: cytoscape.CollectionReturnValue): void {
    const box = query('#qualityTooltip');
    if (!box || !mapElement) return;
    const html = target.removed() ? '' : tooltipHtml(target);
    if (!html) {
      hideTooltip();
      return;
    }
    box.innerHTML = html;
    box.hidden = false;
    tooltipShown = true;
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    const gap = 10;
    let x: number;
    let y: number;
    const isNode: boolean = target.isNode();
    if (isNode) {
      const boxBounds = target.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
      x =
        boxBounds.x2 + gap + width > mapElement.clientWidth
          ? boxBounds.x1 - gap - width
          : boxBounds.x2 + gap;
      y = boxBounds.y1;
    } else {
      const middle = target.renderedMidpoint();
      x =
        middle.x + gap + width > mapElement.clientWidth
          ? middle.x - gap - width
          : middle.x + gap;
      y = middle.y + gap;
    }
    box.style.left = `${Math.round(Math.max(8, x))}px`;
    box.style.top = `${Math.round(Math.max(8, Math.min(y, mapElement.clientHeight - height - 8)))}px`;
  }

  /** Hover only marks: the element and its own arrows. Its tooltip follows once the cursor rests on it. */
  function hoverStart(target: cytoscape.CollectionReturnValue): void {
    if (!cy) return;
    cy.elements('.hover').removeClass('hover');
    target.addClass('hover');
    if (target.isNode()) target.connectedEdges().addClass('hover');
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    // While a tooltip is showing, moving straight to a neighbour shows the neighbour's at once. A circle is crossed
    // on the way between its dots, so its own tooltip always waits for the cursor to rest.
    if (tooltipShown && target.data('kind') !== 'region') {
      showTooltip(target);
    } else {
      tooltipTimer = setTimeout(() => {
        tooltipTimer = null;
        if (!destroyed) showTooltip(target);
      }, HOVER_DELAY);
    }
  }

  function hoverEnd(): void {
    if (!cy) return;
    cy.elements('.hover').removeClass('hover');
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    tooltipTimer = setTimeout(() => {
      tooltipTimer = null;
      if (!destroyed) hideTooltip();
    }, TOOLTIP_GRACE);
  }

  function tooltipHtml(target: cytoscape.CollectionReturnValue): string {
    if (!context) return '';
    const data = target.data() as ElementDataRecord;
    if (viewMode === 'flows' && dataFlows) {
      return flowTooltipHtml(dataFlows, data);
    }
    const report = context.report;
    const count = (number: number): string =>
      plural(number, 'function or class', 'functions and classes');
    if (data.kind === 'module' || (data.kind === 'region' && data.of === 'module')) {
      const moduleId = data.kind === 'module' ? data.id : data.region;
      const module = moduleId ? context.modules[moduleId] : undefined;
      if (!module) return '';
      const coverage = laneSummary(report.modules?.[module.id], 'coverage');
      const lines = context.moduleLines?.[module.id] ?? 0;
      return (
        `<strong>${escapeHtml(shortName(module.id))}</strong><span>${escapeHtml(module.title)}` +
        `<br>Branch coverage ${escapeHtml(coverage.text.toLowerCase())} · ${plural(lines, 'line')}` +
        `<br>Double-click for its ${state.level === 'modules' ? 'files' : 'functions'}</span>`
      );
    }
    if (data.kind === 'region' && data.region) {
      return `<strong>${escapeHtml(baseName(data.region))}</strong><span>${escapeHtml(pathOf(data.region))} · ${count(data.count ?? 0)}</span>`;
    }
    if (data.kind === 'module-link') {
      const link = context.moduleLinks.find(
        (item) => item.source === data.source && item.target === data.target,
      );
      if (!link) return '';
      return (
        `<strong>${escapeHtml(shortName(link.source))} → ${escapeHtml(shortName(link.target))}</strong><span>` +
        (link.count ? escapeHtml(kindsText(link.kinds)) : 'No code reference found') +
        (link.declared ? '' : '<br>Not declared in the catalog') +
        '</span>'
      );
    }
    if (data.kind === 'file' && data.id) {
      const file = context.files[data.id];
      if (!file) return '';
      const coverage = coverageOf(report.files?.[data.id]);
      return (
        `<strong>${escapeHtml(baseName(data.id))}</strong><span>${escapeHtml(pathOf(data.id))}` +
        `<br>${escapeHtml(shortName(file.module))} · ${plural(file.lines ?? 0, 'line')}` +
        (coverage === null ? '' : ` · ${coverage}% covered`) +
        '</span>'
      );
    }
    if (data.kind === 'symbol' && data.id) {
      const node = context.symbolNodes[data.id];
      if (!node) return '';
      return (
        `<strong>${escapeHtml(node.name)}</strong><span>${escapeHtml(`${pathOf(node.file)}:${node.line}`)}` +
        `<br>${escapeHtml(shortName(node.module))} · ` +
        (node.unused
          ? 'nothing mentions it'
          : `used by ${plural(node.users, 'function or file', 'functions and files')}`) +
        '</span>'
      );
    }
    if (data.kind === 'clone' && typeof data.clone === 'number') {
      const clone = context.data.code_map.clones?.[data.clone];
      if (!clone) return '';
      return `<strong>Copied code</strong><span>${clone.files.map(baseName).map(escapeHtml).join(' ⇄ ')} · ${plural(clone.lines ?? 0, 'line')}</span>`;
    }
    if (data.kind === 'contract') {
      return `<strong>${escapeHtml(data.label ?? '')}</strong><span>Contract between the repositories</span>`;
    }
    return '';
  }

  function scrollToMap(): void {
    if (!state.expanded) {
      query('#qualityMapSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function recolor(): void {
    if (!cy || !context) return;
    const activeCy = cy;
    const ctx = context;
    activeCy.batch(() =>
      activeCy.nodes('.module, .dot').forEach((node) => {
        const moduleId =
          node.data('kind') === 'module' ? node.id() : String(node.data('module') ?? '');
        const fileId = typeof node.data('file') === 'string' ? (node.data('file') as string) : null;
        node.data({
          color: nodeColor(ctx.modules[moduleId], ctx.report, state.colorBy, ctx.colors, fileId),
        });
      }),
    );
    chrome();
  }

  // Search: a list of matches under the box, chosen with a click or the arrow keys and Enter. A function opens on
  // Functions, a file on Files.
  function renderMatches(): void {
    if (!search || !searchResults) return;
    const text = search.value.trim();
    searchResults.innerHTML =
      matches
        .map(
          (match, index) =>
            `<li role="option" id="qualitySearchOption${index}" class="quality-search__option${index === activeMatch ? ' is-active' : ''}" aria-selected="${index === activeMatch}" data-search-index="${index}">` +
            `<i class="fas ${match.kind === 'file' ? 'fa-file-code' : 'fa-code'}" aria-hidden="true"></i>` +
            `<span><strong>${escapeHtml(match.name)}</strong><small>${escapeHtml(match.detail)}</small></span></li>`,
        )
        .join('') || (text ? '<li class="quality-search__empty">No function, class or file matches.</li>' : '');
    searchResults.hidden = !text;
    search.setAttribute('aria-expanded', String(!searchResults.hidden));
    if (activeMatch >= 0) {
      search.setAttribute('aria-activedescendant', `qualitySearchOption${activeMatch}`);
    } else {
      search.removeAttribute('aria-activedescendant');
    }
  }

  function closeMatches(): void {
    if (!search || !searchResults) return;
    searchResults.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  }

  function chooseMatch(match: NameMatch | undefined): void {
    if (!match) return;
    closeMatches();
    if (match.kind === 'file') showFile(match.id);
    else showSymbol(match.id);
  }

  const onSearchInput = (): void => {
    if (!search) return;
    matches = context
      ? matchNames(context.symbolGraph.nodes, context.data.code_map.files, search.value)
      : [];
    activeMatch = matches.length ? 0 : -1;
    renderMatches();
  };
  const onSearchFocus = (): void => {
    if (search && search.value.trim() && matches.length) renderMatches();
  };
  const onSearchBlur = (): void => closeMatches();
  const onSearchKeydown = (event: KeyboardEvent): void => {
    if (!search) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length) {
      event.preventDefault();
      activeMatch = (activeMatch + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      renderMatches();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      chooseMatch(matches[activeMatch] ?? matches[0]);
    } else if (event.key === 'Escape' && search.value) {
      // Esc first empties the box; with the box empty it acts on the map as anywhere else.
      event.preventDefault();
      search.value = '';
      matches = [];
      closeMatches();
    }
  };
  // Pressing a match must not blur the box first, which would close the list before the click lands.
  const onSearchResultsMousedown = (event: MouseEvent): void => event.preventDefault();
  const onSearchResultsClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const option = event.target.closest<HTMLElement>('[data-search-index]');
    if (option) chooseMatch(matches[Number(option.dataset.searchIndex)]);
  };

  search?.addEventListener('input', onSearchInput);
  search?.addEventListener('focus', onSearchFocus);
  search?.addEventListener('blur', onSearchBlur);
  search?.addEventListener('keydown', onSearchKeydown);
  searchResults?.addEventListener('mousedown', onSearchResultsMousedown);
  searchResults?.addEventListener('click', onSearchResultsClick);

  const onRootClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>(
      '[data-view-mode], [data-flow-workflow], [data-flow-node], [data-flow-clear], [data-flow-step], [data-flow-step-dir], [data-flow-play], [data-flow-display], [data-flow-shot-zoom], [data-flow-shot-close], [data-cov-quadrant], [data-cov-show-all], [data-select-module], [data-select-link], [data-select-function], [data-select-file], [data-select-clone], [data-show-functions], [data-go-level], [data-panel-level], [data-explorer-module], [data-explorer-pick], [data-level], [data-color-by], [data-zoom], [data-clear-selection], [data-hide-panel], [data-reset]',
    );
    if (!target || !cy || !context) return;
    event.preventDefault();
    const data = target.dataset;
    const inPanel = Boolean(target.closest('#qualityPanel'));
    const inMapSection = Boolean(target.closest('#qualityMapSection'));
    if (isViewMode(data.viewMode)) {
      setViewMode(data.viewMode);
    } else if ('flowWorkflow' in data) {
      selectFlowWorkflow(data.flowWorkflow ?? null);
      if (!inMapSection) scrollToMap();
    } else if ('flowStep' in data) {
      selectFlowStep(Number(data.flowStep) || 0);
    } else if (data.flowStepDir === 'prev' || data.flowStepDir === 'next') {
      selectFlowStep(flowState.selectedStep + (data.flowStepDir === 'next' ? 1 : -1));
    } else if ('flowPlay' in data) {
      toggleFlowPlayback();
    } else if (isFlowDisplayMode(data.flowDisplay)) {
      setFlowDisplayMode(data.flowDisplay);
    } else if (data.flowShotZoom && shotDialog && shotDialogImg) {
      shotDialogImg.src = data.flowShotZoom;
      shotDialogImg.alt = data.flowShotCaption || 'Step screenshot';
      if (shotDialogCaption) shotDialogCaption.textContent = data.flowShotCaption || '';
      if (typeof shotDialog.showModal === 'function') shotDialog.showModal();
      else shotDialog.setAttribute('open', '');
    } else if ('flowShotClose' in data && shotDialog) {
      if (typeof shotDialog.close === 'function') shotDialog.close();
      else shotDialog.removeAttribute('open');
    } else if (data.flowNode) {
      selectFlowNode(data.flowNode, data.flowScope === 'all');
      if (!inMapSection) scrollToMap();
    } else if ('flowClear' in data) {
      stopFlowPlayback();
      flowState.selectedWorkflow = null;
      flowState.selectedNode = null;
      viewMode = 'flows';
      switchView();
    } else if (isQuadrantFilter(data.covQuadrant)) {
      const next = data.covQuadrant;
      covState.quadrant =
        next !== 'all' && next !== 'priority' && covState.quadrant === next ? 'all' : next;
      covState.showAll = false;
      renderWorkflowCoverage(false);
    } else if ('covShowAll' in data) {
      covState.showAll = true;
      renderWorkflowCoverage(false);
    } else if (data.selectModule) {
      go(inPanel && viewMode === 'code' ? state.level : 'modules', data.selectModule, frame);
      if (!state.panelOpen) setPanelOpen(true);
    } else if (data.selectLink) {
      showEdge('modules', `link:${data.selectLink}`);
    } else if (data.selectFunction) {
      showSymbol(data.selectFunction);
    } else if (data.selectFile) {
      showFile(data.selectFile);
    } else if (data.selectClone) {
      showEdge('files', `clone:${data.selectClone}`);
    } else if (data.showFunctions) {
      showFunctionsOf(data.showFunctions);
    } else if (isMapLevel(data.goLevel)) {
      go(data.goLevel, data.goModule);
    } else if (isMapLevel(data.panelLevel)) {
      const level = data.panelLevel;
      if (level !== state.level) {
        const chosen = selected();
        const item =
          chosen && chosen.length === 1 ? (chosen.data() as ElementDataRecord | undefined) : null;
        if (level === 'modules') {
          const owner =
            item?.kind === 'file' && item.id
              ? (context.owners[item.id] ?? null)
              : item?.kind === 'symbol' && item.file
                ? (context.owners[item.file] ?? null)
                : null;
          go('modules', owner ?? state.modules);
        } else if (level === 'files') {
          if (item?.kind === 'symbol' && item.file) showFile(item.file);
          else go('files', state.modules);
        } else if (level === 'symbols') {
          if (item?.kind === 'file' && item.id) showFunctionsOf(item.id);
          else go('symbols', state.modules);
        }
      }
    } else if (
      data.explorerPick ||
      (data.explorerModule && (event.ctrlKey || event.metaKey || event.shiftKey))
    ) {
      // The box, or a click with Ctrl, ⌘ or Shift, adds a module to the ones in focus or takes it out.
      const moduleId = data.explorerPick ?? data.explorerModule;
      if (moduleId) {
        go(
          state.level,
          state.modules.includes(moduleId)
            ? state.modules.filter((id) => id !== moduleId)
            : state.modules.concat(moduleId),
          frame,
        );
      }
    } else if (data.explorerModule) {
      go(state.level, state.module === data.explorerModule ? null : data.explorerModule, frame);
    } else if (isMapLevel(data.level)) {
      go(data.level, state.modules);
    } else if (isColorBy(data.colorBy)) {
      state.colorBy = data.colorBy;
      recolor();
    } else if (data.zoom) {
      zoomBy(data.zoom === 'in' ? 1.3 : 1 / 1.3);
    } else if ('hidePanel' in data) {
      setPanelOpen(false);
      panelToggle?.focus();
    } else if ('clearSelection' in data) {
      clear(true);
    } else if ('reset' in data) {
      if (search) search.value = '';
      matches = [];
      closeMatches();
      go(state.level, null, frame);
    }
    if (
      !inPanel &&
      (data.selectModule ||
        data.selectLink ||
        data.selectFunction ||
        data.selectFile ||
        data.selectClone)
    ) {
      scrollToMap();
    }
  };
  root.addEventListener('click', onRootClick);

  const onCovInput = (event: Event): void => {
    if (!(event.target instanceof HTMLInputElement) || event.target.id !== 'qualityCoverageSearch') {
      return;
    }
    covState.query = event.target.value;
    covState.showAll = false;
    renderWorkflowCoverage(false);
  };
  const onCovChange = (event: Event): void => {
    if (!(event.target instanceof HTMLSelectElement) || event.target.id !== 'qualityCoverageModule') {
      return;
    }
    covState.module = event.target.value;
    covState.showAll = false;
    renderWorkflowCoverage(false);
  };
  root.addEventListener('input', onCovInput);
  root.addEventListener('change', onCovChange);

  const onEdgesToggleChange = (): void => {
    if (!edgesToggle) return;
    state.showEdges = edgesToggle.checked;
    if (cy) applySwitches();
  };
  const onLabelsToggleChange = (): void => {
    if (!labelsToggle) return;
    state.showLabels = labelsToggle.checked;
    if (cy) applySwitches();
  };
  edgesToggle?.addEventListener('change', onEdgesToggleChange);
  labelsToggle?.addEventListener('change', onLabelsToggleChange);

  const onFitClick = (): void => {
    if (cy) {
      cy.animate(
        { fit: { eles: cy.elements(), padding: fitPadding() } },
        { duration: 260, easing: 'ease-in-out-cubic' },
      );
    }
  };
  fitButton?.addEventListener('click', onFitClick);

  // Expanded view: the workspace (toolbar, map, panel and legend) fills the window below the navbar, which stays
  // usable, and the page behind it stops scrolling. It is a class, not the browser's full screen.
  function placeExpanded(): void {
    if (!workspace) return;
    const navbar = document.querySelector('.navbar');
    const top = navbar ? Math.max(0, navbar.getBoundingClientRect().bottom) : 0;
    workspace.style.setProperty('--quality-expanded-top', `${Math.round(top)}px`);
  }

  function setExpanded(on: boolean): void {
    if (!workspace || !expandButton || state.expanded === on) return;
    state.expanded = on;
    // The section keeps its height, so the page under the expanded view does not jump.
    const section = workspace.parentElement;
    if (section) section.style.minHeight = on ? `${section.offsetHeight}px` : '';
    if (on) placeExpanded();
    workspace.classList.toggle('is-expanded', on);
    document.documentElement.classList.toggle('quality-scroll-locked', on);
    const label = on ? 'Back to the page' : 'Expand the map to the window';
    expandButton.title = on ? `${label} (Esc)` : label;
    expandButton.setAttribute('aria-label', label);
    expandButton.setAttribute('aria-pressed', String(on));
    const icon = expandButton.querySelector('i');
    if (icon) icon.className = `fas ${on ? 'fa-compress' : 'fa-expand'}`;
    const text = expandButton.querySelector('.quality-tool__text');
    if (text) text.textContent = on ? 'Exit' : 'Expand';
    if (cy && !canvasWrap?.hidden) {
      hideTooltip();
      cy.resize();
      const target = fitTarget();
      cy.fit(target, fitPadding());
      if (viewMode === 'code' && state.level === 'symbols' && cy.zoom() > MODULE_MAX_ZOOM) {
        cy.zoom(MODULE_MAX_ZOOM);
        cy.center(target);
      }
    }
  }

  const onExpandClick = (): void => setExpanded(!state.expanded);
  const onWindowResize = (): void => {
    if (state.expanded) placeExpanded();
  };
  if (workspace && expandButton) {
    expandButton.addEventListener('click', onExpandClick);
    window.addEventListener('resize', onWindowResize);
  }

  // The details panel can be hidden to give the map the whole width; selecting something opens it again. Opening,
  // it drops in below the Details button; closed, the button rings briefly, so both directions show which button
  // the panel belongs to.
  function setPanelOpen(on: boolean): void {
    if (!workspace || state.panelOpen === on) return;
    state.panelOpen = on;
    workspace.classList.toggle('is-panel-hidden', !on);
    if (panelToggle) {
      panelToggle.setAttribute('aria-pressed', String(on));
      panelToggle.title = on ? 'Hide the details panel' : 'Show the details panel';
      if (on) panelToggle.classList.remove('is-nudged');
      else replayAnimation(panelToggle, 'is-nudged');
    }
    if (on) replayAnimation(panelElement, 'is-opening');
    if (cy) {
      hideTooltip();
      cy.resize();
    }
  }

  const onPanelToggleClick = (): void => setPanelOpen(!state.panelOpen);
  const onPanelToggleAnimationEnd = (): void => panelToggle?.classList.remove('is-nudged');
  const onPanelAnimationEnd = (event: AnimationEvent): void => {
    if (event.target instanceof HTMLElement) {
      event.target.classList.remove('is-opening');
    }
  };
  if (panelToggle) {
    panelToggle.addEventListener('click', onPanelToggleClick);
    panelToggle.addEventListener('animationend', onPanelToggleAnimationEnd);
    panelElement?.addEventListener('animationend', onPanelAnimationEnd);
  }

  // The page scrolls with the wheel: a plain wheel event is stopped before it reaches the map, which then zooms
  // only with Ctrl or ⌘ held (also what a trackpad pinch sends). Touch pinch-zoom is untouched. In the expanded
  // view there is no page to scroll, so the wheel zooms the map.
  const onWheel = (event: WheelEvent): void => {
    if (!cy) return;
    if (event.ctrlKey || event.metaKey || state.expanded) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    flashHint();
  };
  wheelHost?.addEventListener('wheel', onWheel, { capture: true, passive: false });

  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !cy || event.defaultPrevented || !root.isConnected) return;
    const target = event.target instanceof Element ? event.target : null;
    const typing = target?.closest('select, textarea, input:not([type="checkbox"])');
    if (typing && typing !== search) return;
    if (state.expanded) setExpanded(false);
    else if (viewMode === 'flows') clearFlow(true);
    else clear(true);
  };
  document.addEventListener('keydown', onDocumentKeydown);

  const unavailable = (data: QualityUnavailableData | null): void => {
    const unavailableText = query('#qualityUnavailableText');
    if (unavailableText) unavailableText.innerHTML = unavailableHtml(data);
    const unavailableBanner = query('#qualityUnavailable');
    if (unavailableBanner) unavailableBanner.hidden = false;
  };

  const onShotImgError = (event: Event): void => {
    const img = event.target instanceof HTMLImageElement ? event.target : null;
    if (!img) return;
    const thumb = img.closest<HTMLElement>('.quality-shot__thumb');
    if (thumb) {
      thumb.outerHTML =
        '<div class="quality-shot__badge"><i class="fas fa-desktop" aria-hidden="true"></i><span>Browser step</span></div>';
      return;
    }
    if (img.classList.contains('quality-story-card__img')) {
      img.remove();
    }
  };
  const onShotDialogClick = (event: MouseEvent): void => {
    if (event.target === shotDialog && shotDialog) {
      if (typeof shotDialog.close === 'function') shotDialog.close();
      else shotDialog.removeAttribute('open');
    }
  };
  mapStage?.addEventListener('error', onShotImgError, true);
  shotDialog?.addEventListener('click', onShotDialogClick);

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    abortController.abort();
    stopFlowPlayback();
    mapStage?.removeEventListener('error', onShotImgError, true);
    shotDialog?.removeEventListener('click', onShotDialogClick);
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    if (namingTimer !== null) {
      clearTimeout(namingTimer);
      namingTimer = null;
    }
    if (switchFrame !== null) {
      window.cancelAnimationFrame(switchFrame);
      switchFrame = null;
    }
    if (state.expanded) {
      document.documentElement.classList.remove('quality-scroll-locked');
      state.expanded = false;
    }
    search?.removeEventListener('input', onSearchInput);
    search?.removeEventListener('focus', onSearchFocus);
    search?.removeEventListener('blur', onSearchBlur);
    search?.removeEventListener('keydown', onSearchKeydown);
    searchResults?.removeEventListener('mousedown', onSearchResultsMousedown);
    searchResults?.removeEventListener('click', onSearchResultsClick);
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('input', onCovInput);
    root.removeEventListener('change', onCovChange);
    edgesToggle?.removeEventListener('change', onEdgesToggleChange);
    labelsToggle?.removeEventListener('change', onLabelsToggleChange);
    fitButton?.removeEventListener('click', onFitClick);
    if (workspace && expandButton) {
      expandButton.removeEventListener('click', onExpandClick);
      window.removeEventListener('resize', onWindowResize);
    }
    if (panelToggle) {
      panelToggle.removeEventListener('click', onPanelToggleClick);
      panelToggle.removeEventListener('animationend', onPanelToggleAnimationEnd);
      panelElement?.removeEventListener('animationend', onPanelAnimationEnd);
    }
    wheelHost?.removeEventListener('wheel', onWheel, { capture: true });
    document.removeEventListener('keydown', onDocumentKeydown);
    if (cy) {
      if (typeof cy.destroy === 'function') cy.destroy();
      cy = null;
    }
  }

  const loadData = (): Promise<QualityApiResponse> => {
    const apiUrl = root.dataset.apiUrl;
    if (!apiUrl || apiUrl === '/api/quality') {
      return fetchApi('/api/quality', null, { signal: abortController.signal });
    }
    return fetchJson<QualityApiResponse>(apiUrl, null, { signal: abortController.signal });
  };

  const ready: Promise<void> = (async () => {
    let data: QualityApiResponse;
    try {
      data = await loadData();
    } catch (error) {
      if (destroyed || isAbortError(error)) return;
      unavailable(null);
      return;
    }
    if (destroyed) return;
    if (!data.available) {
      unavailable(data);
      return;
    }

    const content = query('#qualityContent');
    if (content) content.hidden = false;
    context = createContext(data, state);
    dataFlows = data.data_flows ?? null;
    workflowCoverage = data.workflow_coverage ?? null;
    viewMode = hasFlowData() ? 'flows' : 'code';
    // Without a report there is still a map: a local `quality.py map` measures nothing.
    const local = data.source === 'local';
    const commit = data.revision
      ? ` for commit <code>${escapeHtml(String(data.revision).slice(0, 7))}</code>`
      : '';
    const eyebrow = query('#qualityRunEyebrow');
    if (eyebrow) eyebrow.textContent = local ? 'Measured on this computer' : 'Measured by CI';
    const runTitle = query('#qualityRunTitle');
    if (runTitle) runTitle.innerHTML = local ? 'Local run' : `CI results${commit}`;
    const warning = query('#qualityWarning');
    if (warning) warning.hidden = !local;
    // Until CI publishes this commit, the server shows the newest results it downloaded, of another commit.
    const outdated = !local && data.running_revision !== null && data.running_revision !== data.revision;
    const outdatedText = query('#qualityOutdatedText');
    if (outdatedText && outdated) {
      outdatedText.innerHTML =
        `Not up to date: this site runs commit <code>${escapeHtml(String(data.running_revision).slice(0, 7))}</code>, ` +
        'which has no CI results yet. They replace these a few minutes after its checks finish on GitHub.';
    }
    const outdatedBanner = query('#qualityOutdated');
    if (outdatedBanner) outdatedBanner.hidden = !outdated;
    const status = data.report ? runStatus(data.report) : { tone: 'warn', label: 'Map only' };
    const pill = query('#qualityRunStatus');
    if (pill) {
      pill.className = `quality-pill quality-pill--${status.tone}`;
      pill.textContent = status.label;
    }
    const summary = query('#qualitySummary');
    if (summary) summary.innerHTML = data.report ? summaryHtml(data) : '';
    root.querySelectorAll<HTMLElement>('[data-needs-report]').forEach((section) => {
      section.hidden = !data.report;
    });
    const checks = query('#qualityChecks');
    if (checks) checks.innerHTML = checksHtml(context.report);
    const table = query('#qualityTable');
    if (table) table.innerHTML = tableHtml(context);
    const figures = query('#qualityFigures');
    if (figures) figures.innerHTML = figuresHtml(context);
    const findingsEl = query('#qualityFindings');
    if (findingsEl) findingsEl.innerHTML = findingsHtml(context);
    const cleanupEl = query('#qualityCleanup');
    if (cleanupEl) cleanupEl.innerHTML = cleanupHtml(context);
    const blindSpotsEl = query('#qualityBlindSpots');
    if (blindSpotsEl) blindSpotsEl.innerHTML = blindSpotsHtml(context);
    renderWorkflowCoverage(true);

    const cytoscapeFactory = window.cytoscape;
    if (!cytoscapeFactory || !mapElement) {
      throw new Error('Cytoscape or #qualityMap container is unavailable');
    }
    const activeCy = cytoscapeFactory({
      container: mapElement,
      style: [...GRAPH_STYLE, ...DATA_FLOW_STYLE],
      minZoom: 0.15,
      maxZoom: 10,
      wheelSensitivity: 0.4,
      boxSelectionEnabled: false,
      autoungrabify: true,
    });
    cy = activeCy;
    // A click focuses: it fades the rest until Esc or a click on the background. A circle around dots is
    // background to a click; double-clicking it goes into it.
    activeCy.on('tap', (event) => {
      const target = event.target as cytoscape.Core | cytoscape.CollectionReturnValue;
      if (viewMode === 'flows') {
        if (isCyCore(target, activeCy) || target.data('kind') === 'df-col-header') {
          clearFlow(false);
        } else if (target.data('kind') === 'df-node') {
          selectFlowNode(target.id());
        } else if (target.data('kind') === 'df-edge') {
          selectFlowEdge(target.id());
        }
        return;
      }
      if (isCyCore(target, activeCy) || target.data('kind') === 'region') clear(false);
      else select(target);
    });
    activeCy.on('dbltap', 'node.module', (event) => {
      if (viewMode !== 'code') return;
      const target = event.target as cytoscape.NodeSingular;
      go('files', target.id());
    });
    activeCy.on('dbltap', 'node.region', (event) => {
      if (viewMode !== 'code') return;
      const target = event.target as cytoscape.NodeSingular;
      const regionId = String(target.data('region') ?? '');
      if (target.data('of') === 'file') showFunctionsOf(regionId);
      else go('symbols', regionId);
    });
    activeCy.on('dbltap', 'node.dot', (event) => {
      if (viewMode !== 'code') return;
      const target = event.target as cytoscape.NodeSingular;
      if (target.data('kind') === 'file') showFunctionsOf(target.id());
    });
    activeCy.on('dbltap', 'node.df-node', (event) => {
      if (viewMode !== 'flows') return;
      const target = event.target as cytoscape.NodeSingular;
      if (target.data('nodeKind') === 'workflow' && target.id().startsWith('trigger:')) {
        selectFlowWorkflow(target.id().slice('trigger:'.length));
      }
    });
    const hoverable = 'node.module, node.contract, node.dot, node.region, edge';
    activeCy.on('mouseover', hoverable, (event) => {
      mapElement.style.cursor = 'pointer';
      hoverStart(event.target as cytoscape.CollectionReturnValue);
    });
    activeCy.on('mouseout', hoverable, () => {
      mapElement.style.cursor = '';
      hoverEnd();
    });
    activeCy.on('mouseover', 'node.df-node', (event) => {
      mapElement.style.cursor = 'pointer';
      hoverStart(event.target as cytoscape.CollectionReturnValue);
    });
    activeCy.on('mouseout', 'node.df-node', () => {
      mapElement.style.cursor = '';
      hoverEnd();
    });
    activeCy.on('viewport', hideTooltip);
    activeCy.on('viewport', keepInView);
    activeCy.on('zoom', scheduleNames);
    render();
  })();

  return Object.assign(ready, { ready, destroy });
}

export const QualityDashboard = {
  createContext,
  init,
};
