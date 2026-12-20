# पाला · Paala

**Field-level frost warnings for farmers, in Hindi, by voice.**

Every winter in north India, one clear, still night can freeze a potato or mustard field black by morning. The fix is cheap and well known: water the field lightly, or cover young plants, before sunset. The hard part is knowing *which* evening. Paala checks the night forecast for each farmer's own field and, at 4 PM, tells them in a Hindi voice note whether frost is coming and the one thing to do before sunset. Farmers can reply, or ask questions, by voice.

> Built for WeMakeDevs × AWS **Winter Hacks** (Bharat Builds Tour), 17–20 Dec 2026.
>
> **Demo video (3 min):** https://youtu.be/qrGpGP6Dh3Y

![How Paala runs on AWS](docs/architecture.png)

## How it works

1. A farmer opens the Telegram bot, shares the field's location (or types the village name) and picks the crop: potato, mustard, chana, vegetable nursery or wheat.
2. Every day at 4 PM IST, Amazon EventBridge Scheduler runs a Lambda that fetches the hourly forecast for 10 PM–8 AM at each field and applies the frost rule. The forecast comes from Open-Meteo; if it's down, from MET Norway instead.
3. If the risk is high, the farmer gets a **Hindi voice note** (Amazon Polly, neural voice Kajal) with the text as caption, one action to take, and two buttons: "✅ सिंचाई कर दी" (done) / "❌ नहीं हो पाया" (couldn't).
4. A 4:30 PM catch-up run reaches anyone the 4 PM run missed. Alerts are written once per farmer per night, so nobody gets two.
5. At 9 PM a fresh forecast is checked, and reminders go only to farmers still at high risk who haven't replied.
6. **Talk back:** the farmer can reply by voice or text ("आज रात पाला पड़ेगा क्या?", "मैंने खेत में पानी दे दिया है"). Amazon Transcribe turns Hindi speech into text, an agent built with Strands Agents on Amazon Bedrock answers using three tools (the field's forecast, approved advice, record what the farmer did), and the reply comes back as a Hindi voice note.
7. **Officer dashboard:** agriculture officers see tonight's at-risk fields, who acted, and who to call.

### Frost rule
Hours from 10 PM to 8 AM are checked one by one. A *clear, calm* hour has cloud cover ≤ 30% and wind ≤ 8 km/h.
- **High (voice alert):** any hour ≤ 1°C, or ≥ 2 consecutive clear, calm hours ≤ 3°C, or a Medium night with dew point ≤ 0°C (dry air → black frost).
- **Medium (watch message):** any clear, calm hour ≤ 5°C.
- **Low:** no message.

These thresholds are raised by a calibration offset (`FrostOffsetC`, 0–3°C, set at deploy time). The deployed version uses **+3°C**, based on the backtest below. Wheat is shown but not alerted.

### Safety
- Farming advice comes only from a fixed table based on IMD's cold-wave advisory. The AI chooses which line applies; it never invents advice.
- Questions about chemicals or medicines are refused, with the approved step given instead.
- Thank-you messages after a farmer reports an action are fixed, grammar-checked sentences.
- If the weather can't be fetched, Paala says so instead of guessing.

## Does it work? Last winter, replayed
`npm run backtest` replays **1 Dec 2025 – 15 Feb 2026** at 8 places in Punjab, Haryana, Rajasthan and Uttar Pradesh (616 place-nights), using the forecast made **24 hours earlier** (Open-Meteo Previous Runs API). It's checked against 5 frost nights reported in the news (11 Jan 2026: Gurugram, Bathinda, Fatehpur, Narnaul; 25 Jan 2026: Gurugram) and against reanalysis of the actual weather.

**Finding:** on the reported frost nights the forecast low was on average **2.6°C warmer** than the station thermometers (a forecast grid square is several km wide, while frost forms in the coldest open ground). So we measured what correcting for it costs:

| Threshold shift | Reported frost nights with a voice alert | Voice alerts per farmer per season |
|---|---|---|
| +0°C | 2 of 5 | 0.8 |
| +1°C | 3 of 5 | 2 |
| +2°C | 4 of 5 | 4 |
| **+3°C (in use)** | **5 of 5** | **6** |

Five reported nights is a small sample; the shift is justified by the measured bias, not by "catching all five". The dashboard's *Last winter* tab shows each reported night, this table and a night-by-night heatmap.

## Choosing the model
`npm run eval` runs 9 Hindi test cases with automatic checks (right tool and right night, feminine Hindi forms to match the voice, numbers as words, no invented hail or rain, no English, no chemical names, short replies).

| Model | Passed | Note |
|---|---|---|
| Amazon Nova Lite | 7 / 9 | recorded actions the farmer never reported |
| Amazon Nova Pro | 7 / 9 | same problem |
| **Amazon Nova 2 Lite** | **9 / 9** | about 2.1 s per answer → **chosen** |

Results are saved in `eval-results/`.

## Officer dashboard
A password-protected page (Lambda behind Amazon CloudFront):
- **Tonight:** a night strip from 4 PM to 8 AM with Paala's schedule and each at-risk field at its coldest hour; a map of every field by risk; "call these farmers"; and a table with each field's night temperature curve and what happened.
- **History:** the last 10 nights, alerts sent versus farmers who protected their field, couldn't, or didn't reply.
- **Last winter:** the backtest above.

Farmer names are shown in Hindi script (converted once with Bedrock), locations are rounded to about 1 km, and chat ids never leave the server. Light, dark and automatic themes; works on a phone; every risk colour comes with a shape and a word. Demo farmers are labelled DEMO, get real forecasts for real towns, are never messaged, and any replies are marked "simulated".

## AWS services

| Part | Service |
|---|---|
| Telegram webhook | AWS Lambda + Function URL |
| 4:00 PM, 4:30 PM and 9:00 PM checks | Amazon EventBridge Scheduler (Asia/Kolkata time zone) |
| Farmers, alerts, audio cache | Amazon DynamoDB (provisioned capacity) |
| Hindi voice notes | Amazon Polly (neural, Kajal, Ogg/Opus) |
| Hindi speech → text | Amazon Transcribe streaming (hi-IN) |
| Talk-back agent | Strands Agents (AWS open source, TypeScript) + Amazon Bedrock (Nova 2 Lite, Converse API) |
| Agent hand-off | Lambda async invoke (the bot answers Telegram at once) |
| Officer dashboard | AWS Lambda Function URL + Amazon CloudFront |
| Secrets | AWS Systems Manager Parameter Store (SecureString) |
| Logs | Amazon CloudWatch Logs (7-day retention) |
| Infrastructure as code | AWS SAM |

Region: ap-south-1 (Mumbai). Lambda, EventBridge Scheduler, DynamoDB, Parameter Store, CloudWatch and CloudFront run inside the always-free tier. Polly, Transcribe and Bedrock cost a few cents and were covered by event credits.

Cost guards: Polly audio cached by Telegram `file_id` (each unique alert is synthesized once), at most 30 AI conversations per farmer per day, no automatic retries on the agent, and AWS Budgets alerts.

## Known limitations
- Telegram, not WhatsApp or phone calls. WhatsApp Business setup didn't fit three days; a production version would use WhatsApp or IVR.
- Frost thresholds are rules of thumb tuned on a small backtest, not a trained model.
- Bedrock is called through the `global.` inference profile, so requests may be processed outside India. A production version would use a regional profile.
- Transcribe sometimes drops or mishears the first word of a short voice note; the agent is told to assume a cut-off question is about frost.
- Both weather sources are free services with no uptime guarantee.
- One field per farmer.

## Run it

```
npm install
npm test          # frost rule, Hindi speech text, names, dashboard and backtest scoring
npm run smoke     # all four functions end to end with fake AWS, Telegram and Bedrock
npm run eval      # real Bedrock models on 9 Hindi test cases (results in eval-results/)
npm run backtest  # last winter replayed night by night (results in backtest/, shown in the dashboard)
npm run check:now # run the 4 PM frost check on demand against the deployed stack
```

Demo farmers:
```
npm run demo:seed                 # add 24 labelled demo farmers (never messaged)
npm run demo:seed -- --history    # replay the last 9 nights for them from real forecasts (replies simulated)
npm run demo:seed -- --simulate   # mark some of tonight's demo alerts as answered (labelled "simulated")
npm run demo:seed -- --remove     # remove them all
```

Deploy:
```
npm run deploy    # tests -> esbuild bundles into dist/ -> sam deploy
```
Requires SSM SecureString parameters `/paala/telegram-token`, `/paala/webhook-secret` and `/paala/dashboard-password`. The calibration offset is the `FrostOffsetC` parameter in `samconfig.toml`.

## Project layout
```
src/bot.mjs            Telegram webhook: sign-up, commands, buttons, hand-off to the agent
src/frost-check.mjs    scheduled 4 PM / 4:30 PM / 9 PM frost check and alerts
src/agent.mjs          Strands agent on Bedrock: transcribe, answer, speak
src/dashboard.mjs      officer dashboard and its API (page in src/dashboard/page.html)
src/lib/               frost rule, forecast sources, Hindi messages, Telegram, DynamoDB, Polly, Transcribe
scripts/               build, smoke test, model eval, backtest, demo farmers
template.yaml          the whole stack (AWS SAM)
```

## Team
- **Priyanshu Baran**: idea, architecture, all code (bot, frost check, agent, dashboard), model eval, backtest, deployment, video.
- **Chinmai Chouhan**: Hindi language review, research on which crops and places suffer frost (used in the demo), README, testing as a farmer, video publishing.

## Credits
- Weather data: [Open-Meteo](https://open-meteo.com) (CC BY 4.0); backup source [MET Norway Locationforecast](https://api.met.no) (CC BY 4.0), used only when Open-Meteo is unavailable
- Frost advice: India Meteorological Department cold-wave advisory
- Map: [Leaflet](https://leafletjs.com), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- Fonts: Tiro Devanagari Hindi (Tiro Typeworks) and Mukta (Ek Type), via Google Fonts
- Frost losses: Down To Earth. Backtest frost reports: Hindustan Times, Millennium Post, The Tribune, OneIndia (linked in `scripts/backtest.mjs`)
- AI tools used while building: Claude (Anthropic) for design and code; Gemini for one review of the frost rule. At runtime, Amazon Bedrock (Nova 2 Lite) powers the agent.
