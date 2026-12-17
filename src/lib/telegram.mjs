// Minimal Telegram Bot API client using Node's built-in fetch.
import { getSecrets } from './secrets.mjs';

export async function tg(method, payload) {
  const { token } = await getSecrets();
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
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
    { text: '❌ नहीं कर पाया', callback_data: `ack:${alertId}:no` },
  ]],
});

export const chatAction = (chatId, action) => tg('sendChatAction', { chat_id: chatId, action });

// Sends an Ogg/Opus voice note. `voice` is either a Buffer (upload) or a Telegram file_id (resend).
export async function sendVoice(chatId, voice, { caption, reply_markup } = {}) {
  if (typeof voice === 'string') {
    return tg('sendVoice', { chat_id: chatId, voice, caption, reply_markup });
  }
  const { token } = await getSecrets();
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('voice', new Blob([voice], { type: 'audio/ogg' }), 'paala.ogg');
  if (caption) form.append('caption', caption);
  if (reply_markup) form.append('reply_markup', JSON.stringify(reply_markup));
  const res = await fetch(`https://api.telegram.org/bot${token}/sendVoice`, {
    method: 'POST', body: form, signal: AbortSignal.timeout(20000),
  });
  const data = await res.json();
  if (!data.ok) console.error(JSON.stringify({ msg: 'telegram_error', method: 'sendVoice', error: data.description }));
  return data;
}

// Downloads a file (e.g. a farmer's voice note) from Telegram.
export async function downloadFile(fileId) {
  const { token } = await getSecrets();
  const info = await tg('getFile', { file_id: fileId });
  if (!info.ok) throw new Error(`getFile failed: ${info.description}`);
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
