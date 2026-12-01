/**
 * Code quality dashboard, the code map: what the map of both repositories shows and where everything goes.
 *
 * Reads the code map of the quality evidence: the dependencies between modules, the findings, the graphs of files and
 * of functions, and the layout of each level. A module is a circle, at the same place on Modules and Files; it sits
 * above the modules it declares as dependencies. Nothing here touches the page.
 */
import type {
  CodeMap,
  CodeMapBlindSpots,
  CodeMapClone,
  CodeMapFile,
  CodeMapInterfaceEntry,
  CodeMapLink,
  CodeMapRoute,
  CodeMapSymbol,
} from '../../types/api';

export const FONT =
  '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';
// The --color-quality-module-1 to -10 tokens: a categorical palette for white, in the order that keeps neighbouring
// modules apart, including the last slot beside the first.
const MODULE_PALETTE = [
  '#2a78d6',
  '#eb6834',
  '#17a173',
  '#99631f',
  '#d6558a',
  '#c98500',
  '#6250d6',
  '#008300',
  '#0e93a8',
  '#e34948',
] as const;
// Modules and Files: the space between the module circles of a column, and between the columns of the two
// repositories. An arc between two modules bends away from its column by ARC of its length.
export const LAYER_GAP = 46;
const COLUMN_GAP = 300;
// The piles of module circles on the Functions level: how far above a dependency a module sits as a share of their
// radii, the room between piles, and how many places are tried for a circle on each side of where it wants to be.
const STACK_LIFT = 0.6;
const STACK_GAP = 60;
const STACK_STEPS = 400;
// A code file longer than this is listed as large and ringed on the Files level.
export const FILE_BUDGET = 1000;
const CODE_FILE = /\.(py|ts|tsx|js|mjs|cjs|css|html)$/;
// Dots: steps of the force layout, space between dots, how much larger than its dots a region's disc is, and the
// space between regions. Each dot keeps clear of the others by DOT_ROOM of its own radius, so zooming in opens
// gaps where lines and names show instead of only making the dots larger.
const LAYOUT_TICKS = 120;
const DOT_GAP = 1.6;
const DOT_ROOM = 0.6;
const DOT_SPREAD = 1.6;
const REGION_GAP = 10;
// A region's circle: this much wider than its outermost dot. Its name is REGION_LABEL_PX tall on screen.
const REGION_MARGIN = 5;
const REGION_LABEL_PX = 12;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SEARCH_LIMIT = 8;
// How close to the edges of the stage the map can be dragged, in pixels.
const PAN_MARGIN = 80;
// A dot's name shows once it is at least this tall on screen: at first only on the largest dots.
// Around a selection every name may show, at least NAMED_FONT map units tall.
const LABEL_PX = 10;
// The largest a name grows on screen: zoomed in, names keep this size and take less of the map, so more fit.
const LABEL_MAX_PX = 13;
export const NAMED_FONT = 9;

export type MapLevel = 'modules' | 'files' | 'symbols';
export type ColorBy = 'module' | 'criticality' | 'coverage' | 'repository';

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ModuleLink {
  source: string;
  target: string;
  count: number;
  kinds: Record<string, number>;
  links: CodeMapLink[];
  declared: boolean;
}

export interface PrivateInterfaceSymbol extends CodeMapInterfaceEntry {
  module: string;
}

export interface BoundaryFindings {
  undeclared: ModuleLink[];
  cycles: ModuleLink[];
  unused: ModuleLink[];
  privateNames: PrivateInterfaceSymbol[];
}

export interface NormalizedBlindSpots {
  unmatched: NonNullable<CodeMapBlindSpots['unmatched']>;
  dynamic: NonNullable<CodeMapBlindSpots['dynamic']>;
  sharedNames: NonNullable<CodeMapBlindSpots['shared_names']>;
}

export interface CleanupCandidates {
  unused: CodeMapSymbol[];
  unreached: CodeMapRoute[];
  clones: CodeMapClone[];
  large: CodeMapFile[];
}

export interface DotLink {
  source: string;
  target: string;
  count: number;
  kinds: Record<string, number>;
  crossing: boolean;
  declared: boolean;
}

export interface FileDotNode {
  id: string;
  kind: 'file';
  name: string;
  file: string;
  module: string;
  lines: number;
  size: number;
  group: string;
  large: boolean;
  line?: undefined;
  unused?: undefined;
}

export interface SymbolDotNode {
  id: string;
  kind: 'symbol';
  name: string;
  file: string;
  group: string;
  line: number;
  module: string;
  users: number;
  uses: number;
  size: number;
  unused: boolean;
  large?: undefined;
}

export type DotNode = FileDotNode | SymbolDotNode;

export interface DotGraph<N extends DotNode = DotNode> {
  nodes: N[];
  links: DotLink[];
}

export interface LayoutRegion {
  id: string;
  x: number;
  y: number;
  r: number;
  count: number;
}

export interface MapRegion extends LayoutRegion {
  of: 'file' | 'module';
  label: string;
}

export interface DotLayoutResult {
  positions: Record<string, Point>;
  regions: LayoutRegion[];
}

export interface DotLayoutOptions<N extends DotNode = DotNode> {
  ticks?: number;
  regionOf?: (node: N) => string;
  place?: (ids: string[], radii: number[]) => Point[];
}

export interface MapViewData {
  graph: DotGraph;
  positions: Record<string, Point>;
  regions: MapRegion[];
}

export interface MapViewContext {
  data: { code_map: CodeMap };
  symbolGraph: DotGraph<SymbolDotNode>;
  views: Record<string, MapViewData>;
}

export interface NameMatch {
  kind: 'symbol' | 'file';
  id: string;
  name: string;
  detail: string;
}

export interface LabelNodeInput {
  id: string;
  name: string;
  size: number;
}

export interface LabelRegionInput {
  id: string;
  label: string;
  x: number;
  y: number;
  r: number;
}

export interface LabelMapInput {
  graph: { nodes: readonly LabelNodeInput[] };
  positions: Record<string, Point>;
  regions?: readonly LabelRegionInput[];
}

export interface LabelPlacesOptions {
  measure?: (label: string, size: number) => number;
  only?: Set<string> | null;
  first?: string | null;
}

export interface LabelPlacement {
  id: string;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  font: number;
  above?: boolean;
}

export interface CoverageMeasurement {
  branches?: number | null;
  lines?: number | null;
}

export function shortName(moduleId: string): string {
  return moduleId.slice(moduleId.indexOf('.') + 1);
}

export function repositoryOf(fileId: string): string {
  return fileId.slice(0, fileId.indexOf(':'));
}

export function pathOf(fileId: string): string {
  return fileId.slice(fileId.indexOf(':') + 1);
}

export function baseName(fileId: string): string {
  const path = pathOf(fileId);
  return path.slice(path.lastIndexOf('/') + 1);
}

