from bs4 import BeautifulSoup
import pytest


@pytest.mark.parametrize(
    ("path", "page_bundle"),
    [
        ("/", "js/pages/index.js"),
        ("/problems", "js/pages/problems.js"),
    ],
)
def test_primary_maps_load_the_shared_asset_sequence_once(client, path, page_bundle):
    response = client.get(path)
    html = response.get_data(as_text=True)

    assert response.status_code == 200
    expected_sequence = [
        "js/theme.js",
        "js/base.js",
        "vendor/leaflet/leaflet.js",
        page_bundle,
    ]
    positions = []
    for script in expected_sequence:
        assert html.count(script) == 1
        positions.append(html.index(script))
    assert positions == sorted(positions)
    # Theme runs synchronously before first paint; page and base scripts load as ES modules.
    assert 'type="module" src="/static/js/theme.js' not in html
    assert f'type="module" src="/static/{page_bundle}' in html


def test_inactive_atlas_and_disused_osm_filters_live_in_source_dropdowns_with_doc_links(client):
    response = client.get("/")
    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), "html.parser")

    atlas_menu = soup.select_one('.dropdown-menu[aria-labelledby="atlasDropdown"]')
    osm_menu = soup.select_one('.dropdown-menu[aria-labelledby="osmDropdown"]')
    unmatched_menu = soup.select_one('.dropdown-menu[aria-labelledby="unmatchedDropdown"]')
    assert atlas_menu is not None
    assert osm_menu is not None
    assert unmatched_menu is not None

    inactive_box = atlas_menu.select_one("#masterInactiveAtlasCheckbox")
    assert inactive_box is not None
    inactive_doc_link = inactive_box.parent.select_one('a.doc-link[href="/docs/atlas_inactive"]')
    assert inactive_doc_link is not None
    assert inactive_doc_link.get("aria-label")

    disused_box = osm_menu.select_one("#masterDisusedOsmCheckbox")
    assert disused_box is not None
    disused_doc_link = disused_box.parent.select_one(
        'a.doc-link[href="/docs/osm_input_and_acquisition#disused-stops"]'
    )
    assert disused_doc_link is not None
    assert disused_doc_link.get("aria-label")

    assert unmatched_menu.select_one("#masterInactiveAtlasCheckbox") is None
    assert unmatched_menu.select_one("#masterDisusedOsmCheckbox") is None
