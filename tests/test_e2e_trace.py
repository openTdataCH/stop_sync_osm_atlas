"""Unit tests for opt-in runtime E2E tracing (``backend/services/e2e_trace.py``)."""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from sqlalchemy import create_engine, text

from backend.app import create_app
from backend.services import async_export, e2e_trace


def _read_trace_events(trace_dir: Path) -> list[dict]:
    trace_file = trace_dir / f'e2e_trace.{os.getpid()}.jsonl'
    if not trace_file.exists():
        return []
    return [json.loads(line) for line in trace_file.read_text(encoding='utf-8').splitlines() if line.strip()]


def test_disabled_mode_is_a_noop(monkeypatch, tmp_path):
    monkeypatch.delenv('E2E_TRACE', raising=False)
    monkeypatch.setenv('E2E_TRACE_DIR', str(tmp_path))

    assert e2e_trace.is_enabled() is False
    with e2e_trace.trace_context(workflow='W1', step='load') as ctx:
        assert ctx == {}
        e2e_trace.emit_event('http_request', status=200)
        e2e_trace.record_file_io('read', tmp_path / 'stats.json')
        e2e_trace.record_bulk_copy('stops_matched', 10, schema='import_test')
        e2e_trace.record_pipeline_stage('database.load', 'database', 0.25)
        e2e_trace.record_async_task('task-1', 'export', 'started')

    assert list(tmp_path.iterdir()) == []


def test_normalize_artifact_path_canonicalizes_known_and_temp_paths():
    assert e2e_trace.normalize_artifact_path('contract:result-bundle-v1') == 'contract:result-bundle-v1'
    assert e2e_trace.normalize_artifact_path('/app/data/stats.json') == 'file:data/stats.json'
    assert e2e_trace.normalize_artifact_path('/app/data/data_meta.json') == 'file:data/data_meta.json'
    assert e2e_trace.normalize_artifact_path('data/gtfs_atlas_stats.json') == 'file:data/gtfs_atlas_stats.json'
    assert e2e_trace.normalize_artifact_path('/var/state/pipeline_status.json') == 'file:data/runtime/pipeline_status.json'
    assert e2e_trace.normalize_artifact_path('/var/state/pipeline_lock.json') == 'file:data/runtime/pipeline_lock.json'
    assert e2e_trace.normalize_artifact_path('/tmp/state/tasks_progress.json') == 'file:data/runtime/tasks_store.json'
    assert e2e_trace.normalize_artifact_path('/tmp/state/tasks_completed.json') == 'file:data/runtime/tasks_store.json'
    assert e2e_trace.normalize_artifact_path('documentation/generated/stats_summary.pdf') == 'file:docs/stats_summary.pdf'
    assert e2e_trace.normalize_artifact_path(
        'documentation/generated/stop_sync_osm_atlas_documentation.pdf'
    ) == 'file:docs/documentation.pdf'
    assert e2e_trace.normalize_artifact_path('/tmp/distance_operator_asc_12345678.csv') == 'file:tmp/export.csv'
    assert e2e_trace.normalize_artifact_path('/tmp/stats_summary_12345678.pdf') == 'file:tmp/export.pdf'


def test_trace_context_nests_and_resets_cleanly(monkeypatch, tmp_path):
    monkeypatch.setenv('E2E_TRACE', '1')
    monkeypatch.setenv('E2E_TRACE_DIR', str(tmp_path))

    with e2e_trace.trace_context(workflow='P1', step='outer') as outer:
        e2e_trace.record_bulk_copy('stops_matched', 42, schema='import_abc')
        with e2e_trace.trace_context(step='inner', task_id='t-1') as inner:
            assert inner['workflow'] == 'P1'
            assert inner['parent_span_id'] == outer['span_id']
            assert inner['task_id'] == 't-1'
            e2e_trace.record_pipeline_stage('database.load', 'database', 1.25)

    assert e2e_trace.current_context()['workflow'] == 'untracked'
    assert e2e_trace.current_context()['parent_span_id'] is None

    events = _read_trace_events(tmp_path)
    assert len(events) == 2
    assert events[0]['kind'] == 'db_query'
    assert events[0]['op'] == 'COPY'
    assert events[0]['tables'] == ['stops_matched']
    assert events[0]['rows'] == 42
    assert events[0]['workflow'] == 'P1'
    assert events[0]['step'] == 'outer'
    assert events[1]['kind'] == 'pipeline_stage'
    assert events[1]['stage_id'] == 'database.load'
    assert events[1]['phase'] == 'database'
    assert events[1]['seconds'] == 1.25
    assert events[1]['parent_span_id'] == events[0]['span_id']
    assert events[1]['task_id'] == 't-1'


