"""Property-based invariants for /api/stop_popup and cross-endpoint stop parity.

Verifies six universal properties over Hypothesis-generated bipartite stop graphs
covering every topology (1:0, 0:1, osm_disused, 1:1, 1:N, N:1, N:M), all seven
VISIBLE_PROBLEM_TYPES, randomized osm_tags, and permuted DB insertion order:
  P1: Requested-entity identity preservation
  P2: View-centric match cardinality & zero cross-side leakage
  P3: Insertion-order invariance
  P4: Cross-endpoint parity (/api/problems, /api/stop_by_id, /api/lookup, /api/stop_popup)
  P5: Tag & ref:sloid conservation on /api/stop_popup
  P6: Strict O(1) SQL query budget on /api/problems and /api/stop_popup
"""
from collections import defaultdict

from hypothesis import HealthCheck, given, settings, strategies as st
import pytest
from sqlalchemy import event

from backend.extensions import db, limiter
from backend.models import (
    AtlasStop,
    DatasetPublication,
    Itinerary,
    LineFamily,
    OsmNode,
    OsmStop,
    OsmStopMember,
    Problem,
    StopCall,
    StopsMatched,
)
from backend.services.problem_filters import VISIBLE_PROBLEM_TYPES

PROPERTY_SETTINGS = settings(
    max_examples=25,
    deadline=None,
    derandomize=True,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)

TAG_VALUES = st.sampled_from([
    'Bus <1> & "A"',
    'Bahnhof & Nord',
    "O'Clock <script>",
    'Tram 4',
    'Platform 2B',
])


@pytest.fixture(autouse=True)
def _disable_rate_limit(monkeypatch):
    monkeypatch.setenv('RATELIMIT_ENABLED', 'false')
    monkeypatch.setattr(limiter, 'enabled', False)


@pytest.fixture
def popup_db(sqlite_tables):
    return sqlite_tables(
        AtlasStop,
        OsmNode,
        OsmStop,
        OsmStopMember,
        StopsMatched,
        Problem,
        DatasetPublication,
        LineFamily,
        Itinerary,
        StopCall,
    )


def _reset_db(session):
    for model in (Problem, StopCall, Itinerary, LineFamily, OsmStopMember, OsmStop, StopsMatched, AtlasStop, OsmNode):
        session.query(model).delete()
    session.commit()


def _public_osm_param(stored_id: str) -> str:
    return f'way/{stored_id[4:]}' if stored_id.startswith('way_') else f'node/{stored_id}'


def _stored_osm_id(public_id: str) -> str:
    kind, number = public_id.split('/', 1)
    return f'way_{number}' if kind == 'way' else number


