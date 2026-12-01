/**
 * Main coordinator for the Problem Identification Page (`/problems`).
 *
 * Wires map, data loader, UI panel, permalinks, area modal, header summary,
 * mobile filters, operator dropdown, popup interactions, and keyboard shortcuts
 * with full deterministic teardown via `destroy()`.
 */
import { FilterChipUtils } from '../components/filter-chip-utils';
import { HeaderSummary, type HeaderSummaryController } from '../components/header-summary';
import { MobileFilters, type MobileFiltersController } from '../components/mobile-filters';
import { OperatorDropdown } from '../components/operator-dropdown';
import { bindPopupInteractions } from '../components/popup-renderer';
import { byId } from '../shared/dom';
import { cancelCopyFeedback } from '../shared/permalinks';
import { escapeHtml, formatCount, isMobileViewport, showTemporaryMessage } from '../shared/utils';
import { ProblemsArea } from './problems-area';
import { ProblemsData } from './problems-data';
import {
  clearContextData,
  destroyProblemMap,
  initializeResize,
  initProblemMap,
  invalidateMapSize,
  releaseView,
  toggleContext,
} from './problems-map';
import { ProblemsPermalink } from './problems-permalink';
import { ProblemsState } from './problems-state';
import { ProblemsUI } from './problems-ui';

export interface ProblemsPageHandle {
  renderFiltersSummary(): void;
  destroy(): void;
}

