// Weather forecast for one location, hourly, in India time.
// Primary: Open-Meteo (free, no key). Backup: MET Norway (free, CC BY 4.0), used only if Open-Meteo fails,
// so a single weather-service outage never silently cancels a night's alerts.
import { toHours, hoursInWindow, nightWindow, assessNight } from './frost-rule.mjs';

const HOURLY = 'temperature_2m,dew_point_2m,cloud_cover,wind_speed_10m';
const USER_AGENT = 'Paala/0.3 github.com/priyanshu-baran/paala'; // MET Norway requires app + contact
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, { attempts = 3, headers = {} } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      console.warn(JSON.stringify({ msg: 'fetch_failed', url, attempt, error: String(e) }));
      if (attempt === attempts) throw e;
      await sleep(1000 * attempt); // 1 s, then 2 s
    }
  }
}

async function fromOpenMeteo(lat, lon) {
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat}&longitude=${lon}&hourly=${HOURLY}`
    + '&timezone=Asia%2FKolkata&past_days=1&forecast_days=3&wind_speed_unit=kmh';
  return toHours((await getJson(url)).hourly);
}

// MET Norway gives UTC times and wind in m/s. Converted to India time ("...T23:30") and km/h.
// Only hourly steps (those with next_1_hours) are kept; later 6-hourly steps would break the hour-by-hour rule.
export function metNorwayToHours(json) {
  return (json.properties?.timeseries ?? [])
    .filter((ts) => ts.data?.next_1_hours)
    .map((ts) => {
      const d = ts.data.instant.details;
      const ist = new Date(Date.parse(ts.time) + 330 * 60000).toISOString();
      return {
        time: `${ist.slice(0, 10)}T${ist.slice(11, 16)}`,
        temp: d.air_temperature,
        dewPoint: d.dew_point_temperature,
        cloud: d.cloud_area_fraction,
        wind: d.wind_speed == null ? undefined : Math.round(d.wind_speed * 3.6 * 10) / 10,
      };
    });
}

async function fromMetNorway(lat, lon) {
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete'
    + `?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  return metNorwayToHours(await getJson(url, { attempts: 2, headers: { 'User-Agent': USER_AGENT } }));
}

export async function fetchHourly(lat, lon) {
  const fetchedAt = new Date().toISOString();
  try {
    return { fetchedAt, source: 'open-meteo', hours: await fromOpenMeteo(lat, lon) };
  } catch (e) {
    console.warn(JSON.stringify({ msg: 'primary_weather_failed_using_backup', error: String(e) }));
    return { fetchedAt, source: 'met-norway', hours: await fromMetNorway(lat, lon) };
  }
}

// Forecast + frost rule for one location, for the night returned by nightWindow().
export async function assessTonight(lat, lon, now = new Date(), offsetDays = 0) {
  const window = nightWindow(now, offsetDays);
  const { fetchedAt, source, hours } = await fetchHourly(lat, lon);
  const inWindow = hoursInWindow(hours, window);
  const assessment = assessNight(inWindow);
  return {
    ...assessment,
    window,
    forecastFetchedAt: fetchedAt,
    forecastSource: source,
    nightTemps: inWindow.map((h) => ({ hour: Number(h.time.slice(11, 13)), temp: Math.round(h.temp * 10) / 10 })),
  };
}

// Village/town name -> coordinates, limited to India.
export async function geocode(name) {
  const url = 'https://geocoding-api.open-meteo.com/v1/search'
    + `?name=${encodeURIComponent(name)}&count=1&language=en&countryCode=IN`;
  const data = await getJson(url, { attempts: 2 });
  const r = data.results?.[0];
  if (!r) return null;
  return {
    lat: r.latitude,
    lon: r.longitude,
    place: [...new Set([r.name, r.admin2, r.admin1].filter(Boolean))].join(', '),
  };
}
