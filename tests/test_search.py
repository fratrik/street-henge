"""Search suggestions and the Census -> Photon -> Nominatim chain
(search.js), run offline under node with faked sources."""

import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = json.loads(subprocess.run(
    ["node", str(ROOT / "tests" / "run_search.mjs")],
    capture_output=True, text=True, check=True, cwd=ROOT).stdout)


def test_photon_labels_are_readable_and_unique():
    assert [p["name"] for p in OUT["names"]] == [
        "1600 Pennsylvania Avenue, Washington, 20500", "DC 20500", "Paris, France"]
    assert OUT["names"][2]["bounds"] == [[48.8, 2.2], [48.9, 2.5]]


def test_census_coordinates_are_not_swapped():
    assert (OUT["census"][0]["lat"], OUT["census"][0]["lon"]) == (38.89, -77.03)


def test_only_addresses_and_intersections_go_to_census():
    assert OUT["addresses"] == [True, True, True, True, False, False, False]
    assert OUT["city"]["asked"] == ["photon"]


def test_sources_are_tried_in_order():
    assert OUT["censusWins"] == {"asked": ["census"], "found": 1, "sure": True}
    assert OUT["censusEmpty"] == {"asked": ["census", "photon"], "found": 1, "sure": True}
    assert OUT["allDown"]["asked"] == ["photon", "nominatim"]


def test_a_different_house_number_is_not_jumped_to():
    assert OUT["wrongHouse"]["sure"] is False


def test_suggestions_are_biased_and_need_three_characters():
    assert "q=par&lat=35.91&lon=-79.05" in OUT["url"]
    assert OUT["shortAsked"] is False


def test_other_houses_are_not_suggested():
    both = ["hut 1700", "home"]
    assert OUT["kept"] == [[], ["home"], both, both, both]


def test_one_suggestion_per_building():
    assert OUT["tenants"] == 1


def test_nearby_streets_match_by_name():
    got = {q: [name for name, _ in found] for q, found in OUT["streets"].items()}
    assert got == {
        "14 oak": ["East Oak Street", "Oak Place", "Oakland Road"],  # nearest first
        "oak pl": ["Oak Place"],
        "12 e oak st": ["East Oak Street"],
        "12 w oak": [],
        "5 elm ave, Town": ["West Elm Avenue"],
        "9 land": [],  # only from the start of a name
        "rue de l’etoi": ["Rue de l’Étoile"],
        "12 oa": [],  # too short
    }
    assert OUT["streets"]["oak pl"] == [["Oak Place", 2]]  # its nearest point


def test_unknown_house_offers_its_street_without_jumping():
    assert OUT["unknownHouse"]["found"] == 1 and OUT["unknownHouse"]["sure"] is False
    assert OUT["unknownHousePhotonDown"]["asked"] == ["census", "photon"]
    assert OUT["unknownHousePhotonDown"]["sure"] is False
