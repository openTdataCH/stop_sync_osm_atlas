"""Consumer contract tests use published fixture bytes, not engine imports."""

from copy import deepcopy
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from backend.importing.bundle import InvalidBundle, read_bundle, validate_records
from backend.importing.projection import project_bundle

EXAMPLE = Path(__file__).resolve().parents[1] / 'tests/fixtures/result-v1'


def test_example_projects_complete_entities_problems_and_groups():
    bundle = read_bundle(EXAMPLE)
    result, problems, routes = project_bundle(bundle)
    assert len(result.matched) == 1
    assert len(result.unmatched_atlas) == len(result.unmatched_osm) == 1
    assert result.matched[0].atlas_node.sloid == 'demo:a'
    assert result.matched[0].osm_node.node_id == '101'
    assert problems['unmatched_atlas_problem_map'][id(result.unmatched_atlas[0])]['problems']
    assert len(result.osm_stop_units) == 2
    payload = routes['route_write_payload']
    assert all(payload[name] == [] for name in ('gtfs_line_families', 'line_families', 'itineraries', 'stop_calls'))
    assert payload['matched_routes'] == 0


@pytest.mark.parametrize('mutation, message', [
    (lambda b: b['matches'][0].update(source_key='missing'), 'unknown entity'),
    (lambda b: b['source_stops'].append(b['source_stops'][0]), 'Duplicate source'),
    (lambda b: b['source_stops'][0].update(lat=float('nan')), 'Invalid coordinates'),
    (lambda b: b['matches'][0].update(distance_m=-1), 'Invalid match distance'),
    (lambda b: b['unmatched'].clear(), 'coverage is incomplete'),
    (lambda b: b['groups'][0]['members'][0].update(node_id='missing'), 'Unknown OSM group'),
])
def test_rejects_inconsistent_domain_references(mutation, message):
    bundle = deepcopy(read_bundle(EXAMPLE))
    mutation(bundle)
    with pytest.raises(InvalidBundle, match=message):
        validate_records(bundle)


def test_incompatible_or_partial_bundle_rejected_before_projection(tmp_path):
    directory = tmp_path / 'result'
    shutil.copytree(EXAMPLE, directory)
    manifest_path = directory / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['schema_version'] = 999
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(InvalidBundle, match='Unsupported'):
        read_bundle(directory)
    manifest['schema_version'] = 1
    manifest_path.write_text(json.dumps(manifest))
    (directory / 'matches.jsonl.gz').write_bytes(b'incomplete')
    with pytest.raises(InvalidBundle, match='file size'):
        read_bundle(directory)


def test_consumer_has_no_engine_imports():
    import ast
    backend = Path(__file__).resolve().parents[1] / 'backend'
    for path in backend.rglob('*.py'):
        for node in ast.walk(ast.parse(path.read_text())):
            names = [node.module or ''] if isinstance(node, ast.ImportFrom) else [a.name for a in node.names] if isinstance(node, ast.Import) else []
            assert all(not name.startswith(('osm_public_transport_matcher', 'matching_and_import_db')) for name in names), path


def test_consumer_reads_bundle_when_engine_import_is_forbidden():
    script = '''
import sys
class BlockEngine:
    def find_spec(self, fullname, *args):
        if fullname.startswith('osm_public_transport_matcher'):
            raise ImportError('engine deliberately unavailable')
sys.meta_path.insert(0, BlockEngine())
from backend.importing.bundle import read_bundle
from backend.importing.projection import project_bundle
from backend.app import create_app
project_bundle(read_bundle(sys.argv[1]))
app = create_app()
assert app.test_client().get('/health').status_code in (200, 404)
'''
    subprocess.run([sys.executable, '-c', script, str(EXAMPLE)], check=True)


