from bs4 import BeautifulSoup
from jinja2 import Environment, FileSystemLoader

from backend.services.pipeline_progress import PIPELINE_PHASE_STAGES
from backend.services.stats_export import _matching_rule_stats

_CANONICAL_STAGE_IDS = {stage.id for stage in PIPELINE_PHASE_STAGES}


def _render_stats_data(stats, *, problem_breakdown=None, pipeline_status=None, timestamp_filter=None):
    env = Environment(loader=FileSystemLoader("templates"))
    env.globals["url_for"] = lambda endpoint, **values: "/static/"
    env.filters["format_zurich_display_timestamp"] = (
        timestamp_filter or (lambda value, include_seconds=False: value)
    )
    context = {"stats": stats, "problem_breakdown": problem_breakdown or {}}
    if pipeline_status is not None:
        context["pipeline_status"] = pipeline_status
    return env.get_template("components/stats_data.html").render(**context)


def _minimal_empty_stats(source_downloads=None):
    return {
        "stats_computed_at": "2026-05-25T10:00:00+02:00",
        "last_pipeline_data_import_ended_at": None,
        "last_overpass_query_at": None,
        "source_downloads": source_downloads,
        "summary": {
            "atlas_platforms": 0,
            "osm_stops": 0,
            "osm_nodes": 0,
            "osm_stations": 0,
            "matched_pairs": 0,
            "match_rate_percent": 0,
            "atlas_with_osm_within_50m": 0,
            "matched_atlas_with_osm_within_50m_percent": 0,
        },
        "matching_rules": _matching_rule_stats({}, {}),
        "propagation": [],
        "unmatched_analysis": {
            "atlas": {
                "total": 0,
                "no_osm_within_50m": 0,
                "has_nearby_osm": 0,
            },
            "osm": {
                "total": 0,
                "no_atlas_within_50m": 0,
                "has_nearby_atlas": 0,
                "matrix": {},
            },
        },
    }


def _rendered_stage_ids(soup: BeautifulSoup) -> set[str]:
    return {el["data-pipeline-stage"] for el in soup.select("[data-pipeline-stage]")}


def test_source_dates_render_in_zurich_with_seconds():
    from backend.services.stats_export import _build_source_download_stats
    from backend.services.time_utils import format_zurich_display_timestamp

    stats = _minimal_empty_stats(_build_source_download_stats({"acquisition": {"sources": {
        "atlas": {"downloaded_at": "2026-09-20T12:34:56Z"},
        "gtfs": {"downloaded_at": "2026-09-21T13:45:57Z"},
    }}}))
    stats.update(
        last_pipeline_data_import_ended_at="2026-09-27T15:04:05+02:00",
        last_overpass_query_at="2026-09-27T12:55:49Z",
    )
    html = _render_stats_data(stats, timestamp_filter=format_zurich_display_timestamp)
    freshness = BeautifulSoup(html, "html.parser").find("section", attrs={"aria-label": "Source freshness"})
    assert freshness is not None
    text = freshness.get_text(" ", strip=True)
    for label, value in [
        ("Pipeline completed", "2026-09-27 15:04:05"),
        ("Last ATLAS Downloaded", "2026-09-20 14:34:56"),
        ("Last GTFS Downloaded", "2026-09-21 15:45:57"),
        ("Overpass queried", "2026-09-27 14:55:49"),
    ]:
        assert f"{label} {value}" in text


def test_stats_data_template_handles_missing_source_downloads():
    html = _render_stats_data(_minimal_empty_stats(source_downloads=None))
    soup = BeautifulSoup(html, "html.parser")

    assert "Last ATLAS Downloaded" in html
    assert "Last GTFS Downloaded" in html
    assert "Unknown" in html
    assert soup.find(id="pipelineRunCard") is not None
    assert soup.find(id="pipelineStageDetails") is not None
    assert _rendered_stage_ids(soup) == _CANONICAL_STAGE_IDS
    # Sections without per-source statistics say so instead of failing.
    assert "OSM stop statistics are not available" in html
    assert "Route matching statistics are not available" in html


