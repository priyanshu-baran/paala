// Hindi speech with Amazon Polly (voice: Kajal, neural). Output is Ogg/Opus,
// which is Telegram's native voice-note format, so no conversion is needed.
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { sendVoice, sendText } from './telegram.mjs';
import { getCachedFileId, putCachedFileId } from './db.mjs';
import { cleanForSpeech } from './messages.mjs';

const polly = new PollyClient({});

export async function synthHindi(text) {
  const out = await polly.send(new SynthesizeSpeechCommand({
    Engine: 'neural',
    VoiceId: 'Kajal',
    LanguageCode: 'hi-IN',
    OutputFormat: 'ogg_opus',
    SampleRate: '48000',
    Text: cleanForSpeech(text).slice(0, 2500),
  }));
  return Buffer.from(await out.AudioStream.transformToByteArray());
}

// Sends spoken audio with the written text as caption. If `cacheKey` is given, the audio is
// generated once and later resent by Telegram file_id (no Polly cost).
// Falls back to a plain text message if anything about the voice fails.
export async function sendSpoken(chatId, { spoken, caption, reply_markup, cacheKey }) {
  try {
    const cached = cacheKey ? await getCachedFileId(cacheKey) : undefined;
    if (cached) {
      const r = await sendVoice(chatId, cached, { caption, reply_markup });
      if (r.ok) return { ok: true, cached: true };
    }
    const audio = await synthHindi(spoken);
    const r = await sendVoice(chatId, audio, { caption, reply_markup });
    if (!r.ok) throw new Error(r.description);
    if (cacheKey && r.result?.voice?.file_id) await putCachedFileId(cacheKey, r.result.voice.file_id);
    return { ok: true, cached: false };
  } catch (e) {
    console.error(JSON.stringify({ msg: 'voice_failed', error: String(e) }));
    await sendText(chatId, caption, { reply_markup });
    return { ok: false };
  }
}
