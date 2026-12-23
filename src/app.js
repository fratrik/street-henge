import { scanAlignments, achievableArc, ALT_STANDARD, ALT_FULL_DISK } from './sunalign.js';
import { scanMoonAlignments } from './moonalign.js';
import { findStreetAt, bearingBetween, nearestWay, tileAt, loadTileWays } from './street.js';
import { timezoneFor, formatLocal } from './tzfmt.js';
import { sunEventUrl, moonEventUrl } from './calendar.js';
import { parseSelection, hasSelectionParams, withSelection, normalizePoint, formatPoint } from './urlstate.js';
import { createFinder, suggestPlaces, dropOtherHouses, matchStreets, houseNumberIn, zoomForPlace, MIN_SUGGEST_CHARS } from './search.js';

const DEFAULT_CENTER = [35.9134, -79.0548]; // Franklin St, Chapel Hill NC
const DEFAULT_ZOOM = 15;
const EXTENSION_M = 250; // how far past each end to draw the dashed bearing line

const statusEl = document.getElementById('status');
const streetInfoEl = document.getElementById('street-info');
const streetNameEl = document.getElementById('street-name');
const streetMetaEl = document.getElementById('street-meta');
const resultsEl = document.getElementById('results');
const resultsBody = document.querySelector('#results-table tbody');
const arcWrapEl = document.getElementById('arc-diagram-wrap');
const arcSvg = document.getElementById('arc-diagram');
const manualModeBtn = document.getElementById('manual-mode-btn');
const cancelManualBtn = document.getElementById('cancel-manual-btn');
const nextSunEl = document.getElementById('next-sun');
const locateBtn = document.getElementById('locate-btn');
const manualHint = document.getElementById('manual-hint');
const layoutEl = document.getElementById('layout');
const panelToggleBtn = document.getElementById('panel-toggle');
const moonResultsEl = document.getElementById('moon-results');
const moonSummaryEl = document.getElementById('moon-summary');
const moonBody = document.querySelector('#moon-table tbody');
const moonToleranceSel = document.getElementById('moon-tolerance');
const panelEl = document.getElementById('panel');
const copyLinkBtn = document.getElementById('copy-link-btn');
const copyLinkField = document.getElementById('copy-link-field');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const searchBtn = document.getElementById('search-btn');
const searchOutput = document.getElementById('search-output');
const searchMessage = document.getElementById('search-message');
const searchList = document.getElementById('search-list');

const MOON_ROWS_SHOWN = 10;
// Remembered so the tolerance selector can rescan without a fresh map click.
let currentSelection = null;

const map = L.map('map').setView(DEFAULT_CENTER, DEFAULT_ZOOM);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  maxZoom: 19,
}).addTo(map);

let runLayerGroup = L.layerGroup().addTo(map);
let manualMode = false;
let manualPoints = [];

function setStatus(message, isError = false) {
  statusEl.textContent = message || '';
  statusEl.classList.toggle('error', isError);
}

function destPoint(lat, lon, bearingDeg, distanceM) {
  const R = 6371000;
  const brng = bearingDeg * (Math.PI / 180);
  const lat1 = lat * (Math.PI / 180);
  const lon1 = lon * (Math.PI / 180);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(distanceM / R) + Math.cos(lat1) * Math.sin(distanceM / R) * Math.cos(brng));
  const lon2 =
    lon1 + Math.atan2(Math.sin(brng) * Math.sin(distanceM / R) * Math.cos(lat1), Math.cos(distanceM / R) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: lat2 * (180 / Math.PI), lon: lon2 * (180 / Math.PI) };
}

function drawRun(run) {
  runLayerGroup.clearLayers();
  const latlngs = run.polyline.map((p) => [p.lat, p.lon]);
  L.polyline(latlngs, { color: '#c0392b', weight: 4 }).addTo(runLayerGroup);

  const first = run.polyline[0];
  const last = run.polyline[run.polyline.length - 1];
  const beyondStart = destPoint(first.lat, first.lon, (run.bearingDeg + 180) % 360, EXTENSION_M);
  const beyondEnd = destPoint(last.lat, last.lon, run.bearingDeg, EXTENSION_M);

  L.polyline(
    [
      [beyondStart.lat, beyondStart.lon],
      [first.lat, first.lon],
    ],
    { color: '#c0392b', weight: 2, dashArray: '6 6', opacity: 0.6 }
  ).addTo(runLayerGroup);
  L.polyline(
    [
      [last.lat, last.lon],
      [beyondEnd.lat, beyondEnd.lon],
    ],
    { color: '#c0392b', weight: 2, dashArray: '6 6', opacity: 0.6 }
  ).addTo(runLayerGroup);

  map.fitBounds(latlngs, { padding: [40, 40] });
}