@st.composite
def _bipartite_graph(draw):
    one_to_n_deg = draw(st.integers(min_value=2, max_value=3))
    n_to_one_deg = draw(st.integers(min_value=2, max_value=3))
    use_way = draw(st.booleans())
    atlas_specs, osm_specs, row_specs, problem_specs = {}, {}, [], []
    a_seq, o_seq = 1, 1000

    def next_atlas(desig, uic):
        nonlocal a_seq
        sloid = f'ch:1:sloid:850{a_seq:04d}:0:{desig}'
        lat, lon = round(47.30 + a_seq * 0.001, 5), round(8.50 + a_seq * 0.0005, 5)
        atlas_specs[sloid] = {
            'sloid': sloid,
            'uic_ref': uic,
            'atlas_designation': desig,
            'atlas_designation_official': f'Stop {a_seq}',
            'atlas_business_org_abbr': 'VBZ',
            'lat': lat,
            'lon': lon,
        }
        a_seq += 1
        return sloid

    def next_osm(local_ref, uic, *, ref_sloid=None, disused=False, as_way=False):
        nonlocal o_seq
        oid = f'way_{o_seq}' if as_way else str(o_seq)
        lat, lon = round(47.30 + (o_seq - 999) * 0.0011, 5), round(8.51 + (o_seq - 999) * 0.0004, 5)
        tags = {
            'public_transport': 'platform',
            'note': draw(TAG_VALUES),
            'local_ref': local_ref,
        }
        if ref_sloid:
            tags['ref:sloid'] = ref_sloid
        if disused:
            tags['disused:highway'] = 'bus_stop'
        osm_specs[oid] = {
            'osm_node_id': oid,
            'osm_name': f'OSM {oid}',
            'osm_local_ref': local_ref,
            'osm_uic_ref': uic,
            'osm_operator': 'VBZ',
            'osm_public_transport': 'platform',
            'osm_lifecycle': 'disused' if disused else None,
            'osm_tags': tags,
            'lat': lat,
            'lon': lon,
        }
        o_seq += 1
        return oid

    def add_row(sloid, oid, stop_type, match_type, distance_m, problem_type=None, priority=2):
        idx = len(row_specs)
        a = atlas_specs[sloid] if sloid else None
        o = osm_specs[oid] if oid else None
        row_specs.append({
            'sloid': sloid,
            'osm_node_id': oid,
            'stop_type': stop_type,
            'match_type': match_type,
            'atlas_lat': a['lat'] if a else None,
            'atlas_lon': a['lon'] if a else None,
            'osm_lat': o['lat'] if o else None,
            'osm_lon': o['lon'] if o else None,
            'distance_m': distance_m,
        })
        if problem_type:
            problem_specs.append((idx, problem_type, priority))

    # 1:0 ATLAS unmatched
    add_row(next_atlas('U1', '8501001'), None, 'atlas_unmatched', 'no_nearby_counterpart', None, 'unmatched', 1)
    # 0:1 OSM unmatched (with identifier problem)
    add_row(None, next_osm('U2', '8501002', ref_sloid='ch:1:sloid:9999999:0:1'), 'osm_unmatched', None, None, 'identifier', 2)
    # 0:1 OSM disused
    add_row(None, next_osm('D1', '8501003', disused=True), 'osm_disused', None, None, 'disused', 2)
    # 1:1 sloid_identifier with distance problem + optional way element
    s_11 = next_atlas('1', '8501004')
    o_11 = next_osm('1', '8501004', ref_sloid=s_11, as_way=use_way)
    add_row(s_11, o_11, 'matched', 'sloid_identifier', 42.5, 'distance', 2)
    # 1:N (1 ATLAS : 2..3 OSM, each deg_osm == 1)
    s_1n = next_atlas('A', '8501005')
    for k in range(one_to_n_deg):
        o_k = next_osm(f'A{k}', '8501005', ref_sloid=s_1n if k == 0 else None)
        add_row(s_1n, o_k, 'matched', 'sloid_identifier' if k == 0 else 'osm_pair_propagation', 5.0 + k * 7.0,
                'attributes' if k == 0 else 'contradicts_route_matching', 2)
    # N:1 (2..3 ATLAS : 1 OSM, deg_osm == 2..3)
    o_n1 = next_osm('B', '8501006')
    for k in range(n_to_one_deg):
        s_k = next_atlas(f'B{k}', '8501006')
        add_row(s_k, o_n1, 'matched', 'uic_reference_one_osm' if k == 0 else 'source_duplicate_propagation',
                3.0 + k * 4.0, 'duplicates', 2)
    # N:M (2 ATLAS x 2 OSM)
    nm_a = [next_atlas(f'M{i}', '8501007') for i in range(2)]
    nm_o = [next_osm(f'N{j}', '8501007') for j in range(2)]
    for i, s_id in enumerate(nm_a):
        for j, o_id in enumerate(nm_o):
            add_row(s_id, o_id, 'matched', 'uic_reference_one_osm' if (i, j) == (0, 0) else 'osm_pair_propagation',
                    8.0 + i * 2.0 + j)

    perm = list(draw(st.permutations(range(len(row_specs)))))
    return atlas_specs, osm_specs, row_specs, problem_specs, perm


def _seed_graph(session, atlas_specs, osm_specs, row_specs, problem_specs, order):
    _reset_db(session)
    for spec in atlas_specs.values():
        session.add(AtlasStop(
            sloid=spec['sloid'],
            uic_ref=spec['uic_ref'],
            atlas_designation=spec['atlas_designation'],
            atlas_designation_official=spec['atlas_designation_official'],
            atlas_business_org_abbr=spec['atlas_business_org_abbr'],
        ))
    for spec in osm_specs.values():
        session.add(OsmNode(
            osm_node_id=spec['osm_node_id'],
            osm_name=spec['osm_name'],
            osm_local_ref=spec['osm_local_ref'],
            osm_uic_ref=spec['osm_uic_ref'],
            osm_operator=spec['osm_operator'],
            osm_public_transport=spec['osm_public_transport'],
            osm_lifecycle=spec['osm_lifecycle'],
            osm_tags=dict(spec['osm_tags']),
        ))
    spec_idx_to_row = {}
    for spec_idx in order:
        spec = row_specs[spec_idx]
        row = StopsMatched(**spec)
        session.add(row)
        session.flush()
        spec_idx_to_row[spec_idx] = {'id': row.id, **spec}
    for spec_idx, problem_type, priority in problem_specs:
        session.add(Problem(stop_id=spec_idx_to_row[spec_idx]['id'], problem_type=problem_type, priority=priority))
    session.commit()
    return spec_idx_to_row


