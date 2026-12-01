import type { ProblemDuplicateGroup, ProblemsPageResponse, StopData } from '../../frontend/types/api';
import { ProblemsData } from '../../frontend/src/pages/problems-data';
import * as ProblemsMapModule from '../../frontend/src/pages/problems-map';
import { ProblemsPermalink } from '../../frontend/src/pages/problems-permalink';
import { ProblemsState } from '../../frontend/src/pages/problems-state';
import { ProblemsUI } from '../../frontend/src/pages/problems-ui';
import { Permalinks } from '../../frontend/src/shared/permalinks';
import * as Utils from '../../frontend/src/shared/utils';

function stop(id: number, extra: Partial<StopData> = {}): StopData {
  return {
    id: `p${id}`,
    stop_id: id,
    stop_type: 'matched',
    problem: 'distance',
    priority: 2,
    sloid: `ch:1:sloid:${id}`,
    osm_node_id: String(1000 + id),
    atlas_lat: 46 + id / 1000,
    atlas_lon: 7,
    osm_lat: 46 + id / 1000,
    osm_lon: 7,
    ...extra,
  };
}

// A page of `count` stops, numbered from `first`.
function pageOfStops(first: number, count: number): StopData[] {
  return Array.from({ length: count }, (_, index) => stop(first + index));
}

// Lets the page handle answered requests; microtasks only, as the tests use fake timers.
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

type QueuedResponder =
  | ProblemsPageResponse
  | ((params: Record<string, unknown>, options?: Utils.FetchJsonOptions) => ProblemsPageResponse | Promise<ProblemsPageResponse>);

