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


def test_index_map_omits_inline_onclick_on_random_stop_button(client):
    html = client.get("/").get_data(as_text=True)

    assert 'id="randomStopBtn"' in html
    assert "focusOnRandomFilteredStop" not in html


def test_index_search_hint_lists_each_format_once(client):
    html = client.get("/").get_data(as_text=True)
    hint = html[html.index('id="smartSearchHint"'):html.index('id="smartSearchError"')]

    assert "<kbd>ch:1:sloid:3000:501:33</kbd> or <kbd>3000:501:33</kbd> SLOID" in hint
    assert hint.count("SLOID") == 1
    assert "source:" not in hint
    assert "<kbd>route:…</kbd>" in hint
    assert 'href="/routes"' in html
