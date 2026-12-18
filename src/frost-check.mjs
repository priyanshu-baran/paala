// Scheduled frost check. EventBridge Scheduler calls it at 16:00 and 21:00 India time
// with {"slot":"16"} or {"slot":"21"}, plus a 16:30 catch-up run with {"slot":"16"}: alerts are written
// only once per farmer per night, so the catch-up reaches only farmers the 16:00 run missed
// (for example if both weather services were briefly down). You can also invoke it by hand with {"slot":"16","dryRun":true}.
import { scanFarmers, putAlertOnce, getAlert } from './lib/db.mjs';
import { assessTonight } from './lib/forecast.mjs';
import { sendText, ackKeyboard } from './lib/telegram.mjs';
import {
  CROPS, highAlertText, mediumText, reminderText, spokenHighAlert, alertAudioKey,
} from './lib/messages.mjs';
import { sendSpoken } from './lib/voice.mjs';

// Fields within roughly 5 km share one forecast call.
const cellKey = (f) => `${Math.round(f.lat / 0.05) * 0.05},${Math.round(f.lon / 0.05) * 0.05}`;

export const handler = async (event = {}) => {
  const slot = event.slot ?? '16';
  const dryRun = Boolean(event.dryRun);
  const farmers = (await scanFarmers()).filter(
    (f) => f.step === 'done' && CROPS[f.crop]?.sensitive && f.lat != null,
  );

  const cells = new Map();
  for (const f of farmers) {
    const key = cellKey(f);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(f);
  }

  const summary = { slot, dryRun, farmers: farmers.length, cells: cells.size, sent: 0, demoRecorded: 0, levels: {} };

  for (const group of cells.values()) {
    let a;
    try {
      a = await assessTonight(group[0].lat, group[0].lon);
    } catch (e) {
      console.error(JSON.stringify({ msg: 'forecast_failed', cell: cellKey(group[0]), error: String(e) }));
      continue;
    }
    for (const farmer of group) {
      summary.levels[a.level] = (summary.levels[a.level] ?? 0) + 1;
      const result = await handleFarmer(farmer, a, slot, dryRun);
      if (result === 'demo') summary.demoRecorded += 1;
      else if (result) summary.sent += 1;
    }
  }

  console.log(JSON.stringify({ msg: 'frost_check_done', ...summary }));
  return summary;
};

async function handleFarmer(farmer, a, slot, dryRun) {
  const nightDate = a.window.nightDate;
  const alertId = `${nightDate}#${slot}`;
  const record = {
    chatId: farmer.chatId,
    alertId,
    level: a.level,
    minTemp: a.minTemp,
    coldestTime: a.coldestTime,
    reasons: a.reasons,
    forecastFetchedAt: a.forecastFetchedAt,
    forecastSource: a.forecastSource,
    crop: farmer.crop,
    lat: farmer.lat,
    lon: farmer.lon,
    sentAt: new Date().toISOString(),
  };

  let text;
  let extra = {};
  let voice = false; // HIGH alerts go out as a Hindi voice note with the text as caption

  if (slot === '16') {
    if (a.level === 'HIGH') {
      text = highAlertText(farmer, a);
      extra = { reply_markup: ackKeyboard(alertId) };
      voice = true;
    } else if (a.level === 'MEDIUM') {
      text = mediumText(farmer, a);
    }
  } else if (slot === '21' && a.level === 'HIGH') {
    const earlier = await getAlert(farmer.chatId, `${nightDate}#16`);
    if (earlier?.level !== 'HIGH') {
      text = highAlertText(farmer, a); // became HIGH since 4 PM
      extra = { reply_markup: ackKeyboard(alertId) };
      voice = true;
    } else if (!earlier.ack) {
      text = reminderText(farmer, a); // still HIGH, no button tapped yet
      extra = { reply_markup: ackKeyboard(`${nightDate}#16`) };
    }
  }

  if (!text) return false;
  const demo = String(farmer.chatId).startsWith('demo-');
  console.log(JSON.stringify({ msg: 'alert', chatId: farmer.chatId, alertId, level: a.level, dryRun, demo }));
  if (dryRun) return false;
  const isNew = await putAlertOnce({ ...record, ...(demo ? { demo: true } : {}) });
  if (!isNew) return false;
  if (demo) return 'demo'; // recorded for the dashboard, never messaged
  if (voice) {
    await sendSpoken(farmer.chatId, {
      spoken: spokenHighAlert(farmer.crop, a),
      caption: text,
      reply_markup: extra.reply_markup,
      cacheKey: alertAudioKey(farmer.crop, a),
    });
  } else {
    await sendText(farmer.chatId, text, extra);
  }
  return true;
}