export function indexBy<T extends Record<K, string>, K extends keyof T>(
  rows: readonly T[],
  key: K,
): Record<string, T> {
  const index: Record<string, T> = {};
  for (const row of rows) {
    index[row[key]] = row;
  }
  return index;
}

export function fileOwners(codeMap: Pick<CodeMap, 'files'>): Record<string, string> {
  const owners: Record<string, string> = {};
  codeMap.files.forEach((file) => {
    owners[file.id] = file.module;
  });
  return owners;
}

/** A link to a page is listed with its file but draws no arrow: following a link does not use the page's code. */
export function drawn(link: Pick<CodeMapLink, 'kind'>): boolean {
  return link.kind !== 'links';
}

export function symbolFile(symbolId: string): string {
  return symbolId.slice(0, symbolId.lastIndexOf(':'));
}

export function symbolLine(symbolId: string): number {
  return Number(symbolId.slice(symbolId.lastIndexOf('@') + 1));
}

function declaredDependencies(codeMap: Pick<CodeMap, 'modules'>): Set<string> {
  const declared = new Set<string>();
  codeMap.modules.forEach((module) =>
    (module.dependencies ?? []).forEach((dependency) =>
      declared.add(`${module.id}>${dependency}`),
    ),
  );
  return declared;
}

export function addCount(target: Record<string, number>, key: string, count: number): void {
  target[key] = (target[key] ?? 0) + count;
}

export function plural(count: number, word: string, words?: string): string {
  return `${count} ${count === 1 ? word : (words ?? `${word}s`)}`;
}

/** Code references between modules, each marked as declared in the catalog or not. Declared dependencies without code have count 0. */
export function aggregateModuleLinks(
  codeMap: Pick<CodeMap, 'modules' | 'files' | 'links'>,
): ModuleLink[] {
  const owners = fileOwners(codeMap);
  const declared = declaredDependencies(codeMap);
  const result: Record<string, ModuleLink> = {};
  codeMap.links.filter(drawn).forEach((link) => {
    const source = owners[link.source];
    const target = owners[link.target];
    if (!source || !target || source === target) return;
    const key = `${source}>${target}`;
    let entry = result[key];
    if (!entry) {
      entry = { source, target, count: 0, kinds: {}, links: [], declared: declared.has(key) };
      result[key] = entry;
    }
    entry.count += link.count;
    addCount(entry.kinds, link.kind, link.count);
    entry.links.push(link);
  });
  declared.forEach((key) => {
    if (!result[key]) {
      const separator = key.indexOf('>');
      const source = key.slice(0, separator);
      const target = key.slice(separator + 1);
      result[key] = { source, target, count: 0, kinds: {}, links: [], declared: true };
    }
  });
  return Object.values(result).sort(
    (a, b) => b.count - a.count || (a.source + a.target).localeCompare(b.source + b.target),
  );
}

/** What the map shows about module boundaries, for the findings list and the overview. */
export function boundaryFindings(
  codeMap: Pick<CodeMap, 'interface'>,
  moduleLinks: readonly ModuleLink[],
): BoundaryFindings {
  const used = moduleLinks.filter((link) => link.count > 0);
  const keys = new Set(used.map((link) => `${link.source}>${link.target}`));
  const privateNames: PrivateInterfaceSymbol[] = [];
  const iface = codeMap.interface ?? {};
  Object.keys(iface)
    .sort()
    .forEach((moduleId) =>
      (iface[moduleId] ?? []).forEach((symbol) => {
        if (/^_[^_]/.test(symbol.name)) {
          privateNames.push({ ...symbol, module: moduleId });
        }
      }),
    );
  return {
    undeclared: used.filter((link) => !link.declared),
    cycles: used.filter(
      (link) => link.source < link.target && keys.has(`${link.target}>${link.source}`),
    ),
    unused: moduleLinks.filter((link) => link.count === 0),
    privateNames,
  };
}

/** Where reading the code is not enough: references that reach nothing, runtime URLs and ambiguous names. */
export function blindSpots(codeMap: Pick<CodeMap, 'blind_spots'>): NormalizedBlindSpots {
  const spots = codeMap.blind_spots ?? {};
  return {
    unmatched: spots.unmatched ?? [],
    dynamic: spots.dynamic ?? [],
    sharedNames: spots.shared_names ?? [],
  };
}

/**
 * What the map points at for cleaning up: functions and classes whose name nothing else in the code mentions,
 * routes nothing in the code reaches, blocks of code found twice, and code files longer than FILE_BUDGET lines,
 * longest first.
 */
export function cleanup(
  codeMap: Pick<CodeMap, 'files' | 'symbols' | 'routes' | 'clones'>,
): CleanupCandidates {
  return {
    unused: (codeMap.symbols ?? []).filter((symbol) => symbol.unused),
    unreached: (codeMap.routes ?? []).filter(
      (route) => !route.requested_by.length && !route.linked_by.length,
    ),
    clones: codeMap.clones ?? [],
    large: codeMap.files
      .filter((file) => CODE_FILE.test(file.id) && (file.lines ?? 0) > FILE_BUDGET)
      .sort((a, b) => (b.lines ?? 0) - (a.lines ?? 0) || a.id.localeCompare(b.id)),
  };
}

/** A module's level is one above its highest declared dependency in the same repository. */
export function moduleLevels(codeMap: Pick<CodeMap, 'modules'>): Record<string, number> {
  const modules = indexBy(codeMap.modules, 'id');
  const levels: Record<string, number> = {};
  function level(id: string, visiting: Set<string>): number {
    const cached = levels[id];
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    const mod = modules[id];
    if (!mod) return 0;
    visiting.add(id);
    const dependencies = (mod.dependencies ?? []).filter((dependency) => {
      const target = modules[dependency];
      return target !== undefined && target.repository === mod.repository;
    });
    const computed = dependencies.length
      ? 1 + Math.max(...dependencies.map((dependency) => level(dependency, visiting)))
      : 0;
    levels[id] = computed;
    return computed;
  }
  codeMap.modules.forEach((module) => level(module.id, new Set()));
  return levels;
}

function repositoriesOf(codeMap: Pick<CodeMap, 'modules'>): string[] {
  return Array.from(new Set(codeMap.modules.map((module) => module.repository))).sort();
}

/** The column of each module on the Modules and Files levels: one for each repository, the largest repository first. */
export function moduleColumns(codeMap: Pick<CodeMap, 'modules'>): Record<string, number> {
  const columns: Record<string, number> = {};
  repositoriesOf(codeMap)
    .map((repository) =>
      codeMap.modules
        .filter((module) => module.repository === repository)
        .map((module) => module.id),
    )
    .sort((a, b) => b.length - a.length)
    .forEach((ids, column) =>
      ids.forEach((id) => {
        columns[id] = column;
      }),
    );
  return columns;
}

