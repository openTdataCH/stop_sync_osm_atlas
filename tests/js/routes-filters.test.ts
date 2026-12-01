import {
  RoutesPageFilters,
  buildFilterRemovalUrl,
  initRoutesPage,
  updateActiveFiltersUI,
  type RoutesPageConfig,
  type RoutesPageController,
} from '../../frontend/src/pages/routes';

function renderConfigScript(config: RoutesPageConfig): string {
  return `<script type="application/json" id="routesPageConfig">${JSON.stringify(config)}</script>`;
}

describe('Routes operator filters', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="headerSummaryFiltersRow"></div>
      <button id="headerSummaryFiltersToggle">
        <span id="headerSummaryFiltersLabel"></span>
      </button>
      <a id="clearAllFilters" class="d-none" href="#">Clear all</a>
      <div id="headerSummaryFiltersPanel" class="d-none">
        <div id="activeFilters"></div>
      </div>
      ${renderConfigScript({
        selectedAtlasOperators: ['AAGL', 'AAGR'],
        selectedOsmOperators: [],
        matchedFilter: 'all',
        matchFilterLabels: { all: 'All' },
        q: '',
        baseUrl: '/routes',
      })}
    `;
  });

  test('renders multiple operators as an OR group with separate remove actions', () => {
    updateActiveFiltersUI();

    const activeFilters = document.getElementById('activeFilters')!;
    const separators = Array.from(activeFilters.querySelectorAll('.filter-chip-separator')).map(
      (element) => element.textContent,
    );
    const removeButtons = Array.from(
      activeFilters.querySelectorAll<HTMLElement>('.remove-filter'),
    );

    expect(separators).toEqual(['(', 'OR', ')']);
    expect(removeButtons.map((button) => button.dataset.value)).toEqual(['AAGL', 'AAGR']);
    expect(document.getElementById('headerSummaryFiltersLabel')!.textContent).toBe(
      'Filters: 2 active',
    );
  });

  test('removing one operator preserves the other and resets pagination', () => {
    const nextUrl = RoutesPageFilters.buildFilterRemovalUrl(
      'http://localhost/routes?atlas_operator=AAGL%2CAAGR&osm_operator=SBB&page=7&per_page=10',
      'operator',
      'AAGL',
    );
    const parsed = new URL(nextUrl, 'http://localhost');

    expect(parsed.searchParams.get('atlas_operator')).toBe('AAGR');
    expect(parsed.searchParams.get('osm_operator')).toBe('SBB');
    expect(parsed.searchParams.has('page')).toBe(false);
    expect(parsed.searchParams.get('per_page')).toBe('10');
  });

  test('removal also supports repeated operator parameters', () => {
    const nextUrl = buildFilterRemovalUrl(
      'http://localhost/routes?atlas_operator=AAGL&atlas_operator=AAGR',
      'operator',
      'AAGR',
    );
    const parsed = new URL(nextUrl, 'http://localhost');

    expect(parsed.searchParams.getAll('atlas_operator')).toEqual(['AAGL']);
  });
});

describe('Routes detail cards and teardown', () => {
  let controller: RoutesPageController | null = null;

  afterEach(() => {
    controller?.destroy();
    controller = null;
    jest.useRealTimers();
  });

  function toggle(details: HTMLDetailsElement, open: boolean): void {
    details.open = open;
    details.dispatchEvent(new Event('toggle'));
  }

  test('opening one side of a matched route opens the other side too', () => {
    document.body.innerHTML = `
      <header class="route-card__header route-card__header--matched">
        <details class="route-meta route-meta--gtfs"></details>
        <details class="route-meta route-meta--osm"></details>
      </header>
    `;
    controller = initRoutesPage();
    const [atlas, osm] = Array.from(document.querySelectorAll<HTMLDetailsElement>('.route-meta'));

    toggle(osm!, true);
    expect(atlas!.open).toBe(true);

    toggle(atlas!, false);
    expect(osm!.open).toBe(false);
  });

  test('a single-sided route card opens on its own', () => {
    document.body.innerHTML = `
      <header class="route-card__header route-card__header--gtfs_only">
        <details class="route-meta route-meta--gtfs route-meta--solo"></details>
      </header>
      <header class="route-card__header route-card__header--osm_only">
        <details class="route-meta route-meta--osm route-meta--solo"></details>
      </header>
    `;
    controller = initRoutesPage();
    const [atlas, osm] = Array.from(document.querySelectorAll<HTMLDetailsElement>('.route-meta'));

    toggle(atlas!, true);
    expect(osm!.open).toBe(false);
  });

  test('destroy removes paired meta listeners and clears pending search hint timers', () => {
    jest.useFakeTimers();
    document.body.innerHTML = `
      <input id="routesSearchInput" type="search">
      <div id="routesSearchHint" class="d-none"></div>
      <header class="route-card__header route-card__header--matched">
        <details class="route-meta route-meta--gtfs"></details>
        <details class="route-meta route-meta--osm"></details>
      </header>
    `;
    controller = initRoutesPage();
    const input = document.getElementById('routesSearchInput') as HTMLInputElement;
    const hint = document.getElementById('routesSearchHint')!;
    input.dispatchEvent(new Event('focus'));
    expect(hint.classList.contains('d-none')).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect(jest.getTimerCount()).toBe(1);

    controller.destroy();
    controller = null;
    expect(jest.getTimerCount()).toBe(0);

    const [atlas, osm] = Array.from(document.querySelectorAll<HTMLDetailsElement>('.route-meta'));
    toggle(osm!, true);
    expect(atlas!.open).toBe(false);
  });
});
