/**
 * Stop popups of the main map, the problems view and the route maps, and the delegated interaction binder every
 * stop popup uses, the GTFS↔SLOID map's included. The cards are built in popup-bubbles, the comparison of a stop's
 * matches in popup-compare and the GTFS↔SLOID map's popups in popup-gtfs-sloid.
 *
 * Security & UX guarantees, across these modules:
 * - Zero inline `onclick` attributes — all interactions dispatch via `data-popup-action`.
 * - All untrusted ATLAS/OSM/GTFS fields and attributes are HTML-escaped via `escapeHtml`.
 * - Filter and route filter links are opt-in (`enableFilterLinks`, `enableRouteLinks` default to `false`).
 * - Every `target="_blank"` link carries `rel="noopener noreferrer"`.
 */
import { parseOsmElementRef, type OsmElementRef } from '../shared/osm';
import { refreshPopupLayoutForElement } from './move-popup';
import {
  buildAtlasDataFromStop,
  buildOsmDataFromStop,
  buildSeeMatchesButtonHtml,
  hasValue,
  renderBubble,
  wrapPopupViews,
  wrapSingleBubble,
  type PopupRenderOptions,
  type PopupStopData,
} from './popup-bubbles';
import { buildMatchPairs, generateUnifiedBubbleHtml } from './popup-compare';
import { toggleCollapsible } from './popup-utils';

export interface PopupInteractionCallbacks {
  onFilterRoute?: (routeId: string, directions: string) => void;
  onAddFilter?: (value: string, type: string) => void;
}

function stopHasMatches(
  stop: PopupStopData | null | undefined,
  viewType?: 'atlas' | 'osm',
): boolean {
  if (!stop || stop.stop_type !== 'matched') return false;
  if (viewType === 'osm') {
    if (Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0) return true;
    return hasValue(stop.atlas_lat) && hasValue(stop.osm_lat);
  }
  if (viewType === 'atlas') {
    if (Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0) return true;
    return hasValue(stop.atlas_lat) && hasValue(stop.osm_lat);
  }
  if (Array.isArray(stop.atlas_matches) && stop.atlas_matches.length > 0) return true;
  if (Array.isArray(stop.osm_matches) && stop.osm_matches.length > 0) return true;
  return hasValue(stop.atlas_lat) && hasValue(stop.osm_lat);
}

export function generateSingleAtlasBubbleHtml(
  data: PopupStopData,
  isUnmatched = false,
  options: PopupRenderOptions = {},
): string {
  const inner = renderBubble(data, { type: 'atlas', unmatched: isUnmatched, ...options });
  const stopId = data.id ?? data.stop_id ?? '';
  return wrapSingleBubble(inner, 'atlas', stopId);
}

export function generateSingleOsmBubbleHtml(
  data: PopupStopData,
  isUnmatched = false,
  options: PopupRenderOptions = {},
): string {
  const inner = renderBubble(data, { type: 'osm', unmatched: isUnmatched, ...options });
  const stopId = data.id ?? data.stop_id ?? '';
  return wrapSingleBubble(inner, 'osm', stopId);
}

export function generateInitialBubbleHtml(
  stop: PopupStopData,
  initialViewType: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const isUnmatched =
    stop.stop_type === 'atlas_unmatched' ||
    stop.stop_type === 'atlas_inactive' ||
    stop.stop_type === 'osm_unmatched' ||
    stop.stop_type === 'osm_disused';
  const actionButtonHtml = stopHasMatches(stop, initialViewType)
    ? buildSeeMatchesButtonHtml(buildMatchPairs(stop, initialViewType).length)
    : '';

  if (initialViewType === 'atlas') {
    return renderBubble(buildAtlasDataFromStop(stop), {
      type: 'atlas',
      unmatched: isUnmatched,
      actionButtonHtml,
      ...options,
    });
  }

  if (initialViewType === 'osm') {
    return renderBubble(buildOsmDataFromStop(stop), {
      type: 'osm',
      unmatched: isUnmatched,
      actionButtonHtml,
      ...options,
    });
  }

  return '';
}

export function generatePopupHtml(
  stop: PopupStopData,
  initialViewType: 'atlas' | 'osm',
  options: PopupRenderOptions = {},
): string {
  const initialContent = generateInitialBubbleHtml(stop, initialViewType, options);
  const unifiedContent = stopHasMatches(stop, initialViewType)
    ? generateUnifiedBubbleHtml(stop, initialViewType, options)
    : '';

  return wrapPopupViews(initialContent, unifiedContent, initialViewType, stop.id ?? '');
}

