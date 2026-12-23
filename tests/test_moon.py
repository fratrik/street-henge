"""
Cross-checks src/moonalign.js against pyephem (ELP2000-82B), an independent,
widely-trusted lunar theory. The JS implements Meeus chapter 47 by hand --
including two 60-row coefficient tables transcribed literally -- so these
tests are what justify trusting it. A single mistyped coefficient shows up
immediately as a position error here.

Conventions being validated:
  * moonalign.js returns GEOCENTRIC apparent RA/Dec and geocentric altitude.
    Azimuth is geocentric too, which is legitimate because topocentric
    parallax displaces a body along its vertical circle and so leaves azimuth
    essentially unchanged -- that is what makes street alignment computable
    without a parallax correction.
  * Rise/set is defined as geocentric center altitude == 0.7275*pi - 0.5667
    (Meeus 15.1). That is equivalent to the topocentric upper limb sitting on
    the refracted horizon, which is what test_rise_set_threshold checks
    directly against pyephem.
"""

import json
import math
import subprocess
from pathlib import Path

import ephem
import pytest

ROOT = Path(__file__).resolve().parent.parent
CASES = json.loads((ROOT / "tests" / "moon_cases.json").read_text())

AU_KM = 149597870.7
REFRACTION_DEG = 0.5667


def ang_diff(a, b):
    """Signed difference a - b wrapped to (-180, 180]."""
    d = (a - b) % 360
    if d <= -180:
        d += 360
    if d > 180:
        d -= 360
    return d


def observer(lat, lon, when=None):
    obs = ephem.Observer()
    obs.lat = math.radians(lat)
    obs.lon = math.radians(lon)
    obs.elevation = 0
    obs.pressure = 0  # disable pyephem's refraction; we handle it explicitly
    if when is not None:
        obs.date = ephem.Date(when)
    return obs


def iso_to_ephem(iso):
    return ephem.Date(iso.replace("T", " ").replace("Z", "").replace("-", "/"))


def ephem_to_unix_ms(d):
    return (float(d) - 25567.5) * 86400000.0


