// Telegram webhook handler (Lambda Function URL).
// Registration: /start -> field location (GPS pin or place name) -> crop -> tonight's check.
import { getSecrets } from './lib/secrets.mjs';
import {
  sendText, tg, locationKeyboard, cropKeyboard,
} from './lib/telegram.mjs';
import { getFarmer, putFarmer, setAlertAck } from './lib/db.mjs';
import { assessTonight, geocode } from './lib/forecast.mjs';
import { CROPS, TEXT, tonightText } from './lib/messages.mjs';

const round4 = (x) => Math.round(x * 1e4) / 1e4;

export const handler = async (event) => {
  const { webhookSecret } = await getSecrets();
  // Telegram sends the secret we registered with setWebhook. Anything else is rejected.
  if (event.headers?.['x-telegram-bot-api-secret-token'] !== webhookSecret) {
    return { statusCode: 401, body: 'unauthorized' };
  }
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body;
  const update = JSON.parse(raw || '{}');
  try {
    if (update.callback_query) await onButton(update.callback_query);
    else if (update.message) await onMessage(update.message);
  } catch (e) {
    console.error(JSON.stringify({ msg: 'update_failed', error: String(e), stack: e.stack }));
  }
  // Always 200, otherwise Telegram keeps retrying the same update.
  return { statusCode: 200, body: 'ok' };
};

async function onMessage(msg) {
  const chatId = String(msg.chat.id);
  const text = (msg.text ?? '').trim();
  let farmer = await getFarmer(chatId);

  if (text.startsWith('/start') || !farmer) {
    farmer = {
      chatId,
      name: msg.from?.first_name ?? 'किसान',
      step: 'await_location',
      createdAt: new Date().toISOString(),
    };
    await putFarmer(farmer);
    return sendText(chatId, TEXT.welcome(farmer.name), { reply_markup: locationKeyboard });
  }

  if (msg.location) {
    return saveLocation(farmer, msg.location.latitude, msg.location.longitude, null);
  }

  if (text === '/aaj') return reportTonight(farmer);
  if (text === '/fasal') return sendText(chatId, TEXT.askCrop(farmer.place), { reply_markup: cropKeyboard });
  if (text === '/jagah') {
    await putFarmer({ ...farmer, step: 'await_location' });
    return sendText(chatId, TEXT.welcome(farmer.name), { reply_markup: locationKeyboard });
  }

  if (farmer.step === 'await_location' && text && !text.startsWith('/')) {
    const hit = await geocode(text);
    if (!hit) return sendText(chatId, TEXT.placeNotFound, { reply_markup: locationKeyboard });
    return saveLocation(farmer, hit.lat, hit.lon, hit.place);
  }

  // Day 2: free text and voice notes go to the AI agent here.
  return sendText(chatId, TEXT.help);
}

async function saveLocation(farmer, lat, lon, place) {
  const updated = {
    ...farmer,
    lat: round4(lat),
    lon: round4(lon),
    place: place ?? `${round4(lat)}, ${round4(lon)}`,
    step: farmer.crop ? 'done' : 'await_crop',
  };
  await putFarmer(updated);
  if (updated.step === 'done') {
    await sendText(farmer.chatId, `📍 नई जगह दर्ज: ${updated.place}`, { reply_markup: { remove_keyboard: true } });
    return reportTonight(updated);
  }
  await sendText(farmer.chatId, '📍 जगह दर्ज हो गई।', { reply_markup: { remove_keyboard: true } });
  return sendText(farmer.chatId, TEXT.askCrop(updated.place), { reply_markup: cropKeyboard });
}

async function reportTonight(farmer) {
  if (farmer.lat == null || !farmer.crop) {
    return sendText(farmer.chatId, TEXT.welcome(farmer.name), { reply_markup: locationKeyboard });
  }
  const a = await assessTonight(farmer.lat, farmer.lon);
  console.log(JSON.stringify({ msg: 'on_demand_check', chatId: farmer.chatId, level: a.level, minTemp: a.minTemp }));
  if (!CROPS[farmer.crop]?.sensitive) return sendText(farmer.chatId, TEXT.registered(farmer.name, farmer.crop));
  return sendText(farmer.chatId, tonightText(farmer, a));
}

async function onButton(cq) {
  const chatId = String(cq.message.chat.id);
  const [kind, ...rest] = (cq.data ?? '').split(':');
  await tg('answerCallbackQuery', { callback_query_id: cq.id });

  if (kind === 'crop' && CROPS[rest[0]]) {
    const farmer = (await getFarmer(chatId)) ?? { chatId, name: cq.from?.first_name ?? 'किसान' };
    const updated = { ...farmer, crop: rest[0], step: farmer.lat != null ? 'done' : 'await_location' };
    await putFarmer(updated);
    if (updated.step !== 'done') {
      return sendText(chatId, TEXT.welcome(updated.name), { reply_markup: locationKeyboard });
    }
    await sendText(chatId, TEXT.registered(updated.name, updated.crop));
    if (CROPS[updated.crop].sensitive) return reportTonight(updated);
    return;
  }

  if (kind === 'ack') {
    // alertId contains "#", never ":", so this split is safe: ack:<alertId>:<done|no>
    const [alertId, answer] = rest;
    await setAlertAck(chatId, alertId, answer);
    await tg('editMessageReplyMarkup', {
      chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] },
    });
    return sendText(chatId, answer === 'done' ? TEXT.ackDone : TEXT.ackNo);
  }
}
