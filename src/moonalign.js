// Moon position, rise/set, illumination, and street-alignment scanning.
// Pure math -- no DOM, no network -- so it loads unchanged in the browser
// and under Node (tests/run_moon_js.mjs).
//
// Lunar theory is Meeus, "Astronomical Algorithms" 2nd ed., chapter 47
// (the truncated ELP-2000/82 series: 60 periodic terms for longitude and
// distance, 60 for latitude). Accuracy ~10" in longitude, well inside the
// ~0.1 degree we need. Validated against pyephem in tests/test_moon.py.
//
// WHY THE MOON IS A DIFFERENT PROBLEM FROM THE SUN:
// The sun's rise azimuth drifts only ~0.3 deg/day, so for any street inside
// the achievable arc there is always a day where it lands essentially exactly
// on the bearing. The moon's rise azimuth jumps ~5-12 deg between consecutive
// moonrises, so it usually steps straight over the street's bearing without
// ever landing on it. Alignment is therefore modeled as "events falling
// within a tolerance", not "the day of the zero crossing" -- see
// scanMoonAlignments.

import { angDiff, solarPosition } from './sunalign.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const EARTH_RADIUS_KM = 6378.14;

// Meeus 47.A -- periodic terms for longitude (Sigma l, 1e-6 deg) and
// distance (Sigma r, 1e-3 km). Columns: D, M, M', F, l, r.
const TERMS_LR = [
  [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111],
  [2, 0, 0, 0, 658314, -2955968], [0, 0, 2, 0, 213618, -569925],
  [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138],
  [2, 0, 1, 0, 53322, -170733], [2, -1, 0, 0, 45758, -204586],
  [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321],
  [0, 0, 1, 2, -12528, 0], [0, 0, 1, -2, 10980, 79661],
  [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208],
  [2, 1, 0, 0, -6766, 30824], [1, 0, -1, 0, -5163, -8379],
  [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650],
  [2, 0, -3, 0, 3665, 14403], [0, 1, -2, 0, -2689, -7003],
  [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322], [2, -2, 0, 0, 2236, -9884],
  [0, 1, 2, 0, -2120, 5751], [0, 2, 0, 0, -2069, 0],
  [2, -2, -1, 0, 2048, -4950], [2, 0, 1, -2, -1773, 4130],
  [2, 0, 0, 2, -1595, 0], [4, -1, -1, 0, 1215, -3958],
  [0, 0, 2, 2, -1110, 0], [3, 0, -1, 0, -892, 3258],
  [2, 1, 1, 0, -810, 2616], [4, -1, -2, 0, 759, -1897],
  [0, 2, -1, 0, -713, -2117], [2, 2, -1, 0, -700, 2354],
  [2, 1, -2, 0, 691, 0], [2, -1, 0, -2, 596, 0],
  [4, 0, 1, 0, 549, -1423], [0, 0, 4, 0, 537, -1117],
  [4, -1, 0, 0, 520, -1571], [1, 0, -2, 0, -487, -1739],
  [2, 1, 0, -2, -399, 0], [0, 0, 2, -2, -381, -4421],
  [1, 1, 1, 0, 351, 0], [3, 0, -2, 0, -340, 0],
  [4, 0, -3, 0, 330, 0], [2, -1, 2, 0, 327, 0],
  [0, 2, 1, 0, -323, 1165], [1, 1, -1, 0, 299, 0],
  [2, 0, 3, 0, 294, 0], [2, 0, -1, -2, 0, 8752],
];

