import {
  buildFilterUrlQuery,
  createFiltersController,
  parseSearchFilterText,
  searchFilterText,
  type FiltersController,
  type SearchFilterKind,
} from '../../frontend/src/pages/filters';
import * as Utils from '../../frontend/src/shared/utils';

const CONTROLS = `
  <div id="activeFilters"></div>
  <input type="checkbox" id="masterMatchedCheckbox">
  <input type="checkbox" class="filter-match-method" id="filterIdentifier" value="identifier">
  <input type="checkbox" class="filter-match-method" id="filterReference" value="reference">
  <input type="checkbox" id="masterUnmatchedAtlasCheckbox">
  <input type="checkbox" class="filter-unmatched-method" id="filterNoNearbyOSM" value="no_nearby_counterpart">
  <input type="checkbox" class="filter-unmatched-method" id="filterOSMNearby" value="osm_within_50m">
  <input type="checkbox" id="masterInactiveAtlasCheckbox">
  <input type="checkbox" id="masterUnmatchedOsmCheckbox">
  <input type="checkbox" id="masterDisusedOsmCheckbox">
  <input type="checkbox" class="filter-transport-type" id="filterPlatform" value="platform">
  <input type="checkbox" class="filter-transport-type" id="filterTramStop" value="tram_stop">
  <input type="checkbox" class="filter-osm-entity-type" id="filterOsmWay" value="way">
  <input type="checkbox" id="filterOsmGroup">
  <input type="checkbox" class="filter-osm-group-type" id="filterOsmTwoSided" value="ptv2_two_sided_stop">
  <input type="checkbox" id="filterDuplicatesOnly">
  <input type="checkbox" id="filterMissingOsmOperatorWikidata">
  <input type="number" id="topDistance" value="10"><button id="toggleTopNBtn"></button>
  <div id="topNDistancesContainer"></div><div id="topNDistancesMessage"></div>
  <input type="checkbox" id="masterProblemsCheckbox"><label for="masterProblemsCheckbox">All problems</label>
  <input type="checkbox" class="filter-problem-type" id="problemType-distance" value="distance"><label for="problemType-distance">Distance</label>
  <input type="checkbox" class="filter-problem-type" id="problemType-unmatched" value="unmatched"><label for="problemType-unmatched">Unmatched</label>
  <input type="checkbox" class="filter-problem-priority" id="problemPriority-1" value="1"><label for="problemPriority-1">P1</label>
  <input type="checkbox" class="filter-problem-priority" id="problemPriority-2" value="2"><label for="problemPriority-2">P2</label>`;

