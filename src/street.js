// Finds the OSM way nearest a clicked point, then walks outward along it
// (and into name-matching neighbor ways) while the bearing stays roughly
// constant, so a single click anywhere on a long street picks up the whole
// straight run. No DOM dependency -- takes a fetch function so it can be
// tested outside the browser if needed, but defaults to the global fetch.

import { decodeLineLayer } from './mvt.js';

// First source: OpenFreeMap vector tiles, plain files on a CDN (no key, CORS
// open) rather than a query server. The TileJSON names the current dated
// build, so the tile URL is read from it once per page, never hardcoded.
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const TILE_ZOOM = 14; // the tileset's maximum, so geometry is at its finest
const TILE_TIMEOUT_MS = 5000; // TileJSON and tile together
const TILE_EXCLUDED_CLASSES = ['path', 'rail', 'transit', 'ferry', 'aerialway'];

// Overpass endpoints, tried in order if the tile has no answer. Measured from this project (Aug 2026,
// 3 runs each on the app's actual query): overpass-api.de has by far the
// better median (~0.7s) but an ugly tail (occasional 19s, 429s and 504s),
// while the kumi mirror was consistently 8-11s with outright timeouts. So the
// main instance stays primary and the mirror is a safety net -- swapping the
// order would pessimize the common case to fix the rare one. The short first
// timeout is what actually cuts the worst-case wait: bail on a stalled
// primary quickly rather than waiting out its 25s server-side budget.
const OVERPASS_ENDPOINTS = [
  { url: 'https://overpass-api.de/api/interpreter', timeoutMs: 8000 },
  { url: 'https://overpass.kumi.systems/api/interpreter', timeoutMs: 25000 },
];
// Last-resort fallback when every Overpass endpoint fails. Usage policy is
// ~1 req/s with an identifying Referer, which a browser sends on its own;
// one request per click is well inside that.
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
const NOMINATIM_TIMEOUT_MS = 10000;
const EXCLUDED_HIGHWAYS = ['footway', 'path', 'steps', 'cycleway', 'bridleway', 'construction', 'proposed'];
const DEFAULT_RADIUS_M = 80;
const DEFAULT_BEARING_TOLERANCE_DEG = 12;

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const EARTH_RADIUS_M = 6371000;

function angDiff(a, b) {
  let d = (a - b) % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return d;
}

/** Forward great-circle bearing from p1 to p2, degrees clockwise from North. */
export function bearingBetween(p1, p2) {
  const lat1 = p1.lat * DEG;
  const lat2 = p2.lat * DEG;
  const dLon = (p2.lon - p1.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  let brng = Math.atan2(y, x) * RAD;
  if (brng < 0) brng += 360;
  return brng;
}

/** Equirectangular-projected distance in meters, adequate at street scale. */
function planarDistanceM(p1, p2) {
  const lat0 = ((p1.lat + p2.lat) / 2) * DEG;
  const dLat = (p2.lat - p1.lat) * DEG;
  const dLon = (p2.lon - p1.lon) * DEG * Math.cos(lat0);
  return EARTH_RADIUS_M * Math.sqrt(dLat * dLat + dLon * dLon);
}

/** Distance in meters from point p to the segment [a, b], plus the fraction
 * along the segment of the closest point (clamped to [0, 1]). */
function pointToSegmentDistanceM(p, a, b) {
  const lat0 = ((a.lat + b.lat) / 2) * DEG;
  const cosLat0 = Math.cos(lat0);
  const toXY = (pt) => ({ x: pt.lon * cosLat0, y: pt.lat });

  const P = toXY(p);
  const A = toXY(a);
  const B = toXY(b);
  const ABx = B.x - A.x;
  const ABy = B.y - A.y;
  const lenSq = ABx * ABx + ABy * ABy;

  let t = lenSq === 0 ? 0 : ((P.x - A.x) * ABx + (P.y - A.y) * ABy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const closest = { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  return { distanceM: planarDistanceM(p, closest), t };
}

function overpassQuery(lat, lon, radiusM) {
  const excluded = EXCLUDED_HIGHWAYS.join('|');
  return `[out:json][timeout:25];
way(around:${radiusM},${lat},${lon})[highway][highway!~"^(${excluded})$"];
out geom;`;
}

let tileUrlTemplate = null;

/** Converts one tile's `transportation_name` layer into the way shape
 * Overpass produces. `highway` holds the tile schema's coarser class (e.g.
 * "minor"). The "path" class mixes pedestrian streets, which are kept as
 * highway=pedestrian, with footways, steps, cycleways etc., which are dropped
 * along with rail, ferries and roads under construction. */
export function tileToWays(bytes, x, y, z = TILE_ZOOM) {
  const { extent, features } = decodeLineLayer(bytes, 'transportation_name');
  const n = 2 ** z;
  const toLatLon = ([px, py]) => ({
    lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * RAD,
    lon: ((x + px / extent) / n) * 360 - 180,
  });
  const ways = [];
  for (const { id, properties, lines } of features) {
    const { name, class: cls = '', subclass } = properties;
    const pedestrian = cls === 'path' && subclass === 'pedestrian';
    if (!name || cls.endsWith('_construction')) continue;
    if (TILE_EXCLUDED_CLASSES.includes(cls) && !pedestrian) continue;
    for (const line of lines) {
      if (line.length < 2) continue;
      ways.push({
        type: 'way',
        id,
        tags: { name, highway: pedestrian ? 'pedestrian' : cls },
        geometry: line.map(toLatLon),
      });
    }
  }
  return ways;
}

/** Named streets from the single tile containing the click. Throws if none
 * is within radiusM, so the caller moves on to the next source.
 *
 * Neighboring tiles are deliberately not loaded: each tile carries a ~50 m
 * buffer past its edge. For 142 clicks 3-5 m from an edge (Chapel Hill, New
 * York, Paris, Copenhagen), the tiles on either side gave the same bearing to
 * 0.1 deg median and 3.2 deg worst, the worst being streets that really bend. */
async function fetchTileWays(lat, lon, radiusM, fetchImpl) {
  const ways = await loadTileWays(tileAt(lat, lon), fetchImpl);
  const nearest = nearestWay(ways, { lat, lon });
  if (!nearest || nearest.distanceM > radiusM) throw new Error(`no named street within ${radiusM} m`);
  return ways;
}

/** The tile containing a point. */
export function tileAt(lat, lon) {
  const n = 2 ** TILE_ZOOM;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.asinh(Math.tan(lat * DEG)) / Math.PI) / 2) * n),
  };
}