/**
 * Centres for the module circles of `radii`, by module id. Each repository is a column; in it a module sits above
 * the modules it declares as dependencies, and modules of the same level sit side by side. The columns end at the
 * same bottom edge, where the modules that everything else depends on are.
 */
export function layeredCentres(
  codeMap: Pick<CodeMap, 'modules'>,
  radii: Record<string, number>,
): Record<string, Point> {
  const ids = Object.keys(radii).sort();
  if (!ids.length) return {};
  const levels = moduleLevels(codeMap);
  const columnOf = moduleColumns(codeMap);
  const columns: Array<Record<number, string[]> | undefined> = [];
  ids.forEach((id) => {
    const col = columnOf[id] ?? 0;
    let rows = columns[col];
    if (!rows) {
      rows = {};
      columns[col] = rows;
    }
    const lvl = levels[id] ?? 0;
    const row = rows[lvl] ?? (rows[lvl] = []);
    row.push(id);
  });
  const centres: Record<string, Point> = {};
  const heights: Array<number | undefined> = [];
  let left = 0;
  columns.forEach((rows, column) => {
    if (!rows) return;
    const rowValues = Object.values(rows).filter((row) => row.length > 0);
    if (!rowValues.length) return;
    const wide = (row: readonly string[]): number =>
      row.reduce((sum, id) => sum + 2 * (radii[id] ?? 0), 0) +
      Math.max(0, row.length - 1) * LAYER_GAP;
    const width = Math.max(...rowValues.map(wide));
    let y = 0;
    Object.keys(rows)
      .map(Number)
      .sort((a, b) => b - a)
      .forEach((level) => {
        const row = rows[level];
        if (!row || !row.length) return;
        const height = 2 * Math.max(...row.map((id) => radii[id] ?? 0));
        let x = left + (width - wide(row)) / 2;
        row.forEach((id) => {
          const r = radii[id] ?? 0;
          centres[id] = { x: x + r, y: y + height / 2 };
          x += 2 * r + LAYER_GAP;
        });
        y += height + LAYER_GAP;
      });
    heights[column] = y - LAYER_GAP;
    left += width + COLUMN_GAP;
  });
  const definedHeights = heights.filter((height): height is number => height !== undefined);
  if (!definedHeights.length) return centres;
  const tallest = Math.max(...definedHeights);
  Object.keys(centres).forEach((id) => {
    const centre = centres[id];
    const colHeight = heights[columnOf[id] ?? 0];
    if (centre && colHeight !== undefined) {
      centre.y += tallest - colHeight;
    }
  });
  return centres;
}

/**
 * The modules as the map stacks them: repository by repository, the largest first, and in each from the module on
 * top to the modules everything else depends on.
 */
export function moduleHierarchy(codeMap: Pick<CodeMap, 'modules'>): string[] {
  const levels = moduleLevels(codeMap);
  const columns = moduleColumns(codeMap);
  return codeMap.modules
    .map((module) => module.id)
    .sort(
      (a, b) =>
        (columns[a] ?? 0) - (columns[b] ?? 0) ||
        (levels[b] ?? 0) - (levels[a] ?? 0) ||
        a.localeCompare(b),
    );
}

interface PlacedDisc {
  id: string;
  x: number;
  height: number;
  r: number;
}

/**
 * Centres for the module circles of the Functions level, by module id. The circles are far larger than on the other
 * levels, so a column would be too tall: each repository is a pile instead. Its modules are dropped in from the
 * bottom level up; each comes to rest on the floor or on the ones below it, as low as it can while staying above
 * every module it declares as a dependency, and as close to them as it can. The piles stand on the same floor, in
 * the order of the columns.
 */
export function stackedCentres(
  codeMap: Pick<CodeMap, 'modules'>,
  radii: Record<string, number>,
  gap = REGION_GAP,
): Record<string, Point> {
  const allIds = Object.keys(radii).sort();
  if (!allIds.length) return {};
  const modules = indexBy(codeMap.modules, 'id');
  const levels = moduleLevels(codeMap);
  const columnOf = moduleColumns(codeMap);
  const piles: Array<string[] | undefined> = [];
  allIds.forEach((id) => {
    const col = columnOf[id] ?? 0;
    const pile = piles[col] ?? (piles[col] = []);
    pile.push(id);
  });
  const centres: Record<string, Point> = {};
  let left = 0;
  piles.forEach((ids) => {
    if (!ids || !ids.length) return;
    const span = ids.reduce((sum, id) => sum + 2 * (radii[id] ?? 0) + gap, 0);
    const placed: PlacedDisc[] = [];
    ids
      .sort(
        (a, b) =>
          (levels[a] ?? 0) - (levels[b] ?? 0) ||
          (radii[b] ?? 0) - (radii[a] ?? 0) ||
          a.localeCompare(b),
      )
      .forEach((id) => {
        const r = radii[id] ?? 0;
        const dependencies = modules[id]?.dependencies ?? [];
        const below = dependencies
          .map((dependency) => placed.find((disc) => disc.id === dependency))
          .filter((disc): disc is PlacedDisc => disc !== undefined);
        const wanted = below.length
          ? below.reduce((sum, disc) => sum + disc.x, 0) / below.length
          : 0;
        let best: PlacedDisc | null = null;
        for (let step = -STACK_STEPS; step <= STACK_STEPS; step++) {
          const x = wanted + (span * step) / STACK_STEPS;
          let height = r;
          placed.forEach((disc) => {
            const reach = r + disc.r + gap;
            if (Math.abs(x - disc.x) < reach) {
              height = Math.max(
                height,
                disc.height + Math.sqrt(reach * reach - (x - disc.x) * (x - disc.x)),
              );
            }
          });
          below.forEach((disc) => {
            height = Math.max(height, disc.height + (r + disc.r) * STACK_LIFT);
          });
          height = Math.round(height);
          if (
            !best ||
            height < best.height ||
            (height === best.height && Math.abs(x - wanted) < Math.abs(best.x - wanted))
          ) {
            best = { id, x, height, r };
          }
        }
        if (best) placed.push(best);
      });
    if (!placed.length) return;
    const start = Math.min(...placed.map((disc) => disc.x - disc.r));
    placed.forEach((disc) => {
      centres[disc.id] = { x: left + disc.x - start, y: -disc.height };
    });
    left += Math.max(...placed.map((disc) => disc.x + disc.r)) - start + STACK_GAP;
  });
  return centres;
}

