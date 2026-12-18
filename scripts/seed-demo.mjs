// Adds (or removes) clearly-labelled demo farmers so the officer dashboard has a realistic spread of fields.
// Demo farmers get real frost risk from the real forecast for their location, and the 4 PM / 9 PM runs
// record alerts for them, but they are NEVER messaged (their chat ids start with "demo-").
//
//   npm run demo:seed                 add the demo farmers
//   npm run demo:seed -- --simulate   also mark ~60% of tonight's demo HIGH alerts as answered
//                                     (stored with ackVia = "simulated", shown as simulated in the dashboard)
//   npm run demo:seed -- --history    replay the last 9 nights for demo farmers from the REAL forecasts
//                                     for their towns (alerts marked replayed; responses simulated)
//   npm run demo:seed -- --remove     delete all demo farmers and their alerts
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, PutCommand, ScanCommand, DeleteCommand, UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { CloudFormationClient, DescribeStackResourceCommand } from '@aws-sdk/client-cloudformation';
import {
  toHours, hoursInWindow, assessNight, nightWindow,
} from '../src/lib/frost-rule.mjs';

const REGION = process.env.AWS_REGION ?? 'ap-south-1';
const STACK = 'paala';
const cfn = new CloudFormationClient({ region: REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));

async function tableName(logicalId) {
  const out = await cfn.send(new DescribeStackResourceCommand({ StackName: STACK, LogicalResourceId: logicalId }));
  return out.StackResourceDetail.PhysicalResourceId;
}

// Fictional names; real towns in the potato and mustard belts plus a few frost-prone hill valleys.
export const DEMO = [
  ['रमेश', 'potato', 'Agra, Uttar Pradesh', 27.18, 78.01],
  ['सुनीता', 'potato', 'Firozabad, Uttar Pradesh', 27.15, 78.4],
  ['राकेश', 'potato', 'Farrukhabad, Uttar Pradesh', 27.39, 79.58],
  ['अनीता', 'potato', 'Kannauj, Uttar Pradesh', 27.06, 79.92],
  ['मुकेश', 'potato', 'Hathras, Uttar Pradesh', 27.6, 78.05],
  ['विनोद', 'mustard', 'Bharatpur, Rajasthan', 27.22, 77.49],
  ['कमला', 'mustard', 'Alwar, Rajasthan', 27.55, 76.6],
  ['सुरेश', 'mustard', 'Sikar, Rajasthan', 27.61, 75.14],
  ['भंवर', 'mustard', 'Churu, Rajasthan', 28.3, 74.95],
  ['हरप्रीत', 'mustard', 'Sri Ganganagar, Rajasthan', 29.92, 73.88],
  ['जगदीश', 'mustard', 'Hisar, Haryana', 29.15, 75.72],
  ['सरोज', 'mustard', 'Bhiwani, Haryana', 28.79, 76.13],
  ['राजबीर', 'mustard', 'Rewari, Haryana', 28.2, 76.62],
  ['महेंद्र', 'chana', 'Narnaul, Haryana', 28.04, 76.11],
  ['बलविंदर', 'potato', 'Jalandhar, Punjab', 31.33, 75.58],
  ['गुरप्रीत', 'potato', 'Hoshiarpur, Punjab', 31.53, 75.91],
  ['जसविंदर', 'potato', 'Kapurthala, Punjab', 31.38, 75.38],
  ['कुलदीप', 'chana', 'Bathinda, Punjab', 30.21, 74.95],
  ['मनजीत', 'nursery', 'Amritsar, Punjab', 31.63, 74.87],
  ['पूनम', 'nursery', 'Meerut, Uttar Pradesh', 28.98, 77.71],
  ['दीपक', 'nursery', 'Kullu, Himachal Pradesh', 31.96, 77.11],
  ['लता', 'nursery', 'Mandi, Himachal Pradesh', 31.71, 76.93],
  ['ओम प्रकाश', 'potato', 'Kangra, Himachal Pradesh', 32.1, 76.27],
  ['संजय', 'wheat', 'Karnal, Haryana', 29.69, 76.99],
].map(([name, crop, place, lat, lon], i) => ({
  sensitive: crop !== 'wheat',
  chatId: `demo-${String(i + 1).padStart(2, '0')}`,
  name, crop, place, lat, lon, step: 'done', demo: true, createdAt: new Date().toISOString(),
}));

