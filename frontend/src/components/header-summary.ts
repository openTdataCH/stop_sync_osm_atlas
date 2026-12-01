/**
 * Shared header summary bar controller (mobile collapse, active-filter count toggle,
 * inline-vs-collapsible chip panel, copy-link visibility, and Clear All hook).
 */
import { resolveElement } from '../shared/dom';

const DEFAULT_SELECTORS = {
  summary: '#headerSummaryInfo',
  mobileToggle: '#headerSummaryMobileToggle',
  filtersToggle: '#headerSummaryFiltersToggle',
  filtersLabel: '#headerSummaryFiltersLabel',
  clearAll: '#clearAllFilters',
  filtersPanel: '#headerSummaryFiltersPanel',
  filtersRow: '#headerSummaryFiltersRow',
  copyLink: '#copyMapLink',
} as const;

export interface HeaderSummaryElementOverrides {
  summary?: string | HTMLElement | null;
  mobileToggle?: string | HTMLElement | null;
  filtersToggle?: string | HTMLButtonElement | null;
  filtersLabel?: string | HTMLElement | null;
  clearAll?: string | HTMLElement | null;
  filtersPanel?: string | HTMLElement | null;
  filtersRow?: string | HTMLElement | null;
  copyLink?: string | HTMLElement | null;
}

interface ResolvedHeaderSummaryElements {
  summary: HTMLElement | null;
  mobileToggle: HTMLElement | null;
  filtersToggle: HTMLButtonElement | null;
  filtersLabel: HTMLElement | null;
  clearAll: HTMLElement | null;
  filtersPanel: HTMLElement | null;
  filtersRow: HTMLElement | null;
  copyLink: HTMLElement | null;
}

export interface SyncFiltersOptions {
  activeFilterCount?: number;
  expanded?: boolean;
  inlineLimit?: number;
  elements?: HeaderSummaryElementOverrides;
}

export interface HeaderSummaryChangeMeta {
  source: string;
  event: Event | null;
}

export interface HeaderSummaryBindOptions {
  elements?: HeaderSummaryElementOverrides;
  collapsed?: boolean;
  filtersExpanded?: boolean;
  activeFilterCount?: number;
  inlineLimit?: number;
  getActiveFilterCount?: () => number;
  isMobileViewport?: () => boolean;
  onCollapsedChange?: (collapsed: boolean, meta: HeaderSummaryChangeMeta) => void;
  onFiltersExpandedChange?: (expanded: boolean, meta: HeaderSummaryChangeMeta) => void;
  onClearAll?: (event: MouseEvent) => void;
}

export interface HeaderSummaryState {
  collapsed: boolean;
  filtersExpanded: boolean;
  activeFilterCount: number | null;
}

export interface HeaderSummaryController {
  setCollapsed(collapsed: boolean, source?: string, event?: Event | null): void;
  setFiltersExpanded(expanded: boolean, source?: string, event?: Event | null): void;
  syncFilters(next?: { activeFilterCount?: number; expanded?: boolean }): void;
  getState(): HeaderSummaryState;
  destroy(): void;
}

function resolveOverride<T extends Element = HTMLElement>(
  reference: string | T | null | undefined,
  fallbackSelector: string,
): T | null {
  return resolveElement<T>(reference === undefined ? fallbackSelector : reference);
}

function resolveElements(
  overrides: HeaderSummaryElementOverrides = {},
): ResolvedHeaderSummaryElements {
  return {
    summary: resolveOverride<HTMLElement>(overrides.summary, DEFAULT_SELECTORS.summary),
    mobileToggle: resolveOverride<HTMLElement>(overrides.mobileToggle, DEFAULT_SELECTORS.mobileToggle),
    filtersToggle: resolveOverride<HTMLButtonElement>(
      overrides.filtersToggle,
      DEFAULT_SELECTORS.filtersToggle,
    ),
    filtersLabel: resolveOverride<HTMLElement>(overrides.filtersLabel, DEFAULT_SELECTORS.filtersLabel),
    clearAll: resolveOverride<HTMLElement>(overrides.clearAll, DEFAULT_SELECTORS.clearAll),
    filtersPanel: resolveOverride<HTMLElement>(overrides.filtersPanel, DEFAULT_SELECTORS.filtersPanel),
    filtersRow: resolveOverride<HTMLElement>(overrides.filtersRow, DEFAULT_SELECTORS.filtersRow),
    copyLink: resolveOverride<HTMLElement>(overrides.copyLink, DEFAULT_SELECTORS.copyLink),
  };
}

