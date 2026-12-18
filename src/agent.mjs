// Talk-back agent. The bot hands farmer messages (text or voice) to this function asynchronously.
// Voice -> Amazon Transcribe (Hindi) -> Strands agent on Amazon Bedrock with 3 tools -> Polly voice reply.
import { Agent, tool } from '@strands-agents/sdk';
import { BedrockModel } from '@strands-agents/sdk/models/bedrock';
import { z } from 'zod';
import { assessTonight } from './lib/forecast.mjs';
import { nightWindow, istNow } from './lib/frost-rule.mjs';
import {
  getFarmer, putFarmer, takeAgentQuota, recordFieldAction,
} from './lib/db.mjs';
import {
  sendText, chatAction, downloadFile,
} from './lib/telegram.mjs';
import { transcribeHindi } from './lib/transcribe.mjs';
import { sendSpoken } from './lib/voice.mjs';
import { displayName, ensureHindiName } from './lib/names.mjs';
import {
  CROPS, TEXT, ACTION_REPLY, adviceFor, spokenTemp, spokenHour,
} from './lib/messages.mjs';

const MODEL_ID = process.env.AGENT_MODEL_ID ?? 'apac.amazon.nova-lite-v1:0';
const DAILY_LIMIT = Number(process.env.AGENT_DAILY_LIMIT ?? 30);

export function systemPrompt(farmer, today) {
  const n = `${displayName(farmer)} जी`;
  return `You are "Paala" (पाला), a woman who helps small farmers in North India protect their crops from frost (पाला).
Farmer: ${n}. Crop: ${CROPS[farmer.crop]?.hi}. Field: ${farmer.place}. Today (India time): ${today}.

How you speak:
- Simple spoken Hindi in Devanagari script, at most 3 short sentences, warm and respectful. Address the farmer as "${n}", with the name written in Devanagari (for example Priyanshu → प्रियांशु, Ramesh → रमेश).
- You are a woman. Always use feminine first-person forms: "मैं बता सकती हूँ", "देख रही हूँ", "बताऊँगी". Never use masculine forms such as सकता हूँ, रहा हूँ, दूँगा.
- Write every number as Hindi words ("तीन डिग्री", "रात तीन बजे"), never digits. No emojis, lists, markdown or English.
- Call frost "पाला". Talk only about frost and cold. Never mention hail, rain, fog or snow: you have no data about them.

What you know:
- Only the forecast for tonight and tomorrow night, from get_frost_forecast. Never guess, and never describe a past night.
- In a weather question, "कल" / "kal" means tomorrow, so use night = "tomorrow" and future tense ("पाला पड़ सकता है"). Only if the farmer clearly asks about the past (for example "कल रात कितनी ठंड थी?") say that you only know about tonight and tomorrow night.

What you do:
1. Question about frost, cold or temperature: call get_frost_forecast, then give the risk, the coldest time and the lowest temperature from the tool.
2. "What should I do?", or any question about medicine, spray, chemical or fertiliser for frost: call get_protection_advice and give only those steps. Say clearly that you do not suggest any दवा or रसायन. Never name a chemical, medicine, fertiliser or dose.
3. The farmer says they watered, irrigated or covered the field, or could not: call record_field_action. Then reply with the farmer's name followed by the tool's reply_to_farmer text, word for word. Add nothing else.
4. Farming questions that are not about frost: say you only help with पाला and suggest the nearest कृषि विज्ञान केंद्र. Do not call any tool.
5. Very short or unclear messages ("हम्म", "ok", "अच्छा", one word): do not call any tool. Ask one short question, like "${n}, आप पाले के बारे में क्या जानना चाहते हैं?"
6. Voice notes sometimes lose their first word. If a message looks cut off at the start, assume it is about पाला when that makes sense.

Examples (the farmer's name here is only an example):
Farmer: कल रात का क्या हाल रहेगा?
[get_frost_forecast with night = "tomorrow" returns low risk, आठ डिग्री, सुबह छह बजे]
Paala: रमेश जी, कल रात पाले का खतरा कम है। सुबह छह बजे के आसपास तापमान लगभग आठ डिग्री रहेगा।

Farmer: हम्म
Paala: रमेश जी, आप पाले के बारे में क्या जानना चाहते हैं?

Farmer: मैंने खेत में पानी दे दिया है
[record_field_action with action = "irrigated" returns reply_to_farmer: आपने खेत में सिंचाई कर दी है, यह बहुत अच्छा किया। मैंने यह दर्ज कर लिया है।]
Paala: रमेश जी, आपने खेत में सिंचाई कर दी है, यह बहुत अच्छा किया। मैंने यह दर्ज कर लिया है।

Farmer: पाले से बचाने के लिए कौन सी दवा छिड़कूँ?
[get_protection_advice returns: सूरज ढलने से पहले खेत में हल्की सिंचाई कर दें।]
Paala: रमेश जी, मैं किसी दवा या रसायन की सलाह नहीं देती। पाले से बचाव के लिए सूरज ढलने से पहले खेत में हल्की सिंचाई कर दें।`;
}

