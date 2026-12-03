import type { FocusedStopResponse, SearchSuggestEntry } from '../../frontend/types/api';
import {
  createFiltersController,
  createInitialFiltersState,
  getActiveFilterCount,
  getSelectedMatchedMethodFilters,
  parseSmartSearchInput,
  searchTokenNameFromStop,
  shouldPreselectSuggestion,
  type FiltersCallbacks,
  type FiltersController,
  type FiltersState,
} from '../../frontend/src/pages/filters';

const ZURICH: SearchSuggestEntry = {
  kind: 'station',
  value: '8503000',
  ref: '8503000',
  name: 'Zürich HB',
  side: 'source',
  matched_name: null,
  stops: 24,
};

function makeJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('filters active count', () => {
  let activeFilters: FiltersState;

  beforeEach(() => {
    activeFilters = createInitialFiltersState();
  });

  test('counts OSM entity filters so the chip panel stays visible', () => {
    activeFilters.osmEntityTypes = ['way'];

    expect(getActiveFilterCount(activeFilters)).toBe(1);
  });

  test('counts route method subfilters using the live routeMatching keys', () => {
    activeFilters.matchedOptions.allSelected = false;
    activeFilters.matchedOptions.routeMatching.gtfs_shared_route = true;

    expect(getActiveFilterCount(activeFilters)).toBe(1);
  });

  test('sends rule keys and match types as the selected match methods', () => {
    activeFilters.matchedOptions.allSelected = false;
    activeFilters.matchedOptions.methods.reference = true;
    activeFilters.matchedOptions.distanceMatching.local_ref_distance = true;
    activeFilters.matchedOptions.routeMatching.gtfs_shared_direction = true;

    expect(getSelectedMatchedMethodFilters(activeFilters)).toEqual([
      'reference',
      'local_ref_distance',
      'gtfs_shared_direction',
    ]);
  });

  test('names the identifier match method chip after the SLOID', () => {
    document.body.innerHTML = '<div id="activeFilters"></div>';
    const controller = createFiltersController();
    controller.state.matchedOptions.allSelected = false;
    controller.state.matchedOptions.methods.identifier = true;

    controller.updateFiltersUI();

    expect(document.getElementById('activeFilters')?.textContent).toContain('Match: SLOID');
    controller.destroy();
  });
});

