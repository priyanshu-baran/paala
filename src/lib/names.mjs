// Farmer names in Hindi script. Telegram gives first names as the farmer typed them, often in
// English letters ("Priyanshu"). Paala converts them once with Bedrock and stores the result,
// so alerts say "प्रियांशु जी" and the officer dashboard shows names consistently.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const DEVANAGARI = /^[\u0900-\u097F\s.]+$/;
export const isDevanagari = (s) => DEVANAGARI.test(String(s ?? '').trim());
export const displayName = (farmer) => farmer?.nameHi || farmer?.name || 'किसान';

let client;
export async function toDevanagari(name, { send } = {}) {
  const n = String(name ?? '').trim();
  if (!n || isDevanagari(n)) return n || null;
  try {
    client ??= new BedrockRuntimeClient({});
    const call = send ?? ((cmd) => client.send(cmd));
    const out = await call(new ConverseCommand({
      modelId: process.env.AGENT_MODEL_ID ?? 'global.amazon.nova-2-lite-v1:0',
      messages: [{ role: 'user', content: [{ text: `Write this Indian first name in Hindi (Devanagari script). Reply with the name only.\nName: ${n.slice(0, 40)}` }] }],
      inferenceConfig: { maxTokens: 30, temperature: 0 },
    }));
    const text = (out.output?.message?.content ?? []).map((c) => c.text ?? '').join('')
      .replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim();
    if (text && isDevanagari(text) && text.length <= 30) return text;
    console.warn(JSON.stringify({ msg: 'transliteration_rejected', name: n, text }));
  } catch (e) {
    console.warn(JSON.stringify({ msg: 'transliteration_failed', error: String(e) }));
  }
  return null; // keep the original name; try again next time
}

// Fills farmer.nameHi if it's missing. Returns the (possibly updated) farmer.
export async function ensureHindiName(farmer, save) {
  if (!farmer || farmer.nameHi) return farmer;
  const nameHi = await toDevanagari(farmer.name);
  if (!nameHi) return farmer;
  const updated = { ...farmer, nameHi };
  await save(updated);
  return updated;
}
