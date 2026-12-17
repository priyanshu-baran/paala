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