def _snapshot_popups(client, atlas_specs, osm_specs, spec_idx_to_row):
    by_pair, by_osm, by_atlas = {}, {}, {}
    for row in spec_idx_to_row.values():
        pair_key = (row['sloid'], row['osm_node_id'])
        if row['osm_node_id']:
            s = client.get(f'/api/stop_popup?stop_id={row["id"]}&view_type=osm').get_json()['stop']
            by_pair[('osm', pair_key)] = (
                s['osm_node_id'], s['stop_type'], s['osm_local_ref'], s.get('osm_tags'),
                frozenset(m['sloid'] for m in s.get('atlas_matches', [])),
            )
        if row['sloid']:
            s = client.get(f'/api/stop_popup?stop_id={row["id"]}&view_type=atlas').get_json()['stop']
            by_pair[('atlas', pair_key)] = (
                s['sloid'], s['stop_type'], s['atlas_designation'],
                frozenset(m['osm_node_id'] for m in s.get('osm_matches', [])),
            )
    for oid in osm_specs:
        s = client.get(f'/api/stop_popup?osm_node_id={oid}&view_type=osm').get_json()['stop']
        by_osm[oid] = (s['osm_node_id'], s['stop_type'], s.get('osm_tags'),
                       frozenset(m['sloid'] for m in s.get('atlas_matches', [])))
    for sloid in atlas_specs:
        s = client.get(f'/api/stop_popup?sloid={sloid}&view_type=atlas').get_json()['stop']
        by_atlas[sloid] = (s['sloid'], s['stop_type'], frozenset(m['osm_node_id'] for m in s.get('osm_matches', [])))
    return by_pair, by_osm, by_atlas


