"""Unit tests for scripts/build_workflow_flows.py (Data Flows & 4-Quadrant Coverage)."""
from __future__ import annotations

import json
from pathlib import Path

from scripts import build_workflow_flows as flows


def _write_jsonl(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(''.join(json.dumps(rec) + '\n' for rec in records), encoding='utf-8')


def test_discover_model_tables_parses_all_18_postgis_models():
    tables = flows.discover_model_tables()
    assert len(tables) == 18
    assert {'dataset_publication', 'stops_matched', 'problems', 'atlas_stops', 'osm_nodes', 'itinerary_best_overlaps'} <= set(tables)


def test_returns_none_when_no_traces_or_e2e_coverage_exist(tmp_path):
    assert flows.build_data_flows(tmp_path / 'missing', code_map=None, ownership={}) is None
    empty_dir = tmp_path / 'empty'
    empty_dir.mkdir()
    (empty_dir / 'e2e_trace.1.jsonl').write_text('not-json\n\n', encoding='utf-8')
    assert flows.build_data_flows(empty_dir, code_map=None, ownership={}) is None
    assert flows.build_workflow_coverage(ownership={('app', 'backend/a.py'): 'app.query-api'}) is None


def test_build_data_flows_collapses_five_columns_hubs_guardrails_and_blind_spots(tmp_path):
    trace_dir = tmp_path / 'e2e-trace'
    _write_jsonl(trace_dir / 'e2e_trace.100.jsonl', [
        # Untracked healthcheck noise should be ignored when named workflows exist.
        {'kind': 'http_request', 'workflow': 'untracked', 'step': 'request', 'span_id': 'u1',
         'method': 'GET', 'route': '/health', 'handler': 'backend/app.py:health', 'status': 200, 'duration_ms': 1.0},
        # P1: Engine + Bundle + Import + Swap + Analytics
        {'kind': 'file_io', 'workflow': 'P1', 'step': 'engine.match', 'span_id': 'p1a',
         'op': 'read', 'artifact': 'file:tests/fixtures/e2e-swiss/stops_ATLAS.csv'},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'engine.match', 'span_id': 'p1a',
         'stage_id': 'source_files.atlas', 'phase': 'source_files', 'seconds': 0.2},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'engine.match', 'span_id': 'p1a',
         'stage_id': 'stop_matching.match', 'phase': 'stop_matching', 'seconds': 0.3},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'engine.match', 'span_id': 'p1a',
         'stage_id': 'bundle.write', 'phase': 'bundle', 'seconds': 0.1},
        {'kind': 'file_io', 'workflow': 'P1', 'step': 'engine.match', 'span_id': 'p1a',
         'op': 'write', 'artifact': 'contract:result-bundle-v1'},
        {'kind': 'file_io', 'workflow': 'P1', 'step': 'import.database.validate', 'span_id': 'p1v',
         'op': 'read', 'artifact': 'contract:result-bundle-v1'},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'import.database.validate', 'span_id': 'p1v',
         'stage_id': 'database.validate', 'phase': 'database', 'seconds': 0.05},
        {'kind': 'db_query', 'workflow': 'P1', 'step': 'import.database.load', 'span_id': 'p1l',
         'op': 'COPY', 'tables': ['stops_matched', 'problems'], 'rows': 120},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'import.database.load', 'span_id': 'p1l',
         'stage_id': 'database.load', 'phase': 'database', 'seconds': 0.15},
        {'kind': 'db_query', 'workflow': 'P1', 'step': 'import.publish.swap', 'span_id': 'p1s',
         'op': 'SWAP', 'tables': ['stops_matched', 'problems']},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'import.publish.swap', 'span_id': 'p1s',
         'stage_id': 'publish.swap', 'phase': 'publish', 'seconds': 0.02},
        {'kind': 'file_io', 'workflow': 'P1', 'step': 'import.publish.analytics', 'span_id': 'p1an',
         'op': 'write', 'artifact': 'file:data/stats.json'},
        {'kind': 'pipeline_stage', 'workflow': 'P1', 'step': 'import.publish.analytics', 'span_id': 'p1an',
         'stage_id': 'publish.analytics', 'phase': 'publish', 'seconds': 0.08},
        # P3: Pipeline orchestration status file
        {'kind': 'file_io', 'workflow': 'P3', 'step': 'status-orchestration', 'span_id': 'p3s',
         'op': 'write', 'artifact': 'file:data/runtime/pipeline_status.json'},
        # W4: Problems UI -> /api/problems -> problems + stops_matched (repeated query to test dedup)
        {'kind': 'db_query', 'workflow': 'W4', 'step': 'W4.1', 'span_id': 'w4r1',
         'op': 'SELECT', 'tables': ['problems', 'stops_matched']},
        {'kind': 'db_query', 'workflow': 'W4', 'step': 'W4.1', 'span_id': 'w4r1',
         'op': 'SELECT', 'tables': ['problems']},
        {'kind': 'http_request', 'workflow': 'W4', 'step': 'W4.1', 'span_id': 'w4r1',
         'method': 'GET', 'route': '/api/problems', 'handler': 'backend/blueprints/problems.py:get_problems',
         'status': 200, 'duration_ms': 14.5},
        # Ambient plumbing noise (static assets & navbar polling) must count toward routes but stay off UI diagrams.
        {'kind': 'http_request', 'workflow': 'W4', 'step': 'W4.1', 'span_id': 'w4static',
         'method': 'GET', 'route': '/static/<path:filename>', 'handler': 'flask/app.py:<lambda>',
         'status': 200, 'duration_ms': 0.5},
        {'kind': 'http_request', 'workflow': 'W4', 'step': 'W4.1', 'span_id': 'w4poll',
         'method': 'GET', 'route': '/api/system/pipeline_status', 'handler': 'backend/blueprints/system.py:pipeline_status',
         'status': 200, 'duration_ms': 1.0},
        # Verification sweep contributes to routes/tables/coverage and sweeps[], NOT diagram workflows[].
        {'kind': 'sweep_summary', 'workflow': 'SWEEP_PROBLEMS', 'title': 'Randomized problems parity sweep',
         'summary': 'Samples 4 problems across types and checks main-map parity.',
         'backs_workflow': 'W4', 'cases_checked': 4, 'status': 'pass'},
        {'kind': 'http_request', 'workflow': 'SWEEP_PROBLEMS', 'step': 'sweep', 'span_id': 'sw1',
         'method': 'GET', 'route': '/api/lookup', 'handler': 'backend/blueprints/data.py:lookup',
         'status': 200, 'duration_ms': 3.0},
        # W9: Async CSV export task
        {'kind': 'http_request', 'workflow': 'W9', 'step': 'W9.2', 'span_id': 'w9req',
         'method': 'POST', 'route': '/api/generate_report_async',
         'handler': 'backend/blueprints/reports.py:generate_report_async', 'status': 200, 'duration_ms': 8.0},
        {'kind': 'async_task', 'workflow': 'W9', 'step': 'W9.2', 'span_id': 'w9bg', 'parent_span_id': 'w9req',
         'task_id': 'task-1', 'work': 'generate_csv_report', 'status': 'started'},
        {'kind': 'db_query', 'workflow': 'W9', 'step': 'W9.2', 'span_id': 'w9bg', 'parent_span_id': 'w9req',
         'task_id': 'task-1', 'op': 'SELECT', 'tables': ['stops_matched']},
        {'kind': 'file_io', 'workflow': 'W9', 'step': 'W9.2', 'span_id': 'w9bg', 'parent_span_id': 'w9req',
         'task_id': 'task-1', 'op': 'write', 'artifact': 'file:tmp/export.csv'},
        {'kind': 'async_task', 'workflow': 'W9', 'step': 'W9.2', 'span_id': 'w9bg', 'parent_span_id': 'w9req',
         'task_id': 'task-1', 'work': 'generate_csv_report', 'status': 'completed'},
    ])
    _write_jsonl(trace_dir / 'e2e_trace.playwright.200.jsonl', [
        {'kind': 'ui_step', 'workflow': 'W4', 'workflow_title': 'Problems review & filters',
         'workflow_summary': 'Checks that problems match the main map.',
         'workflow_invariants': ['Popup matches /api/lookup'],
         'step': 'W4.1', 'label': 'Load /problems', 'summary': 'Opens initial problem entry.',
         'screenshot': 'W4.1.jpg', 'page': '/problems', 'requests': []},
        {'kind': 'ui_step', 'workflow': 'W9', 'workflow_title': 'Async data exports',
         'step': 'W9.2', 'label': 'Run CSV export', 'page': '/data/export', 'requests': []},
    ])

    frontend_cov = {
        'schema_version': 1,
        'workflows': {
            'W4': {
                'files': {
                    'frontend/src/pages/problems.ts': [1, 2],
                    'frontend/src/pages/problems-data.ts': [5],
                    'frontend/src/components/popup-renderer.ts': [10],
                    'frontend/src/shared/dom.ts': [1],
                    'frontend/src/shared/utils.ts': [1],
                    'frontend/src/shared/constants.ts': [1],
                    'frontend/src/shared/date.ts': [1],
                },
            },
            'W9': {'files': {'frontend/src/pages/report.ts': [3]}},
        },
        'files': {
            'frontend/src/pages/problems.ts': {'executed_lines': [1, 2], 'mapped_lines': [1, 2], 'workflows': ['W4']},
            'frontend/src/pages/report.ts': {'executed_lines': [3], 'mapped_lines': [3], 'workflows': ['W9']},
            'frontend/src/pages/unused.ts': {'executed_lines': [], 'mapped_lines': [1, 2], 'workflows': []},
        },
    }
    ownership = {
        ('app', 'backend/blueprints/problems.py'): 'app.query-api',
        ('app', 'backend/blueprints/reports.py'): 'app.query-api',
        ('app', 'backend/services/async_export.py'): 'app.query-api',
        ('app', 'backend/importing/importer.py'): 'app.snapshot-publication',
        ('app', 'backend/importing/publication.py'): 'app.snapshot-publication',
        ('app', 'backend/services/stats_export.py'): 'app.query-api',
        ('app', 'backend/services/pipeline_status.py'): 'app.pipeline-orchestration',
        ('app', 'backend/services/unused_helper.py'): 'app.query-api',
        ('app', 'frontend/src/pages/problems.ts'): 'app.review-ui',
        ('app', 'frontend/src/pages/report.ts'): 'app.review-ui',
        ('app', 'frontend/src/pages/unused.ts'): 'app.review-ui',
    }
    code_map = {
        'routes': [
            {'pattern': '/api/problems', 'methods': ['GET']},
            {'pattern': '/api/lookup', 'methods': ['GET']},
            {'pattern': '/api/generate_report_async', 'methods': ['POST']},
            {'pattern': '/api/never_called', 'methods': ['GET']},
            {'pattern': '/robots.txt', 'methods': ['GET']},
            {'pattern': '/sitemap.xml', 'methods': ['GET']},
            {'pattern': '/llms.txt', 'methods': ['GET']},
        ],
    }

    report = flows.build_data_flows(
        trace_dir,
        code_map=code_map,
        ownership=ownership,
        frontend_e2e_coverage=frontend_cov,
        table_names=['stops_matched', 'problems', 'atlas_operators'],
        workflow_statuses={'W4': 'pass', 'W9': 'fail', 'SWEEP_PROBLEMS': 'pass'},
    )
    assert report is not None
    assert report['schema_version'] == 1
    assert [w['id'] for w in report['workflows']] == ['P1', 'P3', 'W4', 'W9']
    assert [s['id'] for s in report['sweeps']] == ['SWEEP_PROBLEMS']
    assert report['sweeps'][0]['backs_workflow'] == 'W4'
    assert report['sweeps'][0]['cases_checked'] == 4

    wf_by_id = {w['id']: w for w in report['workflows']}
    assert wf_by_id['P1']['group'] == 'pipeline'
    assert [s['id'] for s in wf_by_id['P1']['steps']] == ['P1.1', 'P1.2', 'P1.3', 'P1.4']
    assert wf_by_id['W4']['group'] == 'ui'
    assert wf_by_id['W4']['status'] == 'pass'
    assert wf_by_id['W4']['summary'] == 'Checks that problems match the main map.'
    assert wf_by_id['W4']['invariants'] == ['Popup matches /api/lookup']
    assert wf_by_id['W4']['steps'][0]['screenshot'] == 'W4.1.jpg'
    assert wf_by_id['W9']['status'] == 'fail'
    assert 'untracked' not in wf_by_id
    assert 'SWEEP_PROBLEMS' not in wf_by_id

    nodes = {n['id']: n for n in report['nodes']}
    edges = {e['id']: e for e in report['edges']}

    # All 5 architectural columns are represented.
    assert {n['column'] for n in report['nodes']} == {'trigger', 'ui_engine', 'contract', 'service', 'store'}

    # Static assets and ambient navbar polling stay off UI diagrams.
    assert 'http:GET /static/<path:filename>' not in nodes
    assert 'http:GET /api/system/pipeline_status' not in nodes

    # Utility & helper component TS files fold cleanly into ui:pages/problems (no cluttered extra UI boxes).
    assert not any(nid.startswith(('ui:shared/', 'ui:components/')) for nid in nodes)
    assert 'frontend/src/shared/dom.ts' in nodes['ui:pages/problems']['files']
    assert 'frontend/src/components/popup-renderer.ts' in nodes['ui:pages/problems']['files']

    # PostGIS tables collapse into clean domain stores with underlying tables listed in metadata.
    assert 'store:stops' in nodes and 'stops_matched' in nodes['store:stops']['tables']
    assert 'store:problems' in nodes and 'problems' in nodes['store:problems']['tables']
    prob_edge = edges['svc:backend/blueprints/problems.py->store:problems:db_read']
    assert prob_edge['count'] == 2
    assert prob_edge['workflows'] == ['W4']

    # Zero skip-column pipeline edges cutting through Result Bundle v1.
    assert 'import:validate->svc:backend/importing/importer.py:pipeline_contract' not in edges
    assert 'import:validate->contract:result-bundle-v1:pipeline_contract' in edges
    assert 'contract:result-bundle-v1->svc:backend/importing/importer.py:pipeline_contract' in edges

    # W9 async task wires blueprint -> async_export.py -> store:stops & export.csv.
    async_edge = edges['svc:backend/blueprints/reports.py->svc:backend/services/async_export.py:async_task']
    assert async_edge['label'] == 'generate_csv_report'
    assert async_edge['count'] == 2
    assert 'svc:backend/services/async_export.py->store:stops:db_read' in edges
    assert 'svc:backend/services/async_export.py->file:tmp/export.csv:file_write' in edges
    assert nodes['file:tmp/export.csv']['kind'] == 'export'

    # Guardrail badges attach to key nodes.
    assert '20% drop guard' in nodes['import:validate']['guardrails']
    assert 'atomic schema swap' in nodes['import:swap']['guardrails']
    assert 'O(1) SQL budget' in nodes['http:GET /api/problems']['guardrails']

    # Shared spine hubs & domain stores are promoted to hubs.
    assert 'contract:result-bundle-v1' in report['hubs']
    assert 'store:stops' in report['hubs']
    assert 'file:data/stats.json' in report['hubs']
    assert 'file:data/runtime/pipeline_status.json' in report['hubs']

    # Blind spots include routes exercised by sweeps (so /api/lookup is NOT listed as unexercised).
    assert report['blind_spots']['unexercised_routes'] == ['GET /api/never_called']
    assert report['blind_spots']['unexercised_tables'] == ['atlas_operators']
    assert 'backend/services/unused_helper.py' in report['blind_spots']['unexercised_files']
    assert 'frontend/src/pages/unused.ts' in report['blind_spots']['unexercised_files']
    assert 'backend/blueprints/problems.py' not in report['blind_spots']['unexercised_files']


