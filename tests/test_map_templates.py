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


@pytest.mark.parametrize("path", ["/", "/problems"])
def test_primary_maps_show_configured_source_labels_and_hide_unsupported_nav(app, client, path):
    app.config["REVIEW_CONFIG"] = {
        **app.config["REVIEW_CONFIG"], "title": "City Review", "source_label": "City GTFS",
        "source_id_label": "Stop ID", "flag": "🚌",
        "capabilities": {"routes": False, "gtfs_identity": False},
    }
    html = client.get(path).get_data(as_text=True)
    assert "City GTFS Operator" in html or "City GTFS\n" in html
    assert 'href="/routes"' not in html
    assert "ATLAS Operator" not in html
    if path == "/":
        assert '<kbd>source:…</kbd> City GTFS Stop ID' in html
        assert '<kbd>ch:1:sloid:' not in html
        assert '<kbd>route:…</kbd>' not in html


def test_disabled_routes_template_shows_message_without_loading_controllers(app):
    from flask import render_template

    app.config["REVIEW_CONFIG"]["capabilities"] = {"routes": False, "gtfs_identity": False}
    with app.test_request_context("/routes"):
        html = render_template("pages/routes.html", active_view="routes")
    assert "Route review is unavailable for this dataset." in html
    assert "js/pages/routes.js" not in html
    assert "routeMap" not in html