const COMPASS = [
  'north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast',
  'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest',
];
const compassName = (bearing) => COMPASS[Math.round(bearing / 22.5) % 16];

/** The share of a street's length that points more than BEND_DEG away from
 * its overall bearing. One short kink at the end shouldn't raise a warning. */
const BEND_DEG = 3;
const BEND_SHARE = 0.2;
function bentShare({ polyline, bearingDeg }) {
  let total = 0;
  let bent = 0;
  for (let i = 1; i < polyline.length; i++) {
    const length = map.distance(polyline[i - 1], polyline[i]);
    const off = Math.abs(((bearingBetween(polyline[i - 1], polyline[i]) - bearingDeg + 540) % 360) - 180);
    total += length;
    if (off > BEND_DEG) bent += length;
  }
  return total ? bent / total : 0;
}

function describeRun(run) {
  const far = (run.bearingDeg + 180) % 360;
  const parts = [`Runs ${compassName(run.bearingDeg)} to ${compassName(far)} (${run.bearingDeg.toFixed(1)}° / ${far.toFixed(1)}°)`];
  if (run.lengthM != null) parts.push(`${(run.lengthM / 1000).toFixed(2)} km`);
  const text = parts.join(', ');
  return bentShare(run) > BEND_SHARE
    ? `${text}. This stretch bends, so dates are for its overall direction. For one part of it, place two points manually.`
    : text;
}

function formatCase(caseResult, timeZone) {
  if (caseResult.none) return { text: '—', unachievable: true, missText: null };
  if (caseResult.noSunEvent) {
    return { text: 'no sunrise/sunset that day (polar)', unachievable: true, missText: null };
  }
  if (caseResult.achievable) {
    return { text: formatLocal(caseResult.date, timeZone), unachievable: false, missText: null };
  }
  const closest = caseResult.date ? formatLocal(caseResult.date, timeZone) : 'n/a';
  return {
    text: 'never aligns',
    unachievable: true,
    missText: `closest: ${closest} (off by ${caseResult.missDegrees.toFixed(1)}°)`,
  };
}

// Sunrise can only ever line up with whichever end of the street points
// east-ish, and sunset with whichever points west-ish -- the achievable arc
// is always well under 180 deg wide, so both ends can never qualify. Showing
// all four combinations therefore meant two rows that were guaranteed to read
// "never". Pick the end that can actually work and show only that.
function pickEnd(nearCase, farCase) {
  if (nearCase.achievable !== farCase.achievable) return nearCase.achievable ? 'near' : 'far';
  const nearMiss = nearCase.missDegrees ?? Infinity;
  const farMiss = farCase.missDegrees ?? Infinity;
  return nearMiss <= farMiss ? 'near' : 'far';
}

function renderResults(run, scan, timeZone, tzGuessed) {
  resultsBody.innerHTML = '';

  const near = run.bearingDeg;
  const far = (run.bearingDeg + 180) % 360;
  const pick = (event) => {
    const end = pickEnd(scan.standard[`${event}Near`], scan.standard[`${event}Far`]);
    return {
      bearing: end === 'near' ? near : far,
      standard: scan.standard[`${event}${end === 'near' ? 'Near' : 'Far'}`],
      fullDisk: scan.fullDisk[`${event}${end === 'near' ? 'Near' : 'Far'}`],
    };
  };

  const rows = ['sunrise', 'sunset'].flatMap((event) => {
    const { bearing, standard, fullDisk } = pick(event);
    const convention = event === 'sunrise' ? 'rise' : 'set';
    const looking = `looking ${bearing.toFixed(0)}°`;
    // One row per crossing direction, so both conventions in a row describe
    // the same alignment even when one of them has just passed.
    const dates = ['clockwise', 'counterclockwise']
      .map((turning) => {
        const find = (c) => c.crossings?.find((x) => x.turning === turning);
        return { standard: find(standard), fullDisk: find(fullDisk) };
      })
      .filter((d) => d.standard || d.fullDisk)
      .sort((x, y) => (x.standard || x.fullDisk).date - (y.standard || y.fullDisk).date);
    if (dates.length === 0) {
      const label = `${event === 'sunrise' ? 'Sunrise' : 'Sunset'}, ${looking}`;
      return [{ label, standard, fullDisk, bearing, convention }];
    }
    const cell = (scanCase, crossing) =>
      crossing ? { achievable: true, ...crossing } : scanCase.achievable ? { none: true } : scanCase;
    return dates.map((d, i) => ({
      label: `${dates.length > 1 ? ['1st', '2nd'][i] : 'Next'} ${event}, ${looking}`,
      standard: cell(standard, d.standard),
      fullDisk: cell(fullDisk, d.fullDisk),
      bearing,
      convention,
    }));
  });

  const upcoming = rows
    .flatMap((row) => [row.standard, row.fullDisk].filter((c) => c.achievable).map((c) => ({ date: c.date, row })))
    .sort((a, b) => a.date - b.date)[0];
  nextSunEl.hidden = !upcoming;
  if (upcoming) {
    const { date, row } = upcoming;
    const event = row.convention === 'rise' ? 'sunrise' : 'sunset';
    nextSunEl.textContent = `Next: ${event}, ${formatLocal(date, timeZone)}, looking ${compassName(row.bearing)}`;
  }

  for (const row of rows) {
    const tr = document.createElement('tr');
    const std = formatCase(row.standard, timeZone);
    const full = formatCase(row.fullDisk, timeZone);
    if (std.unachievable && full.unachievable) tr.classList.add('unachievable');

    const cellHtml = (info, caseResult) => {
      const link =
        caseResult.achievable && caseResult.date
          ? ' ' +
            calLinkHtml(
              sunEventUrl({
                run,
                streetName: run.isManual ? null : run.name,
                at: caseResult.date,
                bearing: row.bearing,
                localTimeText: info.text,
                convention: row.convention,
              })
            )
          : '';
      return `${info.text}${link}${info.missText ? `<span class="miss">${info.missText}</span>` : ''}`;
    };

    tr.innerHTML = `<td>${row.label}</td><td>${cellHtml(std, row.standard)}</td><td>${cellHtml(full, row.fullDisk)}</td>`;
    resultsBody.appendChild(tr);
  }

  resultsEl.hidden = false;

  if (tzGuessed) {
    setStatus(`Could not determine the exact timezone for this location, so times are in your browser's timezone (${timeZone}).`, true);
  } else {
    setStatus('');
  }
}

