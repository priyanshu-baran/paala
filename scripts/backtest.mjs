// Backtest on last winter (1 Dec 2025 – 15 Feb 2026): would Paala have warned the evening before?
//
// For every place and night:
//   Paala's forecast = Open-Meteo Previous Runs API, the value forecast 24 hours ahead
//                      (a little harder than the real 4 PM forecast, which is 6–16 hours ahead).
//                      Falls back to the Historical Forecast API if that fails (recorded in the output).
//   What happened    = Open-Meteo Historical Weather API (reanalysis of what the weather actually did).
// The same frost rule (src/lib/frost-rule.mjs) is applied to both, for 10 PM–8 AM India time.
// Plus "anchor" nights: real frost reports from the news, checked one by one.
//
// Run: npm run backtest   ->  writes backtest/results.json (shown in the dashboard's Backtest tab)
// Needs only internet access (no AWS). About 16 requests in total.
import { mkdir, writeFile } from 'node:fs/promises';
import {
  toHours, hoursInWindow, assessNight, THRESHOLDS,
} from '../src/lib/frost-rule.mjs';

const START = '2025-12-01'; // first night
const END = '2026-02-15'; // last night
const VARS = ['temperature_2m', 'dew_point_2m', 'cloud_cover', 'wind_speed_10m'];

const STATIONS = [
  { id: 'gurugram', name: 'Gurugram', state: 'Haryana', lat: 28.4595, lon: 77.0266 },
  { id: 'narnaul', name: 'Narnaul', state: 'Haryana', lat: 28.0444, lon: 76.1083 },
  { id: 'hisar', name: 'Hisar', state: 'Haryana', lat: 29.1492, lon: 75.7217 },
  { id: 'bathinda', name: 'Bathinda', state: 'Punjab', lat: 30.211, lon: 74.9455 },
  { id: 'amritsar', name: 'Amritsar', state: 'Punjab', lat: 31.634, lon: 74.8723 },
  { id: 'jalandhar', name: 'Jalandhar', state: 'Punjab', lat: 31.326, lon: 75.5762 },
  { id: 'fatehpur', name: 'Fatehpur (Sikar)', state: 'Rajasthan', lat: 27.9939, lon: 74.9573 },
  { id: 'agra', name: 'Agra', state: 'Uttar Pradesh', lat: 27.1767, lon: 78.0081 },
];

// Real frost reports from winter 2025-26. `night` is the evening before the reported morning.
const ANCHORS = [
  {
    night: '2026-01-11', station: 'gurugram', place: 'Gurugram', reportedMin: 0.6,
    reported: '0.6°C; frost on crops, grass and car windscreens (morning of 12 Jan)',
    source: 'Hindustan Times via Yahoo News', url: 'https://www.yahoo.com/news/articles/3-2c-delhi-wakes-coldest-115726743.html',
  },
  {
    night: '2026-01-11', station: 'bathinda', place: 'Bathinda', reportedMin: 0.6,
    reported: '0.6°C (morning of 12 Jan)',
    source: 'Millennium Post', url: 'https://www.magzter.com/de/stories/newspaper/Millennium-Post-Delhi/COLD-WAVE-TIGHTENS-GRIP-ACROSS-NORTH-INDIA',
  },
  {
    night: '2026-01-11', station: 'fatehpur', place: 'Fatehpur (Sikar)', reportedMin: -0.4,
    reported: '−0.4°C, below freezing (morning of 12 Jan)',
    source: 'Millennium Post', url: 'https://www.magzter.com/de/stories/newspaper/Millennium-Post-Delhi/COLD-WAVE-TIGHTENS-GRIP-ACROSS-NORTH-INDIA',
  },
  {
    night: '2026-01-11', station: 'narnaul', place: 'Narnaul', reportedMin: 1.2,
    reported: '1.2°C; farmers advised light irrigation for mustard (morning of 12 Jan)',
    source: 'The Tribune', url: 'https://www.tribuneindia.com/news/weather-report/near-zero-temperatures-freeze-rajasthan-haryana-gurugram-sees-frost-with-low-of-0-6-degree-celsius/',
  },
  {
    night: '2026-01-25', station: 'gurugram', place: 'Gurugram', reportedMin: 0.4,
    reported: '0.4°C; thick layer of ground frost (morning of 26 Jan)',
    source: 'OneIndia', url: 'https://www.oneindia.com/india/gurgaon-records-0-4-c-vehicles-coated-in-frost-delhi-ncr-may-see-light-drizzle-check-imd-weather-7978615.html',
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`HTTP ${res.status} ${body.reason ?? ''}`);
      return body;
    } catch (e) {
      if (attempt === 3) throw e;
      console.warn(`  retrying (${String(e).slice(0, 80)})`);
      await sleep(2000 * attempt);
    }
  }
}

