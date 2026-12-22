"""Opt-in runtime tracer activated exclusively when ``E2E_TRACE=1``.

Records structured JSONL telemetry for HTTP requests, SQLAlchemy queries,
bulk COPY loads, file artifact I/O, async export tasks, and pipeline stages.
When ``E2E_TRACE`` is not ``'1'``, every public helper is a fast no-op.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
import inspect
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import time
from typing import Any, Iterable, Iterator
import uuid

_REPO_ROOT = Path(__file__).resolve().parents[2]
_WRITE_LOCK = threading.Lock()
_SQL_LOCK = threading.Lock()

_trace_context: ContextVar[dict[str, str | None]] = ContextVar('e2e_trace_context', default={})
_KNOWN_TABLES: set[str] = set()
_SQLALCHEMY_INSTALLED = False

_NAMED_ARTIFACTS: dict[str, str] = {
    'stats.json': 'file:data/stats.json',
    'data_meta.json': 'file:data/data_meta.json',
    'gtfs_atlas_stats.json': 'file:data/gtfs_atlas_stats.json',
    'pipeline_status.json': 'file:data/runtime/pipeline_status.json',
    'pipeline_lock.json': 'file:data/runtime/pipeline_lock.json',
    'tasks_progress.json': 'file:data/runtime/tasks_store.json',
    'tasks_completed.json': 'file:data/runtime/tasks_store.json',
    'stats_summary.pdf': 'file:docs/stats_summary.pdf',
    'stop_sync_osm_atlas_documentation.pdf': 'file:docs/documentation.pdf',
}

_SQL_COMMENT_RE = re.compile(r'/\*.*?\*/|--[^\n]*', re.DOTALL)
_SQL_STRING_LITERAL_RE = re.compile(r"'(?:''|[^'])*'")
_SQL_IGNORED_RE = re.compile(
    r'^(?:SELECT\s+1(?:\s*;)?$|SET\s+(?:LOCAL\s+)?|SELECT\s+pg_(?:try_)?advisory_'
    r'|BEGIN\b|COMMIT\b|ROLLBACK\b|SAVEPOINT\b|RELEASE\b)',
    re.IGNORECASE,
)
_SQL_SWAP_RE = re.compile(
    r'^(?:ALTER\s+TABLE\b.*\bSET\s+SCHEMA\b|LOCK\s+TABLE\b)',
    re.IGNORECASE | re.DOTALL,
)
_SQL_IDENT_RE = re.compile(r'"([A-Za-z_]\w*)"|\b([A-Za-z_]\w*)\b')
_SQL_LEAD_OP = {
    'SELECT': 'SELECT',
    'WITH': 'SELECT',
    'INSERT': 'INSERT',
    'UPDATE': 'UPDATE',
    'DELETE': 'DELETE',
    'CREATE': 'DDL',
    'ALTER': 'DDL',
    'DROP': 'DDL',
    'ANALYZE': 'DDL',
    'TRUNCATE': 'DDL',
}


def is_enabled() -> bool:
    """Return True only when runtime E2E tracing is explicitly opted in."""
    return os.getenv('E2E_TRACE') == '1'


def current_context() -> dict[str, str | None]:
    """Return a copy of the active trace context for the current execution span."""
    ctx = _trace_context.get()
    if not ctx:
        return {
            'workflow': 'untracked',
            'step': 'untracked',
            'span_id': '',
            'parent_span_id': None,
            'task_id': None,
        }
    return dict(ctx)


@contextmanager
def trace_context(
    workflow: str | None = None,
    step: str | None = None,
    task_id: str | None = None,
) -> Iterator[dict[str, str | None]]:
    """Push a nested trace span onto the ContextVar and restore cleanly on exit."""
    if not is_enabled():
        yield {}
        return
    parent = _trace_context.get()
    next_ctx: dict[str, str | None] = {
        'workflow': workflow if workflow is not None else parent.get('workflow') or 'untracked',
        'step': step if step is not None else parent.get('step') or 'untracked',
        'span_id': uuid.uuid4().hex[:12],
        'parent_span_id': parent.get('span_id') or None,
        'task_id': task_id if task_id is not None else parent.get('task_id'),
    }
    token = _trace_context.set(next_ctx)
    try:
        yield dict(next_ctx)
    finally:
        _trace_context.reset(token)


def switch_coverage_context(workflow: str) -> None:
    """Switch active coverage.py dynamic context to ``e2e:<workflow>`` when running under coverage."""
    if not is_enabled():
        return
    try:
        import coverage

        cov = coverage.Coverage.current()
        if cov is not None:
            cov.switch_context(f'e2e:{workflow}')
    except Exception:
        return


def _trace_file_path() -> Path:
    base = os.getenv('E2E_TRACE_DIR') or os.getenv('STATE_DIR') or os.path.join('data', 'runtime')
    return Path(base) / f'e2e_trace.{os.getpid()}.jsonl'


def emit_event(kind: str, **fields: Any) -> None:
    """Append one JSON event line to the per-process trace file."""
    if not is_enabled():
        return
    ctx = current_context()
    payload: dict[str, Any] = {
        'ts': datetime.now(timezone.utc).isoformat(),
        'pid': os.getpid(),
        'kind': kind,
        'workflow': ctx['workflow'],
        'step': ctx['step'],
        'span_id': ctx['span_id'],
        'parent_span_id': ctx['parent_span_id'],
        'task_id': ctx['task_id'],
    }
    for key, value in fields.items():
        if key == 'task_id' and value is None and payload['task_id'] is not None:
            continue
        payload[key] = value
    line = json.dumps(payload, default=str, separators=(',', ':')) + '\n'
    target = _trace_file_path()
    try:
        with _WRITE_LOCK:
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('a', encoding='utf-8') as handle:
                handle.write(line)
                handle.flush()
    except OSError:
        return


def normalize_artifact_path(path: str | Path) -> str:
    """Collapse dynamic filesystem paths into stable canonical artifact IDs."""
    raw = str(path)
    if raw.startswith(('contract:', 'file:')):
        return raw
    normalized = raw.replace('\\', '/')
    name = Path(normalized).name
    if name in _NAMED_ARTIFACTS:
        return _NAMED_ARTIFACTS[name]
    suffix = Path(normalized).suffix.lower()
    if suffix in ('.csv', '.pdf'):
        tmp_root = Path(tempfile.gettempdir()).as_posix().rstrip('/')
        in_temp = (
            normalized.startswith('/tmp/')
            or '/tmp/' in normalized
            or normalized.startswith(f'{tmp_root}/')
            or '/var/folders/' in normalized
        )
        if in_temp:
            return f'file:tmp/export{suffix}'
    try:
        rel = Path(raw).resolve().relative_to(_REPO_ROOT).as_posix()
        return f'file:{rel}'
    except (OSError, ValueError):
        return f'file:{name or normalized}'


def record_file_io(op: str, path: str | Path, *, artifact: str | None = None) -> None:
    """Record a read, write, or delete of a canonical file or contract artifact."""
    if not is_enabled():
        return
    emit_event('file_io', op=op, artifact=normalize_artifact_path(artifact or path))


def record_bulk_copy(table: str, rows: int, schema: str | None = None) -> None:
    """Record a PostgreSQL COPY bulk load into a staged table."""
    if not is_enabled():
        return
    extra: dict[str, Any] = {'op': 'COPY', 'tables': [table], 'rows': int(rows)}
    if schema:
        extra['schema'] = schema
    emit_event('db_query', **extra)


def record_async_task(task_id: str, work: str, status: str) -> None:
    """Record lifecycle transitions of a background export task."""
    if not is_enabled():
        return
    emit_event('async_task', task_id=task_id, work=work, status=status)


def record_pipeline_stage(stage_id: str, phase: str, seconds: float | None = None) -> None:
    """Record completion or observation of an engine or import pipeline stage."""
    if not is_enabled():
        return
    emit_event('pipeline_stage', stage_id=stage_id, phase=phase, seconds=seconds)


def classify_sql(statement: str, known_tables: set[str]) -> tuple[str, list[str]] | None:
    """Classify a SQL statement and extract matching application table names.

    Strips comments, string literals, and schema qualifiers such as
    ``"import_abc"."stops_matched"``. Returns ``None`` for noise statements or
    statements touching no known application tables.
    """
    if not statement or not known_tables:
        return None
    stripped = _SQL_COMMENT_RE.sub(' ', statement).strip()
    if not stripped or _SQL_IGNORED_RE.match(stripped):
        return None
    if _SQL_SWAP_RE.match(stripped):
        op: str | None = 'SWAP'
    else:
        lead = stripped.split(None, 1)[0].upper()
        op = _SQL_LEAD_OP.get(lead)
    if op is None:
        return None
    without_literals = _SQL_STRING_LITERAL_RE.sub("''", stripped)
    matched = {
        (quoted or bare).lower()
        for quoted, bare in _SQL_IDENT_RE.findall(without_literals)
        if (quoted or bare).lower() in known_tables
    }
    if not matched:
        return None
    return op, sorted(matched)


def _before_cursor_execute(
    _conn: Any,
    _cursor: Any,
    statement: str,
    _parameters: Any,
    _context: Any,
    _executemany: bool,
) -> None:
    if not is_enabled():
        return
    result = classify_sql(statement, _KNOWN_TABLES)
    if result is None:
        return
    op, tables = result
    emit_event('db_query', op=op, tables=tables)


def install_sqlalchemy_trace(table_names: Iterable[str]) -> None:
    """Idempotently attach a class-level SQLAlchemy Engine listener for known tables."""
    global _SQLALCHEMY_INSTALLED
    with _SQL_LOCK:
        _KNOWN_TABLES.update(name.lower() for name in table_names if name)
        if _SQLALCHEMY_INSTALLED:
            return
        from sqlalchemy import event
        from sqlalchemy.engine import Engine

        event.listen(Engine, 'before_cursor_execute', _before_cursor_execute)
        _SQLALCHEMY_INSTALLED = True


def _resolve_handler(view_func: Any) -> str:
    if view_func is None:
        return ''
    try:
        target = inspect.unwrap(view_func)
        source = inspect.getsourcefile(target) or inspect.getfile(target)
        rel = Path(source).resolve().relative_to(_REPO_ROOT).as_posix()
        return f'{rel}:{target.__name__}'
    except (OSError, TypeError, ValueError, AttributeError):
        return getattr(view_func, '__name__', '')


def install_flask_trace(app: Any, table_names: Iterable[str]) -> None:
    """Attach Flask request lifecycle tracing and SQLAlchemy tracing when enabled."""
    if not is_enabled():
        return
    if app.extensions.get('e2e_trace_installed'):
        install_sqlalchemy_trace(table_names)
        return

    from flask import g, request

    install_sqlalchemy_trace(table_names)
    app.extensions['e2e_trace_installed'] = True

    @app.before_request
    def _e2e_trace_before_request() -> None:
        if not is_enabled():
            return
        workflow = (request.headers.get('X-E2E-Workflow') or 'untracked').strip() or 'untracked'
        step = (request.headers.get('X-E2E-Step') or 'request').strip() or 'request'
        view_args = request.view_args or {}
        raw_task_id = view_args.get('task_id')
        task_id = str(raw_task_id) if raw_task_id is not None else None
        switch_coverage_context(workflow)
        ctx: dict[str, str | None] = {
            'workflow': workflow,
            'step': step,
            'span_id': uuid.uuid4().hex[:12],
            'parent_span_id': None,
            'task_id': task_id,
        }
        g._e2e_trace_token = _trace_context.set(ctx)
        g._e2e_trace_started = time.perf_counter()

    @app.after_request
    def _e2e_trace_after_request(response: Any) -> Any:
        if not is_enabled():
            return response
        started = getattr(g, '_e2e_trace_started', None)
        duration_ms = round((time.perf_counter() - started) * 1000.0, 2) if started is not None else 0.0
        route = request.url_rule.rule if request.url_rule is not None else request.path
        endpoint = request.endpoint or ''
        handler = _resolve_handler(app.view_functions.get(endpoint))
        view_args = request.view_args or {}
        raw_task_id = view_args.get('task_id')
        emit_event(
            'http_request',
            method=request.method,
            route=route,
            endpoint=endpoint,
            handler=handler,
            status=response.status_code,
            duration_ms=duration_ms,
            task_id=str(raw_task_id) if raw_task_id is not None else None,
        )
        return response

    @app.teardown_request
    def _e2e_trace_teardown_request(_exc: BaseException | None) -> None:
        token = g.pop('_e2e_trace_token', None)
        if token is not None:
            try:
                _trace_context.reset(token)
            except ValueError:
                pass
