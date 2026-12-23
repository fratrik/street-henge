// Emits moon positions and alignment scans as JSON for the Python harness
// to cross-check against pyephem. No build step, no npm install.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  moonPosition,
  moonIllumination,
  moonRiseSetAltitude,
  findMoonEvents,
  scanMoonAlignments,
} from '../src/moonalign.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(__dirname, 'moon_cases.json'), 'utf8'));

const out = { positions: [], events: {}, scans: {} };

// A spread of instants across several years, at a few sites, for a direct
// position comparison against pyephem's lunar theory.
for (const site of cases.positionSites) {
  for (const iso of cases.positionInstants) {
    const t = new Date(iso);
    const pos = moonPosition(t, site.lat, site.lon);
    const illum = moonIllumination(t);
    out.positions.push({
      site: site.name,
      lat: site.lat,
      lon: site.lon,
      time: iso,
      ra: pos.ra,
      dec: pos.dec,
      altitude: pos.altitude,
      azimuth: pos.azimuth,
      distanceKm: pos.distanceKm,
      riseSetAltitude: moonRiseSetAltitude(pos.distanceKm),
      illuminatedFraction: illum.fraction,
    });
  }
}

// Rise/set events over a short window, for time comparison.
for (const site of cases.positionSites) {
  const evs = [];
  const start = Date.parse(cases.eventWindowStart);
  for (let i = 0; i < cases.eventWindowDays; i++) {
    for (const ev of findMoonEvents(new Date(start + i * 86400000), site.lat, site.lon)) {
      evs.push({ type: ev.type, time: ev.time.toISOString(), azimuth: ev.azimuth });
    }
  }
  out.events[site.name] = evs;
}

// Full alignment scans for the street fixtures.
for (const fixture of cases.streets) {
  const scan = scanMoonAlignments({
    lat: fixture.lat,
    lon: fixture.lon,
    bearing: fixture.bearingDeg,
    startDate: new Date(fixture.startDate),
    days: fixture.days,
    toleranceDeg: fixture.toleranceDeg,
  });
  out.scans[fixture.name] = {
    achievable: scan.achievable,
    eventsScanned: scan.eventsScanned,
    toleranceDeg: scan.toleranceDeg,
    achievableArc: scan.achievableArc,
    best: scan.best && {
      time: scan.best.time.toISOString(),
      azimuth: scan.best.azimuth,
      missDeg: scan.best.missDeg,
      type: scan.best.type,
      illuminatedFraction: scan.best.illuminatedFraction,
    },
    events: scan.events.map((e) => ({
      type: e.type,
      time: e.time.toISOString(),
      azimuth: e.azimuth,
      missDeg: e.missDeg,
      targetBearing: e.targetBearing,
      illuminatedFraction: e.illuminatedFraction,
      visibility: e.visibility,
      quality: e.quality,
    })),
  };
}

console.log(JSON.stringify(out, null, 2));