const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const nights = [];
for (let d = START; d <= END; d = addDays(d, 1)) nights.push(d);
const common = (s) => `latitude=${s.lat}&longitude=${s.lon}&start_date=${START}&end_date=${addDays(END, 1)}`
  + '&timezone=Asia%2FKolkata&wind_speed_unit=kmh';

// Renames "temperature_2m_previous_day1" etc. back to the normal names the frost rule expects.
function normalise(hourly, suffix = '') {
  const out = { time: hourly.time };
  for (const v of VARS) out[v] = hourly[`${v}${suffix}`];
  if (!VARS.every((v) => Array.isArray(out[v]))) throw new Error('missing variables in response');
  const filled = out.temperature_2m.filter((x) => typeof x === 'number').length;
  if (filled < out.time.length * 0.5) throw new Error(`only ${filled}/${out.time.length} hours have data`);
  return out;
}

async function forecastHours(s) {
  try {
    const vars = VARS.map((v) => `${v}_previous_day1`).join(',');
    const j = await getJson(`https://previous-runs-api.open-meteo.com/v1/forecast?${common(s)}&hourly=${vars}`);
    return { method: 'previous_day1', hours: toHours(normalise(j.hourly, '_previous_day1')) };
  } catch (e) {
    console.warn(`  ${s.name}: Previous Runs API unavailable (${String(e).slice(0, 80)}), using Historical Forecast API`);
    const j = await getJson(`https://historical-forecast-api.open-meteo.com/v1/forecast?${common(s)}&hourly=${VARS.join(',')}`);
    return { method: 'historical_forecast', hours: toHours(normalise(j.hourly)) };
  }
}

async function observedHours(s) {
  const j = await getJson(`https://archive-api.open-meteo.com/v1/archive?${common(s)}&hourly=${VARS.join(',')}`);
  return toHours(normalise(j.hourly));
}

export function scoreCells(cellsByStation) {
  const all = Object.values(cellsByStation).flat().filter((c) => c.pred !== 'UNKNOWN' && c.obs !== 'UNKNOWN');
  const m = { hits: 0, misses: 0, falseAlarms: 0, correctNegatives: 0 };
  for (const c of all) {
    const p = c.pred === 'HIGH'; const o = c.obs === 'HIGH';
    if (p && o) m.hits += 1; else if (!p && o) m.misses += 1; else if (p && !o) m.falseAlarms += 1; else m.correctNegatives += 1;
  }
  const div = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
  const stations = Object.keys(cellsByStation).length || 1;
  return {
    total: all.length,
    ...m,
    pod: div(m.hits, m.hits + m.misses), // probability of detection: frost nights warned about
    far: div(m.falseAlarms, m.hits + m.falseAlarms), // false alarm ratio: alerts with no frost
    csi: div(m.hits, m.hits + m.misses + m.falseAlarms),
    alertsPerStation: Math.round(((m.hits + m.falseAlarms) / stations) * 10) / 10,
  };
}

// Forecast grid temperatures run warmer than a thermometer in an open field on clear, calm nights.
// Calibration: shift all temperature thresholds up by `offset` °C and see what that catches and costs.
export function calibrate(fcByStation, cells, anchors, offsets = [0, 1, 2, 3]) {
  const stations = Object.keys(fcByStation);
  return offsets.map((offset) => {
    const t = { ...THRESHOLDS, freezeC: THRESHOLDS.freezeC + offset, highC: THRESHOLDS.highC + offset, mediumC: THRESHOLDS.mediumC + offset };
    const shifted = {};
    for (const id of stations) {
      shifted[id] = cells[id].map((c) => {
        const w = { start: `${c.night}T22:00`, end: `${addDays(c.night, 1)}T08:00` };
        return { ...c, pred: assessNight(hoursInWindow(fcByStation[id], w), t).level };
      });
    }
    const all = Object.values(shifted).flat();
    const highN = all.filter((c) => c.pred === 'HIGH').length;
    const watchN = all.filter((c) => c.pred === 'MEDIUM').length;
    const anchorPreds = anchors.map((a) => shifted[a.station].find((c) => c.night === a.night)?.pred);
    const score = scoreCells(shifted);
    return {
      offset,
      reportedNightsAlerted: anchorPreds.filter((p) => p === 'HIGH').length,
      reportedNightsAlertedOrWatched: anchorPreds.filter((p) => p === 'HIGH' || p === 'MEDIUM').length,
      reportedNights: anchors.length,
      alertsPerPlace: Math.round((highN / stations.length) * 10) / 10,
      watchPerPlace: Math.round((watchN / stations.length) * 10) / 10,
      pod: score.pod, far: score.far, hits: score.hits, misses: score.misses, falseAlarms: score.falseAlarms,
      // What Paala would have done on each reported night, and every night (one letter per night: H/M/L/U),
      // so the dashboard can show results for whichever setting is in use.
      anchorPreds,
      cells: Object.fromEntries(stations.map((id) => [id, shifted[id].map((c) => c.pred[0]).join('')])),
    };
  });
}