@PROPERTY_SETTINGS
@given(graph=_bipartite_graph())
def test_stop_popup_identity_cardinality_tags_parity_and_order_invariance(client, popup_db, graph):
    atlas_specs, osm_specs, row_specs, problem_specs, perm = graph
    atlas_neighbors, osm_neighbors = defaultdict(set), defaultdict(set)
    for spec in row_specs:
        if spec['stop_type'] == 'matched':
            atlas_neighbors[spec['sloid']].add(spec['osm_node_id'])
            osm_neighbors[spec['osm_node_id']].add(spec['sloid'])

    spec_idx_to_row = _seed_graph(popup_db, atlas_specs, osm_specs, row_specs, problem_specs, range(len(row_specs)))

    # P1 (identity), P2 (view cardinality & zero cross-side leakage), P5 (osm_tags & ref:sloid conservation)
    for row in spec_idx_to_row.values():
        if row['osm_node_id']:
            resp = client.get(f'/api/stop_popup?stop_id={row["id"]}&view_type=osm')
            assert resp.status_code == 200
            stop = resp.get_json()['stop']
            expected_osm = osm_specs[row['osm_node_id']]
            assert stop['is_osm_node'] is True
            assert 'osm_matches' not in stop
            assert stop['id'] == row['id']
            assert stop['osm_node_id'] == row['osm_node_id']
            assert stop['stop_type'] == row['stop_type']
            assert stop['osm_local_ref'] == expected_osm['osm_local_ref']
            assert stop['osm_lat'] == pytest.approx(row['osm_lat'])
            assert stop['osm_tags'] == expected_osm['osm_tags']
            if row['stop_type'] == 'matched':
                matches = stop['atlas_matches']
                assert matches[0]['sloid'] == row['sloid']
                assert {m['sloid'] for m in matches} == osm_neighbors[row['osm_node_id']]
                assert len(matches) == len(osm_neighbors[row['osm_node_id']])
            else:
                assert 'atlas_matches' not in stop

        if row['sloid']:
            resp = client.get(f'/api/stop_popup?stop_id={row["id"]}&view_type=atlas')
            assert resp.status_code == 200
            stop = resp.get_json()['stop']
            assert stop.get('is_osm_node') is not True
            assert 'atlas_matches' not in stop
            assert stop['id'] == row['id']
            assert stop['sloid'] == row['sloid']
            assert stop['stop_type'] == row['stop_type']
            assert stop['atlas_lat'] == pytest.approx(row['atlas_lat'])
            if row['stop_type'] == 'matched':
                matches = stop['osm_matches']
                assert {m['osm_node_id'] for m in matches} == atlas_neighbors[row['sloid']]
                assert len(matches) == len(atlas_neighbors[row['sloid']])
                for m in matches:
                    assert m['osm_tags'] == osm_specs[m['osm_node_id']]['osm_tags']
            else:
                assert 'osm_matches' not in stop

    # P4: Cross-endpoint parity (/api/lookup, /api/stop_by_id, /api/problems, /api/stop_popup)
    for oid, expected_osm in osm_specs.items():
        popup_osm = client.get(f'/api/stop_popup?osm_node_id={oid}&view_type=osm').get_json()['stop']
        lookup_res = client.get(f'/api/lookup?osm={_public_osm_param(oid)}').get_json()['results']
        by_id = client.get(f'/api/stop_by_id?identifier={oid}&identifier_type=osm').get_json()
        assert lookup_res and all(r['osm']['tags'] == expected_osm['osm_tags'] for r in lookup_res)
        if oid in osm_neighbors:
            assert {r['source']['sloid'] for r in lookup_res} == {m['sloid'] for m in popup_osm['atlas_matches']}
        assert (by_id['popup_view_type'], by_id['stop']['osm_node_id'], by_id['stop']['stop_type']) == (
            'osm', popup_osm['osm_node_id'], popup_osm['stop_type'])

    for sloid in atlas_specs:
        popup_atlas = client.get(f'/api/stop_popup?sloid={sloid}&view_type=atlas').get_json()['stop']
        lookup_res = client.get(f'/api/lookup?sloid={sloid}').get_json()['results']
        by_id = client.get(f'/api/stop_by_id?identifier={sloid}&identifier_type=sloid').get_json()
        if sloid in atlas_neighbors:
            assert {_stored_osm_id(r['osm']['id']) for r in lookup_res} == {
                m['osm_node_id'] for m in popup_atlas['osm_matches']}
        assert (by_id['popup_view_type'], by_id['stop']['sloid'], by_id['stop']['stop_type']) == (
            'atlas', popup_atlas['sloid'], popup_atlas['stop_type'])

    problems_rows = client.get('/api/problems?page=1&limit=200').get_json()['problems']
    for prob in problems_rows:
        view = 'osm' if prob.get('osm_node_id') and not prob.get('sloid') else 'atlas'
        popup_row = client.get(f'/api/stop_popup?stop_id={prob["stop_id"]}&view_type={view}').get_json()['stop']
        assert (prob['stop_type'], prob['match_type']) == (popup_row['stop_type'], popup_row['match_type'])
        if prob['problem'] in ('identifier', 'duplicates') and prob.get('osm_node_id'):
            assert prob['osm_tags'] == osm_specs[prob['osm_node_id']]['osm_tags']

    # P3: Insertion-order invariance
    canonical_snap = _snapshot_popups(client, atlas_specs, osm_specs, spec_idx_to_row)
    permuted_rows = _seed_graph(popup_db, atlas_specs, osm_specs, row_specs, problem_specs, perm)
    assert _snapshot_popups(client, atlas_specs, osm_specs, permuted_rows) == canonical_snap


def _count_queries(client, url: str):
    statements = []

    def before_exec(_conn, _cursor, statement, *_args):
        statements.append(statement)

    event.listen(db.engine, 'before_cursor_execute', before_exec)
    try:
        response = client.get(url)
    finally:
        event.remove(db.engine, 'before_cursor_execute', before_exec)
    assert response.status_code == 200
    return len(statements), response.get_json()