// Meeus 47.B -- periodic terms for latitude (Sigma b, 1e-6 deg).
// Columns: D, M, M', F, b.
const TERMS_B = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693],
  [2, 0, 0, -1, 173237], [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271],
  [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198], [2, 0, 1, -1, 9266],
  [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463],
  [2, -1, 0, 1, 2211], [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870],
  [4, 0, -1, -1, 1828], [0, 1, 0, 1, -1794], [0, 0, 0, 3, -1749],
  [0, 1, -1, 1, -1565], [1, 0, 0, 1, -1491], [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410], [0, 1, 0, -1, -1344], [1, 0, 0, -1, -1335],
  [0, 0, 3, 1, 1107], [4, 0, 0, -1, 1021], [4, 0, -1, 1, 833],
  [0, 0, 1, -3, 777], [4, 0, -2, 1, 671], [2, 0, 0, -3, 607],
  [2, 0, 2, -1, 596], [2, -1, 1, -1, 491], [2, 0, -2, 1, -451],
  [0, 0, 3, -1, 439], [2, 0, 2, 1, 422], [2, 0, -3, -1, 421],
  [2, 1, -1, 1, -366], [2, 1, 0, 1, -351], [4, 0, 0, 1, 331],
  [2, -1, 1, 1, 315], [2, -2, 0, -1, 302], [0, 0, 1, 3, -283],
  [2, 1, 1, -1, -229], [1, 1, 0, -1, 223], [1, 1, 0, 1, 223],
  [0, 1, -2, -1, -220], [2, 1, -1, -1, -220], [1, 0, 1, 1, -185],
  [2, -1, -2, -1, 181], [0, 1, 2, 1, -177], [4, 0, -2, -1, 176],
  [4, -1, -1, -1, 166], [1, 0, 1, -1, -164], [4, 0, 1, -1, 132],
  [1, 0, -1, -1, -119], [4, -1, 0, -1, 115], [2, -2, 0, 1, 107],
];

function normalizeDeg(x) {
  const r = x % 360;
  return r < 0 ? r + 360 : r;
}

export function julianDay(dateUTC) {
  return dateUTC.getTime() / 86400000 + 2440587.5;
}

function julianCentury(jd) {
  return (jd - 2451545.0) / 36525.0;
}

// Meeus 22 (low precision): nutation in longitude and obliquity, degrees.
function nutation(T) {
  const omega = (125.04452 - 1934.136261 * T) * DEG;
  const Ls = (280.4665 + 36000.7698 * T) * DEG;
  const Lm = (218.3165 + 481267.8813 * T) * DEG;
  const dPsiArcsec =
    -17.2 * Math.sin(omega) - 1.32 * Math.sin(2 * Ls) - 0.23 * Math.sin(2 * Lm) + 0.21 * Math.sin(2 * omega);
  const dEpsArcsec =
    9.2 * Math.cos(omega) + 0.57 * Math.cos(2 * Ls) + 0.1 * Math.cos(2 * Lm) - 0.09 * Math.cos(2 * omega);
  return { dPsi: dPsiArcsec / 3600, dEps: dEpsArcsec / 3600 };
}

// Meeus 22.2: mean obliquity of the ecliptic, degrees.
function meanObliquity(T) {
  const seconds = 21.448 - T * (46.815 + T * (0.00059 - T * 0.001813));
  return 23 + (26 + seconds / 60) / 60;
}

/**
 * Geocentric apparent ecliptic coordinates of the moon (Meeus 47).
 * @returns {{lambda: number, beta: number, distanceKm: number}} degrees, km
 */
export function moonEclipticPosition(T) {
  const Lp = normalizeDeg(
    218.3164477 + 481267.88123421 * T - 0.0015786 * T * T + (T ** 3) / 538841 - (T ** 4) / 65194000
  );
  const D = normalizeDeg(
    297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + (T ** 3) / 545868 - (T ** 4) / 113065000
  );
  const M = normalizeDeg(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T + (T ** 3) / 24490000);
  const Mp = normalizeDeg(
    134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + (T ** 3) / 69699 - (T ** 4) / 14712000
  );
  const F = normalizeDeg(
    93.272095 + 483202.0175233 * T - 0.0036539 * T * T - (T ** 3) / 3526000 + (T ** 4) / 863310000
  );

  const A1 = normalizeDeg(119.75 + 131.849 * T);
  const A2 = normalizeDeg(53.09 + 479264.29 * T);
  const A3 = normalizeDeg(313.45 + 481266.484 * T);
  // Eccentricity correction: terms involving the sun's anomaly M are scaled
  // by E^|M| to account for the slow decrease of Earth's orbital eccentricity.
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;

  let sumL = 0;
  let sumR = 0;
  for (const [d, m, mp, f, cl, cr] of TERMS_LR) {
    const arg = (d * D + m * M + mp * Mp + f * F) * DEG;
    const eScale = m === 0 ? 1 : Math.abs(m) === 1 ? E : E * E;
    sumL += cl * eScale * Math.sin(arg);
    sumR += cr * eScale * Math.cos(arg);
  }

  let sumB = 0;
  for (const [d, m, mp, f, cb] of TERMS_B) {
    const arg = (d * D + m * M + mp * Mp + f * F) * DEG;
    const eScale = m === 0 ? 1 : Math.abs(m) === 1 ? E : E * E;
    sumB += cb * eScale * Math.sin(arg);
  }

  // Additive corrections from Venus (A1), Jupiter (A2), and Earth flattening.
  sumL += 3958 * Math.sin(A1 * DEG) + 1962 * Math.sin((Lp - F) * DEG) + 318 * Math.sin(A2 * DEG);
  sumB +=
    -2235 * Math.sin(Lp * DEG) +
    382 * Math.sin(A3 * DEG) +
    175 * Math.sin((A1 - F) * DEG) +
    175 * Math.sin((A1 + F) * DEG) +
    127 * Math.sin((Lp - Mp) * DEG) -
    115 * Math.sin((Lp + Mp) * DEG);

  const { dPsi } = nutation(T);
  return {
    lambda: normalizeDeg(Lp + sumL / 1e6 + dPsi), // apparent longitude
    beta: sumB / 1e6,
    distanceKm: 385000.56 + sumR / 1000,
  };
}

