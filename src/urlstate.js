// The current selection, as it appears in the page's query string:
//
//   ?at=35.9134,-79.0548&z=15        a clicked street (looked up again on open)
//   ?p1=35.913,-79.055&p2=35.914,-79.052   two manually placed points
//
// Only the inputs are stored, never the dates, so a link always shows the next
// 12 months from the day it is opened. No DOM dependency; everything here
// takes and returns plain strings and objects.

// Web Mercator, and so the map, stops at this latitude.
const MAX_LAT = 85.0511;
const MAX_ZOOM = 19;
export const FALLBACK_ZOOM = 15;

const SELECTION_KEYS = ['at', 'z', 'p1', 'p2'];
const POINT_RE = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/;

/** Wraps longitude into [-180, 180) (the map can be panned around the world
 * more than once) and rounds to 6 decimals (~10 cm), so that a click and the
 * link made from it give the same answer. */
export function normalizePoint({ lat, lon }) {
  const wrapped = lon >= -180 && lon <= 180 ? lon : ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: round6(lat), lon: round6(wrapped) };
}

function round6(value) {
  return Number(value.toFixed(6)) + 0; // + 0 turns -0 into 0
}

export function formatPoint(point) {
  const { lat, lon } = normalizePoint(point);
  return `${lat},${lon}`;
}

function parsePoint(text) {
  const match = POINT_RE.exec(text ?? '');
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (Math.abs(lat) > MAX_LAT || Math.abs(lon) > 180) return null;
  return normalizePoint({ lat, lon });
}

function parseZoom(text) {
  const zoom = /^\d{1,2}$/.test(text ?? '') ? Number(text) : NaN;
  return zoom <= MAX_ZOOM ? zoom : FALLBACK_ZOOM;
}

/** Reads a selection from a query string. Returns
 *   { kind: 'street', point, zoom },
 *   { kind: 'manual', p1, p2 }, or
 *   null when there is none or it is not valid.
 * A bad zoom alone falls back to the default, since the point still works. */
export function parseSelection(search) {
  const params = new URLSearchParams(search);
  if (params.has('p1') || params.has('p2')) {
    const p1 = parsePoint(params.get('p1'));
    const p2 = parsePoint(params.get('p2'));
    // Two identical points have no direction.
    if (!p1 || !p2 || formatPoint(p1) === formatPoint(p2)) return null;
    return { kind: 'manual', p1, p2 };
  }
  const point = parsePoint(params.get('at'));
  return point ? { kind: 'street', point, zoom: parseZoom(params.get('z')) } : null;
}

/** True if the query string tries to name a selection, valid or not. */
export function hasSelectionParams(search) {
  const params = new URLSearchParams(search);
  return ['at', 'p1', 'p2'].some((key) => params.has(key));
}

/** Returns `search` with its selection replaced (or removed, for null). Other
 * parameters, such as ?debug, are kept exactly as they were written. */
export function withSelection(search, selection) {
  const parts = search.replace(/^\?/, '').split('&').filter((part) => {
    if (!part) return false;
    const [key] = new URLSearchParams(part).keys();
    return !SELECTION_KEYS.includes(key);
  });
  if (selection?.kind === 'street') {
    parts.push(`at=${formatPoint(selection.point)}`, `z=${selection.zoom}`);
  } else if (selection?.kind === 'manual') {
    parts.push(`p1=${formatPoint(selection.p1)}`, `p2=${formatPoint(selection.p2)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
