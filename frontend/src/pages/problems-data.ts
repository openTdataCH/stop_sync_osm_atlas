/**
 * Data fetching, filtering, grouping, and pagination for the Problem Identification Page.
 *
 * Uses AbortController + monotonic sequence numbers for both `/api/problems` and
 * `/api/problems/stats` so filter changes cancel stale requests immediately, and
 * decouples UI/map updates via explicit injected hooks (zero circular imports).
 */
import type { ProblemsPageResponse, ProblemStatsResponse, StopData } from '../../types/api';
import { fetchApi } from '../shared/api';
import { byId } from '../shared/dom';
import { isAbortError, showTemporaryMessage } from '../shared/utils';
import { formatArea } from './problems-area';
import {
  entryMatchesFocus,
  sync as syncPermalink,
  type ProblemFocus,
} from './problems-permalink';
import {
  getProblemsPageTypeLabel,
  getProblemsPageTypeMeta,
  isProblemDuplicateGroup,
  isProblemsPageTypeKey,
  PROBLEMS_PAGE_SIZE,
  PROBLEMS_PAGE_TYPES,
  ProblemsState,
  type ProblemEntry,
  type ProblemItem,
  type ProblemsPageTypeKey,
} from './problems-state';

export const PAGE_SIZE = PROBLEMS_PAGE_SIZE;
export const ALL_PROBLEM_TYPES = PROBLEMS_PAGE_TYPES;

export interface ProblemsDataHooks {
  displayProblem?: (index: number) => void;
  updateNavButtons?: (hasMorePages: boolean) => void;
  updateFloatingChips?: (problem: ProblemItem | null) => void;
  renderFiltersSummary?: () => void;
  releaseMapView?: () => void;
  clearContextData?: () => void;
}

export interface FetchProblemsOptions {
  focus?: ProblemFocus | null;
  onFocusMissing?: () => void;
  prepend?: boolean;
  /** True for background page prefetching (does not show "Loading..." or re-render current entry). */
  background?: boolean;
  /** True when clicking Next at the boundary of loaded entries to advance once the next page arrives. */
  advanceOnLoad?: boolean;
}

type ActiveFetchMode = 'fresh' | 'prepend' | 'prefetch' | 'append_advance';

let hooks: ProblemsDataHooks = {};
let activeProblemsRequest: AbortController | null = null;
let activeProblemsMode: ActiveFetchMode | null = null;
let activeProblemsPromise: Promise<void> | null = null;
let problemsRequestSequence = 0;
let pendingAdvanceAfterAppend = false;

let activeStatsRequest: AbortController | null = null;
let statsRequestSequence = 0;

export function configureProblemsData(nextHooks: ProblemsDataHooks): void {
  hooks = { ...nextHooks };
}

export function resetProblemsDataHooks(): void {
  hooks = {};
}

function getNormalizedProblemTypeSelection(
  selectedTypes: readonly string[] | null | undefined,
): ProblemsPageTypeKey[] {
  return Array.isArray(selectedTypes) ? selectedTypes.filter(isProblemsPageTypeKey) : [];
}

function getSelectedTypes(): ProblemsPageTypeKey[] {
  return ProblemsState.getSelectedProblemTypes();
}

function getSelectedPriorities(): string[] {
  return ProblemsState.getSelectedPriorities();
}

export function getEffectiveSelectedTypes(
  selectedTypes: readonly string[] = getSelectedTypes(),
): ProblemsPageTypeKey[] {
  const normalizedSelection = getNormalizedProblemTypeSelection(selectedTypes);
  if (normalizedSelection.length === 0) {
    return [...ALL_PROBLEM_TYPES];
  }
  return ALL_PROBLEM_TYPES.filter((type) => normalizedSelection.includes(type));
}

export function isAllProblemTypesSelected(
  selectedTypes: readonly string[] = getSelectedTypes(),
): boolean {
  return getNormalizedProblemTypeSelection(selectedTypes).length === 0;
}

