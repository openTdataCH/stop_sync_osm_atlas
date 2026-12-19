import type { ProblemDuplicateGroup, StopData } from '../../frontend/types/api';
import * as ProblemsMapModule from '../../frontend/src/pages/problems-map';
import { ProblemsState, type ProblemItem } from '../../frontend/src/pages/problems-state';
import { ProblemsUI, type RouteEvidenceItem } from '../../frontend/src/pages/problems-ui';
import { initProblemsPage } from '../../frontend/src/pages/problems';
import * as Utils from '../../frontend/src/shared/utils';

describe('ProblemsUI rendering, per-problem chips, escaping, and keyboard hints', () => {
  beforeEach(() => {
    ProblemsState.resetAll();
  });

  afterEach(() => {
    ProblemsUI.destroy();
    ProblemsState.resetAll();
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

  test('an attributes problem names the fields that set its priority and lists every field that disagrees', () => {
    // A P1 caused by the UIC reference alone; the operator also differs (P3).
    const html = ProblemsUI.generateAttributeComparisonHtml({
      id: 286,
      stop_type: 'matched',
      problem: 'attributes',
      priority: 1,
      sloid: 'ch:1:sloid:71358:0:992276',
      osm_node_id: '561383773',
      uic_ref: '8571358',
      osm_uic_ref: '8571357',
      atlas_designation_official: 'Bern, Mittelstrasse',
      osm_uic_name: 'Bern, Mittelstrasse',
      atlas_operator: 'SVB Auto',
      osm_operator: 'Bernmobil',
    });
    expect(html).toContain('Critical attribute mismatch, UIC Ref.');
    expect(html).toContain('<td>UIC Ref:</td><td>8571358</td>');
    expect(html).toContain('<td>UIC Ref:</td><td>8571357</td>');
    expect(html).toContain('<td>Operator:</td><td>Bernmobil</td>');
    expect(html).not.toContain('UIC Name:');
  });

  test('like the engine, attributes compare only values present on both sides, names without case', () => {
    const stop = {
      id: 1,
      stop_type: 'matched',
      problem: 'attributes',
      priority: 2,
      uic_ref: '8500001',
      osm_uic_ref: null,
      atlas_designation_official: 'Bern, Bahnhof',
      osm_uic_name: 'bern, bahnhof',
      atlas_designation: 'A',
      osm_local_ref: 'B',
      atlas_operator: 'SBB',
      osm_operator: null,
    } as const;
    expect(ProblemsUI.getMismatchedAttributes(stop).map((attr) => attr.label)).toEqual(['Local Reference']);
    expect(ProblemsUI.generateAttributeComparisonHtml(stop)).toContain('Attribute mismatch, Local Reference.');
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
    expect(dupHtml).not.toContain('<img ');
    expect(dupHtml).not.toContain('<b>Bad Name</b>');
    expect(dupHtml).toContain('&lt;b&gt;Bad Name&lt;/b&gt;');
  });

  test('each problem of an entry shows its own type and priority, and the first one draws the map', () => {
    document.body.innerHTML = `
      <span id="problemTypeDisplay"></span>
      <div id="actionButtonsContent"></div>
    `;

    const renderProblemSpy = jest.spyOn(ProblemsMapModule, 'renderProblem').mockReturnValue(true);
    const loadContextSpy = jest.spyOn(ProblemsMapModule, 'loadContextData').mockReturnValue(null);

    const problems: StopData[] = [
      { id: 101, stop_id: 1, stop_type: 'matched', problem: 'attributes', priority: 1 },
      { id: 102, stop_id: 1, stop_type: 'matched', problem: 'distance', priority: 3, distance_m: 15 },
    ];
    ProblemsState.setProblemsByEntry([problems]);
    ProblemsState.setTotalProblems(1);
    ProblemsState.setShowContext(true);

    jest.useFakeTimers();
    ProblemsUI.displayProblem(0);

    const cards = document.querySelectorAll<HTMLElement>('#actionButtonsContent .issue-container');
    expect(cards).toHaveLength(2);
    const chipsOf = (card: HTMLElement) => ({
      href: card.querySelector('.problem-type-doc-link')?.getAttribute('href'),
      type: card.querySelector('.problem-type-doc-link')?.textContent?.trim(),
      priority: card.querySelector('[class*="problem-meta-chip--p"]')?.textContent,
    });
    expect(chipsOf(cards[0]!)).toEqual({
      href: '/docs/stop_problems#attribute-problems',
      type: 'Attributes',
      priority: 'P1',
    });
    expect(chipsOf(cards[1]!)).toEqual({
      href: '/docs/stop_problems#distance-problems',
      type: 'Distance',
      priority: 'P3',
    });
    // The chips open the first line of each problem, inside its sentence.
    expect(cards[1]!.querySelector('.alert small .problem-issue-chips')).not.toBeNull();

    expect(document.getElementById('problemTypeDisplay')?.textContent).toBe('Entry 1 of 1 · 2 Problems');
    expect(ProblemsState.getCurrentProblem()).toBe(problems[0]);
    expect(renderProblemSpy).toHaveBeenCalledTimes(1);
    expect(renderProblemSpy).toHaveBeenCalledWith(problems[0], { fitView: true });
    expect(loadContextSpy).toHaveBeenCalledWith(problems[0]);

    ProblemsUI.destroy();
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

  test('renders context-specific identifier messages for two-sided middle P3 and side-conflict P2', () => {
    document.body.innerHTML = `
      <div class="problems-page-root">
        <div id="problemMap"></div>
        <div id="actionButtonsContent"></div>
        <span id="problemTypeDisplay"></span>
        <div id="keyboardHint"></div>
      </div>
    `;
    jest.spyOn(ProblemsMapModule, 'renderProblem').mockImplementation(() => true);
    jest.spyOn(ProblemsMapModule, 'clearContextData').mockImplementation(() => {});

    const entries = [
      // 0: P3 on effectively_matched middle carrying a well-formed platform SLOID
      [
        {
          id: 'p-mid-sloid',
          stop_id: 1,
          problem: 'identifier',
          priority: 3,
          stop_type: 'effectively_matched',
          osm_node_id: '14500390010',
          osm_tags: { 'ref:sloid': 'ch:1:sloid:12626:0:2066' },
        },
      ],
      // 1: P3 on effectively_matched middle carrying a malformed value
      [
        {
          id: 'p-mid-malformed',
          stop_id: 2,
          problem: 'identifier',
          priority: 3,
          stop_type: 'effectively_matched',
          osm_node_id: '14500390099',
          osm_tags: { 'ref:sloid': '8512626' },
        },
      ],
      // 2: P2 on two-sided side whose SLOID conflicts with its matched ATLAS platform
      [
        {
          id: 'p-side-conflict',
          stop_id: 3,
          problem: 'identifier',
          priority: 2,
          stop_type: 'matched',
          match_type: 'uic_two_sided_stop',
          sloid: 'ch:1:sloid:12626:0:2067',
          osm_node_id: '14500390011',
          osm_tags: { 'ref:sloid': 'ch:1:sloid:12626:0:2066' },
        },
      ],
      // 3: P2 on regular unmatched element whose SLOID names no ATLAS platform
      [
        {
          id: 'p-unknown',
          stop_id: 4,
          problem: 'identifier',
          priority: 2,
          stop_type: 'osm_unmatched',
          osm_node_id: '99999',
          osm_tags: { 'ref:sloid': 'ch:1:sloid:99999:0:1' },
        },
      ],
    ] as unknown as ProblemItem[][];

    ProblemsState.setProblemsByEntry(entries);
    ProblemsState.setTotalProblems(entries.length);
    ProblemsState.setShowContext(false);

    ProblemsUI.displayProblem(0);
    expect(document.getElementById('actionButtonsContent')?.textContent).toContain(
      'shared stop position sits between two platforms',
    );

    ProblemsUI.displayProblem(1);
    expect(document.getElementById('actionButtonsContent')?.textContent).toContain(
      'A value is not a SLOID',
    );

    ProblemsUI.displayProblem(2);
    expect(document.getElementById('actionButtonsContent')?.textContent).toContain(
      'does not match the paired ATLAS platform',
    );

    ProblemsUI.displayProblem(3);
    expect(document.getElementById('actionButtonsContent')?.textContent).toContain(
      'Its SLOID names no ATLAS platform.',
    );

    ProblemsUI.destroy();
  });
});
