"""The dashboard page and its data: the evidence of the running commit, or a plain statement that there is none."""
import json

import pytest

from backend.blueprints import quality
from backend.services import quality_report
from tests.test_quality_report import CODE_MAP, SHA, _evidence


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    """An empty checkout at commit SHA, for which GitHub has nothing."""
    monkeypatch.setattr(quality, '_repo_root', lambda: str(tmp_path))
    monkeypatch.setenv('APP_REVISION', SHA)
    return tmp_path


def test_page_loads_the_graph_library_and_dashboard(client):
    response = client.get('/quality')
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert 'vendor/cytoscape/cytoscape.min.js' in html
    assert 'type="module" src="/static/js/pages/quality.js' in html
    assert 'data-api-url="/api/quality"' in html
    assert 'nav-link active' in html.split('>Docs</a>')[0].rsplit('<a', 1)[1]


def test_page_offers_the_three_levels_with_the_search_the_module_list_and_the_result_sections(client):
    html = client.get('/quality').get_data(as_text=True)
    levels = [part.split('"', 1)[0] for part in html.split('data-level="')[1:]]
    assert levels == ['modules', 'files', 'symbols']
    assert '>Functions</button>' in html
    for control in ('id="qualityExplorer"', 'id="qualitySearch"', 'id="qualityEdgesToggle"', 'id="qualityLabelsToggle"', 'data-color-by="module"',
                    'data-color-by="coverage"', 'id="qualityCleanup"', 'id="qualityFindings"', 'id="qualityBlindSpots"', 'id="qualityTable"'):
        assert control in html
    # The result tables are hidden when a local map has no report.
    assert 'data-needs-report' in html
    # The expand button is a class on the workspace, not the browser's full screen.
    assert 'id="qualityFullscreen"' in html
    assert '/docs/code_quality#what-the-map-cannot-see' in html


def test_a_commit_without_published_results_is_unavailable_and_named(client, checkout):
    assert client.get('/api/quality').get_json() == {'available': False, 'revision': SHA, 'reason': 'no_results'}


def test_an_unknown_commit_is_unavailable(client, checkout, monkeypatch):
    monkeypatch.setattr(quality_report, 'app_revision', lambda: None)
    assert client.get('/api/quality').get_json() == {'available': False, 'revision': None, 'reason': 'unknown_commit'}


def test_serves_the_ci_evidence_of_the_running_commit_with_links_to_what_was_measured(client, checkout, monkeypatch):
    monkeypatch.setattr(quality_report, 'download', lambda revision: json.dumps(_evidence()).encode())
    data = client.get('/api/quality').get_json()
    assert (data['available'], data['source'], data['revision'], data['running_revision']) == (True, 'ci', SHA, SHA)
    assert data['code_map'] == CODE_MAP
    assert data['report']['modules']['app.test']['coverage']['status'] == 'measured'
    assert data['run_url'] == f'https://github.com/openTdataCH/stop_sync_osm_atlas/commit/{SHA}/checks'
    assert data['source_urls'] == {'app': f'https://github.com/openTdataCH/stop_sync_osm_atlas/blob/{SHA}/',
                                   'engine': f"https://github.com/openTdataCH/osm-public-transport-matcher/blob/{'b' * 40}/"}


def test_until_ci_publishes_the_commit_serves_the_newest_download_and_names_both_commits(client, checkout):
    older = 'c' * 40
    (checkout / '.cache/quality').mkdir(parents=True)
    (checkout / f'.cache/quality/{older}.json').write_text(json.dumps(_evidence()))
    data = client.get('/api/quality').get_json()
    assert (data['available'], data['source'], data['revision'], data['running_revision']) == (True, 'ci', older, SHA)
    assert data['run_url'] == f'https://github.com/openTdataCH/stop_sync_osm_atlas/commit/{older}/checks'


def test_serves_a_local_map_without_a_report_and_links_to_this_checkout(client, checkout):
    (checkout / 'quality').mkdir()
    (checkout / 'quality/evidence.json').write_text(json.dumps(_evidence(report=None)))
    data = client.get('/api/quality').get_json()
    assert (data['available'], data['source'], data['report'], data['run_url']) == (True, 'local', None, None)
    assert data['code_map'] == CODE_MAP
    assert data['data_flows'] is None
    assert data['workflow_coverage'] is None
    assert data['source_urls']['app'].endswith(f'/blob/{SHA}/')
    assert data['source_urls']['engine'] == quality.engine_blob_base()


def test_serves_data_flows_and_workflow_coverage_when_present_in_evidence(client, checkout):
    data_flows = {
        'schema_version': 1,
        'generated_at': '2026-12-22T12:00:00+00:00',
        'workflows': [],
        'nodes': [],
        'edges': [],
        'hubs': [],
        'blind_spots': {'unexercised_routes': [], 'unexercised_tables': [], 'unexercised_files': []},
    }
    workflow_coverage = {
        'schema_version': 1,
        'generated_at': '2026-12-22T12:00:00+00:00',
        'summary': {
            'Q1_verified_core': 1,
            'Q2_under_guarded_live': 0,
            'Q3_defensive_guard': 0,
            'Q4_dead_or_unexercised': 0,
        },
        'files': [],
    }
    evidence = {**_evidence(report=None), 'data_flows': data_flows, 'workflow_coverage': workflow_coverage}
    (checkout / 'quality').mkdir()
    (checkout / 'quality/evidence.json').write_text(json.dumps(evidence))

    data = client.get('/api/quality').get_json()
    assert data['available'] is True
    assert data['data_flows'] == data_flows
    assert data['workflow_coverage'] == workflow_coverage


def test_rejects_malformed_data_flows_or_workflow_coverage(client, checkout):
    bad = {**_evidence(report=None), 'data_flows': {'schema_version': 99}}
    (checkout / 'quality').mkdir()
    (checkout / 'quality/evidence.json').write_text(json.dumps(bad))

    assert client.get('/api/quality').get_json() == {'available': False, 'revision': SHA, 'reason': 'no_results'}


def test_serves_flow_screenshots_from_local_dir_and_ci_archive(client, checkout, monkeypatch):
    import io
    import tarfile
    from backend.services import flow_shots

    # Local screenshot served directly
    shots_dir = checkout / 'quality' / 'raw' / 'flow-shots'
    shots_dir.mkdir(parents=True)
    (shots_dir / 'F1.1.jpg').write_bytes(b'\xff\xd8\xfflocal-shot')
    res = client.get('/api/quality/shot/F1.1.jpg')
    assert res.status_code == 200
    assert res.data == b'\xff\xd8\xfflocal-shot'

    # Invalid / traversal filenames rejected cleanly
    assert client.get('/api/quality/shot/..secret.jpg').status_code == 404
    assert client.get('/api/quality/shot/not-an-image.txt').status_code == 404
    assert client.get('/api/quality/shot/missing.jpg').status_code == 404

    # CI tar.gz archive extraction and caching
    (checkout / 'quality' / 'evidence.json').write_text(json.dumps(_evidence(report=None)))
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w:gz') as tar:
        payload = b'\xff\xd8\xffci-shot'
        info = tarfile.TarInfo(name='F3.1.jpg')
        info.size = len(payload)
        tar.addfile(info, io.BytesIO(payload))
    monkeypatch.setattr(flow_shots, 'download', lambda rev: buf.getvalue())

    res_ci = client.get('/api/quality/shot/F3.1.jpg')
    assert res_ci.status_code == 200
    assert res_ci.data == b'\xff\xd8\xffci-shot'
    assert (checkout / '.cache' / 'quality' / 'shots' / SHA / 'F3.1.jpg').is_file()
