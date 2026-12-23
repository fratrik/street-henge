// Offline check of the vector-tile street lookup: decodes a real trimmed tile
// and drives fetchNearbyWays() with a faked fetch to see which sources get
// tried. Prints a JSON summary for test_street.py.
import fs from 'node:fs';
import { decodeLineLayer } from '../src/mvt.js';

const TX = 4594, TY = 6438;
const tile = new Uint8Array(fs.readFileSync(new URL('tile_14_4594_6438.pbf', import.meta.url)));
const FRANKLIN = [35.91339, -79.05478];

// street.js caches the tile URL for the page's life; a fresh module instance
// per scenario stands in for a page load.
let loads = 0;
const loadStreet = () => import(`../src/street.js?load=${++loads}`);

const json = (data) => ({ ok: true, status: 200, json: async () => data });
const overpassWay = { type: 'way', id: 1, tags: { highway: 'service' }, geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.001 }] };

/** A fetch that answers from the fixture, recording what was asked for. */
function fakeFetch({ tileStatus = 200, tileBytes = tile, tileJsonOk = true } = {}) {
  const calls = [];
  const impl = async (url) => {
    const { hostname, pathname } = new URL(url);
    calls.push(hostname + pathname);
    if (pathname === '/planet') return tileJsonOk ? json({ tiles: ['https://tiles.openfreemap.org/planet/BUILD/{z}/{x}/{y}.pbf'] }) : { ok: false, status: 503 };
    if (hostname === 'tiles.openfreemap.org') {
      return { ok: tileStatus === 200, status: tileStatus, arrayBuffer: async () => tileBytes.slice().buffer };
    }
    if (hostname === 'overpass-api.de') return json({ elements: [overpassWay] });
    throw new Error(`unexpected request: ${url}`);
  };
  return { calls, impl };
}

async function lookup([lat, lon], opts) {
  const street = await loadStreet();
  const { calls, impl } = fakeFetch(opts);
  const log = [];
  const ways = await street.fetchNearbyWays(lat, lon, { fetchImpl: impl, onLog: (m) => log.push(m) });
  const nearest = street.nearestWay(ways, { lat, lon }).way.tags;
  return { calls, log, nearest, ids: ways.map((w) => w.id), highways: [...new Set(ways.map((w) => w.tags.highway))] };
}

const street = await loadStreet();
const layer = decodeLineLayer(tile, 'transportation_name');
const ways = street.tileToWays(tile, TX, TY);

// Two clicks on one "page": the TileJSON should be read once.
const twice = fakeFetch();
const run = await street.findStreetAt(...FRANKLIN, { fetchImpl: twice.impl });
await street.findStreetAt(...FRANKLIN, { fetchImpl: twice.impl });

// A failed tile (the dated build was removed) makes the next click re-read it.
const gone = fakeFetch({ tileStatus: 404 });
const street2 = await loadStreet();
await street2.fetchNearbyWays(...FRANKLIN, { fetchImpl: gone.impl });
await street2.fetchNearbyWays(...FRANKLIN, { fetchImpl: gone.impl });

// Clicks ~5 m inside the tile's east edge, on each street crossing it.
const edgeLon = ((TX + 1) / 2 ** 14) * 360 - 180;
const edge = [];
for (const { geometry } of ways) {
  for (let i = 1; i < geometry.length; i++) {
    const [p, q] = [geometry[i - 1], geometry[i]];
    if ((p.lon - edgeLon) * (q.lon - edgeLon) >= 0) continue;
    const f = (edgeLon - 0.00005 - p.lon) / (q.lon - p.lon);
    if (f < 0 || f > 1) continue;
    const click = { lat: p.lat + f * (q.lat - p.lat), lon: p.lon + f * (q.lon - p.lon) };
    const r = street.extendRun(ways, street.nearestWay(ways, click));
    edge.push({ name: r.name, bearingDeg: r.bearingDeg, lengthM: r.lengthM });
  }
}

// Hand-built layer: three parallel lines, two of them class 'path'.
const enc = new TextEncoder();
const field = (n, bytes) => [(n << 3) | 2, bytes.length, ...bytes];
const str = (n, s) => field(n, enc.encode(s));
const pedestrianTile = new Uint8Array([
  ...tile,
  // A second layer replaces the first in the decoder. It holds a pedestrian
  // street, a footway 20 units (~10 m) beside it, and a minor street 40 away.
  ...(() => {
    const layerBytes = [
      ...str(1, 'transportation_name'),
      ...field(2, [...field(2, [0, 0, 1, 1, 2, 2]), 3 << 3, 2, ...field(4, [9, 0, 0, 10, 0x80, 0x40, 0])]),
      ...field(2, [...field(2, [0, 5, 1, 1, 2, 6]), 3 << 3, 2, ...field(4, [9, 0, 40, 10, 0x80, 0x40, 0])]),
      ...field(2, [...field(2, [0, 3, 1, 4]), 3 << 3, 2, ...field(4, [9, 0, 80, 10, 0x80, 0x40, 0])]),
      ...str(3, 'name'), ...str(3, 'class'), ...str(3, 'subclass'),
      ...['Mall', 'path', 'pedestrian', 'Side Street', 'minor', 'Trail', 'footway'].flatMap((v) => field(4, str(1, v))),
    ];
    return [(3 << 3) | 2, (layerBytes.length & 0x7f) | 0x80, layerBytes.length >> 7, ...layerBytes];
  })(),
]);
const pxToLatLon = (px, py) => [
  Math.atan(Math.sinh(Math.PI * (1 - (2 * (TY + py / 4096)) / 2 ** 14))) * (180 / Math.PI),
  ((TX + px / 4096) / 2 ** 14) * 360 - 180,
];

console.log(JSON.stringify({
  extent: layer.extent,
  features: layer.features.length,
  otherLayer: decodeLineLayer(tile, 'water').features.length,
  highways: [...new Set(ways.map((w) => w.tags.highway))],
  unnamed: ways.filter((w) => !w.tags.name).length,
  run: { name: run.name, bearingDeg: run.bearingDeg, lengthM: run.lengthM },
  twiceCalls: twice.calls,
  goneCalls: gone.calls,
  edge,
  near: await lookup(FRANKLIN),
  far: await lookup([35.907294, -79.036743]), // inside the tile, 216 m from its nearest named street
  tileJsonDown: await lookup(FRANKLIN, { tileJsonOk: false }),
  corrupt: await lookup(FRANKLIN, { tileBytes: tile.subarray(0, 5000) }),
  onPedestrian: await lookup(pxToLatLon(1000, 2), { tileBytes: pedestrianTile }),
  onFootway: await lookup(pxToLatLon(1000, 21), { tileBytes: pedestrianTile }),
}));