/** The links between two files, summed over kinds, with whether each crosses a module border and is declared. */
export function fileLinks(codeMap: Pick<CodeMap, 'modules' | 'files' | 'links'>): DotLink[] {
  const owners = fileOwners(codeMap);
  const declared = declaredDependencies(codeMap);
  const pairs: Record<string, DotLink> = {};
  codeMap.links.filter(drawn).forEach((link) => {
    const source = owners[link.source];
    const target = owners[link.target];
    if (!source || !target) return;
    const key = `${link.source}>${link.target}`;
    let entry = pairs[key];
    if (!entry) {
      entry = {
        source: link.source,
        target: link.target,
        count: 0,
        kinds: {},
        crossing: source !== target,
        declared: source === target || declared.has(`${source}>${target}`),
      };
      pairs[key] = entry;
    }
    entry.count += link.count;
    addCount(entry.kinds, link.kind, link.count);
  });
  return Object.values(pairs);
}

/** Dot diameter of a file. The area grows with its lines, up to 3,000, so one generated file does not dwarf the rest. */
export function fileSize(lines: number): number {
  return Math.round((5 + 0.9 * Math.sqrt(Math.min(lines, 3000))) * 10) / 10;
}

/**
 * Every file as one node, sized by its lines; links join two files, summed over kinds. `group` is the file's
 * folder, so the files of a folder start side by side. A link to a page draws nothing, as on the other levels.
 */
export function fileDots(
  codeMap: Pick<CodeMap, 'modules' | 'files' | 'links'>,
): DotGraph<FileDotNode> {
  return {
    nodes: codeMap.files.map((file) => ({
      id: file.id,
      kind: 'file',
      name: baseName(file.id),
      file: file.id,
      module: file.module,
      lines: file.lines ?? 0,
      size: fileSize(file.lines ?? 0),
      group: file.id.slice(0, file.id.lastIndexOf('/') + 1),
      large: CODE_FILE.test(file.id) && (file.lines ?? 0) > FILE_BUDGET,
    })),
    links: fileLinks(codeMap),
  };
}

/**
 * Every function and class as one node. `users` counts the distinct functions and files that use it, `uses` the
 * functions it uses, and `size` is its dot's diameter; links join two functions, summed over kinds. A link to a page
 * draws nothing, as on the other levels.
 */
export function symbolGraph(
  codeMap: Pick<CodeMap, 'modules' | 'files' | 'symbols' | 'symbol_links'>,
): DotGraph<SymbolDotNode> {
  const owners = fileOwners(codeMap);
  const declared = declaredDependencies(codeMap);
  const symbols = (codeMap.symbols ?? []).filter((symbol) => Boolean(owners[symbol.file]));
  const known = indexBy(symbols, 'id');
  const users: Record<string, Set<string>> = {};
  const uses: Record<string, Set<string>> = {};
  const pairs: Record<string, DotLink> = {};
  (codeMap.symbol_links ?? []).filter(drawn).forEach((link) => {
    const target = known[link.target];
    if (!target || link.source === link.target) return;
    const targetUsers = users[link.target] ?? (users[link.target] = new Set());
    targetUsers.add(link.source);
    const source = known[link.source];
    if (!source) return;
    const sourceUses = uses[link.source] ?? (uses[link.source] = new Set());
    sourceUses.add(link.target);
    const sourceModule = owners[source.file] ?? '';
    const targetModule = owners[target.file] ?? '';
    const key = `${link.source}>${link.target}`;
    let entry = pairs[key];
    if (!entry) {
      entry = {
        source: link.source,
        target: link.target,
        count: 0,
        kinds: {},
        crossing: sourceModule !== targetModule,
        declared: sourceModule === targetModule || declared.has(`${sourceModule}>${targetModule}`),
      };
      pairs[key] = entry;
    }
    entry.count += link.count;
    addCount(entry.kinds, link.kind, link.count);
  });
  const setSize = (sets: Record<string, Set<string>>, id: string): number => sets[id]?.size ?? 0;
  return {
    nodes: symbols.map((symbol) => {
      const userCount = setSize(users, symbol.id);
      return {
        id: symbol.id,
        kind: 'symbol',
        name: symbol.name,
        file: symbol.file,
        group: symbol.file,
        line: symbol.line,
        module: owners[symbol.file] ?? '',
        users: userCount,
        uses: setSize(uses, symbol.id),
        size: symbolSize(userCount),
        unused: Boolean(symbol.unused),
      };
    }),
    links: Object.values(pairs),
  };
}

/**
 * One module's functions, to draw it alone: its functions and the links between them. A dot keeps the size its
 * users across every module give it, so it looks the same as on the whole map.
 */
export function moduleSymbolGraph(
  graph: DotGraph<SymbolDotNode>,
  moduleId: string,
): DotGraph<SymbolDotNode> {
  const nodes = graph.nodes.filter((node) => node.module === moduleId);
  const ids = new Set(nodes.map((node) => node.id));
  return {
    nodes,
    links: graph.links.filter((link) => ids.has(link.source) && ids.has(link.target)),
  };
}

/** Dot diameter of a function. The area grows with the number of users, so a dot used ten times is not ten times as wide. */
export function symbolSize(users: number): number {
  return Math.round((6 + 4.5 * Math.sqrt(users)) * 10) / 10;
}

/** Font size of a dot's name, in map units: a larger dot has a larger name, which shows from further away. */
export function dotFont(size: number): number {
  return Math.round((4 + size * 0.45) * 10) / 10;
}

/** Each module's colour: the palette in the order of the hierarchy, so the list beside the map runs through it. */
export function moduleColors(codeMap: Pick<CodeMap, 'modules'>): Record<string, string> {
  return Object.fromEntries(
    moduleHierarchy(codeMap).map((id, index) => [
      id,
      MODULE_PALETTE[index % MODULE_PALETTE.length] ?? '#2a78d6',
    ]),
  );
}

/**
 * Centres for discs of `radii` packed into one cluster with `gap` between them: the discs start side by side on
 * a ring, in the given order, and fall towards the middle until they touch, faster vertically so the cluster comes
 * out wider than tall, like the map. Discs do not deform, so the dots placed in them start without pressure;
 * neighbours on the ring mostly stay neighbours.
 */
