import type { SearchSuggestEntry } from '../../frontend/types/api';
import {
  attachSearchSuggest,
  describeSuggestion,
  fetchSuggestions,
  SearchSuggest,
  type SearchSuggestHandle,
} from '../../frontend/src/components/search-suggest';

const ZURICH: SearchSuggestEntry = {
  kind: 'station',
  value: '8503000',
  ref: '8503000',
  name: 'Zürich HB',
  side: 'source',
  matched_name: null,
  stops: 24,
};

const OSM: SearchSuggestEntry = {
  kind: 'osm',
  value: 'way_4',
  ref: 'way/4',
  name: '<b>Alte</b>',
  side: 'osm',
  matched_name: null,
  stop_type: 'osm_disused',
};

const ALIAS: SearchSuggestEntry = {
  ...ZURICH,
  matched_name: 'Zürich Hauptbahnhof',
};

function key(name: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: name, cancelable: true });
}

describe('search suggestions', () => {
  const originalFetch = window.fetch;
  let input: HTMLInputElement;
  let list: HTMLElement;
  let onPick: jest.Mock<void, [SearchSuggestEntry]>;
  let load: jest.Mock<Promise<SearchSuggestEntry[]>, [string, AbortSignal?]>;
  let suggest: SearchSuggestHandle;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '<input id="q"><ul id="s" class="d-none"></ul>';
    input = document.getElementById('q') as HTMLInputElement;
    list = document.getElementById('s')!;
    onPick = jest.fn();
    load = jest.fn<Promise<SearchSuggestEntry[]>, [string, AbortSignal?]>(() =>
      Promise.resolve([ZURICH, OSM]),
    );
    suggest = attachSearchSuggest({
      input,
      list,
      onPick,
      fetch: load,
      preselectFirst: () => true,
    });
  });

  afterEach(() => {
    suggest.destroy();
    jest.useRealTimers();
    window.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  async function type(text: string): Promise<void> {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();
  }

  function options(): HTMLElement[] {
    return Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'));
  }

  test('lists names, numbers and sources as text, with the first preselected', async () => {
    await type('zu');

    expect(load).toHaveBeenCalledWith('zu', expect.any(AbortSignal));
    expect(list.classList.contains('d-none')).toBe(false);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe('s-0');
    expect(options().map((option) => option.textContent)).toEqual([
      'Zürich HB8503000ATLAS · 24 platforms',
      '<b>Alte</b>way/4OSM · disused',
    ]);
    expect(list.querySelector('b')).toBeNull();
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options()[0]?.dataset.index).toBe('0');
    expect(options()[1]?.dataset.index).toBe('1');
  });

  test('waits for two characters and for a pause in typing', () => {
    input.value = 'z';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(500);
    input.value = 'zu';
    input.dispatchEvent(new Event('input'));
    input.value = 'zur';
    input.dispatchEvent(new Event('input'));
    jest.advanceTimersByTime(150);

    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith('zur', expect.any(AbortSignal));
  });

  test('arrow keys move the choice and Enter picks it', async () => {
    await type('zu');

    expect(suggest.handleKeydown(key('ArrowDown'))).toBe(true);
    expect(input.getAttribute('aria-activedescendant')).toBe('s-1');
    suggest.handleKeydown(key('ArrowDown'));
    expect(input.getAttribute('aria-activedescendant')).toBe('s-0');
    suggest.handleKeydown(key('ArrowUp'));
    const enter = key('Enter');
    expect(suggest.handleKeydown(enter)).toBe(true);

    expect(enter.defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledWith(OSM);
    expect(list.classList.contains('d-none')).toBe(true);
  });

  test('typing on drops the choice, so Enter never picks from older text', async () => {
    await type('hauptbahnhof');
    input.value = 'hauptbahnhof s';
    input.dispatchEvent(new Event('input'));

    expect(options()).toHaveLength(2);
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(suggest.handleKeydown(key('Enter'))).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
    suggest.close(); // cancels the pending request for the new text
  });

  test('a click picks a suggestion via data-index and Escape closes the list', async () => {
    await type('zu');
    options()[0]
      ?.querySelector('.search-suggestion__ref')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(onPick).toHaveBeenCalledWith(ZURICH);

    await type('zur');
    expect(suggest.handleKeydown(key('Escape'))).toBe(true);
    expect(options()).toHaveLength(0);
    expect(suggest.handleKeydown(key('Enter'))).toBe(false);
  });

  test('Enter is left to the caller when nothing is preselected', async () => {
    suggest.destroy();
    suggest = attachSearchSuggest({
      input,
      list,
      onPick,
      fetch: load,
      preselectFirst: () => false,
    });
    await suggest.request('8503000');

    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(suggest.handleKeydown(key('Enter'))).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  test('an older response never replaces a newer one and its signal is aborted', async () => {
    let resolveOld: ((entries: SearchSuggestEntry[]) => void) | undefined;
    let firstSignal: AbortSignal | undefined;
    load.mockImplementationOnce((_query, signal) => {
      firstSignal = signal;
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    });

    const old = suggest.request('zu');
    expect(firstSignal?.aborted).toBe(false);

    const latest = suggest.request('zur');
    expect(firstSignal?.aborted).toBe(true);
    resolveOld?.([OSM]);

    await expect(old).resolves.toBeNull();
    await expect(latest).resolves.toEqual([ZURICH, OSM]);
    expect(options()).toHaveLength(2);
  });

  test('a closed list stays closed when a response arrives late', async () => {
    let resolveLate: ((entries: SearchSuggestEntry[]) => void) | undefined;
    load.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
    );
    const late = suggest.request('zu');
    suggest.close();
    resolveLate?.([ZURICH]);

    await expect(late).resolves.toBeNull();
    expect(list.classList.contains('d-none')).toBe(true);
  });

  test('blur closes after debounce, and focusing back cancels the pending blur timer', async () => {
    await type('zu');
    expect(list.classList.contains('d-none')).toBe(false);

    input.dispatchEvent(new Event('blur'));
    jest.advanceTimersByTime(50);
    input.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(150);
    await Promise.resolve();
    await Promise.resolve();

    expect(list.classList.contains('d-none')).toBe(false);

    input.dispatchEvent(new Event('blur'));
    jest.advanceTimersByTime(150);
    expect(list.classList.contains('d-none')).toBe(true);
  });

  test('names the OSM name a station was found under', async () => {
    load.mockResolvedValueOnce([ALIAS]);
    await suggest.request('hauptbahnhof');

    expect(list.querySelector('.search-suggestion__other')?.textContent).toBe(
      'OSM name: Zürich Hauptbahnhof',
    );
  });

  test('describes sources and OSM states', () => {
    expect(describeSuggestion({ side: 'source', stops: 1 })).toBe('ATLAS · 1 platform');
    expect(describeSuggestion({ side: 'osm', stop_type: 'osm_unmatched' })).toBe('OSM · no match');
    expect(SearchSuggest.describe).toBe(describeSuggestion);
  });

  test('fetches suggestions from the search endpoint and guards missing results', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ results: [ZURICH] }),
      } as unknown as Response),
    );
    window.fetch = fetchMock;

    await expect(fetchSuggestions('zürich hb')).resolves.toEqual([ZURICH]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/search/suggest?q=z%C3%BCrich+hb');

    window.fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
      } as unknown as Response),
    );
    await expect(fetchSuggestions('zu')).resolves.toEqual([]);

    window.fetch = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({
        ok: false,
        status: 503,
        json: () => Promise.reject(new Error('no json')),
      } as unknown as Response),
    );
    await expect(fetchSuggestions('zu')).rejects.toThrow('Request failed with status 503');
  });
});