def test_problems_endpoint_o1_sql_query_budget(client, popup_db):
    """P6: /api/problems SQL query count stays constant between limit=5 and limit=40 across all 7 types."""
    gtfs_fam = LineFamily(id=1, source='gtfs', source_family_id='91-1-j25', display_route_id='1', ref='1', is_non_gtfs=False)
    osm_fam = LineFamily(id=2, source='osm', source_family_id='osm-1', display_route_id='1', ref='1', is_non_gtfs=False)
    popup_db.add_all([gtfs_fam, osm_fam, Itinerary(id=1, source='gtfs', line_family_id=1, source_itinerary_id='g1'),
                      Itinerary(id=2, source='osm', line_family_id=2, source_itinerary_id='o1')])
    for i in range(40):
        ptype = VISIBLE_PROBLEM_TYPES[i % len(VISIBLE_PROBLEM_TYPES)]
        sloid, oid = f'ch:1:sloid:8509{i:03d}:0:1', str(2000 + i)
        popup_db.add(AtlasStop(sloid=sloid, uic_ref=f'8509{i:03d}', atlas_designation='1'))
        popup_db.add(OsmNode(osm_node_id=oid, osm_name=f'Stop {i}', osm_tags={'ref:sloid': sloid, 'k': str(i)}))
        stop = StopsMatched(sloid=sloid, osm_node_id=oid, stop_type='matched', match_type='sloid_identifier',
                            atlas_lat=47.3, atlas_lon=8.5, osm_lat=47.3002, osm_lon=8.5002, distance_m=30.0)
        popup_db.add(stop)
        popup_db.flush()
        popup_db.add(Problem(stop_id=stop.id, problem_type=ptype, priority=(i % 3) + 1))
        popup_db.add_all([
            StopCall(itinerary_id=1, stop_sequence=i + 1, source_sloid=sloid),
            StopCall(itinerary_id=2, stop_sequence=i + 1, source_node_id=oid),
        ])
    popup_db.commit()

    q5, data5 = _count_queries(client, '/api/problems?page=1&limit=5')
    q40, data40 = _count_queries(client, '/api/problems?page=1&limit=40')
    assert len(data5['problems']) == 5 and len(data40['problems']) == 40
    assert q40 == q5

    q5_r, _ = _count_queries(client, '/api/problems?page=1&limit=5&include_routes=1')
    q40_r, _ = _count_queries(client, '/api/problems?page=1&limit=40&include_routes=1')
    assert q40_r == q5_r


def test_stop_popup_o1_sql_query_budget_across_sibling_counts(client, popup_db):
    """P6: /api/stop_popup SQL query count stays O(1) as sibling count grows from 1 to 4."""
    popup_db.add(AtlasStop(sloid='ch:1:sloid:9001:0:1', uic_ref='8509001', atlas_designation='1'))
    popup_db.add(OsmNode(osm_node_id='9001', osm_name='One', osm_tags={'ref:sloid': 'ch:1:sloid:9001:0:1'}))
    row_1_1 = StopsMatched(sloid='ch:1:sloid:9001:0:1', osm_node_id='9001', stop_type='matched',
                           atlas_lat=47.3, atlas_lon=8.5, osm_lat=47.3001, osm_lon=8.5001, distance_m=5.0)
    popup_db.add(row_1_1)

    # 1 ATLAS : 4 OSM siblings
    popup_db.add(AtlasStop(sloid='ch:1:sloid:9002:0:1', uic_ref='8509002', atlas_designation='1'))
    row_1_4 = None
    for k in range(4):
        oid = str(9010 + k)
        popup_db.add(OsmNode(osm_node_id=oid, osm_name=f'Sib {k}', osm_tags={'k': str(k)}))
        row = StopsMatched(sloid='ch:1:sloid:9002:0:1', osm_node_id=oid, stop_type='matched',
                           atlas_lat=47.31, atlas_lon=8.51, osm_lat=47.3101 + k * 0.0001, osm_lon=8.51, distance_m=5.0)
        popup_db.add(row)
        row_1_4 = row

    # 4 ATLAS : 1 OSM siblings
    popup_db.add(OsmNode(osm_node_id='9020', osm_name='Hub', osm_tags={'k': 'hub'}))
    row_4_1 = None
    for k in range(4):
        sloid = f'ch:1:sloid:9003:0:{k}'
        popup_db.add(AtlasStop(sloid=sloid, uic_ref='8509003', atlas_designation=str(k)))
        row = StopsMatched(sloid=sloid, osm_node_id='9020', stop_type='matched',
                           atlas_lat=47.32 + k * 0.0001, atlas_lon=8.52, osm_lat=47.32, osm_lon=8.52, distance_m=5.0)
        popup_db.add(row)
        row_4_1 = row

    popup_db.flush()
    id_1_1, id_1_4, id_4_1 = row_1_1.id, row_1_4.id, row_4_1.id
    popup_db.commit()

    q_atlas_1, _ = _count_queries(client, f'/api/stop_popup?stop_id={id_1_1}&view_type=atlas')
    q_atlas_4, data_atlas_4 = _count_queries(client, f'/api/stop_popup?stop_id={id_1_4}&view_type=atlas')
    assert len(data_atlas_4['stop']['osm_matches']) == 4
    assert q_atlas_4 == q_atlas_1

    q_osm_1, _ = _count_queries(client, f'/api/stop_popup?stop_id={id_1_1}&view_type=osm')
    q_osm_4, data_osm_4 = _count_queries(client, f'/api/stop_popup?stop_id={id_4_1}&view_type=osm')
    assert len(data_osm_4['stop']['atlas_matches']) == 4
    assert q_osm_4 == q_osm_1
