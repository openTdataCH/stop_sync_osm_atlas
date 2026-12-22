#!/usr/bin/env python3
"""Aggregate runtime E2E traces and coverage into Data Flows & 4-Quadrant Coverage reports."""
from __future__ import annotations

import argparse
import ast
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
from typing import Any, Iterable, Mapping

ROOT = Path(__file__).resolve().parents[1]

_IGNORED_ROUTES = {'/robots.txt', '/sitemap.xml', '/llms.txt'}
_CORE_HUB_IDS = {
    'contract:result-bundle-v1', 'contract:engine-progress-v2',
    'file:data/stats.json', 'file:data/runtime/pipeline_status.json',
}
_DEFAULT_TITLES = {
    'P1': 'Pipeline: engine match & snapshot import',
    'P2': 'Pipeline: rollback & drop-guard',
    'P3': 'Pipeline: status orchestration',
}
_NODE_GUARDRAILS: dict[str, list[str]] = {
    'import:database.validate': ['20% drop guard', 'SHA-256 checksums'],
    'import:publish.swap': ['3s lock timeout', 'atomic schema swap'],
    'contract:result-bundle-v1': ['schema v1', 'SHA-256 manifest'],
    'contract:engine-progress-v2': ['progress schema v2'],
    'http:GET /api/stop_popup': ['view-centric identity'],
    'http:GET /api/problems': ['O(1) SQL budget'],
    'http:GET /api/data': ['PostGIS GIST bbox'],
    'http:GET /api/lookup': ['public API contract'],
    'http:POST /api/generate_report_async': ['async task isolation'],
    'trigger:W1': ['unobstructed overlays'],
    'trigger:W3': ['popup <-> lookup bijection'],
    'trigger:P2': ['zero partial publish'],
}
_IMPORT_STAGE_SERVICE = {
    'import:database.validate': 'svc:backend/importing/importer.py',
    'import:database.prepare': 'svc:backend/importing/importer.py',
    'import:database.load': 'svc:backend/importing/publication.py',
    'import:publish.swap': 'svc:backend/importing/publication.py',
    'import:publish.analytics': 'svc:backend/services/stats_export.py',
}
_STAGE_META = {
    'engine:acquire': ('Engine: acquire', 'engine.integrations'),
    'engine:match': ('Engine: match', 'engine.core-matching'),
    'engine:problems': ('Engine: problems', 'engine.core-matching'),
    'engine:routes': ('Engine: routes', 'engine.core-matching'),
    'engine:bundle': ('Engine: bundle', 'engine.result-producer'),
    'import:database.validate': ('Import: validate', 'app.snapshot-publication'),
    'import:database.prepare': ('Import: prepare', 'app.snapshot-publication'),
    'import:database.load': ('Import: load', 'app.snapshot-publication'),
    'import:publish.swap': ('Publish: swap', 'app.snapshot-publication'),
    'import:publish.analytics': ('Publish: analytics', 'app.snapshot-publication'),
}
_UI_LABELS = {
    'ui:pages/main': 'Main Map UI', 'ui:pages/problems': 'Problems UI',
    'ui:pages/routes': 'Routes UI', 'ui:pages/routes-gtfs': 'GTFS-SLOID UI',
    'ui:pages/operators': 'Operators UI', 'ui:pages/data': 'Data & Export UI',
    'ui:docs/portal': 'Docs Portal UI', 'ui:quality/dashboard': 'Quality Dashboard UI',
    'ui:components/popup': 'Popup Controller', 'ui:components/map': 'Map Engine',
    'ui:components/export-progress': 'Export Progress UI',
    'ui:components/controls': 'Search & Filter UI', 'ui:shared/shell': 'App Shell UI',
}
_PAGE_UI_PREFIXES = (
    ('/problems', 'ui:pages/problems'), ('/routes/gtfs-stop-id-sloid', 'ui:pages/routes-gtfs'),
    ('/routes', 'ui:pages/routes'), ('/operators', 'ui:pages/operators'),
    ('/data', 'ui:pages/data'), ('/docs', 'ui:docs/portal'), ('/quality', 'ui:quality/dashboard'),
)
_QUADRANTS = ('Q1_verified_core', 'Q2_under_guarded_live', 'Q3_defensive_guard', 'Q4_dead_or_unexercised')


def discover_model_tables(models_path: Path | None = None) -> list[str]:
    """Extract SQLAlchemy ``__tablename__`` declarations from ``backend/models.py`` via AST."""
    path = models_path or (ROOT / 'backend' / 'models.py')
    if not path.is_file():
        return []
    tree = ast.parse(path.read_text(encoding='utf-8'))
    tables = {
        stmt.value.value.lower()
        for node in tree.body if isinstance(node, ast.ClassDef)
        for stmt in node.body if isinstance(stmt, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == '__tablename__' for t in stmt.targets)
        and isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str)
    }
    return sorted(tables)


