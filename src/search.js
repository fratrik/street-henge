// Place search through Nominatim. Its usage policy
// (https://operations.osmfoundation.org/policies/nominatim/) allows at most
// one request per second and forbids autocomplete, so call this only when
// someone submits a search, never per keystroke. No DOM dependency.

const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1100;
const TIMEOUT_MS = 10000;
const MAX_RESULTS = 5;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Returns search(query) -> Promise<[{ name, lat, lon, rank, bounds }]>.
 * Requests are spaced at least `minIntervalMs` apart, and repeating a search
 * answers from memory. Rejects with a message fit to show the user. */
export function createPlaceSearch({
  fetchImpl = (...args) => fetch(...args),
  minIntervalMs = MIN_INTERVAL_MS,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const cache = new Map();
  let nextAllowedAt = 0;

  return async function search(query) {
    const q = query.trim().replace(/\s+/g, ' ');
    const key = q.toLowerCase();
    if (!q) return [];
    if (cache.has(key)) return cache.get(key);

    // Reserve a slot before waiting, so overlapping calls queue up.
    const now = Date.now();
    const startAt = Math.max(now, nextAllowedAt);
    nextAllowedAt = startAt + minIntervalMs;
    if (startAt > now) await sleep(startAt - now);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let places;
    try {
      const url = `${SEARCH_URL}?format=jsonv2&limit=${MAX_RESULTS}&q=${encodeURIComponent(q)}`;
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      places = toPlaces(await response.json());
    } catch (err) {
      const why = err.name === 'AbortError' ? 'it took too long to answer' : err.message;
      throw new Error(`Place search isn't working right now (${why}). Try again shortly, or move the map by hand.`);
    } finally {
      clearTimeout(timer);
    }
    cache.set(key, places);
    return places;
  };
}

/** Keeps only results with a usable name and position, and the first of any
 * that read the same: "Paris" comes back as the city, its department and its
 * arrondissement, all labeled identically. */
export function toPlaces(json) {
  if (!Array.isArray(json)) throw new Error('unexpected answer');
  const places = [];
  for (const item of json) {
    const lat = parseFloat(item?.lat);
    const lon = parseFloat(item?.lon);
    if (!item?.display_name || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) continue;
    if (places.some((place) => place.name === item.display_name)) continue;
    const box = (item.boundingbox || []).map(Number); // [south, north, west, east]
    places.push({
      name: String(item.display_name),
      lat,
      lon,
      rank: Number(item.place_rank) || 0,
      bounds: box.length === 4 && box.every(Number.isFinite) ? [[box[0], box[2]], [box[1], box[3]]] : null,
    });
  }
  return places;
}

/** How closely to zoom in on a place, or null to show its whole extent.
 * Cities open on their center at street level rather than fitted to their
 * boundary, because the next step is to pick out one street. */
export function zoomForPlace({ rank, bounds }) {
  if (rank < 12 && bounds) return null; // countries, states
  return rank >= 26 ? 17 : 15; // streets and addresses : towns, districts
}

// --- Suggestions while typing (Photon) --------------------------------------
// Photon (photon.komoot.io) is a free OpenStreetMap geocoder built for
// search-as-you-type, which Nominatim forbids. It asks for fair use, so the
// caller should debounce. It also copes with partial addresses, and with a postal
// city that differs from the town OSM files a house under.

const PHOTON_URL = 'https://photon.komoot.io/api/';
export const MIN_SUGGEST_CHARS = 3;
const PHOTON_RANKS = { house: 30, street: 26, locality: 22, district: 18, city: 16, county: 10, state: 8, country: 4 };

export function photonToPlaces(json) {
  if (!Array.isArray(json?.features)) throw new Error('unexpected answer');
  const places = [];
  const seen = new Set();
  for (const f of json.features) {
    const p = f?.properties || {};
    const [lon, lat] = f?.geometry?.coordinates || [];
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) continue;
    const address = [p.housenumber, p.street].filter(Boolean).join(' ');
    const area = [p.city || p.county, [p.state, p.postcode].filter(Boolean).join(' '), p.country];
    // A ZIP code has only `postcode`; elsewhere name and city can repeat.
    const parts = [p.name, address, ...area].filter(Boolean);
    const name = parts.filter((part, i) => parts.indexOf(part) === i).join(', ');
    // Tenants of one building are one place on a street map.
    const site = address && p.housenumber ? [address, ...area].join() : name;
    if (!name || seen.has(site)) continue;
    seen.add(site);
    const e = p.extent; // [west, north, east, south]
    places.push({
      name, lat, lon,
      rank: PHOTON_RANKS[p.type] || 21,
      bounds: e?.length === 4 ? [[e[3], e[0]], [e[1], e[2]]] : null,
      houseNumber: p.housenumber || null,
    });
  }
  return places;
}

/** The house number in "1600 Pennsylvania", but not in "1600", "5th Ave" or a ZIP. */
export function houseNumberIn(query) {
  return query.match(/^\s*(\d+[a-z]?)\s+\S*[a-z]/i)?.[1].toLowerCase() || null;
}

/** Drops suggestions for some other house. Given a few letters of a street,
 * Photon reaches for any place with that number in its name, anywhere:
 * one such search found a stone hut in Catalonia. Better to wait for more typing. */
export function dropOtherHouses(query, places) {
  const number = houseNumberIn(query);
  return number ? places.filter((place) => place.houseNumber?.toLowerCase() === number) : places;
}

// --- Streets near the map view ----------------------------------------------
// Matched against the street names in the map tiles, so they appear at once,
// need no geocoder, and still work for a house number OSM doesn't know.

