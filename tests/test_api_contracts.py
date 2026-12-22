"""Contract tests validating live Flask /api/* JSON against quality/api_schemas/*.schema.json.

Single-Source Schema Triangle:
  quality/api_schemas/*.schema.json
    -> pytest validates live Flask responses here
    -> scripts/generate_api_types.mjs emits frontend/types/api.d.ts
    -> tsc checks every TypeScript caller against api.d.ts
"""
import json
import os
from pathlib import Path

from jsonschema import Draft202012Validator
import pytest
from referencing import Registry, Resource

from backend.app import create_app
from backend.blueprints import quality as quality_bp_module
from backend.extensions import db
from backend.models import (
    AtlasOperator,
    AtlasStop,
    DatasetPublication,
    GtfsStopIdentityResolution,
    GtfsStopRaw,
    Itinerary,
    ItineraryMatch,
    LineFamily,
    LineFamilyMatch,
    OsmNode,
    OsmRouteRelation,
    OsmStop,
    OsmStopMember,
    Problem,
    StopCall,
    StopsMatched,
)
from backend.services import async_export, quality_report
from tests.test_quality_report import SHA, _evidence

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = ROOT / 'quality' / 'api_schemas'


def _schema_registry():
    resources = []
    for path in sorted(SCHEMA_DIR.glob('*.schema.json')):
        content = json.loads(path.read_text(encoding='utf-8'))
        resources.append((path.name, Resource.from_contents(content)))
    return Registry().with_resources(resources)


def _validate(payload, schema_file: str, def_name: str | None = None):
    schema = json.loads((SCHEMA_DIR / schema_file).read_text(encoding='utf-8'))
    target = {'$ref': f'{schema_file}#/$defs/{def_name}'} if def_name else schema
    validator = Draft202012Validator(target, registry=_schema_registry())
    errors = sorted(validator.iter_errors(payload), key=lambda err: list(err.path))
    assert not errors, '; '.join(f'{list(e.path)}: {e.message}' for e in errors)


def test_quality_api_contract_unavailable_and_available(client, tmp_path, monkeypatch):
    monkeypatch.setattr(quality_bp_module, '_repo_root', lambda: str(tmp_path))
    monkeypatch.setenv('APP_REVISION', SHA)

    resp_unavail = client.get('/api/quality')
    assert resp_unavail.status_code == 200
    _validate(resp_unavail.get_json(), 'quality.schema.json')

    monkeypatch.setattr(quality_report, 'download', lambda revision: json.dumps(_evidence()).encode())
    resp_avail = client.get('/api/quality')
    assert resp_avail.status_code == 200
    _validate(resp_avail.get_json(), 'quality.schema.json')


def test_pipeline_status_api_contract(client):
    resp = client.get('/api/system/pipeline_status')
    assert resp.status_code == 200
    _validate(resp.get_json(), 'pipeline_status.schema.json')