export function computeNextProblemTypeSelection(
  currentTypes: readonly string[],
  newType: string,
  isChecked: boolean,
): ProblemsPageTypeKey[] {
  if (newType === 'all') {
    return [];
  }

  let next = getEffectiveSelectedTypes(currentTypes);

  if (isChecked) {
    if (isProblemsPageTypeKey(newType) && !next.includes(newType)) {
      next = [...next, newType];
    }
  } else {
    next = next.filter((type) => type !== newType);
  }

  next = ALL_PROBLEM_TYPES.filter((type) => next.includes(type));

  if (next.length === 0 || next.length === ALL_PROBLEM_TYPES.length) {
    return [];
  }

  return next;
}

export function getProblemTypeParamValue(): string {
  const selectedTypes = getSelectedTypes();
  if (selectedTypes.length === 0) return 'all';
  return selectedTypes.join(',');
}

export function groupProblemsByEntry(problems: readonly ProblemItem[]): ProblemEntry[] {
  const grouped = new Map<string, ProblemEntry>();
  const selectedTypes = getSelectedTypes();

  for (const problem of problems) {
    // A duplicate group of the duplicates-only view is one entry; otherwise an entry
    // is one stop with all its problems, its duplicate problem included, so the entries
    // are the stops the server counts.
    let entryKey: string;
    if (isProblemDuplicateGroup(problem)) {
      entryKey = `group_${problem.id}`;
    } else {
      const stop = problem as StopData;
      const keyId = stop.stop_id ?? stop.id;
      const lat = stop.atlas_lat ?? stop.osm_lat;
      const lon = stop.atlas_lon ?? stop.osm_lon;
      entryKey = `${keyId}_${lat}_${lon}`;
    }

    let bucket = grouped.get(entryKey);
    if (!bucket) {
      bucket = [];
      grouped.set(entryKey, bucket);
    }
    bucket.push(problem);
  }

  const orderGroup = (items: ProblemEntry): ProblemEntry =>
    items.slice().sort((a, b) => {
      const priorityA =
        a.priority != null && Number.isFinite(Number(a.priority)) ? Number(a.priority) : 999;
      const priorityB =
        b.priority != null && Number.isFinite(Number(b.priority)) ? Number(b.priority) : 999;
      if (priorityA !== priorityB) return priorityA - priorityB;

      if (selectedTypes.length > 0) {
        const aMatch =
          a.problem && isProblemsPageTypeKey(a.problem) && selectedTypes.includes(a.problem)
            ? 1
            : 0;
        const bMatch =
          b.problem && isProblemsPageTypeKey(b.problem) && selectedTypes.includes(b.problem)
            ? 1
            : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
      }
      return String(a.problem ?? '').localeCompare(String(b.problem ?? ''));
    });

  return Array.from(grouped.values(), orderGroup);
}

function setText(id: string, text: string): void {
  const el = byId(id);
  if (el) el.textContent = text;
}

function setChecked(id: string, checked: boolean): void {
  const el = byId<HTMLInputElement>(id);
  if (el) el.checked = checked;
}

export function updateTypeButtonDisplay(): void {
  const selectedTypes = getSelectedTypes();
  const effectiveSelectedTypes = getEffectiveSelectedTypes(selectedTypes);

  let buttonText: string;
  if (isAllProblemTypesSelected(selectedTypes)) {
    buttonText = 'Type: All';
  } else if (selectedTypes.length === 1) {
    buttonText = `Type: ${getProblemsPageTypeLabel(selectedTypes[0]!)}`;
  } else {
    buttonText = `Type: ${selectedTypes.length} selected`;
  }
  setText('typeFilterButtonProblems', buttonText);

  setChecked('filterProblemTypeAll', isAllProblemTypesSelected(selectedTypes));
  for (const type of ALL_PROBLEM_TYPES) {
    const meta = getProblemsPageTypeMeta(type);
    setChecked(meta.checkboxId, effectiveSelectedTypes.includes(type));
  }
}

