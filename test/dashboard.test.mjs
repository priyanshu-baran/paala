import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOverview, maskName, isDemo } from '../src/lib/overview.mjs';
import { scoreCells, calibrate } from '../scripts/backtest.mjs';

const farmer = (chatId, extra = {}) => ({
  chatId, name: 'Priyanshu', crop: 'potato', place: 'Agra', lat: 27.1767, lon: 78.0081, step: 'done', ...extra,
});
const live = (level, minTemp = 1) => ({ level, minTemp, coldestHour: 5, reasons: [{ text: 'r' }], forecastSource: 'open-meteo' });

test('officer view: full Hindi names, no chat ids, ~1 km locations, demo labelled', () => {
  const o = buildOverview({
    farmers: [farmer('5951279630', { nameHi: 'प्रियांशु' }), farmer('demo-01', { name: 'रमेश' })],
    alerts: [],
    live: new Map([['5951279630', live('LOW', 8)], ['demo-01', live('LOW', 9)]]),
    nightDate: '2026-12-18',
  });
  const real = o.fields.find((f) => !f.demo);
  assert.equal(real.name, 'प्रियांशु');
  assert.notEqual(real.id, '5951279630', 'raw chat id never leaves the server');
  assert.equal(real.lat, 27.18);
  assert.equal(o.fields.find((f) => f.demo).name, 'रमेश');
  assert.equal(o.stats.demoFields, 1);
  assert.ok(isDemo('demo-07'));
  assert.equal(maskName(''), 'किसान');
  assert.equal(buildOverview({ farmers: [farmer('9')], alerts: [], live: new Map(), nightDate: '2026-12-18' }).fields[0].name, 'Priyanshu', 'falls back to the Telegram name');
});

test('tonight: alerted, acted (button + agent), could not, awaiting', () => {
  const n = '2026-12-18';
  const farmers = ['a', 'b', 'c', 'd', 'e'].map((id) => farmer(id));
  const alerts = [
    { chatId: 'a', alertId: `${n}#16`, level: 'HIGH', ack: 'done' }, // ✅ button
    { chatId: 'b', alertId: `${n}#16`, level: 'HIGH', ack: 'irrigated', ackVia: 'agent' },
    { chatId: 'c', alertId: `${n}#16`, level: 'HIGH', ack: 'no' }, // ❌ button
    { chatId: 'd', alertId: `${n}#16`, level: 'HIGH' },
    { chatId: 'd', alertId: `${n}#21`, level: 'HIGH' }, // reminder
    { chatId: 'e', alertId: `${n}#16`, level: 'MEDIUM' },
  ];
  const o = buildOverview({ farmers, alerts, live: new Map(farmers.map((f) => [f.chatId, live('HIGH')])), nightDate: n });
  assert.deepEqual(
    { alerted: o.stats.alerted, acted: o.stats.acted, couldNot: o.stats.couldNot, awaiting: o.stats.awaiting },
    { alerted: 4, acted: 2, couldNot: 1, awaiting: 1 },
  );
  const byId = Object.fromEntries(o.fields.map((f) => [f.name + f.id, f]));
  const fields = Object.values(byId);
  assert.ok(fields.some((f) => f.action === 'irrigated' && f.actionVia === 'button'));
  assert.ok(fields.some((f) => f.action === 'irrigated' && f.actionVia === 'agent'));
  assert.ok(fields.some((f) => f.reminded && !f.action));
  assert.equal(o.fields[0].alerted && !o.fields[0].action, true, 'awaiting response sorts first among HIGH');
  assert.equal(o.history.at(-1).night, n);
  assert.equal(o.history.at(-1).alerted, 4);
  assert.equal(o.history.at(-1).medium, 1);
  assert.equal(o.history.length, 10);
});

test('action recorded by the agent without a 4 PM alert still counts for that night', () => {
  const n = '2026-12-18';
  const o = buildOverview({
    farmers: [farmer('x')],
    alerts: [{ chatId: 'x', alertId: `${n}#action`, ack: 'covered', ackVia: 'agent' }],
    live: new Map([['x', live('MEDIUM', 4)]]),
    nightDate: n,
  });
  assert.equal(o.fields[0].action, 'covered');
  assert.equal(o.stats.alerted, 0);
});

test('backtest scoring: hits, misses, false alarms', () => {
  const m = scoreCells({
    s1: [
      { pred: 'HIGH', obs: 'HIGH' }, { pred: 'HIGH', obs: 'LOW' }, { pred: 'LOW', obs: 'HIGH' },
      { pred: 'LOW', obs: 'LOW' }, { pred: 'MEDIUM', obs: 'LOW' }, { pred: 'UNKNOWN', obs: 'HIGH' },
    ],
    s2: [{ pred: 'HIGH', obs: 'HIGH' }],
  });
  assert.deepEqual({ ...m }, {
    total: 6, hits: 2, misses: 1, falseAlarms: 1, correctNegatives: 2, pod: 0.667, far: 0.333, csi: 0.5, alertsPerStation: 1.5,
  });
});

test('calibration: raising thresholds catches more reported nights and costs more alerts', () => {
  const hours = [];
  const night = '2026-01-11';
  for (const [d, hs] of [[night, [22, 23]], ['2026-01-12', [0, 1, 2, 3, 4, 5, 6, 7]]]) {
    for (const h of hs) hours.push({ time: `${d}T${String(h).padStart(2, '0')}:00`, temp: h >= 3 && h <= 6 ? 3.6 : 8, dewPoint: 2, cloud: 5, wind: 2 });
  }
  const cells = { x: [{ night, pred: 'MEDIUM', obs: 'HIGH' }] };
  const out = calibrate({ x: hours }, cells, [{ station: 'x', night }], [0, 1]);
  assert.equal(out[0].reportedNightsAlerted, 0);
  assert.equal(out[0].reportedNightsAlertedOrWatched, 1);
  assert.equal(out[1].reportedNightsAlerted, 1);
  assert.equal(out[1].alertsPerPlace, 1);
  assert.deepEqual(out[0].anchorPreds, ['MEDIUM']);
  assert.deepEqual(out[1].anchorPreds, ['HIGH']);
  assert.equal(out[1].cells.x, 'H');
});
