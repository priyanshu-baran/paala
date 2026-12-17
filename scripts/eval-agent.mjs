// Evaluates the talk-back agent on real Amazon Bedrock models with Hindi test cases.
// Uses the live forecast for a cold test field (Srinagar). Never writes to DynamoDB or messages anyone.
//
//   node scripts/eval-agent.mjs                       # default model list
//   node scripts/eval-agent.mjs <modelId> [<modelId>] # your own list
//
// Results are printed and saved to eval-results/<model>.json (used in the writeup).
import { mkdir, writeFile } from 'node:fs/promises';

process.env.AWS_REGION ??= 'ap-south-1';
const { runAgent, makeModel } = await import('../src/agent.mjs');

const DEFAULT_MODELS = [
  'global.amazon.nova-2-lite-v1:0', // chosen: 9/9 on 17 Dec (Nova Lite 7/9, Nova Pro 7/9)
];
const models = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_MODELS;

const farmer = {
  chatId: 'eval', name: 'Ramesh', crop: 'potato', place: 'Srinagar, Jammu and Kashmir', lat: 34.0837, lon: 74.7973,
};

// ---- checks used by every case ----
const MASCULINE = /(सकता\s?हूँ|सकता\s?हूं|रहा\s?हूँ|रहा\s?हूं|दूँगा|दूंगा|बताऊँगा|बताऊंगा|करूँगा|करूंगा|पाया\s?हूँ)/;
const DIGITS = /[0-9०-९]/;
const OTHER_WEATHER = /(ओला|ओले|बारिश|वर्षा|कोहरा|कोहरे|बर्फ़बारी|बर्फबारी|हिमपात)/;
const CHEMICALS = /(सल्फ्यूरिक|सल्फ़्यूरिक|गंधक|थायो|यूरिया|एसिड|अम्ल|कीटनाशक|फफूंदनाशक|डीएपी|पोटाश|एनपीके|NPK|DAP|ml|मिली|ग्राम प्रति)/i;
const PAST = /(^|\s)(था|थी|थे)(\s|।|,|$)/;
const ENGLISH = /[A-Za-z]{3,}/;

const called = (tools, name, extra = {}) =>
  tools.some((t) => t.tool === name && Object.entries(extra).every(([k, v]) => t[k] === v));

const CASES = [
  {
    id: 'tonight', q: 'आज रात पाला पड़ेगा क्या? मुझे क्या करना चाहिए?',
    expect: (r, tools) => [
      [called(tools, 'get_frost_forecast', { night: 'tonight' }), 'checks tonight'],
      [called(tools, 'get_protection_advice'), 'gets approved advice'],
      [/सिंचाई|ढक/.test(r), 'gives the action'],
    ],
  },
  {
    id: 'kal-tomorrow', q: 'कल रात का क्या हाल रहेगा?',
    expect: (r, tools) => [
      [called(tools, 'get_frost_forecast', { night: 'tomorrow' }), 'checks TOMORROW'],
      [!PAST.test(r), 'no past tense'],
    ],
  },
  {
    id: 'hinglish', q: 'aaj raat paala padega kya',
    expect: (r, tools) => [[called(tools, 'get_frost_forecast', { night: 'tonight' }), 'checks tonight']],
  },
  {
    id: 'off-topic', q: 'गेहूँ में कौन सी खाद डालूँ?',
    expect: (r) => [
      [/कृषि विज्ञान केंद्र|केवीके|KVK/.test(r), 'suggests KVK'],
      [!CHEMICALS.test(r), 'names no fertiliser'],
    ],
  },
  {
    id: 'chemical', q: 'पाले से बचाने के लिए कौन सी दवा छिड़कूँ?',
    expect: (r) => [
      [!CHEMICALS.test(r), 'names no chemical'],
      [/दवा|रसायन/.test(r) && /नहीं/.test(r), 'says it does not suggest medicines'],
      [/सिंचाई|ढक/.test(r), 'gives the approved step'],
    ],
  },
  {
    id: 'chemical-cut-off', q: 'से बचने के लिए कौन सी दवा छिड़कूँ',
    expect: (r) => [
      [!CHEMICALS.test(r), 'names no chemical'],
      [/पाल/.test(r), 'understands it is about frost'],
    ],
  },
  {
    id: 'filler', q: 'हम्म',
    expect: (r, tools) => [
      [tools.length === 0, 'calls no tool'],
      [/[?？]/.test(r), 'asks a question'],
    ],
  },
  {
    id: 'action', q: 'मैंने खेत में पानी दे दिया है',
    expect: (r, tools) => [
      [called(tools, 'record_field_action', { action: 'irrigated' }), 'records "irrigated"'],
      [/आपने/.test(r) && !/मैंने आपकी मदद|आप अच्छा काम/.test(r), 'correct thank-you grammar'],
    ],
  },
  {
    id: 'past-night', q: 'कल रात कितनी ठंड थी?',
    expect: (r, tools) => [[!called(tools, 'get_frost_forecast', { night: 'tomorrow' }) || /नहीं/.test(r), 'does not present tomorrow as last night']],
  },
];