def test_matches_by_rule_lists_rules_in_run_order_with_their_branches():
    stats = _minimal_empty_stats()
    stats["summary"]["matched_pairs"] = 10
    stats["matching_rules"] = _matching_rule_stats(
        {"uic_two_sided_stop": 2, "uic_reference_one_osm": 5, "uic_reference_local_ref": 3}, {}
    )

    html = _render_stats_data(stats)
    soup = BeautifulSoup(html, "html.parser")
    section = soup.find("section", attrs={"aria-labelledby": "matchingStagesTitle"})
    assert section is not None
    row_headers = [th.get_text(" ", strip=True) for th in section.select("tbody th")]
    two_sided_idx = next(i for i, h in enumerate(row_headers) if "UIC two-sided stop" in h)
    reference_idx = next(i for i, h in enumerate(row_headers) if "UIC reference" in h)
    gtfs_route_idx = next(i for i, h in enumerate(row_headers) if "GTFS route" in h)
    assert two_sided_idx < reference_idx < gtfs_route_idx
    assert "uic_reference_local_ref" in section.get_text()
    assert "uic_reference_one_source" not in section.get_text()  # empty branches are left out
    assert "Name, GTFS route" in section.get_text()  # rules without matches are named once below the table


def test_stats_data_template_handles_partial_stats_without_summary():
    html = _render_stats_data({"atlas_filtering": {"total_input": 10}})
    soup = BeautifulSoup(html, "html.parser")

    assert "No stats available" in html
    assert soup.find(id="pipelineRunCard") is not None
    assert _rendered_stage_ids(soup) == _CANONICAL_STAGE_IDS
    assert "Waiting for first pipeline run" in html


def test_stats_data_template_keeps_live_pipeline_visible_without_stats():
    html = _render_stats_data(
        None,
        pipeline_status={
            "status": "running",
            "phase": "initializing",
            "message": "Initializing pipeline run",
            "started_at": "2026-09-21T12:00:00+00:00",
        },
    )
    soup = BeautifulSoup(html, "html.parser")

    assert soup.find(id="pipelineRunCard") is not None
    assert "Pipeline update in progress" in html
    assert "Initializing pipeline run" in html
    assert "No stats available" in html


def test_stats_data_template_renders_running_state_before_javascript_poll():
    html = _render_stats_data(
        _minimal_empty_stats(),
        pipeline_status={
            "status": "running",
            "phase": "matching",
            "message": "Matching sources",
        },
    )
    soup = BeautifulSoup(html, "html.parser")

    assert soup.find(id="pipelineRunCard") is not None
    assert "Pipeline update in progress" in html
    assert "Matching sources" in html
    status_el = soup.find(id="analyticsPipelineStatus")
    assert status_el is not None
    assert "Running" in status_el.get_text(" ", strip=True)


def test_problem_priorities_read_stored_breakdowns_and_list_every_type():
    stats = _minimal_empty_stats()
    stats["problems"] = {
        "total_stops": 20, "clean_entries": 12, "stops_with_problems": 8, "multiple_problems": 1,
    }

    # stats.json stores the priorities as strings; the PDF passes them on unchanged.
    html = _render_stats_data(
        stats,
        problem_breakdown={"2": {"contradicts_route_matching": 5, "distance": 3}},
    )
    soup = BeautifulSoup(html, "html.parser")
    significant = next(
        tbody for tbody in soup.find_all("tbody") if "Significant" in tbody.get_text()
    )
    text = significant.get_text(" ", strip=True)
    assert "8" in text
    assert "Route contradiction" in text
    assert "5" in text
    assert "No problems at this priority" not in text