function escapeAttr(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function calLinkHtml(url) {
  return (
    `<a class="cal-link" href="${escapeAttr(url)}" target="_blank" rel="noopener"` +
    ` title="Add to Google Calendar">+cal</a>`
  );
}

function polarToXY(cx, cy, r, angleDeg) {
  const rad = (angleDeg - 90) * (Math.PI / 180); // 0deg = North = up
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx, cy, r, fromDeg, toDeg) {
  const p1 = polarToXY(cx, cy, r, fromDeg);
  const p2 = polarToXY(cx, cy, r, toDeg);
  let sweep = toDeg - fromDeg;
  if (sweep < 0) sweep += 360;
  const largeArc = sweep > 180 ? 1 : 0;
  return `M ${p1.x} ${p1.y} A ${r} ${r} 0 ${largeArc} 1 ${p2.x} ${p2.y}`;
}

/**
 * A small SVG disk showing how the moon actually looks at this phase.
 *
 * The lit region is bounded by the outer limb on one side and the terminator
 * on the other. The terminator projects to a half-ellipse whose horizontal
 * semi-axis is r*|2k-1| (zero at quarter phase, growing to r at new/full), so
 * one circular arc plus one elliptical arc draws every phase.
 *
 * Orientation is the naked-eye view: waxing moons are lit on the right from
 * the northern hemisphere and on the left from the southern, hence the flip.
 * (The true tilt also rotates with the moon's position in the sky; this is
 * the conventional upright depiction, not a rendering of that.)
 */
function moonPhaseSvg(fraction, waxing, southernHemisphere) {
  const size = 16;
  const c = size / 2;
  const r = 6.5;
  const litOnRight = southernHemisphere ? !waxing : waxing;
  const rx = Math.abs(2 * fraction - 1) * r;

  const limbSweep = litOnRight ? 1 : 0;
  // Gibbous: terminator bulges away from the lit limb. Crescent: it cuts back
  // toward the lit limb.
  const termSweep = fraction > 0.5 === litOnRight ? 1 : 0;
  const path =
    `M ${c} ${c - r} A ${r} ${r} 0 0 ${limbSweep} ${c} ${c + r} ` +
    `A ${rx} ${r} 0 0 ${termSweep} ${c} ${c - r} Z`;

  return (
    `<svg class="moon-icon" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">` +
    `<circle cx="${c}" cy="${c}" r="${r}" fill="#2b2f3a" />` +
    `<path d="${path}" fill="#f2d675" />` +
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#9aa0ad" stroke-width="0.5" />` +
    `</svg>`
  );
}

function renderMoonResults(moonScan, timeZone, lat, run) {
  moonBody.innerHTML = '';

  const total = moonScan.events.length;
  if (total === 0) {
    const best = moonScan.best;
    moonSummaryEl.innerHTML = best
      ? `No moonrise or moonset comes within ${moonScan.toleranceDeg}&deg; of this street in the
         next 12 months. The closest is <strong>${formatLocal(best.time, timeZone)}</strong>,
         off by ${Math.abs(best.missDeg).toFixed(1)}&deg;.`
      : 'No moonrise or moonset events found for this location.';
    moonResultsEl.hidden = false;
    return;
  }

  const bestQuality = moonScan.events.reduce((a, b) => (b.quality > a.quality ? b : a));
  // The pick of the bunch is called out here rather than left to the star
  // alone, because it can easily fall outside the rows we render.
  moonSummaryEl.innerHTML =
    `<strong>${total}</strong> aligned moonrise${total === 1 ? '' : 's'}/moonset${total === 1 ? '' : 's'}
     in the next 12 months${total > MOON_ROWS_SHOWN ? ` (showing the first ${MOON_ROWS_SHOWN})` : ''}.
     <br />&starf; Best: <strong>${formatLocal(bestQuality.time, timeZone)}</strong> --
     ${moonPhaseSvg(bestQuality.illuminatedFraction, bestQuality.waxing, lat < 0)}
     ${Math.round(bestQuality.illuminatedFraction * 100)}% ${bestQuality.phaseName},
     ${bestQuality.visibility}, off by ${Math.abs(bestQuality.missDeg).toFixed(2)}&deg;.`;

  for (const ev of moonScan.events.slice(0, MOON_ROWS_SHOWN)) {
    const tr = document.createElement('tr');
    // Dim what isn't worth going outside for: a sliver of moon, or a sky too
    // bright to see it against.
    if (ev.illuminatedFraction < 0.25 || ev.visibility === 'daylight') tr.classList.add('poor');
    if (ev === bestQuality) tr.classList.add('best');

    const dirLabel = `${ev.type === 'rise' ? 'Moonrise' : 'Moonset'} ${ev.targetBearing.toFixed(0)}&deg;`;
    const star = ev === bestQuality ? '&starf; ' : '';
    const pct = Math.round(ev.illuminatedFraction * 100);

    const localTimeText = formatLocal(ev.time, timeZone);
    const calLink = calLinkHtml(
      moonEventUrl({ run, streetName: run.isManual ? null : run.name, event: ev, localTimeText })
    );

    tr.innerHTML =
      `<td>${star}${localTimeText} ${calLink}</td>` +
      `<td>${dirLabel}</td>` +
      `<td>${Math.abs(ev.missDeg).toFixed(2)}&deg;</td>` +
      `<td>${moonPhaseSvg(ev.illuminatedFraction, ev.waxing, lat < 0)} ${pct}% ${ev.phaseName}` +
      `<span class="miss">${ev.visibility}</span></td>`;
    moonBody.appendChild(tr);
  }

  moonResultsEl.hidden = false;
}

function renderArcDiagram(lat, bearingDeg, moonArc) {
  const cx = 110;
  const cy = 110;
  const r = 90;

  const rMoon = r + 10; // moon arcs sit outside the sun's, since they are wider
  const riseArc = achievableArc(lat, ALT_STANDARD).rise;
  const setArc = achievableArc(lat, ALT_STANDARD).set;

  const parts = [];
  parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#ccc" stroke-width="1" />`);
  parts.push(`<text x="${cx}" y="${cy - rMoon - 6}" text-anchor="middle" font-size="10" fill="#555">N</text>`);

  if (moonArc?.rise) {
    parts.push(`<path d="${arcPath(cx, cy, rMoon, moonArc.rise.min, moonArc.rise.max)}" fill="none" stroke="#e67e22" stroke-width="4" opacity="0.25" />`);
  }
  if (moonArc?.set) {
    parts.push(`<path d="${arcPath(cx, cy, rMoon, moonArc.set.min, moonArc.set.max)}" fill="none" stroke="#2980b9" stroke-width="4" opacity="0.25" />`);
  }
  if (riseArc) {
    parts.push(`<path d="${arcPath(cx, cy, r, riseArc.min, riseArc.max)}" fill="none" stroke="#e67e22" stroke-width="6" opacity="0.6" />`);
  }
  if (setArc) {
    parts.push(`<path d="${arcPath(cx, cy, r, setArc.min, setArc.max)}" fill="none" stroke="#2980b9" stroke-width="6" opacity="0.6" />`);
  }

  for (const b of [bearingDeg, (bearingDeg + 180) % 360]) {
    const p = polarToXY(cx, cy, rMoon, b);
    parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" stroke="#c0392b" stroke-width="2" stroke-dasharray="4 3" />`);
  }
  parts.push(`<circle cx="${cx}" cy="${cy}" r="2" fill="#333" />`);

  arcSvg.innerHTML = parts.join('\n');
  arcWrapEl.hidden = false;
}

// The street lookup depends on public Overpass servers, which can stall for
// the full ~33s endpoint budget before failing. Without a hint, a slow lookup
// is indistinguishable from a broken page.
const SLOW_LOOKUP_HINT_MS = 5000;

// Debug panel: shows each server the street lookup tries, with timings.
// Toggled by a checkbox (remembered per browser) or ?debug in the URL.
const debugToggle = document.getElementById('debug-toggle');
const debugLogEl = document.getElementById('debug-log');
let debugT0 = 0;
let debugTicker = null;

function readDebugPref() {
  if (new URLSearchParams(location.search).has('debug')) return true;
  try { return localStorage.getItem('streetHengeDebug') === '1'; } catch { return false; }
}
debugToggle.checked = readDebugPref();
debugLogEl.hidden = !debugToggle.checked;
debugToggle.addEventListener('change', () => {
  debugLogEl.hidden = !debugToggle.checked;
  try { localStorage.setItem('streetHengeDebug', debugToggle.checked ? '1' : '0'); } catch { /* private mode */ }
});

function debugLog(message) {
  const line = document.createElement('div');
  line.textContent = `+${((performance.now() - debugT0) / 1000).toFixed(1)}s  ${message}`;
  debugLogEl.querySelector('.debug-lines').appendChild(line);
}

function startDebugLog(lat, lon) {
  debugT0 = performance.now();
  debugLogEl.querySelector('.debug-lines').replaceChildren();
  debugLog(`Click at ${lat.toFixed(5)}, ${lon.toFixed(5)}`);
  // A live elapsed counter, so a stalled request visibly isn't a frozen page.
  const elapsedEl = debugLogEl.querySelector('.debug-elapsed');
  clearInterval(debugTicker);
  debugTicker = setInterval(() => {
    elapsedEl.textContent = `waiting... ${((performance.now() - debugT0) / 1000).toFixed(0)}s`;
  }, 500);
}

function stopDebugTicker() {
  clearInterval(debugTicker);
  debugLogEl.querySelector('.debug-elapsed').textContent = '';
}

function hideResults() {
  streetInfoEl.hidden = true;
  resultsEl.hidden = true;
  moonResultsEl.hidden = true;
  arcWrapEl.hidden = true;
}

// Bumped whenever a pending lookup stops mattering (another click, Back, a
// search, manual mode), so its late answer can't replace what's on screen.
let lookupSeq = 0;
// Streets already looked up, so Back and Forward don't ask the servers again.
const runCache = new Map();

function cancelLookup() {
  lookupSeq += 1;
  stopDebugTicker();
}

async function handleStreetSelection({ lat, lon }) {
  cancelLookup();
  const seq = lookupSeq;
  const isCurrent = () => seq === lookupSeq;
  setStatus('Finding street...');
  hideResults();
  openPanelForSelection();
  // Mark the spot while waiting; on a phone the panel may just have covered it.
  runLayerGroup.clearLayers();
  L.circleMarker([lat, lon], { radius: 7, color: '#c0392b', weight: 2 }).addTo(runLayerGroup);
  if (!map.getBounds().contains([lat, lon])) map.panTo([lat, lon]);

  startDebugLog(lat, lon);
  const slowHintTimer = setTimeout(() => {
    if (!isCurrent()) return;
    setStatus('Still finding the street. The map data server is slow right now. ' +
      'You can keep waiting, or use "Place two points manually" instead.');
  }, SLOW_LOOKUP_HINT_MS);

  try {
    const key = formatPoint({ lat, lon });
    const run = runCache.get(key) ??
      (await findStreetAt(lat, lon, { onLog: (message) => { if (isCurrent()) debugLog(message); } }));
    runCache.set(key, run);
    if (isCurrent()) presentRun(run, lat, lon);
  } catch (err) {
    if (!isCurrent()) return;
    debugLog(`Gave up: ${err.message}`);
    setStatus(`${err.message} You can try "Place two points manually" instead.`, true);
  } finally {
    clearTimeout(slowHintTimer);
    if (isCurrent()) stopDebugTicker();
  }
}

function presentManualRun(p1, p2) {
  cancelLookup();
  openPanelForSelection();
  const bearingDeg = bearingBetween(p1, p2);
  const run = {
    polyline: [p1, p2],
    name: 'Manually placed line',
    isManual: true,
    bearingDeg,
    lengthM: null,
    maxDeviationDeg: 0,
  };
  presentRun(run, p1.lat, p1.lon);
}

function presentRun(run, lat, lon) {
  drawRun(run);
  currentSelection = { run, lat, lon };

  streetNameEl.textContent = run.name || '(unnamed street)';
  streetMetaEl.textContent = describeRun(run);
  streetInfoEl.hidden = false;
  resetCopyLink();

  const { timeZone, guessed } = timezoneFor(lat, lon);
  const startDate = new Date();
  // A few days over a year, so an alignment earlier today still shows its next date.
  const scan = scanAlignments({ lat, lon, bearing: run.bearingDeg, startDate, days: 370 });
  const moonScan = scanMoonAlignments({
    lat,
    lon,
    bearing: run.bearingDeg,
    startDate,
    days: 366,
    toleranceDeg: Number(moonToleranceSel.value),
  });

  renderResults(run, scan, timeZone, guessed);
  renderMoonResults(moonScan, timeZone, lat, run);
  renderArcDiagram(lat, run.bearingDeg, moonScan.achievableArc);
}

function enterManualMode() {
  cancelLookup();
  manualMode = true;
  map.getContainer().classList.add('placing-points');
  map.getContainer().classList.remove('over-street');
  manualPoints = [];
  manualModeBtn.hidden = true;
  cancelManualBtn.hidden = false;
  manualHint.hidden = false;
  setStatus('Click the first point along the street.');
}

function exitManualMode() {
  manualMode = false;
  map.getContainer().classList.remove('placing-points');
  manualPoints = [];
  manualModeBtn.hidden = false;
  cancelManualBtn.hidden = true;
  manualHint.hidden = true;
}

manualModeBtn.addEventListener('click', enterManualMode);
cancelManualBtn.addEventListener('click', () => {
  exitManualMode();
  setStatus('');
});

moonToleranceSel.addEventListener('change', () => {
  if (!currentSelection) return;
  const { run, lat, lon } = currentSelection;
  presentRun(run, lat, lon);
});

function setPanelHidden(hidden) {
  layoutEl.classList.toggle('panel-hidden', hidden);
  panelToggleBtn.textContent = hidden ? 'Show panel' : 'Hide panel';
  panelToggleBtn.setAttribute('aria-expanded', String(!hidden));
}

panelToggleBtn.addEventListener('click', () => {
  setPanelHidden(!layoutEl.classList.contains('panel-hidden'));
});

// Leaflet doesn't notice a CSS-only resize of its container on its own.
new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());

