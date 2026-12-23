"""Shareable links (urlstate.js) and place search (search.js), run offline
under node with a faked fetch."""

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _run():
    proc = subprocess.run(
        ["node", str(ROOT / "tests" / "run_urlstate.mjs")],
        capture_output=True, text=True, check=True, cwd=ROOT,
    )
    return json.loads(proc.stdout)


OUT = _run()


def test_street_link_round_trips():
    assert OUT["streetSearch"] == "?at=35.9134,-79.0548&z=16"
    assert OUT["streetRoundTrip"] == {
        "kind": "street", "point": {"lat": 35.9134, "lon": -79.0548}, "zoom": 16}


def test_manual_link_round_trips():
    assert OUT["manualSearch"] == "?p1=-33.86,151.2&p2=-33.861,151.21"
    assert OUT["manualRoundTrip"] == {
        "kind": "manual",
        "p1": {"lat": -33.86, "lon": 151.2}, "p2": {"lat": -33.861, "lon": 151.21}}


def test_invalid_links_rejected():
    assert OUT["rejected"] == []


def test_bad_zoom_falls_back_but_keeps_point():
    assert OUT["zooms"] == {
        "0": 0, "19": 19, "20": 15, "99": 15, "-1": 15, "15.5": 15, "x": 15, "": 15}


def test_percent_encoded_comma_accepted():
    # Some chat apps encode the comma when passing a link along.
    assert OUT["encodedComma"] == {
        "kind": "street", "point": {"lat": 1.5, "lon": -2.5}, "zoom": 12}


def test_other_parameters_survive():
    assert OUT["keepsDebug"] == "?debug&at=35.9134,-79.0548&z=16"
    assert OUT["keepsOthers"] == "?a=b%20c&debug=1"


def test_one_selection_replaces_the_other():
    assert OUT["replacesKind"] == OUT["manualSearch"]
    assert OUT["cleared"] == ""


def test_broken_link_is_told_apart_from_no_link():
    assert OUT["attempted"] == [True, True, False, False]


def test_points_are_wrapped_and_rounded():
    assert [p["lon"] for p in OUT["wrapped"]] == [-160, 178.5, 180]
    assert OUT["tiny"] == "0,0.000001"


def test_search_is_throttled_cached_and_encoded():
    assert len(OUT["requests"]) == 3  # the repeat and the blank sent nothing
    assert OUT["requests"][0].endswith("format=jsonv2&limit=5&q=Portland%20%26%20co")
    assert all(gap >= 110 for gap in OUT["gaps"])


def test_search_results_parsed():
    assert OUT["first"] == [{
        "name": "Portland", "lat": 45.5, "lon": -122.6, "rank": 16,
        "bounds": [[45, -123], [46, -122]]}]
    assert OUT["badItems"] == 1
    assert OUT["sameNames"] == [["Portland", 45.5], ["Portland, Maine", 45.5]]
    assert OUT["placeZooms"] == [None, 15, 17]


def test_search_errors_are_plain():
    assert "HTTP 429" in OUT["httpError"]
    assert "too long" in OUT["timeout"]
    assert "unexpected answer" in OUT["badBody"]
