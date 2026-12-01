/**
 * Searchable single- or multi-select operator dropdown backed by an operators API endpoint.
 */
import type { OperatorsListResponse } from '../../types/api';
import { element, resolveElement } from '../shared/dom';
import { escapeHtml, fetchJson, isAbortError } from '../shared/utils';

export interface OperatorDropdownOptions {
  placeholder?: string;
  multiple?: boolean;
  allowClear?: boolean;
  searchPlaceholder?: string;
  apiUrl?: string;
  onSelectionChange?: ((selected: string[]) => void) | null;
}

interface ResolvedOperatorDropdownOptions {
  placeholder: string;
  multiple: boolean;
  allowClear: boolean;
  searchPlaceholder: string;
  apiUrl: string;
  onSelectionChange: ((selected: string[]) => void) | null;
}

export class OperatorDropdown {
  readonly container: HTMLElement | null;
  readonly options: ResolvedOperatorDropdownOptions;
  operators: string[] = [];
  selectedOperators: string[] = [];
  isOpen = false;

  private readonly listeners = new AbortController();
  private button: HTMLButtonElement | null = null;
  private menu: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private itemsContainer: HTMLElement | null = null;
  private clearOption: HTMLElement | null = null;
  private focusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: string | HTMLElement | null, options: OperatorDropdownOptions = {}) {
    this.container = resolveElement<HTMLElement>(container);
    this.options = {
      placeholder: options.placeholder ?? 'Select operators...',
      multiple: options.multiple ?? true,
      allowClear: options.allowClear ?? true,
      searchPlaceholder: options.searchPlaceholder ?? 'Search operators...',
      apiUrl: options.apiUrl ?? '/api/atlas_operators',
      onSelectionChange: options.onSelectionChange ?? null,
    };

    if (this.container) {
      this.init();
    }
  }

  private init(): void {
    this.createHTML();
    this.bindEvents();
    void this.loadOperators();
  }

  private createHTML(): void {
    if (!this.container) return;

    const safePlaceholder = escapeHtml(this.options.placeholder);
    const safeSearchPlaceholder = escapeHtml(this.options.searchPlaceholder);

    this.container.innerHTML = `
      <div class="operator-dropdown-container">
        <button type="button" class="operator-dropdown-button">
          <span class="dropdown-text">${safePlaceholder}</span>
        </button>
        <div class="operator-dropdown-menu">
          <input type="text" class="operator-dropdown-search" placeholder="${safeSearchPlaceholder}">
          ${this.options.allowClear ? '<div class="operator-dropdown-clear">Clear all</div>' : ''}
          <div class="operator-dropdown-items"></div>
        </div>
      </div>`;

    this.button = this.container.querySelector<HTMLButtonElement>('.operator-dropdown-button');
    this.menu = this.container.querySelector<HTMLElement>('.operator-dropdown-menu');
    this.searchInput = this.container.querySelector<HTMLInputElement>('.operator-dropdown-search');
    this.itemsContainer = this.container.querySelector<HTMLElement>('.operator-dropdown-items');
    this.clearOption = this.container.querySelector<HTMLElement>('.operator-dropdown-clear');
  }

  private bindEvents(): void {
    const container = this.container;
    if (!container || !this.button || !this.menu || !this.searchInput || !this.itemsContainer) {
      return;
    }

    const opts = { signal: this.listeners.signal };
    const searchInput = this.searchInput;

    this.button.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggle();
      },
      opts,
    );

    searchInput.addEventListener(
      'input',
      () => {
        this.filterOperators(searchInput.value);
      },
      opts,
    );

    if (this.clearOption) {
      this.clearOption.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.clearSelection();
        },
        opts,
      );
    }

    document.addEventListener(
      'click',
      (e) => {
        if (e.target instanceof Node && !container.contains(e.target)) {
          this.close();
        }
      },
      opts,
    );

    this.menu.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
      },
      opts,
    );

    this.itemsContainer.addEventListener(
      'click',
      (e) => {
        const target = e.target instanceof Element ? e.target : null;
        const item = target?.closest<HTMLElement>('.operator-dropdown-item');
        if (!item) return;
        e.preventDefault();
        const operator = item.dataset.operator;
        if (operator !== undefined) {
          this.toggleOperatorSelection(operator);
        }
      },
      opts,
    );
  }

  async loadOperators(): Promise<void> {
    if (!this.container) return;
    try {
      const data = await fetchJson<OperatorsListResponse>(this.options.apiUrl, null, {
        signal: this.listeners.signal,
      });
      if (this.listeners.signal.aborted) return;
      this.operators = Array.isArray(data?.operators) ? data.operators : [];
      this.renderOperatorItems();
    } catch (error: unknown) {
      if (isAbortError(error) || this.listeners.signal.aborted) return;
      console.error('Failed to load operators:', error);
    }
  }

  renderOperatorItems(): void {
    if (!this.itemsContainer) return;
    this.itemsContainer.innerHTML = this.operators
      .map((operator) => {
        const isSelected = this.selectedOperators.includes(operator);
        const safeOp = escapeHtml(operator);
        return `<div class="operator-dropdown-item ${isSelected ? 'selected' : ''}" data-operator="${safeOp}">${safeOp}</div>`;
      })
      .join('');
  }

  private items(): HTMLElement[] {
    if (!this.itemsContainer) return [];
    return Array.from(this.itemsContainer.querySelectorAll<HTMLElement>('.operator-dropdown-item'));
  }

  filterOperators(searchTerm: string): void {
    if (!this.itemsContainer) return;
    const safeSearchTerm = String(searchTerm || '');
    const lowerSearchTerm = safeSearchTerm.toLowerCase();
    let visibleCount = 0;

    for (const item of this.items()) {
      const matches = (item.dataset.operator ?? '').toLowerCase().includes(lowerSearchTerm);
      item.classList.toggle('hidden', !matches);
      if (matches) visibleCount += 1;
    }

    let noResultsMsg = this.itemsContainer.querySelector<HTMLElement>('.operator-dropdown-no-results');
    if (visibleCount === 0 && safeSearchTerm.trim() !== '') {
      if (!noResultsMsg) {
        noResultsMsg = element('div', 'operator-dropdown-no-results', 'No operators found');
        this.itemsContainer.appendChild(noResultsMsg);
      }
      noResultsMsg.hidden = false;
    } else if (noResultsMsg) {
      noResultsMsg.hidden = true;
    }
  }

  toggleOperatorSelection(operator: string): void {
    if (!this.options.multiple) {
      this.selectedOperators = [operator];
      this.close();
    } else {
      const index = this.selectedOperators.indexOf(operator);
      if (index > -1) {
        this.selectedOperators.splice(index, 1);
      } else {
        this.selectedOperators.push(operator);
      }
    }
    this.updateDisplay();
    this.updateItemStates();
    this.notifyChange();
  }

  updateDisplay(): void {
    if (!this.container) return;
    const text = this.container.querySelector<HTMLElement>('.dropdown-text');
    if (!text) return;

    const count = this.selectedOperators.length;
    text.textContent =
      count === 0
        ? this.options.placeholder
        : count === 1
          ? (this.selectedOperators[0] ?? this.options.placeholder)
          : `${count} operators selected`;
    text.classList.toggle('has-selection', count > 0);
  }

  updateItemStates(): void {
    for (const item of this.items()) {
      const operator = item.dataset.operator;
      item.classList.toggle(
        'selected',
        operator !== undefined && this.selectedOperators.includes(operator),
      );
    }
  }

  clearSelection(): void {
    this.selectedOperators = [];
    this.updateDisplay();
    this.updateItemStates();
    this.notifyChange();
  }

  setSelection(operators: readonly string[] | string | null | undefined): void {
    if (operators == null) {
      this.selectedOperators = [];
    } else if (typeof operators === 'string') {
      this.selectedOperators = operators === '' ? [] : [operators];
    } else {
      this.selectedOperators = [...operators];
    }
    this.updateDisplay();
    this.updateItemStates();
  }

  getSelection(): string[] {
    return [...this.selectedOperators];
  }

  toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  private clearFocusTimer(): void {
    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
  }

  open(): void {
    if (!this.menu || !this.button) return;
    this.menu.classList.add('show');
    this.button.classList.add('active');
    this.isOpen = true;
    this.clearFocusTimer();
    this.focusTimer = setTimeout(() => {
      this.focusTimer = null;
      if (!this.isOpen || !this.searchInput) return;
      this.searchInput.focus();
      this.searchInput.value = '';
      this.filterOperators('');
    }, 50);
  }

  close(): void {
    this.clearFocusTimer();
    if (!this.menu || !this.button) return;
    this.menu.classList.remove('show');
    this.button.classList.remove('active');
    this.isOpen = false;
  }

  private notifyChange(): void {
    this.options.onSelectionChange?.(this.getSelection());
  }

  destroy(): void {
    this.clearFocusTimer();
    this.isOpen = false;
    this.listeners.abort();
    if (this.container) {
      this.container.innerHTML = '';
    }
  }
}