describe('Problems page permalinks and pagination', () => {
  let responses: QueuedResponder[];
  let renderProblemSpy: jest.SpyInstance;
  let loadContextSpy: jest.SpyInstance;
  let clearContextSpy: jest.SpyInstance;
  let releaseViewSpy: jest.SpyInstance;
  let renderFiltersSummaryMock: jest.Mock;
  let fetchJsonSpy: jest.SpyInstance;

  function respondWith(data: QueuedResponder): void {
    responses.push(data);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    responses = [];
    document.body.innerHTML = `
      <span id="problemTypeDisplay"></span>
      <span id="problemPriorityDisplay"></span>
      <div id="actionButtonsContent"></div>
      <button id="prevProblemBtn"></button>
      <button id="nextProblemBtn"></button>`;

    ProblemsState.resetAll();
    ProblemsState.setShowContext(false);
    history.replaceState(null, '', '/problems');

    renderProblemSpy = jest.spyOn(ProblemsMapModule, 'renderProblem').mockReturnValue(true);
    loadContextSpy = jest.spyOn(ProblemsMapModule, 'loadContextData').mockReturnValue(null);
    clearContextSpy = jest.spyOn(ProblemsMapModule, 'clearContextData').mockImplementation(() => {});
    releaseViewSpy = jest.spyOn(ProblemsMapModule, 'releaseView').mockImplementation(() => {});
    renderFiltersSummaryMock = jest.fn();

    ProblemsData.configure({
      displayProblem: (index) => {
        ProblemsUI.displayProblem(index, {
          entryNumber: ProblemsData.entryNumber,
          onDisplay: ProblemsPermalink.sync,
        });
      },
      updateNavButtons: (hasMore) => ProblemsUI.updateNavButtons(hasMore),
      updateFloatingChips: ProblemsUI.updateFloatingChips,
      renderFiltersSummary: renderFiltersSummaryMock,
      releaseMapView: () => ProblemsMapModule.releaseView(),
      clearContextData: () => ProblemsMapModule.clearContextData(),
    });

    fetchJsonSpy = jest.spyOn(Utils, 'fetchJson').mockImplementation((_url, params, options) => {
      const next = responses.shift();
      const result =
        typeof next === 'function'
          ? next((params as Record<string, unknown>) ?? {}, options)
          : next;
      return Promise.resolve(result) as Promise<never>;
    });
  });

  afterEach(() => {
    ProblemsData.destroy();
    ProblemsUI.destroy();
    ProblemsState.resetAll();
    Permalinks.cancelCopyFeedback();
    jest.runAllTimers();
    jest.useRealTimers();
    history.replaceState(null, '', '/problems');
    document.body.innerHTML = '';
    jest.restoreAllMocks();
    void renderProblemSpy;
    void loadContextSpy;
    void clearContextSpy;
    void releaseViewSpy;
    void fetchJsonSpy;
  });

  test('reads filters and the linked stop, dropping unknown values', () => {
    expect(
      ProblemsPermalink.parse(
        '?problem_type=unmatched,distance,bogus&priority=3,1,9&atlas_operator=SBB,BLS&osm=way/42',
      ),
    ).toEqual({
      problemTypes: ['distance', 'unmatched'],
      priorities: ['1', '3'],
      atlasOperators: ['SBB', 'BLS'],
      area: null,
      focus: { sloid: null, osm_node_id: 'way_42' },
      invalidStop: false,
    });
    expect(ProblemsPermalink.parse('?bbox=7.3,46.9,7.5,47').area).toEqual([7.3, 46.9, 7.5, 47]);
    expect(ProblemsPermalink.parse('?bbox=7.5,46.9,7.3,47').area).toBeNull();
    expect(ProblemsPermalink.parse('?bbox=7.3,46.9').area).toBeNull();

    const allTypes = ProblemsData.ALL_PROBLEM_TYPES.join(',');
    expect(
      ProblemsPermalink.parse(`?problem_type=${allTypes}&sloid=ch:1:sloid:7&osm=node/7`)
        .problemTypes,
    ).toEqual([]);
    expect(ProblemsPermalink.parse('?sloid=ch:1:sloid:7&osm=node/7').focus).toEqual({
      sloid: 'ch:1:sloid:7',
      osm_node_id: '7',
    });
    expect(ProblemsPermalink.parse('?osm=relation/7')).toMatchObject({
      focus: null,
      invalidStop: true,
    });
    expect(ProblemsPermalink.parse('')).toMatchObject({
      problemTypes: [],
      priorities: [],
      atlasOperators: [],
      focus: null,
      invalidStop: false,
    });
  });

  test('names an entry by its stop: both sides of a pair, one member of a duplicate group', () => {
    const params = ProblemsPermalink.entryStopParams;
    expect(params([stop(1)])).toEqual({ sloid: 'ch:1:sloid:1', osm: 'node/1001' });
    expect(params([stop(1, { osm_node_id: null })])).toEqual({
      sloid: 'ch:1:sloid:1',
      osm: null,
    });
    expect(params([stop(1, { sloid: null, osm_node_id: 'way_5' })])).toEqual({
      sloid: null,
      osm: 'way/5',
    });

    const atlasGroup: ProblemDuplicateGroup = {
      id: 'g-atlas',
      problem: 'duplicates',
      group_type: 'atlas',
      sloid: 'ch:1:sloid:a',
      priority: 2,
      members: [stop(2), stop(3)],
    };
    const osmGroup: ProblemDuplicateGroup = {
      id: 'g-osm',
      problem: 'duplicates',
      group_type: 'osm',
      priority: 2,
      members: [stop(2, { osm_node_id: '77' })],
    };
    expect(params([atlasGroup])).toEqual({ sloid: 'ch:1:sloid:a' });
    expect(params([osmGroup])).toEqual({ osm: 'node/77' });
    expect(params([])).toEqual({});

    const mixedGroup: ProblemDuplicateGroup = {
      id: 'g-mixed',
      problem: 'duplicates',
      group_type: 'osm',
      priority: 2,
      members: [stop(2), stop(3, { osm_node_id: 'way_9' })],
    };
    expect(
      ProblemsPermalink.entryMatchesFocus([mixedGroup], { sloid: null, osm_node_id: 'way_9' }),
    ).toBe(true);
    expect(
      ProblemsPermalink.entryMatchesFocus([stop(1)], {
        sloid: 'ch:1:sloid:1',
        osm_node_id: '1001',
      }),
    ).toBe(true);
    expect(
      ProblemsPermalink.entryMatchesFocus([stop(1)], { sloid: 'ch:1:sloid:1', osm_node_id: '9' }),
    ).toBe(false);
  });

  test('keeps filters and the shown entry in the URL, and other parameters untouched', async () => {
    history.replaceState(null, '', '/problems?utm=forum&sloid=old');
    ProblemsState.setSelectedProblemTypes(['distance', 'unmatched']);
    ProblemsState.setSelectedPriorities(['1']);
    ProblemsState.setSelectedAtlasOperators(['A & B']);
    respondWith({ problems: pageOfStops(1, 3), total: 3, problem_count: 3, page: 1, limit: 100 });

    void ProblemsData.fetchProblems();
    await flush();

    expect(window.location.search).toBe(
      '?utm=forum&problem_type=distance,unmatched&priority=1&atlas_operator=A+%26+B&sloid=ch:1:sloid:1&osm=node/1001',
    );
    ProblemsData.navigateToNextProblem();
    await flush();
    expect(window.location.search).toContain('&sloid=ch:1:sloid:2&osm=node/1002');

    respondWith({ problems: [], total: 0, problem_count: 0, page: 1, limit: 100 });
    ProblemsState.resetPaginationState();
    void ProblemsData.fetchProblems();
    await flush();
    expect(window.location.search).toBe(
      '?utm=forum&problem_type=distance,unmatched&priority=1&atlas_operator=A+%26+B',
    );
  });

  test('a linked stop opens on the page that holds it, numbered from that page', async () => {
    respondWith((params) => {
      expect(params).toMatchObject({
        page: 1,
        focus_sloid: 'ch:1:sloid:250',
        focus_osm_node_id: '1250',
      });
      return {
        problems: pageOfStops(201, 100),
        total: 400,
        problem_count: 400,
        page: 3,
        limit: 100,
        focus_found: true,
      };
    });
    const onFocusMissing = jest.fn();

    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:250', osm_node_id: '1250' },
      onFocusMissing,
    });
    await flush();

    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 250 of 400 · 1 Problem',
    );
    expect(window.location.search).toBe('?sloid=ch:1:sloid:250&osm=node/1250');
    expect(onFocusMissing).not.toHaveBeenCalled();
    expect((document.getElementById('prevProblemBtn') as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById('nextProblemBtn') as HTMLButtonElement).disabled).toBe(false);
  });

  test('Prev at the start of a linked window loads the page before; shown numbers stay', async () => {
    const header = (): string | null =>
      document.getElementById('problemTypeDisplay')?.textContent ?? null;

    respondWith({
      problems: pageOfStops(201, 100),
      total: 400,
      problem_count: 400,
      page: 3,
      limit: 100,
      focus_found: true,
    });
    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:201', osm_node_id: null },
    });
    await flush();
    expect(header()).toBe('Entry 201 of 400 · 1 Problem');

    // Page 2 holds a stop with a duplicate problem: it stays in its stop's entry, so the entries are the stops.
    const page2 = pageOfStops(101, 100).concat([
      stop(150, {
        id: 'dup150',
        problem: 'duplicates',
        priority: 3,
        duplicate_group_sloids: ['g150'],
      }),
    ]);
    respondWith((params) => {
      expect(params).toMatchObject({ page: 2 });
      expect(params.focus_sloid).toBeUndefined();
      return { problems: page2, total: 400, problem_count: 401, page: 2, limit: 100 };
    });

    ProblemsData.navigateToPreviousProblem();
    await flush();

    expect(ProblemsState.getFirstLoadedPage()).toBe(2);
    expect(header()).toBe('Entry 200 of 400 · 1 Problem');
    expect(window.location.search).toBe('?sloid=ch:1:sloid:200&osm=node/1200');
    expect(ProblemsState.getProblemsByEntry()).toHaveLength(200);
    expect(ProblemsState.getProblemsByEntry()[49]?.map((problem) => problem.id)).toContain(
      'dup150',
    );

    ProblemsData.navigateToPreviousProblem();
    await flush();
    expect(header()).toBe('Entry 199 of 400 · 1 Problem');
    expect(window.location.search).toBe('?sloid=ch:1:sloid:199&osm=node/1199');

    ProblemsData.navigateToNextProblem();
    await flush();
    ProblemsData.navigateToNextProblem();
    await flush();
    expect(header()).toBe('Entry 201 of 400 · 1 Problem');
    expect(window.location.search).toBe('?sloid=ch:1:sloid:201&osm=node/1201');
  });

  test('reaching page 1 numbers the list from its first entry', async () => {
    respondWith({
      problems: pageOfStops(101, 100),
      total: 300,
      problem_count: 300,
      page: 2,
      limit: 100,
      focus_found: true,
    });
    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:101', osm_node_id: null },
    });
    await flush();
    respondWith({
      problems: pageOfStops(1, 100),
      total: 300,
      problem_count: 300,
      page: 1,
      limit: 100,
    });

    ProblemsData.navigateToPreviousProblem();
    await flush();

    expect(ProblemsState.getFirstLoadedPage()).toBe(1);
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 100 of 300 · 1 Problem',
    );
    expect(window.location.search).toBe('?sloid=ch:1:sloid:100&osm=node/1100');
    ProblemsState.setCurrentProblemIndex(0);
    ProblemsUI.updateNavButtons(ProblemsData.hasMorePages());
    expect((document.getElementById('prevProblemBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  test('a later page keeps the window start; numbers and Next follow the total', async () => {
    respondWith({
      problems: pageOfStops(101, 100),
      total: 200,
      problem_count: 200,
      page: 2,
      limit: 100,
      focus_found: true,
    });
    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:200', osm_node_id: null },
    });
    await flush();

    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 200 of 200 · 1 Problem',
    );
    expect(ProblemsData.hasMorePages()).toBe(false);
    expect((document.getElementById('nextProblemBtn') as HTMLButtonElement).disabled).toBe(true);
  });

  test('a stop without a problem under the filters falls back to the first entry', async () => {
    respondWith({
      problems: pageOfStops(1, 2),
      total: 2,
      problem_count: 2,
      page: 1,
      limit: 100,
      focus_found: false,
    });
    const onFocusMissing = jest.fn();

    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:nope', osm_node_id: null },
      onFocusMissing,
    });
    await flush();

    expect(onFocusMissing).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?sloid=ch:1:sloid:1&osm=node/1001');
    expect((document.getElementById('prevProblemBtn') as HTMLButtonElement).disabled).toBe(true);

    respondWith({
      problems: [],
      total: 0,
      problem_count: 0,
      page: 1,
      limit: 100,
      focus_found: false,
    });
    ProblemsState.resetPaginationState();
    void ProblemsData.fetchProblems(1, {
      focus: { sloid: 'ch:1:sloid:nope', osm_node_id: null },
      onFocusMissing,
    });
    await flush();
    expect(onFocusMissing).toHaveBeenCalledTimes(2);
  });

  test('Copy link copies the address of the entry on screen', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    try {
      ProblemsState.setSelectedPriorities(['1']);
      respondWith({
        problems: pageOfStops(1, 1),
        total: 1,
        problem_count: 1,
        page: 1,
        limit: 100,
      });
      void ProblemsData.fetchProblems();
      await flush();
      document.body.insertAdjacentHTML('beforeend', '<button id="copy">Copy link</button>');

      await ProblemsPermalink.copyCurrentLink(document.getElementById('copy')!);

      expect(writeText).toHaveBeenCalledWith(
        'http://localhost/problems?priority=1&sloid=ch:1:sloid:1&osm=node/1001',
      );
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true,
      });
      Permalinks.cancelCopyFeedback();
    }
  });

  test('background prefetch does not overwrite the header with Loading... or re-render the current entry', async () => {
    let resolvePrefetch!: (data: ProblemsPageResponse) => void;
    respondWith({
      problems: pageOfStops(1, 100),
      total: 200,
      problem_count: 200,
      page: 1,
      limit: 100,
    });
    respondWith(
      () =>
        new Promise<ProblemsPageResponse>((resolve) => {
          resolvePrefetch = resolve;
        }),
    );

    void ProblemsData.fetchProblems(1);
    await flush();

    // Jump to index 80 (within 20 entries of the end) and trigger prefetch.
    ProblemsUI.displayProblem(80, {
      entryNumber: ProblemsData.entryNumber,
      onDisplay: ProblemsPermalink.sync,
    });
    const headerBefore = document.getElementById('problemTypeDisplay')?.textContent;
    expect(headerBefore).toBe('Entry 81 of 200 · 1 Problem');
    renderProblemSpy.mockClear();

    ProblemsData.prefetchNextPageIfNeeded();

    // Header must NOT flash "Loading..." while prefetching in the background.
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(headerBefore);

    resolvePrefetch({
      problems: pageOfStops(101, 100),
      total: 200,
      problem_count: 200,
      page: 2,
      limit: 100,
    });
    await flush();

    expect(ProblemsState.getProblemsByEntry()).toHaveLength(200);
    expect(ProblemsState.getCurrentProblemIndex()).toBe(80);
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(headerBefore);
    // Current entry must NOT be re-rendered / zoom-reset by background prefetch completion.
    expect(renderProblemSpy).not.toHaveBeenCalled();
  });

  test('clicking Next at the page boundary advances to currentProblemIndex + 1 once the next page loads', async () => {
    let resolvePage2!: (data: ProblemsPageResponse) => void;
    respondWith({
      problems: pageOfStops(1, 100),
      total: 200,
      problem_count: 200,
      page: 1,
      limit: 100,
    });
    respondWith(
      () =>
        new Promise<ProblemsPageResponse>((resolve) => {
          resolvePage2 = resolve;
        }),
    );

    void ProblemsData.fetchProblems(1);
    await flush();

    // Position on the last entry of page 1 (index 99).
    ProblemsUI.displayProblem(99, {
      entryNumber: ProblemsData.entryNumber,
      onDisplay: ProblemsPermalink.sync,
    });
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 100 of 200 · 1 Problem',
    );

    // Click Next at boundary — starts loading page 2.
    ProblemsData.navigateToNextProblem();
    expect(fetchJsonSpy).toHaveBeenCalledTimes(2);

    resolvePage2({
      problems: pageOfStops(101, 100),
      total: 200,
      problem_count: 200,
      page: 2,
      limit: 100,
    });
    await flush();

    expect(ProblemsState.getCurrentProblemIndex()).toBe(100);
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 101 of 200 · 1 Problem',
    );
    expect(window.location.search).toBe('?sloid=ch:1:sloid:101&osm=node/1101');
  });

  test('clicking Next at the page boundary while a background prefetch is already in flight advances without duplicating the request', async () => {
    let resolvePage2!: (data: ProblemsPageResponse) => void;
    respondWith({
      problems: pageOfStops(1, 100),
      total: 200,
      problem_count: 200,
      page: 1,
      limit: 100,
    });
    respondWith(
      () =>
        new Promise<ProblemsPageResponse>((resolve) => {
          resolvePage2 = resolve;
        }),
    );

    void ProblemsData.fetchProblems(1);
    await flush();

    // Advance onto index 99 via navigateToNextProblem from index 98, which kicks off background prefetch.
    ProblemsUI.displayProblem(98, {
      entryNumber: ProblemsData.entryNumber,
      onDisplay: ProblemsPermalink.sync,
    });
    ProblemsData.navigateToNextProblem();
    expect(ProblemsState.getCurrentProblemIndex()).toBe(99);
    expect(fetchJsonSpy).toHaveBeenCalledTimes(2);

    // Click Next again at the boundary while page 2 prefetch is still in flight.
    ProblemsData.navigateToNextProblem();
    expect(fetchJsonSpy).toHaveBeenCalledTimes(2); // no duplicate fetch

    resolvePage2({
      problems: pageOfStops(101, 100),
      total: 200,
      problem_count: 200,
      page: 2,
      limit: 100,
    });
    await flush();

    expect(ProblemsState.getCurrentProblemIndex()).toBe(100);
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 101 of 200 · 1 Problem',
    );
  });

  test('changing filters while a prefetch is in flight aborts the stale request and applies the new filter immediately', async () => {
    let prefetchSignal: AbortSignal | null | undefined;
    let resolvePrefetch!: (data: ProblemsPageResponse) => void;

    respondWith({
      problems: pageOfStops(1, 100),
      total: 200,
      problem_count: 200,
      page: 1,
      limit: 100,
    });
    respondWith((_params, options) => {
      prefetchSignal = options?.signal;
      return new Promise<ProblemsPageResponse>((resolve) => {
        resolvePrefetch = resolve;
      });
    });
    // Response for the new Priority 1 filter fetch + its /api/problems/stats call:
    respondWith({
      problems: [stop(500, { priority: 1 })],
      total: 1,
      problem_count: 1,
      page: 1,
      limit: 100,
    });
    respondWith({} as unknown as ProblemsPageResponse);

    void ProblemsData.fetchProblems(1);
    await flush();

    ProblemsState.setCurrentProblemIndex(85);
    ProblemsData.prefetchNextPageIfNeeded();
    expect(prefetchSignal?.aborted).toBe(false);

    // Immediately change priority filter while prefetch is still in flight.
    ProblemsData.updatePriorityFilter('1');
    expect(prefetchSignal?.aborted).toBe(true);

    await flush();
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 1 of 1 · 1 Problem',
    );
    expect(window.location.search).toBe('?priority=1&sloid=ch:1:sloid:500&osm=node/1500');

    // Late resolution of the aborted prefetch must be discarded completely.
    resolvePrefetch({
      problems: pageOfStops(101, 100),
      total: 200,
      problem_count: 200,
      page: 2,
      limit: 100,
    });
    await flush();

    expect(ProblemsState.getProblemsByEntry()).toHaveLength(1);
    expect(ProblemsState.getCurrentProblemIndex()).toBe(0);
    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe(
      'Entry 1 of 1 · 1 Problem',
    );
  });
});
