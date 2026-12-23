// Offline check of the Nominatim fallback in street.js: every Overpass
// endpoint is made to fail, and Nominatim answers with a canned response
// shaped like the real one. Prints a JSON summary for test_street.py.
import { findStreetAt, nominatimToWays } from '../src/street.js';

const nominatimResponse = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    properties: { osm_type: 'way', osm_id: 531468875, category: 'highway', type: 'secondary', name: 'East Franklin Street' },
    geometry: { type: 'LineString', coordinates: [[-79.0541753, 35.9137731], [-79.0535, 35.9140], [-79.0528706, 35.9142723]] },
  }],
};

const calls = [];
async function fakeFetch(url) {
  calls.push(new URL(url).hostname);
  if (url.includes('overpass')) return { ok: false, status: 406 };
  return { ok: true, status: 200, json: async () => nominatimResponse };
}

const run = await findStreetAt(35.9140, -79.0535, { fetchImpl: fakeFetch });

const building = nominatimToWays({ features: [{ properties: { category: 'building', type: 'yes' }, geometry: { type: 'Polygon', coordinates: [] } }] });
const multi = nominatimToWays({ features: [{ properties: { category: 'highway', type: 'residential', name: 'X' }, geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [0, 1]], [[0, 1], [0, 2]]] } }] });

let allFailMessage = null;
try {
  await findStreetAt(0, 0, { fetchImpl: async () => ({ ok: false, status: 503 }) });
} catch (err) {
  allFailMessage = err.message;
}

console.log(JSON.stringify({
  calls,
  name: run.name,
  bearingDeg: run.bearingDeg,
  points: run.polyline.length,
  buildingWays: building.length,
  multiWays: multi.length,
  allFailMessage,
}));