// Picking a street is asking for its results, so bring the panel back if it
// was hidden, and start at the top. On phones the class also gives the panel
// its share of the screen (see style.css); the map has to know its new size
// right away, or the street gets centered in the old one.
function openPanelForSelection() {
  document.body.classList.add('has-selection');
  setPanelHidden(false);
  panelEl.scrollTop = 0;
  map.invalidateSize({ animate: false });
}

// --- Hand cursor over streets ----------------------------------------------
// Streets come from the same tiles the click lookup uses, so hovering also
// warms the browser's cache for the click. mousemove with a real mouse only:
// phones have no cursor and shouldn't download tiles for one.
const HOVER_MIN_ZOOM = 14;
const HOVER_REACH_PX = 8;
const HOVER_REACH_M = 7; // about half a street's width, for when that's more than 8 px
const TILES_KEPT = 30;
const streetTiles = new Map(); // "x/y" -> { ways, ready }; ways is empty until loaded

/** Starts loading a tile's streets if needed. `ready` never rejects: hover
 * and suggestions are extras, and the click lookup has its own fallbacks. */
function streetTile({ x, y }) {
  const key = `${x}/${y}`;
  let tile = streetTiles.get(key);
  if (!tile) {
    tile = { ways: [] };
    tile.ready = loadTileWays({ x, y }).then(
      (ways) => { tile.ways = ways; },
      () => { streetTiles.delete(key); },
    );
    streetTiles.set(key, tile);
    if (streetTiles.size > TILES_KEPT) streetTiles.delete(streetTiles.keys().next().value);
  }
  return tile;
}

