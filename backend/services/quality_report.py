"""The evidence the code quality dashboard shows: a local run, or the CI run of the commit this code runs at."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time

from backend.services import ci_release
from backend.version import app_revision

# Written by `make quality` or `python scripts/quality.py map` in a checkout; Git ignores it.
LOCAL = 'quality/evidence.json'
CACHE = '.cache/quality'
MAX_BYTES = 32 * 1024 * 1024
# After GitHub had nothing for a commit, ask again only this many seconds later, not on every page view.
RETRY_SECONDS = 300
_loaded: dict[str, dict] = {}
_missed: dict[str, float] = {}


class EvidenceUnavailable(Exception):
    """Nothing to show. ``reason`` is ``unknown_commit`` or ``no_results``; ``revision`` the commit asked for."""

    def __init__(self, reason, revision=None):
        super().__init__(reason)
        self.reason, self.revision = reason, revision


def _validated(evidence):
    """The evidence when it has the shape the dashboard reads; ValueError otherwise, so half a file is never drawn."""
    if not isinstance(evidence, dict) or evidence.get('schema_version') != 1:
        raise ValueError('unsupported evidence')
    code_map, report = evidence.get('code_map'), evidence.get('report')
    if not isinstance(code_map, dict) or code_map.get('schema_version') != 1 or any(not isinstance(code_map.get(key), list) for key in ('modules', 'files', 'links')):
        raise ValueError('unsupported code map')
    if report is not None:
        if not isinstance(report, dict) or not isinstance(report.get('revision'), dict) or not isinstance(report.get('modules'), dict):
            raise ValueError('unsupported report')
        if any(not isinstance(row, dict) for row in report['modules'].values()) or any(not isinstance(check, dict) for check in report.get('checks', [])):
            raise ValueError('unsupported report')
    data_flows = evidence.get('data_flows')
    if data_flows is not None:
        if (not isinstance(data_flows, dict) or data_flows.get('schema_version') != 1
                or any(not isinstance(data_flows.get(key), list) for key in ('workflows', 'nodes', 'edges'))):
            raise ValueError('unsupported data flows')
    workflow_coverage = evidence.get('workflow_coverage')
    if workflow_coverage is not None:
        if (not isinstance(workflow_coverage, dict) or workflow_coverage.get('schema_version') != 1
                or not isinstance(workflow_coverage.get('summary'), dict)
                or not isinstance(workflow_coverage.get('files'), list)):
            raise ValueError('unsupported workflow coverage')
    return evidence


def download(revision):
    """What CI published for ``revision``, as bytes; None when there is nothing yet or GitHub cannot be reached."""
    return ci_release.download(f'quality-{revision}.json', MAX_BYTES)


def load_evidence(root):
    """``(evidence, source, revision, running)`` for the dashboard, or EvidenceUnavailable.

    ``running`` is this code's commit, ``revision`` the commit the evidence measured. A local run's file wins and is
    ``local``. Otherwise the evidence is the ``ci`` run of ``running``: downloaded once, kept in ``.cache`` and in
    memory, because the file of a commit never changes. Until CI has published it, the newest file in ``.cache``
    stands in, with its own ``revision``: results that are out of date are more use than none.
    """
    root = Path(root)
    running = app_revision()
    try:
        return _validated(json.loads((root / LOCAL).read_text())), 'local', running, running
    except (OSError, ValueError):
        pass
    if running is None:
        raise EvidenceUnavailable('unknown_commit')
    try:
        return _ci_evidence(root, running), 'ci', running, running
    except EvidenceUnavailable:
        previous = _newest_cached(root)
        if previous is None:
            raise
        return _loaded[previous], 'ci', previous, running


def _ci_evidence(root, revision):
    """The CI evidence of ``revision``, from memory, ``.cache`` or GitHub; EvidenceUnavailable when it has none."""
    if revision in _loaded:
        return _loaded[revision]
    cached = root / CACHE / f'{revision}.json'
    try:
        evidence = _validated(json.loads(cached.read_text()))
    except (OSError, ValueError):
        if time.monotonic() - _missed.get(revision, -RETRY_SECONDS) < RETRY_SECONDS:
            raise EvidenceUnavailable('no_results', revision)
        body = download(revision)
        try:
            evidence = _validated(json.loads(body)) if body else None
        except ValueError:
            evidence = None
        if evidence is None:
            _missed[revision] = time.monotonic()
            raise EvidenceUnavailable('no_results', revision)
        try:
            # Written beside the final name and renamed, so another worker never reads half a file.
            cached.parent.mkdir(parents=True, exist_ok=True)
            temporary = cached.with_name(f'{cached.name}.{os.getpid()}.tmp')
            temporary.write_bytes(body)
            temporary.replace(cached)
        except OSError:
            pass
    _loaded[revision] = evidence
    return evidence


def _newest_cached(root):
    """The commit of the most recently downloaded valid file in ``.cache``, loaded into memory; None when none."""
    def downloaded(path):
        try:
            return path.stat().st_mtime
        except OSError:
            return float('-inf')

    files = [path for path in (root / CACHE).glob('*.json') if re.fullmatch(r'[0-9a-f]{40}', path.stem)]
    for path in sorted(files, key=downloaded, reverse=True):
        if path.stem in _loaded:
            return path.stem
        try:
            _loaded[path.stem] = _validated(json.loads(path.read_text()))
        except (OSError, ValueError):
            continue
        return path.stem
    return None