// Lay out in the same frame, so the popup never shows at an intermediate size.
function refreshPopupLayout(el: Element): void {
  const popupElement = el.closest('.leaflet-popup');
  refreshPopupLayoutForElement(popupElement);
}

function toggleMatchesView(buttonElement: Element, showUnified: boolean): void {
  const container = buttonElement.closest('.popup-outer-wrapper');
  if (!container) return;

  const initialView = container.querySelector<HTMLElement>('.popup-initial-view');
  const unifiedView = container.querySelector<HTMLElement>('.popup-unified-view');
  if (initialView) initialView.style.display = showUnified ? 'none' : 'block';
  if (unifiedView) unifiedView.style.display = showUnified ? 'block' : 'none';
  container.setAttribute('data-view-mode', showUnified ? 'unified' : 'initial');

  refreshPopupLayout(container);
}

export function showMatches(buttonElement: Element): void {
  toggleMatchesView(buttonElement, true);
}

export function hideMatches(buttonElement: Element): void {
  toggleMatchesView(buttonElement, false);
}

export function selectMatch(tabElement: HTMLElement): void {
  const view = tabElement.closest('.popup-unified-view');
  if (!view) return;

  const selected = Number(tabElement.dataset.index);
  view.querySelectorAll<HTMLElement>('.popup-compare').forEach((page, index) => {
    page.hidden = index !== selected;
  });
  view.querySelectorAll<HTMLElement>('.popup-match-tab').forEach((tab) => {
    tab.setAttribute('aria-selected', String(tab === tabElement));
  });
  refreshPopupLayout(view);
}

export function toggleMatchDetail(tabElement: Element): void {
  const group = tabElement.closest('.popup-details');
  if (!group) return;

  const opening = tabElement.getAttribute('aria-expanded') !== 'true';
  group.querySelectorAll<HTMLElement>('.popup-details-tab[aria-controls]').forEach((tab) => {
    const open = opening && tab === tabElement;
    tab.setAttribute('aria-expanded', String(open));
    const controlsId = tab.getAttribute('aria-controls');
    const panel = controlsId ? group.querySelector<HTMLElement>(`#${controlsId}`) : null;
    if (panel) panel.hidden = !open;
  });
  refreshPopupLayout(group);
}

function handleCollapsibleToggle(target: HTMLElement): void {
  const targetId = target.dataset.targetId || target.getAttribute('aria-controls');
  if (!targetId) return;
  toggleCollapsible(targetId);
  refreshPopupLayout(target);
}

/**
 * Delegated listener for all popup interactive controls (`data-popup-action`).
 * Replaces all inline `onclick` attributes across popup-utils and popup-renderer.
 */
export function bindPopupInteractions(
  root: Document | Element = document,
  callbacks: PopupInteractionCallbacks = {},
): () => void {
  const onClick = (event: Event): void => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-popup-action]')
        : null;
    if (!target) return;

    const action = target.dataset.popupAction;
    switch (action) {
      case 'show-matches':
        showMatches(target);
        break;
      case 'hide-matches':
        hideMatches(target);
        break;
      case 'toggle-match-detail':
        toggleMatchDetail(target);
        break;
      case 'select-match':
        selectMatch(target);
        break;
      case 'toggle-collapsible':
        handleCollapsibleToggle(target);
        break;
      case 'filter-route': {
        event.preventDefault();
        const routeId = target.dataset.routeId ?? '';
        const directions = target.dataset.routeDirections ?? '';
        if (routeId) {
          callbacks.onFilterRoute?.(routeId, directions);
        }
        break;
      }
      case 'add-filter': {
        event.preventDefault();
        const value = target.dataset.filterValue ?? '';
        const filterType = target.dataset.filterType ?? '';
        if (value && filterType) {
          callbacks.onAddFilter?.(value, filterType);
        }
        break;
      }
      default:
        break;
    }
  };

  const onKeydown = (event: Event): void => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;

    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(
            '.collapsible-header[data-popup-action="toggle-collapsible"]',
          )
        : null;
    if (!target) return;

    event.preventDefault();
    handleCollapsibleToggle(target);
  };

  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKeydown);

  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKeydown);
  };
}

export { parseOsmElementRef, type OsmElementRef };
// The pages take the popup types from here, with the functions that use them.
export type { PopupRenderOptions, PopupStopData };

export const PopupRenderer = Object.freeze({
  renderBubble,
  generateSingleAtlasBubbleHtml,
  generateSingleOsmBubbleHtml,
  generateInitialBubbleHtml,
  generateUnifiedBubbleHtml,
  generatePopupHtml,
  showMatches,
  hideMatches,
  selectMatch,
  toggleMatchDetail,
  bindPopupInteractions,
  parseOsmElementRef,
});
