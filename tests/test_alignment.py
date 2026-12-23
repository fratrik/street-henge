"""
Cross-checks src/sunalign.js against pvlib (NREL SPA algorithm), an
independently-implemented, widely-trusted reference. The JS is hand-rolled
(NOAA low-precision formulas) specifically so it has no runtime dependency;
these tests are what justify trusting it.

Runs tests/run_js.mjs as a subprocess and compares its output against pvlib
computations of the same instants.
"""

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pvlib
import pytest

ROOT = Path(__file__).resolve().parent.parent
CASES = json.loads((ROOT / "tests" / "cases.json").read_text())

ALT_STANDARD = -0.833
ALT_FULL_DISK = -0.301
CONVENTIONS = {"standard": ALT_STANDARD, "fullDisk": ALT_FULL_DISK}


def ang_diff(a, b):
    """Signed difference a - b wrapped to (-180, 180], vectorized."""
    d = (np.asarray(a) - np.asarray(b)) % 360
    d = np.where(d <= -180, d + 360, d)
    d = np.where(d > 180, d - 360, d)
    return d


@pytest.fixture(scope="module")
def js_results():
    proc = subprocess.run(
        ["node", str(ROOT / "tests" / "run_js.mjs")],
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    return json.loads(proc.stdout)


def case_by_name(name):
    for c in CASES:
        if c["name"] == name:
            return c
    raise KeyError(name)


def daily_rise_set_azimuths(fixture, horizon):
    """For each day in the fixture's window, find the sunrise/sunset instant
    at the given altitude threshold (pvlib's sun_rise_set_transit_spa only
    supports the standard -0.833 horizon, so this rolls its own using a
    coarse pvlib elevation scan + linear-interpolated crossing time) and the
    sun's azimuth at that instant. Independent of src/sunalign.js's own
    event-finding logic -- this is the "deliberately dumb" reference.
    """
    start = pd.Timestamp(fixture["startDate"]).tz_convert("UTC").normalize()
    days = fixture.get("days", 366)
    lat, lon = fixture["lat"], fixture["lon"]

    grid = pd.date_range(start, periods=days * 144 + 1, freq="10min", tz="UTC")
    pos = pvlib.solarposition.get_solarposition(grid, lat, lon)
    elev = (pos["elevation"] - horizon).to_numpy()

    def crossing_times(want_rising):
        sign_ok = (elev[:-1] < 0) if want_rising else (elev[:-1] > 0)
        crosses = sign_ok & (np.sign(elev[:-1]) != np.sign(elev[1:]))
        idx = np.nonzero(crosses)[0]
        if len(idx) == 0:
            return pd.DatetimeIndex([]), np.array([], dtype=int)
        e0, e1 = elev[idx], elev[idx + 1]
        f = e0 / (e0 - e1)
        t0 = grid[idx]
        t1 = grid[idx + 1]
        times = t0 + (t1 - t0) * f
        day_idx = ((grid[idx] - start) // pd.Timedelta(days=1)).astype(int)
        return times, day_idx

    def azimuths_by_day(want_rising):
        times, day_idx = crossing_times(want_rising)
        out = pd.Series(np.nan, index=range(days))
        if len(times) == 0:
            return out
        p = pvlib.solarposition.get_solarposition(times, lat, lon)
        out.iloc[day_idx] = p["azimuth"].to_numpy()
        return out

    return azimuths_by_day(True), azimuths_by_day(False)


@pytest.mark.parametrize("fixture", CASES, ids=[c["name"] for c in CASES])
@pytest.mark.parametrize("convention", CONVENTIONS.keys())
def test_achievable_cases_match_pvlib_at_reported_instant(js_results, fixture, convention):
    """For every case JS reports as achievable, pvlib's azimuth and altitude
    at that exact reported instant must match the target bearing / threshold
    altitude tightly -- this validates both the event-time solver and the
    azimuth formula against an independent implementation."""
    horizon = CONVENTIONS[convention]
    bearing = fixture["bearingDeg"]
    result = js_results[fixture["name"]][convention]

    targets = {
        "sunriseNear": bearing,
        "sunriseFar": (bearing + 180) % 360,
        "sunsetNear": bearing,
        "sunsetFar": (bearing + 180) % 360,
    }

    for case_key, target_bearing in targets.items():
        case = result[case_key]
        if not case["achievable"]:
            continue
        t = pd.Timestamp(case["date"])
        pos = pvlib.solarposition.get_solarposition(
            pd.DatetimeIndex([t]), fixture["lat"], fixture["lon"]
        ).iloc[0]

        # JS picks whichever calendar day is closest to exact alignment (not
        # a sub-day-interpolated instant), so the residual miss can be up to
        # ~half a day's worth of azimuth drift. Check that pvlib's azimuth
        # at the reported instant matches JS's own self-reported miss --
        # this validates JS's azimuth computation against pvlib without
        # assuming the miss is zero.
        az_diff = float(ang_diff(pos["azimuth"], target_bearing))
        assert abs(abs(az_diff) - case["missDegrees"]) < 0.05, (
            f"{fixture['name']}/{convention}/{case_key}: pvlib azimuth diff "
            f"{az_diff:.4f} vs JS-reported miss {case['missDegrees']:.4f} at {t}"
        )
        assert abs(pos["elevation"] - horizon) < 0.15, (
            f"{fixture['name']}/{convention}/{case_key}: pvlib elevation "
            f"{pos['elevation']:.4f} vs horizon {horizon} at {t}"
        )


@pytest.mark.parametrize("fixture", CASES, ids=[c["name"] for c in CASES])
@pytest.mark.parametrize("convention", CONVENTIONS.keys())
def test_unachievable_cases_confirmed_by_bruteforce_scan(js_results, fixture, convention):
    """For every case JS reports as NOT achievable, independently confirm
    (via a full-year, day-by-day pvlib scan -- a deliberately dumb, obviously
    correct reference) that no day's rise/set azimuth actually crosses the
    target bearing, and that JS's reported closest-approach day and miss
    angle match the brute-force minimum."""
    horizon = CONVENTIONS[convention]
    bearing = fixture["bearingDeg"]
    result = js_results[fixture["name"]][convention]

    rise_az, set_az = daily_rise_set_azimuths(fixture, horizon)

    targets = {
        "sunriseNear": (bearing, rise_az),
        "sunriseFar": ((bearing + 180) % 360, rise_az),
        "sunsetNear": (bearing, set_az),
        "sunsetFar": ((bearing + 180) % 360, set_az),
    }

    for case_key, (target_bearing, az_series) in targets.items():
        case = result[case_key]
        if case["achievable"]:
            continue
        if az_series.dropna().empty:
            # Polar day/night swallowed every event this year -- JS should
            # have flagged this explicitly rather than silently.
            assert case["noSunEvent"], f"{fixture['name']}/{convention}/{case_key}"
            continue

        diffs = ang_diff(az_series.values, target_bearing)
        valid = ~np.isnan(diffs)
        diffs = diffs[valid]

        # No consecutive-day sign change through zero (the actual crossing
        # test) -- confirms "never aligns" independently of JS's own logic.
        signs = np.sign(diffs)
        small_step = np.abs(np.diff(diffs)) < 20  # exclude the +-180 seam
        crosses = np.any((signs[:-1] != signs[1:]) & small_step)
        assert not crosses, (
            f"{fixture['name']}/{convention}/{case_key}: brute-force scan "
            f"found a crossing JS marked unachievable"
        )

        # Near polar day/night transitions the azimuth curve is steep and
        # non-linear, so JS's analytic per-day solve and this scan's 10-min-
        # grid linear interpolation can legitimately pick adjacent days with
        # a few degrees of difference. 3 degrees is generous but still tight
        # enough to catch a real mismatch (e.g. a wrong day or wrong sign).
        min_idx = int(np.argmin(np.abs(diffs)))
        min_miss = float(np.abs(diffs[min_idx]))
        assert abs(case["missDegrees"] - min_miss) < 3, (
            f"{fixture['name']}/{convention}/{case_key}: JS missDegrees "
            f"{case['missDegrees']:.3f} vs brute-force {min_miss:.3f}"
        )


@pytest.mark.parametrize("fixture", CASES, ids=[c["name"] for c in CASES])
@pytest.mark.parametrize("convention", CONVENTIONS.keys())
def test_every_crossing_is_found_and_matches_pvlib(js_results, fixture, convention):
    """The year's crossings (normally two per event) agree in number with a
    brute-force pvlib scan, and each one's azimuth matches pvlib."""
    bearing = fixture["bearingDeg"]
    rise_az, set_az = daily_rise_set_azimuths(fixture, CONVENTIONS[convention])
    for case_key, az_series in {"sunriseNear": rise_az, "sunriseFar": rise_az,
                                "sunsetNear": set_az, "sunsetFar": set_az}.items():
        target = bearing if case_key.endswith("Near") else (bearing + 180) % 360
        case = js_results[fixture["name"]][convention][case_key]
        if not case["achievable"]:
            continue
        diffs = ang_diff(az_series.values, target)
        diffs = diffs[~np.isnan(diffs)]
        signs = np.sign(diffs)
        expected = int(np.sum((signs[:-1] != signs[1:]) & (np.abs(np.diff(diffs)) < 20)))
        where = f"{fixture['name']}/{convention}/{case_key}"
        assert len(case["crossings"]) == expected, where
        assert case["crossings"][0]["date"] == case["date"], where
        if expected == 2:
            assert len({c["turning"] for c in case["crossings"]}) == 2, where
        for c in case["crossings"]:
            t = pd.DatetimeIndex([pd.Timestamp(c["date"])])
            az = pvlib.solarposition.get_solarposition(t, fixture["lat"], fixture["lon"]).iloc[0]["azimuth"]
            assert abs(abs(float(ang_diff(az, target))) - c["missDegrees"]) < 0.05, where
