import json
from types import SimpleNamespace

import pytest

from backend.blueprints import routes as routes_module
from backend.extensions import db
from backend.models import Itinerary, ItineraryBestOverlap, ItineraryMatch, LineFamily, StopCall, StopsMatched
from backend.services.route_comparison import (
    _identity,
    _identity_index,
    _matching_positions,
    _ordered_match_count,
    compare_stop_calls,
    compute_best_overlaps,
    load_best_overlaps,
)


def _call(sequence, identity=None, *, uic=None, variants=None, source_stop_id=None):
    return SimpleNamespace(
        id=sequence, stop_sequence=sequence, source_sloid=identity,
        source_sloid_variants=json.dumps(variants) if variants is not None else None,
        source_stop_id=source_stop_id, source_node_id=f'node-{sequence}',
        uic_ref=uic, stop_label=f'Stop {sequence}', stop_lat=47.0, stop_lon=8.0,
    )


def _compare(atlas, osm, gtfs_direction='0', osm_direction='0'):
    return compare_stop_calls(
        atlas, osm, SimpleNamespace(direction_id=gtfs_direction),
        SimpleNamespace(direction_id=osm_direction),
    )


def test_alignment_preserves_order_gaps_and_every_stop_occurrence():
    atlas = [_call(index, name) for index, name in enumerate(['A', 'B', 'C', 'D'], 1)]
    osm = [_call(index, name) for index, name in enumerate(['A', 'X', 'C', 'D', 'Y'], 1)]
    result = _compare(atlas, osm)

    assert result['matched_stop_count'] == 3
    assert result['stop_ratio'] == 0.6
    assert result['percentage'] == 60
    assert [row['gtfs']['id'] for row in result['rows'] if row['gtfs']] == [1, 2, 3, 4]
    assert [row['osm']['id'] for row in result['rows'] if row['osm']] == [1, 2, 3, 4, 5]
    assert [((row['gtfs'] or {}).get('id'), (row['osm'] or {}).get('id'), row['match_type'])
            for row in result['rows']] == [
        (1, 1, 'resolved_sloid_match'),
        (2, 2, None),
        (3, 3, 'resolved_sloid_match'),
        (4, 4, 'resolved_sloid_match'),
        (None, 5, None),
    ]


@pytest.mark.parametrize(('gtfs_names', 'osm_names', 'expected_rows', 'expected_matched'), [
    # 1:1 interior substitution (e.g. Lugano on S10)
    (['A', 'B', 'C'], ['A', 'X', 'C'],
     [(1, 1, 'resolved_sloid_match'), (2, 2, None), (3, 3, 'resolved_sloid_match')], 2),
    # 2:2 equal substitution hunk
    (['A', 'B1', 'B2', 'C'], ['A', 'X1', 'X2', 'C'],
     [(1, 1, 'resolved_sloid_match'), (2, 2, None), (3, 3, None), (4, 4, 'resolved_sloid_match')], 2),
    # 1:3 asymmetric hunk: pair first stop, keep extra OSM stops one-sided
    (['A', 'B', 'C'], ['A', 'X1', 'X2', 'X3', 'C'],
     [(1, 1, 'resolved_sloid_match'), (2, 2, None), (None, 3, None), (None, 4, None),
      (3, 5, 'resolved_sloid_match')], 2),
    # 3:1 asymmetric hunk: pair first stop, keep extra GTFS stops one-sided
    (['A', 'B1', 'B2', 'B3', 'C'], ['A', 'X', 'C'],
     [(1, 1, 'resolved_sloid_match'), (2, 2, None), (3, None, None), (4, None, None),
      (5, 3, 'resolved_sloid_match')], 2),
    # Boundary substitutions at start and end
    (['B', 'C', 'D'], ['X', 'C', 'Y'],
     [(1, 1, None), (2, 2, 'resolved_sloid_match'), (3, 3, None)], 1),
    # Pure GTFS-only (N:0) and pure OSM-only (0:N) gaps stay one-sided
    (['A', 'B1', 'B2', 'C'], ['A', 'C'],
     [(1, 1, 'resolved_sloid_match'), (2, None, None), (3, None, None), (4, 2, 'resolved_sloid_match')], 2),
    (['A', 'C'], ['A', 'X1', 'X2', 'C'],
     [(1, 1, 'resolved_sloid_match'), (None, 2, None), (None, 3, None), (2, 4, 'resolved_sloid_match')], 2),
    # 0% overlap zips side by side without changing score
    (['A', 'B'], ['X', 'Y', 'Z'],
     [(1, 1, None), (2, 2, None), (None, 3, None)], 0),
])
def test_alignment_pairs_opposing_gap_hunks_and_keeps_one_sided_tails(
    gtfs_names, osm_names, expected_rows, expected_matched,
):
    gtfs = [_call(index, name) for index, name in enumerate(gtfs_names, 1)]
    osm = [_call(index, name) for index, name in enumerate(osm_names, 1)]
    result = _compare(gtfs, osm)

    assert result['matched_stop_count'] == expected_matched
    assert [row['gtfs']['id'] for row in result['rows'] if row['gtfs']] == list(range(1, len(gtfs) + 1))
    assert [row['osm']['id'] for row in result['rows'] if row['osm']] == list(range(1, len(osm) + 1))
    assert [((row['gtfs'] or {}).get('id'), (row['osm'] or {}).get('id'), row['match_type'])
            for row in result['rows']] == expected_rows


