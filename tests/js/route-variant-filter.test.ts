import type { RouteVariantsResponse, RouteVariantSummary } from '../../frontend/types/api';
import {
  createFiltersController,
  routeVariantsParam,
  type FiltersController,
} from '../../frontend/src/pages/filters';

// /api/routes/variants for the S10, as the server answers it.
const HB: RouteVariantSummary = {
  key: '91-10-A-j26-1:0:Zürich HB',
  name: 'Uetliberg -> Zürich HB',
  direction_id: '0',
  stop_count: 9,
};
const SELNAU: RouteVariantSummary = {
  key: '91-10-A-j26-1:0:Zürich Selnau',
  name: 'Uetliberg -> Zürich Selnau',
  direction_id: '0',
  stop_count: 8,
};
const RELATION: RouteVariantSummary = {
  key: '1561015',
  name: 'Uetliberg -> Selnau',
  direction_id: '0',
  stop_count: 8,
};
const BACK: RouteVariantSummary = {
  key: '1561012',
  name: 'Selnau -> Uetliberg',
  direction_id: '1',
  stop_count: 8,
};
const variantsOfLine: RouteVariantsResponse = {
  route_id: '91-10-A-j26-1',
  selected: null,
  bounds: null,
  variants: [
    { direction_id: '0', gtfs: HB, osm: RELATION },
    { direction_id: '0', gtfs: SELNAU, osm: null },
    { direction_id: '1', gtfs: null, osm: BACK },
  ],
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};
const click = (el: Element): void => {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};
const chip = (): HTMLElement => document.querySelector<HTMLElement>('#activeFilters .direction-dropdown')!;

describe('route filter narrowed to variants', () => {
  const originalFetch = window.fetch;
  let controller: FiltersController;
  let loadDataForViewport: jest.Mock;
  let fetchMock: jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

  beforeEach(() => {
    document.body.innerHTML = '<div id="activeFilters"></div>';
    loadDataForViewport = jest.fn();
    controller = createFiltersController({
      loadDataForViewport,
      updateHeaderSummary: jest.fn(),
      invalidateViewportCache: jest.fn(),
      clearTopNMarkers: jest.fn(),
    });
    controller.initEventHandlers();

    fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(variantsOfLine),
      } as Response),
    );
    window.fetch = fetchMock;
    history.replaceState({}, '', '/?sloid=ch:1:sloid:7');
  });

  afterEach(() => {
    controller.destroy();
    window.fetch = originalFetch;
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  test('a variant link adds the route filter narrowed to its variants and keeps the address bar in step', () => {
    controller.addRouteVariantFilter({
      route_id: '91-10-A-j26-1',
      selected: { gtfs: SELNAU, osm: RELATION },
    });

    expect(controller.state.searches.map((entry) => entry.value)).toEqual(['91-10-A-j26-1']);
    expect(JSON.parse(routeVariantsParam(controller.state.searches)!)).toEqual([
      { gtfs: SELNAU.key, osm: '1561015' },
    ]);
    const currentEl = chip().querySelector<HTMLElement>('.direction-current')!;
    expect(currentEl.textContent).toBe('Uetliberg → Zürich Selnau');
    expect(currentEl.title).toBe(
      'GTFS: Uetliberg -> Zürich Selnau\nOSM: Uetliberg -> Selnau',
    );
    expect(chip().getAttribute('data-current')).toBe('variant');
    // The other parameters stay as they were.
    expect(window.location.search).toBe(
      '?sloid=ch:1:sloid:7&gtfs_variant=91-10-A-j26-1:0:Z%C3%BCrich+Selnau&osm_variant=1561015',
    );
    expect(loadDataForViewport).toHaveBeenCalled();
  });

  test("the dropdown lists the line's variants by direction, and choosing one or a direction narrows or widens the filter", async () => {
    controller.filterByRoute('91-10-A-j26-1', '');
    expect(routeVariantsParam(controller.state.searches)).toBeNull();

    click(chip());
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/routes/variants?route_id=91-10-A-j26-1',
      expect.anything(),
    );
    const list = chip().querySelector<HTMLElement>('.direction-variants')!;
    // Each direction, then its variants: the name once, the OSM name below when it differs, the sources as tags.
    expect(Array.from(list.children).map((node) => node.textContent)).toEqual([
      'Direction 0all variants',
      'Uetliberg → Zürich HBOSM: Uetliberg → SelnauGTFSOSM',
      'Uetliberg → Zürich SelnauGTFS',
      'Direction 1all variants',
      'Selnau → UetlibergOSM',
    ]);
    expect(list.querySelector<HTMLElement>('[data-variant="0"]')!.title).toBe(
      'GTFS: Uetliberg -> Zürich HB\nOSM: Uetliberg -> Selnau',
    );
    // Only a heading is not an option: the list stays open.
    list.insertAdjacentHTML('beforeend', '<div class="direction-group">Other variants</div>');
    click(list.querySelector('.direction-group')!);
    expect(chip().classList).toContain('open');

    click(list.querySelector('[data-variant="2"]')!);
    expect(JSON.parse(routeVariantsParam(controller.state.searches)!)).toEqual([{ gtfs: null, osm: '1561012' }]);
    expect(window.location.search).toBe('?sloid=ch:1:sloid:7&osm_variant=1561012');

    click(chip());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chip().querySelector('.direction-current')?.textContent).toBe(
      'Selnau → Uetliberg · OSM only',
    );
    expect(chip().querySelector('.is-current')?.getAttribute('data-variant')).toBe('2');

    click(chip().querySelector('.direction-option[data-direction="1"]')!);
    expect(controller.state.searches.map((entry) => entry.direction)).toEqual(['1']);
    expect(routeVariantsParam(controller.state.searches)).toBeNull();
    expect(window.location.search).toBe('?sloid=ch:1:sloid:7');
  });

  test('removing the route filter drops its variants from the address bar', () => {
    controller.addRouteVariantFilter({
      route_id: '91-10-A-j26-1',
      selected: { gtfs: HB, osm: null },
    });
    expect(window.location.search).toContain('gtfs_variant=');

    click(document.querySelector('#activeFilters .remove-filter')!);
    expect(controller.state.searches).toEqual([]);
    expect(window.location.search).toBe('?sloid=ch:1:sloid:7');
  });
});
