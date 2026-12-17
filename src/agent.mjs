// Talk-back agent. The bot hands farmer messages (text or voice) to this function asynchronously.
// Voice -> Amazon Transcribe (Hindi) -> Strands agent on Amazon Bedrock with 3 tools -> Polly voice reply.
import { Agent, tool } from '@strands-agents/sdk';
import { BedrockModel } from '@strands-agents/sdk/models/bedrock';
import { z } from 'zod';
import { assessTonight } from './lib/forecast.mjs';
import { nightWindow, istNow } from './lib/frost-rule.mjs';
import {
  getFarmer, takeAgentQuota, recordFieldAction,
} from './lib/db.mjs';
import {
  sendText, chatAction, downloadFile,
} from './lib/telegram.mjs';
import { transcribeHindi } from './lib/transcribe.mjs';
import { sendSpoken } from './lib/voice.mjs';
import {
  CROPS, TEXT, adviceFor, spokenTemp, spokenHour,
} from './lib/messages.mjs';

const MODEL_ID = process.env.AGENT_MODEL_ID ?? 'apac.amazon.nova-lite-v1:0';
const DAILY_LIMIT = Number(process.env.AGENT_DAILY_LIMIT ?? 30);

export function systemPrompt(farmer, today) {
  return `You are "Paala" (पाला), a frost-warning helper for small farmers in North India.
Farmer: ${farmer.name}. Crop: ${CROPS[farmer.crop]?.hi}. Field: ${farmer.place}. Today (India time): ${today}.

Rules:
1. Always reply in simple spoken Hindi in Devanagari script, at most 3 short sentences, like a kind person on the phone.
2. Write every number as Hindi words (for example "तीन डिग्री"), never as digits. No emojis, lists, markdown or English.
3. For any question about cold, frost or temperature tonight or tomorrow, first call get_frost_forecast. Never guess the weather.
4. When the farmer asks what to do, call get_protection_advice and use only those steps. Never suggest chemicals, sprays, medicines, doses or anything not returned by the tool.
5. If the farmer says they watered, irrigated or covered the field, or could not, call record_field_action, then thank them.
6. For farming questions that are not about frost or cold, say you only help with frost, and suggest the nearest Krishi Vigyan Kendra (कृषि विज्ञान केंद्र).
7. If the message is unclear, ask one short question.`;
}

const RISK = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low', UNKNOWN: 'unknown' };

export function buildTools(farmer, log) {
  return [
    tool({
      name: 'get_frost_forecast',
      description: "Frost risk for this farmer's own field for tonight or tomorrow night, from the live weather forecast. Call this before saying anything about cold or frost.",
      inputSchema: z.object({ night: z.enum(['tonight', 'tomorrow']).describe('Which night to check') }),
      callback: async ({ night }) => {
        const a = await assessTonight(farmer.lat, farmer.lon, new Date(), night === 'tomorrow' ? 1 : 0);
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
      description: "The only approved frost-protection steps for this farmer's crop (India Meteorological Department advice). Use these and nothing else.",
      inputSchema: z.object({ frost_risk: z.enum(['high', 'medium']) }),
      callback: async ({ frost_risk }) => {
        const steps = adviceFor(farmer.crop, frost_risk === 'high' ? 'HIGH' : 'MEDIUM');
        log.push({ tool: 'get_protection_advice', frost_risk });
        return { crop: CROPS[farmer.crop]?.hi, steps, source: 'IMD' };
      },
    }),
    tool({
      name: 'record_field_action',
      description: 'Save what the farmer did tonight to protect the field.',
      inputSchema: z.object({ action: z.enum(['irrigated', 'covered', 'could_not']) }),
      callback: async ({ action }) => {
        await recordFieldAction(farmer.chatId, nightWindow().nightDate, action);
        log.push({ tool: 'record_field_action', action });
        return { saved: true };
      },
    }),
  ];
}

export const defaultModel = () => new BedrockModel({
  modelId: MODEL_ID,
  region: process.env.AWS_REGION,
  maxTokens: 400,
  temperature: 0,
  stream: false,
});

// Nova models sometimes wrap their reasoning in <thinking> tags. The farmer should never see it.
export const stripThinking = (s) => s.replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim();

export async function runAgent(farmer, question, model = defaultModel()) {
  const log = [];
  const agent = new Agent({
    model,
    systemPrompt: systemPrompt(farmer, istNow().date),
    tools: buildTools(farmer, log),
    printer: false,
  });
  const result = await agent.invoke(question);
  return { reply: stripThinking(result.toString()), tools: log };
}

export const handler = async ({ chatId, text, voiceFileId }) => {
  const farmer = await getFarmer(chatId);
  if (!farmer || farmer.step !== 'done') return;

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