def test_alignment_numbers_stops_by_position_not_raw_sequence():
    atlas = [_call(sequence, name) for sequence, name in [(1, 'A'), (2, 'B')]]
    osm = [_call(sequence, name) for sequence, name in [(0, 'A'), (4, 'X'), (6, 'B')]]
    rows = _compare(atlas, osm)['rows']
    assert [(row['gtfs'] or {}).get('position') for row in rows] == [1, None, 2]
    assert [row['osm']['position'] for row in rows] == [1, 2, 3]
    assert [row['osm']['stop_sequence'] for row in rows] == [0, 4, 6]


def test_reversed_order_does_not_count_every_shared_stop():
    result = _compare([_call(1, 'A'), _call(2, 'B'), _call(3, 'C')],
                      [_call(1, 'C'), _call(2, 'B'), _call(3, 'A')])
    assert result['matched_stop_count'] == 1
    assert result['percentage'] == 33.3


def test_repeated_visits_are_matched_one_to_one_in_order():
    result = _compare([_call(1, 'A'), _call(2, 'B'), _call(3, 'A')],
                      [_call(1, 'A'), _call(2, 'A')])
    assert result['matched_stop_count'] == 2
    assert [row['gtfs']['id'] for row in result['rows'] if row['match_type']] == [1, 3]
    assert result['percentage'] == 66.7


@pytest.mark.parametrize(('gtfs', 'osm', 'expected_type'), [
    (_call(1, 'A', uic='1'), _call(1, 'B', uic='1'), 'same_station'),
    (_call(1, 'A', uic='1'), _call(1, 'B', uic='2'), None),
    (_call(1, 'A', uic='1', variants=['B']), _call(1, 'B', uic='2'), 'resolved_sloid_match'),
    (_call(1, 'A', uic='1'), _call(1, uic='1'), 'uic_match'),
    (_call(1, uic='1'), _call(1, 'B', uic='1'), 'uic_match'),
    (_call(1, uic='1'), _call(1, uic='1'), 'uic_match'),
    (_call(1, source_stop_id='opaque'), _call(1, source_stop_id='opaque'), None),
    (_call(1), _call(1), None),
])
def test_the_same_platform_or_the_same_station_matches(gtfs, osm, expected_type):
    result = _compare([gtfs], [osm])
    assert result['matched_stop_count'] == int(expected_type is not None)
    assert [row['match_type'] for row in result['rows'] if row['match_type']] == (
        [expected_type] if expected_type else []
    )


def test_opaque_source_id_is_displayed_without_becoming_match_identity():
    call = _call(1, source_stop_id='feed:stop/opaque')
    call.canonical_stop_key = 'feed:stop/opaque'
    result = _compare([call], [_call(1, 'feed:stop/opaque')])
    assert result['matched_stop_count'] == 0
    atlas_stop = next(row['gtfs'] for row in result['rows'] if row['gtfs'])
    assert atlas_stop['stop_ids'] == ['feed:stop/opaque']


@pytest.mark.parametrize('variants', ['not-json', '"A"', '{"A": true}'])
def test_invalid_variants_do_not_establish_resolved_identity(variants):
    call = _call(1, uic='station')
    call.source_sloid_variants = variants
    result = _compare([call], [_call(1, 'B', uic='station')])
    assert result['rows'][0]['match_type'] == 'uic_match'


@pytest.mark.parametrize(('gtfs_direction', 'osm_direction', 'status'), [
    ('0', '0', 'match'), ('0', '1', 'conflict'), (None, '0', 'unknown'), (' ', None, 'unknown'),
])
def test_direction_status_does_not_hide_stop_agreement(gtfs_direction, osm_direction, status):
    result = _compare([_call(1, 'A')], [_call(1, 'A')], gtfs_direction, osm_direction)
    assert result['direction_status'] == status
    assert result['percentage'] == 100


