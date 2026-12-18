// Frost rule v2 — pure functions, no AWS calls, so it is easy to unit test.
//
// Checks each hour from 10 PM to 8 AM (India time). Order, first match wins:
//   HIGH   : any hour <= 1°C, OR >= 2 consecutive clear+calm hours <= 3°C
//   MEDIUM : any clear+calm hour <= 5°C
//            -> upgraded to HIGH if dew point <= 0°C in those hours (dry air / "black frost")
//   LOW    : anything else (no message is sent)
// "Clear + calm" (frost-friendly) = cloud cover <= 30% AND wind <= 8 km/h.

// Calibration: forecast lows run warmer than field thermometers on frost nights (measured by
// `npm run backtest`), so every temperature threshold can be raised by FROST_OFFSET_C degrees.
// Set it with the FrostOffsetC deploy parameter. Tests and the backtest run without it (offset 0).
export const OFFSET_C = Number(globalThis.process?.env?.FROST_OFFSET_C ?? 0) || 0;

export const THRESHOLDS = {
  freezeC: 1 + OFFSET_C,
  highC: 3 + OFFSET_C,
  mediumC: 5 + OFFSET_C,
  maxCloudPct: 30,
  maxWindKmh: 8,
  dryDewPointC: 0,
  minHighRun: 2,
};

const IST_OFFSET_MIN = 330; // UTC+05:30

// Current date/hour in India time, independent of the machine's own time zone.
export function istNow(date = new Date()) {
  const t = new Date(date.getTime() + IST_OFFSET_MIN * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
    hour: t.getUTCHours(),
  };
}

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The night we care about. Before 8 AM it is the night we are in; after 8 AM it is tonight.
// nightDate = the calendar date on which the night starts (the 10 PM side).
// offsetDays = 1 gives tomorrow night (used when a farmer asks "kal raat?").
export function nightWindow(date = new Date(), offsetDays = 0) {
  const { date: today, hour } = istNow(date);
  const nightDate = addDays(hour >= 8 ? today : addDays(today, -1), offsetDays);
  return {
    nightDate,
    start: `${nightDate}T22:00`,
    end: `${addDays(nightDate, 1)}T08:00`,
  };
}

// Converts Open-Meteo's column arrays into one object per hour.
export function toHours(hourly) {
  return hourly.time.map((time, i) => ({
    time,
    temp: hourly.temperature_2m[i],
    dewPoint: hourly.dew_point_2m[i],
    cloud: hourly.cloud_cover[i],
    wind: hourly.wind_speed_10m[i],
  }));
}

export function hoursInWindow(hours, window) {
  // Times are "YYYY-MM-DDTHH:00" strings in the same time zone, so string comparison works.
  return hours.filter(
    (h) => h.time >= window.start && h.time < window.end && typeof h.temp === 'number',
  );
}

const isFrostFriendly = (h, t = THRESHOLDS) =>
  h.cloud <= t.maxCloudPct && h.wind <= t.maxWindKmh;

export const hourOf = (time) => Number(time.slice(11, 13));

export function assessNight(hours, t = THRESHOLDS) {
  if (!hours.length) {
    return { level: 'UNKNOWN', reasons: [{ code: 'NO_DATA', text: 'No forecast hours in window' }] };
  }

  const coldest = hours.reduce((a, b) => (b.temp < a.temp ? b : a));
  const base = {
    minTemp: coldest.temp,
    coldestTime: coldest.time,
    coldestHour: hourOf(coldest.time),
    hoursChecked: hours.length,
  };

  // HIGH (a): freezing air temperature at any hour.
  const freezing = hours.filter((h) => h.temp <= t.freezeC);
  if (freezing.length) {
    return {
      ...base,
      level: 'HIGH',
      reasons: [{
        code: 'FREEZING_HOURS',
        text: `${freezing.length} hour(s) at or below ${t.freezeC}°C`,
        times: freezing.map((h) => h.time),
      }],
    };
  }

  // HIGH (b): longest run of consecutive clear+calm hours at or below 3°C.
  let run = [];
  let best = [];
  for (const h of hours) {
    if (isFrostFriendly(h, t) && h.temp <= t.highC) run.push(h);
    else run = [];
    if (run.length > best.length) best = [...run];
  }
  if (best.length >= t.minHighRun) {
    return {
      ...base,
      level: 'HIGH',
      reasons: [{
        code: 'CLEAR_CALM_COLD_RUN',
        text: `${best.length} clear, calm hours in a row at or below ${t.highC}°C`,
        times: best.map((h) => h.time),
      }],
    };
  }

  // MEDIUM, with the dry-air upgrade.
  const chilly = hours.filter((h) => isFrostFriendly(h, t) && h.temp <= t.mediumC);
  if (chilly.length) {
    const dry = chilly.filter((h) => typeof h.dewPoint === 'number' && h.dewPoint <= t.dryDewPointC);
    const chillyReason = {
      code: 'CLEAR_CALM_CHILLY',
      text: `${chilly.length} clear, calm hour(s) at or below ${t.mediumC}°C`,
      times: chilly.map((h) => h.time),
    };
    if (dry.length) {
      return {
        ...base,
        level: 'HIGH',
        reasons: [chillyReason, {
          code: 'DRY_AIR_UPGRADE',
          text: `Dew point at or below ${t.dryDewPointC}°C in ${dry.length} of those hours (dry air cools faster; black frost risk)`,
          times: dry.map((h) => h.time),
        }],
      };
    }
    return { ...base, level: 'MEDIUM', reasons: [chillyReason] };
  }

  return { ...base, level: 'LOW', reasons: [{ code: 'NO_FROST_SIGNAL', text: 'No frost conditions found' }] };
}