export function getCountText(count: number): string {
  return `${count} filter${count !== 1 ? 's' : ''} active`;
}

export function setCollapsed(
  collapsed: boolean,
  elementOverrides?: HeaderSummaryElementOverrides,
): void {
  const elements = resolveElements(elementOverrides);
  if (!elements.summary || !elements.mobileToggle) return;

  elements.summary.classList.toggle('header-summary--collapsed', Boolean(collapsed));
  elements.mobileToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
}

export function syncFilters(options: SyncFiltersOptions = {}): void {
  const activeFilterCount = Number(options.activeFilterCount) || 0;
  const expanded = Boolean(options.expanded);
  const inlineLimit = options.inlineLimit == null ? 2 : Number(options.inlineLimit);
  const elements = resolveElements(options.elements);
  const { filtersToggle: toggle, filtersLabel: label, clearAll, filtersPanel: panel, filtersRow: row } =
    elements;
  const icon = toggle ? toggle.querySelector('.header-summary__filters-toggle-icon') : null;

  if (!toggle || !label) return;

  // Without filters the plain page address already shows the same thing.
  if (elements.copyLink) {
    elements.copyLink.classList.toggle('d-none', activeFilterCount === 0);
  }

  if (activeFilterCount > 0 && activeFilterCount <= inlineLimit) {
    if (row) row.classList.add('d-none');
    if (panel) panel.classList.remove('d-none');
    if (clearAll) clearAll.classList.add('d-none');
    toggle.disabled = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (icon) icon.classList.add('d-none');
    return;
  }

  if (row) row.classList.remove('d-none');

  if (activeFilterCount > 0) {
    label.textContent = `Filters: ${getCountText(activeFilterCount)}`;
    toggle.disabled = false;
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (clearAll) clearAll.classList.remove('d-none');
    if (icon) icon.classList.remove('d-none');
    if (panel) panel.classList.toggle('d-none', !expanded);
    return;
  }

  label.textContent = 'Filters: None (All entries)';
  toggle.disabled = true;
  toggle.setAttribute('aria-expanded', 'false');
  if (clearAll) clearAll.classList.add('d-none');
  if (icon) icon.classList.add('d-none');
  if (panel) panel.classList.add('d-none');
}

/**
 * Bind the generic summary controls.
 *
 * The returned controller owns only the listeners it creates and must be
 * destroyed when its page/widget is removed.
 */