def test_same_station_at_another_platform_counts_and_is_marked():
    # Zürich Selnau: the OSM relation ends at platform 1, the ATLAS variant at platform 2.
    atlas = [_call(1, 'A', uic='1'), _call(2, 'X', uic='5'), _call(3, 'P2', uic='9')]
    osm = [_call(1, 'A', uic='1'), _call(2, 'P1', uic='9')]
    result = _compare(atlas, osm)

    assert result['matched_stop_count'] == 2
    assert result['percentage'] == 66.7
    assert [((row['gtfs'] or {}).get('id'), (row['osm'] or {}).get('id'), row['match_type'],
             row.get('same_station', False)) for row in result['rows']] == [
        (1, 1, 'resolved_sloid_match', False), (2, None, None, False), (3, 2, 'same_station', True),
    ]


def test_a_station_at_another_platform_never_crosses_a_shared_stop():
    result = _compare([_call(1, 'P2', uic='9'), _call(2, 'A', uic='1')],
                      [_call(1, 'A', uic='1'), _call(2, 'P1', uic='9')])
    assert result['matched_stop_count'] == 1


def test_empty_sequences_and_single_selection_have_no_misleading_percentage():
    assert _compare([], [])['percentage'] is None
    assert _compare([], [_call(1, 'A')])['percentage'] == 0
    result = compare_stop_calls([_call(1, 'A')], [], SimpleNamespace(direction_id='0'))
    assert result['percentage'] is None
    assert result['stop_ratio'] is None
    assert result['gtfs_stop_count'] == 1
    assert result['osm_stop_count'] == 0
    assert result['rows'][0]['osm'] is None


@pytest.fixture
def comparison_db(app, monkeypatch, sqlite_tables):
    sqlite_tables(LineFamily, Itinerary, StopCall, ItineraryMatch, ItineraryBestOverlap, StopsMatched)
    with app.app_context():
        db.session.add_all([
            LineFamily(id=1, source='gtfs', source_family_id='gtfs-north', display_route_id='A',
                       public_name='North line', operator='Metro North'),
            LineFamily(id=2, source='osm', source_family_id='osm-north', display_route_id='A',
                       public_name='OSM North', operator='Metro North', ref='S1'),
            LineFamily(id=3, source='gtfs', source_family_id='gtfs-south', display_route_id='Z',
                       public_name='South line'),
            LineFamily(id=4, source='osm', source_family_id='osm-south', display_route_id='Z',
                       public_name='OSM South'),
            LineFamily(id=5, source='osm', source_family_id='non-gtfs', display_route_id='B',
                       is_non_gtfs=True),
        ])
        for source, offset, family_id in [('gtfs', 100, 1), ('osm', 200, 2)]:
            for index in range(1, 5):
                db.session.add(Itinerary(
                    id=offset + index, source=source, line_family_id=family_id if index < 4 else family_id + 2,
                    source_itinerary_id=f'{source}-{index}', display_name=f'Variant {index}', direction_id='0',
                ))
        db.session.add(Itinerary(id=299, source='osm', line_family_id=5, source_itinerary_id='excluded'))
        db.session.add(ItineraryMatch(id=1, gtfs_itinerary_id=101, osm_itinerary_id=201))
        for itinerary_id, identities in [(101, ['A']), (201, ['A']), (102, ['A', 'B', 'C']),
                                         (202, ['A', 'C'])]:
            for sequence, identity in enumerate(identities, 1):
                db.session.add(StopCall(
                    itinerary_id=itinerary_id, stop_sequence=sequence, source_sloid=identity,
                    source_node_id=str(sequence) if itinerary_id > 200 else None,
                    stop_label=f'Stop {identity}', stop_lat=47.0, stop_lon=8.0,
                ))
        db.session.add_all([
            StopsMatched(id=1, sloid='A', osm_node_id='1', stop_type='matched',
                         atlas_lat=47.0, atlas_lon=8.0, osm_lat=47.001, osm_lon=8.001),
            StopsMatched(id=2, sloid='B', stop_type='atlas_unmatched'),
        ])
        db.session.commit()
    return app.test_client()


