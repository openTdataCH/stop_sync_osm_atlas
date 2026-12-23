"""Step screenshots captured during Playwright user-story workflows for the /quality storyboard.

Local runs read directly from ``quality/raw/flow-shots/``; deployments download ``flow-shots-<revision>.tar.gz``
once from the ``quality-data`` GitHub prerelease and cache the extracted JPEGs under ``.cache/quality/shots/``.
"""
from __future__ import annotations

import io
import os
from pathlib import Path
import re
import tarfile
import time

from backend.services import ci_release

LOCAL_DIR = 'quality/raw/flow-shots'
CACHE_DIR = '.cache/quality/shots'
MAX_BYTES = 16 * 1024 * 1024
RETRY_SECONDS = 300
SHOT_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(?:jpg|jpeg|png|webp)')

_missed: dict[str, float] = {}


def is_valid_shot_name(filename: str) -> bool:
    return bool(filename and SHOT_NAME.fullmatch(filename) and '..' not in filename)


def _extract_archive(archive: bytes | None) -> dict[str, bytes]:
    if not archive:
        return {}
    shots: dict[str, bytes] = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
            for member in tar:
                base = Path(member.name).name
                if member.isfile() and is_valid_shot_name(base):
                    extracted = tar.extractfile(member)
                    if extracted is not None:
                        shots[base] = extracted.read()
    except (tarfile.TarError, OSError, EOFError):
        return {}
    return shots


def download(revision: str) -> bytes | None:
    """Download ``flow-shots-<revision>.tar.gz`` from the ``quality-data`` release."""
    return ci_release.download(f'flow-shots-{revision}.tar.gz', MAX_BYTES)


def resolve_shot(root: str | Path, revision: str | None, filename: str) -> Path | None:
    """Return the local path to a flow step screenshot, downloading the commit archive once if needed."""
    if not is_valid_shot_name(filename):
        return None
    root_path = Path(root)
    local_candidate = root_path / LOCAL_DIR / filename
    if local_candidate.is_file():
        return local_candidate
    if not revision or not re.fullmatch(r'[0-9a-f]{40}', revision):
        return None
    cache_dir = root_path / CACHE_DIR / revision
    cached_candidate = cache_dir / filename
    if cached_candidate.is_file():
        return cached_candidate
    marker = cache_dir / '.fetched'
    if marker.is_file():
        return None
    if time.monotonic() - _missed.get(revision, -RETRY_SECONDS) < RETRY_SECONDS:
        return None
    shots = _extract_archive(download(revision))
    if not shots:
        _missed[revision] = time.monotonic()
        return None
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        for name, content in shots.items():
            temporary = cache_dir / f'{name}.{os.getpid()}.tmp'
            temporary.write_bytes(content)
            temporary.replace(cache_dir / name)
        marker.write_text('fetched', encoding='utf-8')
    except OSError:
        return None
    return cached_candidate if cached_candidate.is_file() else None
