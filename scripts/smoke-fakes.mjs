// End-to-end check of all three functions with fake AWS services, fake Telegram and a scripted
// fake Bedrock model, so the real Strands agent loop runs without any cloud calls.
// Run: node scripts/smoke-fakes.mjs
import assert from 'node:assert/strict';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SSMClient } from '@aws-sdk/client-ssm';
import { PollyClient } from '@aws-sdk/client-polly';
import { TranscribeStreamingClient } from '@aws-sdk/client-transcribe-streaming';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';

Object.assign(process.env, {
  FARMERS_TABLE: 'F', ALERTS_TABLE: 'A', AUDIO_TABLE: 'C', AWS_REGION: 'ap-south-1',
  TOKEN_PARAM: '/paala/telegram-token', SECRET_PARAM: '/paala/webhook-secret', AGENT_FUNCTION: 'agent',
  DASHBOARD_PASSWORD_PARAM: '/paala/dashboard-password',
});

// ---- fake DynamoDB + SSM ----
const tables = { F: new Map(), A: new Map(), C: new Map() };
const keyOf = (t, k) => (t === 'F' ? k.chatId : t === 'C' ? k.k : `${k.chatId}|${k.alertId}`);
DynamoDBDocumentClient.prototype.send = async function (cmd) {
  const n = cmd.constructor.name; const i = cmd.input; const t = tables[i.TableName];
  const fail = () => { const e = new Error('cond'); e.name = 'ConditionalCheckFailedException'; throw e; };
  if (n === 'GetCommand') return { Item: t.get(keyOf(i.TableName, i.Key)) };
  if (n === 'ScanCommand') return { Items: [...t.values()] };
  if (n === 'PutCommand') {
    const k = keyOf(i.TableName, i.Item);
    if (i.ConditionExpression && t.has(k)) fail();
    t.set(k, structuredClone(i.Item)); return {};
  }
  if (n === 'UpdateCommand') {
    const k = keyOf(i.TableName, i.Key); const item = t.get(k); const v = i.ExpressionAttributeValues;
    if (i.ConditionExpression?.includes('attribute_exists') && !item) fail();
    if (i.ConditionExpression?.includes('agentCount <') && !(item.agentDay === v[':d'] && item.agentCount < v[':lim'])) fail();
    const it = item ?? { ...i.Key };
    if (i.UpdateExpression.includes('agentCount + :one')) it.agentCount += 1;
    else if (i.UpdateExpression.includes('agentCount = :one')) { it.agentCount = 1; it.agentDay = v[':d']; }
    if (v[':a']) { it.ack = v[':a']; it.ackVia = v[':v']; }
    t.set(k, it); return {};
  }
  throw new Error(`unmocked ${n}`);
};
SSMClient.prototype.send = async (cmd) => (cmd.constructor.name === 'GetParameterCommand'
  ? { Parameter: { Value: 'officer-pw' } }
  : { Parameters: [{ Name: '/paala/telegram-token', Value: 'TOKEN' }, { Name: '/paala/webhook-secret', Value: 'SECRET' }] });

// ---- fake Polly, Transcribe, Lambda ----
let pollyCalls = 0;
PollyClient.prototype.send = async (cmd) => {
  pollyCalls += 1;
  assert.equal(cmd.input.OutputFormat, 'ogg_opus');
  assert.doesNotMatch(cmd.input.Text, /[⚠️🌾✅]/u);
  return { AudioStream: { transformToByteArray: async () => new Uint8Array([79, 103, 103, 83]) } };
};
TranscribeStreamingClient.prototype.send = async (cmd) => {
  assert.equal(cmd.input.LanguageCode, 'hi-IN');
  assert.equal(cmd.input.MediaEncoding, 'ogg-opus');
  let bytes = 0; for await (const c of cmd.input.AudioStream) bytes += c.AudioEvent.AudioChunk.length;
  assert.ok(bytes > 0);
  return { TranscriptResultStream: (async function* () {
    yield { TranscriptEvent: { Transcript: { Results: [{ IsPartial: true, Alternatives: [{ Transcript: 'आज रात' }] }] } } };
    yield { TranscriptEvent: { Transcript: { Results: [{ IsPartial: false, Alternatives: [{ Transcript: 'आज रात पाला पड़ेगा क्या मुझे क्या करना चाहिए' }] }] } } };
  })() };
};
const agentQueue = [];
LambdaClient.prototype.send = async (cmd) => {
  assert.equal(cmd.input.InvocationType, 'Event');
  agentQueue.push(JSON.parse(Buffer.from(cmd.input.Payload).toString())); return { StatusCode: 202 };
};