def test_api_compares_arbitrary_unmatched_pair(comparison_db):
    response = comparison_db.get('/api/routes/comparison?gtfs_itinerary_id=102&osm_itinerary_id=202')
    assert response.status_code == 200
    result = response.json
    assert result['gtfs'] == {
        'id': 102, 'family_id': 1, 'route_name': 'North line', 'route_id': 'A',
        'display_name': 'Variant 2', 'direction_id': '0', 'source_itinerary_id': 'gtfs-2',
        'is_matched': False, 'matched_with': [],
    }
    assert result['osm']['id'] == 202
    assert result['osm']['source_itinerary_id'] == 'osm-2'
    assert result['matched_stop_count'] == 2
    assert result['gtfs_stop_count'] == 3
    assert result['osm_stop_count'] == 2
    assert result['percentage'] == 66.7
    assert result['is_saved_match'] is False
    assert result['rows'][1]['osm'] is None
    # Each stop keeps its stop-matching status, whatever the comparison says.
    assert [(row['gtfs'] and row['gtfs']['stop_type'], row['osm'] and row['osm']['stop_type'])
            for row in result['rows']] == [
        ('matched', 'matched'), ('atlas_unmatched', None), ('atlas_unmatched', 'osm_unmatched'),
    ]
    # And the stops it is matched to, wherever they are, for the map's match lines.
    first = result['rows'][0]
    assert first['gtfs']['partners'] == [{'stop_id': '1', 'lat': 47.001, 'lon': 8.001}]
    assert first['osm']['partners'] == [{'stop_id': 'A', 'lat': 47.0, 'lon': 8.0}]
    assert result['rows'][1]['gtfs']['partners'] == []


def test_api_attaches_stop_matches_to_both_sides_of_paired_different_stops(comparison_db):
    with comparison_db.application.app_context():
        # Itinerary 103 serves A -> B -> C; itinerary 203 serves A -> X -> C (paired B vs X).
        for itinerary_id, stops in [(103, [('A', None), ('B', None), ('C', None)]),
                                    (203, [('A', '1'), ('X', '9'), ('C', '3')])]:
            for seq, (sloid, node_id) in enumerate(stops, 1):
                db.session.add(StopCall(
                    itinerary_id=itinerary_id, stop_sequence=seq, source_sloid=sloid,
                    source_node_id=node_id, stop_label=f'Stop {sloid}', stop_lat=47.0, stop_lon=8.0,
                ))
        db.session.add(StopsMatched(id=3, sloid='X', osm_node_id='9', stop_type='matched',
                                    atlas_lat=47.002, atlas_lon=8.002, osm_lat=47.003, osm_lon=8.003))
        db.session.commit()

    result = comparison_db.get('/api/routes/comparison?gtfs_itinerary_id=103&osm_itinerary_id=203').json
    assert result['matched_stop_count'] == 2
    assert len(result['rows']) == 3
    paired_diff = result['rows'][1]
    assert paired_diff['match_type'] is None
    assert paired_diff['gtfs']['source_id'] == 'B'
    assert paired_diff['gtfs']['stop_type'] == 'atlas_unmatched'
    assert paired_diff['osm']['source_id'] == '9'
    assert paired_diff['osm']['stop_type'] == 'matched'
    assert paired_diff['osm']['partners'] == [{'stop_id': 'X', 'lat': 47.002, 'lon': 8.002}]


def test_api_distinguishes_saved_match_from_preview_and_supports_one_side(comparison_db):
    saved = comparison_db.get('/api/routes/comparison?gtfs_itinerary_id=101&osm_itinerary_id=201').json
    preview = comparison_db.get('/api/routes/comparison?gtfs_itinerary_id=101&osm_itinerary_id=202').json
    one_side = comparison_db.get('/api/routes/comparison?osm_itinerary_id=202').json
    assert saved['is_saved_match'] is True
    assert saved['gtfs']['is_matched'] is True
    assert preview['is_saved_match'] is False
    assert preview['gtfs']['is_matched'] is True
    assert one_side['gtfs'] is None
    assert one_side['percentage'] is None
    assert len(one_side['rows']) == 2
    assert all(row['gtfs'] is None for row in one_side['rows'])


def test_matched_variants_name_every_saved_counterpart(comparison_db):
    with comparison_db.application.app_context():
        db.session.add(ItineraryMatch(id=2, gtfs_itinerary_id=103, osm_itinerary_id=201))
        db.session.commit()
    preview = comparison_db.get('/api/routes/comparison?gtfs_itinerary_id=102&osm_itinerary_id=201').json
    assert preview['gtfs']['matched_with'] == []
    first, second = preview['osm']['matched_with']
    assert first == {
        'id': 101, 'family_id': 1, 'route_name': 'North line', 'route_id': 'A',
        'display_name': 'Variant 1', 'direction_id': '0', 'source_itinerary_id': 'gtfs-1',
        'is_matched': True, 'label': 'A · North line · Variant 1 · Direction 0',
    }
    assert second['id'] == 103

    ranked = comparison_db.get('/api/routes/comparison/options?source=osm&fixed_itinerary_id=102').json
    by_id = {item['id']: item for item in ranked['items']}
    assert [counterpart['id'] for counterpart in by_id[201]['matched_with']] == [101, 103]
    assert by_id[202]['matched_with'] == []
    listed = comparison_db.get('/api/routes/comparison/options?source=gtfs&unmatched=0').json
    assert [[counterpart['id'] for counterpart in item['matched_with']] for item in listed['items']] == [
        [201], [], [201], [],
    ]