@pytest.mark.parametrize('mutation, message', [
    (lambda b: b['unmatched'][1].update(effectively_matched='false'), 'effective-match status'),
    (lambda b: b['unmatched'][0].update(isolated='false'), 'isolation status'),
    (lambda b: b['unmatched'][1].update(effectively_matched=True), 'disagrees with two-sided stop'),
    (lambda b: b['groups'][0].update(stop_kind='two_sided_stop'), 'stop-unit roles'),
    (lambda b: b['groups'][0]['members'][0].update(member_role='pair_a'), 'stop-unit roles'),
    (lambda b: b['problems'].clear(), 'unmatched detection coverage'),
    (lambda b: b['matches'][0].update(problems=[None]), 'Problem must be an object'),
    (lambda b: b['source_stops'][0].update(namespace='feed:agency', key='feed:agency:a'), 'source namespace'),
    (lambda b: b['routes'].append({'kind': 'itineraries', 'value': [{'id': 1, 'line_family_id': 123}]}), 'unknown route family'),
    (lambda b: b['diagnostics'].append({'message': 'missing code'}), 'stable code'),
    (lambda b: b['extensions'].append({'kind': 'gtfs_stops', 'value': None}), 'Invalid gtfs_stops extension'),
    (lambda b: b['routes'].append({'kind': 'stop_calls'}), 'Missing routes entry value'),
])
def test_consumer_rejects_semantically_invalid_snapshots(mutation, message):
    bundle = deepcopy(read_bundle(EXAMPLE))
    mutation(bundle)
    with pytest.raises(InvalidBundle, match=message):
        validate_records(bundle)


def test_osm_identity_type_prefix_prevents_projection_collisions():
    bundle = deepcopy(read_bundle(EXAMPLE))
    way = {**bundle['osm_nodes'][0], 'element_type': 'way', 'key': 'osm:way:101'}
    bundle['osm_nodes'].append(way)
    bundle['unmatched'].append({'side': 'osm', 'key': way['key'], 'isolated': False, 'effectively_matched': False})
    with pytest.raises(InvalidBundle, match='type prefix'):
        validate_records(bundle)


def test_matched_diagnostics_keep_pair_scope_and_merge_general_detections_without_duplicates():
    bundle = deepcopy(read_bundle(EXAMPLE))
    first = bundle['matches'][0]
    second = {**deepcopy(first), 'osm_key': 'osm:node:102'}
    bundle['matches'].append(second)
    bundle['unmatched'] = [row for row in bundle['unmatched'] if row['side'] != 'osm']
    bundle['problems'] = [row for row in bundle['problems'] if not row['osm_ids']]
    first['problems'] = [{'problem_type': 'distance', 'priority': 1}]
    bundle['problems'].extend([
        {'problem_id': 'distance-pair', 'problem_type': 'distance', 'priority': 1,
         'source_keys': [first['source_key']], 'osm_ids': ['101']},
        {'problem_id': 'extra-pair', 'problem_type': 'attributes', 'priority': 2,
         'source_keys': [first['source_key']], 'osm_ids': ['101']},
        {'problem_id': 'source-group', 'problem_type': 'duplicates', 'priority': 3,
         'source_keys': [first['source_key']], 'osm_ids': []},
    ])
    validate_records(bundle)
    result, _, _ = project_bundle(bundle)
    assert [(p.problem_type, p.priority) for p in result.matched[0].problems] == [
        ('distance', 1), ('attributes', 2), ('duplicates', 3),
    ]
    assert [(p.problem_type, p.priority) for p in result.matched[1].problems] == [('duplicates', 3)]


@pytest.mark.parametrize('descriptor', [None, [], 'invalid'])
def test_malformed_manifest_file_descriptor_is_reported_as_invalid_bundle(tmp_path, descriptor):
    directory = tmp_path / 'result'
    shutil.copytree(EXAMPLE, directory)
    manifest_path = directory / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['files']['source_stops'] = descriptor
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(InvalidBundle, match='Invalid file descriptor'):
        read_bundle(directory)


def _with_disused_element(bundle):
    """Add an element OSM marks as disused, as the engine reports it."""
    tags = {'disused:highway': 'bus_stop', 'public_transport': 'platform', 'name': 'Old stop'}
    bundle['osm_nodes'].append({**bundle['osm_nodes'][0], 'key': 'osm:node:103', 'node_id': '103', 'lat': 51.6,
                                'name': 'Old stop', 'tags': tags, 'lifecycle': 'disused'})
    bundle['unmatched'].append({'side': 'osm', 'key': 'osm:node:103', 'isolated': False,
                                'effectively_matched': False, 'disused': True})
    bundle['groups'].append({'side': 'osm', 'stop_kind': 'single', 'group_kind': None, 'representative_node_id': '103',
                             'members': [{'node_id': '103', 'member_role': 'single'}]})
    bundle['problems'].append({'problem_id': 'disused-103', 'problem_type': 'disused', 'priority': 2,
                               'source_keys': [], 'osm_ids': ['103'], 'evidence': {'lifecycle': 'disused'}})
    return bundle