const ABBREVIATIONS = {
  st: 'street', rd: 'road', ave: 'avenue', av: 'avenue', dr: 'drive', ln: 'lane', blvd: 'boulevard',
  pl: 'place', ct: 'court', cir: 'circle', pkwy: 'parkway', hwy: 'highway', ter: 'terrace', sq: 'square',
  n: 'north', s: 'south', e: 'east', w: 'west', jr: 'junior', mt: 'mount',
};
const DIRECTIONS = new Set(['north', 'south', 'east', 'west']);
const words = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f.']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Streets whose name starts with what was typed (minus any house number and
 * anything after a comma), nearest first. */
export function matchStreets(query, ways, near, limit = 3) {
  const street = (houseNumberIn(query) ? query.replace(/^\s*\S+\s+/, '') : query).split(',')[0];
  const typed = words(street);
  if (typed.join('').length < MIN_SUGGEST_CHARS) return [];
  const matches = (name) => {
    let parts = words(name).map((w) => ABBREVIATIONS[w] || w);
    // "Franklin" should find "East Franklin Street".
    if (DIRECTIONS.has(parts[0]) && !(ABBREVIATIONS[typed[0]] || typed[0]).startsWith(parts[0])) parts = parts.slice(1);
    return typed.every((w, i) => parts[i] !== undefined && (
      parts[i] === (ABBREVIATIONS[w] || w) || (i === typed.length - 1 && parts[i].startsWith(w))));
  };
  const best = new Map(); // name -> nearest point on it
  const lonScale = Math.cos((near.lat * Math.PI) / 180);
  for (const way of ways) {
    const name = way.tags?.name;
    if (!name || !matches(name)) continue;
    for (const { lat, lon } of way.geometry) {
      const distance = Math.hypot(lat - near.lat, (lon - near.lon) * lonScale);
      if (!(best.get(name)?.distance <= distance)) best.set(name, { distance, lat, lon });
    }
  }
  return [...best].sort((a, b) => a[1].distance - b[1].distance).slice(0, limit)
    .map(([name, { lat, lon }]) => ({ name: `${name} (street near here)`, lat, lon, rank: 26, bounds: null, houseNumber: null }));
}

/** Suggestions for a possibly unfinished query, favoring places near `near`
 * ({ lat, lon }, the current map view). */
export async function suggestPlaces(query, { near, signal, fetchImpl = (...args) => fetch(...args) } = {}) {
  const q = query.trim().replace(/\s+/g, ' ');
  if (q.length < MIN_SUGGEST_CHARS) return [];
  const bias = near ? `&lat=${near.lat.toFixed(2)}&lon=${near.lon.toFixed(2)}&zoom=12` : '';
  const url = `${PHOTON_URL}?limit=${MAX_RESULTS}&q=${encodeURIComponent(q)}${bias}`;
  const response = await fetchImpl(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return photonToPlaces(await response.json());
}

// --- US street addresses (Census Bureau) ------------------------------------
// OSM lacks many US house numbers; the Census geocoder has nearly all of them.
// It sends no CORS header, so it can only be read through its JSONP format.

const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
let jsonpCount = 0;

function loadJsonp(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const callback = `streetHengeCensus${++jsonpCount}`;
    const script = document.createElement('script');
    const finish = (settle, value) => {
      clearTimeout(timer);
      script.remove();
      window[callback] = () => {}; // a late answer must not throw
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('timed out')), timeoutMs);
    window[callback] = (data) => finish(resolve, data);
    script.onerror = () => finish(reject, new Error('failed to load'));
    script.src = `${url}&format=jsonp&callback=${callback}`;
    document.head.appendChild(script);
  });
}

/** A house number plus a street, or "A St & B St". */
export function looksLikeAddress(query) {
  return /^\s*\d+[a-z]?\s+\S*[a-z]/i.test(query) || /\S\s*(&|\band\b)\s*\S/i.test(query);
}

export function censusToPlaces(json) {
  const places = [];
  for (const match of json?.result?.addressMatches || []) {
    const lat = Number(match?.coordinates?.y);
    const lon = Number(match?.coordinates?.x);
    if (!match?.matchedAddress || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (places.some((place) => place.name === match.matchedAddress)) continue;
    places.push({ name: String(match.matchedAddress), lat, lon, rank: 30, bounds: null });
  }
  return places.slice(0, MAX_RESULTS);
}

/** A finished search: Census for things that look like addresses, then
 * Photon, then Nominatim. A source that fails or finds nothing just passes
 * the query on; only Nominatim's failure reaches the user.
 * Returns { places, sure }: `sure` means a lone result is safe to jump to. */
export function createFinder({
  census = (q) => loadJsonp(`${CENSUS_URL}?benchmark=Public_AR_Current&address=${encodeURIComponent(q)}`, 4000),
  suggest = suggestPlaces,
  nominatim = createPlaceSearch(),
} = {}) {
  /** `streets`: matchStreets() results, offered when the house isn't found. */
  return async function find(query, near, streets = []) {
    if (looksLikeAddress(query)) {
      try {
        const places = censusToPlaces(await census(query));
        if (places.length) return { places, sure: true };
      } catch { /* try the next source */ }
    }
    try {
      const found = await suggest(query, { near, signal: AbortSignal.timeout(5000) });
      // Photon would rather answer with a different house than with nothing.
      const exact = dropOtherHouses(query, found);
      if (exact.length) return { places: exact, sure: true };
      if (streets.length) return { places: streets, sure: false };
      if (found.length) return { places: found, sure: false };
    } catch { /* try the next source */ }
    if (streets.length) return { places: streets, sure: false };
    return { places: await nominatim(query), sure: true };
  };
}