def test_stops_search_stats_and_operators_contracts(client, sqlite_tables):
    session = sqlite_tables(
        AtlasOperator,
        AtlasStop,
        OsmNode,
        OsmStop,
        OsmStopMember,
        OsmRouteRelation,
        StopsMatched,
        Problem,
        DatasetPublication,
        LineFamily,
        LineFamilyMatch,
        Itinerary,
        ItineraryMatch,
        StopCall,
    )
    session.add(AtlasOperator(atlas_business_org_abbr='SBB', atlas_business_org_name='SBB', sboid='ch:1:sboid:1'))
    session.add(AtlasStop(
        sloid='ch:1:sloid:8503000:1',
        uic_ref='8503000',
        atlas_designation='1',
        atlas_designation_official='Zürich HB',
        atlas_business_org_abbr='SBB',
    ))
    session.add(OsmNode(
        osm_node_id='1001',
        osm_name='Zürich HB',
        osm_uic_ref='8503000',
        osm_local_ref='1',
        osm_operator='SBB',
        osm_operator_wikidata='Q83835',
        osm_node_type='platform',
        osm_tags={'public_transport': 'platform', 'name': 'Zürich HB'},
    ))
    session.add(OsmRouteRelation(relation_id='9001', operator='SBB'))
    session.add(StopsMatched(
        id=1,
        sloid='ch:1:sloid:8503000:1',
        osm_node_id='1001',
        stop_type='matched',
        match_type='uic_reference_local_ref',
        atlas_lat=47.3779,
        atlas_lon=8.5402,
        osm_lat=47.3780,
        osm_lon=8.5403,
        distance_m=12.4,
    ))
    session.add(Problem(id=1, stop_id=1, problem_type='distance', priority=1))
    session.commit()

    for url in (
        '/api/atlas_operators',
        '/api/osm_operators',
        '/api/osm_operator_wikidata',
        '/api/osm_route_operators',
    ):
        resp = client.get(url)
        assert resp.status_code == 200
        _validate(resp.get_json(), 'stops.schema.json', 'OperatorsListResponse')

    resp_popup_atlas = client.get('/api/stop_popup?stop_id=1&view_type=atlas')
    assert resp_popup_atlas.status_code == 200
    _validate(resp_popup_atlas.get_json(), 'stops.schema.json', 'StopPopupResponse')

    resp_popup_osm = client.get('/api/stop_popup?stop_id=1&view_type=osm')
    assert resp_popup_osm.status_code == 200
    _validate(resp_popup_osm.get_json(), 'stops.schema.json', 'StopPopupResponse')

    resp_top = client.get('/api/top_matches?limit=5')
    assert resp_top.status_code == 200
    for row in resp_top.get_json():
        _validate(row, 'stops.schema.json', 'StopData')

    resp_random = client.get('/api/random_stop')
    assert resp_random.status_code == 200
    _validate(resp_random.get_json(), 'stops.schema.json', 'FocusedStopResponse')

    resp_by_id = client.get('/api/stop_by_id?identifier=ch:1:sloid:8503000:1&identifier_type=sloid')
    assert resp_by_id.status_code == 200
    _validate(resp_by_id.get_json(), 'stops.schema.json', 'FocusedStopResponse')

    resp_suggest = client.get('/api/search/suggest?q=Zurich')
    assert resp_suggest.status_code == 200
    _validate(resp_suggest.get_json(), 'stops.schema.json', 'SearchSuggestResponse')

    resp_lookup = client.get('/api/lookup?sloid=ch:1:sloid:8503000:1')
    assert resp_lookup.status_code == 200
    _validate(resp_lookup.get_json(), 'stops.schema.json', 'LookupResponse')

    resp_stats = client.get('/api/global_stats')
    assert resp_stats.status_code == 200
    _validate(resp_stats.get_json(), 'stops.schema.json', 'GlobalStatsResponse')

    resp_problems = client.get('/api/problems?page=1&limit=10')
    assert resp_problems.status_code == 200
    _validate(resp_problems.get_json(), 'problems.schema.json', 'ProblemsPageResponse')

    resp_problem_stats = client.get('/api/problems/stats')
    assert resp_problem_stats.status_code == 200
    _validate(resp_problem_stats.get_json(), 'problems.schema.json', 'ProblemStatsResponse')


