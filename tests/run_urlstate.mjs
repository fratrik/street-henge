// Offline checks of urlstate.js and search.js. Prints JSON for test_urlstate.py.
import { parseSelection, hasSelectionParams, withSelection, normalizePoint, formatPoint } from '../src/urlstate.js';
import { createPlaceSearch, toPlaces, zoomForPlace } from '../src/search.js';

const street = { kind: 'street', point: { lat: 35.9134, lon: -79.0548 }, zoom: 16 };
const manual = { kind: 'manual', p1: { lat: -33.86, lon: 151.2 }, p2: { lat: -33.861, lon: 151.21 } };

const rejected = [
  '', '?debug', '?at=', '?at=35.9', '?at=35.9,-79,1', '?at=91,0', '?at=86,0', '?at=0,181', '?at=abc,def',
  '?at=NaN,0', '?at=Infinity,0', '?at=1e1,2', '?at=0x10,2', '?at=%3Cscript%3E,1', '?z=15',
  '?p1=1,2', '?p2=1,2', '?p1=1,2&p2=1,2', '?p1=1,2&p2=99,2', '?at=1,2&p1=1,2',
].filter((search) => parseSelection(search) !== null);

const zooms = Object.fromEntries(['0', '19', '20', '99', '-1', '15.5', 'x', ''].map((z) => [z, parseSelection(`?at=1,2&z=${z}`).zoom]));

// Search: count and time requests, no network.
const starts = [];
const reply = (body, status = 200) => async (url) => {
  starts.push({ t: Date.now(), url });
  return { ok: status === 200, status, json: async () => body };
};
const item = { lat: '45.5', lon: '-122.6', display_name: 'Portland', place_rank: 16, boundingbox: ['45', '46', '-123', '-122'] };
const search = createPlaceSearch({ fetchImpl: reply([item]), minIntervalMs: 120 });
const [first] = await Promise.all([search('Portland & co'), search('b'), search('c')]);
await search('  portland &  CO '); // cached
await search('   '); // blank
const gaps = starts.slice(1).map((s, i) => s.t - starts[i].t);

const messageFrom = (opts) => createPlaceSearch(opts)('x').then(() => null, (err) => err.message);
const hang = (url, { signal }) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
});

console.log(JSON.stringify({
  streetSearch: withSelection('', street),
  streetRoundTrip: parseSelection(withSelection('', street)),
  manualSearch: withSelection('', manual),
  manualRoundTrip: parseSelection(withSelection('', manual)),
  rejected,
  zooms,
  encodedComma: parseSelection('?at=1.5%2C-2.5&z=12'),
  keepsDebug: withSelection('?debug&at=1,2&z=3', street),
  keepsOthers: withSelection('?a=b%20c&p1=1,2&p2=3,4&debug=1', null),
  replacesKind: withSelection('?at=1,2&z=3', manual),
  cleared: withSelection('?at=1,2&z=3', null),
  attempted: ['?at=junk', '?p2=1', '?debug', ''].map(hasSelectionParams),
  wrapped: [normalizePoint({ lat: 1, lon: 200 }), normalizePoint({ lat: 1, lon: -541.5 }), normalizePoint({ lat: 1, lon: 180 })],
  tiny: formatPoint({ lat: -0.00000001, lon: 0.000001 }),
  requests: starts.map((s) => s.url),
  gaps,
  first,
  badItems: toPlaces([{}, null, { ...item, lat: 'x' }, { ...item, lon: '999' }, { ...item, boundingbox: undefined }]).length,
  sameNames: toPlaces([item, { ...item, lat: '45.6' }, { ...item, display_name: 'Portland, Maine' }]).map((p) => [p.name, p.lat]),
  placeZooms: [zoomForPlace({ rank: 4, bounds: [] }), zoomForPlace({ rank: 16, bounds: [] }), zoomForPlace({ rank: 30, bounds: [] })],
  httpError: await messageFrom({ fetchImpl: reply(null, 429) }),
  timeout: await messageFrom({ fetchImpl: hang, timeoutMs: 20 }),
  badBody: await messageFrom({ fetchImpl: reply({ error: 'x' }) }),
}));
