import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessNight, nightWindow, hoursInWindow, toHours, istNow,
} from '../src/lib/frost-rule.mjs';
import { hourLabelHi, tonightText } from '../src/lib/messages.mjs';

// Builds 10 hours (22:00 -> 07:00) with defaults, overriding selected hours.
function night(overrides = {}, defaults = {}) {
  const base = { temp: 8, dewPoint: 4, cloud: 10, wind: 3, ...defaults };
  const hours = [22, 23, 0, 1, 2, 3, 4, 5, 6, 7];
  return hours.map((hr) => {
    const day = hr >= 22 ? '2026-12-17' : '2026-12-18';
    const time = `${day}T${String(hr).padStart(2, '0')}:00`;
    return { time, ...base, ...(overrides[hr] ?? {}) };
  });
}

test('freezing hour -> HIGH regardless of cloud/wind', () => {
  const a = assessNight(night({ 5: { temp: 0.5, cloud: 90, wind: 20 } }));
  assert.equal(a.level, 'HIGH');
  assert.equal(a.reasons[0].code, 'FREEZING_HOURS');
  assert.equal(a.coldestHour, 5);
});

test('two consecutive clear+calm hours at 3°C -> HIGH', () => {
  const a = assessNight(night({ 4: { temp: 2.8 }, 5: { temp: 2.5 } }));
  assert.equal(a.level, 'HIGH');
  assert.equal(a.reasons[0].code, 'CLEAR_CALM_COLD_RUN');
});

test('cold hours that are not consecutive -> not HIGH by run', () => {
  const a = assessNight(night({ 2: { temp: 2.8 }, 3: { temp: 6 }, 4: { temp: 2.9 } }));
  assert.equal(a.level, 'MEDIUM');
});

test('2°C but windy -> not frost-friendly -> LOW', () => {
  const a = assessNight(night({}, { temp: 2, wind: 15 }));
  assert.equal(a.level, 'LOW');
});

test('2°C but cloudy -> LOW', () => {
  const a = assessNight(night({}, { temp: 2, cloud: 80 }));
  assert.equal(a.level, 'LOW');
});

test('one clear+calm hour at 4.5°C with moist air -> MEDIUM', () => {
  const a = assessNight(night({ 5: { temp: 4.5, dewPoint: 3 } }));
  assert.equal(a.level, 'MEDIUM');
});

test('MEDIUM with dew point <= 0 -> upgraded to HIGH', () => {
  const a = assessNight(night({ 5: { temp: 4.5, dewPoint: -1 } }));
  assert.equal(a.level, 'HIGH');
  assert.deepEqual(a.reasons.map((r) => r.code), ['CLEAR_CALM_CHILLY', 'DRY_AIR_UPGRADE']);
});

test('mild night -> LOW', () => {
  assert.equal(assessNight(night()).level, 'LOW');
});

test('no hours -> UNKNOWN', () => {
  assert.equal(assessNight([]).level, 'UNKNOWN');
});

test('nightWindow: 4 PM IST -> tonight', () => {
  const w = nightWindow(new Date('2026-12-17T10:30:00Z')); // 16:00 IST
  assert.deepEqual(w, { nightDate: '2026-12-17', start: '2026-12-17T22:00', end: '2026-12-18T08:00' });
});

test('nightWindow: 3 AM IST -> the night we are in', () => {
  const w = nightWindow(new Date('2026-12-17T21:30:00Z')); // 03:00 IST on the 18th
  assert.equal(w.nightDate, '2026-12-17');
});

test('istNow handles the date change at 18:30 UTC', () => {
  assert.deepEqual(istNow(new Date('2026-12-17T18:30:00Z')), { date: '2026-12-18', hour: 0 });
});

test('toHours + hoursInWindow keep only 22:00..07:00', () => {
  const times = [];
  for (let d of ['2026-12-17', '2026-12-18']) for (let h = 0; h < 24; h++) times.push(`${d}T${String(h).padStart(2, '0')}:00`);
  const hourly = {
    time: times,
    temperature_2m: times.map(() => 5),
    dew_point_2m: times.map(() => 1),
    cloud_cover: times.map(() => 0),
    wind_speed_10m: times.map(() => 2),
  };
  const inWin = hoursInWindow(toHours(hourly), { start: '2026-12-17T22:00', end: '2026-12-18T08:00' });
  assert.equal(inWin.length, 10);
  assert.equal(inWin[0].time, '2026-12-17T22:00');
  assert.equal(inWin.at(-1).time, '2026-12-18T07:00');
});

test('Hindi hour labels', () => {
  assert.equal(hourLabelHi(22), 'रात 10 बजे');
  assert.equal(hourLabelHi(0), 'रात 12 बजे');
  assert.equal(hourLabelHi(3), 'रात 3 बजे');
  assert.equal(hourLabelHi(5), 'सुबह 5 बजे');
});

test('HIGH alert text names crop, time and advice', () => {
  const a = assessNight(night({ 5: { temp: 0.4 } }));
  const msg = tonightText({ name: 'रमेश', crop: 'potato' }, a);
  assert.match(msg, /आलू/);
  assert.match(msg, /सुबह 5 बजे/);
  assert.match(msg, /सिंचाई/);
  assert.match(msg, /IMD/);
});

test('tomorrow night window', () => {
  const w = nightWindow(new Date('2026-12-17T10:30:00Z'), 1);
  assert.deepEqual(w, { nightDate: '2026-12-18', start: '2026-12-18T22:00', end: '2026-12-19T08:00' });
});

test('MET Norway backup: UTC -> IST, m/s -> km/h, hourly steps only', async () => {
  const { metNorwayToHours } = await import('../src/lib/forecast.mjs');
  const step = (time, temp, hourly = true) => ({
    time,
    data: {
      instant: { details: { air_temperature: temp, dew_point_temperature: -3, cloud_area_fraction: 10, wind_speed: 2 } },
      ...(hourly ? { next_1_hours: {} } : { next_6_hours: {} }),
    },
  });
  const hours = metNorwayToHours({ properties: { timeseries: [
    step('2026-12-17T17:00:00Z', 4), step('2026-12-17T23:00:00Z', 0.5), step('2026-12-20T00:00:00Z', -9, false),
  ] } });
  assert.equal(hours.length, 2);
  assert.deepEqual(hours[0], { time: '2026-12-17T22:30', temp: 4, dewPoint: -3, cloud: 10, wind: 7.2 });
  assert.equal(hours[1].time, '2026-12-18T04:30');
  const a = assessNight(hoursInWindow(hours, { start: '2026-12-17T22:00', end: '2026-12-18T08:00' }));
  assert.equal(a.level, 'HIGH');
  assert.equal(a.coldestHour, 4);
});

test('FROST_OFFSET_C raises every threshold (checked in a child process)', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "import('./src/lib/frost-rule.mjs').then(m=>console.log(JSON.stringify(m.THRESHOLDS)))"], {
    env: { ...process.env, FROST_OFFSET_C: '2' },
  }).toString();
  const t = JSON.parse(out);
  assert.deepEqual([t.freezeC, t.highC, t.mediumC], [3, 5, 7]);
  assert.equal(t.maxCloudPct, 30);
});
