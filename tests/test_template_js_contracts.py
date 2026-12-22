"""Contract tests verifying rendered HTML templates expose the JS bundles and DOM mount hooks."""
from __future__ import annotations

from pathlib import Path
import re

from bs4 import BeautifulSoup
import pytest

from backend.models import (
    AtlasOperator,
    AtlasStop,
    GtfsLineFamily,
    Itinerary,
    ItineraryBestOverlap,
    ItineraryMatch,
    LineFamily,
    LineFamilyMatch,
    OsmNode,
    OsmRouteRelation,
    StopCall,
    StopsMatched,
)

ROOT = Path(__file__).resolve().parents[1]
_JS_ID_RE = re.compile(
    r"""(?:byId|getElementById)\(\s*['"]([A-Za-z0-9_-]+)['"]\s*\)|['"]#([A-Za-z0-9_-]+)['"]"""
)
_SHARED_NAVBAR_IDS = {'navbarDataUpdated', 'navbarDataUpdatedText'}

# (url, page_bundle, entry_ts, module_sources_to_verify, required_root_ids)
PAGE_CONTRACTS = [
    (
        '/',
        'js/pages/index.js',
        'frontend/src/entries/index.ts',
        ('frontend/src/pages/main.ts', 'frontend/src/pages/filters.ts'),
        {'map', 'smartSearchInput', 'zoomBannerInfo', 'headerSummaryInfo', 'randomStopBtn'},
    ),
    (
        '/problems',
        'js/pages/problems.js',
        'frontend/src/entries/problems.ts',
        (
            'frontend/src/pages/problems.ts',
            'frontend/src/pages/problems-map.ts',
            'frontend/src/pages/problems-ui.ts',
            'frontend/src/pages/problems-area.ts',
        ),
        {'problemMap', 'problemSection', 'actionButtonsContent', 'problemTypeDisplay', 'areaModal'},
    ),
    (
        '/routes',
        'js/pages/routes.js',
        'frontend/src/entries/routes.ts',
        ('frontend/src/pages/routes.ts',),
        {'routesPageConfig', 'routesToolbarForm', 'routesSearchHint', 'activeFilters'},
    ),
    (
        '/routes/non-gtfs',
        'js/pages/routes.js',
        'frontend/src/entries/routes.ts',
        ('frontend/src/pages/routes.ts',),
        {'routesPageConfig', 'activeFilters'},
    ),
    (
        '/routes/gtfs-stop-id-sloid',
        'js/pages/routes-gtfs.js',
        'frontend/src/entries/routes-gtfs.ts',
        ('frontend/src/pages/routes-gtfs-stop-id-sloid.ts',),
        {
            'routesGtfsStopIdSloidMap',
            'routesGtfsStopIdSloidConfig',
            'routesGtfsStopIdSloidControls',
            'routesGtfsStopIdSloidStatus',
        },
    ),
    (
        '/operators',
        'js/pages/operators.js',
        'frontend/src/entries/operators.ts',
        ('frontend/src/pages/operators.ts',),
        {'operatorsToolbarForm', 'operatorsSearchInput'},
    ),
    (
        '/data/analytics',
        'js/pages/data.js',
        'frontend/src/entries/data.ts',
        ('frontend/src/pages/data-analytics.ts',),
        {'pipelineRunCard', 'analyticsPipelineTimeline', 'pipelineStageDetails', 'analyticsPipelineStatus'},
    ),
    (
        '/data/export',
        'js/pages/data.js',
        'frontend/src/entries/data.ts',
        ('frontend/src/pages/report.ts',),
        {'reportForm', 'atlasOperatorFilterReports', 'reportFormatModal', 'sortOrderModal', 'selectionSummary'},
    ),
    (
        '/docs',
        'js/pages/docs.js',
        'frontend/src/entries/docs.ts',
        ('frontend/src/docs/portal.ts',),
        {'docsPage', 'docsSidebar', 'docs-content-html', 'docs-page-header', 'docs-nav', 'docsPdfModal'},
    ),
    (
        '/quality',
        'js/pages/quality.js',
        'frontend/src/entries/quality.ts',
        ('frontend/src/quality/dashboard.ts',),
        {'qualityDashboard', 'qualityContent', 'qualityMap', 'qualityTable', 'qualityPanel'},
    ),
]


def _scan_js_ids(*relative_paths: str) -> set[str]:
    found: set[str] = set()
    for rel in relative_paths:
        text = (ROOT / rel).read_text(encoding='utf-8')
        for direct, selector in _JS_ID_RE.findall(text):
            found.add(direct or selector)
    return found


@pytest.fixture
def contract_client(client, sqlite_tables):
    sqlite_tables(
        AtlasOperator,
        AtlasStop,
        OsmNode,
        StopsMatched,
        GtfsLineFamily,
        OsmRouteRelation,
        LineFamily,
        Itinerary,
        StopCall,
        LineFamilyMatch,
        ItineraryMatch,
        ItineraryBestOverlap,
    )
    return client


@pytest.mark.parametrize(
    ('url', 'bundle', 'entry_ts', 'modules', 'required_ids'),
    PAGE_CONTRACTS,
    ids=[row[0] for row in PAGE_CONTRACTS],
)
def test_page_renders_required_js_bundle_and_dom_mount_hooks(
    contract_client, url, bundle, entry_ts, modules, required_ids
):
    assert (ROOT / entry_ts).is_file()
    if modules:
        ts_ids = _scan_js_ids(entry_ts, *modules)
        # Verify every checked mount hook is genuinely referenced by the page's TypeScript source.
        missing_in_ts = {hook for hook in required_ids if hook not in ts_ids and f"'{hook}'" not in '\n'.join(
            (ROOT / path).read_text(encoding='utf-8') for path in (entry_ts, *modules)
        )}
        assert not missing_in_ts, f'{url}: hooks missing from TS sources: {sorted(missing_in_ts)}'

    response = contract_client.get(url)
    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), 'html.parser')

    scripts = soup.find_all('script', src=True)
    sync_theme = [s for s in scripts if '/static/js/theme.js' in s['src'] and s.get('type') != 'module']
    module_base = [s for s in scripts if '/static/js/base.js' in s['src'] and s.get('type') == 'module']
    module_page = [s for s in scripts if f'/static/{bundle}' in s['src'] and s.get('type') == 'module']
    assert len(sync_theme) == 1
    assert len(module_base) == 1
    assert len(module_page) == 1

    rendered_ids = {el['id'] for el in soup.find_all(id=True)}
    entry_ids = _scan_js_ids(entry_ts)
    if url == '/data/export':
        # entries/data.ts conditionally mounts analytics only when #pipelineRunCard exists.
        entry_ids.discard('pipelineRunCard')
    expected_ids = required_ids | _SHARED_NAVBAR_IDS | entry_ids
    missing_in_html = sorted(expected_ids - rendered_ids)
    assert not missing_in_html, f'{url}: missing DOM mount hooks in rendered HTML: {missing_in_html}'
