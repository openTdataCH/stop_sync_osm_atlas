from bs4 import BeautifulSoup


def test_routes_subpages_mark_current_page_tab(client):
    response = client.get('/routes/gtfs-stop-id-sloid')

    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), 'html.parser')
    tabs_nav = soup.find('nav', attrs={'aria-label': 'Routes pages'})
    assert tabs_nav is not None
    tabs = tabs_nav.find_all('a')
    assert len(tabs) == 3
    active = [tab for tab in tabs if tab.get('aria-current') == 'page']
    assert len(active) == 1
    assert active[0].get('href') == '/routes/gtfs-stop-id-sloid'


def test_data_subpages_mark_current_page_tab(client):
    response = client.get('/data/export')

    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), 'html.parser')
    tabs_nav = soup.find('nav', attrs={'aria-label': 'Data pages'})
    assert tabs_nav is not None
    tabs = tabs_nav.find_all('a')
    assert len(tabs) == 2
    active = [tab for tab in tabs if tab.get('aria-current') == 'page']
    assert len(active) == 1
    assert active[0].get('href') == '/data/export'


def test_navbar_renders_next_run_metadata(client, monkeypatch):
    from backend.services import pipeline_status, stats_export

    monkeypatch.setattr(
        stats_export,
        "load_stats_from_file",
        lambda: {"last_pipeline_data_import_ended_at": "2026-05-02T09:15:00+02:00"},
    )
    monkeypatch.setattr(
        pipeline_status,
        "get_status",
        lambda: {
            "last_pipeline_data_import_ended_at": "2026-05-02T19:31:00+02:00",
            "next_run_at": "2026-05-03T08:00:00+00:00",
        },
    )

    response = client.get("/")
    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), "html.parser")

    updated = soup.find(id="navbarDataUpdated")
    assert updated is not None
    assert updated.get("data-data-updated-at") == "2026-05-02T19:31:00+02:00"
    assert updated.get("data-pipeline-next-run-at") == "2026-05-03T08:00:00+00:00"
    assert updated.get("data-running-label") == "Pipeline running in the background"
    assert updated.get("title") is None
    assert soup.find(id="navbarDataUpdatedText") is not None

    next_run = soup.find(id="navbarNextRunInfo")
    assert next_run is not None
    assert next_run.get("data-bs-toggle") == "tooltip"
    assert next_run.get("title") == "Next update starts: 2026-05-03 10:00"


def test_navbar_renders_next_run_without_import_timestamp(client, monkeypatch):
    from backend.services import pipeline_status, stats_export

    monkeypatch.setattr(stats_export, "load_stats_from_file", lambda: {})
    monkeypatch.setattr(
        pipeline_status,
        "get_status",
        lambda: {
            "last_pipeline_data_import_ended_at": None,
            "next_run_at": "2026-05-03T08:00:00+00:00",
        },
    )

    response = client.get("/")
    assert response.status_code == 200
    soup = BeautifulSoup(response.get_data(as_text=True), "html.parser")

    updated = soup.find(id="navbarDataUpdated")
    assert updated is not None
    assert updated.get("data-data-updated-at") == ""
    assert updated.get("data-pipeline-next-run-at") == "2026-05-03T08:00:00+00:00"
    assert "Data not imported yet" in updated.get_text(" ", strip=True)
    next_run = soup.find(id="navbarNextRunInfo")
    assert next_run is not None
    assert next_run.get("title") == "Next update starts: 2026-05-03 10:00"


def test_running_pipeline_is_present_in_server_rendered_navbar_and_bootstrap_state(client, monkeypatch):
    from backend.services import pipeline_status, stats_export

    monkeypatch.setattr(stats_export, "load_stats_from_file", lambda: {})
    monkeypatch.setattr(
        pipeline_status,
        "get_status",
        lambda: {
            "status": "running",
            "phase": "matching",
            "message": "Matching sources",
            "last_pipeline_data_import_ended_at": "2026-05-02T19:31:00+02:00",
            "next_run_at": "2026-05-03T08:00:00+00:00",
        },
    )

    response = client.get("/")
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    soup = BeautifulSoup(html, "html.parser")

    text_el = soup.find(id="navbarDataUpdatedText")
    assert text_el is not None
    assert text_el.get_text(strip=True) == "Pipeline running in the background"
    assert "window.initialPipelineStatus = {" in html
    assert '"phase": "matching"' in html
    assert '"status": "running"' in html
