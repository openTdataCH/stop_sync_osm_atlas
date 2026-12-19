from backend.importing import importer as importer_mod
from backend.importing.bundle import read_bundle
from backend.importing.projection import project_bundle
from pathlib import Path


def test_build_fast_insert_payloads_normalizes_blank_atlas_operator_abbr():
    bundle = read_bundle(Path(__file__).resolve().parents[1] / 'tests/fixtures/result-v1')
    for row in bundle['source_stops']:
        row['operator'] = '   '
    result, problems, routes = project_bundle(bundle)
    payload = importer_mod.build_fast_insert_payloads(result, problems, routes)
    assert all(row['atlas_business_org_abbr'] is None for row in payload['atlas_stops'])
    assert payload['atlas_operators'] == []


def test_validate_refresh_payloads_rejects_empty_stop_rows():
    try:
        importer_mod._validate_refresh_payloads({'stops_matched': []})
    except RuntimeError as exc:
        assert 'payload contains no stops_matched rows' in str(exc)
    else:
        raise AssertionError('Expected empty stops_matched payload to be rejected')


def test_filter_gtfs_identity_rows_drops_unknown_resolved_sloids():
    rows = importer_mod._filter_gtfs_identity_rows_to_known_sloids(
        [
            {
                'stop_id': 'stop-1',
                'resolved_sloid': 'known-sloid',
                'resolution_method': 'original_stop_id',
                'confidence': 1.0,
                'details_json': {},
            },
            {
                'stop_id': 'stop-2',
                'resolved_sloid': 'missing-sloid',
                'resolution_method': 'original_stop_id',
                'confidence': 1.0,
                'distance_m': 3.0,
                'atlas_lat': 46.0,
                'atlas_lon': 7.0,
                'details_json': {'platform_code': '1'},
            },
            {
                'stop_id': 'stop-3',
                'resolved_sloid': 'also-missing-sloid',
                'resolution_method': 'original_stop_id',
                'confidence': 1.0,
                'details_json': "{'platform_code': '2'}",
            },
        ],
        {'known-sloid'},
    )

    assert rows[0]['resolved_sloid'] == 'known-sloid'
    assert rows[1]['resolved_sloid'] is None
    assert rows[1]['resolution_method'] == 'unmatched'
    assert rows[1]['confidence'] == 0.0
    assert rows[1]['atlas_lat'] is None
    assert rows[1]['details_json']['dropped_resolved_sloid'] == 'missing-sloid'
    assert rows[2]['resolved_sloid'] is None
    assert rows[2]['details_json']['platform_code'] == '2'
    assert rows[2]['details_json']['dropped_resolved_sloid'] == 'also-missing-sloid'



def test_sql_route_projection_drops_portable_evidence_fields():
    from pathlib import Path
    from backend.importing.bundle import read_bundle
    from backend.importing.projection import project_bundle
    from backend.importing.importer import build_fast_insert_payloads
    result, problems, routes = project_bundle(read_bundle(Path(__file__).parent / 'fixtures/result-v1'))
    routes['route_write_payload']['osm_route_relations'] = [{'relation_id': '123', 'gtfs_route_id': 'R',
                                    'route_id_normalized': 'normalized-R', 'is_non_gtfs': False}]
    payload = build_fast_insert_payloads(result, problems, routes)
    assert payload['osm_route_relations'] == [{'relation_id': '123', 'gtfs_route_id': 'R'}]
    assert routes['route_write_payload']['osm_route_relations'][0]['route_id_normalized'] == 'normalized-R'


def test_copy_rows_truncates_non_key_varchar_columns_to_schema_length(caplog):
    from contextlib import contextmanager
    import logging
    from types import SimpleNamespace
    from backend.importing.bulk import copy_rows
    from backend.models import OsmNode

    written = []

    class FakeCopier:
        def write_row(self, row):
            written.append(row)

    class FakeCursor:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        @contextmanager
        def copy(self, statement):
            yield FakeCopier()

    fake_session = SimpleNamespace(
        info={'snapshot_schema': 'staging_test'},
        connection=lambda: SimpleNamespace(
            connection=SimpleNamespace(
                driver_connection=SimpleNamespace(cursor=lambda: FakeCursor()),
            ),
        ),
    )

    long_local_ref = 'A' * 140
    long_name = 'B' * 310
    long_wikidata = 'Q1;' * 60
    raw_tags = {'operator:wikidata': long_wikidata, 'name': long_name}
    input_row = {
        'osm_node_id': '12345',
        'osm_local_ref': long_local_ref,
        'osm_name': long_name,
        'osm_operator_wikidata': long_wikidata,
        'osm_tags': raw_tags,
    }

    with caplog.at_level(logging.WARNING, logger='backend.importing.bulk'):
        copy_rows(fake_session, OsmNode, [input_row])

    assert len(written) == 1
    row_tuple = written[0]
    assert row_tuple[0] == '12345'
    assert row_tuple[1] == 'A' * 100
    assert row_tuple[2] == 'B' * 255
    assert row_tuple[3] == long_wikidata[:100]
    # Full raw tags JSONB and caller dict stay intact.
    assert row_tuple[4].obj == raw_tags
    assert input_row['osm_name'] == long_name
    assert 'osm_nodes.osm_local_ref' in caplog.text
    assert 'osm_nodes.osm_name' in caplog.text
    assert 'osm_nodes.osm_operator_wikidata' in caplog.text