/** Every named street in one tile. */
export async function loadTileWays({ x, y }, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TILE_TIMEOUT_MS);
  const get = async (url) => {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  };
  try {
    if (!tileUrlTemplate) {
      const template = (await (await get(TILEJSON_URL)).json()).tiles?.[0];
      if (!template) throw new Error('no tile URL in TileJSON');
      tileUrlTemplate = template;
    }
    const url = tileUrlTemplate.replace('{z}', TILE_ZOOM).replace('{x}', x).replace('{y}', y);
    let bytes;
    try {
      bytes = new Uint8Array(await (await get(url)).arrayBuffer());
    } catch (err) {
      tileUrlTemplate = null; // the dated build may be gone; re-read it next time
      throw err;
    }

    return tileToWays(bytes, x, y);
  } finally {
    clearTimeout(timer);
  }
}

/** Finds streets near (lat, lon): OpenFreeMap vector tiles first, then each
 * Overpass endpoint, and finally Nominatim. Returns the raw list of ways (each
 * with .id, .tags, .geometry: [{lat, lon}, ...]). Throws with a descriptive
 * message only if every source fails. `onLog(msg)` gets one line per
 * attempt and outcome, for the app's debug panel. */
export async function fetchNearbyWays(lat, lon, { radiusM = DEFAULT_RADIUS_M, fetchImpl = fetch, onLog = () => {} } = {}) {
  const body = `data=${encodeURIComponent(overpassQuery(lat, lon, radiusM))}`;
  const failures = [];

  const tileT0 = performance.now();
  const tileTook = () => `${((performance.now() - tileT0) / 1000).toFixed(1)}s`;
  onLog(`OpenFreeMap tile: trying (timeout ${TILE_TIMEOUT_MS / 1000}s)`);
  try {
    const ways = await fetchTileWays(lat, lon, radiusM, fetchImpl);
    onLog(`OpenFreeMap tile: OK, ${ways.length} way(s) in ${tileTook()}`);
    return ways;
  } catch (err) {
    const why = err.name === 'AbortError' ? `timed out after ${TILE_TIMEOUT_MS / 1000}s` : err.message;
    failures.push(`tiles.openfreemap.org: ${why}`);
    onLog(`OpenFreeMap tile: not used after ${tileTook()} -- ${why}`);
  }

  for (const { url, timeoutMs } of OVERPASS_ENDPOINTS) {
    const host = new URL(url).hostname;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    const took = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
    onLog(`Overpass ${host}: trying (timeout ${timeoutMs / 1000}s)`);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        failures.push(`${host}: HTTP ${response.status}`);
        onLog(`Overpass ${host}: HTTP ${response.status} after ${took()}`);
        continue;
      }
      const data = await response.json();
      const ways = (data.elements || []).filter((el) => el.type === 'way' && el.geometry && el.geometry.length >= 2);
      onLog(`Overpass ${host}: OK, ${ways.length} way(s) in ${took()}`);
      return ways;
    } catch (err) {
      const why = err.name === 'AbortError' ? `timed out after ${timeoutMs / 1000}s` : err.message;
      failures.push(`${host}: ${why}`);
      onLog(`Overpass ${host}: failed after ${took()} -- ${why}`);
    } finally {
      clearTimeout(timer);
    }
  }

  // Every Overpass instance failed (in Nov 2026 all public ones were down or
  // whitelisted at once). Nominatim's reverse geocoder is a separate service
  // that returns the nearest street with its geometry -- one way rather than a
  // neighborhood, so runs won't extend into neighboring segments, but it beats
  // no answer.
  const t0 = performance.now();
  const took = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
  onLog(`Nominatim fallback: trying (timeout ${NOMINATIM_TIMEOUT_MS / 1000}s)`);
  try {
    const ways = await fetchNominatimWay(lat, lon, fetchImpl);
    if (ways.length > 0) {
      onLog(`Nominatim: OK, ${ways.length} way(s) in ${took()} (single way, so the run may be short)`);
      return ways;
    }
    failures.push('nominatim.openstreetmap.org: no street at that point');
    onLog(`Nominatim: no street at that point (${took()})`);
  } catch (err) {
    const why = err.name === 'AbortError' ? `timed out after ${NOMINATIM_TIMEOUT_MS / 1000}s` : err.message;
    failures.push(`nominatim.openstreetmap.org: ${why}`);
    onLog(`Nominatim: failed after ${took()} -- ${why}`);
  }

  throw new Error(
    `Could not fetch street data. Tried ${failures.length} server(s): ${failures.join('; ')}. ` +
      `These are free shared services and are often busy; try again shortly.`
  );
}