/** Greenwich mean sidereal time in degrees (Meeus 12.4). */
function gmstDeg(jd) {
  const T = julianCentury(jd);
  return normalizeDeg(
    280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - (T ** 3) / 38710000
  );
}

/**
 * Geocentric equatorial + local horizontal coordinates of the moon.
 *
 * Azimuth is unaffected by topocentric parallax (parallax displaces a body
 * along its vertical circle, changing only altitude), so the geocentric
 * azimuth returned here is the one an observer actually sees -- which is
 * exactly what street alignment depends on. Altitude is geocentric; the
 * rise/set threshold in moonRiseSetAltitude() absorbs the parallax offset.
 *
 * @returns {{altitude, azimuth, ra, dec, distanceKm, parallaxDeg}} degrees/km
 */
export function moonPosition(dateUTC, lat, lon) {
  const jd = julianDay(dateUTC);
  const T = julianCentury(jd);
  const { lambda, beta, distanceKm } = moonEclipticPosition(T);
  const { dEps } = nutation(T);
  const eps = (meanObliquity(T) + dEps) * DEG;

  const lam = lambda * DEG;
  const bet = beta * DEG;
  const ra = Math.atan2(Math.sin(lam) * Math.cos(eps) - Math.tan(bet) * Math.sin(eps), Math.cos(lam));
  const dec = Math.asin(Math.sin(bet) * Math.cos(eps) + Math.cos(bet) * Math.sin(eps) * Math.sin(lam));

  const H = (gmstDeg(jd) + lon - ra * RAD) * DEG; // local hour angle
  const latRad = lat * DEG;

  const altitude =
    Math.asin(Math.sin(latRad) * Math.sin(dec) + Math.cos(latRad) * Math.cos(dec) * Math.cos(H)) * RAD;
  const azimuth = normalizeDeg(
    Math.atan2(
      -Math.cos(dec) * Math.sin(H),
      Math.cos(latRad) * Math.sin(dec) - Math.sin(latRad) * Math.cos(dec) * Math.cos(H)
    ) * RAD
  );

  return {
    altitude,
    azimuth,
    ra: normalizeDeg(ra * RAD),
    dec: dec * RAD,
    distanceKm,
    parallaxDeg: Math.asin(EARTH_RADIUS_KM / distanceKm) * RAD,
  };
}

/**
 * Geocentric altitude of the moon's center at rise/set, in degrees.
 * Meeus 15.1: h0 = 0.7275*pi - 0.5667 deg, where pi is the equatorial
 * horizontal parallax. The 0.7275*pi term converts geocentric to topocentric
 * and allows for the moon's semidiameter (upper limb); 0.5667 deg is standard
 * atmospheric refraction at the horizon. Unlike the sun's (negative)
 * threshold, this is slightly POSITIVE (~+0.125 deg) because lunar parallax
 * outweighs refraction plus semidiameter.
 */
