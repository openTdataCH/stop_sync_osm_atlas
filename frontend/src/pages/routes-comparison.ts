/**
 * Inline stop-sequence comparison for route variants (saved matches and
 * interactive candidate exploration).
 */
import type {
  ComparisonRow,
  ComparisonStopCall,
  ItineraryMetadata,
  RouteComparisonOptionsResponse,
  RouteComparisonResponse,
} from '../../types/api';
import type { RouteDirectionLike } from '../components/map-entity-adapters';
import { finitePosition } from '../components/map-shared';
import { fetchApi } from '../shared/api';
import { element, replayAnimation } from '../shared/dom';
import { fetchJson, isAbortError, type QueryParams } from '../shared/utils';

// Long runs of matching stops fold like diff hunks: keep FOLD_CONTEXT rows
// at each end and fold the rest when that hides at least FOLD_MINIMUM stops.
const FOLD_CONTEXT = 2;
const FOLD_MINIMUM = 5;
const PER_PAGE = 30;
const SEARCH_DEBOUNCE_MS = 250;

export type ComparisonSource = 'gtfs' | 'osm';

export interface ComparisonCandidate
  extends Partial<Omit<ItineraryMetadata, 'id' | 'matched_with'>> {
  id: number | string;
  matched_with?: readonly ComparisonCandidate[];
}

export interface VariantStopComparison {
  rows?: ComparisonRow[];
  matched_stop_count?: number;
  gtfs_stop_count?: number;
  osm_stop_count?: number;
  stop_ratio?: number | null;
  percentage?: number | null;
  direction_status?: 'match' | 'conflict' | 'unknown' | string;
  is_saved_match?: boolean;
}

export interface RouteVariantPayload extends RouteDirectionLike {
  stop_comparison?: VariantStopComparison | RouteComparisonResponse | null;
  osm_relation_id?: string | number | null;
}

export interface ComparisonController {
  section: HTMLElement;
  id?: string;
  destroy(): void;
}

export type ComparisonRowKind = 'platform' | 'matched' | 'unlinked' | 'gtfs-only' | 'osm-only';

interface LinkPresentation {
  modifier: 'stop' | 'uic' | 'platform' | 'unlinked';
  title: string;
  srText: string;
  mark?: string;
}

interface ComparisonRowCounts {
  platform: number;
  unlinked: number;
  gtfsOnly: number;
  osmOnly: number;
}

interface CounterpartLink {
  route: ComparisonCandidate;
  panel: HTMLDetailsElement | null;
}

interface RenderScoreOptions {
  saved?: boolean;
  relationId?: string | number | null;
  candidateLabel?: string;
  fixedLabel?: string;
  candidateMatched?: boolean;
  counterparts?: CounterpartLink[];
}

type ListenFn = <K extends keyof HTMLElementEventMap>(
  target: EventTarget,
  event: K | string,
  callback: (event: Event) => void,
) => void;

const DIRECTION_LABELS: Readonly<Record<string, string>> = {
  match: 'Directions agree',
  conflict: 'Direction conflict',
  unknown: 'Direction unknown',
};

const LINK_PRESENTATIONS: Readonly<Record<LinkPresentation['modifier'], LinkPresentation>> = {
  stop: {
    modifier: 'stop',
    title: 'Same stop',
    srText: 'matched by stop',
    mark: '',
  },
  uic: {
    modifier: 'uic',
    title: 'Same UIC number',
    srText: 'matched by UIC',
    mark: 'UIC',
  },
  platform: {
    modifier: 'platform',
    title: 'Same station, different platform: counted as a shared stop',
    srText: 'same station, different platform',
  },
  unlinked: {
    modifier: 'unlinked',
    title: 'Different stops: not matched to the same stop or station',
    srText: 'different stops',
    mark: '≠',
  },
};

const ROW_NOTES: Readonly<Partial<Record<ComparisonRowKind, string>>> = {
  platform: 'Same station, other platform',
  unlinked: 'Different stops',
};

const MISSING_VARIANT_LABELS: Readonly<Record<ComparisonSource, string>> = {
  gtfs: 'Not in GTFS variant',
  osm: 'Not in OSM variant',
};

/**
 * Single classification of a comparison row shared by the stop table,
 * score strip and variant map.
 */
export function classifyComparisonRow(row: ComparisonRow): ComparisonRowKind {
  if (row.same_station || row.match_type === 'same_station') return 'platform';
  if (row.gtfs && row.osm) return row.match_type ? 'matched' : 'unlinked';
  return row.gtfs ? 'gtfs-only' : 'osm-only';
}

export function isSharedComparisonRow(kind: ComparisonRowKind): boolean {
  return kind === 'matched' || kind === 'platform';
}

const controllers = new Map<HTMLElement, ComparisonController>();
// Panels of the route card highlighted by a score strip, to release on re-render.
const linkedPanels = new WeakMap<HTMLElement, HTMLDetailsElement[]>();
// Stop coordinate pairs for each rendered comparison row, read on hover/click.
const rowPoints = new WeakMap<HTMLElement, [number, number][]>();

