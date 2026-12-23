/**
 * Code quality dashboard, the map: its colours, the Cytoscape elements and styles of each level and the legend under
 * it, and the context the dashboard renders from. Everything is built from a context and returned; nothing here
 * listens to the page.
 */
import type cytoscape from 'cytoscape';
import type {
  CodeMap,
  CodeMapFile,
  CodeMapModule,
  CodeMapSymbol,
  QualityApiResponse,
  QualityReport,
} from '../../types/api';
import {
  FILE_BUDGET,
  FONT,
  LAYER_GAP,
  NAMED_FONT,
  coverageOf,
  dotFont,
  indexBy,
  moduleColumns,
  type BoundaryFindings,
  type CleanupCandidates,
  type ColorBy,
  type CoverageMeasurement,
  type DotGraph,
  type DotLink,
  type MapLevel,
  type MapViewData,
  type ModuleLink,
  type Point,
  type SymbolDotNode,
} from './code-map';

export type QualityAvailableData = Extract<QualityApiResponse, { available: true }>;
export type QualityUnavailableData = Extract<QualityApiResponse, { available: false }>;

export interface QualityContextData {
  code_map: CodeMap;
  report?: QualityReport | null;
  source_urls?: Record<string, string>;
  shot_base_url?: string | null;
  run_url?: string | null;
  revision?: string | null;
  source?: 'ci' | 'local';
}

export interface DashboardState {
  level: MapLevel;
  module: string | null;
  modules: string[];
  colorBy: ColorBy;
  showEdges: boolean;
  showLabels: boolean;
  expanded: boolean;
  panelOpen: boolean;
}

export interface QualityContext {
  data: QualityContextData;
  moduleLinks: ModuleLink[];
  state: Partial<DashboardState>;
  report: Partial<QualityReport>;
  modules: Record<string, CodeMapModule>;
  files: Record<string, CodeMapFile>;
  symbols: Record<string, CodeMapSymbol>;
  owners: Record<string, string>;
  findings: BoundaryFindings;
  tidy: CleanupCandidates;
  colors: Record<string, string>;
  symbolGraph: DotGraph<SymbolDotNode>;
  symbolNodes: Record<string, SymbolDotNode>;
  moduleLines?: Record<string, number>;
  fileLinks?: DotLink[];
  views: Record<string, MapViewData>;
}

export type QualityNodeData = {
  id: string;
  kind: 'module' | 'contract' | 'region' | 'region-label' | 'file' | 'symbol';
  label?: string;
  size?: number;
  color?: string;
  region?: string;
  of?: 'file' | 'module';
  count?: number;
  module?: string;
  file?: string;
  font?: number;
  labelFont?: number;
};

export type QualityEdgeData = {
  id: string;
  source: string;
  target: string;
  kind: 'contract-link' | 'module-link' | 'dot-link' | 'clone';
  width?: number;
  arc?: number;
  label?: string;
  kinds?: string;
  clone?: number;
};

export type QualityNodeElement = {
  group: 'nodes';
  classes: string;
  position?: Point;
  data: QualityNodeData;
};

export type QualityEdgeElement = {
  group: 'edges';
  classes: string;
  data: QualityEdgeData;
};

export type QualityElementDefinition = QualityNodeElement | QualityEdgeElement;

// Canvas styles cannot read CSS variables: these are the palette values of tokens.css.
const NAVY = '#174092';
const GREEN = '#4caf50';
const PURPLE = '#6b21a8';
const INK = '#111111';
const MUTED = '#6c757d';

/** `color` at `share` of full strength over white: a lighter shade without a new palette colour. */
function tint(color: string, share: number): string {
  const channel = (offset: number): number =>
    Math.round(parseInt(color.slice(offset, offset + 2), 16) * share + 255 * (1 - share));
  return `#${[1, 3, 5].map((offset) => channel(offset).toString(16).padStart(2, '0')).join('')}`;
}

interface RepositoryMeta {
  label: string;
  color: string;
}