export function moonRiseSetAltitude(distanceKm) {
  const parallaxDeg = Math.asin(EARTH_RADIUS_KM / distanceKm) * RAD;
  return 0.7275 * parallaxDeg - 0.5667;
}

// Sun's apparent geocentric ecliptic longitude (deg) and radius vector (km),
// low precision (Meeus 25) -- ample for computing the moon's phase.
function sunEclipticLongitudeAndRadius(T) {
  const L0 = normalizeDeg(280.46646 + 36000.76983 * T + 0.0003032 * T * T);
  const M = normalizeDeg(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
  const e = 0.016708634 - 0.000042037 * T - 0.0000001267 * T * T;
  const Mr = M * DEG;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mr) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * Mr) +
    0.000289 * Math.sin(3 * Mr);
  const trueAnomaly = (M + C) * DEG;
  const R = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos(trueAnomaly)); // AU
  return { lambda: normalizeDeg(L0 + C), radiusKm: R * 149597870.7 };
}

function phaseName(fraction, waxing) {
  if (fraction < 0.02) return 'new moon';
  if (fraction > 0.98) return 'full moon';
  if (fraction < 0.45) return waxing ? 'waxing crescent' : 'waning crescent';
  if (fraction < 0.55) return waxing ? 'first quarter' : 'last quarter';
  return waxing ? 'waxing gibbous' : 'waning gibbous';
}

/**
 * Illuminated fraction of the moon's disk and its phase (Meeus 48).
 * @returns {{fraction, phaseAngleDeg, waxing, name}}
 */
export function moonIllumination(dateUTC) {
  const T = julianCentury(julianDay(dateUTC));
  const moon = moonEclipticPosition(T);
  const sun = sunEclipticLongitudeAndRadius(T);

  // Geocentric elongation of the moon from the sun.
  const psi = Math.acos(Math.cos(moon.beta * DEG) * Math.cos((moon.lambda - sun.lambda) * DEG));
  // Phase angle: the sun-moon-earth angle.
  const i = Math.atan2(sun.radiusKm * Math.sin(psi), moon.distanceKm - sun.radiusKm * Math.cos(psi));
  const fraction = (1 + Math.cos(i)) / 2;
  const waxing = normalizeDeg(moon.lambda - sun.lambda) < 180;

  return { fraction, phaseAngleDeg: i * RAD, waxing, name: phaseName(fraction, waxing) };
}

const SAMPLE_MINUTES = 30; // moon altitude moves <8 deg per 30 min, so no crossing is missed
const BISECTION_ITERATIONS = 22; // 30 min / 2^22 -> sub-millisecond

function altitudeAboveHorizon(dateUTC, lat, lon) {
  const { altitude, distanceKm, azimuth } = moonPosition(dateUTC, lat, lon);
  return { delta: altitude - moonRiseSetAltitude(distanceKm), azimuth };
}

/**
 * Moon rise/set events within the UTC day starting at dayStartUTC.
 * The moon rises ~50 min later each day, so a given calendar day can contain
 * two rises, one, or none -- callers must not assume one of each.
 * @returns {Array<{type: 'rise'|'set', time: Date, azimuth: number}>}
 */
export function findMoonEvents(dayStartUTC, lat, lon) {
  const events = [];
  const startMs = dayStartUTC.getTime();
  const stepMs = SAMPLE_MINUTES * 60000;
  const steps = Math.round(1440 / SAMPLE_MINUTES);

  let prev = altitudeAboveHorizon(new Date(startMs), lat, lon).delta;
  for (let i = 1; i <= steps; i++) {
    const t = startMs + i * stepMs;
    const cur = altitudeAboveHorizon(new Date(t), lat, lon).delta;

    if (prev !== 0 && Math.sign(prev) !== Math.sign(cur)) {
      let lo = t - stepMs;
      let hi = t;
      let loVal = prev;
      for (let k = 0; k < BISECTION_ITERATIONS; k++) {
        const mid = (lo + hi) / 2;
        const midVal = altitudeAboveHorizon(new Date(mid), lat, lon).delta;
        if (Math.sign(midVal) === Math.sign(loVal)) {
          lo = mid;
          loVal = midVal;
        } else {
          hi = mid;
        }
      }
      const time = new Date((lo + hi) / 2);
      if (time.getTime() >= startMs && time.getTime() < startMs + 86400000) {
        events.push({
          type: prev < 0 ? 'rise' : 'set',
          time,
          azimuth: altitudeAboveHorizon(time, lat, lon).azimuth,
        });
      }
    }
    prev = cur;
  }
  return events;
}