let pageHideBound = false;

function handlePageHide(event: PageTransitionEvent): void {
  if (!event.persisted) {
    destroyRoutesComparison();
  }
}

function percentage(value: number | string | null | undefined): string {
  if (value == null || value === '') return '—';
  const numeric = Number(value);
  return Number.isFinite(numeric)
    ? `${numeric.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`
    : '—';
}

function unique(parts: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    if (part != null && part !== '' && !seen.has(part)) {
      seen.add(part);
      result.push(part);
    }
  }
  return result;
}

// A candidate reads as its line ("S10 (Uetlibergbahn)") and its own name
// ("Uetliberg -> Selnau"); the stored best overlap only has a joined label.
function routeLine(route: ComparisonCandidate): string {
  return route.route_name || route.route_id || '';
}

function routeName(route: ComparisonCandidate): string {
  const line = routeLine(route);
  const name = route.display_name && route.display_name !== line ? route.display_name : null;
  return name || route.label || line || `Itinerary ${route.id}`;
}

function routeMeta(
  route: ComparisonCandidate,
  parts: Array<string | null | undefined>,
): string {
  const combined = [...parts];
  if (route.direction_id != null && route.direction_id !== '') {
    combined.push(`Direction ${route.direction_id}`);
  }
  if (route.matched_stop_count) {
    combined.push(
      `${route.matched_stop_count} shared stop${route.matched_stop_count === 1 ? '' : 's'}`,
    );
  }
  return unique(combined).join(' · ');
}

function counterpartName(route: ComparisonCandidate): string {
  return unique([routeLine(route), routeName(route)]).join(' · ');
}

function setHighlight(panels: readonly HTMLDetailsElement[], on: boolean): void {
  for (const panel of panels) {
    panel.classList.toggle('is-counterpart-highlighted', on);
  }
}

function releaseHighlights(container: HTMLElement): void {
  setHighlight(linkedPanels.get(container) ?? [], false);
  linkedPanels.delete(container);
}