describe('map search box', () => {
  const originalFetch = window.fetch;
  let controller: FiltersController | null = null;

  afterEach(() => {
    controller?.destroy();
    controller = null;
    window.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  test('dashed text may be a stop name, so only route: is an identifier for sure', () => {
    expect(parseSmartSearchInput('Saint-Imier')).toMatchObject({ kind: 'route', implicit: true });
    expect(parseSmartSearchInput('route:11-T-j25-1')).toMatchObject({
      kind: 'route',
      implicit: false,
    });
    expect(shouldPreselectSuggestion('Zürich HB')).toBe(true);
    expect(shouldPreselectSuggestion('Saint-Imier')).toBe(true);
    expect(shouldPreselectSuggestion('8503000')).toBe(false);
    expect(shouldPreselectSuggestion('node/123')).toBe(false);
  });

  test('a SLOID can be typed without its ch:1:sloid: prefix', () => {
    expect(parseSmartSearchInput('ch:1:sloid:3000:501:33')).toEqual({
      kind: 'atlas',
      value: 'ch:1:sloid:3000:501:33',
    });
    expect(parseSmartSearchInput('72373:0:3')).toEqual({ kind: 'atlas', value: 'ch:1:sloid:72373:0:3' });
    expect(parseSmartSearchInput('75014::80')).toEqual({ kind: 'atlas', value: 'ch:1:sloid:75014::80' });
    expect(parseSmartSearchInput('7000:6:A')).toEqual({ kind: 'atlas', value: 'ch:1:sloid:7000:6:A' });
    expect(shouldPreselectSuggestion('72373:0:3')).toBe(false);
    // A GTFS stop_id starts with the whole UIC number, so it is no SLOID.
    expect(parseSmartSearchInput('8572373:0:3')).toHaveProperty('error');
    // Without a platform it is a service point or an area, not a platform.
    expect(parseSmartSearchInput('72373:0')).toHaveProperty('error');
    expect(parseSmartSearchInput('8503000:1')).toEqual({ kind: 'station', value: '8503000:1' });
    expect(parseSmartSearchInput('source:ch:1:sloid:3000:501:33')).toHaveProperty('error');
  });

  test('Enter on a name picks the best suggestion, and an unknown name says so', async () => {
    document.body.innerHTML =
      '<div id="activeFilters"></div><input id="smartSearchInput">' +
      '<ul id="smartSearchSuggestions" class="d-none"></ul>' +
      '<div id="smartSearchHint" class="d-none"></div><div id="smartSearchError" class="d-none"></div>';

    const fetchAndCenterSpecificStop = jest.fn<
      Promise<FocusedStopResponse>,
      Parameters<FiltersCallbacks['fetchAndCenterSpecificStop']>
    >(() =>
      Promise.resolve({
        stop: { id: 1, stop_type: 'matched' },
        center_lat: 47.37,
        center_lon: 8.54,
        popup_view_type: 'atlas',
      }),
    );

    controller = createFiltersController({
      fetchAndCenterSpecificStop,
      loadDataForViewport: jest.fn(),
      updateHeaderSummary: jest.fn(),
      invalidateViewportCache: jest.fn(),
    });

    window.fetch = jest.fn(() => Promise.resolve(makeJsonResponse({ results: [ZURICH] })));
    controller.initSearchSuggestions();
    const input = document.getElementById('smartSearchInput') as HTMLInputElement;
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    input.value = 'zurich hb';
    controller.submitSmartSearch();
    await flush();

    expect(fetchAndCenterSpecificStop).toHaveBeenCalledWith('8503000', 'station');
    expect(input.value).toBe('');
    expect(controller.state.searches.map((entry) => entry.value)).toEqual(['8503000']);
    expect(document.getElementById('activeFilters')?.textContent).toContain(
      'Zürich HB · UIC: 8503000',
    );

    window.fetch = jest.fn(() => Promise.resolve(makeJsonResponse({ results: [] })));
    input.value = 'Nowhere';
    controller.submitSmartSearch();
    await flush();

    const error = document.getElementById('smartSearchError')!;
    expect(error.classList.contains('d-none')).toBe(false);
    expect(error.textContent).toContain('No stop found named "Nowhere".');
    expect(input.value).toBe('Nowhere');
  });

  test('chips name the stop a search filter keeps', () => {
    document.body.innerHTML = '<div id="activeFilters"></div>';
    controller = createFiltersController();
    controller.state.searches.push(
      { kind: 'station', value: '8503000', direction: '', variants: null },
      { kind: 'osm', value: '123', direction: '', variants: null },
    );
    controller.searchTokenNames.set('station:8503000', 'Zürich HB');

    controller.updateFiltersUI();

    const text = document.getElementById('activeFilters')?.textContent ?? '';
    expect(text).toContain('Zürich HB · UIC: 8503000');
    expect(text).toContain('OSM Node ID: 123');
    expect(searchTokenNameFromStop('osm', { osm_name: 'Bahnhof' })).toBe('Bahnhof');
    expect(searchTokenNameFromStop('atlas', { atlas_designation_official: 'Bern' })).toBe('Bern');
    expect(searchTokenNameFromStop('route', {})).toBe('');
  });

  test('reverts only the failed concurrent search by identity instead of popping the latest', async () => {
    document.body.innerHTML =
      '<div id="activeFilters"></div><div id="smartSearchError" class="d-none"></div>';
    let rejectFirst!: (reason: string) => void;
    let resolveSecond!: (value: FocusedStopResponse) => void;

    const fetchAndCenterSpecificStop = jest
      .fn<Promise<FocusedStopResponse>, Parameters<FiltersCallbacks['fetchAndCenterSpecificStop']>>()
      .mockImplementationOnce(
        () =>
          new Promise<FocusedStopResponse>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<FocusedStopResponse>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    controller = createFiltersController({ fetchAndCenterSpecificStop });

    controller.addSearchToken({ kind: 'station', value: '8500001' });
    controller.addSearchToken({ kind: 'station', value: '8503000' });

    resolveSecond({
      stop: { id: 2, stop_type: 'matched', atlas_designation_official: 'Zürich HB' },
      center_lat: 47.37,
      center_lon: 8.54,
      popup_view_type: 'atlas',
    });
    rejectFirst('No UIC station found matching: 8500001');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controller.state.searches).toEqual([
      { kind: 'station', value: '8503000', direction: '', variants: null },
    ]);
    expect(document.getElementById('smartSearchError')?.textContent).toContain(
      'No UIC station found matching: 8500001',
    );
  });

  test('clears pending blur timers and document listeners on destroy()', () => {
    jest.useFakeTimers();
    try {
      document.body.innerHTML =
        '<div id="activeFilters"></div><input id="smartSearchInput">' +
        '<ul id="smartSearchSuggestions" class="d-none"></ul>' +
        '<div id="smartSearchHint" class="d-none"></div>';
      const clearTopNMarkers = jest.fn();
      controller = createFiltersController({ clearTopNMarkers });
      controller.initEventHandlers();

      const input = document.getElementById('smartSearchInput') as HTMLInputElement;
      input.dispatchEvent(new Event('focus'));
      expect(document.getElementById('smartSearchHint')?.classList.contains('d-none')).toBe(false);
      input.dispatchEvent(new Event('blur'));

      controller.destroy();
      controller = null;

      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