let hoverPoint = null;
let hoverFrame = 0;

function updateHover() {
  hoverFrame = 0;
  let overStreet = false;
  if (hoverPoint && !manualMode && map.getZoom() >= HOVER_MIN_ZOOM) {
    const { lat, lng: lon } = hoverPoint.wrap();
    const tile = tileAt(lat, lon);
    const known = streetTiles.has(`${tile.x}/${tile.y}`);
    const { ways, ready } = streetTile(tile);
    if (!known) ready.then(updateHover);
    const nearest = nearestWay(ways, { lat, lon });
    const metersPerPixel = (40075017 * Math.cos((lat * Math.PI) / 180)) / 2 ** (map.getZoom() + 8);
    overStreet = !!nearest && nearest.distanceM <= Math.max(HOVER_REACH_M, HOVER_REACH_PX * metersPerPixel);
  }
  map.getContainer().classList.toggle('over-street', overStreet);
}

if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
  map.on('mousemove', (e) => {
    hoverPoint = e.latlng;
    hoverFrame ||= requestAnimationFrame(updateHover);
  });
  map.on('mouseout', () => { hoverPoint = null; });
}

map.on('click', (e) => {
  hideSearchOutput();
  const point = normalizePoint({ lat: e.latlng.lat, lon: e.latlng.lng });
  if (manualMode) {
    // A double tap lands twice on one spot, which gives no direction.
    if (manualPoints.length === 1 &&
        map.latLngToContainerPoint([manualPoints[0].lat, manualPoints[0].lon]).distanceTo(e.containerPoint) < 8) {
      setStatus('That is too close to the first point. Click farther along the street.');
      return;
    }
    manualPoints.push(point);
    if (manualPoints.length === 1) {
      runLayerGroup.clearLayers();
      L.circleMarker([point.lat, point.lon], { radius: 7, color: '#c0392b', weight: 2 }).addTo(runLayerGroup);
      setStatus('Click the second point along the street.');
      return;
    }
    const [p1, p2] = manualPoints;
    exitManualMode();
    pushSelection({ kind: 'manual', p1, p2 });
    presentManualRun(p1, p2);
    return;
  }
  pushSelection({ kind: 'street', point, zoom: map.getZoom() });
  handleStreetSelection(point);
});

