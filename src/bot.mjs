// Telegram webhook handler (Lambda Function URL).
// Registration: /start -> field location (GPS pin or place name) -> crop -> tonight's check.
import { getSecrets } from './lib/secrets.mjs';
import {
  sendText, tg, locationKeyboard, cropKeyboard,
} from './lib/telegram.mjs';
import { getFarmer, putFarmer, setAlertAck } from './lib/db.mjs';
import { assessTonight, geocode } from './lib/forecast.mjs';
import {
  CROPS, TEXT, tonightText, highAlertText, spokenHighAlert, alertAudioKey,
} from './lib/messages.mjs';
import { sendSpoken } from './lib/voice.mjs';
import { displayName, ensureHindiName } from './lib/names.mjs';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';

const lambda = new LambdaClient({});

// Hands the message to the agent function and returns at once, so Telegram gets its 200 quickly.
async function askAgent(payload) {
  await lambda.send(new InvokeCommand({
    FunctionName: process.env.AGENT_FUNCTION,
    InvocationType: 'Event',
    Payload: Buffer.from(JSON.stringify(payload)),
  }));
}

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

  // /start from an already-registered farmer keeps their field and crop.
  if (text.startsWith('/start') && farmer?.step === 'done') {
    farmer = await ensureHindiName(farmer, putFarmer);
    return sendText(chatId, `${TEXT.welcomeBack(displayName(farmer), farmer.place, farmer.crop)}${TEXT.help}`, {
      reply_markup: { remove_keyboard: true },
    });
  }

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

  if (msg.voice) {
    if (farmer.step !== 'done') {
      return sendText(chatId, TEXT.welcome(farmer.name), { reply_markup: locationKeyboard });
    }
    if (msg.voice.duration > 60) return sendText(chatId, TEXT.voiceTooLong);
    return askAgent({ chatId, voiceFileId: msg.voice.file_id });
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

  // Any other text from a registered farmer goes to the AI agent.
  if (farmer.step === 'done' && text && !text.startsWith('/')) return askAgent({ chatId, text });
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
  let a;
  try {
    a = await assessTonight(farmer.lat, farmer.lon);
  } catch (e) {
    console.error(JSON.stringify({ msg: 'weather_unavailable', chatId: farmer.chatId, error: String(e) }));
    return sendText(farmer.chatId, tonightText(farmer, { level: 'UNKNOWN' }));
  }
  console.log(JSON.stringify({ msg: 'on_demand_check', chatId: farmer.chatId, level: a.level, minTemp: a.minTemp }));
  if (!CROPS[farmer.crop]?.sensitive) return sendText(farmer.chatId, TEXT.registered(displayName(farmer), farmer.crop));
  if (a.level === 'HIGH') {
    return sendSpoken(farmer.chatId, {
      spoken: spokenHighAlert(farmer.crop, a),
      caption: highAlertText(farmer, a),
      cacheKey: alertAudioKey(farmer.crop, a),
    });
  }
  return sendText(farmer.chatId, tonightText(farmer, a));
}

async function onButton(cq) {
  const chatId = String(cq.message.chat.id);
  const [kind, ...rest] = (cq.data ?? '').split(':');
  await tg('answerCallbackQuery', { callback_query_id: cq.id });

  if (kind === 'crop' && CROPS[rest[0]]) {
    const farmer = (await getFarmer(chatId)) ?? { chatId, name: cq.from?.first_name ?? 'किसान' };
    let updated = { ...farmer, crop: rest[0], step: farmer.lat != null ? 'done' : 'await_location' };
    await putFarmer(updated);
    if (updated.step === 'done') updated = await ensureHindiName(updated, putFarmer);
    if (updated.step !== 'done') {
      return sendText(chatId, TEXT.welcome(updated.name), { reply_markup: locationKeyboard });
    }
    await sendText(chatId, TEXT.registered(displayName(updated), updated.crop));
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