def test_options_filter_by_itinerary_and_page_in_sql(comparison_db):
    first = comparison_db.get('/api/routes/comparison/options?source=gtfs&per_page=2').json
    second = comparison_db.get('/api/routes/comparison/options?source=gtfs&per_page=2&page=2').json
    assert [item['id'] for item in first['items']] == [102, 103]
    assert [item['id'] for item in second['items']] == [104]
    assert (first['page'], first['pages'], first['total']) == (1, 2, 3)
    osm = comparison_db.get('/api/routes/comparison/options?source=osm&unmatched=0').json
    assert [item['id'] for item in osm['items']] == [201, 202, 203, 204]
    assert osm['items'][0]['is_matched'] is True


def test_options_anchor_positions_page_but_does_not_override_search(comparison_db):
    anchored = comparison_db.get('/api/routes/comparison/options?source=gtfs&per_page=1&anchor_id=104').json
    assert anchored['page'] == 3
    assert anchored['items'][0]['id'] == 104
    searched = comparison_db.get(
        '/api/routes/comparison/options?source=gtfs&per_page=1&anchor_id=104&q=North',
    ).json
    assert searched['page'] == 1
    assert searched['items'][0]['id'] == 102


@pytest.mark.parametrize(('source', 'search', 'expected_ids'), [
    ('gtfs', 'gtfs-south', [104]), ('osm', 'S1', [202, 203]),
    ('gtfs', 'metro north', [102, 103]), ('gtfs', 'Variant 3', [103]),
    ('osm', 'osm-4', [204]), ('osm', '%', []),
])
def test_options_search_source_family_ref_operator_and_variant(comparison_db, source, search, expected_ids):
    result = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': source, 'q': search,
    }).json
    assert [item['id'] for item in result['items']] == expected_ids


@pytest.mark.parametrize('query', ['', 'gtfs_itinerary_id=0', 'osm_itinerary_id=nope',
                                  'gtfs_itinerary_id=-1', 'osm_itinerary_id=999999999999999999999'])
def test_comparison_rejects_invalid_ids(comparison_db, query):
    assert comparison_db.get(f'/api/routes/comparison?{query}').status_code == 400


@pytest.mark.parametrize('query', ['gtfs_itinerary_id=201', 'osm_itinerary_id=101',
                                  'osm_itinerary_id=9999', 'osm_itinerary_id=299'])
def test_comparison_rejects_wrong_source_missing_or_excluded_itinerary(comparison_db, query):
    assert comparison_db.get(f'/api/routes/comparison?{query}').status_code == 404


@pytest.mark.parametrize('query', ['', 'source=bad', 'source=gtfs&page=0', 'source=gtfs&page=bad',
                                  'source=gtfs&per_page=101', 'source=gtfs&unmatched=yes',
                                  'source=gtfs&anchor_id=-1', 'source=gtfs&q=' + 'x' * 256])
def test_options_reject_invalid_query(comparison_db, query):
    assert comparison_db.get(f'/api/routes/comparison/options?{query}').status_code == 400


def test_comparison_database_timeout_returns_controlled_retry_response(client, monkeypatch):
    class LockTimeout(Exception):
        sqlstate = '55P03'

    def fail(*_args, **_kwargs):
        raise LockTimeout()

    monkeypatch.setattr(routes_module, 'list_comparison_options', fail)
    response = client.get('/api/routes/comparison/options?source=gtfs')
    assert response.status_code == 503
    assert response.headers['Retry-After'] == '30'


def _add_candidate(client, itinerary_id, identities, *, name=None, direction='0', variants=None, uics=None):
    with client.application.app_context():
        db.session.add(Itinerary(
            id=itinerary_id, source='osm', line_family_id=4, source_itinerary_id=f'osm-{itinerary_id}',
            display_name=name or f'Variant {itinerary_id}', direction_id=direction,
        ))
        for sequence, identity in enumerate(identities, 1):
            db.session.add(StopCall(
                itinerary_id=itinerary_id, stop_sequence=sequence, source_sloid=identity,
                source_sloid_variants=json.dumps(variants[sequence - 1]) if variants else None,
                uic_ref=uics[sequence - 1] if uics else None,
            ))
        db.session.commit()


def test_ranked_options_include_saved_candidates_and_allow_unmatched_filter(comparison_db):
    all_candidates = comparison_db.get(
        '/api/routes/comparison/options?source=osm&fixed_itinerary_id=101',
    ).json
    assert all_candidates['total'] == 4
    assert 'best' not in all_candidates
    assert all_candidates['items'][0]['id'] == 201
    assert all_candidates['items'][0]['percentage'] == 100
    assert all_candidates['items'][0]['is_matched'] is True
    unmatched = comparison_db.get(
        '/api/routes/comparison/options?source=osm&fixed_itinerary_id=101&unmatched=1',
    ).json
    assert unmatched['total'] == 3
    assert unmatched['items'][0]['id'] == 202
    assert unmatched['items'][0]['percentage'] == 50


