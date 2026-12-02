import { generateProblemChipGroups } from '../../frontend/src/components/filter-chip-utils';
import { generateGtfsStopIdSloidPopupHtml } from '../../frontend/src/components/popup-gtfs-sloid';
import {
  generatePopupHtml,
  generateSingleAtlasBubbleHtml,
} from '../../frontend/src/components/popup-renderer';
import { formatAtlasRouteList } from '../../frontend/src/components/popup-utils';
import { getProblemTypeLabel } from '../../frontend/src/shared/problem-types';
import { routeSourceLabel, sourceIdLabel, sourceLabel, sourceUrl } from '../../frontend/src/shared/utils';

describe('dataset presentation across primary map surfaces', () => {
  beforeEach(() => {
    window.ReviewConfig = {
      source_label: 'City & Transit',
      route_source_label: 'Feed & GTFS',
      source_id_label: 'Stop ID',
      capabilities: { routes: true, gtfs_identity: false },
      source_url_template: '',
    };
  });

  test('popups and shared labels use escaped configured dataset labels with compatibility fields', () => {
    const stop = { sloid: 'feed:123', atlas_lat: 0, atlas_lon: 0 };
    const popup = generateSingleAtlasBubbleHtml(stop, true);
    expect(popup).toContain('City &amp; Transit Stop');
    expect(popup).toContain('Stop ID:');
    expect(popup).not.toContain('ATLAS');
    expect(popup).not.toContain('atlas.app.sbb.ch');

    expect(sourceLabel()).toBe('City & Transit');
    expect(sourceIdLabel()).toBe('Stop ID');
    expect(routeSourceLabel()).toBe('Feed & GTFS');
    expect(getProblemTypeLabel('identifier')).toBe('OSM Stop ID');

    const chipGroups = generateProblemChipGroups(['identifier'], []);
    expect(chipGroups[0]).toContain('OSM Stop ID');
    expect(chipGroups[0]).not.toContain('SLOID');

    const gtfsPopup = generateGtfsStopIdSloidPopupHtml({
      entity_type: 'gtfs',
      stop_id: 'stop:1',
      matched_sloid_count: 0,
      candidate_atlas_count: 2,
    });
    expect(gtfsPopup).toContain('Matched Stop IDs:');
    expect(gtfsPopup).toContain('City &amp; Transit Candidates:');
    expect(gtfsPopup).not.toContain('ATLAS');
    expect(gtfsPopup).not.toContain('SLOID');
  });

  test('matched comparison popups use escaped configured source and route source labels', () => {
    const html = generatePopupHtml(
      {
        id: 1,
        stop_type: 'matched',
        sloid: 'feed:123',
        uic_ref: '100',
        atlas_lat: 47,
        atlas_lon: 8,
        osm_node_id: '42',
        osm_uic_ref: '200',
        osm_lat: 47,
        osm_lon: 8,
        routes_gtfs: [{ route_id: 'r1', route_name_short: '1' }],
      },
      'atlas',
    );
    expect(html).toContain('Feed &amp; GTFS routes');
    expect(html).toContain('title="City &amp; Transit and OSM differ"');
    expect(html).not.toContain('ATLAS');
  });

  test('source links require available identifiers and encode IDs inside configured HTTP URLs', () => {
    window.ReviewConfig!.source_url_template = 'https://transit.example/stops/{id}';
    expect(sourceUrl({ sloid: 'agency:12/3' })).toBe(
      'https://transit.example/stops/agency%3A12%2F3',
    );
    window.ReviewConfig!.source_url_template = 'https://atlas.app.sbb.ch/service-points/{uic_ref}';
    expect(sourceUrl({ sloid: 'feed:123' })).toBeNull();
    expect(sourceUrl({ uic_ref: '8503000' })).toContain('/8503000');
    window.ReviewConfig!.source_url_template = 'javascript:alert(1)';
    expect(sourceUrl({})).toBeNull();
  });

  test('disabled route capability removes route actions while retaining stop review', () => {
    window.ReviewConfig!.capabilities!.routes = false;
    const routes = [{ route_id: 'city:A', route_name_short: 'A' }];
    const popup = generateSingleAtlasBubbleHtml({ sloid: 'city:1', routes_gtfs: routes }, true);
    expect(popup).toContain('Stop ID:');
    expect(popup).not.toContain('popup-routes-btn');
    expect(formatAtlasRouteList(routes)).not.toContain('data-popup-action="filter-route"');
  });
});