@pytest.fixture(scope="module")
def js():
    proc = subprocess.run(
        ["node", str(ROOT / "tests" / "run_moon_js.mjs")],
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    return json.loads(proc.stdout)


def test_geocentric_ra_dec_matches_ephem(js):
    """The heart of the validation: our Meeus-47 series vs pyephem's lunar
    theory, as apparent geocentric RA/Dec. Catches any mistyped coefficient."""
    worst_ra = worst_dec = 0.0
    for p in js["positions"]:
        moon = ephem.Moon(iso_to_ephem(p["time"]))
        ref_ra = math.degrees(float(moon.g_ra))
        ref_dec = math.degrees(float(moon.g_dec))

        d_ra = abs(ang_diff(p["ra"], ref_ra)) * math.cos(math.radians(ref_dec))
        d_dec = abs(p["dec"] - ref_dec)
        worst_ra = max(worst_ra, d_ra)
        worst_dec = max(worst_dec, d_dec)

        assert d_ra < 0.02, f"{p['time']}: RA off by {d_ra:.4f} deg (ours {p['ra']:.4f}, ephem {ref_ra:.4f})"
        assert d_dec < 0.02, f"{p['time']}: Dec off by {d_dec:.4f} deg (ours {p['dec']:.4f}, ephem {ref_dec:.4f})"

    print(f"\n  worst RA error {worst_ra*3600:.1f}\", worst Dec error {worst_dec*3600:.1f}\"")


def test_distance_matches_ephem(js):
    for p in js["positions"]:
        moon = ephem.Moon(iso_to_ephem(p["time"]))
        ref_km = float(moon.earth_distance) * AU_KM
        assert abs(p["distanceKm"] - ref_km) < 150, (
            f"{p['time']}: distance off by {abs(p['distanceKm'] - ref_km):.1f} km"
        )


def test_illuminated_fraction_matches_ephem(js):
    for p in js["positions"]:
        moon = ephem.Moon(iso_to_ephem(p["time"]))
        ref_fraction = float(moon.phase) / 100.0
        assert abs(p["illuminatedFraction"] - ref_fraction) < 0.01, (
            f"{p['time']}: illumination {p['illuminatedFraction']:.4f} vs ephem {ref_fraction:.4f}"
        )


def test_geocentric_azimuth_close_to_topocentric(js):
    """Parallax shifts a body along its vertical circle, so azimuth should be
    nearly identical geocentric vs topocentric. This pins down the assumption
    that lets us skip a parallax correction for alignment."""
    for p in js["positions"]:
        obs = observer(p["lat"], p["lon"], iso_to_ephem(p["time"]))
        moon = ephem.Moon()
        moon.compute(obs)
        if math.degrees(float(moon.alt)) < 5:
            continue  # near the horizon azimuth is ill-conditioned for very low alt
        d_az = abs(ang_diff(p["azimuth"], math.degrees(float(moon.az))))
        assert d_az < 0.25, f"{p['time']} @ {p['site']}: azimuth off by {d_az:.4f} deg"


@pytest.mark.parametrize("site", CASES["positionSites"], ids=lambda s: s["name"])
def test_rise_set_threshold_matches_ephem(js, site):
    """At every rise/set instant we report, pyephem's topocentric altitude of
    the moon's center must equal -(refraction + semidiameter) -- i.e. the
    upper limb is exactly on the refracted horizon. This validates the
    0.7275*pi - 0.5667 geocentric threshold from the other side."""
    events = js["events"][site["name"]]
    assert events, f"no events found for {site['name']}"

    for ev in events:
        obs = observer(site["lat"], site["lon"], iso_to_ephem(ev["time"]))
        moon = ephem.Moon()
        moon.compute(obs)
        semidiameter_deg = math.degrees(float(moon.radius))
        expected_alt = -(REFRACTION_DEG + semidiameter_deg)
        actual_alt = math.degrees(float(moon.alt))
        assert abs(actual_alt - expected_alt) < 0.05, (
            f"{site['name']} {ev['type']} at {ev['time']}: topocentric center altitude "
            f"{actual_alt:.4f} deg, expected {expected_alt:.4f} deg"
        )


@pytest.mark.parametrize("site", CASES["positionSites"], ids=lambda s: s["name"])
def test_event_azimuths_match_ephem(js, site):
    for ev in js["events"][site["name"]]:
        obs = observer(site["lat"], site["lon"], iso_to_ephem(ev["time"]))
        moon = ephem.Moon()
        moon.compute(obs)
        d_az = abs(ang_diff(ev["azimuth"], math.degrees(float(moon.az))))
        assert d_az < 0.1, f"{site['name']} {ev['type']} at {ev['time']}: azimuth off by {d_az:.4f} deg"


def limb_altitude_excess(lat, lon, when):
    """Topocentric altitude of the moon's upper limb relative to the refracted
    horizon, per pyephem. Zero exactly at rise/set under our convention."""
    obs = observer(lat, lon, when)
    moon = ephem.Moon()
    moon.compute(obs)
    return math.degrees(float(moon.alt)) + REFRACTION_DEG + math.degrees(float(moon.radius))


def ephem_rise_set_events(lat, lon, start, days, step_minutes=2):
    """Enumerate rise/set events using pyephem for all astronomy, under the
    same upper-limb convention moonalign.js uses.

    Deliberately does not use obs.next_rising/next_setting: those search for
    the body's CENTER at a fixed horizon, and at high latitude -- where the
    moon can graze the horizon at a fraction of a degree per minute -- that
    ~0.8 deg convention gap moves the reported time by 15+ minutes. Sampling
    the limb-altitude function directly and bisecting sidesteps that entirely.
    """
    events = []
    step_days = step_minutes / 1440.0
    n = int(days / step_days)

    prev_t = float(start)
    prev = limb_altitude_excess(lat, lon, ephem.Date(prev_t))
    for i in range(1, n + 1):
        t = float(start) + i * step_days
        cur = limb_altitude_excess(lat, lon, ephem.Date(t))
        if prev != 0 and (prev < 0) != (cur < 0):
            lo, hi, lo_val = prev_t, t, prev
            for _ in range(40):
                mid = (lo + hi) / 2
                mid_val = limb_altitude_excess(lat, lon, ephem.Date(mid))
                if (mid_val < 0) == (lo_val < 0):
                    lo, lo_val = mid, mid_val
                else:
                    hi = mid
            events.append(("rise" if prev < 0 else "set", (lo + hi) / 2))
        prev_t, prev = t, cur
    return events


@pytest.mark.parametrize("site", CASES["positionSites"], ids=lambda s: s["name"])
def test_event_list_matches_ephem_bruteforce(js, site):
    """Independently enumerate rise/set events with pyephem over the same
    window and confirm we find the same ones -- guards against dropped or
    duplicated events, which is the real risk at high latitude where the moon
    can stay up or down for days."""
    start = iso_to_ephem(CASES["eventWindowStart"])
    ref = ephem_rise_set_events(site["lat"], site["lon"], start, CASES["eventWindowDays"])
    ours = [(e["type"], float(iso_to_ephem(e["time"]))) for e in js["events"][site["name"]]]

    assert len(ours) == len(ref), (
        f"{site['name']}: found {len(ours)} events, pyephem found {len(ref)}"
    )

    for (our_kind, our_t), (ref_kind, ref_t) in zip(
        sorted(ours, key=lambda x: x[1]), sorted(ref, key=lambda x: x[1])
    ):
        assert our_kind == ref_kind, f"{site['name']}: event type mismatch {our_kind} vs {ref_kind}"
        delta_seconds = abs(our_t - ref_t) * 86400
        assert delta_seconds < 30, (
            f"{site['name']} {our_kind}: time differs by {delta_seconds:.0f}s"
        )


@pytest.mark.parametrize("street", CASES["streets"], ids=lambda s: s["name"])
def test_reported_alignments_are_real(js, street):
    """Every event we report as aligned must, per pyephem, actually have the
    moon at that azimuth and on the horizon at that instant."""
    scan = js["scans"][street["name"]]
    for ev in scan["events"]:
        obs = observer(street["lat"], street["lon"], iso_to_ephem(ev["time"]))
        moon = ephem.Moon()
        moon.compute(obs)

        ref_az = math.degrees(float(moon.az))
        assert abs(ang_diff(ev["azimuth"], ref_az)) < 0.1, (
            f"{street['name']} at {ev['time']}: azimuth {ev['azimuth']:.4f} vs ephem {ref_az:.4f}"
        )

        ref_miss = ang_diff(ref_az, ev["targetBearing"])
        assert abs(abs(ref_miss) - abs(ev["missDeg"])) < 0.1, (
            f"{street['name']} at {ev['time']}: miss {ev['missDeg']:.4f} vs ephem-derived {ref_miss:.4f}"
        )
        assert abs(ref_miss) <= street["toleranceDeg"] + 0.1, (
            f"{street['name']} at {ev['time']}: miss {ref_miss:.4f} exceeds tolerance"
        )

        semidiameter_deg = math.degrees(float(moon.radius))
        expected_alt = -(REFRACTION_DEG + semidiameter_deg)
        assert abs(math.degrees(float(moon.alt)) - expected_alt) < 0.05, (
            f"{street['name']} at {ev['time']}: moon not on the horizon"
        )


def test_north_south_street_finds_no_moon_alignment(js):
    """A due north-south street at 36N: the sun can never align, and the moon
    -- despite a wider declination range -- should not either. Confirmed by an
    independent pyephem sweep rather than trusting our own scan."""
    street = next(s for s in CASES["streets"] if s["name"] == "ns_street_chapel_hill")
    scan = js["scans"]["ns_street_chapel_hill"]
    assert not scan["achievable"], "expected no alignments for a N-S street"
    assert scan["events"] == []

    start = iso_to_ephem(street["startDate"])
    end = ephem.Date(float(start) + street["days"])

    closest = 180.0
    for kind in ("rise", "set"):
        obs = observer(street["lat"], street["lon"], start)
        moon = ephem.Moon()
        while True:
            try:
                t = obs.next_rising(moon) if kind == "rise" else obs.next_setting(moon)
            except (ephem.AlwaysUpError, ephem.NeverUpError):
                obs.date = ephem.Date(float(obs.date) + 1)
                if float(obs.date) >= float(end):
                    break
                continue
            if float(t) >= float(end):
                break
            obs.date = t
            moon.compute(obs)
            az = math.degrees(float(moon.az))
            for target in (street["bearingDeg"], (street["bearingDeg"] + 180) % 360):
                closest = min(closest, abs(ang_diff(az, target)))
            obs.date = ephem.Date(float(t) + 1.0 / 1440)

    assert closest > street["toleranceDeg"], (
        f"pyephem found a moonrise/set within {closest:.2f} deg of a N-S street"
    )
    # Our own scan should report a comparable closest approach.
    assert abs(abs(scan["best"]["missDeg"]) - closest) < 2.0, (
        f"our best miss {scan['best']['missDeg']:.2f} vs pyephem {closest:.2f}"
    )