def _norm_path(raw: str) -> str | None:
    text = raw.replace('\\', '/').strip().removeprefix('./')
    if not text:
        return None
    if ':' in text and not text.startswith('/') and text.split(':', 1)[0] in ('app', 'engine'):
        text = text.split(':', 1)[1]
    if text.startswith(('backend/', 'frontend/src/', 'src/')):
        return text
    for marker in ('/frontend/src/', '/backend/', '/src/osm_public_transport_matcher/', '/src/'):
        if marker in text:
            return marker[1:] + text.split(marker, 1)[1]
    return text


def _norm_ownership(ownership: Mapping[Any, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for key, mod in ownership.items():
        norm = _norm_path(key[1] if isinstance(key, tuple) and len(key) >= 2 else str(key))
        if norm:
            out[norm] = mod
    return out


def _is_executable(path: str, *, include_engine: bool) -> bool:
    return (
        (path.startswith('backend/') and path.endswith('.py'))
        or (path.startswith('frontend/src/') and path.endswith('.ts') and not path.endswith('.d.ts'))
        or (include_engine and path.startswith('src/') and path.endswith('.py'))
    )


def _wf_sort_key(wf_id: str) -> tuple[int, int, str]:
    m = re.fullmatch(r'([PW])(\d+)', wf_id)
    return (0 if m.group(1) == 'P' else 1, int(m.group(2)), wf_id) if m else (2, 0, wf_id)


def _ts_to_ui_node(path: str) -> str | None:
    if path.startswith('frontend/src/shared/') or path in ('frontend/src/entries/base.ts', 'frontend/src/entries/theme.ts'):
        return None
    name = Path(path).name
    if path.startswith('frontend/src/pages/problems') or path == 'frontend/src/entries/problems.ts':
        return 'ui:pages/problems'
    if path in ('frontend/src/pages/routes-gtfs-stop-id-sloid.ts', 'frontend/src/entries/routes-gtfs.ts', 'frontend/src/components/popup-gtfs-sloid.ts'):
        return 'ui:pages/routes-gtfs'
    if path.startswith('frontend/src/pages/routes') or path == 'frontend/src/entries/routes.ts':
        return 'ui:pages/routes'
    if path in ('frontend/src/pages/main.ts', 'frontend/src/pages/filters.ts', 'frontend/src/entries/index.ts'):
        return 'ui:pages/main'
    if path in ('frontend/src/pages/operators.ts', 'frontend/src/entries/operators.ts'):
        return 'ui:pages/operators'
    if path in ('frontend/src/pages/data-analytics.ts', 'frontend/src/pages/report.ts', 'frontend/src/entries/data.ts'):
        return 'ui:pages/data'
    if path.startswith('frontend/src/docs/') or path == 'frontend/src/entries/docs.ts':
        return 'ui:docs/portal'
    if path.startswith('frontend/src/quality/') or path == 'frontend/src/entries/quality.ts':
        return 'ui:quality/dashboard'
    if 'popup' in name:
        return 'ui:components/popup'
    if name == 'export-progress.ts':
        return 'ui:components/export-progress'
    if name.startswith('map-') or name == 'line-renderer.ts':
        return 'ui:components/map'
    return 'ui:components/controls' if path.startswith('frontend/src/components/') else None


def _page_to_ui_node(page: str) -> str | None:
    path = (page or '').split('?', 1)[0].rstrip('/') or '/'
    if path == '/':
        return 'ui:pages/main'
    return next((ui_id for prefix, ui_id in _PAGE_UI_PREFIXES if path.startswith(prefix)), None)


def _norm_stage(stage_id: str, phase: str) -> str:
    raw, ph = (stage_id or '').strip().lower(), (phase or '').strip().lower()
    if raw.startswith(('database.', 'publish.')):
        return f'import:{raw}'
    if 'problem' in raw:
        return 'engine:problems'
    if raw == 'bundle' or ph == 'bundle' or raw.startswith('bundle.'):
        return 'engine:bundle'
    if raw in ('routes', 'route') or ph == 'route_matching' or raw.startswith('route'):
        return 'engine:routes'
    if raw in ('acquire', 'source_check', 'source_files', 'matching_inputs') or ph in ('source_check', 'source_files', 'matching_inputs', 'acquire'):
        return 'engine:acquire'
    return 'engine:match'


def _parse_python_cov(raw: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict) or not isinstance(raw.get('files'), dict):
        return {}
    files_raw = raw['files']
    has_ctx = any(
        isinstance(c, str) and c.startswith('e2e:') and c != 'e2e:untracked'
        for e in files_raw.values() if isinstance(e, dict) and isinstance(e.get('contexts'), dict)
        for ctxs in e['contexts'].values() if isinstance(ctxs, list) for c in ctxs
    )
    out: dict[str, dict[str, Any]] = {}
    for name, e in files_raw.items():
        norm = _norm_path(name) if isinstance(e, dict) else None
        if not norm:
            continue
        executed, missing = set(e.get('executed_lines') or ()), set(e.get('missing_lines') or ())
        summary = e.get('summary') if isinstance(e.get('summary'), dict) else {}
        total = int(summary.get('num_statements') or len(executed | missing))
        ctxs = e.get('contexts') if isinstance(e.get('contexts'), dict) else None
        if has_ctx and ctxs is not None:
            wfs = sorted({c[4:] for vs in ctxs.values() if isinstance(vs, list) for c in vs if isinstance(c, str) and c.startswith('e2e:') and c != 'e2e:untracked'})
            hit = len({int(ln) for ln, vs in ctxs.items() if isinstance(vs, list) and any(isinstance(c, str) and c.startswith('e2e:') and c != 'e2e:untracked' for c in vs)})
        else:
            hit = int(summary['covered_lines']) if 'covered_lines' in summary else len(executed)
            wfs = []
        out[norm] = {'hit': hit, 'total': max(total, hit), 'workflows': wfs}
    return out


def _parse_istanbul_cov(raw: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for name, e in raw.items():
        norm = _norm_path(name) if isinstance(e, dict) and isinstance(e.get('s'), dict) else None
        if not norm:
            continue
        smap, hits = e.get('statementMap') or {}, {}
        for k, v in e['s'].items():
            loc = smap.get(k)
            if isinstance(loc, dict) and isinstance(loc.get('start'), dict):
                ln = int(loc['start']['line'])
                hits[ln] = max(int(v), hits.get(ln, 0))
        out[norm] = {'hit': sum(v > 0 for v in hits.values()), 'total': len(hits), 'workflows': []}
    return out


def _parse_frontend_e2e_cov(raw: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict) or not isinstance(raw.get('files'), dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for name, e in raw['files'].items():
        norm = _norm_path(name) if isinstance(e, dict) else None
        if not norm:
            continue
        hit, mapped = len(set(e.get('executed_lines') or ())), len(set(e.get('mapped_lines') or ()))
        wfs = sorted({str(w) for w in (e.get('workflows') or ()) if w and w != 'untracked'})
        out[norm] = {'hit': hit, 'total': max(mapped, hit), 'workflows': wfs}
    return out


def _read_trace_events(trace_dir: Path) -> list[dict[str, Any]]:
    if not trace_dir.is_dir():
        return []
    events: list[dict[str, Any]] = []
    for path in sorted(trace_dir.glob('e2e_trace*.jsonl')):
        for line in path.read_text(encoding='utf-8', errors='replace').splitlines():
            if not line.strip():
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if isinstance(rec, dict) and isinstance(rec.get('kind'), str):
                events.append(rec)
    return events


def _pct(covered: int, total: int) -> float | None:
    return round(100.0 * covered / total, 2) if total else None


def build_data_flows(
    trace_dir: Path | str, *, code_map: dict[str, Any] | None, ownership: Mapping[Any, str],
    frontend_e2e_coverage: dict[str, Any] | None = None, backend_e2e_coverage: dict[str, Any] | None = None,
    table_names: Iterable[str] | None = None, workflow_statuses: Mapping[str, str] | None = None,
) -> dict[str, Any] | None:
    """Build the collapsed 5-column ``DataFlowReport`` from runtime JSONL traces."""
    raw_events = _read_trace_events(Path(trace_dir))
    if not raw_events:
        return None
    owners = _norm_ownership(ownership)
    by_wf: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ev in raw_events:
        by_wf[str(ev.get('workflow') or 'untracked').strip() or 'untracked'].append(ev)
    named = [wf for wf in by_wf if wf != 'untracked']
    wf_ids = sorted(named or list(by_wf), key=_wf_sort_key)

    nodes: dict[str, dict[str, Any]] = {}
    edges: dict[tuple[str, str, str], dict[str, Any]] = {}
    seen_routes: set[tuple[str, str]] = set()
    seen_tables: set[str] = set()
    trace_files_hit: set[str] = set()
    be_cov, fe_cov = _parse_python_cov(backend_e2e_coverage), _parse_frontend_e2e_cov(frontend_e2e_coverage)
    be_wf_files: dict[str, set[str]] = defaultdict(set)
    for fpath, info in be_cov.items():
        for wf in info['workflows']:
            be_wf_files[wf].add(fpath)

    def touch_node(nid: str, label: str, col: str, kind: str, mod: str | None, wf: str,
                   step: dict[str, Any] | None, wf_nodes: set[str], fpath: str | None = None, query: str | None = None) -> None:
        node = nodes.setdefault(nid, {'id': nid, 'label': label, 'column': col, 'kind': kind, 'module': mod,
                                      '_files': set(), '_queries': set(), 'guardrails': list(_NODE_GUARDRAILS.get(nid, ())),
                                      'hits': 0, '_workflows': set()})
        node['hits'] += 1
        node['_workflows'].add(wf)
        if fpath:
            node['_files'].add(fpath)
            trace_files_hit.add(fpath)
        if query:
            node['_queries'].add(query)
        wf_nodes.add(nid)
        if step is not None:
            step['nodes'].add(nid)

    def touch_edge(src: str, dst: str, kind: str, label: str, wf: str, step: dict[str, Any] | None, wf_edges: set[str]) -> None:
        eid = f'{src}->{dst}:{kind}'
        edge = edges.setdefault((src, dst, kind), {'id': eid, 'source': src, 'target': dst, 'kind': kind,
                                                   '_labels': Counter(), '_workflows': set(), 'count': 0})
        edge['count'] += 1
        edge['_labels'][label] += 1
        edge['_workflows'].add(wf)
        wf_edges.add(eid)
        if step is not None:
            step['edges'].add(eid)

    workflows_out: list[dict[str, Any]] = []
    for wf_id in wf_ids:
        events = by_wf[wf_id]
        span_http, span_async, span_stage, task_origin, step_post = {}, {}, {}, {}, {}
        has_ui, has_stage, total_ms, has_dur = False, False, 0.0, False
        title = _DEFAULT_TITLES.get(wf_id, wf_id)
        for ev in events:
            k, sid = ev['kind'], str(ev.get('span_id') or '')
            if k == 'ui_step':
                has_ui = True
                title = str(ev['workflow_title']) if ev.get('workflow_title') else title
            elif k == 'http_request':
                if sid:
                    span_http[sid] = ev
                if isinstance(ev.get('duration_ms'), (int, float)):
                    total_ms, has_dur = total_ms + float(ev['duration_ms']), True
                hf = str(ev.get('handler') or '').partition(':')[0]
                if hf and str(ev.get('method', '')).upper() == 'POST':
                    step_post[str(ev.get('step') or '')] = f'svc:{hf}'
            elif k == 'async_task' and sid:
                span_async[sid] = ev
            elif k == 'pipeline_stage':
                has_stage = True
                if sid:
                    span_stage[sid] = ev
                if isinstance(ev.get('seconds'), (int, float)):
                    total_ms, has_dur = total_ms + float(ev['seconds']) * 1000.0, True
        for ev in events:
            if ev['kind'] == 'async_task' and ev.get('task_id'):
                parent = span_http.get(str(ev.get('parent_span_id') or ''))
                if parent and parent.get('handler'):
                    task_origin[str(ev['task_id'])] = f"svc:{str(parent['handler']).partition(':')[0]}"

        group = 'pipeline' if (re.fullmatch(r'P\d+', wf_id) or (has_stage and not has_ui)) else 'ui'
        wf_nodes, wf_edges, wf_files, steps_map = set(), set(), set(be_wf_files.get(wf_id, ())), {}
        trigger_id = f'trigger:{wf_id}'
        touch_node(trigger_id, f'{wf_id}: {title}', 'trigger', 'workflow', None, wf_id, None, wf_nodes)

        def get_step(sid_key: str, label: str | None = None) -> dict[str, Any]:
            rec = steps_map.setdefault(sid_key, {'id': sid_key, 'label': label or sid_key, 'nodes': set(), 'edges': set()})
            if label and rec['label'] == sid_key:
                rec['label'] = label
            return rec

        def ensure_svc(svc_id: str, step: dict[str, Any]) -> str:
            rel = svc_id.removeprefix('svc:')
            wf_files.add(rel)
            touch_node(svc_id, Path(rel).name, 'service', 'service', owners.get(rel), wf_id, step, wf_nodes, fpath=rel)
            return svc_id

        def ensure_ui(ui_id: str, step: dict[str, Any] | None = None) -> str:
            mod = 'app.docs-delivery' if ui_id in ('ui:docs/portal', 'ui:quality/dashboard') else 'app.review-ui'
            touch_node(ui_id, _UI_LABELS.get(ui_id, ui_id.removeprefix('ui:')), 'ui_engine', 'ui_module', mod, wf_id, step, wf_nodes)
            return ui_id

        def ensure_stage(stg_id: str, step: dict[str, Any]) -> str:
            lbl, mod = _STAGE_META.get(stg_id, (stg_id, 'app.snapshot-publication'))
            touch_node(stg_id, lbl, 'ui_engine', 'engine_stage', mod, wf_id, step, wf_nodes)
            return stg_id

        def span_svc(ev: dict[str, Any], step: dict[str, Any]) -> str:
            sid = str(ev.get('span_id') or '')
            if sid in span_async or (ev.get('task_id') and sid not in span_http):
                return ensure_svc('svc:backend/services/async_export.py', step)
            if sid in span_http and span_http[sid].get('handler'):
                hf = str(span_http[sid]['handler']).partition(':')[0]
                if hf:
                    return ensure_svc(f'svc:{hf}', step)
            if sid in span_stage:
                svc = _IMPORT_STAGE_SERVICE.get(_norm_stage(str(span_stage[sid].get('stage_id', '')), str(span_stage[sid].get('phase', ''))))
                if svc:
                    return ensure_svc(svc, step)
            st_key = str(ev.get('step') or '')
            if st_key.startswith('import.') and f'import:{st_key[7:]}' in _IMPORT_STAGE_SERVICE:
                return ensure_svc(_IMPORT_STAGE_SERVICE[f'import:{st_key[7:]}'], step)
            if group == 'pipeline':
                return ensure_svc('svc:backend/services/pipeline_status.py' if wf_id == 'P3' else 'svc:backend/importing/importer.py', step)
            return trigger_id

        step_ui: dict[str, str] = {}
        primary_ui: str | None = None
        for ev in events:
            if ev['kind'] == 'ui_step':
                sk = str(ev.get('step') or f'{wf_id}.step')
                srec = get_step(sk, str(ev.get('label') or sk))
                ui_id = _page_to_ui_node(str(ev.get('page') or ''))
                if ui_id:
                    step_ui[sk], primary_ui = ui_id, primary_ui or ui_id
                    ensure_ui(ui_id, srec)
                    touch_edge(trigger_id, ui_id, 'ui_request', 'opens', wf_id, srec, wf_edges)

        wf_ts = ((frontend_e2e_coverage or {}).get('workflows') or {}).get(wf_id, {}).get('files') or {}
        folded_utils, feat_ui = [], defaultdict(list)
        for raw_ts in sorted(wf_ts):
            ts_path = _norm_path(raw_ts)
            if not ts_path:
                continue
            wf_files.add(ts_path)
            ui_id = _ts_to_ui_node(ts_path)
            if ui_id is None:
                folded_utils.append(ts_path)
            else:
                feat_ui[ui_id].append(ts_path)
                if primary_ui is None and ui_id.startswith(('ui:pages/', 'ui:docs/', 'ui:quality/')):
                    primary_ui = ui_id
        if group == 'ui':
            primary_ui = primary_ui or next(iter(feat_ui), 'ui:shared/shell' if folded_utils else None)
            for ui_id, ts_list in feat_ui.items():
                ensure_ui(ui_id)
                nodes[ui_id]['_files'].update(ts_list)
                trace_files_hit.update(ts_list)
                if ui_id == primary_ui or ui_id.startswith(('ui:pages/', 'ui:docs/', 'ui:quality/')):
                    touch_edge(trigger_id, ui_id, 'ui_request', 'runs', wf_id, None, wf_edges)
                elif primary_ui:
                    touch_edge(primary_ui, ui_id, 'ui_request', 'uses', wf_id, None, wf_edges)
            if folded_utils and primary_ui:
                ensure_ui(primary_ui)
                nodes[primary_ui]['_files'].update(folded_utils)
                trace_files_hit.update(folded_utils)

        eng_stages, imp_stages, p3_wired = [], [], False
        for ev in events:
            k, sk = ev['kind'], str(ev.get('step') or f'{wf_id}.step')
            srec = get_step(sk)
            if k == 'pipeline_stage':
                st = ensure_stage(_norm_stage(str(ev.get('stage_id', '')), str(ev.get('phase', ''))), srec)
                if st.startswith('engine:'):
                    if not eng_stages:
                        touch_edge(trigger_id, st, 'pipeline_contract', 'starts', wf_id, srec, wf_edges)
                    elif eng_stages[-1] != st:
                        touch_edge(eng_stages[-1], st, 'pipeline_contract', 'stage', wf_id, srec, wf_edges)
                    if st not in eng_stages:
                        eng_stages.append(st)
                else:
                    if not imp_stages and not eng_stages:
                        touch_edge(trigger_id, st, 'pipeline_contract', 'runs', wf_id, srec, wf_edges)
                    elif imp_stages and imp_stages[-1] != st:
                        touch_edge(imp_stages[-1], st, 'pipeline_contract', 'stage', wf_id, srec, wf_edges)
                    if st not in imp_stages:
                        imp_stages.append(st)
                    if st in _IMPORT_STAGE_SERVICE:
                        touch_edge(st, ensure_svc(_IMPORT_STAGE_SERVICE[st], srec), 'pipeline_contract', 'executes', wf_id, srec, wf_edges)
            elif k == 'http_request':
                method, route = str(ev.get('method') or 'GET').upper(), str(ev.get('route') or '/')
                seen_routes.add((method, route))
                hid = f'http:{method} {route}'
                touch_node(hid, f'{method} {route}', 'contract', 'http_route', None, wf_id, srec, wf_nodes)
                touch_edge(step_ui.get(sk) or primary_ui or trigger_id, hid, 'ui_request', method, wf_id, srec, wf_edges)
                hf, _, hfn = str(ev.get('handler') or '').partition(':')
                if hf:
                    touch_edge(hid, ensure_svc(f'svc:{hf}', srec), 'handler', hfn or 'handles', wf_id, srec, wf_edges)
            elif k == 'async_task':
                async_svc = ensure_svc('svc:backend/services/async_export.py', srec)
                parent = span_http.get(str(ev.get('parent_span_id') or ''))
                origin = (f"svc:{str(parent['handler']).partition(':')[0]}" if parent and parent.get('handler')
                          else task_origin.get(str(ev.get('task_id') or '')) or step_post.get(sk) or trigger_id)
                if origin.startswith('svc:'):
                    ensure_svc(origin, srec)
                touch_edge(origin, async_svc, 'async_task', str(ev.get('work') or 'async_task'), wf_id, srec, wf_edges)
            elif k == 'db_query':
                op, src = str(ev.get('op') or 'SELECT').upper(), span_svc(ev, srec)
                ekind = 'db_read' if op == 'SELECT' else 'db_write'
                for tbl in (ev.get('tables') or ()):
                    tname = str(tbl).lower()
                    if tname:
                        seen_tables.add(tname)
                        touch_node(f'table:{tname}', tname, 'store', 'table', 'app.query-api', wf_id, srec, wf_nodes, query=op)
                        touch_edge(src, f'table:{tname}', ekind, op, wf_id, srec, wf_edges)
            elif k == 'file_io':
                op, art = str(ev.get('op') or 'read').lower(), str(ev.get('artifact') or '')
                if not art:
                    continue
                if art == 'contract:result-bundle-v1':
                    touch_node(art, 'Result Bundle v1', 'contract', 'cli_contract', None, wf_id, srec, wf_nodes)
                    if op == 'write':
                        touch_edge(eng_stages[-1] if eng_stages else trigger_id, art, 'pipeline_contract', 'writes bundle', wf_id, srec, wf_edges)
                    else:
                        touch_edge(art, ensure_stage('import:database.validate', srec), 'pipeline_contract', 'reads bundle', wf_id, srec, wf_edges)
                    continue
                nkind = 'export' if (art.startswith('file:tmp/export') or art.endswith(('.csv', '.pdf'))) else 'file'
                touch_node(art, art.removeprefix('file:'), 'store', nkind, None, wf_id, srec, wf_nodes)
                sid = str(ev.get('span_id') or '')
                if sk == 'engine.match' and op == 'read':
                    src = eng_stages[0] if eng_stages else ensure_stage('engine:acquire', srec)
                    if not eng_stages:
                        touch_edge(trigger_id, src, 'pipeline_contract', 'starts', wf_id, srec, wf_edges)
                        eng_stages.append(src)
                elif art in ('file:data/runtime/pipeline_status.json', 'file:data/runtime/pipeline_lock.json') and sid not in span_http:
                    src = ensure_svc('svc:backend/services/pipeline_status.py', srec)
                    if group == 'pipeline' and not p3_wired:
                        touch_node('contract:engine-progress-v2', 'Engine Progress v2', 'contract', 'cli_contract', None, wf_id, srec, wf_nodes)
                        touch_edge(trigger_id, 'contract:engine-progress-v2', 'pipeline_contract', 'emits progress', wf_id, srec, wf_edges)
                        touch_edge('contract:engine-progress-v2', src, 'pipeline_contract', 'reduces events', wf_id, srec, wf_edges)
                        p3_wired = True
                elif art == 'file:data/data_meta.json' and sid not in span_http:
                    src = ensure_svc('svc:backend/services/data_meta.py', srec)
                    touch_edge(imp_stages[-1] if imp_stages else trigger_id, src, 'pipeline_contract', 'updates', wf_id, srec, wf_edges)
                elif art in ('file:data/stats.json', 'file:data/gtfs_atlas_stats.json', 'file:docs/stats_summary.pdf') and sid not in span_http:
                    src = ensure_svc('svc:backend/services/stats_export.py', srec)
                else:
                    src = span_svc(ev, srec)
                touch_edge(src, art, 'file_read' if op == 'read' else 'file_write', op, wf_id, srec, wf_edges)

        raw_st = (workflow_statuses or {}).get(wf_id, 'unknown')
        workflows_out.append({
            'id': wf_id, 'title': title, 'group': group,
            'steps': [{'id': s['id'], 'label': s['label'], 'nodes': sorted(s['nodes']), 'edges': sorted(s['edges'])}
                      for s in steps_map.values() if s['nodes'] or s['edges']],
            'nodes': sorted(wf_nodes), 'edges': sorted(wf_edges), 'files': sorted(wf_files),
            'duration_ms': round(total_ms, 1) if has_dur else None,
            'status': raw_st if raw_st in ('pass', 'fail', 'unknown') else 'unknown',
        })

    degree: Counter[str] = Counter()
    edges_out = []
    for e in sorted(edges.values(), key=lambda x: x['id']):
        degree[e['source']] += 1
        degree[e['target']] += 1
        edges_out.append({
            'id': e['id'], 'source': e['source'], 'target': e['target'],
            'label': ', '.join(lbl for lbl, _ in e['_labels'].most_common(3)),
            'kind': e['kind'], 'workflows': sorted(e['_workflows'], key=_wf_sort_key), 'count': e['count'],
        })
    nodes_out, hub_cands = [], []
    for n in sorted(nodes.values(), key=lambda x: x['id']):
        wfc, deg = len(n['_workflows']), degree[n['id']]
        if n['id'] in _CORE_HUB_IDS or (n['kind'] == 'table' and wfc >= 2) or (wfc >= 2 and deg >= 2 and n['column'] != 'trigger'):
            hub_cands.append((wfc, deg, n['id']))
        nodes_out.append({
            'id': n['id'], 'label': n['label'], 'column': n['column'], 'kind': n['kind'],
            'module': n['module'], 'files': sorted(n['_files']), 'queries': sorted(n['_queries']),
            'guardrails': n['guardrails'], 'hits': n['hits'],
        })
    unexercised_routes = sorted({
        f'{str(m).upper()} {r["pattern"]}'
        for r in ((code_map or {}).get('routes') or ())
        if r.get('pattern') and r['pattern'] not in _IGNORED_ROUTES
        for m in (r.get('methods') or ('GET',)) if (str(m).upper(), r['pattern']) not in seen_routes
    })
    known_tables = {t.lower() for t in (table_names if table_names is not None else discover_model_tables())}
    unexercised_files = [
        p for p in sorted(owners) if _is_executable(p, include_engine=False)
        and (be_cov.get(p, {}).get('hit', 0) if (p.startswith('backend/') and be_cov)
             else fe_cov.get(p, {}).get('hit', 0) if (p.startswith('frontend/src/') and fe_cov)
             else int(p in trace_files_hit)) == 0
    ]
    return {
        'schema_version': 1, 'generated_at': datetime.now(timezone.utc).isoformat(),
        'workflows': workflows_out, 'nodes': nodes_out, 'edges': edges_out,
        'hubs': [nid for _, _, nid in sorted(hub_cands, key=lambda x: (-x[0], -x[1], x[2]))],
        'blind_spots': {
            'unexercised_routes': unexercised_routes,
            'unexercised_tables': sorted(known_tables - seen_tables),
            'unexercised_files': unexercised_files,
        },
    }


def build_workflow_coverage(
    *, ownership: Mapping[Any, str], unit_python_coverage: dict[str, Any] | None = None,
    unit_engine_coverage: dict[str, Any] | None = None, unit_js_coverage: dict[str, Any] | None = None,
    e2e_python_coverage: dict[str, Any] | None = None, e2e_frontend_coverage: dict[str, Any] | None = None,
    trace_workflows_by_file: Mapping[str, Iterable[str]] | None = None,
) -> dict[str, Any] | None:
    """Classify every owned executable file into the 4 Unit-vs-E2E coverage quadrants."""
    e2e_py, e2e_fe = _parse_python_cov(e2e_python_coverage), _parse_frontend_e2e_cov(e2e_frontend_coverage)
    if not e2e_py and not e2e_fe:
        return None
    owners = _norm_ownership(ownership)
    unit_py, unit_eng, unit_js = _parse_python_cov(unit_python_coverage), _parse_python_cov(unit_engine_coverage), _parse_istanbul_cov(unit_js_coverage)
    summary, files_out = {q: 0 for q in _QUADRANTS}, []
    for path in sorted(owners):
        if not _is_executable(path, include_engine=True):
            continue
        u = unit_js.get(path, {}) if path.startswith('frontend/src/') else unit_eng.get(path, {}) if path.startswith('src/') else unit_py.get(path, {})
        e = e2e_fe.get(path, {}) if path.startswith('frontend/src/') else e2e_py.get(path, {})
        u_hit, e_hit = int(u.get('hit', 0)), int(e.get('hit', 0))
        total = max(int(u.get('total') or e.get('total') or 0), u_hit, e_hit)
        q = ('Q1_verified_core' if e_hit > 0 and u_hit > 0 else 'Q2_under_guarded_live' if e_hit > 0
             else 'Q3_defensive_guard' if u_hit > 0 else 'Q4_dead_or_unexercised')
        summary[q] += 1
        wfs = set(e.get('workflows') or ()) | {w for w in (trace_workflows_by_file or {}).get(path, ()) if w and w != 'untracked'}
        files_out.append({
            'file': path, 'module': owners[path], 'quadrant': q, 'e2e_lines_hit': e_hit,
            'unit_lines_hit': u_hit, 'total_lines': total, 'e2e_pct': _pct(e_hit, total),
            'unit_pct': _pct(u_hit, total), 'workflows': sorted(wfs, key=_wf_sort_key),
        })
    return {'schema_version': 1, 'generated_at': datetime.now(timezone.utc).isoformat(), 'summary': summary, 'files': files_out}


def _read_opt_json(path: Path | None) -> dict[str, Any] | None:
    return json.loads(path.read_text(encoding='utf-8')) if path and path.is_file() else None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    raw = ROOT / 'quality' / 'raw'
    parser.add_argument('--trace-dir', type=Path, default=raw / 'e2e-trace')
    parser.add_argument('--e2e-frontend-coverage', type=Path, default=raw / 'e2e-frontend-coverage.json')
    parser.add_argument('--e2e-backend-coverage', type=Path, default=raw / 'e2e-backend-coverage.json')
    parser.add_argument('--unit-python-coverage', type=Path, default=raw / 'app-python-coverage.json')
    parser.add_argument('--unit-engine-coverage', type=Path, default=raw / 'engine-python-coverage.json')
    parser.add_argument('--unit-js-coverage', type=Path, default=raw / 'javascript-coverage.json')
    parser.add_argument('--engine-dir', type=Path, default=None)
    parser.add_argument('--output', type=Path, default=None)
    args = parser.parse_args()
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    from scripts import quality

    roots, catalogs, ownership = quality.load_catalogs(args.engine_dir or quality.engine_dir())
    code_map = quality.build_map(roots, catalogs, ownership)
    e2e_fe, e2e_be = _read_opt_json(args.e2e_frontend_coverage), _read_opt_json(args.e2e_backend_coverage)
    flows = build_data_flows(args.trace_dir, code_map=code_map, ownership=ownership, frontend_e2e_coverage=e2e_fe, backend_e2e_coverage=e2e_be)
    wf_by_file: dict[str, list[str]] = defaultdict(list)
    for wf in (flows or {}).get('workflows') or ():
        for fpath in wf['files']:
            wf_by_file[fpath].append(wf['id'])
    cov = build_workflow_coverage(
        ownership=ownership, unit_python_coverage=_read_opt_json(args.unit_python_coverage),
        unit_engine_coverage=_read_opt_json(args.unit_engine_coverage), unit_js_coverage=_read_opt_json(args.unit_js_coverage),
        e2e_python_coverage=e2e_be, e2e_frontend_coverage=e2e_fe, trace_workflows_by_file=wf_by_file,
    )
    rendered = json.dumps({'data_flows': flows, 'workflow_coverage': cov}, indent=2, sort_keys=True) + '\n'
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding='utf-8')
    else:
        print(rendered)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