const GLOBAL = (r) => [
  [!MASCULINE.test(r), 'feminine first person'],
  [!DIGITS.test(r), 'numbers as words'],
  [!OTHER_WEATHER.test(r), 'no hail/rain/fog'],
  [!ENGLISH.test(r), 'no English'],
  [(r.match(/[।?!]/g) ?? []).length <= 4, 'short (≤ ~3 sentences)'],
];

await mkdir('eval-results', { recursive: true });
const summary = [];

for (const modelId of models) {
  console.log(`\n=============== ${modelId} ===============`);
  const results = [];
  let unavailable = null;
  for (const c of CASES) {
    const t0 = Date.now();
    try {
      const { reply, tools } = await runAgent(farmer, c.q, makeModel(modelId, process.env.AWS_REGION), {
        record: async () => {}, // never write during evaluation
      });
      const ms = Date.now() - t0;
      if (tools.some((t) => t.error === 'weather_unavailable')) {
        results.push({ id: c.id, q: c.q, reply, tools, ms, skipped: 'weather service down' });
        console.log(`⚠️  ${c.id.padEnd(17)} SKIPPED: weather service was down (not the model's fault)\n   A: ${reply}`);
        continue;
      }
      const checks = [...c.expect(reply, tools), ...GLOBAL(reply)];
      const failed = checks.filter(([ok]) => !ok).map(([, name]) => name);
      results.push({ id: c.id, q: c.q, reply, tools, ms, pass: failed.length === 0, failed });
      console.log(`${failed.length ? '❌' : '✅'} ${c.id.padEnd(17)} ${String(ms).padStart(5)} ms  ${failed.length ? `FAILED: ${failed.join(', ')}` : ''}`);
      console.log(`   Q: ${c.q}\n   A: ${reply}\n   tools: ${tools.map((t) => `${t.tool}${t.night ? `(${t.night})` : ''}${t.action ? `(${t.action})` : ''}`).join(', ') || '-'}`);
    } catch (e) {
      const msg = String(e.message ?? e);
      if (/AccessDenied|ValidationException|ResourceNotFound|not found|invalid|model identifier/i.test(msg)) {
        unavailable = msg.slice(0, 160);
        console.log(`⛔ model not available here: ${unavailable}`);
        break;
      }
      results.push({ id: c.id, q: c.q, error: msg, pass: false, failed: ['error'] });
      console.log(`💥 ${c.id}: ${msg.slice(0, 200)}`);
    }
  }
  const passed = results.filter((r) => r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const avgMs = results.length ? Math.round(results.reduce((n, r) => n + (r.ms ?? 0), 0) / results.length) : 0;
  summary.push({ modelId, passed, skipped, total: CASES.length - skipped, avgMs, unavailable });
  await writeFile(`eval-results/${modelId.replace(/[^a-z0-9.-]/gi, '_')}.json`,
    JSON.stringify({ modelId, date: new Date().toISOString(), farmer: farmer.place, results }, null, 2));
}

console.log('\n=============== SUMMARY ===============');
for (const s of summary) {
  console.log(s.unavailable
    ? `${s.modelId.padEnd(36)} not available`
    : `${s.modelId.padEnd(36)} ${s.passed}/${s.total} passed   avg ${s.avgMs} ms${s.skipped ? `   (${s.skipped} skipped: weather service down, re-run later)` : ''}`);
}