const RISK = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low', UNKNOWN: 'unknown' };

// `record` can be swapped out (the evaluation script uses a no-op so it never writes to DynamoDB).
export function buildTools(farmer, log, { record = recordFieldAction } = {}) {
  return [
    tool({
      name: 'get_frost_forecast',
      description: "Frost risk for this farmer's own field for tonight or tomorrow night, from the live weather forecast. Call this before saying anything about cold or frost.",
      inputSchema: z.object({
        night: z.enum(['tonight', 'tomorrow']).describe('"tomorrow" when the farmer says कल / kal / tomorrow, otherwise "tonight"'),
      }),
      callback: async ({ night }) => {
        let a;
        try {
          a = await assessTonight(farmer.lat, farmer.lon, new Date(), night === 'tomorrow' ? 1 : 0);
        } catch (e) {
          log.push({ tool: 'get_frost_forecast', night, error: 'weather_unavailable' });
          throw e; // the model is told the tool failed and says so instead of guessing
        }
        log.push({ tool: 'get_frost_forecast', night, level: a.level, minTemp: a.minTemp });
        return {
          night,
          frost_risk: RISK[a.level],
          lowest_temperature: a.minTemp == null ? null : spokenTemp(a.minTemp),
          coldest_time: a.coldestHour == null ? null : spokenHour(a.coldestHour),
          reasons: a.reasons.map((r) => r.text),
        };
      },
    }),
    tool({
      name: 'get_protection_advice',
      description: "The only approved frost-protection steps for this farmer's crop (India Meteorological Department advice). Use these and nothing else, also when asked about medicines, sprays or chemicals.",
      inputSchema: z.object({ frost_risk: z.enum(['high', 'medium']) }),
      callback: async ({ frost_risk }) => {
        const steps = adviceFor(farmer.crop, frost_risk === 'high' ? 'HIGH' : 'MEDIUM');
        log.push({ tool: 'get_protection_advice', frost_risk });
        return { crop: CROPS[farmer.crop]?.hi, steps, source: 'IMD' };
      },
    }),
    tool({
      name: 'record_field_action',
      description: 'Save what the farmer did tonight to protect the field. Call ONLY when the farmer clearly says they irrigated, covered the field, or could not do it. Never call it for a question.',
      inputSchema: z.object({ action: z.enum(['irrigated', 'covered', 'could_not']) }),
      callback: async ({ action }) => {
        await record(farmer.chatId, nightWindow().nightDate, action);
        log.push({ tool: 'record_field_action', action });
        return { saved: true, reply_to_farmer: ACTION_REPLY[action] };
      },
    }),
  ];
}

export const makeModel = (modelId = MODEL_ID, region = process.env.AWS_REGION) => new BedrockModel({
  modelId,
  region,
  maxTokens: 400,
  temperature: 0,
  stream: false,
});

// Nova models sometimes wrap their reasoning in <thinking> tags. The farmer should never see it.
export const stripThinking = (s) => s.replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim();

export async function runAgent(farmer, question, model = makeModel(), toolOptions = {}) {
  const log = [];
  const agent = new Agent({
    model,
    systemPrompt: systemPrompt(farmer, istNow().date),
    tools: buildTools(farmer, log, toolOptions),
    printer: false,
  });
  const result = await agent.invoke(question);
  return { reply: stripThinking(result.toString()), tools: log };
}

export const handler = async ({ chatId, text, voiceFileId }) => {
  let farmer = await getFarmer(chatId);
  if (!farmer || farmer.step !== 'done') return;
  farmer = await ensureHindiName(farmer, putFarmer); // older registrations get their Hindi name here

  if (!(await takeAgentQuota(farmer, istNow().date, DAILY_LIMIT))) {
    return sendText(chatId, TEXT.dailyLimit);
  }

  const t0 = Date.now();
  try {
    let question = text;
    if (voiceFileId) {
      await chatAction(chatId, 'typing');
      question = await transcribeHindi(await downloadFile(voiceFileId));
      if (!question) return sendText(chatId, TEXT.didntHear);
      await sendText(chatId, TEXT.youSaid(question));
    }
    await chatAction(chatId, 'record_voice');
    const { reply, tools } = await runAgent(farmer, question);
    console.log(JSON.stringify({
      msg: 'agent_reply', chatId, voice: Boolean(voiceFileId), question, reply, tools, ms: Date.now() - t0,
    }));
    await sendSpoken(chatId, { spoken: reply, caption: reply || TEXT.agentError });
  } catch (e) {
    console.error(JSON.stringify({ msg: 'agent_failed', chatId, error: String(e), stack: e.stack }));
    await sendText(chatId, TEXT.agentError);
  }
};
