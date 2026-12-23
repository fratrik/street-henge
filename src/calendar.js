// "Add to Google Calendar" links for alignment events.
//
// Google's template URL has no structured latitude/longitude field -- the
// `location` parameter is free text that Google geocodes server-side. Passing
// a place NAME ("Franklin Street, Chapel Hill") geocodes to a street centroid,
// which for a 2 km street can be most of a kilometre from where you actually
// need to stand. Passing decimal coordinates instead pins the exact spot, so
// that is what we send; the human-readable name goes in the title and details,
// where it cannot degrade the pin.
//
// (The iCalendar format does have a real structured GEO property, so an .ics
// export would be strictly better on that axis -- but Google Calendar ignores
// GEO on import and uses LOCATION anyway, so it would not help here.)

const GCAL_BASE = 'https://calendar.google.com/calendar/render';

// Alignment is fleeting -- the sun's azimuth moves a few tenths of a degree
// per minute near the horizon -- but you want to be standing there early.
const MINUTES_BEFORE = 10;
const MINUTES_AFTER = 10;

const COMPASS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

/** Nearest 16-point compass abbreviation for a bearing in degrees. */
export function compassPoint(bearingDeg) {
  const idx = Math.round((((bearingDeg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[idx];
}

/** Google's template format: YYYYMMDDTHHMMSSZ (UTC, no punctuation). */
function formatUTCStamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function offsetMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

/**
 * Where to stand. Looking down a given bearing means standing at the opposite
 * end of the run, so the whole street lies between you and the horizon.
 */
export function observerPointFor(run, targetBearingDeg) {
  const first = run.polyline[0];
  const last = run.polyline[run.polyline.length - 1];
  // run.bearingDeg points from polyline[0] toward the last node, so looking
  // ALONG it means standing at the first node; looking back means the last.
  const wrappedDiff = ((targetBearingDeg - run.bearingDeg + 540) % 360) - 180;
  return Math.abs(wrappedDiff) < 90 ? first : last;
}

export function googleCalendarUrl({ title, at, details, lat, lon }) {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${formatUTCStamp(offsetMinutes(at, -MINUTES_BEFORE))}/${formatUTCStamp(offsetMinutes(at, MINUTES_AFTER))}`,
    details,
    // Decimal degrees, which Google geocodes to this exact point.
    location: `${lat.toFixed(6)},${lon.toFixed(6)}`,
  });
  return `${GCAL_BASE}?${params.toString()}`;
}

function mapsLink(lat, lon) {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lon.toFixed(6)}`;
}

const CAVEAT =
  'Computed for a flat, unobstructed horizon. Buildings, trees or hills along the ' +
  'street will delay the sun/moon appearing, or hide it entirely.';

/** Calendar link for a sunrise/sunset alignment. */
export function sunEventUrl({ run, streetName, at, bearing, localTimeText, convention }) {
  const spot = observerPointFor(run, bearing);
  const name = streetName || 'your selected street';
  const event = convention === 'rise' ? 'Sunrise' : 'Sunset';

  return googleCalendarUrl({
    title: `${event} aligns with ${name}`,
    at,
    lat: spot.lat,
    lon: spot.lon,
    details:
      `${event} lines up down ${name}.\n\n` +
      `Look toward ${bearing.toFixed(0)}° (${compassPoint(bearing)}).\n` +
      `Local time: ${localTimeText}.\n\n` +
      `${CAVEAT}\n\n` +
      `Stand here: ${mapsLink(spot.lat, spot.lon)}`,
  });
}

/** Calendar link for a moonrise/moonset alignment. */
export function moonEventUrl({ run, streetName, event, localTimeText }) {
  const spot = observerPointFor(run, event.targetBearing);
  const name = streetName || 'your selected street';
  const label = event.type === 'rise' ? 'Moonrise' : 'Moonset';
  const pct = Math.round(event.illuminatedFraction * 100);

  return googleCalendarUrl({
    title: `${label} aligns with ${name} (${pct}% ${event.phaseName})`,
    at: event.time,
    lat: spot.lat,
    lon: spot.lon,
    details:
      `${label} lines up down ${name}.\n\n` +
      `Look toward ${event.targetBearing.toFixed(0)}° (${compassPoint(event.targetBearing)}).\n` +
      `Local time: ${localTimeText}.\n` +
      `Moon: ${pct}% illuminated, ${event.phaseName}.\n` +
      `Sky: ${event.visibility}.\n` +
      `Off the street bearing by ${Math.abs(event.missDeg).toFixed(2)}°.\n\n` +
      `${CAVEAT}\n\n` +
      `Stand here: ${mapsLink(spot.lat, spot.lon)}`,
  });
}
