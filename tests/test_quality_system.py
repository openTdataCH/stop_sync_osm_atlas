"""Acceptance tests for evidence integrity, ownership and architecture policies."""
import ast
import json
from datetime import datetime, timezone
import subprocess

import pytest

from scripts import quality


def test_globs_include_direct_and_nested_files():
    assert quality.matches('backend/a.py', 'backend/**/*.py')
    assert quality.matches('backend/importing/a.py', 'backend/**/*.py')
    assert not quality.matches('static/a.js', 'backend/**/*.py')


def test_commonjs_scripts_are_in_the_ownership_inventory(tmp_path):
    (tmp_path / 'scripts').mkdir()
    (tmp_path / 'scripts/check.cjs').write_text('module.exports = {};\n')
    assert quality.source_files(tmp_path, {'source_roots': ['scripts']}, []) == ['scripts/check.cjs']


def test_clone_budget_counts_extra_copies_but_not_repeated_analyzer_output():
    original = {'id': 'same-content-and-file-pair', 'kind': 'clone', 'locations': [
        {'file': 'app:a.js', 'start': 10, 'end': 20}, {'file': 'app:b.js', 'start': 30, 'end': 40}]}
    repeated = {**original, 'locations': list(reversed(original['locations']))}
    baseline = quality.occurrence_findings([original, repeated])
    assert len(baseline) == 1
    added = {**original, 'locations': [original['locations'][0], {'file': 'app:b.js', 'start': 70, 'end': 80}]}
    current = quality.occurrence_findings([original, repeated, added])
    assert len(current) == 2
    assert len({item['id'] for item in current} - {item['id'] for item in baseline}) == 1


def test_clone_identity_survives_line_movement_without_allowing_new_content():
    original = {'id': 'first-content', 'kind': 'clone', 'locations': [
        {'file': 'app:a.js', 'start': 10, 'end': 20}, {'file': 'app:a.js', 'start': 30, 'end': 40}]}
    shifted = {**original, 'locations': [{**item, 'start': item['start'] + 9, 'end': item['end'] + 9} for item in original['locations']]}
    assert quality.occurrence_findings([original])[0]['id'] == quality.occurrence_findings([shifted])[0]['id']
    changed = {**shifted, 'id': 'different-content'}
    assert quality.occurrence_findings([original])[0]['id'] != quality.occurrence_findings([changed])[0]['id']


def test_source_ownership_rejects_missing_or_duplicate_owner(tmp_path, monkeypatch):
    (tmp_path / 'quality').mkdir()
    (tmp_path / 'src').mkdir()
    (tmp_path / 'src/a.py').write_text('answer = 42\n')
    (tmp_path / 'quality/exclusions.json').write_text('{"source": []}')
    catalog = {'source_roots': ['src'], 'modules': []}
    path = tmp_path / 'quality/modules.json'
    path.write_text(json.dumps(catalog))
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    monkeypatch.setattr(quality, 'schema_validate', lambda *args: None)
    with pytest.raises(ValueError, match='exactly one owner'):
        quality.load_catalogs()
    catalog['modules'] = [{'id': name, 'paths': {'source': ['src/**']}} for name in ['first', 'second']]
    path.write_text(json.dumps(catalog))
    with pytest.raises(ValueError, match='exactly one owner'):
        quality.load_catalogs()


