// Minimal Telegram Bot API client using Node's built-in fetch.
// Every call retries on timeouts, network errors, 5xx and 429 (a real timeout to api.telegram.org
// once made the agent drop a reply). Errors like a wrong chat id (4xx) are not retried.
import { getSecrets } from './secrets.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function withRetry(label, fn, { attempts = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await fn();
      if (out?.retryAfterMs != null && attempt < attempts) {
        await sleep(out.retryAfterMs);
        continue;
      }
      return out?.value ?? out;
    } catch (e) {
      console.warn(JSON.stringify({ msg: 'telegram_retry', label, attempt, error: String(e) }));
      if (attempt >= attempts) throw e;
      await sleep(1000 * attempt);
    }
  }
}

// Sends one request; returns {value} when done, {retryAfterMs} when Telegram asks us to wait,
// and throws on 5xx so withRetry tries again.
async function callOnce(url, init) {
  const res = await fetch(url, init);
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.error_code === 429) return { retryAfterMs: (data.parameters?.retry_after ?? 1) * 1000, value: data };
  return { value: data };
}

export async function tg(method, payload) {
  const { token } = await getSecrets();
  const data = await withRetry(method, () => callOnce(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  }));
  if (!data.ok) console.error(JSON.stringify({ msg: 'telegram_error', method, error: data.description }));
  return data;
}

export const sendText = (chatId, text, extra = {}) =>
  tg('sendMessage', { chat_id: chatId, text, ...extra });

export const locationKeyboard = {
  keyboard: [[{ text: '📍 खेत की लोकेशन भेजें', request_location: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

export const cropKeyboard = {
  inline_keyboard: [
    [{ text: '🥔 आलू', callback_data: 'crop:potato' }, { text: '🌼 सरसों', callback_data: 'crop:mustard' }],
    [{ text: '🫘 चना', callback_data: 'crop:chana' }, { text: '🌱 सब्ज़ी नर्सरी', callback_data: 'crop:nursery' }],
    [{ text: '🌾 गेहूँ', callback_data: 'crop:wheat' }],
  ],
};

export const ackKeyboard = (alertId) => ({
  inline_keyboard: [[
    { text: '✅ सिंचाई कर दी', callback_data: `ack:${alertId}:done` },
    { text: '❌ नहीं हो पाया', callback_data: `ack:${alertId}:no` },
  ]],
});

// "typing..." / "recording voice..." is cosmetic: it must never be able to fail a reply.
export async function chatAction(chatId, action) {
  try {
    await tg('sendChatAction', { chat_id: chatId, action });
  } catch (e) {
    console.warn(JSON.stringify({ msg: 'chat_action_skipped', error: String(e) }));
  }
}

// Sends an Ogg/Opus voice note. `voice` is either a Buffer (upload) or a Telegram file_id (resend).
export async function sendVoice(chatId, voice, { caption, reply_markup } = {}) {
  if (typeof voice === 'string') {
    return tg('sendVoice', { chat_id: chatId, voice, caption, reply_markup });
  }
  const { token } = await getSecrets();
  const makeForm = () => {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('voice', new Blob([voice], { type: 'audio/ogg' }), 'paala.ogg');
    if (caption) form.append('caption', caption);
    if (reply_markup) form.append('reply_markup', JSON.stringify(reply_markup));
    return form;
  };
  const data = await withRetry('sendVoice', () => callOnce(`https://api.telegram.org/bot${token}/sendVoice`, {
    method: 'POST', body: makeForm(), signal: AbortSignal.timeout(20000),
  }));
  if (!data.ok) console.error(JSON.stringify({ msg: 'telegram_error', method: 'sendVoice', error: data.description }));
  return data;
}

// Downloads a file (e.g. a farmer's voice note) from Telegram.
export async function downloadFile(fileId) {
  const { token } = await getSecrets();
  const info = await tg('getFile', { file_id: fileId });
  if (!info.ok) throw new Error(`getFile failed: ${info.description}`);
  return withRetry('downloadFile', async () => {
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    return { value: Buffer.from(await res.arrayBuffer()) };
  });
}