export function bindHeaderSummary(options: HeaderSummaryBindOptions = {}): HeaderSummaryController {
  const elements = resolveElements(options.elements);
  let destroyed = false;

  const hasInitialCollapsed = options.collapsed !== undefined;
  const hasInitialFiltersExpanded = options.filtersExpanded !== undefined;
  const hasInitialFilterCount = options.activeFilterCount !== undefined;
  let ownsFilterCount = hasInitialFilterCount || typeof options.getActiveFilterCount === 'function';
  let hasExplicitCount = hasInitialFilterCount && typeof options.getActiveFilterCount !== 'function';

  const state: HeaderSummaryState = {
    collapsed: hasInitialCollapsed
      ? Boolean(options.collapsed)
      : Boolean(elements.summary?.classList.contains('header-summary--collapsed')),
    filtersExpanded: hasInitialFiltersExpanded
      ? Boolean(options.filtersExpanded)
      : elements.filtersToggle?.getAttribute('aria-expanded') === 'true',
    activeFilterCount: hasInitialFilterCount ? Number(options.activeFilterCount) || 0 : null,
  };

  function resolveActiveFilterCount(): number {
    if (!hasExplicitCount && typeof options.getActiveFilterCount === 'function') {
      return Number(options.getActiveFilterCount()) || 0;
    }
    return state.activeFilterCount ?? 0;
  }

  function applyCollapsed(): void {
    setCollapsed(state.collapsed, elements);
  }

  function applyFilters(): void {
    if (ownsFilterCount) {
      state.activeFilterCount = resolveActiveFilterCount();
      syncFilters({
        activeFilterCount: state.activeFilterCount,
        expanded: state.filtersExpanded,
        inlineLimit: options.inlineLimit,
        elements,
      });
      return;
    }

    // A server-rendered page may only need common toggle wiring and may
    // not expose a client-side count. Preserve its existing label/state.
    if (elements.filtersToggle) {
      elements.filtersToggle.setAttribute('aria-expanded', state.filtersExpanded ? 'true' : 'false');
    }
    if (elements.filtersPanel) {
      elements.filtersPanel.classList.toggle('d-none', !state.filtersExpanded);
    }
  }

  function changeMeta(source?: string, event?: Event | null): HeaderSummaryChangeMeta {
    return {
      source: source || 'api',
      event: event ?? null,
    };
  }

  function setCollapsedState(collapsed: boolean, source?: string, event?: Event | null): void {
    if (destroyed) return;
    const next = Boolean(collapsed);
    const changed = state.collapsed !== next;
    state.collapsed = next;
    applyCollapsed();

    if (changed) {
      options.onCollapsedChange?.(next, changeMeta(source, event));
    }
  }

  function setFiltersExpanded(expanded: boolean, source?: string, event?: Event | null): void {
    if (destroyed) return;
    const next = Boolean(expanded);
    const changed = state.filtersExpanded !== next;
    state.filtersExpanded = next;
    applyFilters();

    if (changed) {
      options.onFiltersExpandedChange?.(next, changeMeta(source, event));
    }
  }

  function syncControllerFilters(next: { activeFilterCount?: number; expanded?: boolean } = {}): void {
    if (destroyed) return;

    if (next.activeFilterCount !== undefined) {
      ownsFilterCount = true;
      hasExplicitCount = true;
      state.activeFilterCount = Number(next.activeFilterCount) || 0;
    } else if (typeof options.getActiveFilterCount === 'function') {
      hasExplicitCount = false;
    }

    if (next.expanded !== undefined) {
      state.filtersExpanded = Boolean(next.expanded);
    }

    applyFilters();
  }

  const handleFiltersToggle = (event: MouseEvent): void => {
    if (elements.filtersToggle?.disabled) return;
    event.preventDefault();
    setFiltersExpanded(!state.filtersExpanded, 'filters-toggle', event);
  };

  const handleMobileToggle = (event: MouseEvent): void => {
    const isMobile =
      typeof options.isMobileViewport !== 'function' || options.isMobileViewport();
    if (!isMobile) return;

    event.preventDefault();
    setCollapsedState(!state.collapsed, 'mobile-toggle', event);
  };

  const onClearAll = options.onClearAll;
  const handleClearAll = (event: MouseEvent): void => {
    event.preventDefault();
    onClearAll?.(event);
  };

  const boundFiltersToggle = Boolean(elements.filtersToggle);
  const boundMobileToggle = Boolean(elements.mobileToggle);
  const boundClearAll = Boolean(elements.clearAll && typeof onClearAll === 'function');

  if (boundFiltersToggle && elements.filtersToggle) {
    elements.filtersToggle.addEventListener('click', handleFiltersToggle);
  }
  if (boundMobileToggle && elements.mobileToggle) {
    elements.mobileToggle.addEventListener('click', handleMobileToggle);
  }
  if (boundClearAll && elements.clearAll) {
    elements.clearAll.addEventListener('click', handleClearAll);
  }

  if (hasInitialCollapsed) applyCollapsed();
  if (ownsFilterCount || hasInitialFiltersExpanded) applyFilters();

  return {
    setCollapsed: setCollapsedState,
    setFiltersExpanded,
    syncFilters: syncControllerFilters,
    getState(): HeaderSummaryState {
      return {
        collapsed: state.collapsed,
        filtersExpanded: state.filtersExpanded,
        activeFilterCount: ownsFilterCount ? resolveActiveFilterCount() : null,
      };
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;

      if (boundFiltersToggle && elements.filtersToggle) {
        elements.filtersToggle.removeEventListener('click', handleFiltersToggle);
      }
      if (boundMobileToggle && elements.mobileToggle) {
        elements.mobileToggle.removeEventListener('click', handleMobileToggle);
      }
      if (boundClearAll && elements.clearAll) {
        elements.clearAll.removeEventListener('click', handleClearAll);
      }
    },
  };
}

export const HeaderSummary = Object.freeze({
  getCountText,
  setCollapsed,
  syncFilters,
  bind: bindHeaderSummary,
});
