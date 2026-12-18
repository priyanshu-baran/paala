# पाला · Paala

**Field-level frost warnings for farmers, in Hindi.**

Every winter, one frosty night can blacken a potato or mustard field. The fix is free (light irrigation the evening before), but farmers rarely know *which* evening. Paala checks the night forecast for each farmer's own field and, at 4 PM, tells them in Hindi whether frost is coming and the one thing to do before sunset.

> Built for WeMakeDevs × AWS **Winter Hacks** (Bharat Builds Tour), Dec 2026. Work in progress.

## How it works

1. A farmer opens the Telegram bot, shares the field's location (or types the village name) and picks the crop.
2. Every day at 4 PM IST, AWS EventBridge Scheduler runs a Lambda that fetches the hourly forecast for 10 PM–8 AM at each field from Open-Meteo and applies the frost rule.
3. If the risk is high, the farmer gets a Hindi alert with the action to take and two buttons: "✅ irrigated" / "❌ couldn't".
4. A 4:30 PM catch-up run reaches anyone the 4 PM run missed (alerts are written once per farmer per night, so nobody gets two). If Open-Meteo is down, the forecast automatically comes from MET Norway instead.
5. At 9 PM a fresh forecast is checked: reminders go to farmers still at high risk who haven't responded.
6. High-risk alerts arrive as a **Hindi voice note** (Amazon Polly, voice Kajal) with the text as caption. Identical alerts reuse the same Telegram audio, so Polly runs once per unique message.
7. **Talk back:** the farmer can reply by voice or text ("आज रात पाला पड़ेगा क्या?", "पानी दे दिया"). Amazon Transcribe turns Hindi speech into text, a Strands agent on Amazon Bedrock answers using three tools (field forecast, approved advice, record action), and the reply comes back as a Hindi voice note.

### Frost rule (v2)
Hours from 10 PM to 8 AM are checked one by one. A *clear, calm* hour has cloud cover ≤ 30% and wind ≤ 8 km/h.
- **High:** any hour ≤ 1°C, or ≥ 2 consecutive clear, calm hours ≤ 3°C, or a Medium night with dew point ≤ 0°C (dry air → black frost).
- **Medium:** any clear, calm hour ≤ 5°C.
- **Low:** no message.

Advice comes only from a fixed table based on IMD's cold-wave advisory. The software never invents farming advice.

## Officer dashboard
A password-protected page for agriculture officers (served by Lambda through Amazon CloudFront):
- **Tonight:** a map of every registered field shaped and coloured by tonight's frost risk, who was alerted at 4 PM, who reported protecting their field (by button or by voice), and who still needs a follow-up.
- **Last 10 nights:** alerts sent vs farmers who acted.
- **Backtest:** last winter (Dec 2025 – Feb 2026) replayed night by night at 8 places, plus real frost reports from the news, checked against the forecast Paala would have had the day before.

Farmer names are shown in Hindi script (converted once with Bedrock when a farmer registers), locations are rounded to about 1 km, and chat ids never leave the server. The page has light, dark and automatic themes, works on a phone, and every risk colour comes with a shape and a word. The night strip at the top shows tonight from 4 PM to 8 AM: Paala's schedule, the time now, and each at-risk field at its coldest hour. Demo farmers (for showing the dashboard) are labelled DEMO, get real forecasts for their location, and are never messaged.

## AWS architecture (always-free tier)

| Part | Service |
|---|---|
| Telegram webhook | AWS Lambda + Function URL |
| 4 PM / 9 PM checks | Amazon EventBridge Scheduler (Asia/Kolkata) |
| Farmers, alerts | Amazon DynamoDB (provisioned capacity) |
| Bot secrets | AWS Systems Manager Parameter Store |
| Logs | Amazon CloudWatch Logs (7-day retention) |
| Hindi voice notes | Amazon Polly (neural, Kajal, Ogg/Opus) |
| Hindi speech → text | Amazon Transcribe streaming (hi-IN) |
| Talk-back agent | Strands Agents (AWS open source) + Amazon Bedrock (Nova Lite) |
| Agent hand-off | Lambda async invoke (bot replies to Telegram at once) |
| Officer dashboard | AWS Lambda Function URL + Amazon CloudFront |
| Infrastructure as code | AWS SAM |

Cost guards: DynamoDB in provisioned mode (always free), Polly audio cached by Telegram `file_id`, max 30 AI conversations per farmer per day, no retries on the agent.

## Run the tests
```
npm install
npm test          # frost rule, Hindi speech text
npm run smoke     # all three functions end to end with fake AWS, Telegram and Bedrock
npm run eval      # real Bedrock models on 9 Hindi test cases (results in eval-results/)
npm run backtest  # last winter replayed night by night (results in backtest/, shown in the dashboard)
```

## Demo farmers
```
npm run demo:seed                 # add 24 labelled demo farmers (never messaged)
npm run demo:seed -- --history    # replay the last 9 nights for demo farmers from real forecasts (replies simulated)
npm run demo:seed -- --simulate   # mark some of tonight's demo alerts as answered (labelled "simulated")
npm run demo:seed -- --remove     # remove them all
```

## Deploy
```
npm run deploy    # tests -> esbuild bundles into dist/ -> sam deploy
```
Requires SSM parameters `/paala/telegram-token`, `/paala/webhook-secret` and `/paala/dashboard-password` (SecureString).

## Credits
- Weather data: [Open-Meteo](https://open-meteo.com) (CC BY 4.0); backup source [MET Norway Locationforecast](https://api.met.no) (CC BY 4.0), used only when Open-Meteo is unavailable
- Frost advice: India Meteorological Department cold-wave advisory
- Map: [Leaflet](https://leafletjs.com), © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, © [CARTO](https://carto.com/attributions) basemaps
- Fonts: Tiro Devanagari Hindi (Tiro Typeworks) and Mukta (Ek Type), via Google Fonts
- Backtest frost reports: Hindustan Times, Millennium Post, The Tribune, OneIndia (linked in `scripts/backtest.mjs`)
- AI tools used while building: Claude (Anthropic)