// The documentation's system diagrams use the same colours: green for the engine, navy for the application.
export const REPOSITORIES: Record<string, RepositoryMeta> = {
  engine: { label: 'Matching engine', color: GREEN },
  app: { label: 'Review application', color: NAVY },
};

// Coverage in steps of 10%: pale navy for little, full navy for all.
const COVERAGE_RAMP = Array.from({ length: 10 }, (_, step) =>
  tint(NAVY, 0.14 + (0.86 * step) / 9),
);
const NOT_MEASURED_COLOR = '#e9ecef';
// The same values as the --color-quality-* tokens.
const EDGE_COLORS = {
  declared: MUTED,
  undeclared: '#e08e0b',
  unused: '#adb5bd',
  internal: '#ced4da',
  crossing: NAVY,
  contract: PURPLE,
  clone: INK,
} as const;

const LINK_KINDS: Record<string, string> = {
  imports: 'imports',
  uses: 'names imported or referenced',
  calls: 'calls',
  loads: 'script loads',
  requests: 'HTTP requests',
  renders: 'templates rendered',
  extends: 'templates extended',
  includes: 'templates included',
  links: 'links to pages',
};

const ARC = 0.42;

function coverageColor(measurement: CoverageMeasurement | null | undefined): string {
  const value = coverageOf(measurement);
  if (value === null) return NOT_MEASURED_COLOR;
  const index = Math.max(0, Math.min(COVERAGE_RAMP.length - 1, Math.floor(value / 10)));
  return COVERAGE_RAMP[index] ?? NOT_MEASURED_COLOR;
}

/**
 * The colour of a module, or of one of its files or functions when `fileId` is given. `colors` gives each
 * module its own colour; coverage is the file's own when the report has it.
 */
export function nodeColor(
  module: Pick<CodeMapModule, 'id' | 'repository'> | null | undefined,
  report: Pick<Partial<QualityReport>, 'modules' | 'files'> | null | undefined,
  colorBy: ColorBy,
  colors?: Record<string, string> | null,
  fileId?: string | null,
): string {
  if (!module) return NOT_MEASURED_COLOR;
  if (colorBy === 'repository') return REPOSITORIES[module.repository]?.color ?? NOT_MEASURED_COLOR;
  if (colorBy === 'coverage') {
    const measurement = fileId
      ? report?.files?.[fileId]
      : report?.modules?.[module.id]?.coverage;
    return coverageColor(measurement);
  }
  return colors?.[module.id] ?? NOT_MEASURED_COLOR;
}

function edgeWidth(count: number): number {
  return Math.min(4.5, 1.2 + 0.55 * Math.log2(1 + count));
}

export function kindsText(kinds: Record<string, number>): string {
  return Object.keys(LINK_KINDS)
    .filter((kind) => Boolean(kinds[kind]))
    .map((kind) => `${kinds[kind]} ${LINK_KINDS[kind]}`)
    .join(', ');
}

/**
 * The elements of one level. Modules: each module's circle, filled, the references between modules as arcs and the
 * contracts between the repositories. Files and Functions: a light circle for each region, a module or a file,
 * and in it a dot for each file or function with the links between dots as thin lines. Files also draws each pair
 * of copied blocks as a dashed line between its two files.
 */