def test_ranked_options_find_highest_overlap_beyond_first_alphabetical_page(comparison_db):
    for candidate_id in range(300, 335):
        _add_candidate(comparison_db, candidate_id, ['unrelated'], name=f'A candidate {candidate_id}')
    _add_candidate(comparison_db, 399, ['A', 'B', 'C'], name='ZZZ best', direction='1')

    result = comparison_db.get(
        '/api/routes/comparison/options?source=osm&fixed_itinerary_id=102&per_page=2',
    ).json
    assert result['total'] == 40
    assert [item['id'] for item in result['items']] == [399, 202]
    assert result['items'][0]['percentage'] == 100
    assert result['items'][0]['direction_id'] == '1'
    next_page = comparison_db.get(
        '/api/routes/comparison/options?source=osm&fixed_itinerary_id=102&per_page=2&page=2',
    ).json
    assert [item['id'] for item in next_page['items']] == [201, 203]


def test_shared_only_lists_and_counts_only_candidates_sharing_a_stop(comparison_db):
    for candidate_id in range(300, 335):
        _add_candidate(comparison_db, candidate_id, ['unrelated'], name=f'A candidate {candidate_id}')
    _add_candidate(comparison_db, 399, ['A', 'B', 'C'], name='ZZZ best')

    first = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102, 'shared_only': 1, 'per_page': 2,
    }).json
    assert (first['total'], first['pages'], first['page']) == (3, 2, 1)
    assert [item['id'] for item in first['items']] == [399, 202]
    second = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102, 'shared_only': 1, 'per_page': 2, 'page': 9,
    }).json
    assert second['page'] == 2
    assert [(item['id'], item['matched_stop_count']) for item in second['items']] == [(201, 1)]
    searched = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102, 'shared_only': 1, 'q': 'candidate',
    }).json
    assert searched == {'items': [], 'page': 1, 'pages': 0, 'total': 0}
    anchored = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102, 'shared_only': 1, 'per_page': 1, 'anchor_id': 201,
    }).json
    assert (anchored['page'], anchored['items'][0]['id']) == (3, 201)


def test_ranked_search_ranks_only_matching_candidates_and_reports_empty_result(comparison_db):
    _add_candidate(comparison_db, 399, ['A', 'B', 'C'], name='Best express')
    for query, expected in (('Variant 2', [202]), ('express', [399]), ('no results anywhere', [])):
        response = comparison_db.get('/api/routes/comparison/options', query_string={
            'source': 'osm', 'fixed_itinerary_id': 102, 'q': query,
        }).json
        assert [item['id'] for item in response['items']] == expected
        assert response['total'] == len(expected)


def test_ranking_prioritizes_ratio_then_matched_count_then_stable_id(comparison_db):
    _add_candidate(comparison_db, 210, ['A', 'B', 'C', 'X'])
    _add_candidate(comparison_db, 211, ['A', 'B', 'X', 'X', 'X', 'X'])
    _add_candidate(comparison_db, 212, ['A', 'X', 'X'])
    result = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102,
    }).json
    assert [item['id'] for item in result['items']] == [210, 202, 211, 201, 212, 203, 204]
    assert result['items'][0]['stop_ratio'] == 0.75
    assert result['items'][2]['matched_stop_count'] == 2
    assert result['items'][3]['matched_stop_count'] == 1


def test_ranked_anchor_locates_candidate_after_scoring(comparison_db):
    result = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102, 'per_page': 1, 'anchor_id': 201,
    }).json
    assert result['page'] == 2
    assert result['items'][0]['id'] == 201


def test_ranking_variants_and_uic_follow_comparison_identity_rules(comparison_db):
    with comparison_db.application.app_context():
        for call in db.session.query(StopCall).filter(StopCall.itinerary_id == 102):
            call.uic_ref = str(call.stop_sequence)
        db.session.commit()
    _add_candidate(comparison_db, 210, ['X', 'Y', 'Z'], uics=['1', '2', '3'])
    _add_candidate(comparison_db, 211, [None, None, None], uics=['1', '2', '3'])
    _add_candidate(comparison_db, 212, ['X', 'Y', 'Z'], variants=[['A'], ['B'], ['C']])
    result = comparison_db.get('/api/routes/comparison/options', query_string={
        'source': 'osm', 'fixed_itinerary_id': 102,
    }).json
    scores = {item['id']: item['percentage'] for item in result['items']}
    # 210 calls at other platforms of the same stations, which still serve them.
    assert scores == {210: 100, 211: 100, 212: 100, **{key: value for key, value in scores.items() if key < 210}}
    assert result['items'][0]['id'] == 210
    for item in result['items']:
        comparison = comparison_db.get('/api/routes/comparison', query_string={
            'gtfs_itinerary_id': 102, 'osm_itinerary_id': item['id'],
        }).json
        assert item['stop_ratio'] == comparison['stop_ratio']
        assert item['matched_stop_count'] == comparison['matched_stop_count']


