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
});