export function syncPrioritySelectionUi(): void {
  const selectedPriorities = getSelectedPriorities();
  const circle = (priority: string): Element | null =>
    document.querySelector(
      `#priorityFilterProblems .priority-option[data-priority="${priority}"] .priority-circle`,
    );
  document
    .querySelectorAll('#priorityFilterProblems .priority-circle')
    .forEach((item) => item.classList.remove('selected'));
  (selectedPriorities.length > 0 ? selectedPriorities : ['all']).forEach((priority) => {
    const selected = circle(priority);
    if (selected) selected.classList.add('selected');
  });
}

function reloadProblemsWithUpdatedFilters(): void {
  ProblemsState.resetPaginationState();
  void fetchProblems(1);
  void initializeProblemTypeFilter();
}

export function updateProblemTypeFilter(newType: string, isChecked: boolean): void {
  const current = getSelectedTypes();
  const next = computeNextProblemTypeSelection(current, newType, isChecked);

  ProblemsState.setSelectedProblemTypes(next);
  updateTypeButtonDisplay();
  reloadProblemsWithUpdatedFilters();
}

export function updatePriorityFilter(priority: string | number = 'all'): void {
  const current = getSelectedPriorities();
  let next: string[];

  if (String(priority) === 'all') {
    next = [];
  } else {
    const pr = String(priority);
    next = current.includes(pr) ? current.filter((item) => item !== pr) : [...current, pr];
  }

  ProblemsState.setSelectedPriorities(next);
  syncPrioritySelectionUi();
  reloadProblemsWithUpdatedFilters();
}

// The operator, priority and area filters that both the list and the type
// counts are requested with; fetchJson leaves out the empty ones.
function filterParams(): Record<string, string> {
  const area = ProblemsState.getArea();
  return {
    atlas_operator: ProblemsState.getSelectedAtlasOperators().join(','),
    priority: getSelectedPriorities().join(','),
    bbox: area ? formatArea(area) : '',
  };
}

// Pages hold PAGE_SIZE stops (or duplicate groups), so the total in stops
// tells whether a later page exists.
export function hasMorePages(): boolean {
  return ProblemsState.getCurrentPage() * PAGE_SIZE < ProblemsState.getTotalProblems();
}

// 1-based position of a loaded entry in the whole filtered list. A list
// opened on page p starts at (p - 1) * PAGE_SIZE + 1. The total counts
// stops while a stop's duplicate problem can form its own entry, so this
// is approximate away from page 1, but numbers never change once shown.
export function entryNumber(index: number): number {
  return ProblemsState.getEntryNumberOffset() + index + 1;
}

function abortProblemsRequest(): void {
  const controller = activeProblemsRequest;
  activeProblemsRequest = null;
  activeProblemsMode = null;
  activeProblemsPromise = null;
  if (controller) {
    controller.abort();
  }
}

function abortStatsRequest(): void {
  const controller = activeStatsRequest;
  activeStatsRequest = null;
  if (controller) {
    controller.abort();
  }
}

function hasPayloadError(data: ProblemsPageResponse): boolean {
  return 'error' in data && Boolean((data as { error?: unknown }).error);
}

/**
 * Load a page of problems.
 *
 * - Fresh loads (page 1, focus permalink, filter change) abort any in-flight
 *   request immediately so filter changes are never dropped.
 * - Background prefetches (`options.background = true`) append silently without
 *   overwriting `#problemTypeDisplay` or re-rendering/resetting zoom on the
 *   currently viewed entry.
 * - Clicking Next at the end of loaded entries (`options.advanceOnLoad = true`)
 *   advances cleanly to `currentProblemIndex + 1` once the next page arrives.
 */