export function packRegions(radii: readonly number[], gap = REGION_GAP): Point[] {
  const count = radii.length;
  if (!count) return [];
  const circumference = radii.reduce((sum, r) => sum + 2 * r + gap, 0) || 1;
  const ringRadius = circumference / (2 * Math.PI);
  let arc = 0;
  const centres: Point[] = radii.map((r) => {
    const angle = ((arc + r + gap / 2) / circumference) * 2 * Math.PI - Math.PI / 2;
    arc += 2 * r + gap;
    return {
      x: count > 1 ? Math.cos(angle) * ringRadius : 0,
      y: count > 1 ? Math.sin(angle) * ringRadius : 0,
    };
  });
  // The last steps only push discs apart, so none is left overlapping a neighbour.
  for (let step = 0; step < 300; step++) {
    if (step < 240) {
      centres.forEach((centre) => {
        centre.x *= 0.98;
        centre.y *= 0.96;
      });
    }
    for (let round = 0; round < 4; round++) {
      for (let a = 0; a < count; a++) {
        const centreA = centres[a];
        const rA = radii[a];
        if (!centreA || rA === undefined) continue;
        for (let b = a + 1; b < count; b++) {
          const centreB = centres[b];
          const rB = radii[b];
          if (!centreB || rB === undefined) continue;
          const dx = centreB.x - centreA.x;
          const dy = centreB.y - centreA.y;
          const distance = Math.sqrt(dx * dx + dy * dy) || 1e-6;
          const overlap = rA + rB + gap - distance;
          if (overlap <= 0) continue;
          // The smaller disc gives way more.
          const share = (rB * rB) / (rA * rA + rB * rB || 1);
          centreA.x -= (dx / distance) * overlap * share;
          centreA.y -= (dy / distance) * overlap * share;
          centreB.x += (dx / distance) * overlap * (1 - share);
          centreB.y += (dy / distance) * overlap * (1 - share);
        }
      }
    }
  }
  // Centred on the middle of the cluster's area.
  const area = radii.reduce((sum, r) => sum + r * r, 0) || 1;
  const middleX =
    centres.reduce((sum, centre, k) => {
      const r = radii[k] ?? 0;
      return sum + centre.x * r * r;
    }, 0) / area;
  const middleY =
    centres.reduce((sum, centre, k) => {
      const r = radii[k] ?? 0;
      return sum + centre.y * r * r;
    }, 0) / area;
  return centres.map((centre) => ({ x: centre.x - middleX, y: centre.y - middleY }));
}

/**
 * Places the dots of `graph` with a small force layout, run to the end before anything is drawn: `positions` by
 * node id, and `regions`, the circle around the dots of each region, largest first. `regionOf` gives a node's
 * region, its module unless told otherwise, and `place` the centres of the regions from their ids and radii:
 * packed into one round cloud unless told otherwise.
 *
 * Each region is a disc: its groups of dots, largest first, on a sunflower spiral, and each group's dots on a
 * smaller spiral around the group, so the functions of a file or the files of a folder start in one piece. Each
 * disc is held at its centre as a whole; links inside a region pull dots that use each other closer, and collisions
 * keep the dots apart, each with DOT_ROOM of its radius to spare. A last run of collisions alone parts the dots
 * that links still hold together. No dot leaves its disc, so regions never overlap; each circle drawn is centred on
 * its disc and just wider than its outermost dot. Collisions are found on a grid of cells as wide as the largest
 * pair of dots, so a step costs about as much as there are dots. There is no randomness: the same code map gives
 * the same map.
 */
