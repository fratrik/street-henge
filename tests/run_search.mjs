// Offline checks of the search chain in search.js. Prints JSON for test_search.py.
import { photonToPlaces, censusToPlaces, looksLikeAddress, createFinder, suggestPlaces, dropOtherHouses, matchStreets } from '../src/search.js';

const feature = (properties, coordinates = [-77.03, 38.89]) => ({ geometry: { coordinates }, properties });
const house = feature({ housenumber: '1600', street: 'Pennsylvania Avenue', city: 'Washington', postcode: '20500', type: 'house' });
const census = { result: { addressMatches: [{ matchedAddress: '1600 PENNSYLVANIA AVE', coordinates: { x: -77.03, y: 38.89 } }] } };

async function trace(query, answers, streets) {
  const asked = [];
  const source = (name) => async () => {
    asked.push(name);
    if (answers[name] === 'fail') throw new Error('down');
    return answers[name];
  };
  const find = createFinder({ census: source('census'), suggest: source('photon'), nominatim: source('nominatim') });
  const { places, sure } = await find(query, { lat: 1, lon: 2 }, streets);
  return { asked, found: places.length, sure };
}
const photon = photonToPlaces({ features: [house] });
const nothing = { result: { addressMatches: [] } };
let url = null;
await suggestPlaces('par', { near: { lat: 35.9134, lon: -79.0548 }, fetchImpl: async (u) => { url = u; return { ok: true, json: async () => ({ features: [] }) }; } });
let shortAsked = false;
await suggestPlaces('pa', { fetchImpl: async () => { shortAsked = true; } });

const street = (name, lat) => ({ tags: { name }, geometry: [{ lat, lon: 0 }] });
const ways = [street('Oak Place', 3), street('East Oak Street', 1), street('Oak Place', 2), street('Oakland Road', 4), street('Rue de l’Étoile', 5), street('West Elm Avenue', 1)];
const near = { lat: 0, lon: 0 };

console.log(JSON.stringify({
  names: photonToPlaces({ features: [house, house, feature({ postcode: '20500', state: 'DC', type: 'other' }), feature({ name: 'X' }, [999, 0]),
    feature({ name: 'Paris', country: 'France', type: 'city', extent: [2.2, 48.9, 2.5, 48.8] })] }),
  census: censusToPlaces(census),
  addresses: ['1600 Penn Ave', '12b Oak St', 'Main St & Elm St', 'Main and Elm', '20500', 'Paris', 'Portland'].map(looksLikeAddress),
  censusWins: await trace('1600 Pennsylvania Ave', { census }),
  censusEmpty: await trace('1600 Pennsylvania Ave', { census: nothing, photon }),
  wrongHouse: await trace('1700 Pennsylvania Ave', { census: 'fail', photon }),
  city: await trace('Paris', { photon }),
  allDown: await trace('Paris', { photon: 'fail', nominatim: [{}] }),
  url, shortAsked,
  kept: ['1700 penn', '1600 penn', '20500', '5th ave', 'hut'].map((q) =>
    dropOtherHouses(q, [{ name: 'hut 1700', houseNumber: null }, { name: 'home', houseNumber: '1600' }]).map((p) => p.name)),
  streets: Object.fromEntries(['14 oak', 'oak pl', '12 e oak st', '12 w oak', '5 elm ave, Town', '9 land', 'rue de l’etoi', '12 oa']
    .map((q) => [q, matchStreets(q, ways, near).map((p) => [p.name.replace(' (street near here)', ''), p.lat])])),
  unknownHouse: await trace('14 Oak', { census: nothing, photon: [] }, [{ name: 'Oak Place' }]),
  unknownHousePhotonDown: await trace('14 Oak', { census: 'fail', photon: 'fail' }, [{ name: 'Oak Place' }]),
  tenants: photonToPlaces({ features: ['Tower', 'Radio 1', 'Radio 2'].map((name) => feature({ name, housenumber: '350', street: '5th Ave', city: 'New York' })) }).length,
}));
