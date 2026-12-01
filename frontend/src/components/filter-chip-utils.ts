/**
 * Shared builders for active filter chips, boolean OR/AND chip groups,
 * removable problem chips, and route direction/variant dropdowns.
 */
import { resolveElement } from '../shared/dom';
import { getProblemTypeLabel } from '../shared/problem-types';
import { escapeHtml } from '../shared/utils';

const FILTER_CHIP_BADGE_CLASS = 'badge filter-chip-badge';

export interface RemovableChipOptions {
  label?: string;
  badgeClass?: string;
  removeClass?: string;
  data?: Record<string, string | number | boolean | null | undefined>;
  closeChar?: string | null;
  removeLabel?: string | null;
}

export interface OperatorChipOptions {
  context?: 'index' | 'problems' | string;
  labelPrefix?: string;
  chipType?: string;
  badgeClass?: string;
}

export interface RenderProblemChipsOptions {
  problemTypes?: readonly string[];
  operators?: readonly string[];
  priorities?: readonly (string | number)[];
  area?: boolean;
  onRemoveType?: (problemType: string) => void;
  onRemovePriority?: (priority: string) => void;
  onRemoveOperator?: (operator: string) => void;
  onRemoveArea?: () => void;
}

export interface DirectionDropdownOptions {
  direction?: string | number | null;
  mapIndex?: number | string | null;
  routeLabel?: string | null;
  showClose?: boolean;
  variantLabel?: string | null;
  variantTitle?: string | null;
  routeId?: string | null;
}

function buildSeparatorChip(label: string): string {
  return `<span class="filter-chip-separator">${escapeHtml(label)}</span>`;
}

export function buildOrGroupHtml(chipsArray: readonly string[] | null | undefined): string {
  if (!chipsArray || chipsArray.length === 0) return '';
  if (chipsArray.length === 1) return chipsArray[0] ?? '';
  return buildSeparatorChip('(') + chipsArray.join(buildSeparatorChip('OR')) + buildSeparatorChip(')');
}

export function joinWithAndHtml(items: readonly string[] | null | undefined): string {
  if (!items || items.length === 0) return '';
  if (items.length === 1) return items[0] ?? '';
  return items.join(buildSeparatorChip('AND'));
}

/**
 * Build a removable filter chip with escaped labels, classes, and `data-*` attributes.
 */
export function buildRemovableChip(options: RemovableChipOptions = {}): string {
  const label = escapeHtml(options.label ?? '');
  const extraBadgeClass = options.badgeClass ? ` ${escapeHtml(options.badgeClass)}` : '';
  const removeClass = escapeHtml(options.removeClass || 'remove-filter');
  const data = options.data ?? {};
  const closeChar = options.closeChar == null ? 'x' : String(options.closeChar);
  const removeLabel = options.removeLabel ? String(options.removeLabel) : '';

  let dataAttrs = '';
  for (const [key, val] of Object.entries(data)) {
    const rawAttrName = `data-${key.replace(/([A-Z])/g, (m) => `-${m.toLowerCase()}`)}`;
    const safeAttrName = rawAttrName.replace(/[^a-z0-9_-]/gi, '');
    if (!safeAttrName) continue;
    dataAttrs += ` ${safeAttrName}="${escapeHtml(val)}"`;
  }

  const accessibilityAttrs = removeLabel
    ? ` aria-label="${escapeHtml(removeLabel)}" title="${escapeHtml(removeLabel)}"`
    : '';

  return `<span class="${FILTER_CHIP_BADGE_CLASS}${extraBadgeClass}">${label} <a href="#" class="text-body ${removeClass}"${dataAttrs}${accessibilityAttrs}>${escapeHtml(closeChar)}</a></span>`;
}

export function generateOperatorChipsHtml(
  operators: readonly string[] | null | undefined,
  options: OperatorChipOptions = {},
): string {
  const context = options.context || 'index';
  const labelPrefix = options.labelPrefix || 'Operator';
  const chipType = options.chipType || 'atlasOperator';
  const chipBadgeClass = options.badgeClass || 'filter-chip-operator';
  const chips: string[] = [];

  for (const operator of operators ?? []) {
    if (context === 'index') {
      chips.push(
        buildRemovableChip({
          label: `${labelPrefix}: ${operator}`,
          badgeClass: chipBadgeClass,
          removeClass: 'remove-filter',
          data: { type: chipType, filter: operator },
        }),
      );
    } else {
      chips.push(
        buildRemovableChip({
          label: `${labelPrefix}: ${operator}`,
          badgeClass: chipBadgeClass,
          removeClass: 'remove-operator-chip',
          data: { operator },
        }),
      );
    }
  }

  return buildOrGroupHtml(chips);
}

export function generateProblemChipGroups(
  problemTypes: readonly string[] | null | undefined,
  priorities: readonly (string | number)[] | null | undefined,
): string[] {
  const groups: string[] = [];
  const selectedTypes = Array.isArray(problemTypes) ? problemTypes : [];
  const selectedPriorities = Array.isArray(priorities) ? priorities : [];

  const typeChips = selectedTypes.map((problemType) =>
    buildRemovableChip({
      label: getProblemTypeLabel(problemType),
      badgeClass: 'filter-chip-problem-type',
      removeClass: 'remove-type-chip',
      data: { type: problemType },
    }),
  );

  const priorityChips = selectedPriorities.map((prio) =>
    buildRemovableChip({
      label: `Priority P${prio}`,
      badgeClass: 'bg-body-tertiary text-body border',
      removeClass: 'remove-priority-chip',
      data: { priority: String(prio) },
    }),
  );

  const typeGroup = buildOrGroupHtml(typeChips);
  if (typeGroup) groups.push(typeGroup);

  const priorityGroup = buildOrGroupHtml(priorityChips);
  if (priorityGroup) groups.push(priorityGroup);

  return groups;
}

