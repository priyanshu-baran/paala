// Open-Meteo: free, no API key. Hourly forecast in India time for one location.
import { toHours, hoursInWindow, nightWindow, assessNight } from './frost-rule.mjs';

const HOURLY = 'temperature_2m,dew_point_2m,cloud_cover,wind_speed_10m';

async function getJson(url) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      console.warn(JSON.stringify({ msg: 'fetch_failed', url, attempt, error: String(e) }));
      if (attempt === 2) throw e;
    }
  }
}

export async function fetchHourly(lat, lon) {
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat}&longitude=${lon}&hourly=${HOURLY}`
    + '&timezone=Asia%2FKolkata&past_days=1&forecast_days=3&wind_speed_unit=kmh';
  const data = await getJson(url);
  return { fetchedAt: new Date().toISOString(), hours: toHours(data.hourly) };
}

// Forecast + frost rule for one location, for the night returned by nightWindow().
export async function assessTonight(lat, lon, now = new Date(), offsetDays = 0) {
  const window = nightWindow(now, offsetDays);
  const { fetchedAt, hours } = await fetchHourly(lat, lon);
  const assessment = assessNight(hoursInWindow(hours, window));
  return { ...assessment, window, forecastFetchedAt: fetchedAt };
}

// Village/town name -> coordinates, limited to India.
export async function geocode(name) {
  const url = 'https://geocoding-api.open-meteo.com/v1/search'
    + `?name=${encodeURIComponent(name)}&count=1&language=en&countryCode=IN`;
  const data = await getJson(url);
  const r = data.results?.[0];
  if (!r) return null;
  return {
    lat: r.latitude,
    lon: r.longitude,
    place: [...new Set([r.name, r.admin2, r.admin1].filter(Boolean))].join(', '),
  };
}
