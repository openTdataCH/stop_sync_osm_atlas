import {
  bindHeaderSummary,
  getCountText,
  HeaderSummary,
  setCollapsed,
  syncFilters,
  type HeaderSummaryController,
} from '../../frontend/src/components/header-summary';

describe('HeaderSummary filter visibility', () => {
  const controllers: HeaderSummaryController[] = [];

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="headerSummaryInfo">
        <button type="button" id="headerSummaryMobileToggle" aria-expanded="true"></button>
        <button type="button" id="headerSummaryFiltersToggle">
          <span id="headerSummaryFiltersLabel">Filters: None (All entries)</span>
          <i class="header-summary__filters-toggle-icon"></i>
        </button>
        <a href="#" id="clearAllFilters"></a>
        <div id="headerSummaryFiltersRow"></div>
        <div id="headerSummaryFiltersPanel" class="d-none"></div>
        <button type="button" id="copyMapLink" class="d-none"></button>
      </div>
    `;
  });

  afterEach(() => {
    controllers.splice(0).forEach((controller) => controller.destroy());
    document.body.innerHTML = '';
  });

  test('shows the chip panel inline for a single active filter', () => {
    syncFilters({ activeFilterCount: 1 });

    expect(document.getElementById('headerSummaryFiltersRow')?.classList.contains('d-none')).toBe(
      true,
    );
    expect(document.getElementById('headerSummaryFiltersPanel')?.classList.contains('d-none')).toBe(
      false,
    );
    expect(
      (document.getElementById('headerSummaryFiltersToggle') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('shows the collapsible filter toggle when inlineLimit is 0 and 1 filter is active', () => {
    syncFilters({ activeFilterCount: 1, inlineLimit: 0, expanded: false });

    expect(document.getElementById('headerSummaryFiltersRow')?.classList.contains('d-none')).toBe(
      false,
    );
    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: 1 filter active',
    );
    expect(
      (document.getElementById('headerSummaryFiltersToggle') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(document.getElementById('clearAllFilters')?.classList.contains('d-none')).toBe(false);
    expect(document.getElementById('headerSummaryFiltersPanel')?.classList.contains('d-none')).toBe(
      true,
    );
  });

  test('hides the chip panel when there are no active filters', () => {
    syncFilters({ activeFilterCount: 0 });

    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: None (All entries)',
    );
    expect(document.getElementById('headerSummaryFiltersPanel')?.classList.contains('d-none')).toBe(
      true,
    );
    expect(
      (document.getElementById('headerSummaryFiltersToggle') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test('shows the copy-link icon only while filters are active', () => {
    const copyLink = document.getElementById('copyMapLink')!;

    [1, 3].forEach((count) => {
      syncFilters({ activeFilterCount: count });
      expect(copyLink.classList.contains('d-none')).toBe(false);
    });

    syncFilters({ activeFilterCount: 0 });
    expect(copyLink.classList.contains('d-none')).toBe(true);
  });

  test('exposes count formatting, collapse helpers, and namespace object', () => {
    expect(getCountText(1)).toBe('1 filter active');
    expect(getCountText(2)).toBe('2 filters active');
    expect(HeaderSummary.bind).toBe(bindHeaderSummary);

    setCollapsed(true);

    expect(
      document.getElementById('headerSummaryInfo')?.classList.contains('header-summary--collapsed'),
    ).toBe(true);
    expect(
      document.getElementById('headerSummaryMobileToggle')?.getAttribute('aria-expanded'),
    ).toBe('false');
  });

  test('honors explicit activeFilterCount passed to controller.syncFilters over getActiveFilterCount', () => {
    let dynamicCount = 5;
    const controller = bindHeaderSummary({
      getActiveFilterCount: () => dynamicCount,
    });
    controllers.push(controller);

    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: 5 filters active',
    );

    controller.syncFilters({ activeFilterCount: 3 });
    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: 3 filters active',
    );

    // Calling syncFilters without activeFilterCount falls back to getActiveFilterCount().
    dynamicCount = 4;
    controller.syncFilters();
    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: 4 filters active',
    );
  });

  test('binds configurable controls and reports state changes', () => {
    document.body.innerHTML = `
      <section id="customSummary">
        <button id="customMobileToggle" aria-expanded="true"></button>
        <div id="customFiltersRow">
          <button id="customFiltersToggle" aria-expanded="false">
            <span id="customFiltersLabel"></span>
            <i class="header-summary__filters-toggle-icon"></i>
          </button>
          <a id="customClearAll" href="#clear">Clear</a>
        </div>
        <div id="customFiltersPanel" class="d-none"></div>
      </section>
    `;

    const onCollapsedChange = jest.fn();
    const onFiltersExpandedChange = jest.fn();
    const onClearAll = jest.fn();
    const controller = bindHeaderSummary({
      activeFilterCount: 3,
      isMobileViewport: () => true,
      onCollapsedChange,
      onFiltersExpandedChange,
      onClearAll,
      elements: {
        summary: '#customSummary',
        mobileToggle: document.getElementById('customMobileToggle'),
        filtersToggle: '#customFiltersToggle',
        filtersLabel: '#customFiltersLabel',
        clearAll: '#customClearAll',
        filtersPanel: '#customFiltersPanel',
        filtersRow: '#customFiltersRow',
      },
    });
    controllers.push(controller);

    expect(document.getElementById('customFiltersLabel')?.textContent).toBe(
      'Filters: 3 filters active',
    );
    expect(document.getElementById('customFiltersPanel')?.classList.contains('d-none')).toBe(true);

    document.getElementById('customFiltersToggle')?.click();

    expect(document.getElementById('customFiltersToggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('customFiltersPanel')?.classList.contains('d-none')).toBe(false);
    expect(onFiltersExpandedChange).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ source: 'filters-toggle', event: expect.any(Event) }),
    );

    document.getElementById('customMobileToggle')?.click();

    expect(
      document.getElementById('customSummary')?.classList.contains('header-summary--collapsed'),
    ).toBe(true);
    expect(onCollapsedChange).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ source: 'mobile-toggle', event: expect.any(Event) }),
    );

    document.getElementById('customClearAll')?.click();
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  test('supports server-rendered filter state without requiring a count', () => {
    const controller = bindHeaderSummary();
    controllers.push(controller);

    document.getElementById('headerSummaryFiltersToggle')?.click();

    // Without a count the binding keeps the server-rendered label.
    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: None (All entries)',
    );
    expect(document.getElementById('headerSummaryFiltersToggle')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(document.getElementById('headerSummaryFiltersPanel')?.classList.contains('d-none')).toBe(
      false,
    );
  });

  test('ignores mobile collapse clicks outside the configured viewport', () => {
    const onCollapsedChange = jest.fn();
    const controller = bindHeaderSummary({
      isMobileViewport: () => false,
      onCollapsedChange,
    });
    controllers.push(controller);

    document.getElementById('headerSummaryMobileToggle')?.click();

    expect(
      document.getElementById('headerSummaryInfo')?.classList.contains('header-summary--collapsed'),
    ).toBe(false);
    expect(onCollapsedChange).not.toHaveBeenCalled();
  });

  test('destroy removes every listener owned by the binding', () => {
    const onCollapsedChange = jest.fn();
    const onFiltersExpandedChange = jest.fn();
    const onClearAll = jest.fn();
    const controller = bindHeaderSummary({
      activeFilterCount: 3,
      isMobileViewport: () => true,
      onCollapsedChange,
      onFiltersExpandedChange,
      onClearAll,
    });

    controller.destroy();
    document.getElementById('headerSummaryFiltersToggle')?.click();
    document.getElementById('headerSummaryMobileToggle')?.click();
    document.getElementById('clearAllFilters')?.click();

    expect(
      document.getElementById('headerSummaryInfo')?.classList.contains('header-summary--collapsed'),
    ).toBe(false);
    expect(document.getElementById('headerSummaryFiltersPanel')?.classList.contains('d-none')).toBe(
      true,
    );
    expect(document.getElementById('headerSummaryFiltersLabel')?.textContent).toBe(
      'Filters: 3 filters active',
    );
    expect(onCollapsedChange).not.toHaveBeenCalled();
    expect(onFiltersExpandedChange).not.toHaveBeenCalled();
    expect(onClearAll).not.toHaveBeenCalled();
  });
});