export function fetchProblems(
  page = 1,
  options: FetchProblemsOptions = {},
): Promise<void> {
  const isPrepend = Boolean(options.prepend);
  const isFresh = !isPrepend && (Boolean(options.focus) || page === 1);
  const mode: ActiveFetchMode = isPrepend
    ? 'prepend'
    : isFresh
      ? 'fresh'
      : options.advanceOnLoad
        ? 'append_advance'
        : options.background
          ? 'prefetch'
          : 'append_advance';

  if (mode === 'fresh') {
    pendingAdvanceAfterAppend = false;
    abortProblemsRequest();
  } else if (mode === 'prefetch') {
    // Do not overlap with any in-flight request.
    if (activeProblemsRequest) {
      return activeProblemsPromise ?? Promise.resolve();
    }
  } else if (mode === 'append_advance') {
    if (activeProblemsRequest) {
      if (activeProblemsMode === 'prefetch' || activeProblemsMode === 'append_advance') {
        pendingAdvanceAfterAppend = true;
        return activeProblemsPromise ?? Promise.resolve();
      }
      return activeProblemsPromise ?? Promise.resolve();
    }
  } else if (mode === 'prepend') {
    if (activeProblemsRequest) {
      if (activeProblemsMode === 'prefetch') {
        pendingAdvanceAfterAppend = false;
        abortProblemsRequest();
      } else {
        return activeProblemsPromise ?? Promise.resolve();
      }
    }
  }

  const requestSequence = ++problemsRequestSequence;
  const controller = new window.AbortController();
  activeProblemsRequest = controller;
  activeProblemsMode = mode;
  ProblemsState.setIsLoadingMore(true);

  if (mode === 'fresh' || mode === 'prepend') {
    setText('problemTypeDisplay', 'Loading...');
  }

  const params: Record<string, string | number> = {
    page,
    limit: PAGE_SIZE,
    problem_type: getProblemTypeParamValue(),
    include_routes: 1,
    ...filterParams(),
  };
  if (options.focus) {
    if (options.focus.sloid) params.focus_sloid = options.focus.sloid;
    if (options.focus.osm_node_id) params.focus_osm_node_id = options.focus.osm_node_id;
  }

  const promise = fetchApi('/api/problems', params, { signal: controller.signal })
    .then(
      (data: ProblemsPageResponse) => {
        if (requestSequence !== problemsRequestSequence) return;

        if (hasPayloadError(data)) {
          if (mode !== 'prefetch' || pendingAdvanceAfterAppend) {
            setText('problemTypeDisplay', 'Error loading problems.');
          }
          pendingAdvanceAfterAppend = false;
          return;
        }

        const shownEntry = ProblemsState.getCurrentEntryProblems();
        const shownFirst = shownEntry[0] ?? null;
        const shownIndexBefore = ProblemsState.getCurrentProblemIndex();

        if (mode === 'fresh') {
          ProblemsState.setAllProblems(data.problems);
          ProblemsState.setTotalProblems(data.total);
          ProblemsState.setProblemCount(data.problem_count);
          ProblemsState.setFirstLoadedPage(data.page);
          ProblemsState.setCurrentPage(data.page);
          ProblemsState.setEntryNumberOffset((data.page - 1) * PAGE_SIZE);
        } else if (mode === 'prepend') {
          ProblemsState.setAllProblems([...data.problems, ...ProblemsState.getAllProblems()]);
          ProblemsState.setFirstLoadedPage(data.page);
        } else {
          ProblemsState.addProblems(data.problems);
          ProblemsState.setCurrentPage(data.page);
        }

        const problemsByEntry = groupProblemsByEntry(ProblemsState.getAllProblems());
        ProblemsState.setProblemsByEntry(problemsByEntry);

        const allProblems = ProblemsState.getAllProblems();
        if (allProblems.length === 0) {
          pendingAdvanceAfterAppend = false;
          setText('problemTypeDisplay', 'No problems found for this filter combination.');
          const content = byId('actionButtonsContent');
          if (content) content.innerHTML = '';
          hooks.updateFloatingChips?.(null);
          ProblemsState.setCurrentEntryProblems([]);
          ProblemsState.setCurrentProblem(null);
          syncPermalink();

          ProblemsState.getProblemMarkersLayer()?.clearLayers();
          ProblemsState.getProblemLinesLayer()?.clearLayers();
          hooks.releaseMapView?.();
          hooks.clearContextData?.();
          if (options.focus) {
            options.onFocusMissing?.();
          }
        } else if (mode === 'prepend') {
          // Regrouping moved the entry on screen; keep its number and step back from it.
          const foundShownIndex = shownFirst
            ? problemsByEntry.findIndex((entry) => entry.includes(shownFirst))
            : -1;
          const shownIndex = Math.max(0, foundShownIndex);
          ProblemsState.setEntryNumberOffset(
            data.page === 1
              ? 0
              : ProblemsState.getEntryNumberOffset() - (shownIndex - shownIndexBefore),
          );
          ProblemsState.setCurrentProblemIndex(Math.max(0, shownIndex - 1));
          ProblemsState.setCurrentEntryProblemIndex(0);
          hooks.displayProblem?.(ProblemsState.getCurrentProblemIndex());
        } else if (mode === 'fresh') {
          if (options.focus) {
            const focusIndex = problemsByEntry.findIndex((entry) =>
              entryMatchesFocus(entry, options.focus!),
            );
            ProblemsState.setCurrentProblemIndex(Math.max(0, focusIndex));
            if (data.focus_found === false || focusIndex === -1) {
              options.onFocusMissing?.();
            }
          } else {
            ProblemsState.setCurrentProblemIndex(0);
          }
          hooks.displayProblem?.(ProblemsState.getCurrentProblemIndex());
        } else {
          // Append mode (`prefetch` or `append_advance`):
          // Keep the currently viewed entry anchored if regrouping shifted anything.
          const foundShownIndex = shownFirst
            ? problemsByEntry.findIndex((entry) => entry.includes(shownFirst))
            : -1;
          const anchoredIndex = foundShownIndex !== -1 ? foundShownIndex : shownIndexBefore;
          if (anchoredIndex >= 0 && anchoredIndex < problemsByEntry.length) {
            ProblemsState.setCurrentProblemIndex(anchoredIndex);
            ProblemsState.setCurrentEntryProblems(problemsByEntry[anchoredIndex]!);
          }

          const shouldAdvance = mode === 'append_advance' || pendingAdvanceAfterAppend;
          pendingAdvanceAfterAppend = false;

          if (shouldAdvance) {
            const nextIndex = anchoredIndex + 1;
            if (nextIndex >= 0 && nextIndex < problemsByEntry.length) {
              ProblemsState.setCurrentProblemIndex(nextIndex);
              ProblemsState.setCurrentEntryProblemIndex(0);
              hooks.displayProblem?.(nextIndex);
            }
          }
        }

        hooks.updateNavButtons?.(hasMorePages());
        hooks.renderFiltersSummary?.();
      },
      (error: unknown) => {
        if (requestSequence !== problemsRequestSequence || isAbortError(error)) {
          return;
        }
        const isForeground = mode !== 'prefetch' || pendingAdvanceAfterAppend;
        pendingAdvanceAfterAppend = false;
        if (isForeground) {
          setText('problemTypeDisplay', 'Error loading problems.');
        } else {
          console.warn('Could not prefetch the next problems page:', error);
        }
      },
    )
    .finally(() => {
      if (requestSequence === problemsRequestSequence) {
        activeProblemsRequest = null;
        activeProblemsMode = null;
        activeProblemsPromise = null;
        ProblemsState.setIsLoadingMore(false);
      }
    });

  activeProblemsPromise = promise;
  return promise;
}

