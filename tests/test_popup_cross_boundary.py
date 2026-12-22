"""Cross-boundary Flask -> TypeScript popup contract tests.

Seeds all six stop topologies (1:0, 0:1, osm_disused, 1:1 sloid_identifier with
distance problem + OSM way, 1:N, N:1, N:M), fetches real JSON from Flask
`/api/stop_popup`, renders the exact TypeScript `popup-renderer.ts` via
`node scripts/verify_popup_contract.mjs`, and verifies rendered DOM invariants
with BeautifulSoup.
"""
import json
from pathlib import Path
import subprocess

from bs4 import BeautifulSoup
import pytest

from backend.extensions import limiter
from backend.models import (
    AtlasStop,
    Itinerary,
    LineFamily,
    OsmNode,
    OsmStop,
    OsmStopMember,
    Problem,
    StopCall,
    StopsMatched,
)

ROOT = Path(__file__).resolve().parents[1]
RENDER_SCRIPT = ROOT / 'scripts' / 'verify_popup_contract.mjs'
POPUP_OPTIONS = {'permalinks': True, 'enableFilterLinks': True}


@pytest.fixture(autouse=True)
def _disable_rate_limit(monkeypatch):
    monkeypatch.setattr(limiter, 'enabled', False)


def _render_via_ts(items: list[dict]) -> list[str]:
    proc = subprocess.run(
        ['node', str(RENDER_SCRIPT)],
        input=json.dumps(items),
        capture_output=True,
        text=True,
        cwd=str(ROOT),
        check=False,
    )
    assert proc.returncode == 0, f'verify_popup_contract.mjs failed:\n{proc.stderr}'
    rendered = json.loads(proc.stdout)
    assert isinstance(rendered, list) and len(rendered) == len(items)
    return rendered


def _fmt_coords(lat: float, lon: float) -> str:
    def _num(val: float) -> str:
        return f'{val:.7f}'.rstrip('0').rstrip('.')

    return f'({_num(lat)}, {_num(lon)})'


def _initial_container(soup: BeautifulSoup):
    return soup.select_one('.popup-initial-view') or soup


def _card_rows(container) -> dict[str, str]:
    table = container.select_one('table.popup-table')
    assert table is not None
    rows = {}
    for tr in table.select('tr'):
        cells = tr.find_all('td')
        if len(cells) >= 2:
            rows[cells[0].get_text(strip=True).rstrip(':')] = cells[1].get_text(strip=True)
    return rows


def _assert_osm_links(container, stored_id: str) -> None:
    if stored_id.startswith('way_'):
        kind, numeric = 'way', stored_id[4:]
    else:
        kind, numeric = 'node', stored_id
    browse = container.select_one('h5 a')
    editor = container.select_one('a.osm-editor-link')
    copy_btn = container.select_one('button.popup-copy-link')
    assert browse is not None and browse.get('href') == f'https://www.openstreetmap.org/{kind}/{numeric}'
    assert editor is not None and editor.get('href') == f'https://www.openstreetmap.org/edit?editor=id&{kind}={numeric}'
    assert copy_btn is not None
    assert copy_btn.get('data-permalink-type') == 'osm'
    assert copy_btn.get('data-permalink-ref') == stored_id


def _assert_match_degree(soup: BeautifulSoup, degree: int) -> None:
    see_btn = soup.select_one('[data-popup-action="show-matches"]')
    tabs = soup.select('.popup-match-tab')
    compares = soup.select('.popup-compare')
    if degree == 0:
        assert see_btn is None
        assert len(tabs) == 0
        assert len(compares) == 0
    elif degree == 1:
        assert see_btn is not None and see_btn.get_text(strip=True) == 'See Matches'
        assert len(tabs) == 0
        assert len(compares) == 1
    else:
        assert see_btn is not None and see_btn.get_text(strip=True) == f'See Matches ({degree})'
        assert len(tabs) == degree
        assert len(compares) == degree