def test_disused_elements_are_projected_apart_from_stops_and_keep_their_tags():
    from backend.importing import importer as importer_mod

    bundle = _with_disused_element(deepcopy(read_bundle(EXAMPLE)))
    validate_records(bundle)
    result, problems, routes = project_bundle(bundle)
    assert [node.node_id for node in result.disused_osm] == ['103']
    assert '103' not in {node.node_id for node in [*result.unmatched_osm, *result.all_osm_nodes]}
    assert '103' not in {unit.representative_node_id for unit in result.osm_stop_units}

    payload = importer_mod.build_fast_insert_payloads(result, problems, routes)
    node_row = next(row for row in payload['osm_nodes'] if row['osm_node_id'] == '103')
    assert node_row['osm_lifecycle'] == 'disused'
    assert node_row['osm_tags']['disused:highway'] == 'bus_stop'
    assert next(row for row in payload['osm_nodes'] if row['osm_node_id'] == '101')['osm_lifecycle'] is None
    stop_row = next(row for row in payload['stops_matched'] if row['osm_node_id'] == '103')
    assert stop_row['stop_type'] == 'osm_disused'
    assert (stop_row['_idx'], 'disused', 2) in payload['problem_rows']
    assert '103' not in {row['representative_node_id'] for row in payload['osm_stops']}


@pytest.mark.parametrize('mutation, message', [
    (lambda b: b['osm_nodes'][-1].update(lifecycle=None), 'Disused status disagrees'),
    (lambda b: b['unmatched'][-1].update(disused='yes'), 'boolean disused status'),
    (lambda b: b['problems'][-1].update(osm_ids=['102']), 'Disused problem references an active element'),
    (lambda b: b['problems'].pop(1), 'unmatched detection coverage'),
])
def test_consumer_rejects_inconsistent_disused_elements(mutation, message):
    bundle = _with_disused_element(deepcopy(read_bundle(EXAMPLE)))
    mutation(bundle)
    with pytest.raises(InvalidBundle, match=message):
        validate_records(bundle)


def _with_inactive_source(bundle):
    bundle['source_stops'].append({
        **bundle['source_stops'][0],
        'key': 'demo:inactive',
        'source_id': 'inactive',
        'lat': 51.7,
        'name': 'Virtual quay',
        'inactive_reason': 'replacement_code',
    })
    bundle['unmatched'].append({
        'side': 'source',
        'key': 'demo:inactive',
        'isolated': False,
        'inactive': True,
    })
    return bundle


def test_inactive_source_stops_project_and_import_apart_from_active_stops():
    from backend.importing import importer as importer_mod

    bundle = _with_inactive_source(deepcopy(read_bundle(EXAMPLE)))
    validate_records(bundle)
    result, problems, routes = project_bundle(bundle)
    assert [(node.sloid, node.inactive_reason) for node in result.inactive_atlas] == [('demo:inactive', 'replacement_code')]
    assert 'demo:inactive' not in {node.sloid for node in result.unmatched_atlas}

    payload = importer_mod.build_fast_insert_payloads(result, problems, routes)
    atlas_row = next(row for row in payload['atlas_stops'] if row['sloid'] == 'demo:inactive')
    assert atlas_row['inactive_reason'] == 'replacement_code'
    stop_row = next(row for row in payload['stops_matched'] if row['sloid'] == 'demo:inactive')
    assert stop_row['stop_type'] == 'atlas_inactive'
    assert not any(idx == stop_row['_idx'] for idx, _, _ in payload['problem_rows'])


@pytest.mark.parametrize('mutation, message', [
    (lambda b: b['source_stops'][-1].update(inactive_reason=None), 'Inactive status disagrees'),
    (lambda b: b['unmatched'][-1].update(inactive='yes'), 'boolean inactive status'),
])
def test_consumer_rejects_inconsistent_inactive_source_stops(mutation, message):
    bundle = _with_inactive_source(deepcopy(read_bundle(EXAMPLE)))
    mutation(bundle)
    with pytest.raises(InvalidBundle, match=message):
        validate_records(bundle)
