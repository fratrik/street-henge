// Pure solar-position and alignment math. No DOM, no network, no imports —
// this file is loaded directly both by the browser (as an ES module) and by
// Node (tests/run_js.mjs) with zero build step.
//
// Solar position algorithm follows the NOAA Solar Calculator formulas
// (public domain), which are themselves Meeus's low-precision solar
// coordinates (~0.01° accuracy — far inside the sun's 0.53° apparent
// diameter, which is the precision that actually matters here).
//
// Longitude convention throughout: degrees, positive = East (standard
// GPS/Leaflet/OSM convention). Azimuth: degrees clockwise from true North.

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

// Sunrise/sunset altitude thresholds, both measured as the geometric
// (unrefracted) center-of-sun altitude at which the *apparent* sun is at
// the given position, accounting for atmospheric refraction (~0.567° at
// the horizon) and the sun's angular semidiameter (~0.266°):
//   - upper limb touches horizon, refracted: -(0.567 + 0.266) = -0.833°
//   - full disk resting on horizon (center at one semidiameter above
//     the refracted horizon): -(0.567 - 0.266) = -0.301°
export const ALT_STANDARD = -0.833; // conventional sunrise/sunset
export const ALT_FULL_DISK = -0.301; // "Manhattanhenge" convention

const OBLIQUITY_MAX = 23.436; // Earth's axial tilt, degrees — max |declination|

function julianDay(dateUTC) {
  return dateUTC.getTime() / 86400000 + 2440587.5;
}

function julianCentury(jd) {
  return (jd - 2451545.0) / 36525.0;
}

function geomMeanLongSun(t) {
  let L0 = 280.46646 + t * (36000.76983 + t * 0.0003032);
  L0 = L0 % 360;
  if (L0 < 0) L0 += 360;
  return L0; // degrees
}

function geomMeanAnomalySun(t) {
  return 357.52911 + t * (35999.05029 - 0.0001537 * t); // degrees
}

function eccentricityEarthOrbit(t) {
  return 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
}

function sunEqOfCenter(t) {
  const m = geomMeanAnomalySun(t) * DEG;
  const sinm = Math.sin(m);
  const sin2m = Math.sin(2 * m);
  const sin3m = Math.sin(3 * m);
  return (
    sinm * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    sin2m * (0.019993 - 0.000101 * t) +
    sin3m * 0.000289
  ); // degrees
}

function sunApparentLong(t) {
  const trueLong = geomMeanLongSun(t) + sunEqOfCenter(t);
  const omega = 125.04 - 1934.136 * t;
  return trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG); // degrees
}

function meanObliquityOfEcliptic(t) {
  const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813));
  return 23 + (26 + seconds / 60) / 60; // degrees
}

function obliquityCorrection(t) {
  const e0 = meanObliquityOfEcliptic(t);
  const omega = 125.04 - 1934.136 * t;
  return e0 + 0.00256 * Math.cos(omega * DEG); // degrees
}

function sunDeclination(t) {
  const eps = obliquityCorrection(t) * DEG;
  const lambda = sunApparentLong(t) * DEG;
  return Math.asin(Math.sin(eps) * Math.sin(lambda)) * RAD; // degrees
}

