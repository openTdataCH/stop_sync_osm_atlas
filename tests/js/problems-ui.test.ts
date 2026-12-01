import type { ProblemDuplicateGroup, StopData } from '../../frontend/types/api';
import * as ProblemsMapModule from '../../frontend/src/pages/problems-map';
import { ProblemsState } from '../../frontend/src/pages/problems-state';
import { ProblemsUI, type RouteEvidenceItem } from '../../frontend/src/pages/problems-ui';
import { initProblemsPage } from '../../frontend/src/pages/problems';
import * as Utils from '../../frontend/src/shared/utils';

type MockObserverCallback = (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;

describe('ProblemsUI rendering, scroll switching, escaping, and keyboard hints', () => {
  let originalIntersectionObserver: typeof window.IntersectionObserver;

  beforeEach(() => {
    originalIntersectionObserver = window.IntersectionObserver;
    ProblemsState.resetAll();
  });

  afterEach(() => {
    ProblemsUI.destroy();
    ProblemsState.resetAll();
    window.IntersectionObserver = originalIntersectionObserver;
    jest.useRealTimers();
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  test('shows GTFS route ids and table-based route evidence for contradiction problems', () => {
    const problem: StopData = {
      id: 'problem-route-1',
      stop_id: 1,
      stop_type: 'matched',
      problem: 'contradicts_route_matching',
      priority: 2,
      sloid: 'ch:1:sloid:95669:0:959883',
      osm_node_id: '123456789',
      match_type: 'gtfs_shared_direction',
      routes_gtfs: [
        {
          route_id: '92-55-A-j26-1',
          route_name_short: '55',
          direction_id: '0',
        },
      ],
      routes_osm: [
        {
          route_id: '92-55-j22-1',
          display_route_id: '92-55-j22-1',
          route_name: 'Bus 55: Chavannes-des-Bois → Bossy',
          direction_id: '1',
        } as RouteEvidenceItem,
      ],
    };

    const html = ProblemsUI.renderSingleProblemUI(problem, 0, 0);

    expect(html).toContain('id="issue-0-0"');
    expect(html).toContain('data-issue-index="0"');
    expect(html).toContain('GTFS Routes');
    expect(html).toContain('OSM Routes');
    expect(html).toContain('SLOID:');
    expect(html).toContain('Node ID:');
    expect(html).toContain('55 (ID: 92-55-A-j26-1) Dir: 0');
    expect(html).toContain('Bus 55: Chavannes-des-Bois → Bossy (ID: 92-55-j22-1) Dir: 1');
    expect(html).toContain('Compare route names, GTFS route IDs, and directions');
    expect(html.match(/<table class="popup-table mb-0">/g) ?? []).toHaveLength(2);
    expect(html).not.toContain('<ul class="mb-0 ps-3">');
  });

  test('escapes untrusted OSM and backend strings across attribute, route contradiction, and duplicate tables', () => {
    const xssPayload = '<img src=x onerror=alert(1)>';

    const attrHtml = ProblemsUI.generateAttributeComparisonHtml({
      id: 10,
      stop_type: 'matched',
      problem: 'attributes',
      priority: 1,
      sloid: `sloid-${xssPayload}`,
      osm_node_id: `node-${xssPayload}`,
      atlas_operator: `AtlasOp ${xssPayload}`,
      osm_operator: `OsmOp ${xssPayload}`,
      atlas_designation_official: `Official ${xssPayload}`,
      osm_uic_name: `Uic ${xssPayload}`,
    });
    expect(attrHtml).not.toContain('<img ');
    expect(attrHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');

    const routeHtml = ProblemsUI.renderSingleProblemUI(
      {
        id: 11,
        stop_type: 'matched',
        problem: 'contradicts_route_matching',
        priority: 2,
        sloid: xssPayload,
        osm_node_id: xssPayload,
        routes_gtfs: [{ route_id: xssPayload, route_name_short: '<script>x</script>' }],
        routes_osm: [{ route_id: xssPayload, route_name: '<svg onload=1>' } as RouteEvidenceItem],
      },
      0,
      0,
    );
    expect(routeHtml).not.toContain('<img ');
    expect(routeHtml).not.toContain('<script>');
    expect(routeHtml).not.toContain('<svg ');
    expect(routeHtml).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(routeHtml).toContain('&lt;svg onload=1&gt;');

    const dupGroup: ProblemDuplicateGroup = {
      id: 'dup-xss',
      problem: 'duplicates',
      group_type: 'osm',
      priority: 2,
      members: [
        {
          id: 1,
          stop_type: 'osm_unmatched',
          osm_node_id: xssPayload,
          osm_name: '<b>Bad Name</b>',
          osm_lat: 46.5,
          osm_lon: 6.6,
        },
      ],
    };
    const dupHtml = ProblemsUI.renderSingleProblemUI(dupGroup, 1, 2);
    expect(dupHtml).toContain('id="issue-1-2"');
    expect(dupHtml).toContain('data-issue-index="2"');
    expect(dupHtml).not.toContain('<img ');
    expect(dupHtml).not.toContain('<b>Bad Name</b>');
    expect(dupHtml).toContain('&lt;b&gt;Bad Name&lt;/b&gt;');
  });

  test('reloads fixed context when scrolling activates another issue with integer problem IDs', () => {
    document.body.innerHTML = `
      <span id="problemTypeDisplay"></span>
      <a id="problemTypeDocLink" class="d-none"></a>
      <span id="problemPriorityDisplay" class="d-none"></span>
      <div id="actionButtonsContent"></div>
    `;

    const observerState: { callback: MockObserverCallback | null } = { callback: null };
    const observeMock = jest.fn();
    const disconnectMock = jest.fn();
    window.IntersectionObserver = jest.fn((callback: MockObserverCallback) => {
      observerState.callback = callback;
      return {
        observe: observeMock,
        disconnect: disconnectMock,
        unobserve: jest.fn(),
        takeRecords: jest.fn(() => []),
        root: null,
        rootMargin: '',
        thresholds: [],
      };
    }) as unknown as typeof window.IntersectionObserver;

    const renderProblemSpy = jest.spyOn(ProblemsMapModule, 'renderProblem').mockReturnValue(true);
    const loadContextSpy = jest.spyOn(ProblemsMapModule, 'loadContextData').mockReturnValue(null);

    // Backend problem IDs are integers; legacy string-vs-number comparison broke scroll switching!
    const problems: StopData[] = [
      { id: 101, stop_id: 1, stop_type: 'matched', problem: 'distance', priority: 1 },
      { id: 102, stop_id: 1, stop_type: 'matched', problem: 'attributes', priority: 2 },
    ];
    ProblemsState.setProblemsByEntry([problems]);
    ProblemsState.setTotalProblems(1);
    ProblemsState.setShowContext(true);

    jest.useFakeTimers();
    ProblemsUI.setupIntersectionObserver();
    ProblemsUI.displayProblem(0);

    expect(observeMock).toHaveBeenCalledTimes(2);
    const secondIssue = document.querySelector<HTMLElement>('.issue-container[data-issue-index="1"]')!;
    expect(secondIssue).not.toBeNull();
    expect(secondIssue.id).toBe('issue-0-1');

    renderProblemSpy.mockClear();
    loadContextSpy.mockClear();

    observerState.callback?.([{ isIntersecting: true, target: secondIssue }]);

    expect(ProblemsState.getCurrentEntryProblemIndex()).toBe(1);
    expect(ProblemsState.getCurrentProblem()).toBe(problems[1]);
    expect(renderProblemSpy).toHaveBeenCalledWith(problems[1], { fitView: true });
    expect(loadContextSpy).toHaveBeenCalledWith(problems[1]);
    expect(secondIssue.classList.contains('active')).toBe(true);
    expect(document.getElementById('problemPriorityDisplay')?.textContent).toBe('P2');
    expect(document.getElementById('problemTypeDocLink')?.getAttribute('href')).toBe(
      '/docs/stop_problems#attribute-problems',
    );

    ProblemsUI.destroy();
    expect(disconnectMock).toHaveBeenCalled();
  });

  test('showKeyboardHint(true) and ? shortcut reopen the keyboard hint after boot auto-show', () => {
    jest.useFakeTimers();
    document.body.innerHTML = `
      <div class="problems-page-root">
        <div id="problemMap"></div>
        <div id="actionButtonsContent"></div>
        <span id="problemTypeDisplay"></span>
        <div id="keyboardHint"></div>
      </div>
    `;

    const hint = document.getElementById('keyboardHint')!;

    // Initial boot auto-show runs once, then auto-hides after 5s.
    ProblemsUI.showKeyboardHint();
    expect(hint.classList.contains('show')).toBe(true);
    jest.advanceTimersByTime(5000);
    expect(hint.classList.contains('show')).toBe(false);

    // Non-forced call does not re-open.
    ProblemsUI.showKeyboardHint(false);
    expect(hint.classList.contains('show')).toBe(false);

    // Forced call / toggle re-opens it, and toggling again hides it.
    ProblemsUI.toggleKeyboardHint();
    expect(hint.classList.contains('show')).toBe(true);
    ProblemsUI.toggleKeyboardHint();
    expect(hint.classList.contains('show')).toBe(false);

    // End-to-end verification of '?' shortcut in initProblemsPage() + clean teardown.
    jest.spyOn(ProblemsMapModule, 'initProblemMap').mockReturnValue({
      getBounds: jest.fn(),
    } as unknown as L.Map);
    jest.spyOn(ProblemsMapModule, 'destroyProblemMap').mockImplementation(() => {});
    jest.spyOn(ProblemsMapModule, 'initializeResize').mockImplementation(() => {});
    jest.spyOn(ProblemsMapModule, 'invalidateMapSize').mockReturnValue(undefined);
    jest.spyOn(Utils, 'fetchJson').mockResolvedValue({
      problems: [],
      total: 0,
      problem_count: 0,
      page: 1,
      limit: 100,
    } as never);

    const page = initProblemsPage();
    jest.advanceTimersByTime(2000); // boot auto-show fires
    jest.advanceTimersByTime(5000); // auto-hides
    expect(hint.classList.contains('show')).toBe(false);

    // Pressing '?' must re-open the hint, and pressing '?' again hides it.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(hint.classList.contains('show')).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(hint.classList.contains('show')).toBe(false);

    page.destroy();
  });
});