def test_routes_and_gtfs_sloid_contracts(client, sqlite_tables):
    session = sqlite_tables(
        AtlasStop,
        OsmNode,
        StopsMatched,
        LineFamily,
        LineFamilyMatch,
        Itinerary,
        ItineraryMatch,
        StopCall,
        GtfsStopRaw,
        GtfsStopIdentityResolution,
    )
    session.add(AtlasStop(
        sloid='ch:1:sloid:8503000:1',
        uic_ref='8503000',
        atlas_designation='1',
        atlas_designation_official='Zürich HB',
        atlas_business_org_abbr='SBB',
    ))
    session.add(StopsMatched(
        id=1,
        sloid='ch:1:sloid:8503000:1',
        osm_node_id='1001',
        stop_type='matched',
        atlas_lat=47.3779,
        atlas_lon=8.5402,
        osm_lat=47.3780,
        osm_lon=8.5403,
        distance_m=10.0,
    ))
    session.add(GtfsStopRaw(
        stop_id='8503000:0:1',
        stop_name='Zürich HB',
        uic_number='8503000',
        local_ref='1',
        normalized_local_ref='1',
        stop_lat=47.3779,
        stop_lon=8.5402,
    ))
    session.add(GtfsStopIdentityResolution(
        id=1,
        stop_id='8503000:0:1',
        resolved_sloid='ch:1:sloid:8503000:1',
        resolution_method='original_stop_id',
        distance_m=0.0,
        gtfs_stop_lat=47.3779,
        gtfs_stop_lon=8.5402,
        atlas_lat=47.3779,
        atlas_lon=8.5402,
    ))
    gtfs_fam = LineFamily(id=1, source='gtfs', source_family_id='91-1-A', display_route_id='1', ref='1', public_name='Line 1', is_non_gtfs=False)
    osm_fam = LineFamily(id=2, source='osm', source_family_id='osm-1', display_route_id='1', ref='1', public_name='Line 1', is_non_gtfs=False)
    session.add_all([gtfs_fam, osm_fam])
    session.add(LineFamilyMatch(id=1, gtfs_line_family_id=1, osm_line_family_id=2))
    gtfs_it = Itinerary(id=10, source='gtfs', line_family_id=1, source_itinerary_id='91-1-A:0', display_name='HB -> Airport', direction_id='0', canonical_stop_count=1)
    osm_it = Itinerary(id=20, source='osm', line_family_id=2, source_itinerary_id='777', display_name='HB -> Airport', direction_id='0', canonical_stop_count=1)
    session.add_all([gtfs_it, osm_it])
    session.add(ItineraryMatch(id=1, gtfs_itinerary_id=10, osm_itinerary_id=20))
    session.add_all([
        StopCall(id=1, itinerary_id=10, stop_sequence=1, stop_label='Zürich HB', source_sloid='ch:1:sloid:8503000:1', uic_ref='8503000', stop_lat=47.3779, stop_lon=8.5402),
        StopCall(id=2, itinerary_id=20, stop_sequence=1, stop_label='Zürich HB', source_node_id='1001', uic_ref='8503000', stop_lat=47.3780, stop_lon=8.5403),
    ])
    session.commit()

    resp_cmp = client.get('/api/routes/comparison?gtfs_itinerary_id=10&osm_itinerary_id=20')
    assert resp_cmp.status_code == 200
    _validate(resp_cmp.get_json(), 'routes.schema.json', 'RouteComparisonResponse')

    resp_opts = client.get('/api/routes/comparison/options?source=osm&fixed_itinerary_id=10')
    assert resp_opts.status_code == 200
    _validate(resp_opts.get_json(), 'routes.schema.json', 'RouteComparisonOptionsResponse')

    resp_vars = client.get('/api/routes/variants?route_id=91-1-A')
    assert resp_vars.status_code == 200
    _validate(resp_vars.get_json(), 'routes.schema.json', 'RouteVariantsResponse')

    resp_sum = client.get('/api/routes/gtfs-stop-id-sloid/summary')
    assert resp_sum.status_code == 200
    _validate(resp_sum.get_json(), 'routes.schema.json', 'GtfsSloidSummaryResponse')

    resp_map = client.get('/api/routes/gtfs-stop-id-sloid/map?min_lat=47.0&min_lon=8.0&max_lat=48.0&max_lon=9.0&zoom=15')
    assert resp_map.status_code == 200
    _validate(resp_map.get_json(), 'routes.schema.json', 'GtfsSloidMapResponse')

    resp_search = client.get('/api/routes/gtfs-stop-id-sloid/search?kind=sloid&value=ch:1:sloid:8503000:1')
    assert resp_search.status_code == 200
    _validate(resp_search.get_json(), 'routes.schema.json', 'GtfsSloidSearchResponse')

    resp_gtfs_popup = client.get('/api/routes/gtfs-stop-id-sloid/popup?entity_type=gtfs&stop_id=8503000:0:1')
    assert resp_gtfs_popup.status_code == 200
    _validate(resp_gtfs_popup.get_json(), 'routes.schema.json', 'GtfsSloidPopupResponse')

    resp_atlas_popup = client.get('/api/routes/gtfs-stop-id-sloid/popup?entity_type=atlas&sloid=ch:1:sloid:8503000:1')
    assert resp_atlas_popup.status_code == 200
    _validate(resp_atlas_popup.get_json(), 'routes.schema.json', 'GtfsSloidPopupResponse')