/** Converts a Nominatim reverse-geocode GeoJSON response into the same way
 * shape Overpass produces ({ id, tags, geometry: [{lat, lon}...] }). Only
 * highway features count -- at street zoom a click can still resolve to a
 * building or an area. A MultiLineString becomes one way per part, all with
 * the same name, so extendRun() can stitch them at shared endpoints. */
export function nominatimToWays(geojson) {
  const ways = [];
  for (const f of geojson?.features || []) {
    const props = f.properties || {};
    if (props.category !== 'highway' || EXCLUDED_HIGHWAYS.includes(props.type)) continue;
    const g = f.geometry || {};
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const coords of lines) {
      if (!coords || coords.length < 2) continue;
      ways.push({
        type: 'way',
        id: props.osm_id,
        tags: { highway: props.type, ...(props.name ? { name: props.name } : {}) },
        geometry: coords.map(([lon, lat]) => ({ lat, lon })),
      });
    }
  }
  return ways;
}

async function fetchNominatimWay(lat, lon, fetchImpl) {
  const url =
    `${NOMINATIM_REVERSE_URL}?format=geojson&lat=${lat}&lon=${lon}` +
    `&zoom=17&polygon_geojson=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return nominatimToWays(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

/** Picks the way (and segment within it) nearest to the clicked point. */
export function nearestWay(ways, clickLatLon) {
  let best = null;
  for (const way of ways) {
    for (let i = 0; i < way.geometry.length - 1; i++) {
      const a = way.geometry[i];
      const b = way.geometry[i + 1];
      const { distanceM } = pointToSegmentDistanceM(clickLatLon, a, b);
      if (!best || distanceM < best.distanceM) {
        best = { way, segmentIndex: i, distanceM };
      }
    }
  }
  return best;
}

function segmentBearing(way, i) {
  return bearingBetween(way.geometry[i], way.geometry[i + 1]);
}

/** Given the way list and the nearest-segment match, walk outward in both
 * directions (within the way, then into neighboring ways sharing an
 * endpoint node and the same name) while each new segment's bearing stays
 * within `toleranceDeg` of the clicked segment's bearing. Returns the
 * resulting polyline (ordered array of {lat, lon}), the overall forward
 * bearing of the run, its length in meters, and the max single-segment
 * deviation from that overall bearing (a straightness indicator). */
// US streets commonly split their OSM name at a directional boundary (e.g.
// "West Franklin Street" -> "East Franklin Street"). Match on the name with
// that prefix stripped so a run extends across the split.
function baseStreetName(name) {
  return name ? name.replace(/^(north|south|east|west)\s+/i, '').trim() : name;
}

export function extendRun(ways, match, { toleranceDeg = DEFAULT_BEARING_TOLERANCE_DEG } = {}) {
  const { way, segmentIndex } = match;
  const refBearing = segmentBearing(way, segmentIndex);
  const name = way.tags && way.tags.name;
  const baseName = baseStreetName(name);

  // Index ways by endpoint coordinate (rounded) + base name, to find
  // neighbors that continue the same street across a way split.
  const key = (pt) => `${pt.lat.toFixed(6)},${pt.lon.toFixed(6)}`;
  const byEndpoint = new Map();
  if (name) {
    for (const w of ways) {
      if (baseStreetName(w.tags?.name) !== baseName) continue;
      for (const endIdx of [0, w.geometry.length - 1]) {
        const k = key(w.geometry[endIdx]);
        if (!byEndpoint.has(k)) byEndpoint.set(k, []);
        byEndpoint.get(k).push(w);
      }
    }
  }

  // Walk from a starting way/direction, collecting nodes, until bearing
  // deviates too much or we run out of connected ways. `isForward` is the
  // fixed compass sense of this call (true = refBearing, false = its
  // reciprocal) -- it must NOT be re-derived from the local array-index
  // `direction`, because that flips whenever the walk hops into a neighbor
  // way that happens to be node-ordered the other way.
  function walk(startWay, startNodeIdx, direction, isForward) {
    const nodes = [];
    let currentWay = startWay;
    let idx = startNodeIdx;
    const visitedWays = new Set();
    const expectedBearing = isForward ? refBearing : (refBearing + 180) % 360;

    while (true) {
      visitedWays.add(currentWay);
      const geom = currentWay.geometry;
      const nextIdx = idx + direction;
      if (nextIdx < 0 || nextIdx >= geom.length) {
        // Reached the end of this way -- try to continue into a neighbor
        // sharing this endpoint and the street name.
        const endpointKey = key(geom[idx]);
        const candidates = (byEndpoint.get(endpointKey) || []).filter((w) => !visitedWays.has(w));
        let continued = false;
        for (const cand of candidates) {
          const candStartsHere = key(cand.geometry[0]) === endpointKey;
          const candEndsHere = key(cand.geometry[cand.geometry.length - 1]) === endpointKey;
          if (!candStartsHere && !candEndsHere) continue;
          const candDir = candStartsHere ? 1 : -1;
          const candIdx = candStartsHere ? 0 : cand.geometry.length - 1;
          const candNextIdx = candIdx + candDir;
          if (candNextIdx < 0 || candNextIdx >= cand.geometry.length) continue;
          const candBearing = bearingBetween(cand.geometry[candIdx], cand.geometry[candNextIdx]);
          if (Math.abs(angDiff(candBearing, expectedBearing)) > toleranceDeg) continue;
          currentWay = cand;
          idx = candIdx;
          direction = candDir;
          continued = true;
          break;
        }
        if (!continued) return nodes;
        continue;
      }

      const stepBearing = bearingBetween(geom[idx], geom[nextIdx]);
      if (Math.abs(angDiff(stepBearing, expectedBearing)) > toleranceDeg) return nodes;

      nodes.push(geom[nextIdx]);
      idx = nextIdx;
    }
  }

  // Start each walk from the far node of the clicked segment (not the near
  // one) -- the caller splices both clicked-segment nodes in explicitly
  // below, so starting from the near node would push a duplicate.
  const forwardNodes = walk(way, segmentIndex + 1, 1, true);
  const backwardNodes = walk(way, segmentIndex, -1, false);

  const polyline = [
    ...backwardNodes.slice().reverse(),
    way.geometry[segmentIndex],
    way.geometry[segmentIndex + 1],
    ...forwardNodes,
  ];

  const first = polyline[0];
  const last = polyline[polyline.length - 1];
  const overallBearing = bearingBetween(first, last);

  let lengthM = 0;
  let maxDeviationDeg = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    lengthM += planarDistanceM(polyline[i], polyline[i + 1]);
    const segBearing = bearingBetween(polyline[i], polyline[i + 1]);
    maxDeviationDeg = Math.max(maxDeviationDeg, Math.abs(angDiff(segBearing, overallBearing)));
  }

  return {
    polyline,
    name: baseName || null,
    bearingDeg: overallBearing,
    lengthM,
    maxDeviationDeg,
  };
}

/** Top-level convenience: click a point, get back the matched street run. */
export async function findStreetAt(lat, lon, opts = {}) {
  const ways = await fetchNearbyWays(lat, lon, opts);
  if (ways.length === 0) {
    throw new Error('No street found near that point. Try clicking closer to a road.');
  }
  const match = nearestWay(ways, { lat, lon });
  const run = extendRun(ways, match, opts);
  opts.onLog?.(`Nearest: ${match.way.tags?.name || '(unnamed)'} way ${match.way.id}, ` +
    `${match.distanceM.toFixed(0)} m from click; run ${run.lengthM.toFixed(0)} m, ${run.polyline.length} points`);
  return run;
}