def test_projection_attaches_identifier_problems_on_effectively_matched_middle_and_matched_side():
    bundle = read_bundle(Path(__file__).resolve().parents[1] / 'tests/fixtures/result-v1')
    # Add a synthetic two-sided stop with P3 identifier on middle and P2 identifier on a matched side.
    bundle['source_stops'].extend([
        {'key': 'atlas:ch:1:sloid:12626:0:2066', 'namespace': 'atlas', 'source_id': 'ch:1:sloid:12626:0:2066',
         'lat': 47.19019, 'lon': 8.842189, 'station_ref': '8512626', 'name': 'Seehof', 'platform_code': '', 'operator': ''},
        {'key': 'atlas:ch:1:sloid:12626:0:2067', 'namespace': 'atlas', 'source_id': 'ch:1:sloid:12626:0:2067',
         'lat': 47.190148, 'lon': 8.842241, 'station_ref': '8512626', 'name': 'Seehof', 'platform_code': '', 'operator': ''},
    ])
    base_osm = {
        **bundle['osm_nodes'][0],
        'local_ref': None, 'name': 'Seehof', 'uic_name': None, 'network': '', 'operator': '',
        'railway': None, 'amenity': None, 'aerialway': None, 'lifecycle': None,
    }
    bundle['osm_nodes'].extend([
        {**base_osm, 'key': 'osm:node:90010', 'element_type': 'node', 'node_id': '90010', 'lat': 47.190175, 'lon': 8.842188,
         'public_transport': 'stop_position', 'uic_ref': '8512626', 'tags': {'ref:sloid': 'ch:1:sloid:12626:0:2066'}},
        {**base_osm, 'key': 'osm:node:90011', 'element_type': 'node', 'node_id': '90011', 'lat': 47.190136, 'lon': 8.842223,
         'public_transport': 'platform', 'uic_ref': '8512626', 'tags': {'ref:sloid': 'ch:1:sloid:12626:0:2066'}},
        {**base_osm, 'key': 'osm:node:90012', 'element_type': 'node', 'node_id': '90012', 'lat': 47.190204, 'lon': 8.842163,
         'public_transport': 'platform', 'uic_ref': '8512626', 'tags': {'ref:sloid': 'ch:1:sloid:12626:0:2066'}},
    ])
    bundle['matches'].extend([
        {'source_key': 'atlas:ch:1:sloid:12626:0:2066', 'osm_key': 'osm:node:90012',
         'method': 'uic_two_sided_stop', 'distance_m': 2.5, 'notes': '', 'evidence': {}, 'problems': []},
        {'source_key': 'atlas:ch:1:sloid:12626:0:2067', 'osm_key': 'osm:node:90011',
         'method': 'uic_two_sided_stop', 'distance_m': 1.9, 'notes': '', 'evidence': {}, 'problems': []},
    ])
    bundle['unmatched'].append(
        {'side': 'osm', 'key': 'osm:node:90010', 'isolated': False, 'effectively_matched': True, 'disused': False}
    )
    bundle['groups'].append({
        'side': 'osm', 'stop_kind': 'two_sided_stop', 'group_kind': 'ptv2_two_sided_stop',
        'representative_node_id': '90011',
        'members': [
            {'node_id': '90010', 'member_role': 'middle'},
            {'node_id': '90011', 'member_role': 'side'},
            {'node_id': '90012', 'member_role': 'side'},
        ],
    })
    bundle['problems'].extend([
        {'problem_id': 'id-middle-90010', 'problem_type': 'identifier', 'priority': 3,
         'source_keys': [], 'osm_ids': ['90010'], 'evidence': {}},
        {'problem_id': 'id-side-90011', 'problem_type': 'identifier', 'priority': 2,
         'source_keys': [], 'osm_ids': ['90011'], 'evidence': {}},
    ])

    result, problems, routes = project_bundle(bundle)
    payload = importer_mod.build_fast_insert_payloads(result, problems, routes)

    idx_by_osm = {row['osm_node_id']: row for row in payload['stops_matched'] if row['osm_node_id']}
    assert idx_by_osm['90010']['stop_type'] == 'effectively_matched'
    assert idx_by_osm['90011']['stop_type'] == 'matched'

    problems_by_idx = {}
    for stop_idx, ptype, prio in payload['problem_rows']:
        problems_by_idx.setdefault(stop_idx, []).append((ptype, prio))

    assert ('identifier', 3) in problems_by_idx[idx_by_osm['90010']['_idx']]
    assert ('identifier', 2) in problems_by_idx[idx_by_osm['90011']['_idx']]
