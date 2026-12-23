// Runs scanAlignments over the shared fixtures and prints JSON to stdout.
// No build step, no npm install -- imports src/sunalign.js directly.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scanAlignments, solarPosition, achievableArc, ALT_STANDARD, ALT_FULL_DISK } from '../src/sunalign.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(__dirname, 'cases.json'), 'utf8'));

function serializeCase(c) {
  return c.date
    ? { achievable: c.achievable, noSunEvent: !!c.noSunEvent, date: c.date.toISOString(), missDegrees: c.missDegrees,
        crossings: c.crossings?.map((x) => ({ ...x, date: x.date.toISOString() })) }
    : { achievable: c.achievable, noSunEvent: !!c.noSunEvent, date: null, missDegrees: c.missDegrees };
}

const results = {};
for (const fixture of cases) {
  const startDate = new Date(fixture.startDate);
  const scan = scanAlignments({
    lat: fixture.lat,
    lon: fixture.lon,
    bearing: fixture.bearingDeg,
    startDate,
    days: fixture.days ?? 366,
  });

  results[fixture.name] = {
    standard: Object.fromEntries(Object.entries(scan.standard).map(([k, v]) => [k, serializeCase(v)])),
    fullDisk: Object.fromEntries(Object.entries(scan.fullDisk).map(([k, v]) => [k, serializeCase(v)])),
    achievableArcStandard: achievableArc(fixture.lat, ALT_STANDARD),
    achievableArcFullDisk: achievableArc(fixture.lat, ALT_FULL_DISK),
  };
}

console.log(JSON.stringify(results, null, 2));