export function initializeProblemTypeFilter(): Promise<void> {
  const requestSequence = ++statsRequestSequence;
  abortStatsRequest();
  const controller = new window.AbortController();
  activeStatsRequest = controller;

  return fetchApi('/api/problems/stats', filterParams(), { signal: controller.signal })
    .then(
      (stats: ProblemStatsResponse) => {
        if (requestSequence !== statsRequestSequence) return;
        const count = (type: string): string => String(stats[type]?.all ?? 0);
        setText('typeCountAll', count('all'));
        for (const type of ALL_PROBLEM_TYPES) {
          const meta = getProblemsPageTypeMeta(type);
          setText(meta.countElementId, count(type));
        }

        updateTypeButtonDisplay();
        syncPrioritySelectionUi();
      },
      (error: unknown) => {
        if (requestSequence !== statsRequestSequence || isAbortError(error)) return;
        console.warn('Could not load the problem counts:', error);
      },
    )
    .finally(() => {
      if (requestSequence === statsRequestSequence) {
        activeStatsRequest = null;
      }
    });
}

export function prefetchNextPageIfNeeded(): void {
  const buffer = 20;
  const problemsByEntry = ProblemsState.getProblemsByEntry();
  const currentProblemIndex = ProblemsState.getCurrentProblemIndex();

  if (
    !ProblemsState.getIsLoadingMore() &&
    hasMorePages() &&
    currentProblemIndex >= problemsByEntry.length - buffer
  ) {
    void fetchProblems(ProblemsState.getCurrentPage() + 1, { background: true });
  }
}