def test_real_flask_popups_render_all_six_topologies_in_typescript(client, sqlite_tables):
    session = sqlite_tables(
        AtlasStop,
        OsmNode,
        OsmStop,
        OsmStopMember,
        StopsMatched,
        Problem,
        LineFamily,
        Itinerary,
        StopCall,
    )

    # 1:0 ATLAS unmatched
    s_unm = 'ch:1:sloid:8504001:0:1'
    session.add(AtlasStop(sloid=s_unm, uic_ref='8504001', atlas_designation='1',
                          atlas_designation_official='Waldegg', atlas_business_org_abbr='POST'))
    r_1_0 = StopsMatched(sloid=s_unm, stop_type='atlas_unmatched', match_type='no_nearby_counterpart',
                         atlas_lat=47.43, atlas_lon=8.54)

    # 0:1 OSM unmatched
    session.add(OsmNode(osm_node_id='4001', osm_name='Alte Mühle', osm_local_ref='1', osm_operator='PostAuto',
                        osm_public_transport='platform',
                        osm_tags={'public_transport': 'platform', 'highway': 'bus_stop', 'name': 'Alte Mühle'}))
    r_0_1 = StopsMatched(osm_node_id='4001', stop_type='osm_unmatched', osm_lat=47.44, osm_lon=8.54)

    # 0:1 OSM disused
    session.add(OsmNode(osm_node_id='4002', osm_name='Alter Bahnhof', osm_lifecycle='disused',
                        osm_public_transport='platform',
                        osm_tags={'disused:highway': 'bus_stop', 'public_transport': 'platform'}))
    r_disused = StopsMatched(osm_node_id='4002', stop_type='osm_disused', osm_lat=47.45, osm_lon=8.54)

    # 1:1 sloid_identifier with distance problem + OSM way element + ref:sloid + osm_tags
    s_1_1 = 'ch:1:sloid:8504003:0:A'
    tags_1_1 = {
        'ref:sloid': s_1_1,
        'public_transport': 'platform',
        'railway': 'platform',
        'local_ref': 'A',
        'name': 'Hardbrücke',
    }
    session.add(AtlasStop(sloid=s_1_1, uic_ref='8504003', atlas_designation='A',
                          atlas_designation_official='Hardbrücke', atlas_business_org_abbr='VBZ'))
    session.add(OsmNode(osm_node_id='way_5001', osm_name='Hardbrücke', osm_local_ref='A', osm_uic_ref='8504003',
                        osm_operator='VBZ', osm_public_transport='platform', osm_tags=tags_1_1))
    r_1_1 = StopsMatched(sloid=s_1_1, osm_node_id='way_5001', stop_type='matched', match_type='sloid_identifier',
                         atlas_lat=47.48, atlas_lon=8.54, osm_lat=47.48038, osm_lon=8.5401, distance_m=42.6)

    # 1:N (1 ATLAS : 2 OSM nodes, each deg_osm == 1)
    s_1_n = 'ch:1:sloid:8504004:0:1'
    tags_4010 = {'ref:sloid': s_1_n, 'local_ref': '1', 'public_transport': 'platform'}
    tags_4011 = {'ref:sloid': s_1_n, 'local_ref': '2', 'public_transport': 'stop_position', 'bus': 'yes'}
    session.add(AtlasStop(sloid=s_1_n, uic_ref='8504004', atlas_designation='1',
                          atlas_designation_official='Zürich Ost', atlas_business_org_abbr='VBZ'))
    session.add_all([
        OsmNode(osm_node_id='4010', osm_name='Zürich Ost West', osm_local_ref='1', osm_tags=tags_4010),
        OsmNode(osm_node_id='4011', osm_name='Zürich Ost Ost', osm_local_ref='2', osm_tags=tags_4011),
    ])
    r_1_n_a = StopsMatched(sloid=s_1_n, osm_node_id='4010', stop_type='matched', match_type='sloid_identifier',
                           atlas_lat=47.39, atlas_lon=8.54, osm_lat=47.39002, osm_lon=8.54002, distance_m=2.8)
    r_1_n_b = StopsMatched(sloid=s_1_n, osm_node_id='4011', stop_type='matched', match_type='sloid_identifier',
                           atlas_lat=47.39, atlas_lon=8.54, osm_lat=47.39036, osm_lon=8.5404, distance_m=41.2)

    # N:1 (2 ATLAS : 1 single OSM node)
    s_n1_a, s_n1_b = 'ch:1:sloid:8504005:0:1', 'ch:1:sloid:8504005:0:2'
    session.add_all([
        AtlasStop(sloid=s_n1_a, uic_ref='8504005', atlas_designation='1', atlas_designation_official='Süd A',
                  duplicate_group_sloids=[s_n1_a, s_n1_b]),
        AtlasStop(sloid=s_n1_b, uic_ref='8504005', atlas_designation='1', atlas_designation_official='Süd B',
                  representative_sloid=s_n1_a, duplicate_group_sloids=[s_n1_a, s_n1_b]),
        OsmNode(osm_node_id='4020', osm_name='Zürich Süd', osm_local_ref='1',
                osm_tags={'public_transport': 'platform', 'local_ref': '1'}),
    ])
    r_n_1_a = StopsMatched(sloid=s_n1_a, osm_node_id='4020', stop_type='matched', match_type='uic_reference_one_osm',
                           atlas_lat=47.40, atlas_lon=8.54, osm_lat=47.40001, osm_lon=8.54001, distance_m=1.5)
    r_n_1_b = StopsMatched(sloid=s_n1_b, osm_node_id='4020', stop_type='matched', match_type='source_duplicate_propagation',
                           atlas_lat=47.40002, atlas_lon=8.54, osm_lat=47.40001, osm_lon=8.54001, distance_m=1.4)

    # N:M (2 ATLAS x 2 OSM)
    s_nm_a, s_nm_b = 'ch:1:sloid:8504006:0:1', 'ch:1:sloid:8504006:0:2'
    session.add_all([
        AtlasStop(sloid=s_nm_a, uic_ref='8504006', atlas_designation='2', atlas_designation_official='West A'),
        AtlasStop(sloid=s_nm_b, uic_ref='8504006', atlas_designation='2', atlas_designation_official='West B'),
        OsmNode(osm_node_id='4030', osm_name='West Plat', osm_local_ref='2',
                osm_tags={'public_transport': 'platform'}),
        OsmNode(osm_node_id='4031', osm_name='West Stop', osm_local_ref='2',
                osm_tags={'public_transport': 'stop_position'}),
    ])
    r_nm_aa = StopsMatched(sloid=s_nm_a, osm_node_id='4030', stop_type='matched', match_type='uic_reference_one_osm',
                           atlas_lat=47.41, atlas_lon=8.54, osm_lat=47.41001, osm_lon=8.54, distance_m=1.1)
    r_nm_ab = StopsMatched(sloid=s_nm_a, osm_node_id='4031', stop_type='matched', match_type='osm_pair_propagation',
                           atlas_lat=47.41, atlas_lon=8.54, osm_lat=47.41005, osm_lon=8.54, distance_m=5.5)
    r_nm_ba = StopsMatched(sloid=s_nm_b, osm_node_id='4030', stop_type='matched', match_type='source_duplicate_propagation',
                           atlas_lat=47.41002, atlas_lon=8.54, osm_lat=47.41001, osm_lon=8.54, distance_m=1.1)
    r_nm_bb = StopsMatched(sloid=s_nm_b, osm_node_id='4031', stop_type='matched', match_type='source_duplicate_propagation',
                           atlas_lat=47.41002, atlas_lon=8.54, osm_lat=47.41005, osm_lon=8.54, distance_m=3.3)

    session.add_all([r_1_0, r_0_1, r_disused, r_1_1, r_1_n_a, r_1_n_b, r_n_1_a, r_n_1_b,
                     r_nm_aa, r_nm_ab, r_nm_ba, r_nm_bb])
    session.flush()
    session.add(Problem(stop_id=r_1_1.id, problem_type='distance', priority=2))
    cases = [
        ('1:0_atlas', f'stop_id={r_1_0.id}&view_type=atlas', 'atlas'),
        ('0:1_osm', f'stop_id={r_0_1.id}&view_type=osm', 'osm'),
        ('0:1_disused', f'stop_id={r_disused.id}&view_type=osm', 'osm'),
        ('1:1_way_osm', f'stop_id={r_1_1.id}&view_type=osm', 'osm'),
        ('1:1_way_atlas', f'stop_id={r_1_1.id}&view_type=atlas', 'atlas'),
        ('1:N_osm_second', f'stop_id={r_1_n_b.id}&view_type=osm', 'osm'),
        ('1:N_atlas', f'stop_id={r_1_n_a.id}&view_type=atlas', 'atlas'),
        ('N:1_osm', f'stop_id={r_n_1_b.id}&view_type=osm', 'osm'),
        ('N:1_atlas_second', f'stop_id={r_n_1_b.id}&view_type=atlas', 'atlas'),
        ('N:M_osm_second', f'stop_id={r_nm_bb.id}&view_type=osm', 'osm'),
        ('N:M_atlas_second', f'stop_id={r_nm_bb.id}&view_type=atlas', 'atlas'),
    ]
    session.commit()

    render_inputs = []
    for _label, query, view_type in cases:
        resp = client.get(f'/api/stop_popup?{query}')
        assert resp.status_code == 200
        render_inputs.append({'stop': resp.get_json()['stop'], 'viewType': view_type, 'options': POPUP_OPTIONS})

    rendered_by_label = {
        label: (html, BeautifulSoup(html, 'html.parser'))
        for (label, _q, _v), html in zip(cases, _render_via_ts(render_inputs))
    }

    # Universal safety: zero inline onclick handlers across all rendered popups.
    for label, (_html, soup) in rendered_by_label.items():
        assert soup.find_all(attrs={'onclick': True}) == [], f'Inline onclick leaked in {label}'

    # 1:0 ATLAS unmatched
    _html, soup = rendered_by_label['1:0_atlas']
    card = _initial_container(soup)
    rows = _card_rows(card)
    assert rows['SLOID'] == s_unm
    assert rows['Coord'] == _fmt_coords(47.43, 8.54)
    assert card.select_one('button.popup-copy-link').get('data-permalink-ref') == s_unm
    _assert_match_degree(soup, 0)

    # 0:1 OSM unmatched
    _html, soup = rendered_by_label['0:1_osm']
    card = _initial_container(soup)
    rows = _card_rows(card)
    assert rows['Node ID'] == '4001'
    assert rows['Coord'] == _fmt_coords(47.44, 8.54)
    assert 'OSM tags (3)' in card.get_text()
    _assert_osm_links(card, '4001')
    _assert_match_degree(soup, 0)

    # 0:1 OSM disused
    _html, soup = rendered_by_label['0:1_disused']
    card = _initial_container(soup)
    rows = _card_rows(card)
    assert 'Disused OSM Node' in card.select_one('h5').get_text()
    assert rows['Node ID'] == '4002'
    assert 'disused:' in rows['Status']
    assert 'OSM tags (2)' in card.get_text()
    _assert_osm_links(card, '4002')
    _assert_match_degree(soup, 0)

    # 1:1 sloid_identifier + distance problem + OSM way
    _html, soup = rendered_by_label['1:1_way_osm']
    card = _initial_container(soup)
    rows = _card_rows(card)
    assert rows['Node ID'] == 'way_5001'
    assert rows['SLOID'] == s_1_1
    assert rows['Coord'] == _fmt_coords(47.48038, 8.5401)
    assert '42.6 m' in rows['Distance']
    assert 'sloid_identifier' in rows['Match Type']
    assert f'OSM tags ({len(tags_1_1)})' in card.get_text()
    _assert_osm_links(card, 'way_5001')
    _assert_match_degree(soup, 1)

    html_1_1_atlas, soup_1_1_atlas = rendered_by_label['1:1_way_atlas']
    assert _card_rows(_initial_container(soup_1_1_atlas))['SLOID'] == s_1_1
    assert 'https://www.openstreetmap.org/way/5001' in html_1_1_atlas
    _assert_match_degree(soup_1_1_atlas, 1)

    # 1:N 2nd OSM node ('4011'): MUST keep its own identity, coords, URLs, tags, deg=1, and ZERO '4010' leakage
    html_4011, soup_4011 = rendered_by_label['1:N_osm_second']
    card = _initial_container(soup_4011)
    rows = _card_rows(card)
    assert rows['Node ID'] == '4011'
    assert rows['SLOID'] == s_1_n
    assert rows['Coord'] == _fmt_coords(47.39036, 8.5404)
    assert f'OSM tags ({len(tags_4011)})' in card.get_text()
    assert '4010' not in html_4011
    _assert_osm_links(card, '4011')
    _assert_match_degree(soup_4011, 1)

    # 1:N ATLAS view: shows 2 OSM matches ('4010' and '4011')
    html_1n_atlas, soup_1n_atlas = rendered_by_label['1:N_atlas']
    assert _card_rows(_initial_container(soup_1n_atlas))['SLOID'] == s_1_n
    _assert_match_degree(soup_1n_atlas, 2)
    assert '4010' in html_1n_atlas and '4011' in html_1n_atlas

    # N:1 OSM view: shows 2 ATLAS matches (s_n1_a & s_n1_b)
    html_n1_osm, soup_n1_osm = rendered_by_label['N:1_osm']
    assert _card_rows(_initial_container(soup_n1_osm))['Node ID'] == '4020'
    _assert_osm_links(_initial_container(soup_n1_osm), '4020')
    _assert_match_degree(soup_n1_osm, 2)
    assert s_n1_a in html_n1_osm and s_n1_b in html_n1_osm

    # N:1 2nd ATLAS stop: shows only its own SLOID (deg=1), zero leakage of sibling s_n1_a
    html_n1_atlas2, soup_n1_atlas2 = rendered_by_label['N:1_atlas_second']
    assert _card_rows(_initial_container(soup_n1_atlas2))['SLOID'] == s_n1_b
    assert s_n1_a not in html_n1_atlas2
    _assert_match_degree(soup_n1_atlas2, 1)

    # N:M 2nd OSM node & 2nd ATLAS stop: both have degree 2 and exact requested identity
    html_nm_osm, soup_nm_osm = rendered_by_label['N:M_osm_second']
    assert _card_rows(_initial_container(soup_nm_osm))['Node ID'] == '4031'
    _assert_osm_links(_initial_container(soup_nm_osm), '4031')
    _assert_match_degree(soup_nm_osm, 2)
    assert '4030' not in html_nm_osm

    html_nm_atlas, soup_nm_atlas = rendered_by_label['N:M_atlas_second']
    assert _card_rows(_initial_container(soup_nm_atlas))['SLOID'] == s_nm_b
    _assert_match_degree(soup_nm_atlas, 2)
    assert s_nm_a not in html_nm_atlas