async function main() {
  const cells = {};
  const fcByStation = {};
  const methods = new Set();
  for (const s of STATIONS) {
    console.log(`${s.name}…`);
    const [fc, obs] = [await forecastHours(s), await observedHours(s)];
    methods.add(fc.method);
    fcByStation[s.id] = fc.hours;
    cells[s.id] = nights.map((night) => {
      const w = { start: `${night}T22:00`, end: `${addDays(night, 1)}T08:00` };
      const p = assessNight(hoursInWindow(fc.hours, w));
      const o = assessNight(hoursInWindow(obs, w));
      return {
        night,
        pred: p.level, predMin: p.minTemp ?? null, predHour: p.coldestHour ?? null,
        obs: o.level, obsMin: o.minTemp ?? null,
      };
    });
    await sleep(500); // be gentle with the free API
  }

  const byStation = Object.fromEntries(STATIONS.map((s) => [s.id, scoreCells({ [s.id]: cells[s.id] })]));
  const overall = scoreCells(cells);
  const anchors = ANCHORS.map((a) => {
    const c = cells[a.station].find((x) => x.night === a.night);
    return { ...a, pred: c?.pred ?? 'UNKNOWN', predMin: c?.predMin ?? null, predHour: c?.predHour ?? null, obs: c?.obs, obsMin: c?.obsMin };
  });

  const biasItems = anchors.filter((a) => a.predMin != null && a.reportedMin != null)
    .map((a) => ({ night: a.night, place: a.place, forecastMin: a.predMin, reportedMin: a.reportedMin, bias: Math.round((a.predMin - a.reportedMin) * 10) / 10 }));
  const meanBias = biasItems.length ? Math.round((biasItems.reduce((n, b) => n + b.bias, 0) / biasItems.length) * 10) / 10 : null;
  const calibration = { anchorBias: { mean: meanBias, items: biasItems }, offsets: calibrate(fcByStation, cells, ANCHORS) };

  const usedPrevious = methods.has('previous_day1') && methods.size === 1;
  const result = {
    generatedAt: new Date().toISOString(),
    period: { start: START, end: END },
    method: {
      forecast: [...methods].join(','),
      forecastLabel: usedPrevious
        ? 'the forecast made 24 hours earlier (Open-Meteo Previous Runs API), a slightly harder test than the real 4 PM forecast'
        : 'archived short-range forecasts (Open-Meteo Historical Forecast API); the 24-hour-earlier forecast was not available for every place',
      truth: 'open-meteo-archive',
      truthLabel: 'reanalysis of what the weather actually did (Open-Meteo Historical Weather API), which is smoother than a real thermometer in a field',
      window: '22:00–08:00 IST',
      rule: 'frost rule v2 (src/lib/frost-rule.mjs)',
    },
    stations: STATIONS,
    nights,
    cells,
    metrics: { overall, byStation },
    anchors,
    calibration,
  };

  await mkdir('backtest', { recursive: true });
  await writeFile('backtest/results.json', JSON.stringify(result, null, 1));

  console.log('\n=============== BACKTEST ===============');
  console.log(`Forecast source: ${result.method.forecast}`);
  console.log(`Place-nights: ${overall.total}   frost nights (observed): ${overall.hits + overall.misses}`);
  console.log(`Warned the evening before: ${overall.hits}/${overall.hits + overall.misses} (POD ${overall.pod})`);
  console.log(`False alarms: ${overall.falseAlarms}/${overall.hits + overall.falseAlarms} alerts (FAR ${overall.far})`);
  console.log(`Alerts per place per season: ${overall.alertsPerStation}`);
  console.log('\nReported frost nights:');
  for (const a of anchors) {
    console.log(`  ${a.night}  ${a.place.padEnd(18)} Paala: ${String(a.pred).padEnd(7)} (forecast low ${a.predMin ?? '—'}°C)   reality per reanalysis: ${a.obs} (${a.obsMin ?? '—'}°C)`);
  }
  console.log(`\nOn the reported frost nights, the forecast low was ${Math.abs(meanBias)}°C ${meanBias >= 0 ? 'warmer' : 'colder'} than the thermometers, on average.`);
  console.log('Calibration (shift every temperature threshold up by N °C):');
  console.log('  shift  reported nights alerted  alerted+watch  alerts/place/season  watch/place/season');
  for (const c of calibration.offsets) {
    console.log(`  +${c.offset}°C  ${String(`${c.reportedNightsAlerted}/${c.reportedNights}`).padEnd(23)} ${String(`${c.reportedNightsAlertedOrWatched}/${c.reportedNights}`).padEnd(14)} ${String(c.alertsPerPlace).padEnd(20)} ${c.watchPerPlace}`);
  }
  console.log('\nSaved backtest/results.json. Run `npm run deploy` to show it in the dashboard.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