export function navigateToNextProblem(): void {
  const problemsByEntry = ProblemsState.getProblemsByEntry();
  const currentProblemIndex = ProblemsState.getCurrentProblemIndex();
  const totalEntries = problemsByEntry.length;

  if (currentProblemIndex < totalEntries - 1) {
    ProblemsState.setCurrentProblemIndex(currentProblemIndex + 1);
    ProblemsState.setCurrentEntryProblemIndex(0);

    hooks.displayProblem?.(ProblemsState.getCurrentProblemIndex());
    hooks.updateNavButtons?.(hasMorePages());
    prefetchNextPageIfNeeded();
  } else if (hasMorePages()) {
    showTemporaryMessage('Loading more problems...', 'info');
    void fetchProblems(ProblemsState.getCurrentPage() + 1, { advanceOnLoad: true });
  } else {
    showTemporaryMessage(
      'You have reached the last entry for this filter combination.',
      'success',
    );
  }
}

export function navigateToPreviousProblem(): void {
  const currentProblemIndex = ProblemsState.getCurrentProblemIndex();
  if (currentProblemIndex > 0) {
    ProblemsState.setCurrentProblemIndex(currentProblemIndex - 1);
    ProblemsState.setCurrentEntryProblemIndex(0);
    hooks.displayProblem?.(ProblemsState.getCurrentProblemIndex());
    hooks.updateNavButtons?.(hasMorePages());
  } else if (ProblemsState.getFirstLoadedPage() > 1) {
    void fetchProblems(ProblemsState.getFirstLoadedPage() - 1, { prepend: true });
  }
}

/**
 * Abort any in-flight problem/stats requests and clear injected page hooks.
 */
export function destroy(): void {
  problemsRequestSequence += 1;
  statsRequestSequence += 1;
  pendingAdvanceAfterAppend = false;
  abortProblemsRequest();
  abortStatsRequest();
  ProblemsState.setIsLoadingMore(false);
  resetProblemsDataHooks();
}

export const ProblemsData = Object.freeze({
  ALL_PROBLEM_TYPES,
  PAGE_SIZE,
  configure: configureProblemsData,
  resetHooks: resetProblemsDataHooks,
  destroy,
  hasMorePages,
  entryNumber,
  navigateToPreviousProblem,
  computeNextProblemTypeSelection,
  getEffectiveSelectedTypes,
  isAllProblemTypesSelected,
  groupProblemsByEntry,
  updateProblemTypeFilter,
  updateTypeButtonDisplay,
  syncPrioritySelectionUi,
  fetchProblems,
  prefetchNextPageIfNeeded,
  initializeProblemTypeFilter,
  navigateToNextProblem,
  updatePriorityFilter,
  getProblemTypeParamValue,
});