def test_catalog_schema_rejects_retired_fields_in_app_but_ignores_them_in_engine(tmp_path, monkeypatch):
    app_root, engine_root = tmp_path / 'app', tmp_path / 'engine'
    for root in (app_root, engine_root):
        (root / 'quality').mkdir(parents=True)
        (root / 'src').mkdir()
        (root / 'src/a.py').write_text('x = 1\n')
    (app_root / 'quality/modules.schema.json').write_text((quality.ROOT / 'quality/modules.schema.json').read_text())
    (app_root / 'quality/exclusions.json').write_text('{"source": []}')
    base_module = {'id': 'app.core', 'title': 'Core', 'responsibility': 'Core logic.', 'paths': {'source': ['src/**'], 'tests': []}}
    legacy_module = {**base_module, 'id': 'engine.core', 'criticality': 'high', 'owner': 'Team', 'reviewed': '2026-10-01',
                     'invariants': ['Rule'], 'docs': {'explanation': ['README.md']}, 'entrypoints': ['a:x'],
                     'contracts': {'produces': ['result-bundle-v1']}}
    (app_root / 'quality/modules.json').write_text(json.dumps({'schema_version': 1, 'repository': 'app', 'source_roots': ['src'], 'modules': [base_module]}))
    (engine_root / 'quality/modules.yml').write_text(json.dumps({'schema_version': 1, 'repository': 'engine', 'source_roots': ['src'], 'modules': [legacy_module]}))
    monkeypatch.setattr(quality, 'ROOT', app_root)
    _, catalogs, _ = quality.load_catalogs(engine_root)
    assert set(catalogs['engine']['modules'][0]) == {'id', 'title', 'responsibility', 'paths'}
    for retired in ({'criticality': 'high'}, {'contracts': {'produces': ['web-api-schemas-v1']}}):
        (app_root / 'quality/modules.json').write_text(json.dumps({
            'schema_version': 1, 'repository': 'app', 'source_roots': ['src'],
            'modules': [{**base_module, **retired}],
        }))
        with pytest.raises(ValueError, match='Additional properties are not allowed'):
            quality.load_catalogs(engine_root)


