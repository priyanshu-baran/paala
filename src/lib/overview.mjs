// Builds the officer dashboard's data: tonight's risk for every registered field,
// who was alerted, who acted, and the last nights' history.
// buildOverview() is pure (easy to test); loadOverview() fetches the inputs.
import { scanFarmers, scanAlerts } from './db.mjs';
import { assessTonight } from './forecast.mjs';
import { nightWindow, istNow } from './frost-rule.mjs';
import { CROPS } from './messages.mjs';
import { displayName } from './names.mjs';

export const isDemo = (chatId) => String(chatId).startsWith('demo-');

// Kept for possible public views; the officer dashboard (behind a login) shows full names,
// because officers need to know whom to call. Chat ids never leave the server.
export function maskName(name = '') {
  const graphemes = [...new Intl.Segmenter('hi', { granularity: 'grapheme' }).segment(String(name).trim())].map((g) => g.segment);
  if (!graphemes.length) return 'किसान';
  return graphemes.length <= 2 ? graphemes.join('') : `${graphemes.slice(0, 2).join('')}…`;
}

function shortId(chatId) {
  let h = 0;
  for (const c of String(chatId)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

const ACTED = new Set(['done', 'irrigated', 'covered']);
const normaliseAction = (ack) => {
  if (!ack) return null;
  if (ack === 'done') return 'irrigated'; // the ✅ button says "सिंचाई कर दी"
  if (ack === 'no') return 'could_not';
  return ack;
};
const RANK = { HIGH: 0, MEDIUM: 1, UNKNOWN: 2, LOW: 3 };

export function buildOverview({ farmers, alerts, live, nightDate, now = new Date(), historyNights = 10 }) {
  const byChatNight = new Map(); // `${chatId}|${night}` -> { '16': rec, '21': rec, action: rec }
  for (const a of alerts) {
    const [night, slot] = a.alertId.split('#');
    const k = `${a.chatId}|${night}`;
    if (!byChatNight.has(k)) byChatNight.set(k, {});
    byChatNight.get(k)[slot] = a;
  }

  const nightSummary = (recs = {}) => {
    const levels = [recs['16']?.level, recs['21']?.level].filter(Boolean);
    const alerted = levels.includes('HIGH');
    const ackRec = [recs['16'], recs.action].find((r) => r?.ack);
    return {
      alerted,
      medium: !alerted && levels.includes('MEDIUM'),
      reminded: Boolean(recs['21']) && recs['16']?.level === 'HIGH',
      action: normaliseAction(ackRec?.ack),
      actionVia: ackRec ? (ackRec.ackVia ?? 'button') : null,
      alertAt: (recs['16'] ?? recs['21'])?.sentAt ?? null,
      alertLevel: recs['16']?.level ?? recs['21']?.level ?? null,
    };
  };

  const fields = farmers
    .filter((f) => f.step === 'done' && f.lat != null && CROPS[f.crop])
    .map((f) => {
      const demo = isDemo(f.chatId);
      const a = live.get(f.chatId);
      const s = nightSummary(byChatNight.get(`${f.chatId}|${nightDate}`));
      return {
        id: demo ? f.chatId : shortId(f.chatId),
        demo,
        name: displayName(f),
        crop: f.crop,
        cropHi: CROPS[f.crop].hi,
        sensitive: CROPS[f.crop].sensitive,
        place: f.place,
        lat: Math.round(f.lat * 100) / 100,
        lon: Math.round(f.lon * 100) / 100,
        risk: a?.level ?? 'UNKNOWN',
        minTemp: a?.minTemp ?? null,
        coldestHour: a?.coldestHour ?? null,
        reasons: (a?.reasons ?? []).map((r) => r.text),
        source: a?.forecastSource ?? null,
        nightTemps: a?.nightTemps ?? [],
        replayed: false,
        ...s,
      };
    })
    .sort((x, y) => (RANK[x.risk] - RANK[y.risk])
      || (Number(Boolean(y.alerted && !y.action)) - Number(Boolean(x.alerted && !x.action)))
      || ((x.minTemp ?? 99) - (y.minTemp ?? 99)));

  const count = (pred) => fields.filter(pred).length;
  const alerted = fields.filter((f) => f.alerted);
  const stats = {
    fields: fields.length,
    demoFields: count((f) => f.demo),
    risk: { HIGH: count((f) => f.risk === 'HIGH'), MEDIUM: count((f) => f.risk === 'MEDIUM'), LOW: count((f) => f.risk === 'LOW'), UNKNOWN: count((f) => f.risk === 'UNKNOWN') },
    alerted: alerted.length,
    acted: alerted.filter((f) => ACTED.has(f.action)).length,
    couldNot: alerted.filter((f) => f.action === 'could_not').length,
    awaiting: alerted.filter((f) => !f.action).length,
  };

  // History: one entry per night, oldest first, ending with tonight.
  const nights = [];
  const end = new Date(`${nightDate}T00:00:00Z`);
  for (let i = historyNights - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - i);
    nights.push(d.toISOString().slice(0, 10));
  }
  const history = nights.map((night) => {
    let alertedN = 0; let actedN = 0; let couldNotN = 0; let mediumN = 0;
    for (const f of farmers) {
      const s = nightSummary(byChatNight.get(`${f.chatId}|${night}`));
      if (s.alerted) {
        alertedN += 1;
        if (ACTED.has(s.action)) actedN += 1;
        if (s.action === 'could_not') couldNotN += 1;
      } else if (s.medium) mediumN += 1;
    }
    return { night, alerted: alertedN, acted: actedN, couldNot: couldNotN, medium: mediumN };
  });

  return { nightDate, window: '22:00–08:00 IST', generatedAt: now.toISOString(), today: istNow(now).date, stats, fields, history };
}

// ---- loading (live forecast per ~5 km cell, cached for 15 minutes per container) ----
const cache = new Map();
const TTL_MS = 15 * 60 * 1000;
const cellKey = (f) => `${Math.round(f.lat / 0.05) * 0.05},${Math.round(f.lon / 0.05) * 0.05}`;

async function liveRisk(farmers) {
  const live = new Map();
  const cells = new Map();
  for (const f of farmers) {
    if (f.step !== 'done' || f.lat == null) continue;
    const k = cellKey(f);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(f);
  }
  const queue = [...cells.entries()];
  const worker = async () => {
    while (queue.length) {
      const [k, group] = queue.shift();
      let hit = cache.get(k);
      if (!hit || Date.now() - hit.at > TTL_MS) {
        try {
          hit = { at: Date.now(), a: await assessTonight(group[0].lat, group[0].lon) };
          cache.set(k, hit);
        } catch (e) {
          console.warn(JSON.stringify({ msg: 'dashboard_forecast_failed', cell: k, error: String(e) }));
          continue;
        }
      }
      for (const f of group) live.set(f.chatId, hit.a);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]); // 4 at a time
  return live;
}

export async function loadOverview(now = new Date()) {
  const [farmers, alerts] = await Promise.all([scanFarmers(), scanAlerts()]);
  const live = await liveRisk(farmers);
  return buildOverview({ farmers, alerts, live, nightDate: nightWindow(now).nightDate, now });
}