def test_exports_and_docs_partial_contracts(client, monkeypatch):
    async_export.init_task('contract-task-1')

    resp_progress = client.get('/api/exports/contract-task-1/progress')
    assert resp_progress.status_code == 200
    _validate(resp_progress.get_json(), 'exports.schema.json', 'ExportProgressResponse')

    resp_cancel = client.post('/api/exports/contract-task-1/cancel')
    assert resp_cancel.status_code == 200
    _validate(resp_cancel.get_json(), 'exports.schema.json', 'ExportCancelResponse')

    monkeypatch.setattr('backend.blueprints.reports.start_task', lambda *args, **kwargs: 'fake-report-task')
    resp_start = client.post('/api/generate_report_async', json={'report_type': 'distance', 'format': 'csv'})
    assert resp_start.status_code == 200
    _validate(resp_start.get_json(), 'exports.schema.json', 'ExportStartResponse')

    resp_docs = client.get('/docs', headers={'X-Docs-Partial': '1'})
    assert resp_docs.status_code == 200
    _validate(resp_docs.get_json(), 'exports.schema.json', 'DocsPartialResponse')


def test_stop_popup_all_topologies_and_duplicate_group_contracts(client, sqlite_tables):
    session = sqlite_tables(
        AtlasOperator,
        AtlasStop,
        OsmNode,
        OsmStop,
        OsmStopMember,
        StopsMatched,
        Problem,
        LineFamily,
        Itinerary,
        StopCall,
    )
    session.add(AtlasOperator(atlas_business_org_abbr='VBZ', atlas_business_org_name='VBZ', sboid='ch:1:sboid:2'))

    # 1:0 ATLAS unmatched, 0:1 OSM unmatched, 0:1 osm_disused, 1:1 sloid_identifier
    session.add_all([
        AtlasStop(sloid='ch:1:sloid:7001:0:1', uic_ref='8507001', atlas_designation='1', atlas_business_org_abbr='VBZ'),
        AtlasStop(sloid='ch:1:sloid:7002:0:1', uic_ref='8507002', atlas_designation='1', atlas_business_org_abbr='VBZ'),
        OsmNode(osm_node_id='7001', osm_name='Unmatched OSM', osm_tags={'public_transport': 'platform'}),
        OsmNode(osm_node_id='7002', osm_name='Disused OSM', osm_lifecycle='disused',
                osm_tags={'disused:highway': 'bus_stop'}),
        OsmNode(osm_node_id='7003', osm_name='OneToOne', osm_local_ref='1',
                osm_tags={'ref:sloid': 'ch:1:sloid:7002:0:1'}),
    ])
    r_1_0 = StopsMatched(sloid='ch:1:sloid:7001:0:1', stop_type='atlas_unmatched', atlas_lat=47.30, atlas_lon=8.50)
    r_0_1 = StopsMatched(osm_node_id='7001', stop_type='osm_unmatched', osm_lat=47.31, osm_lon=8.50)
    r_dis = StopsMatched(osm_node_id='7002', stop_type='osm_disused', osm_lat=47.32, osm_lon=8.50)
    r_1_1 = StopsMatched(sloid='ch:1:sloid:7002:0:1', osm_node_id='7003', stop_type='matched',
                         match_type='sloid_identifier', atlas_lat=47.33, atlas_lon=8.50,
                         osm_lat=47.3301, osm_lon=8.50, distance_m=11.1)

    # 1:N (1 ATLAS : 2 OSM PTv2 pair)
    session.add_all([
        AtlasStop(sloid='ch:1:sloid:7003:0:1', uic_ref='8507003', atlas_designation='1', atlas_business_org_abbr='VBZ'),
        OsmNode(osm_node_id='7010', osm_name='Pair A', osm_local_ref='1', osm_tags={'public_transport': 'platform'}),
        OsmNode(osm_node_id='7011', osm_name='Pair B', osm_local_ref='1', osm_tags={'public_transport': 'stop_position'}),
    ])
    r_1_n_a = StopsMatched(sloid='ch:1:sloid:7003:0:1', osm_node_id='7010', stop_type='matched',
                           match_type='uic_reference_one_osm', atlas_lat=47.34, atlas_lon=8.50,
                           osm_lat=47.34001, osm_lon=8.50, distance_m=1.1)
    r_1_n_b = StopsMatched(sloid='ch:1:sloid:7003:0:1', osm_node_id='7011', stop_type='matched',
                           match_type='osm_pair_propagation', atlas_lat=47.34, atlas_lon=8.50,
                           osm_lat=47.34005, osm_lon=8.50, distance_m=5.5)
    session.add(OsmStop(id=1, stop_kind='pair', group_kind='ptv2_pair_uic_ref', representative_node_id='7010'))
    session.add_all([
        OsmStopMember(osm_stop_id=1, node_id='7010', member_role='pair_a'),
        OsmStopMember(osm_stop_id=1, node_id='7011', member_role='pair_b'),
    ])

    # N:1 (2 ATLAS duplicates : 1 OSM node)
    dup_sloids = ['ch:1:sloid:7004:0:1', 'ch:1:sloid:7004:0:2']
    session.add_all([
        AtlasStop(sloid=dup_sloids[0], uic_ref='8507004', atlas_designation='1', atlas_business_org_abbr='VBZ',
                  duplicate_group_sloids=dup_sloids),
        AtlasStop(sloid=dup_sloids[1], uic_ref='8507004', atlas_designation='1', atlas_business_org_abbr='VBZ',
                  representative_sloid=dup_sloids[0], duplicate_group_sloids=dup_sloids),
        OsmNode(osm_node_id='7020', osm_name='Single OSM', osm_local_ref='1', osm_tags={'public_transport': 'platform'}),
    ])
    r_n_1_a = StopsMatched(sloid=dup_sloids[0], osm_node_id='7020', stop_type='matched',
                           match_type='uic_reference_one_osm', atlas_lat=47.35, atlas_lon=8.50,
                           osm_lat=47.35001, osm_lon=8.50, distance_m=1.1)
    r_n_1_b = StopsMatched(sloid=dup_sloids[1], osm_node_id='7020', stop_type='matched',
                           match_type='source_duplicate_propagation', atlas_lat=47.35002, atlas_lon=8.50,
                           osm_lat=47.35001, osm_lon=8.50, distance_m=1.1)

    # N:M (2 ATLAS x 2 OSM duplicates)
    nm_sloids = ['ch:1:sloid:7005:0:1', 'ch:1:sloid:7005:0:2']
    dup_nodes = ['7030', '7031']
    session.add_all([
        AtlasStop(sloid=nm_sloids[0], uic_ref='8507005', atlas_designation='2', atlas_business_org_abbr='VBZ'),
        AtlasStop(sloid=nm_sloids[1], uic_ref='8507005', atlas_designation='2', atlas_business_org_abbr='VBZ'),
        OsmNode(osm_node_id='7030', osm_name='Dup OSM 1', osm_uic_ref='8507005', osm_local_ref='2',
                duplicate_group_node_ids=dup_nodes, osm_tags={'public_transport': 'platform'}),
        OsmNode(osm_node_id='7031', osm_name='Dup OSM 2', osm_uic_ref='8507005', osm_local_ref='2',
                duplicate_group_node_ids=dup_nodes, osm_tags={'public_transport': 'platform'}),
    ])
    r_nm_aa = StopsMatched(sloid=nm_sloids[0], osm_node_id='7030', stop_type='matched',
                           match_type='uic_reference_one_source', atlas_lat=47.36, atlas_lon=8.50,
                           osm_lat=47.36001, osm_lon=8.50, distance_m=1.1)
    r_nm_ab = StopsMatched(sloid=nm_sloids[0], osm_node_id='7031', stop_type='matched',
                           match_type='uic_reference_one_source', atlas_lat=47.36, atlas_lon=8.50,
                           osm_lat=47.36005, osm_lon=8.50, distance_m=5.5)
    r_nm_ba = StopsMatched(sloid=nm_sloids[1], osm_node_id='7030', stop_type='matched',
                           match_type='source_duplicate_propagation', atlas_lat=47.36002, atlas_lon=8.50,
                           osm_lat=47.36001, osm_lon=8.50, distance_m=1.1)
    r_nm_bb = StopsMatched(sloid=nm_sloids[1], osm_node_id='7031', stop_type='matched',
                           match_type='source_duplicate_propagation', atlas_lat=47.36002, atlas_lon=8.50,
                           osm_lat=47.36005, osm_lon=8.50, distance_m=3.3)

    session.add_all([r_1_0, r_0_1, r_dis, r_1_1, r_1_n_a, r_1_n_b, r_n_1_a, r_n_1_b,
                     r_nm_aa, r_nm_ab, r_nm_ba, r_nm_bb])
    session.flush()
    session.add_all([
        Problem(stop_id=r_n_1_a.id, problem_type='duplicates', priority=2),
        Problem(stop_id=r_n_1_b.id, problem_type='duplicates', priority=2),
        Problem(stop_id=r_nm_aa.id, problem_type='duplicates', priority=3),
        Problem(stop_id=r_nm_ab.id, problem_type='duplicates', priority=3),
    ])
    popup_queries = [
        f'stop_id={r_1_0.id}&view_type=atlas',
        f'stop_id={r_0_1.id}&view_type=osm',
        f'stop_id={r_dis.id}&view_type=osm',
        f'stop_id={r_1_1.id}&view_type=atlas',
        f'stop_id={r_1_1.id}&view_type=osm',
        f'stop_id={r_1_n_a.id}&view_type=atlas',
        f'stop_id={r_1_n_b.id}&view_type=osm',
        f'stop_id={r_n_1_b.id}&view_type=atlas',
        f'stop_id={r_n_1_b.id}&view_type=osm',
        f'stop_id={r_nm_bb.id}&view_type=atlas',
        f'stop_id={r_nm_bb.id}&view_type=osm',
    ]
    session.commit()
    for query in popup_queries:
        resp = client.get(f'/api/stop_popup?{query}')
        assert resp.status_code == 200
        _validate(resp.get_json(), 'stops.schema.json', 'StopPopupResponse')

    resp_dups = client.get('/api/problems?problem_type=duplicates&page=1&limit=20')
    assert resp_dups.status_code == 200
    dups_payload = resp_dups.get_json()
    _validate(dups_payload, 'problems.schema.json', 'ProblemsPageResponse')
    assert {g['group_type'] for g in dups_payload['problems']} == {'atlas', 'osm'}
    for group in dups_payload['problems']:
        _validate(group, 'problems.schema.json', 'ProblemDuplicateGroup')


