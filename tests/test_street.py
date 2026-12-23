"""Street lookup sources: OpenFreeMap vector tile first, then the Overpass
endpoints, then Nominatim reverse geocoding (runs offline, fetch is faked)."""

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _run(script):
    proc = subprocess.run(
        ["node", str(ROOT / "tests" / script)],
        capture_output=True, text=True, check=True, cwd=ROOT,
    )
    return json.loads(proc.stdout)


OUT = _run("run_street_fallback.mjs")
TILES = _run("run_street_tiles.mjs")

TILEJSON = "tiles.openfreemap.org/planet"
TILE = "tiles.openfreemap.org/planet/BUILD/14/4594/6438.pbf"
OVERPASS = "overpass-api.de/api/interpreter"


def test_tries_tile_then_overpass_then_nominatim():
    assert OUT["calls"][0] == "tiles.openfreemap.org"
    assert OUT["calls"][-1] == "nominatim.openstreetmap.org"
    assert all("overpass" in h for h in OUT["calls"][1:-1])
    assert len(OUT["calls"]) >= 3


def test_nominatim_way_becomes_a_run():
    assert OUT["name"] == "Franklin Street"  # directional prefix stripped as usual
    assert OUT["points"] == 3
    assert 50 < OUT["bearingDeg"] < 75  # East Franklin runs roughly ENE


def test_non_highway_features_ignored():
    assert OUT["buildingWays"] == 0


def test_multilinestring_split_into_ways():
    assert OUT["multiWays"] == 2


def test_error_lists_every_source_when_all_fail():
    msg = OUT["allFailMessage"]
    assert "nominatim.openstreetmap.org: HTTP 503" in msg
    assert "overpass-api.de: HTTP 503" in msg
    assert "tiles.openfreemap.org: HTTP 503" in msg


def test_tile_decodes():
    assert TILES["extent"] == 4096
    assert TILES["features"] == 164
    assert TILES["otherLayer"] == 0
    assert set(TILES["highways"]) == {"minor", "service", "track", "tertiary", "secondary", "primary"}
    assert TILES["unnamed"] == 0


def test_tile_gives_franklin_street():
    assert TILES["run"]["name"] == "Franklin Street"
    assert abs(TILES["run"]["bearingDeg"] - 64.7) < 0.5  # as measured from raw OSM geometry
    assert TILES["run"]["lengthM"] > 1000


def test_tile_answer_stops_there():
    assert TILES["near"]["calls"] == [TILEJSON, TILE]


def test_tilejson_read_once_per_page():
    assert TILES["twiceCalls"] == [TILEJSON, TILE, TILE]


def test_failed_tile_rereads_tilejson():
    assert TILES["goneCalls"] == [TILEJSON, TILE, OVERPASS] * 2


def test_no_street_within_radius_falls_through():
    assert TILES["far"]["calls"][-1] == OVERPASS
    assert TILES["far"]["ids"] == [1]
    assert any("no named street within 80 m" in line for line in TILES["far"]["log"])


def test_tile_failures_fall_through():
    assert TILES["tileJsonDown"]["calls"] == [TILEJSON, OVERPASS]
    assert TILES["corrupt"]["calls"] == [TILEJSON, TILE, OVERPASS]


def test_pedestrian_street_answered_by_tile():
    assert TILES["onPedestrian"]["calls"] == [TILEJSON, TILE]
    assert TILES["onPedestrian"]["nearest"] == {"name": "Mall", "highway": "pedestrian"}


def test_footway_excluded():
    # Clicked right on the footway: it is dropped, so a real street answers.
    assert TILES["onFootway"]["highways"] == ["pedestrian", "minor"]
    assert TILES["onFootway"]["nearest"]["name"] != "Trail"


def test_click_just_inside_tile_edge():
    # Bearings of the same streets at the same points, measured from the
    # neighboring tile (4595/6438), where they are not cut at this edge.
    from_neighbor = {
        "Hillcrest Road": 103.49, "Hillview Road": 55.33, "Valley Park Drive": 220.77,
        "Davie Lane": 132.20, "Glenhill Lane": 95.71, "Marilyn Lane": 328.44,
        "Raleigh Road": 104.90,
    }
    assert {r["name"] for r in TILES["edge"]} == set(from_neighbor)
    for r in TILES["edge"]:
        assert abs(r["bearingDeg"] - from_neighbor[r["name"]]) < 1.5, r["name"]