// --- Shareable links -------------------------------------------------------

function pushSelection(selection) {
  const search = withSelection(location.search, selection);
  if (search === location.search) return; // same spot again: no extra Back step
  history.pushState(null, '', location.pathname + search + location.hash);
}

function clearSelection() {
  cancelLookup();
  exitManualMode();
  hideResults();
  currentSelection = null;
  runLayerGroup.clearLayers();
  document.body.classList.remove('has-selection');
  setStatus('');
}

/** Shows whatever the URL says: on page load, and on Back and Forward. */
function applyUrl() {
  const selection = parseSelection(location.search);
  clearSelection();
  if (selection?.kind === 'manual') {
    presentManualRun(selection.p1, selection.p2);
  } else if (selection?.kind === 'street') {
    const { point, zoom } = selection;
    map.setView([point.lat, point.lon], zoom, { animate: false });
    handleStreetSelection(point);
  } else if (hasSelectionParams(location.search)) {
    setStatus("This link's location isn't valid, so here is the default map. Click a street to start.", true);
  }
}

window.addEventListener('popstate', applyUrl);

function resetCopyLink() {
  copyLinkBtn.textContent = 'Copy link to this street';
  copyLinkField.hidden = true;
}

// navigator.clipboard only exists on https and localhost, and can be refused.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.readOnly = true; // keeps the phone keyboard down
    area.className = 'offscreen';
    document.body.appendChild(area);
    area.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { area.remove(); }
  }
}