// Equation of time, in minutes (apparent solar time minus mean solar time).
function equationOfTime(t) {
  const epsilon = obliquityCorrection(t) * DEG;
  const l0 = geomMeanLongSun(t) * DEG;
  const e = eccentricityEarthOrbit(t);
  const m = geomMeanAnomalySun(t) * DEG;

  const y = Math.tan(epsilon / 2) ** 2;

  const sin2l0 = Math.sin(2 * l0);
  const sinm = Math.sin(m);
  const cos2l0 = Math.cos(2 * l0);
  const sin4l0 = Math.sin(4 * l0);
  const sin2m = Math.sin(2 * m);

  const Etime =
    y * sin2l0 -
    2 * e * sinm +
    4 * e * y * sinm * cos2l0 -
    0.5 * y * y * sin4l0 -
    1.25 * e * e * sin2m;

  return Etime * RAD * 4; // minutes
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Solar altitude and azimuth at an instant, for an observer at (lat, lon).
 * @returns {{altitude: number, azimuth: number}} degrees; azimuth clockwise from North.
 */
export function solarPosition(dateUTC, lat, lon) {
  const jd = julianDay(dateUTC);
  const t = julianCentury(jd);
  const dec = sunDeclination(t) * DEG;
  const eqTime = equationOfTime(t);

  const utcMinutes =
    dateUTC.getUTCHours() * 60 +
    dateUTC.getUTCMinutes() +
    dateUTC.getUTCSeconds() / 60;

  let trueSolarTime = (utcMinutes + eqTime + 4 * lon) % 1440;
  if (trueSolarTime < 0) trueSolarTime += 1440;

  let hourAngle = trueSolarTime / 4 - 180; // degrees; negative = morning
  const haRad = hourAngle * DEG;
  const latRad = lat * DEG;

  const sinAlt = Math.sin(latRad) * Math.sin(dec) + Math.cos(latRad) * Math.cos(dec) * Math.cos(haRad);
  const altitude = Math.asin(clamp(sinAlt, -1, 1)) * RAD;

  const cosAz =
    (Math.sin(dec) - Math.sin(latRad) * sinAlt) / (Math.cos(latRad) * Math.cos(Math.asin(clamp(sinAlt, -1, 1))));
  let azimuth = Math.acos(clamp(cosAz, -1, 1)) * RAD;
  if (hourAngle > 0) azimuth = 360 - azimuth;

  return { altitude, azimuth };
}

/**
 * Signed angular difference a - b, wrapped to (-180, 180].
 */
export function angDiff(a, b) {
  let d = (a - b) % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return d;
}

// Declination + equation of time change slowly enough over a day that a
// single evaluation near local noon is sufficient for minute-level accuracy
// in the event time (this is the same approach NOAA's own calculator uses).
function dayContext(dateUTC, lon) {
  const noonUTC = new Date(Date.UTC(dateUTC.getUTCFullYear(), dateUTC.getUTCMonth(), dateUTC.getUTCDate(), 12, 0, 0));
  // Refine once using the longitude-adjusted approximate solar noon.
  const jd0 = julianDay(noonUTC);
  const t0 = julianCentury(jd0);
  const eqTime0 = equationOfTime(t0);
  const solNoonMinutes = 720 - 4 * lon - eqTime0;
  const solNoonUTC = new Date(
    Date.UTC(dateUTC.getUTCFullYear(), dateUTC.getUTCMonth(), dateUTC.getUTCDate(), 0, 0, 0) + solNoonMinutes * 60000
  );
  const jd = julianDay(solNoonUTC);
  const t = julianCentury(jd);
  return { t, dec: sunDeclination(t), eqTime: equationOfTime(t), solNoonMinutes };
}

/**
 * The UTC instant of sunrise or sunset (by the given altitude threshold) on
 * the calendar day (UTC) containing dateUTC, at (lat, lon). Returns null if
 * the sun never crosses that altitude that day (polar day/night).
 * @param {'rise'|'set'} which
 */
export function findEvent(dateUTC, lat, lon, targetAltitudeDeg, which) {
  const { dec, eqTime, solNoonMinutes } = dayContext(dateUTC, lon);
  const latRad = lat * DEG;
  const decRad = dec * DEG;
  const altRad = targetAltitudeDeg * DEG;

  const haArg =
    (Math.sin(altRad) - Math.sin(latRad) * Math.sin(decRad)) / (Math.cos(latRad) * Math.cos(decRad));
  if (haArg < -1 || haArg > 1) return null; // sun never reaches this altitude today

  const ha = Math.acos(haArg) * RAD; // degrees, magnitude
  const offsetMinutes = 4 * ha;
  const eventMinutes = which === 'rise' ? solNoonMinutes - offsetMinutes : solNoonMinutes + offsetMinutes;

  const dayStart = Date.UTC(dateUTC.getUTCFullYear(), dateUTC.getUTCMonth(), dateUTC.getUTCDate(), 0, 0, 0);
  return new Date(dayStart + eventMinutes * 60000);
}

/**
 * The bounds of azimuth reachable by sunrise/sunset (at the given altitude
 * threshold) over a year, at latitude lat — evaluated at the solstices,
 * which bound the achievable range since azimuth varies monotonically with
 * declination. Returns null bounds for an event that never occurs at either
 * solstice (deep polar latitudes).
 */
export function achievableArc(lat, altitudeDeg) {
  const azAt = (dec, which) => {
    const latRad = lat * DEG;
    const decRad = dec * DEG;
    const altRad = altitudeDeg * DEG;
    const haArg =
      (Math.sin(altRad) - Math.sin(latRad) * Math.sin(decRad)) / (Math.cos(latRad) * Math.cos(decRad));
    if (haArg < -1 || haArg > 1) return null;
    const ha = Math.acos(haArg) * RAD;
    const hourAngle = which === 'rise' ? -ha : ha;
    const sinAlt = Math.sin(altRad);
    const cosAz = (Math.sin(decRad) - Math.sin(latRad) * sinAlt) / (Math.cos(latRad) * Math.cos(altRad));
    let az = Math.acos(clamp(cosAz, -1, 1)) * RAD;
    if (hourAngle > 0) az = 360 - az;
    return az;
  };

  const riseSummer = azAt(OBLIQUITY_MAX, 'rise');
  const riseWinter = azAt(-OBLIQUITY_MAX, 'rise');
  const setSummer = azAt(OBLIQUITY_MAX, 'set');
  const setWinter = azAt(-OBLIQUITY_MAX, 'set');

  const bound = (a, b) => (a === null || b === null ? null : { min: Math.min(a, b), max: Math.max(a, b) });

  return {
    rise: bound(riseSummer, riseWinter),
    set: bound(setSummer, setWinter),
  };
}

function addDays(dateUTC, n) {
  return new Date(Date.UTC(dateUTC.getUTCFullYear(), dateUTC.getUTCMonth(), dateUTC.getUTCDate() + n, 12, 0, 0));
}

// Scan one (event, targetBearing) case over `days` days starting at
// startDate. Finds each day where the event's azimuth crosses targetBearing:
// normally two a year, one with sunrise/sunset moving north along the horizon
// and one with it moving back south. The first is also reported as the case's
// own date. Crossings already past at startDate are skipped. Falls back to the closest day (min |diff|) if it never
// crosses.
function scanCase(lat, lon, targetBearing, altitude, which, startDate, days) {
  const series = []; // { dayIndex, date, diff } for valid days only

  for (let i = 0; i < days; i++) {
    const day = addDays(startDate, i);
    const eventTime = findEvent(day, lat, lon, altitude, which);
    if (eventTime === null) continue;
    const { azimuth } = solarPosition(eventTime, lat, lon);
    series.push({ dayIndex: i, date: eventTime, diff: angDiff(azimuth, targetBearing) });
  }

  if (series.length === 0) {
    return { achievable: false, noSunEvent: true, date: null, missDegrees: null };
  }

  const crossings = []; // { date, missDegrees, turning }, in date order
  for (let k = 0; k < series.length - 1; k++) {
    const a = series[k];
    const b = series[k + 1];
    // Only treat this as a crossing if the two samples are adjacent
    // calendar days (otherwise a gap from polar day/night could produce a
    // spurious sign change) and the sign actually flips.
    // A true crossing of diff=0 changes sign while moving only a couple of
    // degrees day-to-day. Require that explicitly — otherwise a diff series
    // hovering near the +180/-180 seam (the target's antipode) also flips
    // sign in angDiff's wrapped representation without ever crossing zero.
    if (
      b.dayIndex - a.dayIndex === 1 &&
      Math.sign(a.diff) !== Math.sign(b.diff) &&
      a.diff !== b.diff &&
      Math.abs(a.diff - b.diff) < 20
    ) {
      // Report whichever of the two bracketing days is the closer match,
      // using that day's real event time — not a timestamp blended across
      // the ~24h gap between them, which would land hours off the actual
      // sunrise/sunset time.
      const closer = Math.abs(a.diff) <= Math.abs(b.diff) ? a : b;
      // A sample landing exactly on the bearing flips sign on both sides.
      if (crossings.at(-1)?.date === closer.date) continue;
      // Azimuth rising day by day: clockwise. Pairs the same crossing across
      // the two altitude conventions, whose dates differ by a few days.
      const turning = b.diff > a.diff ? 'clockwise' : 'counterclockwise';
      crossings.push({ date: closer.date, missDegrees: Math.abs(closer.diff), turning });
    }
  }
  if (crossings.length > 0) {
    const upcoming = crossings.filter((c) => c.date >= startDate);
    const kept = upcoming.length > 0 ? upcoming : crossings;
    return { achievable: true, date: kept[0].date, missDegrees: kept[0].missDegrees, crossings: kept };
  }

  let closest = series[0];
  for (const s of series) if (Math.abs(s.diff) < Math.abs(closest.diff)) closest = s;
  return { achievable: false, noSunEvent: false, date: closest.date, missDegrees: Math.abs(closest.diff) };
}

/**
 * Scan the next `days` days for all four alignment cases: {rise, set} x
 * {bearing, bearing + 180}. Runs once per altitude convention (standard and
 * full-disk) and returns both.
 */
export function scanAlignments({ lat, lon, bearing, startDate, days = 366 }) {
  const bearingOpp = (bearing + 180) % 360;

  const runConvention = (altitude) => ({
    sunriseNear: scanCase(lat, lon, bearing, altitude, 'rise', startDate, days),
    sunriseFar: scanCase(lat, lon, bearingOpp, altitude, 'rise', startDate, days),
    sunsetNear: scanCase(lat, lon, bearing, altitude, 'set', startDate, days),
    sunsetFar: scanCase(lat, lon, bearingOpp, altitude, 'set', startDate, days),
  });

  return {
    standard: runConvention(ALT_STANDARD),
    fullDisk: runConvention(ALT_FULL_DISK),
  };
}
