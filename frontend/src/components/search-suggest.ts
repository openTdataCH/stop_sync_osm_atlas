/**
 * Suggestions dropdown under the map's search box: source stations and OSM elements
 * whose name or number matches the typed text, backed by `/api/search/suggest`.
 *
 * See documentation/2.2 Filter and search logic.md#names-and-suggestions.
 */
import type { SearchSuggestEntry } from '../../types/api';
import { fetchApi } from '../shared/api';
import { element } from '../shared/dom';
import { isAbortError, sourceLabel } from '../shared/utils';

const DEBOUNCE_MS = 150;
const MIN_LENGTH = 2;

export type SuggestionFetcher = (
  query: string,
  signal?: AbortSignal,
) => Promise<SearchSuggestEntry[]>;

export interface SearchSuggestOptions {
  input: HTMLInputElement;
  list: HTMLElement;
  onPick: (item: SearchSuggestEntry) => void;
  preselectFirst?: (query: string) => boolean;
  fetch?: SuggestionFetcher;
}

export interface SearchSuggestHandle {
  close(): void;
  request(query: string): Promise<SearchSuggestEntry[] | null>;
  handleKeydown(event: KeyboardEvent): boolean;
  destroy(): void;
}

export function fetchSuggestions(
  query: string,
  signal?: AbortSignal,
): Promise<SearchSuggestEntry[]> {
  return fetchApi('/api/search/suggest', { q: query }, signal ? { signal } : undefined).then(
    (data) => (Array.isArray(data?.results) ? data.results : []),
  );
}

// "ATLAS · 24 platforms", "OSM · no match", "OSM · disused"
export function describeSuggestion(
  item: Pick<SearchSuggestEntry, 'side' | 'stop_type' | 'stops'>,
): string {
  if (item.side === 'osm') {
    return item.stop_type === 'osm_disused' ? 'OSM · disused' : 'OSM · no match';
  }
  const count = item.stops ?? 0;
  return `${sourceLabel()} · ${count}${count === 1 ? ' platform' : ' platforms'}`;
}

function renderItem(
  item: SearchSuggestEntry,
  id: string,
  index: number,
  isActive: boolean,
): HTMLLIElement {
  const option = element('li', `search-suggestion${isActive ? ' is-active' : ''}`);
  option.id = id;
  option.dataset.index = String(index);
  option.setAttribute('role', 'option');
  option.setAttribute('aria-selected', String(isActive));

  const main = element('span', 'search-suggestion__main');
  main.appendChild(element('span', 'search-suggestion__name', item.name));
  main.appendChild(element('span', 'search-suggestion__ref', item.ref));
  option.appendChild(main);

  const meta = element('span', 'search-suggestion__meta', describeSuggestion(item));
  if (item.matched_name) {
    meta.appendChild(element('span', 'search-suggestion__other', `OSM name: ${item.matched_name}`));
  }
  option.appendChild(meta);
  return option;
}

export function attachSearchSuggest(options: SearchSuggestOptions): SearchSuggestHandle {
  const { input, list } = options;
  const load: SuggestionFetcher = options.fetch ?? fetchSuggestions;
  const preselectFirst = options.preselectFirst ?? (() => true);

  let items: SearchSuggestEntry[] = [];
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  let latest = 0;
  let destroyed = false;

  const listeners = new AbortController();

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', list.id);
  list.setAttribute('role', 'listbox');

  function optionId(index: number): string {
    return `${list.id}-${index}`;
  }

  function clearDebounceTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function clearBlurTimer(): void {
    if (blurTimer !== null) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
  }

  function abortInFlight(): void {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  function render(): void {
    list.textContent = '';
    items.forEach((item, index) => {
      list.appendChild(renderItem(item, optionId(index), index, index === active));
    });
    const open = items.length > 0;
    list.classList.toggle('d-none', !open);
    input.setAttribute('aria-expanded', String(open));
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', optionId(active));
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function close(): void {
    clearDebounceTimer();
    clearBlurTimer();
    abortInFlight();
    latest += 1; // a response still on its way must not reopen the list
    items = [];
    active = -1;
    render();
  }

  // Resolves to the suggestions, or to null when newer text replaced the query.
  function request(query: string): Promise<SearchSuggestEntry[] | null> {
    if (destroyed) return Promise.resolve(null);
    clearDebounceTimer();
    abortInFlight();
    latest += 1;
    const id = latest;
    const controller = new AbortController();
    activeController = controller;

    return load(query, controller.signal).then(
      (results) => {
        if (activeController === controller) activeController = null;
        if (destroyed || id !== latest) return null;
        const safeResults = Array.isArray(results) ? results : [];
        items = safeResults;
        active = safeResults.length > 0 && preselectFirst(query) ? 0 : -1;
        render();
        return safeResults;
      },
      (error: unknown) => {
        if (activeController === controller) activeController = null;
        if (destroyed || id !== latest || isAbortError(error)) return null;
        throw error;
      },
    );
  }

  function refresh(): void {
    if (destroyed) return;
    clearBlurTimer();
    const query = input.value.trim();
    if (query.length < MIN_LENGTH) {
      close();
      return;
    }
    if (active >= 0) {
      // The list is for older text: Enter must not pick from it.
      active = -1;
      render();
    }
    clearDebounceTimer();
    timer = setTimeout(() => {
      timer = null;
      request(query).catch(() => {
        close();
      });
    }, DEBOUNCE_MS);
  }

  function pick(index: number): void {
    const item = items[index];
    if (!item) return;
    close();
    options.onPick(item);
  }

  // Returns true when the key was for the list, so the caller skips it.
  function handleKeydown(event: KeyboardEvent): boolean {
    if (destroyed || items.length === 0 || event.isComposing) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      active = active < 0 && step < 0 ? items.length - 1 : (active + step + items.length) % items.length;
      render();
      return true;
    }
    if (event.key === 'Escape') {
      close();
      return true;
    }
    if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      pick(active);
      return true;
    }
    return false;
  }

  const listenerOpts = { signal: listeners.signal };

  // mousedown, not click: it comes before the input loses focus.
  list.addEventListener(
    'mousedown',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const option = target?.closest<HTMLElement>('[role="option"]');
      if (!option) return;
      event.preventDefault();
      const index = Number(option.dataset.index);
      if (Number.isInteger(index)) {
        pick(index);
      }
    },
    listenerOpts,
  );

  input.addEventListener('input', refresh, listenerOpts);
  input.addEventListener('focus', refresh, listenerOpts);
  input.addEventListener(
    'blur',
    () => {
      clearBlurTimer();
      blurTimer = setTimeout(() => {
        blurTimer = null;
        close();
      }, DEBOUNCE_MS);
    },
    listenerOpts,
  );

  return {
    close,
    request,
    handleKeydown,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      listeners.abort();
      close();
    },
  };
}

export const SearchSuggest = Object.freeze({
  attach: attachSearchSuggest,
  describe: describeSuggestion,
  fetchSuggestions,
});