export function mapElements(
  context: QualityContext,
  state: Pick<DashboardState, 'level' | 'colorBy'> & Partial<Pick<DashboardState, 'module'>>,
  view: MapViewData,
): QualityElementDefinition[] {
  const codeMap = context.data.code_map;
  const color = (moduleId: string, fileId?: string): string =>
    nodeColor(context.modules[moduleId], context.report, state.colorBy, context.colors, fileId);
  const labels: QualityNodeElement[] = view.regions.map((region) => ({
    group: 'nodes',
    classes: 'region-label',
    position: { x: region.x, y: region.y - region.r },
    data: { id: `region-label:${region.id}`, kind: 'region-label', label: region.label },
  }));
  if (state.level === 'modules') {
    const columns = moduleColumns(codeMap);
    const at = indexBy(view.regions, 'id');
    const elements: QualityElementDefinition[] = view.regions
      .map(
        (region): QualityNodeElement => ({
          group: 'nodes',
          classes: 'module',
          position: { x: region.x, y: region.y },
          data: { id: region.id, kind: 'module', size: 2 * region.r, color: color(region.id) },
        }),
      )
      .concat(labels);
    const taken = new Set<number>();
    (codeMap.contracts ?? []).forEach((contract) => {
      const ends = contract.producers.concat(contract.consumers).filter((id) => Boolean(at[id]));
      if (!ends.length) return;
      const id = `contract:${contract.id}`;
      // Between the columns it joins, and never on another contract.
      const x = Math.round(ends.reduce((sum, end) => sum + (at[end]?.x ?? 0), 0) / ends.length);
      let y = Math.round(ends.reduce((sum, end) => sum + (at[end]?.y ?? 0), 0) / ends.length);
      while (taken.has(y)) y += 2 * LAYER_GAP;
      taken.add(y);
      elements.push({
        group: 'nodes',
        classes: 'contract',
        position: { x, y },
        data: { id, label: contract.title, kind: 'contract' },
      });
      ends.forEach((end) =>
        elements.push({
          group: 'edges',
          classes: 'contract-link',
          data: { id: `${id}~${end}`, source: end, target: id, kind: 'contract-link' },
        }),
      );
    });
    // A declared dependency without code is always drawn: it should not exist, so it is there to be seen and removed.
    context.moduleLinks.forEach((link) => {
      const sourceRegion = at[link.source];
      const targetRegion = at[link.target];
      if (!sourceRegion || !targetRegion) return;
      const length = Math.hypot(
        targetRegion.x - sourceRegion.x,
        targetRegion.y - sourceRegion.y,
      );
      // A positive arc bends to the right of its direction: for a reference that follows the layering, down
      // the first column, that is outwards. One that goes against the layering bends the other way, inwards.
      const sourceCol = columns[link.source];
      const targetCol = columns[link.target];
      const away = sourceCol === targetCol ? (sourceCol ? -1 : 1) : 0;
      elements.push({
        group: 'edges',
        classes: `module-link ${link.count === 0 ? 'unused' : link.declared ? 'declared' : 'undeclared'}`,
        data: {
          id: `link:${link.source}>${link.target}`,
          source: link.source,
          target: link.target,
          kind: 'module-link',
          width: link.count ? edgeWidth(link.count) : 1.2,
          arc: Math.round(away * ARC * length),
          label: link.count ? String(link.count) : '',
        },
      });
    });
    return elements;
  }
  const elements: QualityElementDefinition[] = view.regions
    .map(
      (region): QualityNodeElement => ({
        group: 'nodes',
        classes: 'region',
        position: { x: region.x, y: region.y },
        data: {
          id: `region:${region.id}`,
          kind: 'region',
          region: region.id,
          of: region.of,
          size: 2 * region.r,
          count: region.count,
        },
      }),
    )
    .concat(labels);
  view.graph.nodes.forEach((node) => {
    const position = view.positions[node.id];
    elements.push({
      group: 'nodes',
      classes: `dot${node.unused ? ' unused' : ''}${node.large ? ' large' : ''}`,
      ...(position ? { position } : {}),
      data: {
        id: node.id,
        label: node.name,
        kind: node.kind,
        module: node.module,
        file: node.file,
        size: node.size,
        font: dotFont(node.size),
        color: color(node.module, node.file),
      },
    });
  });
  // On Files a line that would run through a third module goes around it instead, on the side the dependency
  // between the two modules takes on Modules. Straight, every such line would run down the middle of the column.
  const columns = moduleColumns(codeMap);
  const owner = Object.fromEntries(view.graph.nodes.map((node) => [node.id, node.module]));
  const around = (link: DotLink): number => {
    const a = owner[link.source];
    const b = owner[link.target];
    if (state.level !== 'files' || !a || !b || a === b || columns[a] !== columns[b]) return 0;
    const from = view.positions[link.source];
    const to = view.positions[link.target];
    if (!from || !to) return 0;
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const through = view.regions.some((region) => {
      if (region.id === a || region.id === b) return false;
      const along = Math.max(
        0,
        Math.min(
          1,
          ((region.x - from.x) * (to.x - from.x) + (region.y - from.y) * (to.y - from.y)) /
            (length * length),
        ),
      );
      return (
        Math.hypot(from.x + along * (to.x - from.x) - region.x, from.y + along * (to.y - from.y) - region.y) <
        region.r
      );
    });
    return through ? Math.round((columns[a] ? -1 : 1) * ARC * length) : 0;
  };
  view.graph.links.forEach((link) => {
    const arc = around(link);
    elements.push({
      group: 'edges',
      classes:
        'dot-link ' +
        (!link.crossing ? 'internal' : link.declared ? 'crossing' : 'crossing undeclared') +
        (arc ? ' around' : ''),
      data: {
        id: `dot-link:${link.source}>${link.target}`,
        source: link.source,
        target: link.target,
        kind: 'dot-link',
        kinds: kindsText(link.kinds),
        arc,
      },
    });
  });
  if (state.level === 'files') {
    (codeMap.clones ?? []).forEach((clone, index) => {
      const first = clone.files[0];
      const second = clone.files[1];
      if (!first || !second || first === second || !view.positions[first] || !view.positions[second]) {
        return;
      }
      elements.push({
        group: 'edges',
        classes: 'clone',
        data: { id: `clone:${index}`, source: first, target: second, kind: 'clone', clone: index },
      });
    });
  }
  return elements;
}

