"""/api/stop_popup: stop details for a map popup, by row id or by source id."""

import pytest

from backend.models import AtlasStop, OsmNode, OsmStop, OsmStopMember, StopsMatched


@pytest.fixture
def stops(problems_db, sqlite_tables):
    """Stop A has an unmatched row and a row matched to node 100; node 300 is unmatched."""
    session = sqlite_tables(OsmStop, OsmStopMember)
    session.add_all([
        AtlasStop(sloid='ch:1:sloid:1:0:1', atlas_designation='A'),
        OsmNode(osm_node_id='100', osm_name='Bahnhof'),
        OsmNode(osm_node_id='300', osm_name='Nord'),
    ])
    session.add_all([
        StopsMatched(sloid='ch:1:sloid:1:0:1', stop_type='atlas_unmatched', atlas_lat=47.0, atlas_lon=8.0),
        StopsMatched(sloid='ch:1:sloid:1:0:1', osm_node_id='100', stop_type='matched',
                     match_type='uic_reference_one_osm', atlas_lat=47.0, atlas_lon=8.0, osm_lat=47.0001, osm_lon=8.0001),
        StopsMatched(osm_node_id='300', stop_type='osm_unmatched', osm_lat=47.1, osm_lon=8.1),
    ])
    session.commit()
    return session


def popup(client, query, status=200):
    response = client.get(f'/api/stop_popup?{query}')
    assert response.status_code == status
    return response.get_json()


def test_a_sloid_opens_its_matched_row_before_an_unmatched_one(client, stops):
    stop = popup(client, 'sloid=ch:1:sloid:1:0:1&view_type=atlas')['stop']
    assert (stop['stop_type'], stop['osm_node_id']) == ('matched', '100')


def test_an_osm_node_id_opens_its_row(client, stops):
    stop = popup(client, 'osm_node_id=300&view_type=osm')['stop']
    assert (stop['stop_type'], stop['osm_node_id']) == ('osm_unmatched', '300')


def test_a_row_id_still_wins_over_source_ids(client, stops):
    row = StopsMatched.query.filter_by(stop_type='atlas_unmatched').one()
    stop = popup(client, f'stop_id={row.id}&sloid=ch:1:sloid:1:0:1')['stop']
    assert stop['stop_type'] == 'atlas_unmatched'


def test_unknown_or_missing_identifiers(client, stops):
    popup(client, 'sloid=ch:1:sloid:missing', 404)
    assert 'sloid' in popup(client, 'view_type=atlas', 400)['error']


def test_an_osm_node_matched_to_two_atlas_stops_keeps_its_tags(client, stops):
    node = stops.get(OsmNode, '100')
    node.osm_tags = {'highway': 'bus_stop'}
    node.osm_network_wikidata = 'Q1'
    stops.add_all([
        AtlasStop(sloid='ch:1:sloid:1:0:2', atlas_designation='B'),
        StopsMatched(sloid='ch:1:sloid:1:0:2', osm_node_id='100', stop_type='matched', distance_m=9.0,
                     match_type='uic_reference_one_osm', atlas_lat=47.0002, atlas_lon=8.0002, osm_lat=47.0001, osm_lon=8.0001),
    ])
    stops.commit()

    stop = popup(client, 'osm_node_id=100&view_type=osm')['stop']

    assert stop['is_osm_node'] is True
    assert 'osm_matches' not in stop
    assert sorted(match['sloid'] for match in stop['atlas_matches']) == ['ch:1:sloid:1:0:1', 'ch:1:sloid:1:0:2']
    assert (stop['osm_tags'], stop['osm_network_wikidata']) == ({'highway': 'bus_stop'}, 'Q1')


def test_one_atlas_matched_to_two_osm_nodes_separates_atlas_and_osm_views(client, stops):
    """1-ATLAS : 2-OSM (e.g. PTv2 pair or duplicate ref:sloid) must never hijack the 2nd OSM node."""
    west_node = stops.get(OsmNode, '100')
    west_node.osm_local_ref = '1'
    west_node.osm_tags = {'ref:sloid': 'ch:1:sloid:1:0:1', 'local_ref': '1'}
    east_node = OsmNode(
        osm_node_id='200',
        osm_name='Bahnhof Ost',
        osm_local_ref='2',
        osm_tags={'ref:sloid': 'ch:1:sloid:1:0:1', 'local_ref': '2'},
    )
    east_row = StopsMatched(
        sloid='ch:1:sloid:1:0:1',
        osm_node_id='200',
        stop_type='matched',
        match_type='sloid_identifier',
        distance_m=40.6,
        atlas_lat=47.0,
        atlas_lon=8.0,
        osm_lat=47.0004,
        osm_lon=8.0004,
    )
    stops.add_all([east_node, east_row])
    stops.commit()

    # Clicking the 2nd (east) OSM marker returns strictly its own identity and 1 ATLAS match.
    east_popup = popup(client, f'stop_id={east_row.id}&view_type=osm')['stop']
    assert east_popup['is_osm_node'] is True
    assert east_popup['osm_node_id'] == '200'
    assert east_popup['osm_local_ref'] == '2'
    assert east_popup['osm_lat'] == pytest.approx(47.0004)
    assert east_popup['distance_m'] == pytest.approx(40.6)
    assert east_popup['osm_tags'] == {'ref:sloid': 'ch:1:sloid:1:0:1', 'local_ref': '2'}
    assert 'osm_matches' not in east_popup
    assert [m['sloid'] for m in east_popup['atlas_matches']] == ['ch:1:sloid:1:0:1']

    # Clicking the 1st (west) OSM marker also gets the clean OSM-centric payload.
    west_row = StopsMatched.query.filter_by(osm_node_id='100', stop_type='matched').one()
    west_popup = popup(client, f'stop_id={west_row.id}&view_type=osm')['stop']
    assert west_popup['is_osm_node'] is True
    assert west_popup['osm_node_id'] == '100'
    assert 'osm_matches' not in west_popup
    assert [m['sloid'] for m in west_popup['atlas_matches']] == ['ch:1:sloid:1:0:1']

    # Clicking the ATLAS marker returns both OSM matches in deterministic id order.
    atlas_popup = popup(client, f'stop_id={west_row.id}&view_type=atlas')['stop']
    assert atlas_popup.get('is_osm_node') is not True
    assert 'atlas_matches' not in atlas_popup
    assert [m['osm_node_id'] for m in atlas_popup['osm_matches']] == ['100', '200']


def test_two_atlas_matched_to_one_osm_node_orders_requested_stop_first(client, stops):
    second = StopsMatched(
        sloid='ch:1:sloid:1:0:2',
        osm_node_id='100',
        stop_type='matched',
        distance_m=9.0,
        match_type='uic_reference_one_osm',
        atlas_lat=47.0002,
        atlas_lon=8.0002,
        osm_lat=47.0001,
        osm_lon=8.0001,
    )
    stops.add_all([AtlasStop(sloid='ch:1:sloid:1:0:2', atlas_designation='B'), second])
    stops.commit()

    stop = popup(client, f'stop_id={second.id}&view_type=osm')['stop']
    assert [m['sloid'] for m in stop['atlas_matches']] == ['ch:1:sloid:1:0:2', 'ch:1:sloid:1:0:1']