// ---- scripted fake Bedrock (Converse): forecast tool -> advice tool -> answer ----
const bedrockInputs = [];
let nameCalls = 0;
BedrockRuntimeClient.prototype.send = async (cmd) => {
  assert.equal(cmd.constructor.name, 'ConverseCommand');
  if (!cmd.input.toolConfig && /Devanagari/.test(cmd.input.messages[0].content[0].text)) {
    nameCalls += 1; // one-time Hindi name conversion
    return { output: { message: { role: 'assistant', content: [{ text: 'रमेश' }] } }, stopReason: 'end_turn' };
  }
  bedrockInputs.push(cmd.input);
  const toolResults = cmd.input.messages.flatMap((m) => m.content).filter((c) => c.toolResult).length;
  const usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 };
  const useTool = (name, input) => ({ output: { message: { role: 'assistant', content: [
    { text: '<thinking>need data</thinking>' }, { toolUse: { toolUseId: `t${toolResults}`, name, input } }] } },
  stopReason: 'tool_use', usage, metrics: { latencyMs: 5 } });
  if (toolResults === 0) return useTool('get_frost_forecast', { night: 'tonight' });
  if (toolResults === 1) return useTool('get_protection_advice', { frost_risk: 'high' });
  return { output: { message: { role: 'assistant', content: [{ text: '<thinking>done</thinking>हाँ, आज रात तीन बजे पाला पड़ सकता है। सूरज ढलने से पहले खेत में हल्की सिंचाई कर दें।' }] } },
    stopReason: 'end_turn', usage, metrics: { latencyMs: 5 } };
};

// ---- fake internet: Telegram + Open-Meteo ----
const sent = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.includes('/file/botTOKEN/')) return { ok: true, arrayBuffer: async () => new Uint8Array(20000).buffer };
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    const body = opts.body instanceof FormData ? Object.fromEntries([...opts.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '<audio>'])) : JSON.parse(opts.body);
    sent.push({ method, ...body });
    const result = method === 'getFile' ? { file_path: 'voice/file_1.oga' }
      : method === 'sendVoice' ? { voice: { file_id: `FILE_${sent.length}` } } : {};
    return { ok: true, json: async () => ({ ok: true, result }) };
  }
  if (url.includes('geocoding-api')) return { ok: true, json: async () => ({ results: [{ latitude: 27.18, longitude: 78.01, name: 'Agra', admin1: 'Uttar Pradesh' }] }) };
  if (url.includes('api.open-meteo.com')) {
    const time = []; const t = [];
    const now = new Date(Date.now() + 330 * 60000);
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1);
    for (let i = 0; i < 96; i++) {
      const d = new Date(start + i * 3600000); time.push(`${d.toISOString().slice(0, 13)}:00`);
      t.push(d.getUTCHours() >= 3 && d.getUTCHours() <= 6 ? 0.8 : 7);
    }
    return { ok: true, json: async () => ({ hourly: { time, temperature_2m: t, dew_point_2m: t.map(() => -2), cloud_cover: t.map(() => 5), wind_speed_10m: t.map(() => 3) } }) };
  }
  throw new Error(`unexpected fetch ${url}`);
};

const { handler: bot } = await import('../src/bot.mjs');
const { handler: frost } = await import('../src/frost-check.mjs');
const { handler: agent } = await import('../src/agent.mjs');
const call = (update) => bot({ headers: { 'x-telegram-bot-api-secret-token': 'SECRET' }, body: JSON.stringify(update) });
const from = { first_name: 'Ramesh' }; const chat = { id: 42 };

// 1. Registration -> tonight is HIGH -> voice note (Polly once)
await call({ message: { chat, from, text: '/start' } });
await call({ message: { chat, from, text: 'Agra' } });
await call({ callback_query: { id: 'c1', from, data: 'crop:potato', message: { chat, message_id: 1 } } });
assert.equal(sent.at(-1).method, 'sendVoice', 'tonight HIGH should be a voice note');
assert.equal(pollyCalls, 1);

// 2. /aaj again -> same alert audio comes from the cache (no new Polly call)
await call({ message: { chat, from, text: '/aaj' } });
assert.equal(sent.at(-1).method, 'sendVoice'); assert.match(sent.at(-1).voice, /^FILE_/);
assert.equal(pollyCalls, 1, 'second identical alert must reuse cached file_id');

// 3. 4 PM run -> voice alert with ✅/❌ buttons, cached audio
const r16 = await frost({ slot: '16' });
assert.equal(r16.sent, 1);
const rm = sent.at(-1).reply_markup;
assert.equal((typeof rm === 'string' ? JSON.parse(rm) : rm).inline_keyboard[0].length, 2);