export function dotLayout<N extends DotNode = DotNode>(
  graph: DotGraph<N>,
  options: DotLayoutOptions<N> = {},
): DotLayoutResult {
  const ticks = options.ticks === undefined ? LAYOUT_TICKS : options.ticks;
  const regionOf = options.regionOf ?? ((node: N) => node.module);
  const place = options.place ?? ((_ids: string[], radii: number[]) => packRegions(radii));
  // A region moves as a whole towards its anchor, so the pull does not crush it; each dot is held only lightly.
  const ANCHOR = 0.08;
  const HOLD = 0.008;
  const SETTLE = 0.6;
  const LINK_INSIDE = 0.3;
  const LINK_GAP = 8;
  const COLLIDE = 0.7;
  const FRICTION = 0.45;
  const ALPHA_END = 0.02;
  const SEPARATE_TICKS = 60;
  const count = graph.nodes.length;
  const positions: Record<string, Point> = {};
  if (!count) return { positions, regions: [] };
  const radius = new Float64Array(count);
  const room = new Float64Array(count);
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const vx = new Float64Array(count);
  const vy = new Float64Array(count);
  const region = new Int32Array(count);
  const index: Record<string, number> = {};
  const byRegion: Record<string, Record<string, number[]>> = {};
  graph.nodes.forEach((node, i) => {
    index[node.id] = i;
    const r = node.size / 2;
    radius[i] = r;
    room[i] = r * (1 + DOT_ROOM) + DOT_GAP;
    const regionKey = regionOf(node);
    const files = byRegion[regionKey] ?? (byRegion[regionKey] = {});
    const groupMembers = files[node.group] ?? (files[node.group] = []);
    groupMembers.push(i);
  });
  const footprint = (i: number): number => {
    const rm = room[i] ?? 0;
    return Math.PI * rm * rm * DOT_SPREAD;
  };
  // By name, so a folder stays together.
  const ring = Object.keys(byRegion).sort();
  const discs: Record<string, number> = {};
  ring.forEach((regionId) => {
    const files = byRegion[regionId];
    if (!files) return;
    let area = 0;
    Object.keys(files)
      .sort((a, b) => (files[b]?.length ?? 0) - (files[a]?.length ?? 0) || a.localeCompare(b))
      .forEach((file, fileIndex) => {
        const members = (files[file] ?? []).sort(
          (a, b) =>
            (graph.nodes[b]?.size ?? 0) - (graph.nodes[a]?.size ?? 0) ||
            (graph.nodes[a]?.line ?? 0) - (graph.nodes[b]?.line ?? 0),
        );
        const fileArea = members.reduce((sum, i) => sum + footprint(i), 0);
        const distance = fileIndex ? Math.sqrt((area + fileArea / 2) / Math.PI) : 0;
        let inner = 0;
        members.forEach((i, k) => {
          const fp = footprint(i);
          const at = k ? Math.sqrt((inner + fp / 2) / Math.PI) : 0;
          inner += fp;
          x[i] = Math.cos(fileIndex * GOLDEN_ANGLE) * distance + Math.cos(k * GOLDEN_ANGLE) * at;
          y[i] = Math.sin(fileIndex * GOLDEN_ANGLE) * distance + Math.sin(k * GOLDEN_ANGLE) * at;
        });
        area += fileArea;
      });
    discs[regionId] = Math.sqrt(area / Math.PI);
  });
  // The circles drawn, a margin wider than the discs, are what is packed, so neighbouring circles keep REGION_GAP apart.
  const centres = place(
    ring,
    ring.map((regionId) => (discs[regionId] ?? 0) + REGION_MARGIN),
  );
  const anchorX = Float64Array.from(centres, (centre) => centre.x);
  const anchorY = Float64Array.from(centres, (centre) => centre.y);
  const discRadius = Float64Array.from(ring, (regionId) => discs[regionId] ?? 0);
  ring.forEach((regionId, m) => {
    const files = byRegion[regionId];
    if (!files) return;
    const ax = anchorX[m] ?? 0;
    const ay = anchorY[m] ?? 0;
    Object.values(files).forEach((members) =>
      members.forEach((i) => {
        x[i] = (x[i] ?? 0) + ax;
        y[i] = (y[i] ?? 0) + ay;
        region[i] = m;
      }),
    );
  });

  // Only links inside a region pull: held in its disc, a dot pulled towards another region would only pile up on
  // the disc's edge.
  const links = graph.links.filter((link) => {
    const src = index[link.source];
    const tgt = index[link.target];
    return src !== undefined && tgt !== undefined && region[src] === region[tgt];
  });
  const sources = new Int32Array(links.length);
  const targets = new Int32Array(links.length);
  const degree = new Float64Array(count);
  links.forEach((link, k) => {
    const src = index[link.source] ?? 0;
    const tgt = index[link.target] ?? 0;
    sources[k] = src;
    targets[k] = tgt;
    degree[src] = (degree[src] ?? 0) + 1;
    degree[tgt] = (degree[tgt] ?? 0) + 1;
  });
  // As in d3-force: a link moves the end with fewer links more, and a busy node is held by each link less.
  const strength = new Float64Array(links.length);
  const bias = new Float64Array(links.length);
  const rest = new Float64Array(links.length);
  links.forEach((_link, k) => {
    const source = sources[k] ?? 0;
    const target = targets[k] ?? 0;
    const degSource = degree[source] ?? 1;
    const degTarget = degree[target] ?? 1;
    strength[k] = LINK_INSIDE / Math.min(degSource, degTarget);
    bias[k] = degSource / (degSource + degTarget);
    rest[k] = (room[source] ?? 0) + (room[target] ?? 0) + LINK_GAP;
  });

  let reach = 0;
  for (let i = 0; i < count; i++) reach = Math.max(reach, room[i] ?? 0);
  const cellOf = new Int32Array(count);
  const byCell = new Int32Array(count);

  function collide(): void {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let i = 0; i < count; i++) {
      const px = (x[i] ?? 0) + (vx[i] ?? 0);
      const py = (y[i] ?? 0) + (vy[i] ?? 0);
      left = Math.min(left, px);
      right = Math.max(right, px);
      top = Math.min(top, py);
      bottom = Math.max(bottom, py);
    }
    // Cells at least as wide as the widest pair of touching dots, and never more than 512 a side.
    const cell = Math.max(2 * reach, (right - left) / 512, (bottom - top) / 512);
    const columns = Math.floor((right - left) / cell) + 1;
    const rows = Math.floor((bottom - top) / cell) + 1;
    const start = new Int32Array(columns * rows + 1);
    for (let i = 0; i < count; i++) {
      const cellIdx =
        Math.floor(((x[i] ?? 0) + (vx[i] ?? 0) - left) / cell) +
        Math.floor(((y[i] ?? 0) + (vy[i] ?? 0) - top) / cell) * columns;
      cellOf[i] = cellIdx;
      start[cellIdx + 1] = (start[cellIdx + 1] ?? 0) + 1;
    }
    for (let c = 0; c < columns * rows; c++) {
      start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
    }
    const fill = start.slice();
    for (let i = 0; i < count; i++) {
      const cellIdx = cellOf[i] ?? 0;
      const slot = fill[cellIdx] ?? 0;
      fill[cellIdx] = slot + 1;
      byCell[slot] = i;
    }
    for (let i = 0; i < count; i++) {
      const px = (x[i] ?? 0) + (vx[i] ?? 0);
      const py = (y[i] ?? 0) + (vy[i] ?? 0);
      const cellIdx = cellOf[i] ?? 0;
      const column = cellIdx % columns;
      const row = (cellIdx - column) / columns;
      const roomI = room[i] ?? 0;
      const radiusI = radius[i] ?? 0;
      for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++) {
        for (let c = Math.max(0, column - 1); c <= Math.min(columns - 1, column + 1); c++) {
          const from = start[r * columns + c] ?? 0;
          const to = start[r * columns + c + 1] ?? 0;
          for (let s = from; s < to; s++) {
            const j = byCell[s] ?? 0;
            if (j <= i) continue;
            let dx = px - (x[j] ?? 0) - (vx[j] ?? 0);
            let dy = py - (y[j] ?? 0) - (vy[j] ?? 0);
            const least = roomI + (room[j] ?? 0);
            let length = dx * dx + dy * dy;
            if (length >= least * least) continue;
            if (!length) {
              dx = (j - i) * 1e-3;
              dy = 1e-3;
              length = dx * dx + dy * dy;
            }
            length = Math.sqrt(length);
            const push = ((least - length) / length) * COLLIDE;
            // The smaller dot gives way more.
            const radiusJ = radius[j] ?? 0;
            const share = (radiusJ * radiusJ) / (radiusI * radiusI + radiusJ * radiusJ);
            vx[i] = (vx[i] ?? 0) + dx * push * share;
            vy[i] = (vy[i] ?? 0) + dy * push * share;
            vx[j] = (vx[j] ?? 0) - dx * push * (1 - share);
            vy[j] = (vy[j] ?? 0) - dy * push * (1 - share);
          }
        }
      }
    }
  }

  /** Moves each dot by its velocity, slowed by `friction`; a dot that would leave its disc stays on its edge. */
  function move(friction: number): void {
    for (let i = 0; i < count; i++) {
      const nextVx = (vx[i] ?? 0) * (1 - friction);
      const nextVy = (vy[i] ?? 0) * (1 - friction);
      vx[i] = nextVx;
      vy[i] = nextVy;
      let nextX = (x[i] ?? 0) + nextVx;
      let nextY = (y[i] ?? 0) + nextVy;
      const m = region[i] ?? 0;
      const ax = anchorX[m] ?? 0;
      const ay = anchorY[m] ?? 0;
      const dx = nextX - ax;
      const dy = nextY - ay;
      const limit = Math.max(0, (discRadius[m] ?? 0) - (radius[i] ?? 0));
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > limit) {
        nextX = ax + (dx / distance) * limit;
        nextY = ay + (dy / distance) * limit;
      }
      x[i] = nextX;
      y[i] = nextY;
    }
  }

  const centreX = new Float64Array(ring.length);
  const centreY = new Float64Array(ring.length);
  const regionSize = new Float64Array(ring.length);
  for (let i = 0; i < count; i++) {
    const m = region[i] ?? 0;
    regionSize[m] = (regionSize[m] ?? 0) + 1;
  }
  for (let tick = 0; tick < ticks; tick++) {
    const alpha = Math.pow(ALPHA_END, tick / Math.max(1, ticks - 1));
    centreX.fill(0);
    centreY.fill(0);
    for (let i = 0; i < count; i++) {
      const m = region[i] ?? 0;
      const size = regionSize[m] ?? 1;
      centreX[m] = (centreX[m] ?? 0) + (x[i] ?? 0) / size;
      centreY[m] = (centreY[m] ?? 0) + (y[i] ?? 0) / size;
    }
    // The last steps only settle: without the anchors' pressure, collisions part every dot.
    const pull = tick < ticks * SETTLE ? alpha : 0;
    for (let i = 0; pull && i < count; i++) {
      const m = region[i] ?? 0;
      const ax = anchorX[m] ?? 0;
      const ay = anchorY[m] ?? 0;
      vx[i] = (vx[i] ?? 0) + ((ax - (centreX[m] ?? 0)) * ANCHOR + (ax - (x[i] ?? 0)) * HOLD) * pull;
      vy[i] = (vy[i] ?? 0) + ((ay - (centreY[m] ?? 0)) * ANCHOR + (ay - (y[i] ?? 0)) * HOLD) * pull;
    }
    for (let k = 0; k < links.length; k++) {
      const source = sources[k] ?? 0;
      const target = targets[k] ?? 0;
      let dx = (x[target] ?? 0) + (vx[target] ?? 0) - (x[source] ?? 0) - (vx[source] ?? 0);
      let dy = (y[target] ?? 0) + (vy[target] ?? 0) - (y[source] ?? 0) - (vy[source] ?? 0);
      const length = Math.sqrt(dx * dx + dy * dy) || 1e-3;
      const linkPull = ((length - (rest[k] ?? 0)) / length) * alpha * (strength[k] ?? 0);
      dx *= linkPull;
      dy *= linkPull;
      const b = bias[k] ?? 0.5;
      vx[target] = (vx[target] ?? 0) - dx * b;
      vy[target] = (vy[target] ?? 0) - dy * b;
      vx[source] = (vx[source] ?? 0) + dx * (1 - b);
      vy[source] = (vy[source] ?? 0) + dy * (1 - b);
    }
    collide();
    move(FRICTION);
  }
  // Then only collisions, each step taken in full: links can still hold a busy function's callers too close.
  for (let tick = 0; tick < SEPARATE_TICKS; tick++) {
    vx.fill(0);
    vy.fill(0);
    collide();
    move(0);
  }
  graph.nodes.forEach((node, i) => {
    positions[node.id] = {
      x: Math.round((x[i] ?? 0) * 10) / 10,
      y: Math.round((y[i] ?? 0) * 10) / 10,
    };
  });
  // Each circle is centred on its disc and just wider than its outermost dot, so it never reaches a neighbour's.
  const reachOf = new Float64Array(ring.length);
  for (let i = 0; i < count; i++) {
    const m = region[i] ?? 0;
    reachOf[m] = Math.max(
      reachOf[m] ?? 0,
      Math.hypot((x[i] ?? 0) - (anchorX[m] ?? 0), (y[i] ?? 0) - (anchorY[m] ?? 0)) +
        (radius[i] ?? 0),
    );
  }
  const round = (value: number): number => Math.round(value * 10) / 10;
  const regions: LayoutRegion[] = ring
    .map((id, m) => ({
      id,
      x: round(anchorX[m] ?? 0),
      y: round(anchorY[m] ?? 0),
      r: round((reachOf[m] ?? 0) + REGION_MARGIN),
      count: regionSize[m] ?? 0,
    }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { positions, regions };
}

/**
 * What one level of the map draws: its dots, their positions and the circles around them, each laid out once.
 * Modules and Files share one layout, the files in module circles placed in columns. Functions piles its larger
 * module circles in the same order, or, with `moduleId`, draws that module alone with a circle for each file.
 */
export function mapView(
  context: MapViewContext,
  level: MapLevel,
  moduleId?: string | null,
): MapViewData {
  const codeMap = context.data.code_map;
  const alone = level === 'symbols' && Boolean(moduleId);
  const key = level !== 'symbols' ? 'files' : `symbols:${moduleId ?? ''}`;
  const cached = context.views[key];
  if (cached) return cached;

  // Module circles go where the hierarchy puts them: in columns, or in piles for the larger circles of Functions.
  const hierarchy = (
    centresOf: (cm: Pick<CodeMap, 'modules'>, radii: Record<string, number>) => Record<string, Point>,
  ): DotLayoutOptions => ({
    place: (ids, radii) => {
      const centres = centresOf(
        codeMap,
        Object.fromEntries(ids.map((id, index) => [id, radii[index] ?? 0])),
      );
      return ids.map((id) => centres[id] ?? { x: 0, y: 0 });
    },
  });

  let graph: DotGraph = context.symbolGraph;
  let options: DotLayoutOptions = hierarchy(stackedCentres);
  if (level !== 'symbols') {
    graph = fileDots(codeMap);
    options = hierarchy(layeredCentres);
  } else if (alone && moduleId) {
    graph = moduleSymbolGraph(context.symbolGraph, moduleId);
    options = { regionOf: (node) => node.file };
  }
  const { positions, regions } = dotLayout(graph, options);
  const labelledRegions: MapRegion[] = regions.map((region) => ({
    ...region,
    of: alone ? 'file' : 'module',
    label: alone ? baseName(region.id) : shortName(region.id),
  }));
  const view: MapViewData = { graph, positions, regions: labelledRegions };
  context.views[key] = view;
  return view;
}

/**
 * Functions, classes and files whose name matches `query`, best first: the exact name, a name starting with it, a
 * name containing it, then a path containing it. Ties go to the most used function and the longest file.
 */
export function matchNames(
  symbols: readonly SymbolDotNode[],
  files: readonly CodeMapFile[],
  query: string | null | undefined,
  limit = SEARCH_LIMIT,
): NameMatch[] {
  const text = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!text) return [];
  const rank = (name: string, path: string): number =>
    name === text
      ? 0
      : name.startsWith(text)
        ? 1
        : name.includes(text)
          ? 2
          : path.includes(text)
            ? 3
            : -1;
  const matches: Array<NameMatch & { score: number; weight: number }> = [];
  symbols.forEach((node) => {
    const score = rank(
      node.name.toLowerCase(),
      `${pathOf(node.file)}:${node.name}`.toLowerCase(),
    );
    if (score >= 0) {
      matches.push({
        kind: 'symbol',
        id: node.id,
        name: node.name,
        detail: `${pathOf(node.file)}:${node.line}`,
        score,
        weight: node.users,
      });
    }
  });
  files.forEach((file) => {
    const score = rank(baseName(file.id).toLowerCase(), pathOf(file.id).toLowerCase());
    if (score >= 0) {
      matches.push({
        kind: 'file',
        id: file.id,
        name: baseName(file.id),
        score,
        weight: file.lines ?? 0,
        detail: `${pathOf(file.id)} · ${plural(file.lines ?? 0, 'line')}`,
      });
    }
  });
  return matches
    .sort(
      (a, b) =>
        a.score - b.score ||
        b.weight - a.weight ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit)
    .map(({ kind, id, name, detail }) => ({ kind, id, name, detail }));
}