// One click listener per chip container, replaced on every render.
const chipClickHandlers = new WeakMap<Element, EventListener>();

export function renderProblemChips(
  containerSelector: string | Element | null,
  options: RenderProblemChipsOptions = {},
): void {
  const container = resolveElement<Element>(containerSelector);
  if (!container) return;

  const problemTypes = options.problemTypes ?? [];
  const operators = options.operators ?? [];
  const priorities = options.priorities ?? [];

  const groups = generateProblemChipGroups(problemTypes, priorities);
  const operatorsGroup = generateOperatorChipsHtml(operators, { context: 'problems' });
  if (operatorsGroup) groups.push(operatorsGroup);

  if (options.area) {
    groups.push(
      buildRemovableChip({
        label: 'Drawn area',
        badgeClass: 'filter-chip-secondary',
        removeClass: 'remove-area-chip',
      }),
    );
  }

  if (groups.length === 0) {
    container.innerHTML = `<span class="${FILTER_CHIP_BADGE_CLASS} filter-chip-secondary">All entries</span>`;
  } else {
    container.innerHTML = joinWithAndHtml(groups);
  }

  const previous = chipClickHandlers.get(container);
  if (previous) container.removeEventListener('click', previous);

  const handler: EventListener = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest<HTMLAnchorElement>(
      'a.remove-type-chip, a.remove-priority-chip, a.remove-operator-chip, a.remove-area-chip',
    );
    if (!link || !container.contains(link)) return;
    event.preventDefault();

    if (link.classList.contains('remove-type-chip')) {
      options.onRemoveType?.(link.dataset.type ?? '');
    } else if (link.classList.contains('remove-priority-chip')) {
      options.onRemovePriority?.(link.dataset.priority ?? '');
    } else if (link.classList.contains('remove-operator-chip')) {
      options.onRemoveOperator?.(link.dataset.operator ?? '');
    } else {
      options.onRemoveArea?.();
    }
  };

  container.addEventListener('click', handler);
  chipClickHandlers.set(container, handler);
}

export function buildDirectionDropdownHtml(options: DirectionDropdownOptions = {}): string {
  let direction = options.direction == null ? '' : String(options.direction);
  // Handle comma-separated directions (common in matched routes where multiple IDs are filtered together).
  if (direction.includes(',')) {
    const parts = direction.split(',').map((s) => s.trim());
    direction = parts.find((p) => p !== '') ?? '';
  }

  // 0 is the first route filter, not "no index".
  const mapIndex = options.mapIndex != null ? String(options.mapIndex) : '';
  const routeLabel = options.routeLabel ?? '';
  const showClose = Boolean(options.showClose);
  // A route filter narrowed to variants shows them instead of a direction;
  // options.routeId adds the route's variants to the options, loaded on opening.
  const variantLabel = options.variantLabel ?? '';
  const current = variantLabel ? 'variant' : direction;
  const display = variantLabel || (direction === '' ? 'Both' : `Dir: ${direction}`);
  const routeAttribute = options.routeId ? ` data-route-id="${escapeHtml(options.routeId)}"` : '';

  const optionsHtml = options.routeId
    ? '<div class="direction-option" data-direction="">Both directions</div>' +
      '<div class="direction-variants">' +
      '<div class="direction-option direction-option--direction" data-direction="0">Direction 0</div>' +
      '<div class="direction-option direction-option--direction" data-direction="1">Direction 1</div>' +
      '</div>'
    : '<div class="direction-option" data-direction="">Both</div>' +
      '<div class="direction-option" data-direction="0">Dir: 0</div>' +
      '<div class="direction-option" data-direction="1">Dir: 1</div>';

  const dropdownHtml =
    `<span class="direction-dropdown" data-index="${escapeHtml(mapIndex)}" data-current="${escapeHtml(current)}"${routeAttribute}>` +
    `<span class="direction-current" title="${escapeHtml(options.variantTitle || display)}">${escapeHtml(display)}</span>` +
    '<i class="fas fa-chevron-down direction-arrow"></i>' +
    `<div class="direction-options" style="display: none;">${optionsHtml}</div>` +
    '</span>';

  let chipContent = (routeLabel ? `${escapeHtml(routeLabel)} ` : '') + dropdownHtml;
  if (showClose) {
    chipContent += ` <a href="#" class="remove-filter text-body text-decoration-none ms-1" data-type="station" data-index="${escapeHtml(mapIndex)}">×</a>`;
  }

  return (
    `<span class="${FILTER_CHIP_BADGE_CLASS} filter-chip-secondary shadow-sm${options.routeId ? ' filter-chip-route' : ''}" ` +
    `style="pointer-events: auto;">${chipContent}</span>`
  );
}

export const FilterChipUtils = Object.freeze({
  buildRemovableChip,
  buildOrGroupHtml,
  joinWithAndHtml,
  generateOperatorChipsHtml,
  generateProblemChipGroups,
  renderProblemChips,
  buildDirectionDropdownHtml,
});