function checkbox(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

describe('map filter links', () => {
  const originalFetch = window.fetch;
  let controller: FiltersController;
  let clearTopNMarkers: jest.Mock;
  let fetchMock: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

  beforeEach(() => {
    document.body.innerHTML = CONTROLS;
    clearTopNMarkers = jest.fn();
    controller = createFiltersController({
      loadDataForViewport: jest.fn(),
      loadTopNMatches: jest.fn(),
      clearTopNMarkers,
      invalidateViewportCache: jest.fn(),
      updateHeaderSummary: jest.fn(),
    });
    controller.setupMasterCheckbox('#masterMatchedCheckbox', '.filter-match-method');
    controller.setupMasterCheckbox('#masterUnmatchedAtlasCheckbox', '.filter-unmatched-method');
    controller.setupMasterCheckbox('#filterOsmGroup', '.filter-osm-group-type');
    controller.setupMasterCheckbox('#masterProblemsCheckbox', '.filter-problem-type');

    fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) } as Response),
    );
    window.fetch = fetchMock;
    history.replaceState({}, '', '/');
  });

  afterEach(() => {
    controller.destroy();
    window.fetch = originalFetch;
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  test('search filters are written as link text and read back', () => {
    const cases: ReadonlyArray<readonly [SearchFilterKind, string, string, string]> = [
      ['station', '8503000', '', 'uic:8503000'],
      ['atlas', 'ch:1:sloid:3000:501:33', '', 'ch:1:sloid:3000:501:33'],
      ['osm', '123', '', 'node/123'],
      ['osm', 'way_45', '', 'way/45'],
      ['route', '91-10-A-j26-1', '0', 'route:91-10-A-j26-1 dir:0'],
      ['route', 'city:A', '', 'route:city:A'],
    ];

    for (const [kind, value, direction, text] of cases) {
      expect(searchFilterText(kind, value, direction)).toBe(text);
      expect(parseSearchFilterText(text)).toEqual(
        kind === 'route' ? { kind, value, direction } : { kind, value },
      );
    }
    // Links made before December 2026 wrote source:<SLOID>.
    expect(parseSearchFilterText('source:ch:1:sloid:3000:501:33')).toEqual({
      kind: 'atlas',
      value: 'ch:1:sloid:3000:501:33',
    });
    expect(parseSearchFilterText('bogus:1')).toBeNull();
    expect(parseSearchFilterText('route:a b')).toBeNull();
  });

  test('a link restores the controls and search filters it names, and writes back the same link', () => {
    const query =
      'stop_filter=atlas_inactive,osm_unmatched,osm_disused&match_method=reference,no_nearby_counterpart' +
      '&transport_types=platform&osm_entity_types=way&osm_group_types=all&show_duplicates_only=true' +
      '&top_n=15&search=uic:8503000&search=way/45&search=route:91-10-A-j26-1+dir:0';
    controller.restoreFiltersFromUrl(`?${query}`);
    controller.updateActiveFilters();

    expect(
      [
        'filterReference',
        'filterNoNearbyOSM',
        'masterInactiveAtlasCheckbox',
        'masterUnmatchedOsmCheckbox',
        'masterDisusedOsmCheckbox',
        'filterPlatform',
        'filterOsmWay',
        'filterOsmGroup',
        'filterOsmTwoSided',
        'filterDuplicatesOnly',
      ].every((id) => checkbox(id).checked),
    ).toBe(true);
    expect(checkbox('filterIdentifier').checked).toBe(false);
    expect(controller.state.searches.map((entry) => entry.value)).toEqual([
      '8503000',
      'way_45',
      '91-10-A-j26-1',
    ]);
    expect(controller.state.searches.map((entry) => entry.direction)).toEqual(['', '', '0']);
    // A matched rule is a matched scope, so Top N stays.
    expect(controller.state.topN).toBe(15);
    expect(buildFilterUrlQuery(controller.state)).toBe(query);

    const lookupUrls = fetchMock.mock.calls.map(([url]) => {
      const parsed = new URL(String(url), 'http://localhost');
      return `${parsed.pathname}?${Array.from(parsed.searchParams.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('&')}`;
    });
    expect(lookupUrls).toEqual(['/api/lookup?uic_ref=8503000', '/api/lookup?osm=way/45']);
  });

  test('Top N is dropped without a matched scope', () => {
    controller.restoreFiltersFromUrl('?stop_filter=osm_unmatched&top_n=15');
    controller.updateActiveFilters();

    expect(controller.state.topN).toBeNull();
    expect(clearTopNMarkers).toHaveBeenCalled();
    expect(buildFilterUrlQuery(controller.state)).toBe('stop_filter=osm_unmatched');
  });

  test('a parent filter stands for its children, and Top N survives with the matched scope', () => {
    controller.restoreFiltersFromUrl('?stop_filter=matched,atlas_unmatched&top_n=20');
    controller.updateActiveFilters();

    expect(checkbox('filterIdentifier').checked).toBe(true);
    expect(checkbox('filterOSMNearby').checked).toBe(true);
    expect(buildFilterUrlQuery(controller.state)).toBe('stop_filter=matched,atlas_unmatched&top_n=20');
  });

  test('the address bar follows the filters once syncing is on, keeping the view and the stop', () => {
    history.replaceState({}, '', '/?sloid=ch:1:sloid:1&gtfs_variant=x#map=15/47/8');
    checkbox('filterPlatform').checked = true;
    controller.updateActiveFilters();
    expect(location.search).toBe('?sloid=ch:1:sloid:1&gtfs_variant=x');

    controller.enableFilterUrlSync();
    expect(location.search).toBe('?sloid=ch:1:sloid:1&gtfs_variant=x&transport_types=platform');
    expect(location.hash).toBe('#map=15/47/8');

    checkbox('filterPlatform').checked = false;
    controller.updateActiveFilters();
    expect(location.search).toBe('?sloid=ch:1:sloid:1&gtfs_variant=x');
  });

  test('the route filter named by the variant parameters is not repeated as a search filter', () => {
    controller.state.searches.push(
      {
        kind: 'route',
        value: '91-10-A-j26-1',
        direction: '',
        variants: { gtfs: 'a', osm: null, label: 'A', title: 'A' },
      },
      { kind: 'route', value: '91-11-A-j26-1', direction: '1', variants: null },
    );

    expect(buildFilterUrlQuery(controller.state)).toBe('search=route:91-11-A-j26-1+dir:1');
  });

  test('the Problems filter is restored from a link, written back and shown as chips', () => {
    controller.restoreFiltersFromUrl('?problem_type=distance&priority=1,2');
    controller.updateActiveFilters();

    expect(controller.state.problemTypes).toEqual(['distance']);
    expect(controller.state.problemPriorities).toEqual(['1', '2']);
    expect(buildFilterUrlQuery(controller.state)).toBe('problem_type=distance&priority=1,2');
    const chips = document.getElementById('activeFilters')?.textContent ?? '';
    expect(chips).toContain('Problem: Distance');
    expect(chips).toContain('Problem priority: P1');

    // Every type ticked is "all problems".
    checkbox('problemType-unmatched').checked = true;
    checkbox('problemType-unmatched').dispatchEvent(new Event('change', { bubbles: true }));
    controller.updateActiveFilters();
    expect(controller.state.problemTypes).toEqual(['all']);
    expect(document.getElementById('activeFilters')?.textContent).toContain('All problems');
  });

  test('closing problem type and priority chips unchecks their boxes and updates filters', () => {
    controller.initEventHandlers();
    controller.restoreFiltersFromUrl('?problem_type=distance&priority=1,2');
    controller.updateActiveFilters();

    const removeType = document.querySelector<HTMLElement>(
      '#activeFilters .remove-filter[data-target=".filter-problem-type[value=\\"distance\\"]"]',
    );
    expect(removeType).not.toBeNull();
    removeType!.click();
    expect(checkbox('problemType-distance').checked).toBe(false);
    expect(controller.state.problemTypes).toEqual([]);
    expect(buildFilterUrlQuery(controller.state)).toBe('priority=1,2');

    const removePriority = document.querySelector<HTMLElement>(
      '#activeFilters .remove-filter[data-target=".filter-problem-priority[value=\\"1\\"]"]',
    );
    expect(removePriority).not.toBeNull();
    removePriority!.click();
    expect(checkbox('problemPriority-1').checked).toBe(false);
    expect(controller.state.problemPriorities).toEqual(['2']);
    expect(buildFilterUrlQuery(controller.state)).toBe('priority=2');
  });

  test('Inactive ATLAS and Disused OSM chips use source colours and uncheck on removal', () => {
    controller.initEventHandlers();
    controller.restoreFiltersFromUrl('?stop_filter=atlas_inactive,osm_disused');
    controller.updateActiveFilters();

    const inactiveChip = document.querySelector<HTMLElement>(
      '#activeFilters .filter-chip-atlas .remove-filter[data-target="#masterInactiveAtlasCheckbox"]',
    );
    expect(inactiveChip).not.toBeNull();
    expect(
      document.querySelector<HTMLElement>(
        '#activeFilters .filter-chip-osm .remove-filter[data-target="#masterDisusedOsmCheckbox"]',
      ),
    ).not.toBeNull();

    inactiveChip!.click();
    expect(checkbox('masterInactiveAtlasCheckbox').checked).toBe(false);
    expect(buildFilterUrlQuery(controller.state)).toBe('stop_filter=osm_disused');

    const disusedChip = document.querySelector<HTMLElement>(
      '#activeFilters .filter-chip-osm .remove-filter[data-target="#masterDisusedOsmCheckbox"]',
    );
    expect(disusedChip).not.toBeNull();
    disusedChip!.click();
    expect(checkbox('masterDisusedOsmCheckbox').checked).toBe(false);
    expect(buildFilterUrlQuery(controller.state)).toBe('');
  });

  test('a filter that is already applied is left alone, with a toast instead of an alert', () => {
    const notifySpy = jest.spyOn(Utils, 'notify').mockImplementation(() => {});
    try {
      expect(controller.addSearchFilter('station', '8503000', '')).toBe(true);
      expect(controller.addSearchFilter('station', '8503000', '')).toBe(false);
      expect(controller.addSearchFilter('route', '91-10-A-j26-1', '0')).toBe(true);
      expect(controller.addSearchFilter('route', '91-10-A-j26-1', '1')).toBe(true);

      expect(controller.state.searches.map((entry) => entry.value)).toEqual([
        '8503000',
        '91-10-A-j26-1',
        '91-10-A-j26-1',
      ]);
      expect(notifySpy).toHaveBeenCalledTimes(1);
      expect(notifySpy).toHaveBeenCalledWith('This filter is already applied.', 'info');
    } finally {
      notifySpy.mockRestore();
    }
  });

  test('notify shows text as text, then removes the toast', () => {
    jest.useFakeTimers();
    try {
      Utils.notify('<b>No stop</b> found');
      const toast = document.querySelector('.temporary-message')!;
      expect(toast.textContent?.trim()).toBe('<b>No stop</b> found');
      expect(toast.querySelector('b')).toBeNull();
      jest.runAllTimers();
      expect(document.querySelector('.temporary-message')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('restored stop filters are named from the public lookup', async () => {
    window.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ results: [{ source: { name: 'Zürich HB' }, osm: null }] }),
      } as Response),
    );
    controller.restoreFiltersFromUrl('?search=uic:8503000');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.getElementById('activeFilters')?.textContent).toContain(
      'Zürich HB · UIC: 8503000',
    );
  });
});
