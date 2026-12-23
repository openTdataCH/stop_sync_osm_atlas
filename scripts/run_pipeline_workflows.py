#!/usr/bin/env python3
"""Run backend pipeline E2E workflows (P1–P3) with runtime tracing enabled.

Invoked in CI and locally against a disposable PostGIS database before the
Playwright suite:
- P1 (pipeline.full): runs the matching engine CLI subprocess on a Swiss
  fixture, captures JSONL progress events, and imports the bundle into PostGIS.
- P2 (pipeline.rollback): verifies invalid bundles and >20% drop-guard refusals
  preserve the active published snapshot untouched.
- P3 (pipeline.orchestration): exercises pipeline_state_store, pipeline_progress
  event reduction, and pipeline_status in an isolated runtime state directory.
"""
from __future__ import annotations

import argparse
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _start_coverage(coverage_file: Path | None) -> Any | None:
    if coverage_file is None:
        return None
    try:
        import coverage
    except ImportError:
        return None
    coverage_file.parent.mkdir(parents=True, exist_ok=True)
    if coverage_file.exists():
        coverage_file.unlink()
    cov = coverage.Coverage(branch=True, source=['backend'], data_file=str(coverage_file))
    cov.erase()
    cov.start()
    return cov


def _engine_cli_command(engine_python: str, fixture: Path, bundle_out: Path) -> list[str]:
    if Path(engine_python).name == 'osm-public-transport-matcher':
        cmd = [engine_python]
    else:
        cmd = [engine_python, '-m', 'osm_public_transport_matcher.cli']
    cmd.extend([
        'swiss',
        '--source', str(fixture / 'stops_ATLAS.csv'),
        '--osm', str(fixture / 'osm.xml'),
    ])
    processed = fixture / 'processed'
    if processed.exists():
        cmd.extend(['--processed', str(processed)])
    gtfs = fixture / 'gtfs'
    if gtfs.exists():
        cmd.extend(['--gtfs', str(gtfs)])
    cmd.extend(['--output', str(bundle_out)])
    return cmd