/**
 * The pan nearest to `pan` that keeps the map in view: a map smaller than the stage stays whole inside it, and a
 * larger one keeps covering it, each up to `margin` pixels from the edges. `bounds` is the box around the map.
 */
export function panWithin(
  pan: Point,
  zoom: number,
  bounds: Bounds,
  width: number,
  height: number,
  margin = PAN_MARGIN,
): Point {
  const within = (value: number, a: number, b: number): number =>
    Math.max(Math.min(a, b), Math.min(Math.max(a, b), value));
  return {
    x: within(pan.x, margin - bounds.x1 * zoom, width - margin - bounds.x2 * zoom),
    y: within(pan.y, margin - bounds.y1 * zoom, height - margin - bounds.y2 * zoom),
  };
}

/**
 * The names to show on the map at `zoom`: largest dots first, each name at least LABEL_PX tall on
 * screen and kept only if its box, below the dot or else above it, does not overlap a name already kept. With
 * `only`, the names of those dots whatever their size, `first` before the others, as for a selection and its
 * neighbours. `measure(label, size)` gives a label's width at a font size. A kept name has `above` set when it
 * goes above its dot.
 *
 * The names of `map.regions` come first, REGION_LABEL_PX tall on the top of their circle, largest region first
 * and kept only if they do not overlap: the names of dots then go around them. Their ids start with `region-label:`.
 */