function numericData(element: cytoscape.NodeSingular | cytoscape.EdgeSingular, key: string, fallback = 0): number {
  const value: unknown = element.data(key);
  return typeof value === 'number' ? value : fallback;
}

export const GRAPH_STYLE: cytoscape.StylesheetJson = [
  {
    selector: 'node',
    style: {
      'font-family': FONT,
      color: INK,
      'font-size': 12,
      'transition-property': 'opacity',
      'transition-duration': 150,
    },
  },
  {
    selector: 'edge',
    style: {
      'curve-style': 'straight',
      'target-arrow-shape': 'triangle',
      'arrow-scale': 0.8,
      'line-color': EDGE_COLORS.declared,
      'target-arrow-color': EDGE_COLORS.declared,
      'line-opacity': 0.55,
      'transition-property': 'opacity, line-opacity',
      'transition-duration': 150,
    },
  },
  // Modules level: a filled circle for each module, and one arc for each pair of modules whose code is linked.
  {
    selector: 'node.module',
    style: {
      shape: 'ellipse',
      width: 'data(size)',
      height: 'data(size)',
      'background-color': 'data(color)',
      'border-width': 0,
      label: '',
      'underlay-color': NAVY,
      'underlay-opacity': 0,
      'underlay-padding': 8,
      'underlay-shape': 'ellipse',
      'z-index-compare': 'manual',
      'z-index': 0,
    },
  },
  {
    selector: 'node.contract',
    style: {
      shape: 'diamond',
      width: 30,
      height: 30,
      'background-color': PURPLE,
      label: 'data(label)',
      'text-valign': 'bottom',
      'text-margin-y': 6,
      'text-wrap': 'wrap',
      'text-max-width': '190px',
      'font-size': 22,
      'font-weight': 600,
      color: PURPLE,
      'text-background-color': '#ffffff',
      'text-background-opacity': 0.9,
      'text-background-padding': '2px',
      'text-background-shape': 'roundrectangle',
    },
  },
  {
    selector: 'edge.module-link',
    style: {
      width: 'data(width)',
      'curve-style': 'unbundled-bezier',
      'control-point-distances': (edge: cytoscape.EdgeSingular) => numericData(edge, 'arc'),
      'control-point-weights': 0.5,
      'line-opacity': 0.7,
    },
  },
  {
    selector: 'edge.unused',
    style: {
      'line-color': EDGE_COLORS.unused,
      'target-arrow-color': EDGE_COLORS.unused,
      'line-style': 'dotted',
      'line-opacity': 0.9,
    },
  },
  {
    selector: 'edge.undeclared',
    style: {
      'line-color': EDGE_COLORS.undeclared,
      'target-arrow-color': EDGE_COLORS.undeclared,
      'line-style': 'dashed',
      'line-dash-pattern': [7, 4],
      'line-opacity': 0.9,
    },
  },
  {
    selector: 'edge.contract-link',
    style: {
      width: 1.5,
      'line-color': EDGE_COLORS.contract,
      'line-style': 'dotted',
      'target-arrow-shape': 'none',
      'line-opacity': 0.6,
    },
  },
  // Files and Functions levels. Only dots marked .labelled show their name, which the script sets from the zoom
  // (LABEL_PX), so at first only the largest dots are named and more names appear when zoomed in, at most
  // LABEL_MAX_PX tall. Lines are thin and faint, and let clicks through to the dots.
  {
    selector: 'node.dot',
    style: {
      shape: 'ellipse',
      width: 'data(size)',
      height: 'data(size)',
      'background-color': 'data(color)',
      'border-width': 0,
      label: '',
      'font-size': 'data(font)',
      'font-weight': 600,
      color: INK,
      'text-valign': 'bottom',
      'text-halign': 'center',
      'text-margin-y': 1,
      'text-outline-color': '#ffffff',
      'text-outline-width': 1.5,
      'text-outline-opacity': 0.9,
      'z-index-compare': 'manual',
      'z-index': (node: cytoscape.NodeSingular) => 2 + Math.round(numericData(node, 'size')),
      'underlay-color': NAVY,
      'underlay-opacity': 0,
      'underlay-padding': 3,
      'underlay-shape': 'ellipse',
      'transition-duration': 0,
    },
  },
  // A function nothing mentions is hollow; a file over the size budget is ringed.
  {
    selector: 'node.dot.unused',
    style: {
      'background-color': '#ffffff',
      'border-width': 1.4,
      'border-color': 'data(color)',
    },
  },
  {
    selector: 'node.dot.large',
    style: {
      'outline-width': 1.5,
      'outline-color': INK,
      'outline-opacity': 0.7,
      'outline-offset': 2,
    },
  },
  // A named dot is drawn above the unnamed ones, so no dot covers a name.
  {
    selector: 'node.dot.labelled',
    style: {
      label: 'data(label)',
      'font-size': (node: cytoscape.NodeSingular) =>
        numericData(node, 'labelFont') || numericData(node, 'font'),
      'z-index': (node: cytoscape.NodeSingular) => 500 + Math.round(numericData(node, 'size')),
    },
  },
  {
    selector: 'node.dot.above',
    style: { 'text-valign': 'top', 'text-margin-y': -1 },
  },
  {
    selector: 'node.dot.unlabelled',
    style: { label: '' },
  },
  {
    selector: 'edge.dot-link',
    style: {
      'curve-style': 'haystack',
      'haystack-radius': 0,
      width: 0.6,
      'line-color': EDGE_COLORS.unused,
      'line-style': 'solid',
      'line-opacity': 0.4,
      'target-arrow-shape': 'none',
      events: 'no',
      'transition-duration': 0,
      'z-index-compare': 'manual',
      'z-index': 1,
    },
  },
  {
    selector: 'edge.dot-link.hidden',
    style: { display: 'none' },
  },
  {
    selector: 'edge.clone',
    style: {
      width: 1.6,
      'line-color': EDGE_COLORS.clone,
      'line-style': 'dashed',
      'line-dash-pattern': [3, 3],
      'line-opacity': 0.75,
      'target-arrow-shape': 'none',
      'z-index-compare': 'manual',
      'z-index': 400,
    },
  },
  // Regions: a light circle under each module's or file's dots, below the lines; its name, placed like the dots'
  // names, sits on top of everything on the circle's edge.
  {
    selector: 'node.region',
    style: {
      shape: 'ellipse',
      width: 'data(size)',
      height: 'data(size)',
      'background-color': '#f8f9fa',
      'background-opacity': 1,
      'border-width': 0.75,
      'border-color': EDGE_COLORS.internal,
      label: '',
      'z-index-compare': 'manual',
      'z-index': 0,
      'underlay-shape': 'ellipse',
      'transition-duration': 0,
    },
  },
  {
    selector: 'node.region.hover',
    style: {
      'background-color': NOT_MEASURED_COLOR,
      'border-width': 1.5,
      'border-color': MUTED,
      'underlay-opacity': 0,
    },
  },
  {
    selector: 'node.region-label',
    style: {
      shape: 'ellipse',
      width: 1,
      height: 1,
      'background-opacity': 0,
      'border-width': 0,
      label: '',
      events: 'no',
      'font-weight': 700,
      color: MUTED,
      'text-valign': 'center',
      'text-halign': 'center',
      'text-background-color': '#ffffff',
      'text-background-opacity': 0.92,
      'text-background-shape': 'roundrectangle',
      'text-background-padding': (node: cytoscape.NodeSingular) =>
        `${(numericData(node, 'labelFont') || 4) * 0.25}px`,
      'text-border-width': (node: cytoscape.NodeSingular) =>
        (numericData(node, 'labelFont') || 4) * 0.08,
      'text-border-color': EDGE_COLORS.internal,
      'text-border-opacity': 1,
      'z-index-compare': 'manual',
      'z-index': 2000,
      'transition-duration': 0,
    },
  },
  {
    selector: 'node.region-label.labelled',
    style: {
      label: 'data(label)',
      'font-size': (node: cytoscape.NodeSingular) => numericData(node, 'labelFont') || 4,
    },
  },
  // Focus, from a click: the rest of the map steps back but stays readable.
  {
    selector: '.faded',
    style: { opacity: 0.3 },
  },
  {
    selector: 'edge.lit',
    style: { 'line-opacity': 1, 'z-index': 10 },
  },
  {
    selector: 'edge.lit[label]',
    style: {
      label: 'data(label)',
      'font-family': FONT,
      'font-size': 11,
      'font-weight': 600,
      color: INK,
      'text-rotation': 'none',
      'text-background-color': '#ffffff',
      'text-background-opacity': 1,
      'text-background-padding': '3px',
      'text-background-shape': 'roundrectangle',
      'text-border-width': 1,
      'text-border-color': '#e5e7eb',
      'text-border-opacity': 1,
    },
  },
  // Hover only marks: a halo on the circle or dot and thicker lines of its own. Nothing else changes.
  {
    selector: 'node.module.hover',
    style: { 'underlay-opacity': 0.16 },
  },
  {
    selector: 'edge.hover',
    style: {
      width: (edge: cytoscape.EdgeSingular) => (numericData(edge, 'width') || 1.5) + 1.5,
      'line-opacity': 1,
      'z-index': 9,
    },
  },
  // A selected dot's own lines keep their meaning: grey inside its module, navy or orange across a boundary.
  {
    selector: 'edge.dot-link.lit, edge.dot-link.hover',
    style: {
      display: 'element',
      'curve-style': 'straight',
      'target-arrow-shape': 'triangle',
      'arrow-scale': 0.5,
      width: 1.1,
      'line-color': EDGE_COLORS.declared,
      'target-arrow-color': EDGE_COLORS.declared,
      'line-opacity': 0.85,
      'z-index': 10,
    },
  },
  {
    selector: 'edge.dot-link.lit.crossing',
    style: { 'line-color': NAVY, 'target-arrow-color': NAVY },
  },
  {
    selector: 'edge.dot-link.lit.undeclared',
    style: {
      'line-color': EDGE_COLORS.undeclared,
      'target-arrow-color': EDGE_COLORS.undeclared,
      'line-style': 'dashed',
      'line-dash-pattern': [5, 3],
    },
  },
  {
    selector: 'edge.dot-link.around',
    style: {
      'curve-style': 'unbundled-bezier',
      'control-point-distances': (edge: cytoscape.EdgeSingular) => numericData(edge, 'arc'),
      'control-point-weights': 0.5,
    },
  },
  // Faded dots drop their names, so the names of the selection and its neighbours stand out.
  {
    selector: 'node.dot.faded',
    style: { opacity: 0.16, label: '' },
  },
  {
    selector: 'edge.dot-link.faded',
    style: { opacity: 0.08 },
  },
  {
    selector: 'node.dot.named',
    style: {
      label: 'data(label)',
      'font-size': (node: cytoscape.NodeSingular) =>
        numericData(node, 'labelFont') || Math.max(numericData(node, 'font'), NAMED_FONT),
      'z-index': 1000,
    },
  },
  {
    selector: 'node.dot.hover',
    style: { 'border-width': 1.5, 'border-color': INK, 'underlay-opacity': 0.18 },
  },
  {
    selector: 'node:selected',
    style: { 'underlay-opacity': 0.3, 'underlay-padding': 6 },
  },
  {
    selector: 'edge:selected',
    style: { 'underlay-color': NAVY, 'underlay-opacity': 0.2, 'underlay-padding': 5 },
  },
  // Lines that have nothing to do with the modules in focus.
  {
    selector: 'edge.out',
    style: { display: 'none' },
  },
];