function visibilityFor(sunAltitudeDeg) {
  if (sunAltitudeDeg > -0.833) return 'daylight';
  if (sunAltitudeDeg > -6) return 'civil twilight';
  if (sunAltitudeDeg > -12) return 'nautical twilight';
  if (sunAltitudeDeg > -18) return 'astronomical twilight';
  return 'night';
}

// How good a spectacle an aligned moonrise/moonset is: tight alignment, a
// bright (near-full) moon, and a dark enough sky to actually see it.
function qualityScore(missDeg, toleranceDeg, fraction, sunAltitudeDeg) {
  const alignment = Math.max(0, 1 - Math.abs(missDeg) / toleranceDeg);
  const darkness =
    sunAltitudeDeg > -0.833 ? 0 : sunAltitudeDeg > -6 ? 0.6 : sunAltitudeDeg > -12 ? 0.85 : 1;
  return 0.45 * alignment + 0.3 * fraction + 0.25 * darkness;
}

/**
 * Scan for moonrises/moonsets aligned with a street.
 *
 * Unlike the sun, the moon steps 5-12 deg in rise azimuth between consecutive
 * nights, so it typically steps over a given bearing rather than landing on
 * it. Alignment is therefore "within toleranceDeg", and we return every
 * qualifying event plus the closest approach in the window regardless of
 * tolerance.
 *
 * A street ~20 m wide seen down an 800 m run subtends about 1.4 deg, so the
 * 1.0 deg default is roughly "the moon sits visibly within the street canyon".
 *
 * @returns {{events, best, achievable, achievableArc, eventsScanned}}
 */
export function scanMoonAlignments({ lat, lon, bearing, startDate, days = 366, toleranceDeg = 1.0 }) {
  const bearingOpp = normalizeDeg(bearing + 180);
  const dayStart = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate());

  const matches = [];
  let best = null;
  let eventsScanned = 0;
  const arc = { rise: { min: Infinity, max: -Infinity }, set: { min: Infinity, max: -Infinity } };

  for (let i = 0; i < days; i++) {
    for (const ev of findMoonEvents(new Date(dayStart + i * 86400000), lat, lon)) {
      eventsScanned++;

      const span = arc[ev.type];
      span.min = Math.min(span.min, ev.azimuth);
      span.max = Math.max(span.max, ev.azimuth);

      // An event can only plausibly line up with one end of the street; take
      // whichever direction it is closer to.
      const missNear = angDiff(ev.azimuth, bearing);
      const missFar = angDiff(ev.azimuth, bearingOpp);
      const towardNear = Math.abs(missNear) <= Math.abs(missFar);
      const missDeg = towardNear ? missNear : missFar;

      const record = {
        type: ev.type,
        time: ev.time,
        azimuth: ev.azimuth,
        direction: towardNear ? 'near' : 'far',
        targetBearing: towardNear ? bearing : bearingOpp,
        missDeg,
      };

      if (!best || Math.abs(missDeg) < Math.abs(best.missDeg)) best = record;
      if (Math.abs(missDeg) <= toleranceDeg) matches.push(record);
    }
  }

  const decorate = (record) => {
    if (!record) return null;
    const illumination = moonIllumination(record.time);
    const sunAltitudeDeg = solarPosition(record.time, lat, lon).altitude;
    return {
      ...record,
      illuminatedFraction: illumination.fraction,
      phaseName: illumination.name,
      waxing: illumination.waxing,
      sunAltitudeDeg,
      visibility: visibilityFor(sunAltitudeDeg),
      quality: qualityScore(record.missDeg, toleranceDeg, illumination.fraction, sunAltitudeDeg),
    };
  };

  const events = matches.map(decorate).sort((a, b) => a.time - b.time);

  return {
    events,
    best: decorate(best),
    achievable: events.length > 0,
    achievableArc: {
      rise: Number.isFinite(arc.rise.min) ? arc.rise : null,
      set: Number.isFinite(arc.set.min) ? arc.set : null,
    },
    eventsScanned,
    toleranceDeg,
  };
}