def test_build_workflow_coverage_classifies_all_four_quadrants():
    ownership = {
        ('app', 'backend/q1_core.py'): 'app.query-api',
        ('app', 'backend/q2_live_only.py'): 'app.query-api',
        ('app', 'backend/q3_unit_only.py'): 'app.query-api',
        ('app', 'backend/q4_dead.py'): 'app.query-api',
        ('app', 'frontend/src/pages/q1.ts'): 'app.review-ui',
        ('app', 'frontend/src/pages/q2.ts'): 'app.review-ui',
        ('engine', 'src/osm_public_transport_matcher/core/match.py'): 'engine.core-matching',
    }
    unit_py = {
        'meta': {'branch_coverage': True},
        'files': {
            'backend/q1_core.py': {'executed_lines': [1, 2, 3], 'missing_lines': [4], 'summary': {'num_statements': 4, 'covered_lines': 3}},
            'backend/q2_live_only.py': {'executed_lines': [], 'missing_lines': [1, 2], 'summary': {'num_statements': 2, 'covered_lines': 0}},
            'backend/q3_unit_only.py': {'executed_lines': [1, 2], 'missing_lines': [], 'summary': {'num_statements': 2, 'covered_lines': 2}},
            'backend/q4_dead.py': {'executed_lines': [], 'missing_lines': [1, 2], 'summary': {'num_statements': 2, 'covered_lines': 0}},
        },
    }
    unit_eng = {
        'meta': {'branch_coverage': True},
        'files': {
            'src/osm_public_transport_matcher/core/match.py': {
                'executed_lines': [1, 2], 'missing_lines': [], 'summary': {'num_statements': 2, 'covered_lines': 2},
            },
        },
    }
    unit_js = {
        '/workspace/app/frontend/src/pages/q1.ts': {
            'statementMap': {'0': {'start': {'line': 1}}, '1': {'start': {'line': 2}}},
            's': {'0': 1, '1': 0},
        },
        '/workspace/app/frontend/src/pages/q2.ts': {
            'statementMap': {'0': {'start': {'line': 1}}, '1': {'start': {'line': 2}}},
            's': {'0': 0, '1': 0},
        },
    }
    e2e_py = {
        'meta': {'branch_coverage': True, 'show_contexts': True},
        'files': {
            'backend/q1_core.py': {
                'executed_lines': [1, 2, 3], 'missing_lines': [4],
                'summary': {'num_statements': 4, 'covered_lines': 3},
                'contexts': {'1': [''], '2': ['e2e:W4'], '3': ['e2e:W4', 'e2e:W8']},
            },
            'backend/q2_live_only.py': {
                'executed_lines': [1, 2], 'missing_lines': [],
                'summary': {'num_statements': 2, 'covered_lines': 2},
                'contexts': {'1': ['e2e:W2'], '2': ['e2e:W2']},
            },
            # Import-time empty context only -> must NOT count as E2E workflow hit!
            'backend/q3_unit_only.py': {
                'executed_lines': [1], 'missing_lines': [2],
                'summary': {'num_statements': 2, 'covered_lines': 1},
                'contexts': {'1': ['']},
            },
            'backend/q4_dead.py': {
                'executed_lines': [], 'missing_lines': [1, 2],
                'summary': {'num_statements': 2, 'covered_lines': 0},
                'contexts': {},
            },
        },
    }
    e2e_fe = {
        'schema_version': 1,
        'workflows': {},
        'files': {
            'frontend/src/pages/q1.ts': {'executed_lines': [1, 2], 'mapped_lines': [1, 2], 'workflows': ['W4']},
            'frontend/src/pages/q2.ts': {'executed_lines': [1], 'mapped_lines': [1, 2], 'workflows': ['W2']},
        },
    }

    cov = flows.build_workflow_coverage(
        ownership=ownership,
        unit_python_coverage=unit_py,
        unit_engine_coverage=unit_eng,
        unit_js_coverage=unit_js,
        e2e_python_coverage=e2e_py,
        e2e_frontend_coverage=e2e_fe,
    )
    assert cov is not None
    assert cov['schema_version'] == 1
    assert cov['summary'] == {
        'Q1_verified_core': 2,
        'Q2_under_guarded_live': 2,
        'Q3_defensive_guard': 2,
        'Q4_dead_or_unexercised': 1,
    }
    by_file = {row['file']: row for row in cov['files']}
    assert by_file['backend/q1_core.py']['quadrant'] == 'Q1_verified_core'
    assert by_file['backend/q1_core.py']['e2e_lines_hit'] == 2
    assert by_file['backend/q1_core.py']['e2e_pct'] == 50.0
    assert by_file['backend/q1_core.py']['unit_pct'] == 75.0
    assert by_file['backend/q1_core.py']['workflows'] == ['W4', 'W8']
    assert by_file['backend/q2_live_only.py']['quadrant'] == 'Q2_under_guarded_live'
    assert by_file['backend/q3_unit_only.py']['quadrant'] == 'Q3_defensive_guard'
    assert by_file['backend/q3_unit_only.py']['e2e_lines_hit'] == 0
    assert by_file['backend/q4_dead.py']['quadrant'] == 'Q4_dead_or_unexercised'
    assert by_file['frontend/src/pages/q1.ts']['quadrant'] == 'Q1_verified_core'
    assert by_file['frontend/src/pages/q2.ts']['quadrant'] == 'Q2_under_guarded_live'
    assert by_file['src/osm_public_transport_matcher/core/match.py']['quadrant'] == 'Q3_defensive_guard'
