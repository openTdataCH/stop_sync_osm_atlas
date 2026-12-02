import {
  buildFilterUrlQuery,
  createFiltersController,
  type FiltersController,
  type OperatorDropdownHandle,
  type OperatorDropdowns,
} from '../../frontend/src/pages/filters';
import {
  appendCurrentFilterParams,
  replaceIndexStop,
  restoreOperatorFiltersFromUrl,
} from '../../frontend/src/pages/main';

function checkbox(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

describe('operator map filters', () => {
  let controller: FiltersController;
  let loadDataForViewport: jest.Mock;
  let updateHeaderSummary: jest.Mock;
  let osmOperatorDropdown: OperatorDropdownHandle & { setSelection: jest.Mock };
  let osmOperatorWikidataDropdown: OperatorDropdownHandle & { setSelection: jest.Mock };
  let dropdowns: OperatorDropdowns;

  beforeEach(() => {
    document.body.innerHTML =
      '<div id="activeFilters"></div>' +
      '<input type="checkbox" id="filterMissingOsmOperator">' +
      '<input type="checkbox" id="filterMissingOsmOperatorWikidata">';
    loadDataForViewport = jest.fn();
    updateHeaderSummary = jest.fn();
    osmOperatorDropdown = { setSelection: jest.fn() };
    osmOperatorWikidataDropdown = { setSelection: jest.fn() };
    dropdowns = {
      atlas: { setSelection: jest.fn() },
      osm: osmOperatorDropdown,
      osmWikidata: osmOperatorWikidataDropdown,
    };

    controller = createFiltersController({
      loadDataForViewport,
      updateHeaderSummary,
      invalidateViewportCache: jest.fn(),
      clearTopNMarkers: jest.fn(),
      getOperatorDropdowns: () => dropdowns,
    });
    history.replaceState({}, '', '/');
  });

  afterEach(() => {
    controller.destroy();
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
  });

  test('loads Wikidata deep links and sends the selected values with map requests', () => {
    history.replaceState({}, '', '/?osm_operator_wikidata=Q1,Q2&osm_operator_wikidata=Q1');
    restoreOperatorFiltersFromUrl(controller.state, dropdowns);

    expect(controller.state.osmOperatorWikidata).toEqual(['Q1', 'Q2']);
    expect(osmOperatorWikidataDropdown.setSelection).toHaveBeenCalledWith(['Q1', 'Q2']);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      osm_operator_wikidata: 'Q1,Q2',
    });
    expect(controller.getActiveFilterCount()).toBe(2);

    controller.updateFiltersUI();
    expect(document.getElementById('activeFilters')?.textContent).toContain(
      'OSM Operator Wikidata: Q1',
    );

    controller.removeSimpleArrayFilter('osmOperatorWikidata', 'Q1');
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      osm_operator_wikidata: 'Q2',
    });
    expect(osmOperatorWikidataDropdown.setSelection).toHaveBeenLastCalledWith(['Q2']);
  });

  test('clears Wikidata selections along with the other filters', () => {
    controller.state.osmOperatorWikidata = ['Q1'];
    controller.state.missingOsmOperatorWikidata = true;
    checkbox('filterMissingOsmOperatorWikidata').checked = true;

    controller.clearAllFilters();

    expect(controller.state.osmOperatorWikidata).toEqual([]);
    expect(controller.state.missingOsmOperatorWikidata).toBe(false);
    expect(checkbox('filterMissingOsmOperatorWikidata').checked).toBe(false);
    expect(osmOperatorWikidataDropdown.setSelection).toHaveBeenCalledWith([]);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({});
  });

  test('decodes OSM operator names from card links', () => {
    history.replaceState({}, '', '/?osm_operator=Example+%26+Co');
    restoreOperatorFiltersFromUrl(controller.state, dropdowns);

    expect(controller.state.osmOperators).toEqual(['Example & Co']);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      osm_operator: 'Example & Co',
    });
  });

  test('restores the operator and missing-tag combination from the coverage link', () => {
    history.replaceState({}, '', '/?atlas_operator=EX&missing_osm_operator_wikidata=true');
    restoreOperatorFiltersFromUrl(controller.state, dropdowns);

    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      atlas_operator: 'EX',
      missing_osm_operator_wikidata: 'true',
    });
    expect(controller.getActiveFilterCount()).toBe(2);
    expect(checkbox('filterMissingOsmOperatorWikidata').checked).toBe(true);

    controller.updateFiltersUI();
    expect(document.getElementById('activeFilters')?.textContent).toContain('No Wikidata tag');
    expect(
      document.querySelector('[data-target="#filterMissingOsmOperatorWikidata"]'),
    ).not.toBeNull();
  });

  test('restores the operator and missing-operator combination from the coverage link', () => {
    history.replaceState({}, '', '/?atlas_operator=EX&missing_osm_operator=true');
    restoreOperatorFiltersFromUrl(controller.state, dropdowns);

    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      atlas_operator: 'EX',
      missing_osm_operator: 'true',
    });
    expect(controller.getActiveFilterCount()).toBe(2);
    expect(checkbox('filterMissingOsmOperator').checked).toBe(true);
    expect(buildFilterUrlQuery(controller.state)).toContain('missing_osm_operator=true');

    controller.updateFiltersUI();
    expect(document.getElementById('activeFilters')?.textContent).toContain('No operator tag');
    expect(document.querySelector('[data-target="#filterMissingOsmOperator"]')).not.toBeNull();
  });

  test('toggling missing operator replaces specific operator values', () => {
    const box = checkbox('filterMissingOsmOperator');
    controller.initEventHandlers();
    controller.state.osmOperators = ['asm'];

    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));

    expect(controller.state.osmOperators).toEqual([]);
    expect(osmOperatorDropdown.setSelection).toHaveBeenCalledWith([]);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      missing_osm_operator: 'true',
    });

    controller.clearAllFilters();
    expect(box.checked).toBe(false);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({});
  });

  test('permalink URL rewrites keep the operator links byte for byte', () => {
    const operators =
      '?atlas_operator=EX&osm_operator=Example+%26+Co' +
      '&osm_operator_wikidata=Q1%2CQ2&missing_osm_operator_wikidata=true';
    history.replaceState({}, '', `/${operators}&sloid=old#map=12/47/8`);

    replaceIndexStop({ osm: 'node/42' });
    expect(window.location.search).toBe(`${operators}&osm=node/42`);
    expect(window.location.hash).toBe('#map=12/47/8');

    replaceIndexStop(null);
    expect(window.location.search).toBe(operators);

    restoreOperatorFiltersFromUrl(controller.state, dropdowns);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      atlas_operator: 'EX',
      osm_operator: 'Example & Co',
      missing_osm_operator_wikidata: 'true',
    });
  });

  test('toggling missing tags replaces specific Wikidata values and refreshes the map', () => {
    const setMissingWikidata = (checked: boolean): void => {
      const box = checkbox('filterMissingOsmOperatorWikidata');
      box.checked = checked;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    };

    controller.initEventHandlers();
    controller.state.osmOperatorWikidata = ['Q1'];

    setMissingWikidata(true);
    expect(controller.state.osmOperatorWikidata).toEqual([]);
    expect(osmOperatorWikidataDropdown.setSelection).toHaveBeenCalledWith([]);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({
      missing_osm_operator_wikidata: 'true',
    });
    expect(loadDataForViewport).toHaveBeenCalled();

    setMissingWikidata(false);
    expect(appendCurrentFilterParams({}, controller.state)).toEqual({});
  });
});