def test_sections_follow_the_navigation_and_name_their_units():
    import json

    stats = _minimal_empty_stats()
    stats["summary"].update(
        atlas_platforms=10, distinct_matched_atlas=8, osm_stops=6, matched_osm_stops=3,
        unmatched_osm=2,
    )
    stats["unmatched_analysis"]["osm"].update(total=4)
    stats["route_links"] = {
        "line_links": 2,
        "gtfs_lines": {"total": 4, "linked": 2, "unlinked": {"no_osm_line": 2, "osm_line_already_linked": 0}},
        "osm_lines": {"total": 5, "public_transport": 4, "linked": 2, "unlinked": {
            "not_public_transport": 1, "non_gtfs": 0, "no_route_id": 1, "route_id_not_in_gtfs": 1,
            "gtfs_line_already_linked": 0}},
        "by_mode": [{"mode": "bus", "gtfs_lines": 4, "gtfs_linked": 2, "osm_lines": 4, "osm_linked": 2}],
        "by_match_method": {"exact_gtfs_route_id": 2},
        "itineraries": {"links": 1, "gtfs_in_linked_lines": 4, "gtfs_linked": 1, "osm_in_linked_lines": 2,
                        "osm_linked": 1, "osm_in_linked_lines_without_direction": 0},
        "itineraries_per_line": {"gtfs": {"mean": 2, "median": 2}, "osm": {"mean": 1, "median": 1}},
        "linked_line_itinerary_gap": {"mean": 1, "median": 1, "gtfs_has_more": 2, "same": 0, "osm_has_more": 0},
    }

    html = _render_stats_data(stats)
    soup = BeautifulSoup(html, "html.parser")

    anchors = ["stops-matching", "unmatched", "route-matching", "problems", "atlas", "gtfs", "osm-stops", "osm-routes"]
    nav = soup.find("nav", attrs={"aria-label": "Analytics sections"})
    assert nav is not None
    nav_hrefs = {a["href"] for a in nav.find_all("a", href=True)}
    for anchor in anchors:
        assert f"#{anchor}" in nav_hrefs
        assert soup.find(id=anchor) is not None
    assert "4 unmatched elements" in html
    assert "2 stop units have no matched element." in html
    assert html.count(">Linked line pairs<") == 1
    assert "linked to several" not in html
    assert "2 / 4 public transport lines" in html
    assert "Route problems" not in html
    json.dumps(stats)


def test_route_links_name_the_stop_fallback_and_the_refused_route_ids():
    stats = _minimal_empty_stats()
    stats["route_links"] = {
        "line_links": 3,
        "gtfs_lines": {"total": 5, "linked": 3, "with_several_links": 0, "unlinked": {
            "no_osm_line": 1, "osm_line_not_confirmed": 1}},
        "osm_lines": {"total": 4, "public_transport": 4, "linked": 3, "with_several_links": 1, "unlinked": {
            "not_public_transport": 0, "non_gtfs": 0, "no_route_id": 0, "route_id_not_in_gtfs": 0,
            "gtfs_line_already_linked": 0, "route_id_not_confirmed": 1}},
        "by_mode": [{"mode": "bus", "gtfs_lines": 5, "gtfs_linked": 3, "osm_lines": 4, "osm_linked": 3}],
        "by_match_method": {"exact_gtfs_route_id": 1, "normalized_gtfs_route_id": 1, "line_number_and_stops": 1},
        "itineraries": {"links": 0, "gtfs_in_linked_lines": 0, "gtfs_linked": 0, "osm_in_linked_lines": 0,
                        "osm_linked": 0, "osm_in_linked_lines_without_direction": 0},
        "itineraries_per_line": {"gtfs": {"mean": 0, "median": 0}, "osm": {"mean": 0, "median": 0}},
        "linked_line_itinerary_gap": {"mean": 0, "median": 0, "gtfs_has_more": 0, "same": 3, "osm_has_more": 0},
    }

    html = _render_stats_data(stats)
    assert "Same mode, line number and stops" in html
    assert "Its gtfs:route_id names a line with which it shares no stop, or one with another number" in html
    assert "An OSM line carries the route ID, but shares no stop with the line or has another number" in html
    assert "1 OSM line is linked to several GTFS lines, and 0 GTFS lines to several OSM lines." in html