// 4. Farmer sends a voice note -> bot hands off to agent -> transcript + spoken answer
await call({ message: { chat, from, voice: { file_id: 'VOICE1', duration: 4 } } });
assert.deepEqual(agentQueue.at(-1), { chatId: '42', voiceFileId: 'VOICE1' });
await agent(agentQueue.at(-1));
const youSaid = sent.find((m) => m.text?.startsWith('🎙️'));
assert.ok(youSaid, 'transcript echoed back');
const reply = sent.at(-1);
assert.equal(reply.method, 'sendVoice'); assert.doesNotMatch(reply.caption, /thinking/);
assert.equal(bedrockInputs.length, 3, 'agent loop: forecast tool, advice tool, answer');
assert.equal(tables.F.get('42').nameHi, 'रमेश', 'Hindi name saved once');
assert.equal(nameCalls, 1);
assert.match(bedrockInputs[0].system.map((x) => x.text).join(''), /रमेश जी/);
assert.ok(bedrockInputs[0].toolConfig.tools.map((x) => x.toolSpec.name).includes('record_field_action'));

// 5. Farmer types "pani de diya" -> agent records the action (scripted model answers, tool called directly here)
const { buildTools } = await import('../src/agent.mjs');
const farmer = tables.F.get('42');
const record = buildTools(farmer, []).find((t) => t.name === 'record_field_action');
await record.invoke({ action: 'irrigated' });
const alert16 = [...tables.A.values()].find((a) => a.alertId.endsWith('#16'));
assert.equal(alert16.ack, 'irrigated'); assert.equal(alert16.ackVia, 'agent');

// 6. Daily cap
tables.F.get('42').agentCount = 30;
const before = sent.length;
await agent({ chatId: '42', text: 'kal?' });
assert.match(sent.at(-1).text, /सीमा/); assert.equal(sent.length, before + 1);

// 6b. /start from a registered farmer keeps the field
await call({ message: { chat, from, text: '/start' } });
assert.equal(tables.F.get('42').step, 'done'); assert.equal(tables.F.get('42').crop, 'potato');
assert.match(sent.at(-1).text, /पहले से दर्ज/);

// 7. Demo farmers: alert recorded for the dashboard, never messaged
tables.F.set('demo-01', { chatId: 'demo-01', name: 'रमेश', crop: 'mustard', place: 'Hisar', lat: 29.15, lon: 75.72, step: 'done', demo: true });
const sentBefore = sent.length;
const r16demo = await frost({ slot: '16' });
assert.equal(r16demo.demoRecorded, 1);
assert.ok(tables.A.has('demo-01|' + [...tables.A.values()].find((a) => a.chatId === 'demo-01').alertId));
assert.ok(!sent.slice(sentBefore).some((m) => m.chat_id === 'demo-01'), 'demo farmers are never messaged');

// 8. Dashboard: page, login, overview, backtest
const { handler: dash } = await import('../src/dashboard.mjs');
const req = (method, rawPath, { body, cookies } = {}) => dash({ rawPath, requestContext: { http: { method } }, body, cookies });
const page = await req('GET', '/');
assert.equal(page.statusCode, 200); assert.match(page.body, /पाला/);
assert.equal(page.headers['referrer-policy'], 'strict-origin-when-cross-origin');
assert.equal((await req('GET', '/api/overview')).statusCode, 401);
assert.equal((await req('POST', '/api/login', { body: JSON.stringify({ password: 'nope' }) })).statusCode, 401);
const login = await req('POST', '/api/login', { body: JSON.stringify({ password: 'officer-pw' }) });
assert.equal(login.statusCode, 200);
const cookie = login.cookies[0].split(';')[0];
assert.match(login.cookies[0], /HttpOnly; Secure; SameSite=Strict/);
const ov = await req('GET', '/api/overview', { cookies: [cookie] });
assert.equal(ov.statusCode, 200);
const overview = JSON.parse(ov.body);
assert.equal(overview.stats.fields, 2); assert.equal(overview.stats.demoFields, 1);
assert.ok(!ov.body.includes('"42"'), 'raw chat ids are not exposed');
const me = overview.fields.find((f) => !f.demo);
assert.equal(me.name, 'रमेश'); assert.ok(me.nightTemps.length >= 9, 'hourly night temperatures for the sparkline');
assert.equal(me.action, 'irrigated'); assert.equal(me.actionVia, 'agent');
assert.equal((await req('GET', '/api/overview', { cookies: ['paala_session=forged'] })).statusCode, 401);
assert.deepEqual(JSON.parse((await req('GET', '/api/backtest', { cookies: [cookie] })).body), { missing: true });
assert.doesNotMatch(page.body, /cartocdn/, 'no keyed map tiles');
console.log(`dashboard: ${overview.stats.fields} fields, ${overview.stats.alerted} alerted, ${overview.stats.acted} acted`);

console.log('\nALL SMOKE CHECKS PASSED');
console.log(`Polly calls: ${pollyCalls}, Bedrock calls: ${bedrockInputs.length}, Telegram calls: ${sent.length}`);
for (const m of sent.filter((x) => ['sendMessage', 'sendVoice'].includes(x.method)).slice(-4)) {
  console.log(`>> [${m.method}] ${(m.text ?? m.caption).replace(/\n/g, ' | ').slice(0, 140)}`);
}
