"""Code quality dashboard: the evidence of this code's commit and its code map, drawn as an interactive map."""
import os

from flask import Blueprint, abort, jsonify, render_template, send_file

from backend.services.flow_shots import is_valid_shot_name, resolve_shot
from backend.services.quality_report import EvidenceUnavailable, load_evidence
from backend.version import ENGINE_REPOSITORY_URL, engine_blob_base

quality_bp = Blueprint('quality', __name__)

APP_REPOSITORY_URL = 'https://github.com/openTdataCH/stop_sync_osm_atlas'


def _repo_root():
    return os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


@quality_bp.route('/quality')
def quality_dashboard():
    return render_template('pages/quality.html')


@quality_bp.route('/api/quality')
def quality_data():
    """Everything the dashboard draws. Missing evidence is reported as unavailable, never as a pass."""
    try:
        evidence, source, revision, running = load_evidence(_repo_root())
    except EvidenceUnavailable as error:
        return jsonify(available=False, revision=error.revision, reason=error.reason)
    # Source links go to the commits that were measured; a map built alone was read from this checkout.
    measured = (evidence['report'] or {}).get('revision', {})
    return jsonify(
        available=True,
        revision=revision,
        # Differs from ``revision`` while CI has not published this commit and an earlier download stands in.
        running_revision=running,
        source=source,
        run_url=f'{APP_REPOSITORY_URL}/commit/{revision}/checks' if source == 'ci' else None,
        source_urls={
            'app': f"{APP_REPOSITORY_URL}/blob/{measured.get('app') or revision or 'main'}/",
            'engine': f"{ENGINE_REPOSITORY_URL}/blob/{measured['engine']}/" if measured.get('engine') else engine_blob_base(),
        },
        report=evidence['report'],
        code_map=evidence['code_map'],
        data_flows=evidence.get('data_flows'),
        workflow_coverage=evidence.get('workflow_coverage'),
        shot_base_url='/api/quality/shot/',
    )


@quality_bp.route('/api/quality/shot/<filename>')
def quality_flow_shot(filename):
    """Serve a step screenshot captured during CI Playwright workflows."""
    if not is_valid_shot_name(filename):
        abort(404)
    revision = None
    try:
        _, _, revision, _ = load_evidence(_repo_root())
    except EvidenceUnavailable:
        revision = None
    path = resolve_shot(_repo_root(), revision, filename)
    if path is None:
        abort(404)
    return send_file(path, max_age=3600)