async function scanAll(table) {
  const items = []; let ExclusiveStartKey;
  do {
    const out = await ddb.send(new ScanCommand({ TableName: table, ExclusiveStartKey }));
    items.push(...(out.Items ?? [])); ExclusiveStartKey = out.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// Same input always gives the same simulated answer, so re-running doesn't shuffle the history.
export function simulatedResponse(chatId, night) {
  let h = 7;
  for (const c of `${chatId}|${night}`) h = (h * 31 + c.charCodeAt(0)) % 100003;
  const r = h % 100;
  if (r < 50) return 'irrigated';
  if (r < 62) return 'covered';
  if (r < 75) return 'could_not';
  return null; // no reply
}

async function replayHistory(alertsTable, nightsBack = 9) {
  const tonight = nightWindow().nightDate;
  const nights = Array.from({ length: nightsBack }, (_, i) => addDays(tonight, -(nightsBack - i)));
  let written = 0; let high = 0;
  for (const f of DEMO) {
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${f.lat}&longitude=${f.lon}&hourly=temperature_2m,dew_point_2m,cloud_cover,wind_speed_10m`
      + `&timezone=Asia%2FKolkata&past_days=${nightsBack + 2}&forecast_days=1&wind_speed_unit=kmh`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) { console.warn(`  ${f.place}: weather HTTP ${res.status}, skipped`); continue; }
    const hours = toHours((await res.json()).hourly);
    for (const night of nights) {
      const a = assessNight(hoursInWindow(hours, { start: `${night}T22:00`, end: `${addDays(night, 1)}T08:00` }));
      if (a.level !== 'HIGH' && a.level !== 'MEDIUM') continue;
      if (!f.sensitive) continue;
      const action = a.level === 'HIGH' ? simulatedResponse(f.chatId, night) : null;
      const item = {
        chatId: f.chatId, alertId: `${night}#16`, level: a.level, minTemp: a.minTemp, coldestTime: a.coldestTime,
        reasons: a.reasons, crop: f.crop, lat: f.lat, lon: f.lon, demo: true, replayed: true,
        forecastSource: 'open-meteo', sentAt: new Date(`${night}T10:30:00Z`).toISOString(),
        ...(action ? { ack: action, ackVia: 'simulated', ackAt: new Date(`${night}T12:00:00Z`).toISOString() } : {}),
      };
      try {
        await ddb.send(new PutCommand({ TableName: alertsTable, Item: item, ConditionExpression: 'attribute_not_exists(alertId)' }));
        written += 1; if (a.level === 'HIGH') high += 1;
      } catch (e) {
        if (e.name !== 'ConditionalCheckFailedException') throw e;
      }
      await sleep(220); // stay inside 5 write units per second
    }
    process.stdout.write('.');
  }
  console.log(`\nReplayed ${nights[0]} to ${nights.at(-1)}: ${written} demo alerts from real forecasts (${high} high, rest watch).`);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const farmers = await tableName('FarmersTable');
  const alerts = await tableName('AlertsTable');

  if (args.has('--remove')) {
    let n = 0;
    for (const f of await scanAll(farmers)) {
      if (f.chatId.startsWith('demo-')) { await ddb.send(new DeleteCommand({ TableName: farmers, Key: { chatId: f.chatId } })); n++; }
    }
    for (const a of await scanAll(alerts)) {
      if (a.chatId.startsWith('demo-')) await ddb.send(new DeleteCommand({ TableName: alerts, Key: { chatId: a.chatId, alertId: a.alertId } }));
    }
    console.log(`Removed ${n} demo farmers and their alerts.`);
    return;
  }

  for (const f of DEMO) {
    const { sensitive, ...item } = f;
    await ddb.send(new PutCommand({ TableName: farmers, Item: { ...item, updatedAt: new Date().toISOString() } }));
    await new Promise((r) => setTimeout(r, 120)); // stay inside 5 write units per second
  }
  console.log(`Added ${DEMO.length} demo farmers (chat ids demo-01 … demo-${DEMO.length}). They are never messaged.`);

  if (args.has('--history')) await replayHistory(alerts);

  if (args.has('--simulate')) {
    const actions = ['irrigated', 'irrigated', 'covered', 'could_not', null];
    let n = 0; let updated = 0;
    for (const a of await scanAll(alerts)) {
      if (!a.chatId.startsWith('demo-') || !a.alertId.endsWith('#16') || a.level !== 'HIGH' || a.ack) continue;
      const action = actions[n++ % actions.length];
      if (!action) continue; // some demo farmers stay silent, like real ones
      updated += 1;
      await ddb.send(new UpdateCommand({
        TableName: alerts, Key: { chatId: a.chatId, alertId: a.alertId },
        UpdateExpression: 'SET ack = :a, ackAt = :t, ackVia = :v',
        ExpressionAttributeValues: { ':a': action, ':t': new Date().toISOString(), ':v': 'simulated' },
      }));
    }
    console.log(n ? `Marked simulated responses on ${updated} of ${n} demo HIGH alerts (shown as "simulated" in the dashboard).`
      : 'No demo HIGH alerts yet. Run this again after the 4 PM run (or after `npm run check:now`).');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
}
