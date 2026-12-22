import {
  bindPopupInteractions,
  generatePopupHtml,
  generateSingleOsmBubbleHtml,
  type PopupStopData,
} from '../../frontend/src/components/popup-renderer';

describe('OSM popups: disused status, coordinates, escaping, and delegated interactions', () => {
  const disused: PopupStopData = {
    id: 7,
    stop_type: 'osm_disused',
    osm_node_id: '12089295916',
    osm_lat: 46.15397,
    osm_lon: 8.77787,
    osm_name: 'Via Pancaldi Mola',
    osm_lifecycle: 'disused',
    osm_tags: {
      'disused:highway': 'bus_stop',
      name: 'Via <Pancaldi> Mola',
      public_transport: 'platform',
    },
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('a disused element says so, renders coordinates, never shows match metadata and lists every tag escaped', () => {
    const html = generatePopupHtml(disused, 'osm');

    expect(html).toContain('Disused OSM Node');
    expect(html).toContain('Out of service in OSM');
    expect(html).toContain('(46.15397, 8.77787)');
    expect(html).not.toContain('Match Type');
    expect(html).toContain('OSM tags (3)');
    expect(html).toContain('<td>disused:highway</td><td>bus_stop</td>');
    expect(html).toContain('Via &lt;Pancaldi&gt; Mola');
    expect(html.indexOf('disused:highway')).toBeLessThan(html.indexOf('public_transport'));
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('onclick=');
  });

  test('an inactive ATLAS stop says so and explains why without match metadata', () => {
    const html = generatePopupHtml(
      {
        id: 8,
        stop_type: 'atlas_inactive',
        sloid: 'ch:1:sloid:90200::80',
        uic_ref: '8590200',
        atlas_lat: 47.39,
        atlas_lon: 8.39,
        atlas_designation_official: 'Bergdietikon, Baltenschwil',
        atlas_business_org_abbr: 'VBZ',
        atlas_inactive_reason: 'replacement_code',
      },
      'atlas',
    );

    expect(html).toContain('Inactive ATLAS Stop');
    expect(html).toContain('Virtual replacement quay (operational code, no GTFS); never matched');
    expect(html).not.toContain('Match Type');
  });

  test('unmatched OSM bubbles include coordinates and escape untrusted fields', () => {
    const html = generateSingleOsmBubbleHtml(
      {
        id: 'x"1',
        stop_type: 'osm_unmatched',
        osm_node_id: '123456',
        osm_lat: 47.3769,
        osm_lon: 8.5417,
        osm_name: '<img src=x onerror=alert(1)>',
        osm_operator: 'VBZ & <Co>',
      },
      true,
    );

    expect(html).toContain('(47.3769, 8.5417)');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('VBZ &amp; &lt;Co&gt;');
    expect(html).toContain('data-stop-id="x&quot;1"');
  });

  test('list payloads without tags render no tag section', () => {
    const html = generatePopupHtml({ ...disused, osm_tags: undefined }, 'osm');

    expect(html).not.toContain('OSM tags');
  });

  test('the ref:sloid tag is a row of its own, and a pair flags a SLOID that does not name its platform', () => {
    const single = generatePopupHtml(
      { ...disused, osm_tags: { ...disused.osm_tags, 'ref:sloid': 'ch:1:sloid:<7>:1' } },
      'osm',
    );
    expect(single).toContain('<td>SLOID:</td><td>ch:1:sloid:&lt;7&gt;:1</td>');

    const pair = (refSloid: string): string =>
      generatePopupHtml(
        {
          id: 1,
          stop_type: 'matched',
          is_osm_node: true,
          osm_node_id: '1001103527',
          osm_tags: { 'ref:sloid': refSloid },
          atlas_matches: [{ sloid: 'ch:1:sloid:1:0:1', match_type: 'sloid_identifier' }],
        },
        'osm',
      );
    const sloidRow = (html: string): string => html.match(/<tr[^>]*><th scope="row">SLOID<\/th>.*?<\/tr>/)?.[0] ?? '';

    expect(sloidRow(pair('ch:1:sloid:1:0:2; ch:1:sloid:1:0:1'))).not.toContain('is-different');
    expect(sloidRow(pair('ch:1:sloid:1:0:2'))).toContain('is-different');
    expect(sloidRow(pair('ch:1:sloid:1:0:2'))).toContain('<td>ch:1:sloid:1:0:2</td>');
  });

  test('the tags table leaves out tags the popup already shows, and counts every tag', () => {
    const osmTags = {
      name: 'Bern',
      network: 'Libero',
      'ref:sloid': 'ch:1:sloid:1:0:1',
      shelter: 'yes',
    };
    const tagsTable = (html: string): string => html.match(/<table class="popup-osm-tags">.*?<\/table>/)?.[0] ?? '';

    const card = generatePopupHtml(
      { ...disused, osm_name: 'Bern', osm_network: 'Libero', osm_tags: osmTags },
      'osm',
    );
    expect(card).toContain('OSM tags (4)');
    expect(tagsTable(card)).toBe('<table class="popup-osm-tags"><tr><td>shelter</td><td>yes</td></tr></table>');

    // A shown value that differs from the tag keeps the tag in the table.
    const differs = generatePopupHtml({ ...disused, osm_name: 'Bern Bahnhof', osm_tags: osmTags }, 'osm');
    expect(tagsTable(differs)).toContain('<td>name</td><td>Bern</td>');

    // The pair comparison has no network row, so the table keeps network.
    const pair = generatePopupHtml(
      {
        id: 1,
        stop_type: 'matched',
        is_osm_node: true,
        osm_node_id: '1001103527',
        osm_name: 'Bern',
        osm_network: 'Libero',
        osm_tags: osmTags,
        atlas_matches: [{ sloid: 'ch:1:sloid:1:0:1', match_type: 'sloid_identifier' }],
      },
      'osm',
    );
    expect(pair).toContain('Tags (4)');
    const pairPanel = pair.slice(pair.indexOf('class="popup-details-panel"'));
    expect(tagsTable(pairPanel.slice(pairPanel.indexOf('aria-label="Tags (4)"')))).toBe(
      '<table class="popup-osm-tags"><tr><td>network</td><td>Libero</td></tr><tr><td>shelter</td><td>yes</td></tr></table>',
    );

    const allShown = generatePopupHtml(
      { ...disused, osm_name: 'Bern', osm_tags: { name: 'Bern' } },
      'osm',
    );
    expect(allShown).toContain('OSM tags (1)');
    expect(allShown).toContain('Every tag is shown above.');
  });

  test('bindPopupInteractions delegates clicks and keyboard toggles without inline onclick', () => {
    const matchedStop: PopupStopData = {
      id: 1,
      stop_type: 'matched',
      is_osm_node: true,
      osm_node_id: '1001103527',
      osm_name: 'Bahnhof',
      osm_lat: 46.9,
      osm_lon: 7.4,
      routes_osm: [{ route_id: '91-14', route_name: 'Line 14', direction_id: '0' }],
      osm_tags: { highway: 'bus_stop' },
      atlas_matches: [
        {
          sloid: 'ch:1:sloid:1:0:1',
          uic_ref: '8507000',
          atlas_designation: 'A',
          atlas_lat: 46.9,
          atlas_lon: 7.4,
          distance_m: 3.2,
          match_type: 'uic_reference_local_ref',
        },
        {
          sloid: 'ch:1:sloid:1:0:2',
          uic_ref: '8507000',
          atlas_designation: 'B',
          atlas_lat: 46.9,
          atlas_lon: 7.4,
          distance_m: 8.4,
          match_type: 'distance_only_candidate',
        },
      ],
    };

    const container = document.createElement('div');
    container.innerHTML = generatePopupHtml(matchedStop, 'osm', {
      enableFilterLinks: true,
      enableRouteLinks: true,
    });
    document.body.appendChild(container);
    expect(container.innerHTML).not.toContain('onclick=');

    const onFilterRoute = jest.fn();
    const onAddFilter = jest.fn();
    const unbind = bindPopupInteractions(container, { onFilterRoute, onAddFilter });

    try {
      // Collapsible click and keyboard toggle
      const collapsibleBtn = container.querySelector<HTMLButtonElement>('.collapsible-header')!;
      const panelId = collapsibleBtn.dataset.targetId!;
      const panel = document.getElementById(panelId)!;

      collapsibleBtn.click();
      expect(collapsibleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(panel.style.display).toBe('block');

      collapsibleBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(collapsibleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(panel.style.display).toBe('none');

      // Filter route and custom filter clicks
      container.querySelector<HTMLAnchorElement>('.popup-route-filter-link')?.click();
      expect(onFilterRoute).toHaveBeenCalledWith('91-14', '0');

      container.querySelector<HTMLAnchorElement>('.popup-custom-filter-link')?.click();
      expect(onAddFilter).toHaveBeenCalledWith('1001103527', 'osm');

      // Show matches -> select second match -> toggle detail tab -> hide matches
      const showBtn = container.querySelector<HTMLButtonElement>('[data-popup-action="show-matches"]')!;
      showBtn.click();
      expect(container.querySelector('.popup-outer-wrapper')?.getAttribute('data-view-mode')).toBe(
        'unified',
      );

      const matchTabs = container.querySelectorAll<HTMLButtonElement>('.popup-match-tab');
      matchTabs[1]?.click();
      expect(matchTabs[1]?.getAttribute('aria-selected')).toBe('true');

      const detailTab = container.querySelector<HTMLButtonElement>(
        '.popup-details-tab[aria-controls]',
      )!;
      detailTab.click();
      expect(detailTab.getAttribute('aria-expanded')).toBe('true');

      const backBtn = container.querySelector<HTMLButtonElement>('.popup-view-back')!;
      backBtn.click();
      expect(container.querySelector('.popup-outer-wrapper')?.getAttribute('data-view-mode')).toBe(
        'initial',
      );
    } finally {
      unbind();
    }
  });

  test('1-ATLAS : 2-OSM popup never lets osm_matches[0] hijack the clicked OSM node identity or match count', () => {
    // Canonical OSM-centric payload for east node 6537053488 matched to 1 ATLAS stop.
    const canonicalEast: PopupStopData = {
      id: 202,
      stop_type: 'matched',
      is_osm_node: true,
      match_type: 'sloid_identifier',
      distance_m: 40.6,
      osm_node_id: '6537053488',
      osm_name: 'Sion, Envol Ouest',
      osm_local_ref: '2',
      osm_lat: 46.22681,
      osm_lon: 7.343308,
      osm_tags: { 'ref:sloid': 'ch:1:sloid:83268:0:726424', local_ref: '2' },
      atlas_matches: [
        {
          id: 202,
          sloid: 'ch:1:sloid:83268:0:726424',
          uic_ref: '8583268',
          atlas_designation: '2',
          atlas_lat: 46.226768,
          atlas_lon: 7.342784,
          distance_m: 40.6,
          match_type: 'sloid_identifier',
        },
      ],
    };

    const canonicalHtml = generatePopupHtml(canonicalEast, 'osm', { permalinks: true });
    expect(canonicalHtml).toContain('6537053488');
    expect(canonicalHtml).toContain('Local Ref:');
    expect(canonicalHtml).toContain('40.6 m');
    expect(canonicalHtml).toContain('node=6537053488');
    expect(canonicalHtml).toContain('See Matches');
    expect(canonicalHtml).not.toContain('See Matches (2)');

    // Defensive check: even if a legacy payload leaks osm_matches without is_osm_node,
    // the clicked node's own fields and 1-match perspective must win.
    const leakyEast: PopupStopData = {
      id: 202,
      stop_type: 'matched',
      sloid: 'ch:1:sloid:83268:0:726424',
      atlas_lat: 46.226768,
      atlas_lon: 7.342784,
      osm_node_id: '6537053488',
      osm_name: 'Sion, Envol Ouest',
      osm_local_ref: '2',
      osm_lat: 46.22681,
      osm_lon: 7.343308,
      distance_m: 40.6,
      match_type: 'sloid_identifier',
      osm_tags: { 'ref:sloid': 'ch:1:sloid:83268:0:726424', local_ref: '2' },
      osm_matches: [
        {
          osm_id: 201,
          osm_node_id: '2895405525',
          osm_local_ref: '1',
          osm_lat: 46.226789,
          osm_lon: 7.342763,
          distance_m: 2.8,
          match_type: 'sloid_identifier',
          osm_tags: { 'ref:sloid': 'ch:1:sloid:83268:0:726424', local_ref: '1' },
        },
        {
          osm_id: 202,
          osm_node_id: '6537053488',
          osm_local_ref: '2',
          osm_lat: 46.22681,
          osm_lon: 7.343308,
          distance_m: 40.6,
          match_type: 'sloid_identifier',
          osm_tags: { 'ref:sloid': 'ch:1:sloid:83268:0:726424', local_ref: '2' },
        },
      ],
    };

    const leakyHtml = generatePopupHtml(leakyEast, 'osm', { permalinks: true });
    expect(leakyHtml).toContain('6537053488');
    expect(leakyHtml).not.toContain('2895405525');
    expect(leakyHtml).toContain('40.6 m');
    expect(leakyHtml).not.toContain('2.8 m');
    expect(leakyHtml).not.toContain('See Matches (2)');
  });
});
