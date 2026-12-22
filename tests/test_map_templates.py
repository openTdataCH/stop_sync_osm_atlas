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