def test_sqlalchemy_trace_classifies_ops_strips_staging_schema_and_ignores_noise(monkeypatch, tmp_path):
    monkeypatch.setenv('E2E_TRACE', '1')
    monkeypatch.setenv('E2E_TRACE_DIR', str(tmp_path))

    known = {'stops_matched', 'atlas_stops', 'problems', 'dataset_publication'}
    assert e2e_trace.classify_sql('SELECT 1', known) is None
    assert e2e_trace.classify_sql("SET LOCAL lock_timeout = '3s'", known) is None
    assert e2e_trace.classify_sql('SELECT pg_advisory_xact_lock(784369152)', known) is None
    assert e2e_trace.classify_sql(
        'CREATE TABLE "import_abc"."stops_matched" (id INTEGER)', known
    ) == ('DDL', ['stops_matched'])
    assert e2e_trace.classify_sql(
        'ALTER TABLE "import_abc"."stops_matched" SET SCHEMA public', known
    ) == ('SWAP', ['stops_matched'])
    assert e2e_trace.classify_sql(
        'LOCK TABLE public."atlas_stops", public."stops_matched" IN ACCESS EXCLUSIVE MODE', known
    ) == ('SWAP', ['atlas_stops', 'stops_matched'])
    assert e2e_trace.classify_sql(
        "SELECT * FROM stops_matched WHERE stop_type = 'problems'", known
    ) == ('SELECT', ['stops_matched'])

    e2e_trace.install_sqlalchemy_trace(known)
    engine = create_engine('sqlite://')
    try:
        with e2e_trace.trace_context(workflow='P1', step='sql-check'):
            with engine.begin() as conn:
                conn.execute(text('CREATE TABLE stops_matched (id INTEGER PRIMARY KEY, stop_type TEXT)'))
                conn.execute(text("INSERT INTO stops_matched (id, stop_type) VALUES (1, 'problems')"))
                conn.execute(text("SELECT id FROM stops_matched WHERE stop_type = 'problems'")).all()
                conn.execute(text("UPDATE stops_matched SET stop_type = 'matched' WHERE id = 1"))
                conn.execute(text('DELETE FROM stops_matched WHERE id = 1'))
                conn.execute(text('SELECT 1')).scalar()
    finally:
        engine.dispose()

    db_events = [e for e in _read_trace_events(tmp_path) if e['kind'] == 'db_query']
    assert [(e['op'], e['tables']) for e in db_events] == [
        ('DDL', ['stops_matched']),
        ('INSERT', ['stops_matched']),
        ('SELECT', ['stops_matched']),
        ('UPDATE', ['stops_matched']),
        ('DELETE', ['stops_matched']),
    ]


def test_flask_request_tracing_propagates_headers_and_resets_context(monkeypatch, tmp_path):
    monkeypatch.setenv('E2E_TRACE', '1')
    monkeypatch.setenv('E2E_TRACE_DIR', str(tmp_path))
    monkeypatch.setenv('RATELIMIT_ENABLED', 'false')

    app = create_app()
    app.config['TESTING'] = True
    assert app.config['RATELIMIT_ENABLED'] is False

    # Confirm a subsequent app without RATELIMIT_ENABLED=false re-enables rate limiting
    # on the module-global Flask-Limiter singleton.
    from backend.extensions import limiter

    assert limiter.enabled is False
    monkeypatch.delenv('RATELIMIT_ENABLED', raising=False)
    re_enabled_app = create_app()
    assert re_enabled_app.config['RATELIMIT_ENABLED'] is True
    assert limiter.enabled is True

    monkeypatch.setenv('RATELIMIT_ENABLED', 'false')
    app = create_app()
    app.config['TESTING'] = True

    client = app.test_client()
    response = client.get(
        '/api/exports/task-99/progress',
        headers={'X-E2E-Workflow': 'W8', 'X-E2E-Step': 'poll-export'},
    )
    assert response.status_code == 404
    assert e2e_trace.current_context()['workflow'] == 'untracked'

    http_events = [e for e in _read_trace_events(tmp_path) if e['kind'] == 'http_request']
    assert len(http_events) == 1
    event = http_events[0]
    assert event['workflow'] == 'W8'
    assert event['step'] == 'poll-export'
    assert event['method'] == 'GET'
    assert event['route'] == '/api/exports/<task_id>/progress'
    assert event['endpoint'] == 'reports.export_progress'
    assert event['handler'] == 'backend/blueprints/reports.py:export_progress'
    assert event['status'] == 404
    assert event['task_id'] == 'task-99'
    assert event['duration_ms'] >= 0


def test_async_export_thread_inherits_workflow_and_cleanup_stays_isolated(monkeypatch, tmp_path):
    monkeypatch.setenv('E2E_TRACE', '1')
    monkeypatch.setenv('E2E_TRACE_DIR', str(tmp_path))
    monkeypatch.setattr(async_export, 'cleanup_stale_tasks', lambda: 0)

    cleanup_seen: dict[str, str | None] = {}
    cleanup_done = threading.Event()

    def fake_periodic_cleanup() -> None:
        cleanup_seen.update(e2e_trace.current_context())
        cleanup_done.set()

    monkeypatch.setattr(async_export, '_periodic_cleanup', fake_periodic_cleanup)
    monkeypatch.setattr(async_export, '_cleanup_thread', None)

    export_file = tmp_path / 'sample_export.csv'

    def write_csv(_task_id: str) -> tuple[str, str]:
        export_file.write_text('a,b\n1,2\n', encoding='utf-8')
        return str(export_file), 'sample_export.csv'

    app = create_app()
    app.config['TESTING'] = True
    with app.app_context():
        with e2e_trace.trace_context(workflow='W9', step='export-csv'):
            task_id = async_export.start_task(write_csv)
            for _ in range(200):
                progress = async_export.get_progress(task_id)
                events = _read_trace_events(tmp_path)
                done_recorded = any(
                    e['kind'] == 'async_task' and e['task_id'] == task_id and e['status'] == 'completed'
                    for e in events
                )
                if progress and progress.get('status') == 'completed' and done_recorded:
                    break
                time.sleep(0.02)
            assert async_export.get_progress(task_id)['status'] == 'completed'
            assert cleanup_done.wait(5)

    assert cleanup_seen.get('workflow') == 'untracked'

    events = _read_trace_events(tmp_path)
    task_events = [e for e in events if e['kind'] == 'async_task' and e['task_id'] == task_id]
    assert [e['status'] for e in task_events] == ['started', 'completed']
    assert all(e['workflow'] == 'W9' and e['step'] == 'export-csv' for e in task_events)
    assert any(
        e['kind'] == 'file_io' and e['op'] == 'write' and e['workflow'] == 'W9' and e['task_id'] == task_id
        for e in events
    )
