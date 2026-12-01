/**
 * Shared popup formatting utilities for route lists, collapsible panels, and filter links.
 *
 * Emits declarative `data-popup-action` hooks instead of inline `onclick` handlers
 * and escapes all untrusted text and attribute values.
 */
import type { RouteSummary } from '../../types/api';
import { escapeHtml, hasCapability } from '../shared/utils';

export const NO_ROUTES_HTML = '<i>No route information available</i>';

export interface RouteInput extends RouteSummary {
  internal_route_id?: string | number | null;
  display_route_id?: string | number | null;
  route_short_name?: string | null;
  route_name?: string | null;
}

export interface RouteGroup {
  name: string;
  directions: string[];
  routeId: string;
  internalRouteId: string | null;
  displayRouteId: string | null;
}

export interface FormatRouteListOptions {
  enableRouteLink?: boolean;
}

export interface CollapsibleResult {
  buttonHtml: string;
  panelHtml: string;
}

export interface FilterLinkOptions {
  enableFilterLink?: boolean;
}

let collapsibleCounter = 0;

function nonEmptyString(value: string | number | null | undefined): string | null {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

export function normalizeRoutes(routes: unknown): RouteInput[] {
  if (!routes) return [];
  let resolved: unknown = routes;
  if (typeof resolved === 'string') {
    try {
      resolved = JSON.parse(resolved) as unknown;
    } catch {
      return [];
    }
  }
  if (Array.isArray(resolved)) {
    return resolved.filter((item): item is RouteInput => Boolean(item) && typeof item === 'object');
  }
  return typeof resolved === 'object' && resolved !== null ? [resolved as RouteInput] : [];
}

function groupRoutes(routes: readonly RouteInput[]): Record<string, RouteGroup> {
  const groups: Record<string, RouteGroup> = {};
  for (const route of routes) {
    if (!route) continue;
    const internalRouteId = nonEmptyString(route.internal_route_id) ?? nonEmptyString(route.route_id);
    const displayRouteId = nonEmptyString(route.display_route_id) ?? nonEmptyString(route.route_id);
    const routeId = displayRouteId ?? internalRouteId ?? 'unknown';
    const routeName =
      nonEmptyString(route.route_short_name) ??
      nonEmptyString(route.route_name) ??
      displayRouteId ??
      'Unnamed Route';

    let group = groups[routeId];
    if (!group) {
      group = {
        name: routeName,
        directions: [],
        routeId,
        internalRouteId,
        displayRouteId,
      };
      groups[routeId] = group;
    }

    const direction = nonEmptyString(route.direction_id);
    if (direction !== null && !group.directions.includes(direction)) {
      group.directions.push(direction);
    }
  }
  return groups;
}

export function formatRouteList(
  routes: unknown,
  options: FormatRouteListOptions = {},
): string {
  const normalized = normalizeRoutes(routes);
  if (normalized.length === 0) {
    return NO_ROUTES_HTML;
  }

  const routeGroups = groupRoutes(normalized);
  const itemsHtml = Object.values(routeGroups)
    .map((group) => {
      const directions = group.directions.slice().sort();
      const directionsCsv = directions.join(',');
      const directionsStr = directions.length > 0 ? `Dir: ${escapeHtml(directionsCsv)}` : '';
      const filterRouteId = group.internalRouteId ?? group.routeId;
      const routeIdText = group.displayRouteId ?? group.routeId;
      const safeRouteIdText = escapeHtml(routeIdText);

      const canLink =
        Boolean(filterRouteId) &&
        routeIdText !== 'unknown' &&
        options.enableRouteLink !== false &&
        hasCapability('routes');

      const routeIdLink = canLink
        ? `<a href="#" class="popup-route-filter-link" data-popup-action="filter-route" data-route-id="${escapeHtml(filterRouteId)}" data-route-directions="${escapeHtml(directionsCsv)}">${safeRouteIdText}</a>`
        : safeRouteIdText;

      const hasDistinctName = Boolean(group.name) && group.name !== routeIdText;
      const primaryText = hasDistinctName ? escapeHtml(group.name) : routeIdLink;
      const idSuffix = routeIdText !== 'unknown' && hasDistinctName ? `(ID: ${routeIdLink})` : '';

      return `<li>${primaryText} ${idSuffix} ${directionsStr}</li>`;
    })
    .join('');

  return `<ul class="route-list" style="margin-top: 5px; padding-left: 15px;">${itemsHtml}</ul>`;
}

export function formatAtlasRouteList(
  routes: unknown,
  options: FormatRouteListOptions = {},
): string {
  const normalized = normalizeRoutes(routes);
  if (normalized.length === 0) {
    return NO_ROUTES_HTML;
  }

  const mapped: RouteInput[] = normalized.map((route) => ({
    route_id: route.route_id ?? null,
    route_name:
      nonEmptyString(route.route_name_short) ??
      nonEmptyString(route.route_name_long) ??
      nonEmptyString(route.route_id) ??
      'Unnamed Route',
    direction_id: route.direction_id ?? null,
  }));

  return formatRouteList(mapped, options);
}

export function createCollapsible(
  title: string,
  content: string,
  isExpanded = false,
): CollapsibleResult {
  if (content === NO_ROUTES_HTML) {
    return { buttonHtml: '', panelHtml: `${content}<br>` };
  }

  const id = `collapse-${++collapsibleCounter}`;
  const buttonId = `${id}-toggle`;
  const safeTitle = escapeHtml(title);

  const buttonHtml = `<button id="${buttonId}" type="button" class="btn btn-sm popup-action-btn popup-routes-btn collapsible-header"
                    aria-controls="${id}" aria-expanded="${isExpanded ? 'true' : 'false'}"
                    data-popup-action="toggle-collapsible" data-target-id="${id}">
                <span class="btn-collapsible-title">${safeTitle}</span>
                <span id="${id}-arrow" class="btn-collapsible-arrow">${isExpanded ? '▲' : '▼'}</span>
            </button>`;

  const panelHtml = `<div id="${id}" class="collapsible-content shadow-inner"
                    role="region" aria-labelledby="${buttonId}" aria-hidden="${isExpanded ? 'false' : 'true'}"
                    style="display: ${isExpanded ? 'block' : 'none'};">
                ${content}
            </div>`;

  return { buttonHtml, panelHtml };
}

export function toggleCollapsible(id: string): void {
  const panel = document.getElementById(id);
  const arrow = document.getElementById(`${id}-arrow`);
  const button = document.getElementById(`${id}-toggle`);
  if (!panel || !arrow) return;

  const expanded = panel.style.display === 'none';
  if (expanded) {
    panel.style.display = 'block';
    arrow.textContent = '▲';
  } else {
    panel.style.display = 'none';
    arrow.textContent = '▼';
  }
  panel.setAttribute('aria-hidden', expanded ? 'false' : 'true');
  if (button) {
    button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }
}

export function createFilterLink(
  value: string | number | null | undefined,
  type: string,
  displayText?: string | null,
  options: FilterLinkOptions = {},
): string {
  const normalizedValue = nonEmptyString(value);
  if (normalizedValue === null) return 'N/A';

  const text = nonEmptyString(displayText) ?? normalizedValue;
  const safeText = escapeHtml(text);

  if (options.enableFilterLink === false) {
    return safeText;
  }

  return `<a href="#" class="popup-custom-filter-link" data-popup-action="add-filter" data-filter-value="${escapeHtml(normalizedValue)}" data-filter-type="${escapeHtml(type)}">${safeText}</a>`;
}

export const PopupUtils = Object.freeze({
  normalizeRoutes,
  formatRouteList,
  formatAtlasRouteList,
  createCollapsible,
  toggleCollapsible,
  createFilterLink,
});