copyLinkBtn.addEventListener('click', async () => {
  // Only the selection: ?debug and the like are the sender's own business.
  const link = location.origin + location.pathname + withSelection('', parseSelection(location.search));
  if (await copyText(link)) {
    copyLinkBtn.textContent = 'Link copied';
    setTimeout(() => { copyLinkBtn.textContent = 'Copy link to this street'; }, 2000);
  } else {
    resetCopyLink();
    copyLinkField.value = link;
    copyLinkField.hidden = false;
    copyLinkField.focus();
    copyLinkField.select();
  }
});

// --- Place search ----------------------------------------------------------

const SUGGEST_DELAY_MS = 250;
const findPlaces = createFinder();
let suggestTimer = null;
let suggestAbort = null;
let activeOption = -1;

const mapCenter = () => ({ lat: map.getCenter().lat, lon: map.getCenter().wrap().lng });

/** The 3x3 block of tiles around a point (roughly 3 km each way in the US),
 * nearest first. */
function tilesAround({ lat, lon }) {
  const center = tileAt(lat, lon);
  const block = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ x: center.x + dx, y: center.y + dy })));
  const n = 2 ** 14;
  const fx = ((lon + 180) / 360) * n;
  const fy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const away = (t) => Math.hypot(t.x + 0.5 - fx, t.y + 0.5 - fy);
  return block.sort((a, b) => away(a) - away(b));
}

async function nearbyStreets(query, near) {
  if (map.getZoom() < 11) return []; // no particular neighborhood in view
  const around = tilesAround(near);
  // Phones may be on mobile data: get the nearest four, the rest only if needed.
  const steps = window.matchMedia('(pointer: coarse)').matches ? [4, around.length] : [around.length];
  for (const count of steps) {
    const tiles = around.slice(0, count).map(streetTile);
    await Promise.all(tiles.map((tile) => tile.ready));
    const found = matchStreets(query, tiles.flatMap((tile) => tile.ways), near);
    if (found.length) return found;
  }
  return [];
}

function cancelSuggestions() {
  clearTimeout(suggestTimer);
  suggestAbort?.abort();
}

function setActiveOption(index) {
  const options = [...searchList.querySelectorAll('button')];
  activeOption = options.length ? (index + options.length) % options.length : -1;
  options.forEach((option, i) => option.classList.toggle('active', i === activeOption));
  options[activeOption]?.scrollIntoView({ block: 'nearest' });
}