/** One line of short keys under the map, groups set apart by a thin rule; the panel's guide says the rest. */
export function legendHtml(
  state: Pick<DashboardState, 'level' | 'colorBy'> & Partial<Pick<DashboardState, 'module'>>,
): string {
  const items: string[] = [];
  const swatch = (color: string, label: string): string =>
    `<li><span class="quality-swatch" style="background:${color}" aria-hidden="true"></span>${label}</li>`;
  const line = (kind: string, label: string): string =>
    `<li><span class="quality-line quality-line--${kind}" aria-hidden="true"></span>${label}</li>`;
  const key = (kind: string, label: string): string =>
    `<li><span class="quality-key quality-key--${kind}" aria-hidden="true"></span>${label}</li>`;
  const rule = '<li class="quality-legend__rule" aria-hidden="true"></li>';
  if (state.colorBy === 'coverage') {
    items.push(
      `<li><span class="quality-ramp" style="background:linear-gradient(90deg,${COVERAGE_RAMP.join(',')})" aria-hidden="true"></span>Branch coverage 0–100%</li>`,
    );
    items.push(swatch(NOT_MEASURED_COLOR, 'Not measured'));
  } else if (state.colorBy === 'repository') {
    Object.entries(REPOSITORIES).forEach(([, repo]) =>
      items.push(swatch(repo.color, repo.label)),
    );
  } else {
    items.push('<li>Colour: module, as in the list</li>');
  }
  items.push(rule);
  if (state.level === 'modules') {
    items.push(line('declared', 'Declared dependency'));
    items.push(line('undeclared', 'Undeclared dependency'));
    items.push(line('unused', 'Declared, no code reference'));
    items.push(
      '<li><span class="quality-swatch quality-swatch--contract" aria-hidden="true"></span>Contract between repositories</li>',
    );
    items.push(rule);
    items.push('<li>Circle size: lines of code</li>');
    return items.join('');
  }
  items.push(
    key('region', state.level === 'symbols' && state.module ? 'Circle: a file' : 'Circle: a module'),
  );
  items.push('<li>Selected:</li>');
  items.push(line('declared', 'same module'));
  items.push(line('crossing', 'declared dependency'));
  items.push(line('undeclared', 'undeclared dependency'));
  items.push(rule);
  if (state.level === 'files') {
    items.push(line('clone', 'Copied code'));
    items.push(key('ring', `Over ${FILE_BUDGET.toLocaleString('en')} lines`));
    items.push(
      '<li><span class="quality-dots" aria-hidden="true"><span></span><span></span><span></span></span>Dot size: lines</li>',
    );
  } else {
    items.push(key('hollow', 'Nothing mentions it'));
    items.push(
      '<li><span class="quality-dots" aria-hidden="true"><span></span><span></span><span></span></span>Dot size: how many use it</li>',
    );
  }
  return items.join('');
}