def test_sparse_lcs_matches_alignment_on_repetitions_conflicts_and_variants():
    import random

    randomizer = random.Random(8321)
    for _ in range(100):
        sequences = []
        for _side in range(2):
            sequences.append([
                _call(index, randomizer.choice(['A', 'B', 'C', None]),
                      uic=randomizer.choice(['1', '2', None]),
                      variants=randomizer.choice([None, ['B', 'C']]))
                for index in range(randomizer.randrange(10))
            ])
        atlas, osm = sequences
        index = _identity_index([_identity(call) for call in osm])
        score = _ordered_match_count([_matching_positions(_identity(call), index) for call in atlas])
        assert score == _compare(atlas, osm)['matched_stop_count']


def test_ranked_empty_calls_and_no_candidates_have_explicit_empty_scores(comparison_db):
    with comparison_db.application.app_context():
        db.session.query(StopCall).delete()
        db.session.commit()
    result = comparison_db.get('/api/routes/comparison/options?source=osm&fixed_itinerary_id=102').json
    assert result['items'][0]['id'] == 201
    assert result['items'][0]['percentage'] is None
    assert result['items'][0]['matched_stop_count'] == 0
    with comparison_db.application.app_context():
        db.session.query(Itinerary).filter(Itinerary.source == 'osm').delete()
        db.session.commit()
    result = comparison_db.get('/api/routes/comparison/options?source=osm&fixed_itinerary_id=102').json
    assert result['items'] == []
    assert result['total'] == 0


@pytest.mark.parametrize(('query', 'status'), [
    ('source=osm&fixed_itinerary_id=201', 400),
    ('source=osm&shared_only=1', 400),
    ('source=osm&fixed_itinerary_id=102&shared_only=yes', 400),
    ('source=osm&fixed_itinerary_id=0', 400),
    ('source=osm&fixed_itinerary_id=nope', 400),
    ('source=osm&fixed_itinerary_id=99999', 404),
    ('source=gtfs&fixed_itinerary_id=299', 404),
])
def test_ranked_fixed_selection_validation(comparison_db, query, status):
    assert comparison_db.get(f'/api/routes/comparison/options?{query}').status_code == status




def _payload_rows(app):
    """Read the fixture back in the shape of the importer's payload rows."""
    with app.app_context():
        families = [{'id': row.id, 'source': row.source, 'is_non_gtfs': row.is_non_gtfs}
                    for row in db.session.query(LineFamily)]
        itineraries = [{'id': row.id, 'source': row.source, 'line_family_id': row.line_family_id}
                       for row in db.session.query(Itinerary)]
        calls = [{'id': row.id, 'itinerary_id': row.itinerary_id, 'stop_sequence': row.stop_sequence,
                  'source_sloid': row.source_sloid, 'source_sloid_variants': row.source_sloid_variants,
                  'uic_ref': row.uic_ref} for row in db.session.query(StopCall)]
    return families, itineraries, calls


def _store_best_overlaps(client):
    rows = compute_best_overlaps(*_payload_rows(client.application))
    with client.application.app_context():
        db.session.query(ItineraryBestOverlap).delete()
        db.session.add_all([ItineraryBestOverlap(**row) for row in rows])
        db.session.commit()
    return {row['itinerary_id']: row for row in rows}


def test_stored_best_overlap_equals_top_live_ranked_candidate(comparison_db):
    _add_candidate(comparison_db, 210, ['A', 'B', 'C', 'X'])
    _add_candidate(comparison_db, 211, ['A', 'B', 'X', 'X', 'X', 'X'])
    _add_candidate(comparison_db, 212, ['C', 'B', 'A'])
    stored = _store_best_overlaps(comparison_db)

    assert stored[102]['best_itinerary_id'] == 210
    assert stored[212]['best_itinerary_id'] == 101
    for fixed_id, source in [(101, 'osm'), (102, 'osm'), (103, 'osm'), (104, 'osm'),
                             (201, 'gtfs'), (202, 'gtfs'), (210, 'gtfs'), (212, 'gtfs')]:
        top = comparison_db.get('/api/routes/comparison/options', query_string={
            'source': source, 'fixed_itinerary_id': fixed_id,
        }).json['items'][0]
        if top['matched_stop_count']:
            assert (stored[fixed_id]['best_itinerary_id'], stored[fixed_id]['matched_stop_count'],
                    stored[fixed_id]['stop_ratio']) == (top['id'], top['matched_stop_count'], top['stop_ratio'])
        else:
            assert stored[fixed_id] == {'itinerary_id': fixed_id, 'best_itinerary_id': None,
                                        'matched_stop_count': 0, 'stop_ratio': None}
    assert 299 not in stored