export function initProblemsPage(): ProblemsPageHandle {
  const pageListeners = new AbortController();
  const listen = { signal: pageListeners.signal };

  let destroyed = false;
  let headerSummaryFiltersExpanded = false;
  let headerSummaryCollapsed = false;
  let headerSummaryController: HeaderSummaryController | null = null;
  let mobileFiltersController: MobileFiltersController | null = null;

  let invalidateSizeTimer: ReturnType<typeof setTimeout> | null = null;
  let keyboardHintBootTimer: ReturnType<typeof setTimeout> | null = null;
  let layoutBootTimer: ReturnType<typeof setTimeout> | null = null;

  const unbindPopupInteractions = bindPopupInteractions(document);

  function setMainLayoutHeights(): void {
    if (destroyed) return;
    const root = document.querySelector<HTMLElement>('.problems-page-root');
    if (!root) return;
    const viewportH = window.innerHeight || document.documentElement.clientHeight;
    const rootTop = root.getBoundingClientRect().top + window.scrollY;
    const desiredHeight = Math.max(300, viewportH - rootTop);
    root.style.height = `${desiredHeight}px`;

    if (invalidateSizeTimer !== null) {
      clearTimeout(invalidateSizeTimer);
    }
    invalidateSizeTimer = setTimeout(() => {
      invalidateSizeTimer = null;
      if (!destroyed) {
        invalidateMapSize();
      }
    }, 0);
  }

  function getActiveProblemsFilterCount(): number {
    return (
      ProblemsState.getSelectedProblemTypes().length +
      ProblemsState.getSelectedPriorities().length +
      ProblemsState.getSelectedAtlasOperators().length +
      (ProblemsState.getArea() ? 1 : 0)
    );
  }

  function updateSummaryStats(): void {
    const statsContainer = byId('headerSummaryStats');
    if (!statsContainer) return;

    const entries = ProblemsState.getTotalProblems() || 0;
    const problems = ProblemsState.getProblemCount() || 0;
    const types = ProblemsState.getSelectedProblemTypes();
    // The duplicates-only view lists groups; every other view lists stops, each with all its problems.
    const isGroupView = types.length === 1 && types[0] === 'duplicates';
    const unit = isGroupView
      ? entries === 1
        ? ' group'
        : ' groups'
      : entries === 1
        ? ' stop'
        : ' stops';

    statsContainer.innerHTML =
      `<div><i class="fas fa-exclamation-triangle"></i> ` +
      `${formatCount(problems)}${problems === 1 ? ' problem' : ' problems'}` +
      `${isGroupView ? ' in ' : ' at '}${formatCount(entries)}${unit}</div>`;
  }

  function applyHeaderSummaryLayoutState(): void {
    headerSummaryCollapsed = isMobileViewport();
    headerSummaryController?.setCollapsed(headerSummaryCollapsed, 'viewport');
  }

  let operatorDropdown: OperatorDropdown | null = null;

  function refreshProblemsAfterFilterChange(options: { syncOperatorDropdown?: boolean } = {}): void {
    if (options.syncOperatorDropdown) {
      operatorDropdown?.setSelection(ProblemsState.getSelectedAtlasOperators());
    }
    ProblemsState.resetPaginationState();
    void ProblemsData.initializeProblemTypeFilter();
    void ProblemsData.fetchProblems(1);
    renderFiltersSummary();
  }

  function clearAllProblemFilters(): void {
    ProblemsState.setSelectedProblemTypes([]);
    ProblemsState.setSelectedPriorities([]);
    ProblemsState.setSelectedAtlasOperators([]);
    ProblemsState.setArea(null);

    operatorDropdown?.setSelection([]);
    refreshProblemsAfterFilterChange();
  }

  function renderFiltersSummary(): void {
    FilterChipUtils.renderProblemChips('#activeFilters', {
      problemTypes: ProblemsState.getSelectedProblemTypes(),
      priorities: ProblemsState.getSelectedPriorities(),
      operators: ProblemsState.getSelectedAtlasOperators(),
      area: Boolean(ProblemsState.getArea()),
      onRemoveArea: () => {
        ProblemsState.setArea(null);
        refreshProblemsAfterFilterChange();
      },
      onRemoveType: (type) => {
        const next = ProblemsState.getSelectedProblemTypes().filter((t) => t !== type);
        ProblemsState.setSelectedProblemTypes(next);
        refreshProblemsAfterFilterChange();
      },
      onRemovePriority: (priority) => {
        const next = ProblemsState.getSelectedPriorities().filter((p) => p !== String(priority));
        ProblemsState.setSelectedPriorities(next);
        refreshProblemsAfterFilterChange();
      },
      onRemoveOperator: (op) => {
        const next = ProblemsState.getSelectedAtlasOperators().filter((o) => o !== op);
        ProblemsState.setSelectedAtlasOperators(next);
        refreshProblemsAfterFilterChange({ syncOperatorDropdown: true });
      },
    });

    updateSummaryStats();
    ProblemsArea.showOutline(ProblemsState.getProblemMap(), ProblemsState.getArea());

    const areaButton = byId('areaFilterButton');
    if (areaButton) {
      areaButton.classList.toggle('is-active', Boolean(ProblemsState.getArea()));
    }

    headerSummaryController?.syncFilters({
      activeFilterCount: getActiveProblemsFilterCount(),
      expanded: headerSummaryFiltersExpanded,
    });
  }

  function bindFilterEvents(): void {
    document.addEventListener(
      'change',
      (e: Event) => {
        const target = e.target instanceof Element ? e.target : null;
        const box = target?.closest<HTMLInputElement>('.filter-problem-type');
        if (!box) return;
        ProblemsData.updateProblemTypeFilter(String(box.value || ''), box.checked);
        renderFiltersSummary();
      },
      listen,
    );

    document.addEventListener(
      'click',
      (e: Event) => {
        const target = e.target instanceof Element ? e.target : null;
        const option = target?.closest<HTMLElement>('#priorityFilterProblems .priority-option');
        if (!option) return;
        e.preventDefault();
        ProblemsData.updatePriorityFilter(String(option.dataset.priority ?? 'all'));
        renderFiltersSummary();
      },
      listen,
    );

    const areaButton = byId('areaFilterButton');
    if (areaButton) {
      areaButton.addEventListener(
        'click',
        () => {
          const map = ProblemsState.getProblemMap();
          ProblemsArea.open(ProblemsState.getArea(), map ? map.getBounds() : null, (area) => {
            ProblemsState.setArea(area);
            refreshProblemsAfterFilterChange();
          });
        },
        listen,
      );
    }
  }

  ProblemsData.configure({
    displayProblem: (index) => {
      ProblemsUI.displayProblem(index, {
        entryNumber: ProblemsData.entryNumber,
        onDisplay: ProblemsPermalink.sync,
      });
    },
    updateNavButtons: (hasMore) => {
      ProblemsUI.updateNavButtons(hasMore);
    },
    updateFloatingChips: ProblemsUI.updateFloatingChips,
    renderFiltersSummary,
    releaseMapView: releaseView,
    clearContextData,
  });

  initProblemMap();
  ProblemsUI.setupIntersectionObserver();

  operatorDropdown = new OperatorDropdown('#atlasOperatorFilterProblems', {
    placeholder: 'Select operators...',
    multiple: true,
    onSelectionChange: (selectedOperators) => {
      ProblemsState.setSelectedAtlasOperators(selectedOperators);
      refreshProblemsAfterFilterChange();
    },
  });

  headerSummaryController = HeaderSummary.bind({
    getActiveFilterCount: getActiveProblemsFilterCount,
    filtersExpanded: headerSummaryFiltersExpanded,
    collapsed: isMobileViewport(),
    isMobileViewport,
    onFiltersExpandedChange: (expanded) => {
      headerSummaryFiltersExpanded = expanded;
    },
    onCollapsedChange: (collapsed, meta) => {
      headerSummaryCollapsed = collapsed;
      if (meta.source === 'mobile-toggle' && mobileFiltersController) {
        mobileFiltersController.setOpen(false, 'summary-toggle');
      }
    },
    onClearAll: clearAllProblemFilters,
  });

  if (document.querySelector('.top-filters-overlay') && byId('mobileFiltersToggleProblems')) {
    mobileFiltersController = MobileFilters.bind({
      elements: {
        overlay: '.top-filters-overlay',
        toggle: '#mobileFiltersToggleProblems',
      },
      isOpen: false,
      closeOnOutsideClick: true,
      closeOnEscape: true,
      onOpenChange: (open) => {
        if (open && isMobileViewport()) {
          headerSummaryCollapsed = true;
          headerSummaryController?.setCollapsed(true, 'mobile-filters');
        }
      },
    });
  }

  bindFilterEvents();
  applyHeaderSummaryLayoutState();

  // A permalink sets the filters and the entry to open.
  const linked = ProblemsPermalink.parse(window.location.search);
  ProblemsState.setSelectedProblemTypes(linked.problemTypes);
  ProblemsState.setSelectedPriorities(linked.priorities);
  ProblemsState.setSelectedAtlasOperators(linked.atlasOperators);
  ProblemsState.setArea(linked.area);
  operatorDropdown.setSelection(linked.atlasOperators);

  function warnLinkedStopMissing(): void {
    const params = new URLSearchParams(window.location.search);
    const named = (['sloid', 'osm'] as const)
      .filter((key) => params.has(key))
      .map((key) => `${key}=${params.get(key) ?? ''}`)
      .join(', ');
    showTemporaryMessage(
      `No problem found for the linked stop (${escapeHtml(named)}) with these filters. Showing the first entry.`,
      'warning',
      6000,
    );
  }

  if (linked.invalidStop) warnLinkedStopMissing();
  void ProblemsData.initializeProblemTypeFilter();
  void ProblemsData.fetchProblems(
    1,
    linked.focus ? { focus: linked.focus, onFocusMissing: warnLinkedStopMissing } : {},
  );
  renderFiltersSummary();

  initializeResize();

  keyboardHintBootTimer = setTimeout(() => {
    keyboardHintBootTimer = null;
    if (!destroyed) {
      ProblemsUI.showKeyboardHint();
    }
  }, 2000);

  window.addEventListener(
    'resize',
    () => {
      setMainLayoutHeights();
      applyHeaderSummaryLayoutState();
    },
    listen,
  );

  layoutBootTimer = setTimeout(() => {
    layoutBootTimer = null;
    if (!destroyed) {
      setMainLayoutHeights();
    }
  }, 300);

  function onClick(id: string, handler: (event: MouseEvent, button: HTMLElement) => void): void {
    const button = byId(id);
    if (button) {
      button.addEventListener(
        'click',
        (event) => {
          handler(event, button);
        },
        listen,
      );
    }
  }

  onClick('prevProblemBtn', () => {
    ProblemsData.navigateToPreviousProblem();
  });

  onClick('copyProblemLinkBtn', (_event, button) => {
    void ProblemsPermalink.copyCurrentLink(button);
  });

  onClick('nextProblemBtn', () => {
    ProblemsData.navigateToNextProblem();
  });

  onClick('toggleContextBtn', () => {
    toggleContext();
  });

  function scrollProblemContent(delta: number): void {
    const content = byId('actionButtonsContent');
    if (content) content.scrollTop += delta;
  }

  document.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.matches('input, textarea, select')) {
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        ProblemsUI.toggleKeyboardHint();
        return;
      }

      ProblemsUI.hideKeyboardHint();

      switch (e.key) {
        case 'ArrowRight':
        case ' ':
          e.preventDefault();
          ProblemsData.navigateToNextProblem();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          ProblemsData.navigateToPreviousProblem();
          break;
        case 'ArrowUp':
          e.preventDefault();
          scrollProblemContent(-150);
          break;
        case 'ArrowDown':
          e.preventDefault();
          scrollProblemContent(150);
          break;
        default:
          break;
      }
    },
    listen,
  );

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;

    if (invalidateSizeTimer !== null) {
      clearTimeout(invalidateSizeTimer);
      invalidateSizeTimer = null;
    }
    if (keyboardHintBootTimer !== null) {
      clearTimeout(keyboardHintBootTimer);
      keyboardHintBootTimer = null;
    }
    if (layoutBootTimer !== null) {
      clearTimeout(layoutBootTimer);
      layoutBootTimer = null;
    }

    unbindPopupInteractions();
    headerSummaryController?.destroy();
    headerSummaryController = null;
    mobileFiltersController?.destroy();
    mobileFiltersController = null;
    operatorDropdown?.destroy();
    operatorDropdown = null;

    ProblemsData.destroy();
    ProblemsUI.destroy();
    ProblemsArea.destroy();
    destroyProblemMap();
    pageListeners.abort();
    cancelCopyFeedback();
  }

  return {
    renderFiltersSummary,
    destroy,
  };
}