function hideSearchOutput() {
  searchOutput.hidden = true;
}

function showSearchOutput(message, places = []) {
  activeOption = -1;
  searchMessage.textContent = message;
  searchMessage.hidden = !message;
  searchList.replaceChildren(...places.map((place) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = place.name;
    button.addEventListener('click', () => goToPlace(place));
    const item = document.createElement('li');
    item.appendChild(button);
    return item;
  }));
  searchOutput.hidden = false;
}

function goToPlace(place) {
  cancelSuggestions();
  hideSearchOutput();
  searchInput.blur(); // puts the phone keyboard away
  // The old street's results would be misleading next to a different town.
  // Two-point mode survives, since searching is how you'd get to the street.
  const wasManual = manualMode;
  pushSelection(null);
  clearSelection();
  if (wasManual) enterManualMode();
  else setStatus(`Showing ${place.name}. Now click a street.`);
  map.invalidateSize({ animate: false });

  const zoom = zoomForPlace(place);
  if (zoom === null) map.fitBounds(place.bounds);
  else map.setView([place.lat, place.lon], zoom);
}

searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = searchInput.value.trim();
  if (!query || searchBtn.disabled) return;
  cancelSuggestions();
  if (!searchOutput.hidden && activeOption >= 0) {
    searchList.querySelectorAll('button')[activeOption].click();
    return;
  }
  searchBtn.disabled = true;
  showSearchOutput('Searching...');
  try {
    const streets = houseNumberIn(query) ? await nearbyStreets(query, mapCenter()) : [];
    const { places, sure } = await findPlaces(query, mapCenter(), streets);
    if (searchInput.value.trim() !== query) return; // typed on since
    if (places.length === 0) {
      showSearchOutput(`Nothing found for "${query}". Check the spelling, or add a city or country.`);
    } else if (places.length === 1 && sure) {
      goToPlace(places[0]);
    } else {
      searchInput.blur();
      showSearchOutput(sure ? 'Which one?' : 'No exact match. Did you mean:', places);
    }
  } catch (err) {
    showSearchOutput(err.message);
  } finally {
    searchBtn.disabled = false;
  }
});

searchInput.addEventListener('input', () => {
  cancelSuggestions();
  hideSearchOutput();
  const query = searchInput.value.trim();
  if (query.length < MIN_SUGGEST_CHARS) return;
  suggestTimer = setTimeout(async () => {
    const abort = new AbortController();
    suggestAbort = abort;
    const near = mapCenter();
    let streets = [];
    let places = [];
    // Whichever source answers first shows first; an exact house leads.
    const show = () => {
      if (abort.signal.aborted || activeOption >= 0) return; // don't shuffle under the arrow keys
      const all = houseNumberIn(query) ? [...places, ...streets] : [...streets.slice(0, 2), ...places];
      if (all.length) showSearchOutput('', all.slice(0, 6));
    };
    nearbyStreets(query, near).then((found) => { streets = found; show(); });
    try {
      places = dropOtherHouses(query, await suggestPlaces(query, { near, signal: abort.signal }));
      show();
    } catch { /* suggestions are optional; the Search button still works */ }
  }, SUGGEST_DELAY_MS);
});

searchInput.addEventListener('keydown', (e) => {
  if (searchOutput.hidden || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault();
  if (e.key === 'ArrowDown') setActiveOption(activeOption + 1);
  else setActiveOption(activeOption < 0 ? -1 : activeOption - 1);
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  cancelSuggestions();
  hideSearchOutput();
});
document.addEventListener('pointerdown', (e) => {
  if (!searchForm.contains(e.target)) hideSearchOutput();
});

// --- Starting points --------------------------------------------------------

document.getElementById('examples').addEventListener('click', (e) => {
  const link = e.target.closest('a');
  if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  history.pushState(null, '', location.pathname + withSelection(location.search, parseSelection(link.search)) + location.hash);
  applyUrl();
});

// Browsers only offer location on https (and localhost).
if (window.isSecureContext && navigator.geolocation) {
  locateBtn.hidden = false;
  locateBtn.addEventListener('click', () => {
    locateBtn.disabled = true;
    setStatus('Finding your location...');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        locateBtn.disabled = false;
        goToPlace({ name: 'your location', lat: coords.latitude, lon: coords.longitude, rank: 26, bounds: null });
      },
      (err) => {
        locateBtn.disabled = false;
        setStatus(err.code === err.PERMISSION_DENIED
          ? 'Location is turned off for this site. You can search for a place instead.'
          : "Couldn't find your location. You can search for a place instead.", true);
      },
      { timeout: 10000, maximumAge: 60000 },
    );
  });
}

applyUrl();