def test_best_overlap_search_equals_brute_force_alignment_of_every_pair():
    import random

    randomizer = random.Random(4127)
    families = [{'id': 1, 'source': 'gtfs'}, {'id': 2, 'source': 'osm'},
                {'id': 3, 'source': 'osm', 'is_non_gtfs': True}]
    for _ in range(40):
        itineraries, rows, sequences = [], [], {}
        for itinerary_id in range(1, 13):
            family_id = 1 if itinerary_id <= 5 else 2 if itinerary_id <= 11 else 3
            itineraries.append({'id': itinerary_id, 'source': families[family_id - 1]['source'],
                                'line_family_id': family_id})
            sequences[itinerary_id] = [
                _call(sequence, randomizer.choice(['A', 'B', 'C', 'D', None]),
                      uic=randomizer.choice(['1', '2', None]), variants=randomizer.choice([None, ['B', 'C']]))
                for sequence in range(1, randomizer.randrange(8) + 1)
            ]
            rows.extend({'id': itinerary_id * 100 + call.stop_sequence, 'itinerary_id': itinerary_id,
                         'stop_sequence': call.stop_sequence, 'source_sloid': call.source_sloid,
                         'source_sloid_variants': call.source_sloid_variants, 'uic_ref': call.uic_ref}
                        for call in sequences[itinerary_id])
        randomizer.shuffle(rows)

        expected = []
        for fixed_id in range(1, 12):
            fixed_is_atlas = fixed_id <= 5
            best = None
            for candidate_id in (range(6, 12) if fixed_is_atlas else range(1, 6)):
                gtfs_id, osm_id = (fixed_id, candidate_id) if fixed_is_atlas else (candidate_id, fixed_id)
                matched = _compare(sequences[gtfs_id], sequences[osm_id])['matched_stop_count']
                longer = max(len(sequences[fixed_id]), len(sequences[candidate_id]))
                if matched and (best is None or (matched / longer, matched, -candidate_id) > best):
                    best = (matched / longer, matched, -candidate_id)
            expected.append({'itinerary_id': fixed_id, 'best_itinerary_id': -best[2] if best else None,
                             'matched_stop_count': best[1] if best else 0,
                             'stop_ratio': best[0] if best else None})
        assert compute_best_overlaps(families, itineraries, rows) == expected


def test_best_overlap_accepts_decoded_variants_and_requires_a_same_source_gtfs_family():
    families = [{'id': 1, 'source': 'gtfs'}, {'id': 2, 'source': 'osm'},
                {'id': 3, 'source': 'osm', 'is_non_gtfs': True}]
    itineraries = [{'id': 1, 'source': 'gtfs', 'line_family_id': 1},
                   {'id': 2, 'source': 'osm', 'line_family_id': 2},
                   {'id': 3, 'source': 'osm', 'line_family_id': 3},
                   {'id': 4, 'source': 'osm', 'line_family_id': 1}]
    calls = [{'itinerary_id': 1, 'stop_sequence': 1, 'source_sloid': 'X', 'source_sloid_variants': ['A']}]
    calls += [{'itinerary_id': itinerary_id, 'stop_sequence': 1, 'source_sloid': 'A'} for itinerary_id in (2, 3, 4)]

    assert compute_best_overlaps(families, itineraries, calls) == [
        {'itinerary_id': 1, 'best_itinerary_id': 2, 'matched_stop_count': 1, 'stop_ratio': 1.0},
        {'itinerary_id': 2, 'best_itinerary_id': 1, 'matched_stop_count': 1, 'stop_ratio': 1.0},
    ]


def test_load_best_overlaps_labels_candidate_and_distinguishes_missing_rows(comparison_db):
    _store_best_overlaps(comparison_db)
    with comparison_db.application.app_context():
        db.session.query(ItineraryBestOverlap).filter(ItineraryBestOverlap.itinerary_id == 104).delete()
        db.session.commit()
        overlaps = load_best_overlaps({102, 103, 104})
        assert load_best_overlaps(set()) == {}

    assert overlaps == {
        102: {'candidate_id': 202, 'percentage': 66.7, 'matched_stop_count': 2,
              'candidate_label': 'A · OSM North · Variant 2 · Direction 0'},
        103: {'candidate_id': None, 'percentage': None, 'matched_stop_count': 0, 'candidate_label': None},
    }
