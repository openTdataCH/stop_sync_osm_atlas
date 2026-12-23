#!/usr/bin/env python3
"""The quality catalog check, the evidence of a run and the code map. No service required."""
from __future__ import annotations

import argparse
import ast
from collections import Counter
from datetime import datetime, timezone
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.version import engine_dir  # noqa: E402
from scripts import build_workflow_flows  # noqa: E402

CODE_SUFFIXES = {'.py', '.ts', '.js', '.mjs', '.cjs', '.css', '.html', '.sql', '.sh', '.yml', '.yaml', '.json', '.toml'}


def read_json(path, default=None):
    return json.loads(path.read_text()) if path.exists() else default


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')


def git(root, *args):
    result = subprocess.run(['git', '-c', f'safe.directory={root}', '-C', str(root), *args], capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else None


def revision(root):
    return git(root, 'rev-parse', 'HEAD') if root else None


def repository_fingerprint(root):
    """Hash Git's tracked and new nonignored inputs, so a run cannot reuse evidence measured on other source."""
    root = Path(root)
    listed = git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z')
    if listed is None:
        return None
    digest = hashlib.sha256()
    for name in sorted(set(listed.rstrip('\0').split('\0'))):
        if not name or name == 'quality/evidence.json' or name.startswith(('quality/raw/', 'documentation/generated/')):
            continue
        path = root / name
        if path.is_file() and not path.is_symlink():
            digest.update(name.encode() + b'\0' + path.read_bytes() + b'\0')
    return digest.hexdigest()


def matches(path, pattern):
    # **/ also matches zero directory levels, unlike fnmatch alone.
    return fnmatch.fnmatchcase(path, pattern) or ('**/' in pattern and matches(path, pattern.replace('**/', '', 1)))


def excluded(path, rules):
    return any(matches(path, rule['pattern']) for rule in rules)


def schema_validate(value, schema):
    from jsonschema import Draft202012Validator
    errors = sorted(Draft202012Validator(read_json(schema)).iter_errors(value), key=lambda error: str(error.path))
    if errors:
        raise ValueError('; '.join(f'{list(error.path)}: {error.message}' for error in errors))


def source_files(root, catalog, exclusions):
    result = set()
    discovered = git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z')
    if discovered is not None:
        result.update(name for name in discovered.rstrip('\0').split('\0')
                      if Path(name).suffix in CODE_SUFFIXES and (root / name).is_file() and not (root / name).is_symlink())
    for directory in catalog.get('source_roots', ['src']):
        result.update(path.relative_to(root).as_posix() for path in (root / directory).rglob('*')
                      if path.is_file() and not path.is_symlink() and path.suffix in CODE_SUFFIXES)
    result.update(name for name in catalog.get('source_files', []) if (root / name).is_file())
    return sorted(path for path in result if not excluded(path, exclusions + catalog.get('exclusions', [])))


def owners_of(path, modules):
    """The modules whose pattern for ``path`` has the longest fixed start: a file named in full beats the pattern of
    its directory, and a deeper directory beats a shallower one. Anything but one owner is an error."""
    fixed = {module['id']: max((len(glob.split('*', 1)[0]) for glob in module['paths']['source'] if matches(path, glob)), default=None)
             for module in modules}
    longest = max((length for length in fixed.values() if length is not None), default=None)
    return [mid for mid, length in fixed.items() if length is not None and length == longest]


def load_catalogs(engine_root=None):
    roots = {'app': ROOT}
    if engine_root:
        roots['engine'] = Path(engine_root).resolve()
    exclusions = read_json(ROOT / 'quality/exclusions.json')['source']
    catalogs, ownership = {}, {}
    for repo, root in roots.items():
        path = root / 'quality/modules.json'
        catalog = read_json(path)
        if catalog is None:
            raise ValueError(f'Missing {repo} catalog: {path}')
        schema_validate(catalog, ROOT / 'quality/modules.schema.json')
        catalogs[repo] = catalog
        for path in source_files(root, catalog, exclusions):
            owners = owners_of(path, catalog['modules'])
            if len(owners) != 1:
                raise ValueError(f'{repo}:{path} needs exactly one owner, found {owners}')
            ownership[(repo, path)] = owners[0]
    return roots, catalogs, ownership


def import_bindings(tree, module_name):
    """Yield (bound name, module, imported attribute, line) for every Python import."""
    package = module_name.rsplit('.', 1)[0]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.asname, alias.name, None, node.lineno
        elif isinstance(node, ast.ImportFrom):
            prefix = node.module or ''
            if node.level:
                parents = package.split('.')
                prefix = '.'.join(parents[:len(parents) - node.level + 1] + ([prefix] if prefix else []))
            for alias in node.names:
                yield alias.asname or alias.name, prefix, alias.name, node.lineno


def import_names(tree, module_name):
    seen = set()
    for _, module, attribute, line in import_bindings(tree, module_name):
        for name in [module] + ([f'{module}.{attribute}'] if attribute else []):
            if (name, line) not in seen:
                seen.add((name, line))
                yield name, line


def python_module(path):
    return path.removeprefix('src/').removesuffix('.py').replace('/', '.').removesuffix('.__init__')


def import_context(path):
    name = python_module(path)
    return name + '.__init__' if path.endswith('/__init__.py') else name


def architecture(roots, ownership):
    violations = []
    for (repo, path), owner in ownership.items():
        if not path.endswith('.py'):
            continue
        for name, line in import_names(ast.parse((roots[repo] / path).read_text()), import_context(path)):
            forbidden = repo == 'app' and name.split('.')[0] in {'osm_public_transport_matcher', 'matching_and_import_db'}
            forbidden |= repo == 'engine' and name.split('.')[0] in {'backend', 'flask', 'sqlalchemy', 'geoalchemy2'}
            forbidden |= owner == 'engine.core-matching' and any(name == prefix or name.startswith(prefix + '.') for prefix in (
                'osm_public_transport_matcher.acquisition', 'osm_public_transport_matcher.adapters', 'osm_public_transport_matcher.profiles', 'osm_public_transport_matcher.results',
            ))
            if forbidden:
                violations.append({'module': owner, 'file': path, 'line': line, 'import': name})
    return violations


def module_items(catalogs):
    return [(repo, module) for repo, catalog in catalogs.items() for module in catalog['modules']]


def undeclared_dependencies(roots, catalogs, ownership):
    """Static cross-module code references not declared in quality/modules.json."""
    code = build_map(roots, catalogs, ownership)
    owners = {item['id']: item['module'] for item in code['files']}
    declared = {module['id']: set(module.get('dependencies', [])) for _, module in module_items(catalogs)}
    found = {}
    for link in code['links']:
        if link['kind'] == 'links':
            continue
        source, target = owners.get(link['source']), owners.get(link['target'])
        if source and target and source != target and target not in declared.get(source, ()):
            found.setdefault((source, target), []).append(f"{link['source']} -> {link['target']} ({link['kind']})")
    return [
        {'source': source, 'target': target, 'examples': sorted(examples)[:5]}
        for (source, target), examples in sorted(found.items())
    ]


def check(roots, catalogs, ownership):
    items = module_items(catalogs)
    ids = [module['id'] for _, module in items]
    if len(ids) != len(set(ids)):
        raise ValueError('Duplicate module ID')
    for repo, module in items:
        root = roots[repo]
        for pattern in module['paths']['tests']:
            if not list(root.glob(pattern)):
                raise ValueError(f"{module['id']}: test pattern matches nothing: {pattern}")
        for dependency in module.get('dependencies', []):
            if dependency not in ids:
                raise ValueError(f"{module['id']}: unknown dependency {dependency}")
    for repo, catalog in catalogs.items():
        for contract in catalog.get('contracts', []):
            endpoints = contract['producers'] + contract['consumers']
            if not contract['producers'] or not contract['consumers'] or any(item not in ids for item in endpoints):
                raise ValueError(f"Incomplete contract endpoints: {contract['id']} (supply --engine-dir)")
            for path in contract['docs'] + contract['tests']:
                if not (roots[repo] / path).exists():
                    raise ValueError(f"Missing contract evidence: {path}")
    violations = architecture(roots, ownership)
    if violations:
        raise ValueError('Forbidden dependencies: ' + json.dumps(violations))
    undeclared = undeclared_dependencies(roots, catalogs, ownership)
    if undeclared:
        raise ValueError('Undeclared module dependencies (declare in quality/modules.json or remove the reference): ' + json.dumps(undeclared))
    return f'{len(ids)} modules, {len(ownership)} source files; ownership, references and architecture pass'


def relative_report_path(name, root):
    path = Path(name)
    if path.is_absolute():
        try:
            return path.relative_to(root).as_posix()
        except ValueError:
            # CI checkout prefixes differ from the computer rendering the report.
            for marker in ('/backend/', '/frontend/src/', '/static/js/', '/src/osm_public_transport_matcher/', '/tests/'):
                if marker in name:
                    return marker[1:] + name.split(marker, 1)[1]
            return None
    return name.removeprefix('./')


def coverage_files(raw, root, javascript=False):
    if javascript:
        files = {}
        for name, data in raw.items():
            path = relative_report_path(name, root)
            statements = data.get('statementMap', {})
            line_hits = {}
            for key, value in data.get('s', {}).items():
                line = statements[key]['start']['line']
                line_hits[line] = max(value, line_hits.get(line, 0))
            branches = [hit for values in data.get('b', {}).values() for hit in values]
            files[path] = dict(lines=len(line_hits), covered_lines=sum(hit > 0 for hit in line_hits.values()),
                               branches=len(branches), covered_branches=sum(hit > 0 for hit in branches),
                               executed_lines=[line for line, hit in line_hits.items() if hit], measured_lines=list(line_hits))
        return files
    if not raw.get('meta', {}).get('branch_coverage'):
        raise ValueError('Python report was not collected with branch coverage')
    return {relative_report_path(name, root): dict(lines=data['summary']['num_statements'],
            covered_lines=data['summary']['covered_lines'], branches=data['summary']['num_branches'],
            covered_branches=data['summary']['covered_branches'], executed_lines=data['executed_lines'],
            measured_lines=data['executed_lines'] + data['missing_lines']) for name, data in raw['files'].items()}


def percent(covered, total):
    return round(100 * covered / total, 2) if total else None


def coverage_sanity(roots, ownership):
    """Fail required checks when collection is incomplete or belongs to old inputs."""
    raw_dir = ROOT / 'quality/raw'
    manifest = read_json(raw_dir / 'checks.json', {})
    if manifest.get('fingerprints') != {repo: repository_fingerprint(root) for repo, root in roots.items()}:
        raise ValueError('Coverage evidence does not match current source inputs; rerun make quality')
    checked = 0
    for repo, name, js in [('app', 'app-python-coverage.json', False), ('engine', 'engine-python-coverage.json', False), ('app', 'javascript-coverage.json', True)]:
        if repo not in roots:
            raise ValueError(f'{repo}: checkout required for coverage sanity')
        raw = read_json(raw_dir / name)
        if not raw:
            raise ValueError(f'Missing coverage artifact: {name}')
        files = coverage_files(raw, roots[repo], js)
        prefix = 'frontend/src/' if js else 'backend/' if repo == 'app' else 'src/'
        suffix = '.ts' if js else '.py'
        expected = {path for r, path in ownership if r == repo and path.startswith(prefix) and path.endswith(suffix)}
        missing = sorted(expected - files.keys())
        if missing:
            raise ValueError(f'{name}: missing production files: {missing}')
        if not expected or not sum(files[path]['covered_lines'] for path in expected):
            raise ValueError(f'{name}: no executed production statements')
        for path in expected:
            row = files[path]
            for total, covered in [('lines', 'covered_lines'), ('branches', 'covered_branches')]:
                if not 0 <= row[covered] <= row[total]:
                    raise ValueError(f'{name}: invalid {total} totals for {path}')
        checked += len(expected)
    return f'Coverage sanity passes for {checked} production files across Python and TypeScript'


def testcase_file(attributes, root=None):
    if attributes.get('file'):
        return attributes['file']
    parts = attributes.get('classname', '').split('.')
    if root is not None:
        for length in range(len(parts), 0, -1):
            candidate = '/'.join(parts[:length]) + '.py'
            if (Path(root) / candidate).is_file():
                return candidate
    # Pytest's default xunit2 format omits `file` and appends test classes to
    # `classname`. Keep normal test-module names portable across checkouts.
    for index in range(len(parts) - 1, -1, -1):
        if parts[index].startswith('test_'):
            return '/'.join(parts[:index + 1]) + '.py'
    return '/'.join(parts) + '.py'


def test_results(path, javascript=False, root=None, directory=None):
    """One row per test. JUnit of Playwright names the file inside its test ``directory`` as the classname."""
    if not path.exists():
        return []
    if javascript:
        raw = read_json(path)
        return [{'file': row['name'], 'failed': row['status'] != 'passed', 'skipped': sum(a['status'] in {'pending', 'todo', 'disabled'} for a in row['assertionResults']),
                 'count': len(row['assertionResults'])} for row in raw.get('testResults', [])]
    return [{'file': f"{directory}/{row.attrib['classname']}" if directory else testcase_file(row.attrib, root),
             'test_id': f"{row.attrib.get('classname', '')}::{row.attrib['name']}" if row.attrib.get('name') else None,
             'failed': row.find('failure') is not None or row.find('error') is not None,
             'skipped': int(row.find('skipped') is not None), 'count': 1} for row in ET.parse(path).iter('testcase')]


def report(roots, catalogs, ownership):
    """The evidence of the run recorded in quality/raw, by module. Evidence of other source is refused, never shown."""
    raw_dir = ROOT / 'quality/raw'
    manifest = read_json(raw_dir / 'checks.json', {})
    revisions = {repo: revision(roots.get(repo)) for repo in ('app', 'engine')}
    if manifest.get('fingerprints') != {repo: repository_fingerprint(root) for repo, root in roots.items()} or manifest.get('revision') != revisions:
        raise ValueError('quality/raw holds no evidence of the current source; run make quality, or `map` for the code map alone')
    all_files, invalid = {}, []
    for repo, name, js in [('app', 'app-python-coverage.json', False), ('engine', 'engine-python-coverage.json', False), ('app', 'javascript-coverage.json', True)]:
        data = read_json(raw_dir / name)
        if data and repo in roots:
            try:
                files = coverage_files(data, roots[repo], js)
                if sum(row['covered_lines'] for row in files.values()) == 0:
                    raise ValueError('No production statements executed')
                all_files.update({(repo, path): row for path, row in files.items()})
            except (ValueError, KeyError, TypeError) as error:
                invalid.append(f'{name}: {error}')
    debt = read_json(raw_dir / 'debt.json', {})
    accepted = {finding['id'] for finding in read_json(ROOT / 'quality/baseline.json', {}).get('findings', [])}
    violations = architecture(roots, ownership)
    tests = {repo: test_results(raw_dir / f'{repo}-tests.xml', root=roots[repo]) for repo in roots}
    tests['app'] += test_results(raw_dir / 'javascript-tests.json', True)
    # The testDir of playwright.config.mjs.
    tests['app'] += test_results(raw_dir / 'e2e-tests.xml', directory='tests/e2e')
    modules = {}
    for repo, module in module_items(catalogs):
        mid = module['id']
        owned = [path for (r, path), owner in ownership.items() if owner == mid and r == repo]
        executable = [path for path in owned if (path.startswith(('backend/', 'src/')) and path.endswith('.py')) or (path.startswith('frontend/src/') and path.endswith('.ts'))]
        missing = [path for path in executable if (repo, path) not in all_files]
        measured = [all_files[(repo, path)] for path in executable if (repo, path) in all_files]
        cov = {'status': 'not_measured'}
        if measured:
            cov = {'status': 'invalid' if missing or invalid else 'measured',
                   'lines': percent(sum(row['covered_lines'] for row in measured), sum(row['lines'] for row in measured)),
                   'branches': percent(sum(row['covered_branches'] for row in measured), sum(row['branches'] for row in measured)),
                   'missing_files': missing, 'errors': invalid}
        if not executable:
            cov = {'status': 'not_applicable'}
        cases = [row for row in tests[repo] if any(matches(relative_report_path(row['file'], roots[repo]) or '', pattern) for pattern in module['paths']['tests'])]
        expected_tests = {path.relative_to(roots[repo]).as_posix() for pattern in module['paths']['tests'] for path in roots[repo].glob(pattern)}
        missing_tests = sorted(expected_tests - {relative_report_path(row['file'], roots[repo]) for row in cases})
        test_status = 'not_measured' if not cases else 'fail' if any(row['failed'] for row in cases) else 'attention' if any(row['skipped'] for row in cases) or missing_tests else 'pass'
        clones = [finding for finding in debt.get('findings', []) if mid in finding['modules']]
        new = [finding for finding in clones if finding['id'] not in accepted]
        modules[mid] = dict(
            tests={'status': test_status, 'count': sum(row['count'] for row in cases), 'skipped': sum(row['skipped'] for row in cases), 'missing_files': missing_tests},
            coverage=cov,
            duplication={'status': 'not_measured' if not debt else 'attention' if new else 'pass', 'count': len(clones), 'new': len(new)},
            architecture={'status': 'fail' if any(row['module'] == mid for row in violations) else 'pass', 'violations': [row for row in violations if row['module'] == mid]})
    artifact = dict(
        schema_version=1, revision=revisions, generated_at=datetime.now(timezone.utc).isoformat(),
        completeness='partial' if any(row[lane]['status'] in {'not_measured', 'invalid'} for row in modules.values() for lane in ('tests', 'coverage')) else 'complete',
        checks=manifest.get('checks', []), modules=modules, tools=manifest.get('tool_versions', {}),
        # Each measured file on its own, so the map can colour a file by its coverage, not only by its module's.
        files={f'{repo}:{path}': {'lines': percent(row['covered_lines'], row['lines']), 'branches': percent(row['covered_branches'], row['branches'])}
               for (repo, path), row in all_files.items() if (repo, path) in ownership})
    schema_validate(artifact, ROOT / 'quality/report.schema.json')
    return artifact


def write_evidence(report, code_map, data_flows=None, workflow_coverage=None):
    """The one generated file: what the dashboard shows. A map built alone has no report."""
    payload = dict(schema_version=1, report=report, code_map=code_map)
    if data_flows is not None:
        payload['data_flows'] = data_flows
    if workflow_coverage is not None:
        payload['workflow_coverage'] = workflow_coverage
    write_json(ROOT / 'quality/evidence.json', payload)


def _e2e_workflow_statuses(junit_path):
    statuses = {}
    if not junit_path.is_file():
        return statuses
    pattern = re.compile(r'\b(SWEEP_[A-Z0-9_]+|[PFW]\d+)\b')
    for row in ET.parse(junit_path).iter('testcase'):
        name = row.attrib.get('name', '')
        # Playwright formats testcase names as "<describe> › <test>"; prefer the leaf test title
        # so multi-workflow describe blocks credit the exact workflow or sweep.
        leaf = name.rsplit('›', 1)[-1]
        match = pattern.search(leaf) or pattern.search(name)
        if not match:
            continue
        wf_id = match.group(1)
        failed = row.find('failure') is not None or row.find('error') is not None
        skipped = row.find('skipped') is not None
        if failed:
            statuses[wf_id] = 'fail'
        elif not skipped and statuses.get(wf_id) != 'fail':
            statuses[wf_id] = 'pass'
    return statuses


def build_workflow_artifacts(code_map, ownership):
    """Build optional ``data_flows`` and ``workflow_coverage`` when E2E artifacts exist."""
    raw_dir = ROOT / 'quality/raw'
    env_trace = os.getenv('E2E_TRACE_DIR')
    trace_dir = Path(env_trace) if env_trace and Path(env_trace).is_dir() else raw_dir / 'e2e-trace'

    def _raw_or_env(filename, env_name):
        candidate = raw_dir / filename
        if candidate.is_file():
            return read_json(candidate)
        env_path = os.getenv(env_name)
        return read_json(Path(env_path)) if env_path and Path(env_path).is_file() else None

    e2e_frontend = _raw_or_env('e2e-frontend-coverage.json', 'E2E_FRONTEND_COVERAGE')
    e2e_backend = _raw_or_env('e2e-backend-coverage.json', 'E2E_BACKEND_COVERAGE')
    workflow_statuses = _e2e_workflow_statuses(raw_dir / 'e2e-tests.xml')
    # Pipeline workflows P1–P3 run in scripts/run_pipeline_workflows.py (which exits non-zero on
    # failure before Playwright starts), so any traced P-workflow with E2E results passed.
    if workflow_statuses:
        for pid in ('P1', 'P2', 'P3'):
            workflow_statuses.setdefault(pid, 'pass')
    data_flows = build_workflow_flows.build_data_flows(
        trace_dir,
        code_map=code_map,
        ownership=ownership,
        frontend_e2e_coverage=e2e_frontend,
        backend_e2e_coverage=e2e_backend,
        workflow_statuses=workflow_statuses,
    )
    trace_wfs_by_file = {}
    for wf in (data_flows or {}).get('workflows', ()):
        for fpath in wf.get('files', ()):
            trace_wfs_by_file.setdefault(fpath, []).append(wf['id'])
    workflow_coverage = build_workflow_flows.build_workflow_coverage(
        ownership=ownership,
        unit_python_coverage=read_json(raw_dir / 'app-python-coverage.json'),
        unit_engine_coverage=read_json(raw_dir / 'engine-python-coverage.json'),
        unit_js_coverage=read_json(raw_dir / 'javascript-coverage.json'),
        e2e_python_coverage=e2e_backend,
        e2e_frontend_coverage=e2e_frontend,
        trace_workflows_by_file=trace_wfs_by_file,
    )
    return data_flows, workflow_coverage


TS_FACTS = Path(__file__).resolve().parent / 'quality_ts_symbols.mjs'
JS_FACTS = TS_FACTS
DEFINITIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
ROUTE_DECORATORS = {'route', 'get', 'post', 'put', 'patch', 'delete'}
TEMPLATE_TAG = re.compile(r'{%-?\s*(extends|include|import|from)\s+(["\'])(.+?)\2')
TEMPLATE_URL_FOR = re.compile(r'url_for\(\s*(["\'])([\w.]+)\1')
TEMPLATE_PATH = re.compile(r'(["\'])(/[^"\'\s<>{}]+)\1')
URL_PLACEHOLDER = '{}'
# Names a framework calls, never the code: a migration's two steps and a JavaScript/TypeScript class's constructor.
FRAMEWORK_NAMES = {'upgrade', 'downgrade', 'constructor'}


def is_frontend_script(path):
    return (path.endswith('.ts') and not path.endswith('.d.ts')) or path.endswith('.js')


def typescript_facts(paths):
    """Analyze TypeScript/JavaScript modules with the TypeScript Compiler API (ts.createProgram + ts.TypeChecker)."""
    if not paths:
        return {}
    result = subprocess.run(['node', str(TS_FACTS)], input=json.dumps([str(path) for path in paths]), capture_output=True, text=True)
    if result.returncode:
        raise ValueError(f'TypeScript analysis failed: {result.stderr.strip()}')
    return json.loads(result.stdout)


javascript_facts = typescript_facts


def flask_routes(fid, tree):
    """The routes a Python file registers on a Flask app or blueprint it creates, each pointing at its view function."""
    owners = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            constructor = getattr(node.value.func, 'id', getattr(node.value.func, 'attr', None))
            if constructor in {'Flask', 'Blueprint'}:
                name = node.value.args[0].value if constructor == 'Blueprint' and node.value.args and isinstance(node.value.args[0], ast.Constant) else None
                owners.update({target.id: name for target in node.targets if isinstance(target, ast.Name)})
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for decorator in node.decorator_list:
            if not (isinstance(decorator, ast.Call) and isinstance(decorator.func, ast.Attribute) and decorator.func.attr in ROUTE_DECORATORS
                    and isinstance(decorator.func.value, ast.Name) and decorator.func.value.id in owners
                    and decorator.args and isinstance(decorator.args[0], ast.Constant)):
                continue
            keywords = {keyword.arg: keyword.value for keyword in decorator.keywords}
            methods = ['GET'] if decorator.func.attr == 'route' else [decorator.func.attr.upper()]
            if isinstance(keywords.get('methods'), (ast.List, ast.Tuple)):
                methods = [item.value.upper() for item in keywords['methods'].elts if isinstance(item, ast.Constant)]
            endpoint = keywords['endpoint'].value if isinstance(keywords.get('endpoint'), ast.Constant) else node.name
            blueprint = owners[decorator.func.value.id]
            yield dict(pattern=decorator.args[0].value, methods=sorted(methods), endpoint=f'{blueprint}.{endpoint}' if blueprint else endpoint,
                       symbol=f'{fid}:{node.name}@{node.lineno}', file=fid, line=node.lineno)


def route_regex(pattern):
    """A Flask URL rule as a regular expression: ``<path:name>`` spans segments, every other converter is one segment."""
    regex = re.sub(r'<path:[^>]+>', '.+', re.escape(pattern))
    return re.compile('^' + re.sub(r'<[^>]+>', '[^/]+', regex) + '$')


def match_route(url, routes):
    """The route a URL string reaches, or None. Runtime parts match any segment; a string ending in ``/`` expects one more."""
    path = re.split(r'[?#]', url, maxsplit=1)[0].replace(URL_PLACEHOLDER, 'x')
    candidates = [path] + ([path + 'x'] if path.endswith('/') else [])
    found = [route for route in routes if any(route['regex'].match(candidate) for candidate in candidates)]
    # Flask prefers the rule with the most fixed text, as `/docs/assets/<path>` over `/docs/<path>`.
    return max(found, key=lambda route: len(re.sub(r'<[^>]+>', '', route['pattern'])), default=None)


def runtime_routes(url, routes):
    """Every route a URL with runtime parts can reach when it names none: each part stands for any one segment of a
    rule, fixed or not, so ``/api/exports/{}/{}`` reaches the progress, download and cancel routes of an export."""
    path = re.split(r'[?#]', url, maxsplit=1)[0]
    if URL_PLACEHOLDER not in path:
        return []
    shape = re.compile('^' + re.escape(path).replace(re.escape(URL_PLACEHOLDER), '[^/]+') + '$')
    return [route for route in routes if shape.match(re.sub(r'<[^>]+>', 'x', route['pattern']))]


def unique_rows(rows):
    """Rows without repeats, in file and line order. A nested function's call is seen from its enclosing function too."""
    return sorted({json.dumps(row, sort_keys=True): row for row in rows}.values(), key=lambda row: (row['file'], row['line'], json.dumps(row, sort_keys=True)))


def build_map(roots, catalogs, ownership):
    """The code map the dashboard draws: modules, files, functions and the links between them, read from the source
    without running it."""
    nodes, edges, file_ids, symbols = [], [], {}, {}
    def edge(source, target, kind, **extra):
        edges.append(dict(source=source, target=target, kind=kind, **extra))
    texts = {(repo, path): (roots[repo] / path).read_text() for repo, path in ownership}
    for (repo, path), mid in ownership.items():
        fid = f'{repo}:{path}'
        nodes.append(dict(id=fid, kind='file', module=mid, lines=len(texts[(repo, path)].splitlines())))
        if path.endswith('.py'):
            file_ids[(repo, python_module(path))] = fid
    python, top = {}, {}
    entry_sources = {}
    for repo, root in roots.items():
        entries_manifest = read_json(root / 'frontend/entries.json')
        if entries_manifest:
            for item in entries_manifest.get('entries', []):
                if item.get('output') and item.get('source'):
                    entry_sources[(repo, item['output'])] = item['source']
    ts_path_to_fid = {str(roots[repo] / path): f'{repo}:{path}' for repo, path in ownership if is_frontend_script(path)}
    ts_facts = typescript_facts(list(ts_path_to_fid))
    ts_sids, ts_used_symbols = {}, set()
    # Route references, resolved once every route is known: (source, file, URL or endpoint, line, link kind).
    routes, urls, endpoints, rendered, unmatched, dynamic = [], [], [], [], [], []
    # How often the production code spells each name, and the functions whose name a framework may call unseen.
    mentions, called_unseen, templates = {'py': Counter(), 'ts': Counter()}, set(), []
    def line_of(text, offset):
        return text.count('\n', 0, offset) + 1
    for (repo, path), mid in ownership.items():
        fid = f'{repo}:{path}'
        text = texts[(repo, path)]
        if path.endswith('.py'):
            tree = ast.parse(text)
            routes.extend(flask_routes(fid, tree))
            local = {}
            for node in ast.walk(tree):
                if isinstance(node, DEFINITIONS):
                    sid = f'{fid}:{node.name}@{node.lineno}'
                    local.setdefault(node.name, []).append(sid)
                    nodes.append(dict(id=sid, kind='symbol', name=node.name, line=node.lineno, module=mid, language='py', callable=True))
                    symbols[sid] = node
                    # A decorator hands the function to a framework: a route, a command, a fixture, a property.
                    if node.decorator_list or re.fullmatch(r'__\w+__', node.name):
                        called_unseen.add(sid)
                elif isinstance(node, (ast.Name, ast.Attribute, ast.alias)):
                    mentions['py'][getattr(node, 'id', None) or getattr(node, 'attr', None) or node.name.rsplit('.', 1)[-1]] += 1
                elif isinstance(node, ast.Constant) and isinstance(node.value, str) and re.fullmatch(r'[\w.:]+', node.value):
                    # A name handed over as text, as ``getattr(row, 'value')`` or an entry point ``package.module:main``.
                    mentions['py'].update(re.findall(r'[A-Za-z_]\w*', node.value))
            top[fid] = {node.name: f'{fid}:{node.name}@{node.lineno}' for node in tree.body if isinstance(node, DEFINITIONS)}
            python[fid] = (repo, path, tree, local)
        elif is_frontend_script(path):
            raw_path = str(roots[repo] / path)
            facts = ts_facts[raw_path]
            sids = [f"{fid}:{symbol['name']}@{symbol['line']}" for symbol in facts['symbols']]
            ts_sids[raw_path] = (fid, sids, facts)
            for symbol, sid in zip(facts['symbols'], sids):
                nodes.append(dict(id=sid, kind='symbol', name=symbol['name'], line=symbol['line'], module=mid, language='ts',
                                  callable=symbol['callable']))
                if symbol.get('used'):
                    ts_used_symbols.add(sid)
            mentions['ts'].update(facts['mentions'])
        elif path.endswith('.html'):
            templates.append(text)
            for match in TEMPLATE_TAG.finditer(text):
                rendered.append((fid, fid, match[3], line_of(text, match.start()), 'extends' if match[1] == 'extends' else 'includes'))
            for match in TEMPLATE_URL_FOR.finditer(text):
                if match[2] != 'static':
                    endpoints.append((fid, fid, match[2], line_of(text, match.start())))
            for match in re.finditer(r'url_for\(\s*([A-Za-z_]\w*)', text):
                dynamic.append(dict(file=fid, line=line_of(text, match.start()), kind='url_for', expression=match[1]))
            for match in TEMPLATE_PATH.finditer(text):
                urls.append((fid, fid, match[2], line_of(text, match.start()), False))
            loaded_targets = []
            for script in re.findall(r'<script\b[^>]*\bsrc\s*=\s*(["\'])(.*?)\1', text, re.S):
                src = script[1]
                match = re.search(r'filename=["\']([^"\']+)', src)
                loaded_targets.append(match[1] if match else src.removeprefix('/static/'))
            for target in re.findall(r'<script[^>]*filename=["\'](js/[^"\']+)', text):
                if target not in loaded_targets:
                    loaded_targets.append(target)
            for order, target in enumerate(loaded_targets):
                mapped = entry_sources.get((repo, target))
                if mapped and (repo, mapped) in ownership:
                    edge(fid, f'{repo}:{mapped}', 'loads', order=order)
                elif (repo, 'static/' + target) in ownership:
                    edge(fid, f'{repo}:static/{target}', 'loads', order=order)
    for raw_path, (fid, sids, facts) in ts_sids.items():
        for imp in facts['imports']:
            target_fid = ts_path_to_fid.get(imp['target'])
            if target_fid:
                edge(fid, target_fid, 'imports', line=imp['line'])
        for item in facts['links']:
            target_entry = ts_sids.get(item['targetFile'])
            if not target_entry:
                continue
            _, target_sids, _ = target_entry
            source_id = fid if item['source'] is None else sids[item['source']]
            target_id = target_sids[item['target']]
            edge(source_id, target_id, item['kind'], line=item['line'])
        requested = {item['url'] for item in facts['requests'] if item['url']}
        for item in facts['requests']:
            if not item['url']:
                dynamic.append(dict(file=fid, line=item['line'], kind='request', expression=item['expression']))
        for item in facts['strings']:
            urls.append((fid, fid, item['value'], item['line'], item['value'] in requested))
    imports = {fid: list(import_bindings(tree, import_context(path))) for fid, (repo, path, tree, _) in python.items()}
    # A package re-exports what its __init__ imports, as `results:write_bundle` does.
    exports = {fid: {**{name: top[target][attribute] for name, module, attribute, _ in imports[fid]
                        if attribute and (target := file_ids.get((python[fid][0], module))) and attribute in top[target]}, **top[fid]}
               for fid in python}
    for fid, (repo, path, tree, local) in python.items():
        # `from package import submodule` reaches the submodule, not the package's __init__.
        bound_modules, bound_symbols = {}, {}
        for name, module, attribute, line in imports[fid]:
            submodule = file_ids.get((repo, f'{module}.{attribute}')) if attribute else None
            target = submodule or file_ids.get((repo, module))
            if not target:
                continue
            edge(fid, target, 'imports', line=line)
            if submodule or (name and not attribute):
                bound_modules[name] = target
            elif attribute in exports[target]:
                bound_symbols[name] = exports[target][attribute]
                edge(fid, bound_symbols[name], 'uses', line=line)
        for sid in [key for values in local.values() for key in values]:
            for call in ast.walk(symbols[sid]):
                if not isinstance(call, ast.Call):
                    continue
                flask_helper = getattr(call.func, 'id', getattr(call.func, 'attr', None))
                if flask_helper in {'render_template', 'url_for'} and call.args:
                    argument = call.args[0]
                    if isinstance(argument, ast.Constant) and isinstance(argument.value, str):
                        if flask_helper == 'render_template':
                            rendered.append((sid, fid, argument.value, call.lineno, 'renders'))
                        elif argument.value != 'static':
                            endpoints.append((sid, fid, argument.value, call.lineno))
                    else:
                        dynamic.append(dict(file=fid, line=call.lineno, kind=flask_helper, expression=ast.unparse(argument)))
                if isinstance(call.func, ast.Name):
                    targets = local.get(call.func.id) or ([bound_symbols[call.func.id]] if call.func.id in bound_symbols else [])
                elif isinstance(call.func, ast.Attribute) and isinstance(call.func.value, ast.Name) and call.func.value.id in bound_modules:
                    target = exports.get(bound_modules[call.func.value.id], {}).get(call.func.attr)
                    targets = [target] if target else []
                else:
                    targets = []
                for target in targets:
                    edge(sid, target, 'calls', line=call.lineno)
    # Requests and links reach a view function through its URL rule or its endpoint name. Asking an API route, or
    # sending a request, uses the view's code. Any other reference to a page is a link, recorded but drawing no
    # module arrow: following a link does not use the page's code.
    for route in routes:
        route['regex'] = route_regex(route['pattern'])
    by_endpoint = {route['endpoint']: route for route in routes}
    def route_kind(route, request=False):
        return 'requests' if request or route['pattern'].startswith('/api/') else 'links'
    for source, fid, url, line, request in urls:
        route = match_route(url, routes)
        reached = [route] if route else runtime_routes(url, routes)
        for route in reached:
            edge(source, route['symbol'], route_kind(route, request), line=line)
        if not reached and (request or url.startswith('/api/')):
            unmatched.append(dict(file=fid, line=line, kind='url', reference=url))
    for source, fid, endpoint, line in endpoints:
        if endpoint in by_endpoint:
            edge(source, by_endpoint[endpoint]['symbol'], route_kind(by_endpoint[endpoint]), line=line)
        else:
            unmatched.append(dict(file=fid, line=line, kind='endpoint', reference=endpoint))
    for source, fid, name, line, kind in rendered:
        repo = fid.split(':', 1)[0]
        if (repo, f'templates/{name}') in ownership:
            edge(source, f'{repo}:templates/{name}', kind, line=line)
        elif not (roots[repo] / 'templates' / name).is_file():
            unmatched.append(dict(file=fid, line=line, kind='template', reference=name))
        # A template that exists but is no code file, as llms.txt, has no node to link to.
    # A Python function is unused when the production code never spells its name again. A TypeScript function or
    # method is unused when the TypeScript type checker finds no production call or value reference to that exact
    # declaration. Routes and names a framework calls are used without being spelled.
    used_unseen = called_unseen | {route['symbol'] for route in routes}
    template_names = set(re.findall(r'[A-Za-z_$][\w$]*', '\n'.join(templates)))
    for node in nodes:
        if node['kind'] != 'symbol':
            continue
        name = node['name'].rsplit('.', 1)[-1]
        if node['language'] == 'ts':
            is_used = node['id'] in ts_used_symbols or name in FRAMEWORK_NAMES or node['id'] in used_unseen or name in template_names
        else:
            is_used = mentions['py'][name] > 0 or name in FRAMEWORK_NAMES or node['id'] in used_unseen or name in template_names
        node['unused'] = node['callable'] and not is_used
    graph = dict(generated_at=datetime.now(timezone.utc).isoformat(),
                 limitations=['Python import syntax is exact; runtime resolution can differ.',
                              'Python calls resolve through local definitions and imports only; calls through objects, attributes of instances and dynamic dispatch are missing.',
                              'TypeScript modules are analysed with the TypeScript Compiler API (ts.TypeChecker): static ES imports, local and cross-file calls, this.method() and typed object method calls are resolved across the program; dynamic property lookups and ambient global libraries remain unlinked.',
                              'HTTP requests and page links reach a Flask route through its URL text or url_for endpoint. A URL built at runtime is listed as a blind spot, not linked.',
                              'Shared database tables, external services and the data a view passes to its template are not links.',
                              'A TypeScript function or method is marked unused when the TypeScript type checker finds no production call or value reference to that declaration. A Python function is marked unused when no production code spells its name. A value that is no function or class is never marked.'],
                 routes=[{key: value for key, value in route.items() if key != 'regex'} for route in routes],
                 blind_spots=dict(unmatched=unique_rows(unmatched), dynamic=unique_rows(dynamic),
                                  shared_names=[]),
                 nodes=list({node['id']: node for node in nodes}.values()), edges=list({json.dumps(item, sort_keys=True): item for item in edges}.values()))
    return code_map(graph, catalogs)


def code_map(graph, catalogs):
    """Module, file, function and boundary view of the graph: what the code-quality dashboard draws."""
    nodes = {node['id']: node for node in graph['nodes']}
    def file_of(node_id):
        return node_id if nodes[node_id]['kind'] == 'file' else node_id.rsplit(':', 1)[0]
    links, used_by, route_users, symbol_links = {}, {}, {}, {}
    for item in graph['edges']:
        source, target = nodes.get(item['source']), nodes.get(item['target'])
        if not source or not target:
            continue
        key = (file_of(source['id']), file_of(target['id']), item['kind'])
        if key[0] != key[1]:
            links[key] = links.get(key, 0) + 1
        # The function view: every link with a function or class at one end, including links inside one file.
        if 'symbol' in (source['kind'], target['kind']) and source['id'] != target['id']:
            key = (source['id'], target['id'], item['kind'])
            symbol_links[key] = symbol_links.get(key, 0) + 1
        if item['kind'] in {'requests', 'links'}:
            route_users.setdefault((target['id'], item['kind']), set()).add(file_of(source['id']))
        # Following a link to a page does not use its code, so links are no part of a module's interface.
        if source['module'] != target['module'] and target['kind'] == 'symbol' and item['kind'] != 'links':
            used_by.setdefault(target['id'], set()).add(source['module'])
    symbols = {}
    for node in graph['nodes']:
        if node['kind'] == 'symbol':
            symbols.setdefault(file_of(node['id']), []).append(node)
    modules, interface = [], {}
    for repo, module in module_items(catalogs):
        modules.append(dict(id=module['id'], repository=repo, title=module['title'],
                            responsibility=module['responsibility'], dependencies=module.get('dependencies', []),
                            tests=module['paths']['tests']))
        interface[module['id']] = []
    for sid, users in sorted(used_by.items()):
        node = nodes[sid]
        interface[node['module']].append(dict(id=sid, name=node['name'], file=file_of(sid), line=node['line'], used_by=sorted(users)))
    known = {node['id'] for node in graph['nodes']}
    clones = [dict(files=finding['files'], lines=finding.get('lines'), locations=[{key: place[key] for key in ('file', 'start', 'end')} for place in finding['locations']])
              for finding in read_json(ROOT / 'quality/raw/debt.json', {}).get('findings', []) if finding['kind'] == 'clone' and set(finding['files']) <= known]
    contracts = [dict(id=contract['id'], title=contract.get('title', contract['id']), producers=contract['producers'], consumers=contract['consumers'])
                 for catalog in catalogs.values() for contract in catalog.get('contracts', [])]
    files = [dict(id=node['id'], module=node['module'], lines=node.get('lines', 0), symbols=len(symbols.get(node['id'], [])))
             for node in graph['nodes'] if node['kind'] == 'file']
    routes = [dict(route, requested_by=sorted(route_users.get((route['symbol'], 'requests'), ())),
                   linked_by=sorted(route_users.get((route['symbol'], 'links'), ())))
              for route in sorted(graph.get('routes', []), key=lambda route: (route['pattern'], route['endpoint']))]
    return dict(schema_version=1, generated_at=graph['generated_at'], limitations=graph['limitations'], modules=modules, contracts=contracts,
                files=sorted(files, key=lambda row: row['id']), interface=interface, routes=routes,
                symbols=sorted((dict(id=node['id'], name=node['name'], file=file_of(node['id']), line=node['line'],
                                     **({'unused': True} if node['unused'] else {}))
                                for node in graph['nodes'] if node['kind'] == 'symbol'), key=lambda row: (row['file'], row['line'], row['name'])),
                clones=clones,
                symbol_links=[dict(source=source, target=target, kind=kind, count=count) for (source, target, kind), count in sorted(symbol_links.items())],
                blind_spots=graph.get('blind_spots', dict(unmatched=[], dynamic=[], shared_names=[])),
                links=[dict(source=source, target=target, kind=kind, count=count) for (source, target, kind), count in sorted(links.items())])


def occurrence_findings(findings):
    """Deduplicate repeated analyzer output without forgiving extra copies.

    A content/file fingerprint remains stable when source lines shift. Number
    distinct physical occurrences within each fingerprint so another identical
    clone in the same files still adds a finding beyond the reviewed baseline.
    """
    groups = {}
    for finding in findings:
        fingerprint = finding['id']
        location = json.dumps(sorted(finding['locations'], key=lambda item: json.dumps(item, sort_keys=True)), sort_keys=True)
        groups.setdefault(fingerprint, {})[location] = finding
    result = []
    for fingerprint, occurrences in sorted(groups.items()):
        for index, (_, finding) in enumerate(sorted(occurrences.items()), 1):
            result.append({**finding, 'fingerprint': fingerprint, 'occurrence': index,
                           'id': hashlib.sha256(f'{fingerprint}:{index}'.encode()).hexdigest()})
    return sorted(result, key=lambda finding: finding['id'])


def debt(roots, catalogs, ownership, write_baseline=False):
    raw_dir = ROOT / 'quality/raw'
    raw_dir.mkdir(parents=True, exist_ok=True)
    exclusions = read_json(ROOT / 'quality/exclusions.json')['duplication']
    files = [(repo, path) for repo, path in ownership if Path(path).suffix in {'.py', '.ts', '.js', '.mjs', '.cjs', '.css', '.html', '.sh', '.yml', '.yaml'} and not excluded(path, exclusions)]
    command = [str(ROOT / 'node_modules/.bin/jscpd'), '--min-lines', '10', '--min-tokens', '70', '--reporters', 'json', '--output', str(raw_dir / 'jscpd'), '--silent']
    subprocess.run(command + [str(roots[repo] / path) for repo, path in files], check=True, cwd=ROOT)
    findings = []
    def locate(name):
        resolved = (ROOT / name).resolve()
        for repo, root in sorted(roots.items(), key=lambda item: len(str(item[1])), reverse=True):
            try:
                path = resolved.relative_to(root).as_posix()
                return repo, path, ownership.get((repo, path))
            except ValueError:
                pass
        raise ValueError(f'Analyzer returned unknown file {name}')
    for clone in read_json(raw_dir / 'jscpd/jscpd-report.json')['duplicates']:
        locations = [locate(clone[side]['name']) for side in ('firstFile', 'secondFile')]
        fragment = clone.get('fragment', '')
        if not fragment:
            repo, path, _ = locations[0]
            lines = (roots[repo] / path).read_text().splitlines()
            fragment = '\n'.join(lines[clone['firstFile']['start'] - 1:clone['firstFile']['end']])
        identity = json.dumps(sorted(f'{repo}:{path}' for repo, path, _ in locations)) + re.sub(r'\s+', ' ', fragment)
        physical_locations = [dict(file=f'{repo}:{path}', start=clone[side]['start'], end=clone[side]['end'],
                                   start_column=clone[side].get('startLoc', {}).get('column'), end_column=clone[side].get('endLoc', {}).get('column'))
                              for side, (repo, path, _) in zip(('firstFile', 'secondFile'), locations)]
        findings.append(dict(id=hashlib.sha256(identity.encode()).hexdigest(), kind='clone', modules=sorted({mid for _, _, mid in locations if mid}), files=[f'{repo}:{path}' for repo, path, _ in locations], lines=clone.get('lines'), fragment=fragment, locations=physical_locations))
    findings = occurrence_findings(findings)
    write_json(raw_dir / 'debt.json', dict(schema_version=1, generated_at=datetime.now(timezone.utc).isoformat(), findings=findings))
    baseline_path = ROOT / 'quality/baseline.json'
    if write_baseline:
        # Only what a comparison needs: the identity of each accepted clone and, for the reviewer, its files.
        write_json(baseline_path, dict(schema_version=1, findings=[{key: finding[key] for key in ('id', 'kind', 'files')} for finding in findings]))
        return f'Wrote reviewable baseline: {len(findings)} findings'
    baseline = read_json(baseline_path)
    if baseline is None:
        raise ValueError('No reviewed baseline. Run debt --write-baseline and review quality/baseline.json.')
    accepted = {finding['id'] for finding in baseline['findings']}
    new = [finding for finding in findings if finding['id'] not in accepted]
    if new:
        raise ValueError(f'{len(new)} new duplicated blocks. Inspect quality/raw/debt.json and remove the copies. Baseline updates require review.')
    return f'No new duplicated blocks ({len(findings)} accepted)'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['check', 'coverage', 'report', 'map', 'debt'])
    parser.add_argument('--engine-dir', type=Path, help='Engine checkout (default: ENGINE_DIR or engine/)')
    parser.add_argument('--write-baseline', action='store_true')
    args = parser.parse_args()
    try:
        roots, catalogs, ownership = load_catalogs(args.engine_dir or engine_dir())
        if args.command == 'check':
            print(check(roots, catalogs, ownership))
        elif args.command == 'coverage':
            print(coverage_sanity(roots, ownership))
        elif args.command == 'debt':
            print(debt(roots, catalogs, ownership, args.write_baseline))
        else:
            result = report(roots, catalogs, ownership) if args.command == 'report' else None
            code = build_map(roots, catalogs, ownership)
            data_flows, workflow_coverage = build_workflow_artifacts(code, ownership)
            write_evidence(result, code, data_flows=data_flows, workflow_coverage=workflow_coverage)
            flow_note = f"; {len(data_flows['workflows'])} data flows" if data_flows else ''
            print(f"quality/evidence.json: {len(code['files'])} files, {len(code['symbols'])} functions and classes"
                  + (f"; evidence {result['completeness']}" if result else '; no report, the code map alone')
                  + flow_note)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'Quality check failed: {error}\n')


if __name__ == '__main__':
    main()