def test_check_enforces_declared_module_dependencies_and_ignores_ts_type_urls(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    sources = {
        'backend/__init__.py': '',
        'backend/a.py': 'from backend.b import helper\n\ndef run():\n    return helper()\n',
        'backend/b.py': 'def helper():\n    return 1\n',
        'backend/docs.py': "from flask import Blueprint\ndocs_bp = Blueprint('docs', __name__)\n@docs_bp.get('/api/docs')\ndef docs_api():\n    return ''\n",
        'frontend/src/types.ts': "export interface Endpoints {\n    '/api/docs': string;\n}\n",
    }
    for name, text in sources.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    ownership = {
        ('app', 'backend/__init__.py'): 'app.b',
        ('app', 'backend/a.py'): 'app.a',
        ('app', 'backend/b.py'): 'app.b',
        ('app', 'backend/docs.py'): 'app.docs',
        ('app', 'frontend/src/types.ts'): 'app.b',
    }
    def make_catalogs(a_deps):
        return {'app': {'modules': [
            dict(id='app.a', title='A', responsibility='A', dependencies=a_deps, paths={'source': [], 'tests': []}),
            dict(id='app.b', title='B', responsibility='B', dependencies=[], paths={'source': [], 'tests': []}),
            dict(id='app.docs', title='Docs', responsibility='Docs', dependencies=[], paths={'source': [], 'tests': []}),
        ], 'contracts': []}}
    with pytest.raises(ValueError, match=r'Undeclared module dependencies.*"source": "app\.a", "target": "app\.b"'):
        quality.check({'app': tmp_path}, make_catalogs([]), ownership)
    # Declaring app.a -> app.b passes; type-only URL strings in types.ts do not create a false app.b -> app.docs edge.
    assert 'pass' in quality.check({'app': tmp_path}, make_catalogs(['app.b']), ownership)


def test_the_pattern_with_the_longest_fixed_start_owns_a_file():
    modules = [{'id': name, 'paths': {'source': globs}} for name, globs in [
        ('api', ['backend/**']), ('docs', ['backend/services/docs_*.py', 'backend/blueprints/docs.py']), ('jobs', ['backend/jobs/**'])]]
    # A directory has a default owner; a deeper directory, a narrower pattern or a file named in full takes its files.
    assert quality.owners_of('backend/services/stops.py', modules) == ['api']
    assert quality.owners_of('backend/jobs/run.py', modules) == ['jobs']
    assert quality.owners_of('backend/services/docs_render.py', modules) == ['docs']
    assert quality.owners_of('backend/blueprints/docs.py', modules) == ['docs']
    assert quality.owners_of('frontend/src/page.ts', modules) == []
    modules.append({'id': 'second', 'paths': {'source': ['backend/jobs/**/*.py']}})
    assert quality.owners_of('backend/jobs/run.py', modules) == ['jobs', 'second']


def test_python_coverage_requires_branch_measurement(tmp_path):
    with pytest.raises(ValueError, match='branch coverage'):
        quality.coverage_files({'meta': {'branch_coverage': False}}, tmp_path)


def test_javascript_coverage_counts_never_executed_statements(tmp_path):
    data = {'frontend/src/a.ts': {'statementMap': {'0': {'start': {'line': 1}}, '1': {'start': {'line': 2}}}, 's': {'0': 1, '1': 0}, 'b': {'0': [1, 0]}}}
    result = quality.coverage_files(data, tmp_path, True)['frontend/src/a.ts']
    assert result['lines'] == 2
    assert result['covered_lines'] == 1
    assert result['branches'] == 2
    assert result['covered_branches'] == 1


def test_architecture_rejects_hidden_engine_import(tmp_path):
    (tmp_path / 'app.py').write_text('def run():\n    from osm_public_transport_matcher import match\n')
    findings = quality.architecture({'app': tmp_path}, {('app', 'app.py'): 'app.query-api'})
    assert findings and findings[0]['line'] == 2


def test_core_architecture_resolves_relative_imports(tmp_path):
    file = tmp_path / 'src/osm_public_transport_matcher/core/matching.py'
    file.parent.mkdir(parents=True)
    file.write_text('from ..adapters import gtfs\n')
    assert quality.architecture({'engine': tmp_path}, {('engine', 'src/osm_public_transport_matcher/core/matching.py'): 'engine.core-matching'})


def test_fingerprint_changes_for_dirty_source_but_not_generated_output(tmp_path):
    subprocess.run(['git', 'init', str(tmp_path)], check=True, capture_output=True)
    (tmp_path / 'source.py').write_text('answer = 41\n')
    before = quality.repository_fingerprint(tmp_path)
    (tmp_path / 'source.py').write_text('answer = 42\n')
    after = quality.repository_fingerprint(tmp_path)
    assert after != before
    (tmp_path / 'quality').mkdir()
    (tmp_path / 'quality/evidence.json').write_text('{}')
    assert quality.repository_fingerprint(tmp_path) == after


def test_report_never_treats_missing_file_as_covered(tmp_path, monkeypatch):
    raw = tmp_path / 'quality/raw'
    raw.mkdir(parents=True)
    (tmp_path / 'quality/report.schema.json').write_text((quality.ROOT / 'quality/report.schema.json').read_text())
    (tmp_path / 'a.py').write_text('pass\n')
    module = dict(id='app.test', paths={'tests': []})
    coverage = {'meta': {'branch_coverage': True}, 'files': {'backend/a.py': {'summary': {'num_statements': 1, 'covered_lines': 1, 'num_branches': 2, 'covered_branches': 1}, 'executed_lines': [1], 'missing_lines': []}}}
    (raw / 'app-python-coverage.json').write_text(json.dumps(coverage))
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    monkeypatch.setattr(quality, 'architecture', lambda *args: [])
    monkeypatch.setattr(quality, 'revision', lambda *args: 'sha')
    monkeypatch.setattr(quality, 'repository_fingerprint', lambda *args: 'fingerprint')
    (raw / 'checks.json').write_text(json.dumps({'generated_at': datetime.now(timezone.utc).isoformat(), 'revision': {'app':'sha','engine':'sha'}, 'fingerprints': {'app':'fingerprint'}, 'checks': []}))
    result = quality.report({'app':tmp_path}, {'app':{'modules':[module]}}, {('app','backend/a.py'):'app.test', ('app','backend/untested.py'):'app.test'})
    cov = result['modules']['app.test']['coverage']
    assert cov['status'] == 'invalid'
    assert cov['missing_files'] == ['backend/untested.py']
    assert result['modules']['app.test']['tests']['status'] == 'not_measured'
    assert result['completeness'] == 'partial'
    # Each measured file keeps its own coverage, for the map.
    assert result['files'] == {'app:backend/a.py': {'lines': 100.0, 'branches': 50.0}}
    assert set(result['modules']['app.test']) == {'tests', 'coverage', 'duplication', 'architecture'}
    # Evidence measured on other source is refused, not shown with a warning.
    monkeypatch.setattr(quality, 'repository_fingerprint', lambda *args: 'edited since')
    with pytest.raises(ValueError, match='no evidence of the current source'):
        quality.report({'app': tmp_path}, {'app': {'modules': [module]}}, {('app', 'backend/a.py'): 'app.test'})


def test_junit_skipped_scenarios_are_not_a_pass(tmp_path):
    path = tmp_path / 'tests.xml'
    path.write_text('<testsuites><testsuite><testcase classname="tests.test_snapshot"><skipped/></testcase><testcase classname="tests.test_snapshot"><failure/></testcase></testsuite></testsuites>')
    rows = quality.test_results(path)
    assert rows[0]['skipped'] == 1
    assert rows[1]['failed'] is True


def test_junit_class_failures_belong_to_the_test_module(tmp_path):
    path = tmp_path / 'tests.xml'
    path.write_text('<testsuites><testsuite><testcase classname="tests.test_validators.TestPagination" name="test_invalid"><failure/></testcase></testsuite></testsuites>')
    row = quality.test_results(path, root=tmp_path)[0]
    assert row['file'] == 'tests/test_validators.py'
    assert row['failed'] is True


def test_playwright_junit_names_the_file_inside_its_test_directory(tmp_path):
    path = tmp_path / 'e2e-tests.xml'
    # As Playwright writes it: one testsuite per file and browser project, the file in classname.
    path.write_text('<testsuites><testsuite name="01-smoke.spec.mjs" hostname="chromium-desktop">'
                    '<testcase name="home loads" classname="01-smoke.spec.mjs"></testcase>'
                    '<testcase name="map pans" classname="01-smoke.spec.mjs"><failure/></testcase>'
                    '<testcase name="later" classname="01-smoke.spec.mjs"><skipped/></testcase></testsuite></testsuites>')
    rows = quality.test_results(path, directory='tests/e2e')
    assert [row['file'] for row in rows] == ['tests/e2e/01-smoke.spec.mjs'] * 3
    assert [(row['failed'], row['skipped']) for row in rows] == [(False, 0), (True, 0), (False, 1)]


def test_junit_prefers_existing_module_prefix_over_class_name(tmp_path):
    (tmp_path / 'scenarios').mkdir()
    (tmp_path / 'scenarios/contract.py').write_text('')
    assert quality.testcase_file({'classname': 'scenarios.contract.TestBundle.Nested'}, tmp_path) == 'scenarios/contract.py'
    assert quality.testcase_file({'classname': 'ignored.Class', 'file': 'explicit.py'}, tmp_path) == 'explicit.py'


def test_required_coverage_gate_rejects_missing_report(tmp_path, monkeypatch):
    raw = tmp_path / 'quality/raw'
    raw.mkdir(parents=True)
    (raw / 'checks.json').write_text(json.dumps({'fingerprints': {'app': 'current', 'engine': 'current'}}))
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    monkeypatch.setattr(quality, 'repository_fingerprint', lambda root: 'current')
    with pytest.raises(ValueError, match='Missing coverage artifact'):
        quality.coverage_sanity({'app': tmp_path, 'engine': tmp_path}, {})


def test_required_coverage_gate_rejects_source_changed_during_run(tmp_path, monkeypatch):
    raw = tmp_path / 'quality/raw'
    raw.mkdir(parents=True)
    (raw / 'checks.json').write_text('{"fingerprints": {"app": "before"}}')
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    monkeypatch.setattr(quality, 'repository_fingerprint', lambda root: 'after')
    with pytest.raises(ValueError, match='current source inputs'):
        quality.coverage_sanity({'app': tmp_path}, {})


def test_map_resolves_calls_through_imports_and_reports_each_module_interface(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    sources = {
        'backend/__init__.py': '',
        'backend/services/__init__.py': 'from backend.services.store import save\n',
        'backend/services/store.py': 'def save():\n    return _private()\n\n\ndef _private():\n    return 1\n',
        'backend/api.py': 'from backend.services import store\nfrom backend.services import save as persist\n\n\ndef handle():\n    store.save()\n    return persist()\n',
        'frontend/src/shared.ts': 'export function formatValue(value: number): number {\n    function inner(v: number): number { return v; }\n    return inner(value);\n}\nexport class Formatter {\n    format(value: number): number { return this.wrap(value); }\n    wrap(value: number): number { return formatValue(value); }\n}\n',
        'frontend/src/page.ts': "import { Formatter, formatValue } from './shared';\nfunction render(): number[] {\n    const formatter = new Formatter();\n    return [formatValue(1), formatter.format(2)];\n}\nrender();\n",
    }
    for name, text in sources.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    store_files = {'backend/services/__init__.py', 'backend/services/store.py', 'frontend/src/shared.ts'}
    ownership = {('app', name): 'app.store' if name in store_files else 'app.api' for name in sources}
    def module(mid):
        return dict(id=mid, title=mid, responsibility='r', dependencies=[], paths={'source': [], 'tests': []})
    catalogs = {'app': {'modules': [module('app.api'), module('app.store')], 'contracts': []}}
    code_map = quality.build_map({'app': tmp_path}, catalogs, ownership)
    links = {(item['source'], item['target'], item['kind']): item['count'] for item in code_map['links']}
    edges = {(item['source'], item['target'], item['kind']) for item in code_map['symbol_links']}
    api, package = 'app:backend/api.py', 'app:backend/services/__init__.py'
    save = 'app:backend/services/store.py:save@1'
    assert (api, 'app:backend/services/store.py', 'imports') in links
    # Importing a submodule does not import the package's __init__; importing a name from it does.
    assert links[(api, package, 'imports')] == 1
    assert (api, save, 'uses') in edges
    assert ('app:backend/api.py:handle@5', save, 'calls') in edges
    assert (save, 'app:backend/services/store.py:_private@5', 'calls') in edges
    # TypeScript static ES imports, cross-file calls, and this.method() / typed instance calls resolve precisely.
    assert ('app:frontend/src/page.ts', 'app:frontend/src/shared.ts', 'imports') in links
    render = 'app:frontend/src/page.ts:render@2'
    assert ('app:frontend/src/shared.ts:formatValue@1', 'app:frontend/src/shared.ts:inner@2', 'calls') in edges
    assert ('app:frontend/src/shared.ts:Formatter.format@6', 'app:frontend/src/shared.ts:Formatter.wrap@7', 'calls') in edges
    assert ('app:frontend/src/page.ts', render, 'calls') in edges
    assert (render, 'app:frontend/src/shared.ts:formatValue@1', 'calls') in edges
    assert (render, 'app:frontend/src/shared.ts:Formatter.format@6', 'calls') in edges
    assert not any(source == target == render for source, target, _ in edges)

    interface_names = {row['name'] for row in code_map['interface']['app.store']}
    assert {'save', 'formatValue', 'Formatter', 'Formatter.format'} <= interface_names
    assert {'source': api, 'target': 'app:backend/services/store.py', 'kind': 'calls', 'count': 2} in code_map['links']


def test_map_links_requests_templates_and_ts_entries_and_reports_blind_spots(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    sources = {
        'backend/app.py': "from flask import Flask, render_template\n\napp = Flask(__name__)\n\n\n@app.route('/')\ndef index():\n"
                          "    return render_template('pages/index.html')\n",
        'backend/api.py': "from flask import Blueprint, url_for\n\napi_bp = Blueprint('api', __name__)\n\n\n"
                          "@api_bp.route('/api/items/<item_id>', methods=['GET', 'POST'])\ndef item(item_id):\n    return url_for('index')\n\n\n"
                          "@api_bp.get('/api/unused')\ndef unused():\n    return render_template(name)\n",
        'templates/layouts/base.html': '<script type="module" src="{{ url_for(\'static\', filename=\'js/page.js\') }}"></script>\n',
        'templates/pages/index.html': '{% extends "layouts/base.html" %}\n<a href="{{ url_for(\'index\') }}">Home</a>\n'
                                      '<div data-url="{{ url_for(\'api.item\', item_id=1) }}"></div>\n{% include "missing.html" %}\n',
        'frontend/entries.json': json.dumps({'entries': [{'output': 'js/page.js', 'source': 'frontend/src/page.ts', 'format': 'esm'}]}),
        'frontend/src/page.ts': "export function tool(): void {}\nconst id = '1';\nfetch('/api/items/' + id);\n"
                                "const config = { url: '' };\nfetchApi(config.url);\nexport const gone = '/api/gone';\n"
                                "export function fetchApi(url: string): Promise<Response> {\n    return fetch(url);\n}\n",
        'frontend/src/other.ts': "import { tool } from './page';\ntool();\n// tool() in a comment is not a second edge.\n",
    }
    for name, text in sources.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    ownership = {('app', name): 'app.api' if name == 'backend/api.py' else 'app.web' for name in sources}
    def module(mid):
        return dict(id=mid, title=mid, responsibility='r', dependencies=[], paths={'source': [], 'tests': []})
    catalogs = {'app': {'modules': [module('app.api'), module('app.web')], 'contracts': []}}
    code_map = quality.build_map({'app': tmp_path}, catalogs, ownership)
    edges = {(item['source'], item['target'], item['kind']) for item in code_map['symbol_links'] + code_map['links']}
    index, item = 'app:backend/app.py:index@7', 'app:backend/api.py:item@7'
    page, home = 'app:frontend/src/page.ts', 'app:templates/pages/index.html'

    assert {(route['pattern'], route['endpoint'], tuple(route['methods'])) for route in code_map['routes']} == {
        ('/', 'index', ('GET',)), ('/api/items/<item_id>', 'api.item', ('GET', 'POST')), ('/api/unused', 'api.unused', ('GET',))}
    # A URL with a runtime part reaches its route; an API url_for is a request, a page url_for a link.
    assert (page, item, 'requests') in edges
    assert (home, item, 'requests') in edges
    assert (home, index, 'links') in edges
    assert ('app:backend/api.py:item@7', index, 'links') in edges
    assert (home, 'app:templates/layouts/base.html', 'extends') in edges
    assert ('app:templates/layouts/base.html', page, 'loads') in edges
    assert (index, home, 'renders') in edges
    assert ('app:frontend/src/other.ts', 'app:frontend/src/page.ts:tool@1', 'calls') in edges

    # A request inside a wrapper, with the wrapper's parameter as its URL, is no blind spot of its own.
    spots = code_map['blind_spots']
    assert [(row['file'], row['line'], row['kind'], row['reference']) for row in spots['unmatched']] == [
        (page, 6, 'url', '/api/gone'), (home, 4, 'template', 'missing.html')]
    assert [(row['file'], row['line'], row['kind'], row['expression']) for row in spots['dynamic']] == [
        ('app:backend/api.py', 13, 'render_template', 'name'), (page, 5, 'request', 'config.url')]
    assert spots['shared_names'] == []

    routes = {route['endpoint']: route for route in code_map['routes']}
    assert routes['api.item']['requested_by'] == [page, home]
    assert (routes['api.unused']['requested_by'], routes['api.unused']['linked_by']) == ([], [])
    assert routes['index']['linked_by'] == ['app:backend/api.py', home]
    # A request uses the view's code; following a link does not.
    assert [(row['name'], row['used_by']) for row in code_map['interface']['app.api']] == [('item', ['app.web'])]
    assert not any(row['name'] == 'index' for row in code_map['interface']['app.web'])
    # The function view gets every function and each link with a function at one end.
    assert {'id': item, 'name': 'item', 'file': 'app:backend/api.py', 'line': 7} in code_map['symbols']
    assert {'source': page, 'target': item, 'kind': 'requests', 'count': 1} in code_map['symbol_links']
    assert {'source': item, 'target': index, 'kind': 'links', 'count': 1} in code_map['symbol_links']
    assert {'source': index, 'target': home, 'kind': 'renders', 'count': 1} in code_map['symbol_links']


def test_map_marks_functions_no_production_code_names_and_draws_the_recorded_clones(tmp_path, monkeypatch):
    monkeypatch.setattr(quality, 'ROOT', tmp_path)
    sources = {
        'backend/tools.py': "import functools\n\n\ndef used():\n    return 1\n\n\ndef orphan():\n    return used()\n\n\n"
                            "@functools.cache\ndef registered():\n    return 3\n\n\ndef by_name():\n    return 4\n\n\ndef in_template():\n    return 5\n\n\n"
                            "class Row:\n    def __repr__(self):\n        return getattr(self, 'by_name')\n",
        'migrations/step.py': 'def upgrade():\n    pass\n',
        'templates/page.html': '{{ in_template() }}\n',
        'frontend/src/page.ts': (
            "export function active(): void {}\n"
            "function orphanScript(): void {}\n"
            "class Panel {\n    constructor() {}\n    open(): void {}\n}\n"
            "export const PageHandle = { start: active };\nnew Panel();\n"
        ),
        # A second declaration with the same name (`active`) is NOT hidden by the used one in page.ts.
        'frontend/src/copy.ts': 'export function active(): void {}\n',
    }
    for name, text in sources.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    (tmp_path / 'quality/raw').mkdir(parents=True)
    places = [{'file': 'app:frontend/src/page.ts', 'start': 1, 'end': 12, 'start_column': 0}, {'file': 'app:frontend/src/copy.ts', 'start': 1, 'end': 12}]
    (tmp_path / 'quality/raw/debt.json').write_text(json.dumps({'findings': [
        {'id': 'one', 'kind': 'clone', 'files': ['app:frontend/src/page.ts', 'app:frontend/src/copy.ts'], 'lines': 12, 'fragment': 'text', 'locations': places},
        {'id': 'two', 'kind': 'clone', 'files': ['app:frontend/src/page.ts', 'app:tests/gone.ts'], 'lines': 12, 'fragment': 'text', 'locations': places}]}))
    module = dict(id='app.web', title='web', responsibility='r', dependencies=[], paths={'source': [], 'tests': []})
    code_map = quality.build_map({'app': tmp_path}, {'app': {'modules': [module], 'contracts': []}}, {('app', name): 'app.web' for name in sources})
    # Semantic TypeScript usage distinguishes `page.ts:active` (referenced by PageHandle) from `copy.ts:active` (unused).
    unused = sorted((row['file'], row['name']) for row in code_map['symbols'] if row.get('unused'))
    assert unused == [
        ('app:backend/tools.py', 'Row'),
        ('app:backend/tools.py', 'orphan'),
        ('app:frontend/src/copy.ts', 'active'),
        ('app:frontend/src/page.ts', 'Panel.open'),
        ('app:frontend/src/page.ts', 'orphanScript'),
    ]
    assert all('unused' not in row for row in code_map['symbols'] if (row['file'], row['name']) in {
        ('app:backend/tools.py', 'used'),
        ('app:frontend/src/page.ts', 'active'),
    })
    # A clone joins two files of the map; its lines come from the last duplication run.
    assert code_map['clones'] == [{'files': ['app:frontend/src/page.ts', 'app:frontend/src/copy.ts'], 'lines': 12, 'locations': [
        {'file': 'app:frontend/src/page.ts', 'start': 1, 'end': 12}, {'file': 'app:frontend/src/copy.ts', 'start': 1, 'end': 12}]}]


def test_route_table_matches_the_registered_flask_routes(app):
    found = set()
    for path in sorted((quality.ROOT / 'backend').rglob('*.py')):
        fid = 'app:' + path.relative_to(quality.ROOT).as_posix()
        found.update((route['pattern'], route['endpoint'], tuple(route['methods'])) for route in quality.flask_routes(fid, ast.parse(path.read_text())))
    registered = {(rule.rule, rule.endpoint, tuple(sorted(rule.methods - {'HEAD', 'OPTIONS'})))
                  for rule in app.url_map.iter_rules() if rule.endpoint != 'static'}
    assert found == registered


@pytest.mark.parametrize(('url', 'pattern'), [
    ('/api/report_progress/', '/api/report_progress/<task_id>'),
    ('/api/data?{}', '/api/data'),
    ('/docs/a/b', '/docs/<path:page>'),
    ('/docs/assets/x.png', '/docs/assets/<path:filename>'),
    ('/api/routes/{}/popup', None),
])
def test_urls_match_the_most_specific_route(url, pattern):
    routes = [dict(pattern=rule, regex=quality.route_regex(rule)) for rule in
              ('/api/report_progress/<task_id>', '/api/data', '/docs/<path:page>', '/docs/assets/<path:filename>', '/api/routes/gtfs/popup')]
    match = quality.match_route(url, routes)
    assert (match['pattern'] if match else None) == pattern


def test_a_url_with_runtime_parts_reaches_every_route_it_can_name():
    rules = ('/api/exports/<task_id>/progress', '/api/exports/<task_id>/cancel', '/api/exports', '/api/data')
    routes = [dict(pattern=rule, regex=quality.route_regex(rule)) for rule in rules]
    # No one route: the last part is known only at runtime, so it stands for any segment.
    assert quality.match_route('/api/exports/{}/{}', routes) is None
    assert [route['pattern'] for route in quality.runtime_routes('/api/exports/{}/{}?verbose=1', routes)] == list(rules[:2])
    assert quality.runtime_routes('/api/gone', routes) == []
    assert quality.runtime_routes('/api/{}/gone', routes) == []