function revealPanel(panel: HTMLDetailsElement): void {
  panel.open = true;
  const summary = panel.querySelector<HTMLElement>('summary') ?? panel;
  if (typeof summary.scrollIntoView === 'function') {
    summary.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  summary.focus({ preventScroll: true });
  // Restart the flash when the same panel is revealed again.
  replayAnimation(panel, 'is-counterpart-flash');
}

/**
 * Names the saved counterparts of a candidate. One shown on the same route
 * card is highlighted while the badge is hovered, and opened on click.
 */
function renderTaken(container: HTMLElement, options: RenderScoreOptions): HTMLSpanElement {
  const badge = element('span', 'comparison-badge comparison-badge--taken');
  const counterparts = options.counterparts ?? [];
  const candidateLabel = options.candidateLabel ?? '';
  const fixedLabel = options.fixedLabel ?? '';

  if (counterparts.length === 0) {
    badge.textContent = `${candidateLabel} variant is the saved match of another ${fixedLabel} variant`;
    badge.title = `The matcher already paired this ${candidateLabel} variant with a different ${fixedLabel} variant.`;
    return badge;
  }

  badge.appendChild(document.createTextNode(`Already matched to ${fixedLabel} `));
  const panels: HTMLDetailsElement[] = [];

  counterparts.forEach((counterpart, index) => {
    if (index > 0) badge.appendChild(document.createTextNode(', '));
    const panel = counterpart.panel;
    const name = counterpartName(counterpart.route);
    if (panel) {
      panels.push(panel);
      const target = element('button', 'comparison-badge__target', name);
      target.type = 'button';
      target.title = `${counterpart.route.label || name} · Show it on this route card`;
      target.addEventListener('click', () => revealPanel(panel));
      target.addEventListener('focus', () => setHighlight([panel], true));
      target.addEventListener('blur', () => setHighlight([panel], false));
      badge.appendChild(target);
    } else {
      const target = element('strong', 'comparison-badge__target', name);
      target.title = counterpart.route.label || name;
      badge.appendChild(target);
    }
  });

  if (panels.length > 0) {
    badge.classList.add('comparison-badge--linked');
    linkedPanels.set(container, panels);
    badge.addEventListener('mouseenter', () => setHighlight(panels, true));
    badge.addEventListener('mouseleave', () => setHighlight(panels, false));
  }
  return badge;
}

function readVariant(section: HTMLElement): RouteVariantPayload | null {
  const scriptId = section.dataset.variantData;
  if (!scriptId) return null;
  const script = document.getElementById(scriptId);
  if (!script?.textContent) return null;
  try {
    return JSON.parse(script.textContent) as RouteVariantPayload;
  } catch (error) {
    console.error('Invalid variant data', error);
    return null;
  }
}

function renderStop(
  stop: ComparisonStopCall | null | undefined,
  source: ComparisonSource,
  missingText: string,
): HTMLDivElement {
  const cell = element('div', `comparison-stop comparison-stop--${source}`);
  if (!stop) {
    cell.classList.add('comparison-stop--missing');
    if (missingText) cell.appendChild(element('span', 'comparison-stop__missing', missingText));
    return cell;
  }
  const position = element(
    'span',
    'comparison-stop__position',
    stop.position != null ? stop.position : (stop.stop_sequence ?? ''),
  );
  if (stop.stop_sequence != null) position.title = `Stop sequence ${stop.stop_sequence}`;
  const body = element('div', 'comparison-stop__body');
  body.appendChild(element('span', 'comparison-stop__name', stop.stop_label || 'Unnamed stop'));
  let identifiers = Array.isArray(stop.stop_ids) ? stop.stop_ids.join(', ') : '';
  if (stop.uic_ref) identifiers += `${identifiers ? ' · ' : ''}UIC ${stop.uic_ref}`;
  if (identifiers) {
    const id = element('span', 'comparison-stop__id', identifiers);
    id.title = identifiers;
    body.appendChild(id);
  }
  cell.appendChild(position);
  cell.appendChild(body);
  return cell;
}

function linkPresentation(row: ComparisonRow, kind: ComparisonRowKind): LinkPresentation | null {
  if (kind === 'platform') return LINK_PRESENTATIONS.platform;
  if (kind === 'unlinked') return LINK_PRESENTATIONS.unlinked;
  if (kind === 'matched') {
    return row.match_type === 'uic_match' ? LINK_PRESENTATIONS.uic : LINK_PRESENTATIONS.stop;
  }
  return null;
}

function renderLink(row: ComparisonRow, kind: ComparisonRowKind): HTMLSpanElement {
  const link = element('span', 'comparison-link');
  const presentation = linkPresentation(row, kind);
  if (!presentation) {
    link.setAttribute('aria-hidden', 'true');
    return link;
  }
  link.classList.add(`comparison-link--${presentation.modifier}`);
  link.title = presentation.title;
  if (presentation.mark !== undefined) {
    const mark = element('span', 'comparison-link__mark', presentation.mark);
    mark.setAttribute('aria-hidden', 'true');
    link.appendChild(mark);
  }
  link.appendChild(element('span', 'visually-hidden', presentation.srText));
  return link;
}

function summarizeComparisonRows(rows: readonly ComparisonRow[]): ComparisonRowCounts {
  const counts: ComparisonRowCounts = { platform: 0, unlinked: 0, gtfsOnly: 0, osmOnly: 0 };
  for (const row of rows) {
    switch (classifyComparisonRow(row)) {
      case 'platform':
        counts.platform += 1;
        break;
      case 'unlinked':
        counts.unlinked += 1;
        break;
      case 'gtfs-only':
        counts.gtfsOnly += 1;
        break;
      case 'osm-only':
        counts.osmOnly += 1;
        break;
      case 'matched':
        break;
    }
  }
  return counts;
}

function formatScoreDetails(rows: readonly ComparisonRow[]): string {
  const counts = summarizeComparisonRows(rows);
  const details: string[] = [];
  if (counts.unlinked) {
    details.push(`${counts.unlinked} different stop${counts.unlinked === 1 ? '' : 's'}`);
  }
  if (counts.gtfsOnly || counts.osmOnly || !counts.unlinked) {
    details.push(`${counts.gtfsOnly} only in GTFS`, `${counts.osmOnly} only in OSM`);
  }
  if (counts.platform) {
    details.push(`${counts.platform} at another platform`);
  }
  return details.join(' · ');
}

function foldRows(list: HTMLElement, nodes: HTMLElement[]): void {
  const firstNode = nodes[0];
  if (!firstNode) return;
  const fold = element('li', 'comparison-fold');
  const button = element(
    'button',
    'comparison-fold__button',
    `Show ${nodes.length} matching stops`,
  );
  button.type = 'button';
  button.addEventListener(
    'click',
    () => {
      for (const node of nodes) node.hidden = false;
      fold.remove();
    },
    { once: true },
  );
  fold.appendChild(button);
  for (const node of nodes) node.hidden = true;
  list.insertBefore(fold, firstNode);
}

function foldMatchedRuns(
  list: HTMLElement,
  items: readonly { kind: ComparisonRowKind; node: HTMLElement }[],
): void {
  let start = 0;
  while (start < items.length) {
    if (items[start]?.kind !== 'matched') {
      start += 1;
      continue;
    }
    let end = start;
    while (end + 1 < items.length && items[end + 1]?.kind === 'matched') {
      end += 1;
    }
    const hidden = items.slice(start + FOLD_CONTEXT, end - FOLD_CONTEXT + 1);
    if (hidden.length >= FOLD_MINIMUM) {
      foldRows(
        list,
        hidden.map((item) => item.node),
      );
    }
    start = end + 1;
  }
}

/**
 * Rows of an alignment. "single" lists one variant on its own: nothing is
 * missing, so rows are neither tinted nor folded.
 */
function renderRows(
  list: HTMLElement,
  rows: readonly ComparisonRow[] | null | undefined,
  single: boolean,
): void {
  list.replaceChildren();
  list.classList.toggle('comparison-rows--single', single);
  const items = (rows ?? []).map((row) => {
    const kind = classifyComparisonRow(row);
    const node = element('li', `comparison-row comparison-row--${kind}`);
    node.appendChild(renderStop(row.gtfs, 'gtfs', single ? '' : MISSING_VARIANT_LABELS.gtfs));
    node.appendChild(renderLink(row, kind));
    node.appendChild(renderStop(row.osm, 'osm', single ? '' : MISSING_VARIANT_LABELS.osm));
    const note = ROW_NOTES[kind];
    if (note) {
      node.appendChild(element('span', 'comparison-row__note', note));
    }

    const points: [number, number][] = [];
    for (const stop of [row.gtfs, row.osm]) {
      const pos = stop ? finitePosition(stop.lat, stop.lon) : null;
      if (pos) points.push([pos[0], pos[1]]);
    }
    if (points.length > 0) {
      rowPoints.set(node, points);
    }

    list.appendChild(node);
    return { kind, node };
  });
  if (!single) foldMatchedRuns(list, items);
}

function renderScore(
  container: HTMLElement,
  data: VariantStopComparison | RouteComparisonResponse,
  options: RenderScoreOptions,
): void {
  releaseHighlights(container);
  container.replaceChildren();
  container.hidden = false;

  const value = element('span', 'comparison-score__value', percentage(data.percentage));
  value.title = 'Stops shared in route order, divided by the stop count of the longer variant';
  container.appendChild(value);

  const text = element('span', 'comparison-score__text');
  const gtfsStopCount = data.gtfs_stop_count ?? 0;
  const osmStopCount = data.osm_stop_count ?? 0;
  const matchedStopCount = data.matched_stop_count ?? 0;
  const longer = Math.max(gtfsStopCount, osmStopCount);

  text.appendChild(element('strong', '', `${matchedStopCount} of ${longer} stops match in order`));
  // Count row categories directly so the summary agrees with the table below.
  text.appendChild(element('span', '', formatScoreDetails(data.rows ?? [])));
  container.appendChild(text);

  const badges = element('span', 'comparison-score__badges');
  if (options.saved) {
    badges.appendChild(element('span', 'comparison-badge comparison-badge--saved', 'Saved match'));
  }
  const directionStatus = data.direction_status ?? 'unknown';
  badges.appendChild(
    element(
      'span',
      `comparison-badge${directionStatus === 'match' ? '' : ' comparison-badge--warning'}`,
      DIRECTION_LABELS[directionStatus] ?? DIRECTION_LABELS.unknown,
    ),
  );
  if (options.candidateMatched) {
    badges.appendChild(renderTaken(container, options));
  }
  container.appendChild(badges);

  if (options.relationId && /^\d+$/.test(String(options.relationId))) {
    const link = element('a', 'comparison-score__link', `OSM relation ${options.relationId}`);
    link.href = `https://www.openstreetmap.org/relation/${options.relationId}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.appendChild(element('i', 'fas fa-external-link-alt'));
    container.appendChild(link);
  }
}

function retryButton(callback: () => void): HTMLButtonElement {
  const button = element('button', 'btn btn-sm btn-outline-secondary comparison-retry', 'Try again');
  button.type = 'button';
  button.addEventListener('click', callback, { once: true });
  return button;
}

function emit(section: HTMLElement, name: string, detail: unknown): void {
  section.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
}

/** Row hover and click tell the variant map which stops to highlight. */
function bindRowEvents(section: HTMLElement, list: HTMLElement, listen: ListenFn): void {
  let current: HTMLElement | null = null;
  const pointsFor = (row: HTMLElement | null): [number, number][] | null =>
    row ? (rowPoints.get(row) ?? null) : null;

  listen(list, 'mouseover', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.comparison-row') ?? null;
    if (row === current) return;
    current = row;
    emit(section, 'routecomparisonhover', pointsFor(row));
  });
  listen(list, 'mouseleave', () => {
    current = null;
    emit(section, 'routecomparisonhover', null);
  });
  listen(list, 'click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.comparison-row') ?? null;
    const points = pointsFor(row);
    const selectionText =
      typeof window.getSelection === 'function' ? String(window.getSelection() ?? '') : '';
    if (points && !selectionText) {
      emit(section, 'routecomparisonfocus', points);
    }
  });
}

function fetchComparison(
  url: string | undefined,
  params: QueryParams,
  signal: AbortSignal,
): Promise<RouteComparisonResponse> {
  if (!url || url === '/api/routes/comparison') {
    return fetchApi('/api/routes/comparison', params, { signal });
  }
  return fetchJson<RouteComparisonResponse>(url, params, { signal });
}

function fetchComparisonOptions(
  url: string | undefined,
  params: QueryParams,
  signal: AbortSignal,
): Promise<RouteComparisonOptionsResponse> {
  if (!url || url === '/api/routes/comparison/options') {
    return fetchApi('/api/routes/comparison/options', params, { signal });
  }
  return fetchJson<RouteComparisonOptionsResponse>(url, params, { signal });
}

function createSavedController(section: HTMLElement): ComparisonController {
  const panel = section.closest<HTMLDetailsElement>('details');
  const list = section.querySelector<HTMLElement>('[data-comparison-results]');
  const summary = section.querySelector<HTMLElement>('[data-comparison-summary]');
  const empty = section.querySelector<HTMLElement>('[data-comparison-empty]');

  if (!panel || !list || !summary || !empty) {
    return { section, destroy: () => {} };
  }

  let rendered = false;
  const listeners: Array<() => void> = [];

  const listen: ListenFn = (target, event, callback) => {
    target.addEventListener(event, callback);
    listeners.push(() => target.removeEventListener(event, callback));
  };

  function activate(): void {
    if (rendered || !panel?.open || !list || !summary || !empty) return;
    rendered = true;
    const variant = readVariant(section);
    const comparison = variant?.stop_comparison;
    if (!comparison) {
      empty.hidden = false;
      empty.textContent = 'No stop sequence is available for these variants.';
      return;
    }
    renderScore(summary, comparison, {
      saved: true,
      relationId: variant?.osm_relation_id,
    });
    const rows = comparison.rows ?? [];
    renderRows(list, rows, false);
    if (rows.length === 0) {
      empty.hidden = false;
      empty.textContent = 'No stop sequence is available for these variants.';
    }
  }

  listen(panel, 'toggle', activate);
  bindRowEvents(section, list, listen);
  activate();

  return {
    section,
    destroy(): void {
      releaseHighlights(summary);
      listeners.forEach((remove) => remove());
    },
  };
}

function createExploreController(section: HTMLElement): ComparisonController {
  const find = <T extends HTMLElement = HTMLElement>(name: string): T | null =>
    section.querySelector<T>(`[data-comparison-${name}]`);

  const panel = section.closest<HTMLDetailsElement>('details');
  const fixedSource: ComparisonSource = section.dataset.fixedSource === 'osm' ? 'osm' : 'gtfs';
  const fixedId = section.dataset.fixedItineraryId ?? '';
  const candidateSource: ComparisonSource = fixedSource === 'gtfs' ? 'osm' : 'gtfs';
  const candidateLabel = candidateSource === 'gtfs' ? 'GTFS' : 'OSM';
  const fixedLabel = fixedSource === 'gtfs' ? 'GTFS' : 'OSM';

  const picker = find('picker');
  const trigger = find<HTMLButtonElement>('trigger');
  const popover = find('popover');
  const search = find<HTMLInputElement>('search');
  const optionsList = find('options');
  const more = find<HTMLButtonElement>('more');
  const prev = find<HTMLButtonElement>('prev');
  const next = find<HTMLButtonElement>('next');
  const position = find('position');
  const value = find('value');
  const valueMeta = find('value-meta');
  const valueScore = find('value-score');
  const status = find('status');
  const summary = find('summary');
  const results = find('results');
  const empty = find('empty');

  if (
    !panel ||
    !picker ||
    !trigger ||
    !popover ||
    !search ||
    !optionsList ||
    !more ||
    !prev ||
    !next ||
    !position ||
    !value ||
    !valueMeta ||
    !valueScore ||
    !status ||
    !summary ||
    !results ||
    !empty
  ) {
    return { section, id: fixedId, destroy: () => {} };
  }

  let variant: RouteVariantPayload | null = null;
  let items: ItineraryMetadata[] = [];
  let page = 0;
  let pages = 0;
  let total = 0;
  let query = '';
  let selectedId = '';
  let selectedRoute: ComparisonCandidate | null = null;
  let activeIndex = -1;
  let optionsReady = false;
  let optionsLoading = false;
  let optionsError = false;
  let hasChosen = false;
  let comparisonDirty = false;
  let comparisonShown = false;
  let activated = false;
  let destroyed = false;
  let optionsVersion = 0;
  let comparisonVersion = 0;
  let optionsController: AbortController | null = null;
  let comparisonController: AbortController | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners: Array<() => void> = [];

  const listen: ListenFn = (target, event, callback) => {
    target.addEventListener(event, callback);
    listeners.push(() => target.removeEventListener(event, callback));
  };

  function clearSearchTimer(): void {
    if (searchTimer !== null) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  }

  function candidateIndex(): number {
    return items.findIndex((item) => String(item.id) === selectedId);
  }

  function optionId(item: ComparisonCandidate): string {
    return `${optionsList!.id}-${item.id}`;
  }

  // The saved pair of a counterpart and the candidate, if this route card shows it.
  function counterpartPanel(
    route: ComparisonCandidate,
    candidateId: string | number,
  ): HTMLDetailsElement | null {
    const card = section.closest('.route-card');
    const ids = [String(route.id), String(candidateId)];
    if (!card || !ids.every((id) => /^\d+$/.test(id))) return null;
    return card.querySelector<HTMLDetailsElement>(
      `.route-card__panel[data-${fixedSource}-itinerary-id="${ids[0]}"][data-${candidateSource}-itinerary-id="${ids[1]}"]`,
    );
  }

  function renderTrigger(): void {
    if (selectedRoute) {
      value!.textContent = routeName(selectedRoute);
      valueMeta!.textContent = routeMeta(selectedRoute, [routeLine(selectedRoute)]);
      valueScore!.textContent =
        selectedRoute.percentage != null ? percentage(selectedRoute.percentage) : '';
    } else {
      value!.textContent =
        optionsLoading && !optionsReady
          ? 'Finding the highest overlap…'
          : optionsError
            ? `Could not load ${candidateLabel} variants`
            : 'Choose a variant to compare';
      valueMeta!.textContent = '';
      valueScore!.textContent = '';
    }
    const index = candidateIndex();
    const busy = optionsLoading || optionsError || items.length === 0;
    prev!.disabled = busy || index <= 0;
    next!.disabled = busy || (index >= items.length - 1 && page >= pages);
  }

  function renderPosition(): void {
    position!.replaceChildren();
    if (optionsLoading && items.length === 0) {
      position!.textContent = query
        ? `Searching ${candidateLabel} routes…`
        : `Ranking ${candidateLabel} variants by stop overlap…`;
    } else if (optionsError) {
      position!.appendChild(element('span', '', `Could not load ${candidateLabel} variants. `));
      position!.appendChild(retryButton(() => void loadOptions(1)));
    } else if (!total) {
      position!.textContent = query
        ? `No ${candidateLabel} route matches “${query}”.`
        : `No ${candidateLabel} variant shares a stop with this one. Search to compare with any route.`;
    } else if (query) {
      position!.textContent = `${total}${total === 1 ? ' route matches' : ' routes match'} “${query}” · highest overlap first`;
    } else {
      position!.textContent = `${total} ${candidateLabel} variant${total === 1 ? ' shares' : 's share'} stops with this one · highest overlap first`;
    }
  }

  function renderOptions(): void {
    optionsList!.replaceChildren();
    items.forEach((item, index) => {
      const option = element('li', `comparison-option${index === activeIndex ? ' is-active' : ''}`);
      option.id = optionId(item);
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(String(item.id) === selectedId));
      option.dataset.index = String(index);

      const score = element('span', 'comparison-option__score');
      score.appendChild(element('span', 'comparison-option__percent', percentage(item.percentage)));
      const bar = element('span', 'comparison-option__bar');
      const fill = element('span', 'comparison-option__fill');
      fill.style.width = `${Math.max(0, Math.min(100, Number(item.percentage) || 0))}%`;
      bar.appendChild(fill);
      score.appendChild(bar);
      option.appendChild(score);

      const main = element('span', 'comparison-option__main');
      const title = element('span', 'comparison-option__title');
      const line = routeLine(item);
      const name = routeName(item);
      if (line && line !== name) {
        title.appendChild(element('span', 'comparison-option__line', line));
      }
      title.appendChild(document.createTextNode(name));
      main.appendChild(title);
      const meta = routeMeta(item, [item.route_id !== line ? item.route_id : null]);
      if (meta) main.appendChild(element('span', 'comparison-option__meta', meta));
      option.appendChild(main);

      if (item.is_matched) {
        const flag = element('span', 'comparison-option__flag', 'Already matched');
        const names = (item.matched_with ?? []).map(counterpartName);
        flag.title = names.length
          ? `Saved match of ${fixedLabel} ${names.join(', ')}`
          : `Saved match of another ${fixedLabel} variant`;
        option.appendChild(flag);
      }

      optionsList!.appendChild(option);
    });

    if (optionsLoading && items.length > 0) {
      optionsList!.appendChild(element('li', 'comparison-options__loading', 'Loading…'));
    }
    more!.hidden = optionsLoading || optionsError || page >= pages;
    const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
    search!.setAttribute('aria-activedescendant', activeItem ? optionId(activeItem) : '');
    renderPosition();
    renderTrigger();
  }

  function setActive(index: number): void {
    if (items.length === 0) return;
    activeIndex = Math.max(0, Math.min(items.length - 1, index));
    for (const option of optionsList!.querySelectorAll<HTMLElement>('.comparison-option')) {
      option.classList.toggle('is-active', Number(option.dataset.index) === activeIndex);
    }
    const activeItem = items[activeIndex];
    const active = activeItem ? document.getElementById(optionId(activeItem)) : null;
    search!.setAttribute('aria-activedescendant', active ? active.id : '');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }

  function showFixedStops(): void {
    if (!variant?.stop_comparison) return;
    renderRows(results!, variant.stop_comparison.rows, true);
  }

  function clearComparison(): void {
    releaseHighlights(summary!);
    summary!.replaceChildren();
    summary!.hidden = true;
    if (comparisonShown) {
      comparisonShown = false;
      showFixedStops();
      emit(section, 'routecomparisonchange', null);
    }
  }

  function renderComparison(data: RouteComparisonResponse): void {
    const candidate = data[candidateSource];
    if (candidate && String(candidate.id) === selectedId) {
      selectedRoute = {
        ...selectedRoute,
        ...candidate,
        percentage: data.percentage,
        matched_stop_count: data.matched_stop_count,
      };
      renderTrigger();
    }
    status!.replaceChildren();
    renderScore(summary!, data, {
      candidateLabel,
      fixedLabel,
      candidateMatched: Boolean(candidate?.is_matched),
      counterparts: (candidate?.matched_with ?? []).map((route) => ({
        route,
        panel: candidate ? counterpartPanel(route, candidate.id) : null,
      })),
      relationId: data.osm ? data.osm.source_itinerary_id : null,
    });
    const comparisonRows = data.rows ?? [];
    renderRows(results!, comparisonRows, false);
    comparisonShown = true;
    empty!.hidden = comparisonRows.length > 0;
    if (!empty!.hidden) {
      empty!.textContent = 'The selected variants contain no stops to compare.';
    }
    emit(section, 'routecomparisonchange', data);
  }

  async function loadComparison(): Promise<void> {
    if (comparisonController) comparisonController.abort();
    const version = ++comparisonVersion;
    comparisonDirty = false;
    if (!selectedId) return;

    const controller = new AbortController();
    comparisonController = controller;
    section.setAttribute('aria-busy', 'true');
    status!.textContent = 'Comparing stops…';

    try {
      const data = await fetchComparison(
        section.dataset.comparisonUrl,
        {
          [`${fixedSource}_itinerary_id`]: fixedId,
          [`${candidateSource}_itinerary_id`]: selectedId,
        },
        controller.signal,
      );
      if (version !== comparisonVersion || destroyed) return;
      section.setAttribute('aria-busy', 'false');
      renderComparison(data);
    } catch (error) {
      if (version !== comparisonVersion || destroyed || isAbortError(error)) return;
      comparisonDirty = true;
      section.setAttribute('aria-busy', 'false');
      clearComparison();
      status!.replaceChildren(
        element('span', '', 'Could not compare these variants. '),
        retryButton(() => void loadComparison()),
      );
    }
  }

  // The previous comparison stays visible, dimmed, until the next one arrives.
  function selectRoute(route: ComparisonCandidate): void {
    selectedId = String(route.id);
    selectedRoute = route;
    hasChosen = true;
    empty!.hidden = true;
    renderOptions();
    if (panel!.open) void loadComparison();
    else comparisonDirty = true;
  }

  async function loadOptions(requestPage: number, step = false): Promise<void> {
    if (destroyed) return;
    if (optionsController) optionsController.abort();
    clearSearchTimer();

    const version = ++optionsVersion;
    const controller = new AbortController();
    const append = requestPage > 1;
    optionsController = controller;
    optionsLoading = true;
    optionsError = false;
    if (!append) {
      items = [];
      activeIndex = -1;
    }
    renderOptions();

    try {
      const data = await fetchComparisonOptions(
        section.dataset.optionsUrl,
        {
          source: candidateSource,
          fixed_itinerary_id: fixedId,
          q: query,
          unmatched: '0',
          // Without a search, list only variants sharing a stop; a search reaches every route.
          shared_only: query ? '0' : '1',
          page: requestPage,
          per_page: PER_PAGE,
        },
        controller.signal,
      );
      if (version !== optionsVersion || destroyed) return;

      const received = data.items ?? [];
      items = append ? items.concat(received) : received;
      page = data.page;
      pages = data.pages;
      total = data.total;
      optionsLoading = false;
      optionsReady = true;

      const index = candidateIndex();
      const matchedItem = index >= 0 ? items[index] : undefined;
      if (matchedItem) {
        selectedRoute = { ...selectedRoute, ...matchedItem };
      }
      renderOptions();

      if (step && received[0]) {
        selectRoute(received[0]);
      } else if (!hasChosen && items[0]) {
        selectRoute(items[0]);
      } else if (!hasChosen && !query) {
        empty!.hidden = false;
        empty!.textContent =
          `No ${candidateLabel} variant shares a stop with this one. ` +
          `Use the picker to search any ${candidateLabel} route.`;
        renderTrigger();
      }
    } catch (error) {
      if (version !== optionsVersion || destroyed || isAbortError(error)) return;
      optionsLoading = false;
      optionsError = true;
      renderOptions();
    }
  }

  function stepRoute(direction: number): void {
    if (optionsLoading || optionsError || items.length === 0) return;
    const index = candidateIndex();
    const nextIndex = index + direction;
    const nextItem = nextIndex >= 0 && nextIndex < items.length ? items[nextIndex] : undefined;
    if (nextItem) {
      selectRoute(nextItem);
    } else if (direction > 0 && page < pages) {
      void loadOptions(page + 1, true);
    }
  }

  function openPopover(): void {
    if (!popover!.hidden) return;
    popover!.hidden = false;
    trigger!.setAttribute('aria-expanded', 'true');
    if (!optionsReady && !optionsLoading) void loadOptions(1);
    const index = candidateIndex();
    if (index >= 0) setActive(index);
    search!.focus();
  }

  function closePopover(restoreFocus: boolean): void {
    if (popover!.hidden) return;
    popover!.hidden = true;
    trigger!.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger!.focus();
  }

  function choose(index: number): void {
    const item = items[index];
    if (!item) return;
    closePopover(true);
    if (String(item.id) !== selectedId || comparisonDirty) selectRoute(item);
  }

  function preselectStoredBest(): void {
    const bestId = section.dataset.bestId;
    if (!bestId) return;
    const rawPercentage = section.dataset.bestPercentage;
    const parsedPercentage =
      rawPercentage != null && rawPercentage.trim() !== '' ? Number(rawPercentage) : NaN;
    // The importer stored the top candidate, so compare it while the ranking loads.
    selectRoute({
      id: bestId,
      label: section.dataset.bestLabel,
      percentage: Number.isFinite(parsedPercentage) ? parsedPercentage : null,
      matched_stop_count: Number(section.dataset.bestMatchedStops) || 0,
    });
  }

  function activate(): void {
    if (!panel!.open || destroyed) return;
    if (!activated) {
      activated = true;
      variant = readVariant(section);
      showFixedStops();
      preselectStoredBest();
    }
    if (!optionsLoading && (!optionsReady || optionsError)) void loadOptions(1);
    if (comparisonDirty) void loadComparison();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    optionsVersion += 1;
    comparisonVersion += 1;
    if (optionsController) optionsController.abort();
    if (comparisonController) comparisonController.abort();
    clearSearchTimer();
    releaseHighlights(summary!);
    listeners.forEach((remove) => remove());
  }

  listen(panel, 'toggle', activate);
  listen(trigger, 'click', () => {
    if (popover.hidden) openPopover();
    else closePopover(false);
  });
  listen(trigger, 'keydown', (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openPopover();
    }
  });
  listen(search, 'keydown', (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(activeIndex >= 0 ? activeIndex : 0);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePopover(true);
    }
  });
  listen(search, 'input', () => {
    clearSearchTimer();
    optionsVersion += 1;
    if (optionsController) optionsController.abort();
    optionsLoading = true;
    query = search.value.trim();
    items = [];
    activeIndex = -1;
    renderOptions();
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void loadOptions(1);
    }, SEARCH_DEBOUNCE_MS);
  });
  listen(popover, 'mousedown', (event) => {
    // Keep focus in the search box so the popover stays open.
    if (event.target instanceof Element && event.target.closest('.comparison-option, button')) {
      event.preventDefault();
    }
  });
  listen(optionsList, 'click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const option = target?.closest<HTMLElement>('.comparison-option');
    if (option) choose(Number(option.dataset.index));
  });
  listen(more, 'click', () => {
    void loadOptions(page + 1);
    search.focus();
  });
  listen(picker, 'focusout', (event) => {
    const related = event instanceof FocusEvent ? event.relatedTarget : null;
    if (!(related instanceof Node) || !picker.contains(related)) {
      closePopover(false);
    }
  });
  listen(document, 'pointerdown', (event) => {
    if (!popover.hidden && (!(event.target instanceof Node) || !picker.contains(event.target))) {
      closePopover(false);
    }
  });
  listen(prev, 'click', () => stepRoute(-1));
  listen(next, 'click', () => stepRoute(1));
  bindRowEvents(section, results, listen);
  renderTrigger();
  activate();

  return { section, id: fixedId, destroy };
}

export function initRoutesComparison(): ComparisonController[] {
  for (const section of document.querySelectorAll<HTMLElement>('.variant-comparison')) {
    if (controllers.has(section)) continue;
    controllers.set(
      section,
      section.dataset.mode === 'saved'
        ? createSavedController(section)
        : createExploreController(section),
    );
  }
  if (!pageHideBound && controllers.size > 0) {
    window.addEventListener('pagehide', handlePageHide);
    pageHideBound = true;
  }
  return Array.from(controllers.values());
}

export function destroyRoutesComparison(): void {
  if (pageHideBound) {
    window.removeEventListener('pagehide', handlePageHide);
    pageHideBound = false;
  }
  for (const controller of controllers.values()) {
    controller.destroy();
  }
  controllers.clear();
}

export const RoutesComparison = Object.freeze({
  init: initRoutesComparison,
  destroy: destroyRoutesComparison,
});