export function labelPlaces(
  map: LabelMapInput,
  zoom: number,
  options: LabelPlacesOptions = {},
): LabelPlacement[] {
  const measure = options.measure ?? ((label: string, size: number) => labelWidth(label, size, 600));
  const only = options.only ?? null;
  const cap = Math.round((LABEL_MAX_PX / zoom) * 10) / 10;
  const fontOf = (node: LabelNodeInput): number =>
    Math.min(cap, only ? Math.max(dotFont(node.size), NAMED_FONT) : dotFont(node.size));
  const least = LABEL_PX / zoom;
  const margin = 2 / zoom;
  const cell = 80 / zoom;
  const placed = new Map<string, Bounds[]>();
  const kept: LabelPlacement[] = [];
  const candidates = map.graph.nodes
    .filter((node) => (only ? only.has(node.id) : dotFont(node.size) >= least))
    .sort(
      (a, b) =>
        (b.id === options.first ? 1 : 0) - (a.id === options.first ? 1 : 0) ||
        b.size - a.size ||
        a.id.localeCompare(b.id),
    );
  const cellsOf = (box: Bounds): string[] => {
    const keys: string[] = [];
    for (let column = Math.floor(box.x1 / cell); column <= Math.floor(box.x2 / cell); column++) {
      for (let row = Math.floor(box.y1 / cell); row <= Math.floor(box.y2 / cell); row++) {
        keys.push(`${column}:${row}`);
      }
    }
    return keys;
  };
  const add = (box: Bounds): void => {
    cellsOf(box).forEach((key) => {
      let bucket = placed.get(key);
      if (!bucket) {
        bucket = [];
        placed.set(key, bucket);
      }
      bucket.push(box);
    });
  };
  const body = (node: LabelNodeInput): Bounds | null => {
    const position = map.positions[node.id];
    if (!position) return null;
    const half = node.size / 2;
    return {
      x1: position.x - half,
      x2: position.x + half,
      y1: position.y - half,
      y2: position.y + half,
    };
  };
  const free = (box: Bounds): boolean =>
    !cellsOf(box).some((key) =>
      (placed.get(key) ?? []).some(
        (other) => box.x1 < other.x2 && other.x1 < box.x2 && box.y1 < other.y2 && other.y1 < box.y2,
      ),
    );
  const regionFont = Math.round((REGION_LABEL_PX / zoom) * 10) / 10;
  (map.regions ?? []).forEach((region) => {
    const width = measure(region.label, regionFont) + 6 * margin;
    const height = regionFont * 1.25 + 2 * margin;
    const box: LabelPlacement = {
      id: `region-label:${region.id}`,
      x1: region.x - width / 2,
      x2: region.x + width / 2,
      y1: region.y - region.r - height / 2,
      y2: region.y - region.r + height / 2,
      font: regionFont,
    };
    if (!free(box)) return;
    add(box);
    kept.push(box);
  });
  // A named dot is drawn above the smaller ones, so its own disc is an obstacle for their names.
  const place = (node: LabelNodeInput, always: boolean): void => {
    const position = map.positions[node.id];
    if (!position) return;
    const font = fontOf(node);
    const width = measure(node.name, font) + 2 * margin;
    const half = node.size / 2;
    const height = font * 1.25 + margin;
    const boxes: LabelPlacement[] = [false, true].map((above) => ({
      id: node.id,
      above,
      font,
      x1: position.x - width / 2,
      x2: position.x + width / 2,
      y1: above ? position.y - half - height : position.y + half,
      y2: above ? position.y - half : position.y + half + height,
    }));
    const box = always ? boxes[0] : boxes.find(free);
    if (!box) return;
    add(box);
    if (!only) {
      const nodeBody = body(node);
      if (nodeBody) add(nodeBody);
    }
    kept.push(box);
  };
  // The selected dot is always named. Around it, all the dots that stay lit are obstacles, so no name covers one.
  const first = candidates[0]?.id === options.first ? candidates.shift() : undefined;
  if (first) place(first, true);
  if (only) {
    candidates.forEach((node) => {
      const nodeBody = body(node);
      if (nodeBody) add(nodeBody);
    });
  }
  candidates.forEach((node) => place(node, false));
  return kept;
}

export function moduleLines(codeMap: Pick<CodeMap, 'files'>): Record<string, number> {
  const lines: Record<string, number> = {};
  codeMap.files.forEach((file) => addCount(lines, file.module, file.lines ?? 0));
  return lines;
}

/** Branch coverage of a module or a file, or its line coverage when it has no branches; null when not measured. */
export function coverageOf(measurement: CoverageMeasurement | null | undefined): number | null {
  if (!measurement) return null;
  if (typeof measurement.branches === 'number') return measurement.branches;
  if (typeof measurement.lines === 'number') return measurement.lines;
  return null;
}

/** Box width that fits a label: measured on a canvas once per label, estimated where there is no canvas. */
const labelWidths = new Map<string, number>();

let measuring: CanvasRenderingContext2D | false | null = null;

function labelWidth(label: string, size: number, weight: number): number {
  const key = `${weight} ${size} ${label}`;
  const cached = labelWidths.get(key);
  if (cached !== undefined) return cached;
  if (measuring === null) {
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    measuring = (canvas && typeof canvas.getContext === 'function' && canvas.getContext('2d')) || false;
  }
  let width = label.length * size * 0.58;
  if (measuring) {
    measuring.font = `${weight} ${size}px ${FONT}`;
    width = measuring.measureText(label).width;
  }
  const rounded = Math.ceil(width);
  labelWidths.set(key, rounded);
  return rounded;
}
