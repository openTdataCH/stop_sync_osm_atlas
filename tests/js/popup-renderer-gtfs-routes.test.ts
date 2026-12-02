import { generateGtfsStopIdSloidPopupHtml } from '../../frontend/src/components/popup-gtfs-sloid';
import { generatePopupHtml } from '../../frontend/src/components/popup-renderer';

describe('GTFS/SLOID popup route controls', () => {
  test('SLOID popups use the shared collapsible Routes list without Index-only actions', () => {
    const html = generateGtfsStopIdSloidPopupHtml(
      {
        entity_type: 'atlas',
        sloid: 'ch:1:sloid:92000',
        uic_ref: '8592000',
        matched_gtfs_count: 1,
        same_uic_gtfs_count: 1,
        routes_gtfs: [
          {
            route_id: '91-14-E-j26-1',
            route_name_short: '14',
            direction_id: '1',
          },
        ],
        matched_gtfs: [
          {
            stop_id: '8507000:0:1',
            stop_name: 'Bern',
            routes_gtfs: [
              {
                route_id: '91-14-E-j26-1',
                route_name_short: '14',
                direction_id: '1',
              },
            ],
          },
        ],
      },
      { enableFilterLinks: false, enableRouteLinks: false },
    );

    expect(html).toContain('popup-routes-btn');
    expect(html).toContain('Routes');
    expect(html).toContain('91-14-E-j26-1');
    expect(html).toContain('Dir: 1');
    expect(html).not.toContain('data-popup-action="filter-route"');
    expect(html).not.toContain('data-popup-action="add-filter"');
    expect(html).not.toContain('onclick=');
  });

  test('GTFS popups use the same Routes control and ATLAS route payload contract', () => {
    const html = generateGtfsStopIdSloidPopupHtml(
      {
        entity_type: 'gtfs',
        stop_id: '8507000:0:1',
        stop_name: 'Bern',
        uic_number: '8507000',
        matched_sloid_count: 0,
        candidate_atlas_count: 0,
        routes_gtfs: [
          {
            route_id: '91-3-J-j26-1',
            route_name_short: '3',
            direction_id: '0',
          },
        ],
      },
      { enableFilterLinks: false, enableRouteLinks: false },
    );

    expect(html).toContain('popup-routes-btn');
    expect(html).toContain('Routes');
    expect(html).toContain('91-3-J-j26-1');
    expect(html).toContain('Dir: 0');
    expect(html).not.toContain('data-popup-action="filter-route"');
    expect(html).not.toContain('onclick=');
  });

  test('unified GTFS popup cards keep Index-only links disabled', () => {
    const html = generateGtfsStopIdSloidPopupHtml(
      {
        entity_type: 'gtfs',
        stop_id: '8507000:0:1',
        stop_name: 'Bern',
        uic_number: '8507000',
        matched_sloid_count: 1,
        candidate_atlas_count: 1,
        routes_gtfs: [{ route_id: '91-3-J-j26-1', route_name_short: '3', direction_id: '0' }],
        matched_sloids: [
          {
            sloid: 'ch:1:sloid:7000:0:1',
            atlas_designation_official: 'Bern',
            routes_gtfs: [{ route_id: '91-3-J-j26-1', route_name_short: '3', direction_id: '0' }],
          },
        ],
      },
      { enableFilterLinks: false, enableRouteLinks: false },
    );

    expect(html).toContain('popup-unified-view');
    expect(html).not.toContain('data-popup-action="filter-route"');
    expect(html).not.toContain('data-popup-action="add-filter"');
  });

  test('GTFS map popups offer Copy link for each stop only when the page asks for it', () => {
    const atlas = {
      entity_type: 'atlas' as const,
      sloid: 'ch:1:sloid:92000',
      matched_gtfs_count: 1,
      matched_gtfs: [{ stop_id: '8592000:0:1', stop_name: 'Bern' }],
    };
    const gtfs = {
      entity_type: 'gtfs' as const,
      stop_id: '8592000:0:1',
      matched_sloid_count: 0,
    };

    const atlasHtml = generateGtfsStopIdSloidPopupHtml(atlas, { permalinks: true });
    expect(atlasHtml).toContain('data-permalink-type="atlas" data-permalink-ref="ch:1:sloid:92000"');
    expect(atlasHtml).toContain('data-permalink-type="gtfs" data-permalink-ref="8592000:0:1"');
    expect(generateGtfsStopIdSloidPopupHtml(gtfs, { permalinks: true })).toContain(
      'data-permalink-type="gtfs" data-permalink-ref="8592000:0:1"',
    );
    expect(generateGtfsStopIdSloidPopupHtml(atlas)).not.toContain('popup-copy-link');
  });

  test('filter and route filter links are opt-in (disabled by default in generatePopupHtml)', () => {
    const stop = {
      id: 1,
      stop_type: 'matched',
      sloid: 'ch:1:sloid:7000',
      uic_ref: '8507000',
      atlas_lat: 46.9,
      atlas_lon: 7.4,
      osm_node_id: '123',
      osm_lat: 46.9,
      osm_lon: 7.4,
      routes_gtfs: [{ route_id: '91-14-E-j26-1', route_name_short: '14', direction_id: '1' }],
    };

    const defaultHtml = generatePopupHtml(stop, 'atlas');
    expect(defaultHtml).not.toContain('data-popup-action="add-filter"');
    expect(defaultHtml).not.toContain('data-popup-action="filter-route"');

    const optedInHtml = generatePopupHtml(stop, 'atlas', {
      enableFilterLinks: true,
      enableRouteLinks: true,
    });
    expect(optedInHtml).toContain('data-popup-action="add-filter"');
    expect(optedInHtml).toContain('data-popup-action="filter-route"');
  });
});