def test_stop_popup_schema_oneof_rejects_cross_side_leakage():
    invalid_payloads = [
        {
            'stop': {
                'id': 1,
                'stop_type': 'matched',
                'is_osm_node': True,
                'atlas_matches': [{'id': 1, 'sloid': 'ch:1:sloid:1:0:1'}],
                'osm_matches': [{'osm_node_id': '100'}],
            }
        },
        {
            'stop': {
                'id': 2,
                'stop_type': 'matched',
                'is_osm_node': True,
                'atlas_matches': [],
            }
        },
        {
            'stop': {
                'id': 3,
                'stop_type': 'osm_unmatched',
                'is_osm_node': True,
                'atlas_matches': [{'id': 3, 'sloid': 'ch:1:sloid:1:0:1'}],
            }
        },
        {
            'stop': {
                'id': 4,
                'stop_type': 'matched',
                'atlas_matches': [{'id': 4, 'sloid': 'ch:1:sloid:1:0:1'}],
            }
        },
    ]
    for payload in invalid_payloads:
        with pytest.raises(AssertionError):
            _validate(payload, 'stops.schema.json', 'StopPopupResponse')


def test_viewport_data_postgis_contract(postgres, monkeypatch):
    monkeypatch.setenv('DATABASE_URI', os.environ['TEST_POSTGRES_URI'])
    pg_app = create_app()
    pg_app.config['TESTING'] = True

    with pg_app.app_context():
        try:
            db.session.add(AtlasOperator(
                atlas_business_org_abbr='SBB',
                atlas_business_org_name='SBB',
                sboid='ch:1:sboid:1',
            ))
            db.session.flush()
            db.session.add_all([
                AtlasStop(sloid='ch:1:sloid:8503000:0:1', uic_ref='8503000', atlas_designation='1',
                          atlas_designation_official='Zürich HB', atlas_business_org_abbr='SBB'),
                AtlasStop(sloid='ch:1:sloid:8503001:0:A', uic_ref='8503001', atlas_designation='A',
                          atlas_designation_official='Oerlikon', atlas_business_org_abbr='SBB'),
                AtlasStop(sloid='ch:1:sloid:8503001:0:B', uic_ref='8503001', atlas_designation='B',
                          atlas_designation_official='Oerlikon', atlas_business_org_abbr='SBB'),
                OsmNode(osm_node_id='1001', osm_name='Zürich HB', osm_node_type='platform'),
                OsmNode(osm_node_id='1002', osm_name='Zürich HB', osm_node_type='stop_position'),
                OsmNode(osm_node_id='2001', osm_name='Oerlikon A', osm_node_type='platform'),
                OsmNode(osm_node_id='2002', osm_name='Oerlikon B', osm_node_type='platform'),
                OsmNode(osm_node_id='2003', osm_name='Oerlikon Mid', osm_node_type='stop_position'),
            ])
            db.session.flush()
            db.session.add_all([
                OsmStop(id=1, stop_kind='pair', group_kind='ptv2_pair_uic_ref', representative_node_id='1001'),
                OsmStop(id=2, stop_kind='two_sided_stop', group_kind='ptv2_two_sided_stop', representative_node_id='2001'),
            ])
            db.session.flush()
            db.session.add_all([
                OsmStopMember(osm_stop_id=1, node_id='1001', member_role='pair_a'),
                OsmStopMember(osm_stop_id=1, node_id='1002', member_role='pair_b'),
                OsmStopMember(osm_stop_id=2, node_id='2001', member_role='side'),
                OsmStopMember(osm_stop_id=2, node_id='2002', member_role='side'),
                OsmStopMember(osm_stop_id=2, node_id='2003', member_role='middle'),
                StopsMatched(
                    sloid='ch:1:sloid:8503000:0:1', osm_node_id='1001', stop_type='matched',
                    match_type='uic_reference_one_osm', atlas_lat=47.37, atlas_lon=8.54,
                    osm_lat=47.37001, osm_lon=8.54, distance_m=1.1,
                    geom='SRID=4326;POINT(8.54 47.37)',
                ),
                StopsMatched(
                    sloid='ch:1:sloid:8503000:0:1', osm_node_id='1002', stop_type='matched',
                    match_type='osm_pair_propagation', atlas_lat=47.37, atlas_lon=8.54,
                    osm_lat=47.37005, osm_lon=8.54, distance_m=5.5,
                    geom='SRID=4326;POINT(8.54 47.37)',
                ),
                StopsMatched(
                    sloid='ch:1:sloid:8503001:0:A', osm_node_id='2001', stop_type='matched',
                    match_type='uic_two_sided_stop', atlas_lat=47.41, atlas_lon=8.54,
                    osm_lat=47.41, osm_lon=8.54, distance_m=0.0,
                    geom='SRID=4326;POINT(8.54 47.41)',
                ),
                StopsMatched(
                    sloid='ch:1:sloid:8503001:0:B', osm_node_id='2002', stop_type='matched',
                    match_type='uic_two_sided_stop', atlas_lat=47.4101, atlas_lon=8.54,
                    osm_lat=47.4101, osm_lon=8.54, distance_m=0.0,
                    geom='SRID=4326;POINT(8.54 47.4101)',
                ),
                StopsMatched(
                    osm_node_id='2003', stop_type='effectively_matched',
                    osm_lat=47.41005, osm_lon=8.54,
                    geom='SRID=4326;POINT(8.54 47.41005)',
                ),
            ])
            db.session.commit()

            pg_client = pg_app.test_client()
            resp_list = pg_client.get('/api/data?min_lat=47.0&min_lon=8.0&max_lat=48.0&max_lon=9.0')
            assert resp_list.status_code == 200
            rows = resp_list.get_json()
            _validate(rows, 'stops.schema.json', 'ViewportDataResponse')
            assert any('osm_group_partner' in row for row in rows)
            assert any('osm_two_sided_links' in row for row in rows)

            resp_meta = pg_client.get(
                '/api/data?min_lat=47.0&min_lon=8.0&max_lat=48.0&max_lon=9.0&include_meta=1&limit=2'
            )
            assert resp_meta.status_code == 200
            meta_payload = resp_meta.get_json()
            _validate(meta_payload, 'stops.schema.json', 'ViewportDataResponse')
            assert len(meta_payload['stops']) == 2
            assert meta_payload['meta']['has_more'] is True
        finally:
            db.session.remove()
            db.engine.dispose()