def _parse_engine_progress(stdout: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except ValueError:
            continue
        if isinstance(payload, dict) and 'progress_schema_version' in payload:
            events.append(payload)
    return events


def _published_snapshot() -> tuple[str | None, dict[str, Any] | None, int]:
    from sqlalchemy import text
    from backend.importing.session import session as import_session

    try:
        row = import_session.execute(
            text('SELECT run_id, manifest FROM dataset_publication WHERE id = 1')
        ).first()
        stop_count = int(import_session.execute(text('SELECT count(*) FROM stops_matched')).scalar() or 0)
        if row is None:
            return None, None, stop_count
        return row[0], row[1], stop_count
    finally:
        import_session.rollback()


def _run_p1(
    engine_python: str,
    fixture: Path,
    bundle_out: Path,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[dict[str, Any]]]:
    from backend.importing.importer import import_bundle
    from backend.services import data_meta
    from backend.services.e2e_trace import (
        record_file_io,
        record_pipeline_stage,
        switch_coverage_context,
        trace_context,
    )
    from backend.services.stats_export import refresh_stats_metadata
    from backend.services.time_utils import format_zurich_timestamp, get_zurich_now
    from backend.version import engine_dir

    switch_coverage_context('P1')
    prev_workflow = os.environ.get('E2E_WORKFLOW')
    os.environ['E2E_WORKFLOW'] = 'P1'
    try:
        if bundle_out.exists():
            shutil.rmtree(bundle_out)
        bundle_out.parent.mkdir(parents=True, exist_ok=True)

        with trace_context(workflow='P1', step='engine.match'):
            for input_name in ('stops_ATLAS.csv', 'osm.xml', 'gtfs'):
                candidate = fixture / input_name
                if candidate.exists():
                    record_file_io('read', candidate)

            env = os.environ.copy()
            for secret_key in ('DATABASE_URI', 'SECRET_KEY', 'FLASK_SECRET_KEY'):
                env.pop(secret_key, None)
            engine_src = engine_dir() / 'src'
            if engine_src.is_dir():
                existing = env.get('PYTHONPATH', '')
                parts = [str(engine_src)] + ([existing] if existing else [])
                env['PYTHONPATH'] = os.pathsep.join(parts)

            command = _engine_cli_command(engine_python, fixture, bundle_out)
            completed = subprocess.run(command, env=env, capture_output=True, text=True)
            if completed.returncode != 0:
                raise RuntimeError(
                    f'Engine CLI failed (exit {completed.returncode}): {completed.stderr.strip() or completed.stdout.strip()}'
                )

            engine_events = _parse_engine_progress(completed.stdout)
            stage_phases: dict[str, str] = {}
            for event in engine_events:
                if event.get('event') == 'pipeline_plan':
                    for spec in event.get('stages') or []:
                        if isinstance(spec, dict) and spec.get('id') and spec.get('phase'):
                            stage_phases[str(spec['id'])] = str(spec['phase'])
                elif event.get('event') in ('stage_finished', 'stage_outcome') and event.get('stage_id'):
                    stage_id = str(event['stage_id'])
                    phase = stage_phases.get(stage_id, stage_id.split('.', 1)[0])
                    record_pipeline_stage(stage_id, phase, event.get('seconds'))

            manifest_path = bundle_out / 'manifest.json'
            if not manifest_path.is_file():
                raise RuntimeError(f'Engine did not write manifest.json in {bundle_out}')
            record_file_io('write', bundle_out, artifact='contract:result-bundle-v1')

        import_stage_events: list[dict[str, Any]] = []
        with trace_context(workflow='P1', step='import.bundle'):
            manifest = import_bundle(bundle_out, stage_event_callback=import_stage_events.append)
            timestamp = format_zurich_timestamp(get_zurich_now())
            data_meta.update_data_meta(
                last_pipeline_data_import_ended_at=timestamp,
                active_run_id=manifest['run_id'],
                result_schema_version=manifest['schema_version'],
            )
            refresh_stats_metadata()
            run_id, _, stop_count = _published_snapshot()
            if run_id != manifest['run_id'] or stop_count <= 0:
                raise RuntimeError(f'P1 post-import verification failed: run_id={run_id!r}, stops={stop_count}')

        return manifest, engine_events, import_stage_events
    finally:
        if prev_workflow is None:
            os.environ.pop('E2E_WORKFLOW', None)
        else:
            os.environ['E2E_WORKFLOW'] = prev_workflow


def _run_p2() -> None:
    from backend.importing.bundle import InvalidBundle
    from backend.importing.importer import check_against_published, import_bundle
    from backend.services.e2e_trace import record_pipeline_stage, switch_coverage_context, trace_context

    switch_coverage_context('P2')
    prev_workflow = os.environ.get('E2E_WORKFLOW')
    os.environ['E2E_WORKFLOW'] = 'P2'
    try:
        with trace_context(workflow='P2', step='bad-bundle'):
            before_run_id, published_manifest, before_stops = _published_snapshot()
            if not before_run_id or not published_manifest or before_stops <= 0:
                raise RuntimeError('P2 requires an active snapshot published by P1')

            with tempfile.TemporaryDirectory(prefix='e2e-p2-bad-bundle-') as bad_dir:
                (Path(bad_dir) / 'manifest.json').write_text(
                    json.dumps({'schema_version': 999, 'run_id': 'bad-run'}),
                    encoding='utf-8',
                )
                try:
                    import_bundle(Path(bad_dir))
                except InvalidBundle:
                    pass
                else:
                    raise RuntimeError('P2 expected InvalidBundle for malformed bundle')

        with trace_context(workflow='P2', step='drop-guard'):
            record_pipeline_stage('database.validate', 'import')
            dropped = copy.deepcopy(published_manifest)
            dropped['files']['source_stops']['rows'] = 0
            try:
                check_against_published(dropped, published_manifest, 20.0)
            except ValueError as exc:
                if 'Refused to publish' not in str(exc):
                    raise
            else:
                raise RuntimeError('P2 expected drop-guard refusal for >20% source_stops collapse')

            after_run_id, _, after_stops = _published_snapshot()
            if after_run_id != before_run_id or after_stops != before_stops:
                raise RuntimeError(
                    f'P2 mutated published snapshot: before=({before_run_id}, {before_stops}), '
                    f'after=({after_run_id}, {after_stops})'
                )
    finally:
        if prev_workflow is None:
            os.environ.pop('E2E_WORKFLOW', None)
        else:
            os.environ['E2E_WORKFLOW'] = prev_workflow


def _run_p3(
    engine_events: list[dict[str, Any]],
    import_stage_events: list[dict[str, Any]],
) -> None:
    from backend.services import pipeline_status
    from backend.services.e2e_trace import switch_coverage_context, trace_context
    from backend.services.pipeline_progress import PROGRESS_SCHEMA_VERSION

    switch_coverage_context('P3')
    prev_state_dir = os.environ.get('STATE_DIR')
    with tempfile.TemporaryDirectory(prefix='e2e-p3-state-') as isolated_state:
        os.environ['STATE_DIR'] = isolated_state
        token: str | None = None
        try:
            with trace_context(workflow='P3', step='status-orchestration'):
                token = pipeline_status.acquire_run_lock(ttl_seconds=60)
                if not token:
                    raise RuntimeError('P3 could not acquire isolated pipeline run lock')
                run_id = pipeline_status.start_run(
                    trigger='manual',
                    initial_phase='source_check',
                    message='Checking source freshness',
                )
                for event in engine_events:
                    pipeline_status.record_progress_event(event, owner='engine', run_id=run_id)
                for event in import_stage_events:
                    pipeline_status.record_progress_event(
                        {**event, 'progress_schema_version': PROGRESS_SCHEMA_VERSION},
                        run_id=run_id,
                    )
                pipeline_status.refresh_run_lock(token, ttl_seconds=60)
                pipeline_status.finish_success(run_id=run_id)
                final_status = pipeline_status.get_status()
                if final_status.get('status') != 'idle' or not final_status.get('dataset_published'):
                    raise RuntimeError(f'P3 unexpected final pipeline status: {final_status}')
                if final_status.get('stage_states', {}).get('publish', {}).get('status') != 'complete':
                    raise RuntimeError(f'P3 publish stage did not complete: {final_status.get("stage_states")}')
        finally:
            if token is not None:
                pipeline_status.release_run_lock(token)
            if prev_state_dir is None:
                os.environ.pop('STATE_DIR', None)
            else:
                os.environ['STATE_DIR'] = prev_state_dir


def main() -> None:
    parser = argparse.ArgumentParser(description='Run P1–P3 backend pipeline workflows with E2E tracing.')
    parser.add_argument(
        '--engine-python',
        default=os.getenv('ENGINE_PYTHON') or sys.executable,
        help='Python interpreter (or osm-public-transport-matcher binary) for the matching engine',
    )
    parser.add_argument(
        '--fixture',
        type=Path,
        default=ROOT / 'tests' / 'fixtures' / 'e2e-swiss',
        help='Directory containing Swiss fixture inputs (stops_ATLAS.csv, osm.xml, processed/, gtfs/)',
    )
    parser.add_argument(
        '--bundle-out',
        type=Path,
        default=Path(tempfile.gettempdir()) / 'e2e-pipeline-bundle',
        help='Output directory for the generated engine result bundle',
    )
    parser.add_argument(
        '--trace-dir',
        type=Path,
        default=Path(os.getenv('E2E_TRACE_DIR') or os.getenv('STATE_DIR') or (ROOT / 'data' / 'runtime')),
        help='Directory where e2e_trace.<pid>.jsonl will be written',
    )
    parser.add_argument(
        '--coverage-file',
        type=Path,
        default=None,
        help='Optional coverage.py data file to record branch coverage under e2e:P1..P3 contexts',
    )
    args = parser.parse_args()

    trace_dir = args.trace_dir.resolve()
    trace_dir.mkdir(parents=True, exist_ok=True)
    os.environ['E2E_TRACE'] = '1'
    os.environ['E2E_TRACE_DIR'] = str(trace_dir)

    cov = _start_coverage(args.coverage_file)
    try:
        import backend.models  # noqa: F401 -- registers SQLAlchemy tables for tracing
        from backend.extensions import db
        from backend.services.e2e_trace import install_sqlalchemy_trace

        install_sqlalchemy_trace(db.Model.metadata.tables.keys())
        fixture = args.fixture.resolve()
        bundle_out = args.bundle_out.resolve()

        manifest, engine_events, import_stage_events = _run_p1(args.engine_python, fixture, bundle_out)
        _run_p2()
        _run_p3(engine_events, import_stage_events)
        print(
            f'Pipeline workflows P1–P3 passed (run_id={manifest["run_id"]}, '
            f'engine_events={len(engine_events)}, import_events={len(import_stage_events)})'
        )
    finally:
        if cov is not None:
            cov.stop()
            cov.save()


if __name__ == '__main__':
    main()
