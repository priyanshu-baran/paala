// Officer dashboard (Lambda Function URL, served through Amazon CloudFront).
//   GET  /               the page
//   POST /api/login      {password} -> session cookie (password lives in SSM: /paala/dashboard-password)
//   POST /api/logout
//   GET  /api/overview   tonight's fields, alerts, responses, history
//   GET  /api/backtest   last winter's backtest (built from backtest/results.json)
import { readFileSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getParam } from './lib/secrets.mjs';
import { loadOverview } from './lib/overview.mjs';

const COOKIE = 'paala_session';
const MAX_AGE_S = 12 * 60 * 60;

// Assets sit next to the bundle (dist/dashboard/) or under src/dashboard/ when run unbundled.
function asset(name) {
  for (const rel of [`./${name}`, `./dashboard/${name}`]) {
    try { return readFileSync(new URL(rel, import.meta.url), 'utf8'); } catch { /* try next */ }
  }
  return null;
}
const PAGE = asset('page.html');
const BACKTEST = asset('backtest.json') ?? '{"missing":true}';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  // Map tile servers require a Referer; this sends only the site's origin, never the path.
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cache-control': 'no-store',
};
const json = (statusCode, body, extra = {}) => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS },
  body: typeof body === 'string' ? body : JSON.stringify(body),
  ...extra,
});

const sign = (password) => createHmac('sha256', password).update('paala-officer-v1').digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

async function password() {
  try { return await getParam(process.env.DASHBOARD_PASSWORD_PARAM); } catch { return null; }
}

function sessionFrom(event) {
  const all = [...(event.cookies ?? []), ...(event.headers?.cookie ?? '').split(';')];
  for (const c of all) {
    const [k, ...v] = c.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return null;
}

async function isAuthed(event) {
  const pw = await password();
  const s = sessionFrom(event);
  return Boolean(pw && s && safeEqual(s, sign(pw)));
}

export const handler = async (event) => {
  const method = event.requestContext?.http?.method ?? 'GET';
  const path = event.rawPath ?? '/';

  if (method === 'GET' && (path === '/' || path === '/index.html')) {
    return {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
      body: PAGE ?? 'page missing',
    };
  }

  if (method === 'POST' && path === '/api/login') {
    const pw = await password();
    if (!pw) return json(503, { error: 'Dashboard password not set in SSM (/paala/dashboard-password).' });
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : event.body;
    let given = '';
    try { given = JSON.parse(raw || '{}').password ?? ''; } catch { /* bad body */ }
    if (!safeEqual(sign(given), sign(pw))) {
      await new Promise((r) => setTimeout(r, 1000)); // slows down guessing
      return json(401, { error: 'Wrong password' });
    }
    return json(200, { ok: true }, {
      cookies: [`${COOKIE}=${sign(pw)}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`],
    });
  }

  if (method === 'POST' && path === '/api/logout') {
    return json(200, { ok: true }, { cookies: [`${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`] });
  }

  if (method === 'GET' && path.startsWith('/api/')) {
    if (!(await isAuthed(event))) return json(401, { error: 'login required' });
    if (path === '/api/overview') {
      try {
        return json(200, await loadOverview());
      } catch (e) {
        console.error(JSON.stringify({ msg: 'overview_failed', error: String(e), stack: e.stack }));
        return json(500, { error: 'Could not load data' });
      }
    }
    if (path === '/api/backtest') {
      // Tell the page which calibration row is live, so it can mark it "in use".
      const active = Number(process.env.FROST_OFFSET_C ?? 0) || 0;
      return json(200, BACKTEST.trimEnd().endsWith('}') && !BACKTEST.includes('"missing"')
        ? `${BACKTEST.trimEnd().slice(0, -1)},"activeOffset":${active}}` : BACKTEST);
    }
  }

  return json(404, { error: 'not found' });
};
